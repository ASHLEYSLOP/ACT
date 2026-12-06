//! Builds and runs the learner's C and C++ programs with clang. Programs run attached to a
//! pseudo-terminal (a real terminal on a Mac, ConPTY on Windows), so they behave as in VS Code's
//! terminal: output appears line by line, and typed input is echoed.

use crate::{events, store, system};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, PtySize};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

const OUTPUT_LIMIT: usize = 2_000_000;

struct Running {
    id: u64,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
    /// Typed input, written to the program by its own thread (see launch).
    input: mpsc::Sender<Vec<u8>>,
}

struct State {
    run_id: u64,
    running: Option<Running>,
}

static STATE: Mutex<State> = Mutex::new(State {
    run_id: 0,
    running: None,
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

pub fn tool_status() -> Value {
    let Some(clang) = clang_path() else {
        return json!({ "clang": false });
    };
    match Command::new(clang).arg("--version").output() {
        Ok(out) => {
            let s = String::from_utf8_lossy(&out.stdout);
            json!({ "clang": out.status.success(), "clangVersion": s.lines().next().unwrap_or("") })
        }
        Err(_) => json!({ "clang": false }),
    }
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
    stop();
    let id = {
        let mut s = state();
        s.run_id += 1;
        s.run_id
    };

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
        let clean = Path::new(name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        if clean.is_empty() || clean.starts_with('.') {
            continue;
        }
        fs::write(src.join(&clean), text.as_str().unwrap_or("")).map_err(|e| e.to_string())?;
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
    thread::spawn(move || build(id, clang, lang, src, sources, exe, then_run));
    Ok(id)
}

fn build(
    id: u64,
    clang: PathBuf,
    lang: String,
    dir: PathBuf,
    sources: Vec<String>,
    exe: PathBuf,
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
        "-o",
    ] {
        args.push(a.into());
    }
    args.push(exe.to_string_lossy().into_owned());
    args.extend(sources.iter().cloned());
    if lang == "cpp" {
        args.push("-lc++".into());
    }
    let out = match Command::new(&clang).args(&args).current_dir(&dir).output() {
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
        json!({ "ok": ok, "output": text, "diagnostics": parse_diagnostics(&text), "seconds": t0.elapsed().as_secs_f64() }),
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
    let current = state().run_id == id;
    if current {
        launch(id, exe, dir);
    }
}

/// clang's "file:line:col: error: message" lines.
pub fn parse_diagnostics(text: &str) -> Vec<Value> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?m)^(.+?):(\d+):(\d+): (fatal error|error|warning|note): (.*)$").unwrap()
    });
    re.captures_iter(text)
        .map(|c| {
            let file = Path::new(&c[1]).file_name().and_then(|n| n.to_str()).unwrap_or(&c[1]).to_string();
            let sev = if &c[4] == "fatal error" { "error" } else { &c[4] };
            json!({
                "file": file, "line": c[2].parse::<u64>().unwrap_or(1), "column": c[3].parse::<u64>().unwrap_or(1),
                "severity": sev, "message": c[5].trim_end(),
            })
        })
        .collect()
}

fn launch(id: u64, exe: PathBuf, cwd: PathBuf) {
    let fail = |msg: String| {
        emit(id, "run.out", json!({ "text": msg }));
        emit(id, "run.exit", json!({ "code": -1, "phase": "run" }));
    };
    let pair = match native_pty_system().openpty(PtySize {
        rows: 40,
        cols: 120,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(_) => return fail("Couldn't open a terminal for the program.\n".into()),
    };
    let mut cmd = CommandBuilder::new(&exe);
    cmd.cwd(&cwd);
    for (key, _) in std::env::vars() {
        if hidden_from_programs(&key) {
            cmd.env_remove(key);
        }
    }
    cmd.env("TERM", "dumb");
    cmd.env("UBSAN_OPTIONS", "print_stacktrace=1");
    let mut child = match pair.slave.spawn_command(cmd) {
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
    {
        let mut s = state();
        // A newer Run may have started while this program was being built: it's no longer wanted,
        // and nothing would ever stop it (audit ACT-B12). The check shares the lock that records it.
        if s.run_id != id {
            drop(s);
            let _ = child.kill();
            let _ = child.wait();
            return;
        }
        s.running = Some(Running {
            id,
            killer: child.clone_killer(),
            pid: child.process_id(),
            input,
        });
    }
    emit(id, "run.phase", json!({ "phase": "run" }));

    let done_rx = output_thread(id, reader);

    // Exit: wait for the program, give the last output a moment to arrive, then report.
    let master = pair.master;
    thread::spawn(move || {
        let status = child.wait();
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
                None => info["code"] = json!(st.exit_code() as i64),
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
/// final letter. Never more than 32, so stray bytes can't hold output back.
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
    if unfinished && rest.len() < 32 {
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

/// Typed input goes to the program as if typed in a terminal ("\u{4}" = end of input, like Control-D).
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
                        stop();
                        break;
                    }
                }
            }
        }
        if !pending.is_empty() {
            emit(
                id,
                "run.out",
                json!({ "text": String::from_utf8_lossy(&pending) }),
            );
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

pub fn send(text: &str) {
    let s = state();
    if let Some(r) = s.running.as_ref() {
        let _ = r.input.send(text.as_bytes().to_vec());
    }
}

/// Stop: the hang-up signal first, as when a terminal window closes. A program that ignores it is
/// killed 300 ms later, along with anything it started (audit ACT-B05).
pub fn stop() {
    let target = {
        let mut s = state();
        s.running.as_mut().map(|r| {
            let _ = r.killer.kill();
            (r.id, r.pid)
        })
    };
    let Some((id, Some(pid))) = target else {
        return;
    };
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(300));
        let still_running = state().running.as_ref().map(|r| r.id) == Some(id);
        if still_running {
            kill_group(pid);
        }
    });
}

/// Quitting: there's no time to wait, so the program and anything it started are killed at once.
pub fn stop_now() {
    let s = state();
    if let Some(pid) = s.running.as_ref().and_then(|r| r.pid) {
        kill_group(pid);
    }
}

/// Kills a program and every process it started: it leads its own process group, because the
/// terminal made it a session leader.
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
            parse_diagnostics(text),
            vec![
                json!({ "file": "main.c", "line": 3, "column": 15, "severity": "error", "message": "expected ';' after expression" }),
                json!({ "file": "main.c", "line": 2, "column": 9, "severity": "warning", "message": "unused variable 'x' [-Wunused-variable]" }),
                json!({ "file": "main.c", "line": 1, "column": 10, "severity": "error", "message": "'foo.h' file not found" }),
                json!({ "file": "main.c", "line": 4, "column": 3, "severity": "note", "message": "previous definition is here" }),
            ]
        );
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

    /// Feeds the reads to take_text one by one, as the output thread does, and returns what was sent.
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
