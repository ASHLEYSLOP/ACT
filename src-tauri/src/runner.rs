//! Builds and runs the learner's C and C++ programs with clang. Programs run attached to a
//! pseudo-terminal (a real terminal on a Mac, `ConPTY` on Windows), so they behave as in VS Code's
//! terminal: output appears line by line, and typed input is echoed.

use crate::{events, store, system};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, PtySize};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

const OUTPUT_LIMIT: usize = 2_000_000;

struct Running {
    id: u64,
    killer: Box<dyn ChildKiller + Send + Sync>,
    life: Arc<Life>,
    /// Typed input, written to the program by its own thread (see launch).
    input: mpsc::Sender<Vec<u8>>,
}

/// One program, from its start until it has been reaped. A Stop's delayed kill and Quit follow the
/// program itself, not whichever run is current: a Run right after a Stop used to cancel the kill, and
/// a program that ignored the hang-up then ran on unseen, even after Quit (review R3). Kills go to the
/// program's process group only while it hasn't been reaped, so its id can't belong to anything else
/// yet (review R7).
struct Life {
    pid: Option<u32>,
    state: Mutex<LifeState>,
}

#[derive(Default)]
struct LifeState {
    stop_asked: bool,
    reaped: bool,
}

impl Life {
    fn state(&self) -> MutexGuard<'_, LifeState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Kills the program and everything it started, unless it has already been reaped.
    fn kill(&self) {
        let st = self.state();
        if let (false, Some(pid)) = (st.reaped, self.pid) {
            kill_group(pid);
        }
    }
}

struct State {
    /// The newest run. A Stop moves it on too, so a program still being built is never started.
    run_id: u64,
    running: Option<Running>,
    /// Every program that hasn't been reaped, including ones stopped but not gone yet: Quit kills them all.
    lives: Vec<Arc<Life>>,
}

static STATE: Mutex<State> = Mutex::new(State {
    run_id: 0,
    running: None,
    lives: Vec::new(),
});

/// The runner's state. If a runner thread ever panicked while holding the lock, the state is still
/// used: it's a plain record, and refusing it would make every later Run and Stop panic too.
fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

fn emit(id: u64, kind: &str, mut fields: Value) {
    fields["runId"] = json!(id);
    events::emit(kind, fields);
}

pub fn clang_path() -> Option<PathBuf> {
    [
        "/usr/bin/clang",
        "/Library/Developer/CommandLineTools/usr/bin/clang",
    ]
    .iter()
    .map(PathBuf::from)
    .find(|p| system::is_executable(p))
}

// ---------- start / stop ----------

pub fn start(
    track: &str,
    lang: &str,
    files: &Map<String, Value>,
    mode: &str,
) -> Result<u64, String> {
    if lang != "c" && lang != "cpp" {
        return Err(format!("Running {lang} isn't available yet."));
    }
    let clang = clang_path().ok_or_else(|| {
        "Apple's C compiler wasn't found. Install the Command Line Tools: run xcode-select --install in Terminal.".to_string()
    })?;
    // The old run ends and the new one begins under one lock, so a build finishing in between can't
    // start a program that nothing tracks (review R6).
    let (id, old) = {
        let mut s = state();
        let old = halt(&mut s);
        s.run_id += 1;
        (s.run_id, old)
    };
    if let Some(old) = old {
        kill_soon(old);
    }

    let safe_track: String = track
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-')
        .collect();
    let dir = store::builds_dir().join(safe_track);
    let src = dir.join("src");
    let _ = fs::remove_dir_all(&src);
    fs::create_dir_all(&src).map_err(|e| e.to_string())?;
    let mut sources = vec![];
    for (name, text) in files {
        // Each file keeps its place in the lesson's folders (src/player.c), so includes find it.
        let Some(clean) = lesson_path(name) else {
            continue;
        };
        let dest = src.join(&clean);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(dest, text.as_str().unwrap_or("")).map_err(|e| e.to_string())?;
        let ext = Path::new(&clean)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if (lang == "c" && ext == "c")
            || (lang == "cpp" && ["cpp", "cc", "cxx", "c"].contains(&ext.as_str()))
        {
            sources.push(clean);
        }
    }
    sources.sort();
    let exe = dir.join("program");
    let _ = fs::remove_file(&exe);

    let lang = lang.to_string();
    let then_run = mode == "run";
    thread::spawn(move || build(id, &clang, &lang, &src, &sources, &exe, then_run));
    Ok(id)
}

/// A lesson file's path inside its lesson (`main.c`, `res/sprites.res`), or None for one that could
/// leave the build folder or be hidden: the page checks names too, but this is where files are written.
fn lesson_path(name: &str) -> Option<String> {
    let parts: Vec<&str> = name.split('/').collect();
    let fine = parts.len() <= 4
        && parts
            .iter()
            .all(|p| !p.is_empty() && !p.starts_with('.') && !p.contains('\\') && !p.contains(':'));
    fine.then(|| parts.join("/"))
}

fn build(
    id: u64,
    clang: &Path,
    lang: &str,
    dir: &Path,
    sources: &[String],
    exe: &Path,
    then_run: bool,
) {
    if sources.is_empty() {
        let what = if lang == "c" { ".c" } else { ".cpp" };
        emit(
            id,
            "run.built",
            json!({ "ok": false, "output": format!("There's no {what} file to build."), "diagnostics": [], "seconds": 0 }),
        );
        emit(id, "run.exit", json!({ "code": -1, "phase": "build" }));
        return;
    }
    let tool = if lang == "c" { "clang" } else { "clang++" };
    emit(
        id,
        "run.phase",
        json!({ "phase": "build", "command": format!("{tool} {}", sources.join(" ")) }),
    );
    let t0 = Instant::now();
    let mut args: Vec<String> = if lang == "c" {
        vec!["-x".into(), "c".into(), "-std=c17".into()]
    } else {
        vec!["-x".into(), "c++".into(), "-std=c++20".into()]
    };
    for a in [
        "-Wall",
        "-Wextra",
        "-g",
        "-O0",
        "-fno-color-diagnostics",
        "-fsanitize=undefined",
        "-fno-omit-frame-pointer",
        // #include "inc/player.h" works from a file in any of the lesson's folders. Only for quoted
        // includes: with -I, a lesson's math.h would replace the system's <math.h>.
        "-iquote",
        ".",
        "-o",
    ] {
        args.push(a.into());
    }
    args.push(exe.to_string_lossy().into_owned());
    args.extend(sources.iter().cloned());
    if lang == "cpp" {
        args.push("-lc++".into());
    }
    let out = match Command::new(clang).args(&args).current_dir(dir).output() {
        Ok(o) => o,
        Err(e) => {
            emit(
                id,
                "run.built",
                json!({ "ok": false, "output": format!("Couldn't start the compiler: {e}"), "diagnostics": [], "seconds": 0 }),
            );
            emit(id, "run.exit", json!({ "code": -1, "phase": "build" }));
            return;
        }
    };
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    let ok = out.status.success();
    emit(
        id,
        "run.built",
        json!({ "ok": ok, "output": text, "diagnostics": parse_diagnostics(&text, dir), "seconds": t0.elapsed().as_secs_f64() }),
    );
    if !ok {
        emit(
            id,
            "run.exit",
            json!({ "code": out.status.code().unwrap_or(-1), "phase": "build" }),
        );
        return;
    }
    if !then_run {
        emit(id, "run.exit", json!({ "code": 0, "phase": "build" }));
        return;
    }
    // A Stop (or leaving the lesson) while the program was being built: it never starts (review R5).
    let current = state().run_id == id;
    if current {
        launch(id, exe, dir);
    } else {
        emit_stopped(id);
    }
}

fn emit_stopped(id: u64) {
    emit(
        id,
        "run.exit",
        json!({ "code": -1, "phase": "run", "signal": "Stopped" }),
    );
}

/// clang's `file:line:col: error: message` lines. `dir` is the folder clang ran in.
pub fn parse_diagnostics(text: &str, dir: &Path) -> Vec<Value> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let Some(re) = RE
        .get_or_init(|| {
            Regex::new(r"(?m)^(.+?):(\d+):(\d+): (fatal error|error|warning|note): (.*)$").ok()
        })
        .as_ref()
    else {
        return vec![];
    };
    re.captures_iter(text)
        .map(|c| {
            let file = diagnostic_file(&c[1], dir);
            let sev = if &c[4] == "fatal error" { "error" } else { &c[4] };
            json!({
                "file": file, "line": c[2].parse::<u64>().unwrap_or(1), "column": c[3].parse::<u64>().unwrap_or(1),
                "severity": sev, "message": c[5].trim_end(),
            })
        })
        .collect()
}

/// The file a diagnostic is about: a lesson file's path (`src/player.c`, as the editor names it) when
/// it's one of the lesson's, or just its name (`stdio.h`) when it isn't.
fn diagnostic_file(raw: &str, dir: &Path) -> String {
    let p = Path::new(raw);
    let inside = if p.is_absolute() {
        p.strip_prefix(dir).ok()
    } else {
        Some(p)
    };
    let mut parts: Vec<&str> = vec![];
    let mut lesson = inside.is_some();
    for c in inside.map(Path::components).into_iter().flatten() {
        match c {
            Component::CurDir => {}
            Component::ParentDir if parts.pop().is_some() => {}
            Component::Normal(s) => match s.to_str() {
                Some(s) => parts.push(s),
                None => lesson = false,
            },
            // Above the folder clang ran in, or the root of the disk: not one of the lesson's files.
            _ => lesson = false,
        }
    }
    if lesson && !parts.is_empty() {
        return parts.join("/");
    }
    p.file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(raw)
        .to_string()
}

/// The learner's program, started in the build copy of its lesson's files (`builds/<course>/src`), without
/// what ACT keeps from programs, in a plain terminal, with a locale.
fn program_command(exe: &Path, cwd: &Path) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(exe);
    cmd.cwd(cwd);
    for (key, _) in std::env::vars() {
        if hidden_from_programs(&key) {
            cmd.env_remove(key);
        }
    }
    cmd.env("TERM", "dumb");
    cmd.env("UBSAN_OPTIONS", "print_stacktrace=1");
    // ACT started from the Dock has no locale, so a program that calls setlocale() would print "?"
    // for every accented letter (audit ACT-B13).
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    cmd
}

fn launch(id: u64, exe: &Path, cwd: &Path) {
    let fail = |msg: String| {
        emit(id, "run.out", json!({ "text": msg }));
        emit(id, "run.exit", json!({ "code": -1, "phase": "run" }));
    };
    let size = PtySize {
        rows: 40,
        cols: 120,
        pixel_width: 0,
        pixel_height: 0,
    };
    let Ok(pair) = native_pty_system().openpty(size) else {
        return fail("Couldn't open a terminal for the program.\n".into());
    };
    let mut child = match pair.slave.spawn_command(program_command(exe, cwd)) {
        Ok(c) => c,
        Err(e) => return fail(format!("Couldn't start the program: {e}\n")),
    };
    drop(pair.slave);
    let (Ok(reader), Ok(writer)) = (pair.master.try_clone_reader(), pair.master.take_writer())
    else {
        let _ = child.kill();
        return fail("Couldn't connect to the program's terminal.\n".into());
    };
    let input = input_thread(writer);
    let t0 = Instant::now();
    let life = Arc::new(Life {
        pid: child.process_id(),
        state: Mutex::default(),
    });
    {
        let mut s = state();
        // A newer Run or a Stop came while this program was being built: it's no longer wanted, and
        // nothing would ever stop it (audit ACT-B12). The check shares the lock that records it.
        if s.run_id != id {
            drop(s);
            life.kill();
            let _ = child.kill();
            let _ = child.wait();
            emit_stopped(id);
            return;
        }
        s.running = Some(Running {
            id,
            killer: child.clone_killer(),
            life: life.clone(),
            input,
        });
        s.lives.push(life.clone());
    }
    emit(id, "run.phase", json!({ "phase": "run" }));

    let done_rx = output_thread(id, reader);

    // Exit: wait for the program, give the last output a moment to arrive, then report.
    let master = pair.master;
    thread::spawn(move || {
        // The program has ended but isn't reaped yet, so its process group id is still its own: after a
        // Stop, anything it started goes too (audit ACT-B05). Then it's marked reaped, under the lock that
        // kills take, before it really is.
        if let Some(pid) = life.pid {
            wait_for_exit(pid);
        }
        {
            let mut st = life.state();
            if let (true, Some(pid)) = (st.stop_asked, life.pid) {
                kill_group(pid);
            }
            st.reaped = true;
        }
        let status = child.wait();
        state().lives.retain(|l| !Arc::ptr_eq(l, &life));
        let _ = done_rx.recv_timeout(Duration::from_millis(300));
        drop(master);
        let mut info = json!({ "phase": "run", "seconds": t0.elapsed().as_secs_f64() });
        match status {
            Ok(st) => match st.signal() {
                Some(name) => {
                    let num: i32 = name
                        .rsplit(':')
                        .next()
                        .and_then(|n| n.trim().parse().ok())
                        .unwrap_or(0);
                    info["code"] = json!(128 + num);
                    info["signal"] = json!(signal_name(num, name));
                }
                None => info["code"] = json!(i64::from(st.exit_code())),
            },
            Err(_) => info["code"] = json!(-1),
        }
        {
            let mut s = state();
            if s.running.as_ref().map(|r| r.id) == Some(id) {
                s.running = None;
            }
        }
        emit(id, "run.exit", info);
    });
}

/// The program's output so far as text, leaving in `pending` an unfinished character or escape code
/// at the end: a read can stop in the middle of one, and decoding it then would show "�" or a stray
/// "[2J" (audit ACT-B10). The rest arrives with the next read.
fn take_text(pending: &mut Vec<u8>) -> String {
    let mut cut = pending.len() - unfinished_character(pending);
    cut -= unfinished_escape(&pending[..cut]);
    let text = String::from_utf8_lossy(&pending[..cut]).into_owned();
    pending.drain(..cut);
    text
}

/// What's still held back when the output ends: shown as it is, a broken character as "�".
fn last_text(pending: &[u8]) -> String {
    String::from_utf8_lossy(pending).into_owned()
}

/// How many bytes at the end begin a UTF-8 character that hasn't fully arrived.
fn unfinished_character(bytes: &[u8]) -> usize {
    for back in 1..=bytes.len().min(3) {
        let byte = bytes[bytes.len() - back];
        if byte & 0b1100_0000 == 0b1000_0000 {
            continue; // a continuation byte: the character started further back
        }
        let width = match byte {
            0xC0..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF7 => 4,
            _ => 1,
        };
        return if width > back { back } else { 0 };
    }
    0
}

/// How many bytes at the end are an escape code (ESC, or ESC [ and parameters) still missing its
/// final letter. Never more than 64, so stray bytes can't hold output back; the longest common code,
/// a 24-bit text and background color, is 36 bytes after the ESC.
fn unfinished_escape(bytes: &[u8]) -> usize {
    let Some(esc) = bytes.iter().rposition(|&b| b == 0x1b) else {
        return 0;
    };
    let rest = &bytes[esc + 1..];
    let unfinished = match rest.first() {
        None => true,
        Some(b'[') => rest[1..].iter().all(|b| (0x20..=0x3f).contains(b)),
        Some(_) => false,
    };
    if unfinished && rest.len() < 64 {
        rest.len() + 1
    } else {
        0
    }
}

/// Variables a learner's program doesn't get: Claude Code's and Anthropic's (API keys included).
fn hidden_from_programs(key: &str) -> bool {
    key.starts_with("CLAUDE") || key.starts_with("ANTHROPIC_")
}

fn signal_name(num: i32, raw: &str) -> String {
    match num {
        11 => "Segmentation fault (the program touched memory it doesn't own)".into(),
        10 => "Bus error (bad memory access)".into(),
        6 => "Aborted".into(),
        8 => "Arithmetic error (for example, dividing by zero)".into(),
        4 => "Illegal instruction".into(),
        1 | 9 | 15 => "Stopped".into(),
        _ => raw.to_string(),
    }
}

/// Reads the program's output until its terminal closes and sends it to the page as text, stopping
/// runaway programs at 2 MB. The receiver hears when reading has finished.
fn output_thread(id: u64, mut reader: Box<dyn Read + Send>) -> mpsc::Receiver<()> {
    let (done_tx, done_rx) = mpsc::channel::<()>();
    thread::spawn(move || {
        let mut buf = [0u8; 16384];
        let mut pending = Vec::new();
        let mut total = 0usize;
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    total += n;
                    pending.extend_from_slice(&buf[..n]);
                    let text = take_text(&mut pending);
                    if !text.is_empty() {
                        emit(id, "run.out", json!({ "text": text }));
                    }
                    if total > OUTPUT_LIMIT {
                        emit(
                            id,
                            "run.out",
                            json!({ "text": "\n[ACT stopped the program: it printed more than 2 MB.]\n" }),
                        );
                        stop(Some(id));
                        break;
                    }
                }
            }
        }
        if !pending.is_empty() {
            emit(id, "run.out", json!({ "text": last_text(&pending) }));
        }
        let _ = done_tx.send(());
    });
    done_rx
}

/// Typed input goes to the program from its own thread: when a program isn't reading, the terminal's
/// input queue fills up and the write waits, which must never hold up Stop or Quit (audit ACT-B05).
/// Returns where to send the input; the thread ends when the program does.
fn input_thread(mut writer: Box<dyn Write + Send>) -> mpsc::Sender<Vec<u8>> {
    let (input, typed) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        for bytes in typed {
            if writer
                .write_all(&bytes)
                .and_then(|()| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });
    input
}

/// Typed input goes to the program as if typed in a terminal ("\u{4}" = end of input, like Control-D).
pub fn send(text: &str) {
    let s = state();
    if let Some(r) = s.running.as_ref() {
        let _ = r.input.send(text.as_bytes().to_vec());
    }
}

/// Stop. With `only`, just that run, if it's still the newest: the page asks for the run it started
/// when it no longer shows it (leaving its lesson), and a newer Run has already stopped an older one.
pub fn stop(only: Option<u64>) {
    let old = {
        let mut s = state();
        if only.is_some_and(|id| id != s.run_id) {
            return;
        }
        halt(&mut s)
    };
    if let Some(old) = old {
        kill_soon(old);
    }
}

/// Ends the current run: a program still being built won't start (review R5), and a running one gets
/// the hang-up signal, as when a terminal window closes. Returns the program, to kill if it ignores that.
fn halt(s: &mut State) -> Option<Arc<Life>> {
    s.run_id += 1;
    let r = s.running.as_mut()?;
    let mut st = r.life.state();
    st.stop_asked = true;
    // Once it's reaped, its id may already belong to something else (review FR03).
    if !st.reaped {
        let _ = r.killer.kill();
    }
    drop(st);
    Some(r.life.clone())
}

/// A program that ignores the hang-up is killed 300 ms later, along with anything it started (audit
/// ACT-B05).
fn kill_soon(life: Arc<Life>) {
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(300));
        life.kill();
    });
}

/// Quitting: there's no time to wait, so every program ACT started, and anything they started, is
/// killed at once, including one stopped a moment ago that ignored the hang-up.
pub fn stop_now() {
    let lives = {
        let mut s = state();
        s.run_id += 1;
        s.lives.clone()
    };
    for life in lives {
        life.kill();
    }
}

/// Waits until the program has ended, without reaping it (that's `child.wait()`'s job).
#[cfg(unix)]
fn wait_for_exit(pid: u32) {
    let id = libc::id_t::from(pid);
    loop {
        // SAFETY: waitid only writes into `info`, which lives for the call. WNOWAIT leaves the
        // program to be reaped by child.wait().
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let r = unsafe {
            libc::waitid(
                libc::P_PID,
                id,
                &raw mut info,
                libc::WEXITED | libc::WNOWAIT,
            )
        };
        if r == 0 || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
            return;
        }
    }
}

#[cfg(not(unix))]
fn wait_for_exit(_pid: u32) {}

/// Kills a program and every process it started. It leads its own process group because portable-pty
/// calls `setsid()` before starting it; if that ever changed, this would quietly kill nothing.
#[cfg(unix)]
fn kill_group(pid: u32) {
    if let Ok(pid) = libc::pid_t::try_from(pid) {
        // SAFETY: kill() only sends a signal; a negative pid means the whole process group.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }
}

#[cfg(not(unix))]
fn kill_group(_pid: u32) {}

// Characterization tests: they pin what the code does today (December 2026), not what it should do.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clang_diagnostics_become_problems() {
        let text = "/tmp/b/src/main.c:3:15: error: expected ';' after expression\n    3 |   printf(\"hi\")\n\
                    main.c:2:9: warning: unused variable 'x' [-Wunused-variable]\n\
                    main.c:1:10: fatal error: 'foo.h' file not found\n\
                    main.c:4:3: note: previous definition is here\n\
                    In file included from main.c:1:\n1 error generated.\n";
        assert_eq!(
            parse_diagnostics(text, Path::new("/tmp/b/src")),
            vec![
                json!({ "file": "main.c", "line": 3, "column": 15, "severity": "error", "message": "expected ';' after expression" }),
                json!({ "file": "main.c", "line": 2, "column": 9, "severity": "warning", "message": "unused variable 'x' [-Wunused-variable]" }),
                json!({ "file": "main.c", "line": 1, "column": 10, "severity": "error", "message": "'foo.h' file not found" }),
                json!({ "file": "main.c", "line": 4, "column": 3, "severity": "note", "message": "previous definition is here" }),
            ]
        );
    }

    #[test]
    fn problems_in_sub_folders_are_named_as_the_editor_names_them() {
        let dir = Path::new("/tmp/b/src");
        for (raw, file) in [
            ("src/player.c", "src/player.c"),
            ("./inc/player.h", "inc/player.h"),
            ("src/../inc/player.h", "inc/player.h"),
            ("/tmp/b/src/res/x.h", "res/x.h"),
            ("/usr/include/stdio.h", "stdio.h"),
            ("../../outside.h", "outside.h"),
        ] {
            assert_eq!(diagnostic_file(raw, dir), file, "{raw}");
        }
    }

    #[test]
    fn only_paths_inside_the_lesson_are_built() {
        assert_eq!(lesson_path("main.c").as_deref(), Some("main.c"));
        assert_eq!(
            lesson_path("src/game/player.c").as_deref(),
            Some("src/game/player.c")
        );
        for bad in [
            "",
            "/main.c",
            "../main.c",
            "src/../../x.c",
            ".hidden",
            "a//b.c",
            "a\\b.c",
            "C:x.c",
            "a/b/c/d/e.c",
        ] {
            assert_eq!(lesson_path(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn programs_never_see_claude_or_anthropic_variables() {
        for key in [
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "CLAUDECODE",
            "CLAUDE_CODE_ENTRYPOINT",
        ] {
            assert!(hidden_from_programs(key), "{key}");
        }
        for key in ["PATH", "HOME", "LANG", "TERM"] {
            assert!(!hidden_from_programs(key), "{key}");
        }
    }

    /// Feeds the reads to `take_text` one by one, as the output thread does, and returns what was sent.
    fn decode(reads: &[&[u8]]) -> Vec<String> {
        let mut pending = Vec::new();
        reads
            .iter()
            .map(|read| {
                pending.extend_from_slice(read);
                take_text(&mut pending)
            })
            .collect()
    }

    #[test]
    fn characters_split_between_reads_arrive_whole() {
        // "é" is C3 A9; "█" is E2 96 88.
        assert_eq!(decode(&[b"a\xC3", b"\xA9b"]), ["a", "éb"]);
        assert_eq!(decode(&[b"\xE2", b"\x96", b"\x88!"]), ["", "", "█!"]);
        assert_eq!(decode(&[b"plain"]), ["plain"]);
        // A byte that can never be part of a character still shows as a replacement mark.
        assert_eq!(decode(&[b"a\xFFb"]), ["a\u{FFFD}b"]);
    }

    #[test]
    fn escape_codes_split_between_reads_arrive_whole() {
        assert_eq!(decode(&[b"ab\x1b[2", b"Jcd"]), ["ab", "\x1b[2Jcd"]);
        assert_eq!(decode(&[b"x\x1b", b"[0m"]), ["x", "\x1b[0m"]);
        assert_eq!(decode(&[b"x\x1b[0m"]), ["x\x1b[0m"]);
    }

    #[test]
    fn four_byte_characters_split_between_reads_arrive_whole() {
        // "😀" is F0 9F 98 80.
        assert_eq!(decode(&[b"a\xF0\x9F\x98", b"\x80b"]), ["a", "😀b"]);
        assert_eq!(
            decode(&[b"\xF0", b"\x9F", b"\x98", b"\x80"]),
            ["", "", "", "😀"]
        );
    }

    #[test]
    fn long_escape_codes_are_held_only_up_to_the_cap() {
        // A 24-bit text and background color: 35 bytes after the ESC before its final letter.
        let color = b"\x1b[38;2;255;255;255;48;2;255;255;255";
        assert_eq!(
            decode(&[color, b"m!"]),
            ["", "\x1b[38;2;255;255;255;48;2;255;255;255m!"]
        );
        // Past the cap nothing is held back, so stray bytes can't hide output.
        let long = [b"\x1b[".as_slice(), &[b'1'; 70]].concat();
        let shown = String::from_utf8(long.clone()).unwrap();
        assert_eq!(decode(&[&long]), [shown]);
    }

    #[test]
    fn what_is_held_back_is_shown_when_the_output_ends() {
        let mut pending = b"ok\xE2\x96".to_vec();
        assert_eq!(take_text(&mut pending), "ok");
        assert_eq!(last_text(&pending), "\u{FFFD}");
        let mut pending = b"x\x1b[2".to_vec();
        assert_eq!(take_text(&mut pending), "x");
        assert_eq!(last_text(&pending), "\x1b[2");
    }

    #[test]
    fn crash_signals_get_plain_names() {
        assert_eq!(
            signal_name(11, "x"),
            "Segmentation fault (the program touched memory it doesn't own)"
        );
        assert_eq!(
            signal_name(8, "x"),
            "Arithmetic error (for example, dividing by zero)"
        );
        assert_eq!(signal_name(6, "x"), "Aborted");
        assert_eq!(signal_name(9, "x"), "Stopped");
        assert_eq!(signal_name(15, "x"), "Stopped");
        assert_eq!(signal_name(1, "x"), "Stopped");
        assert_eq!(signal_name(31, "Signal 31"), "Signal 31");
    }
}
