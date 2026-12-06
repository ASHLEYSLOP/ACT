//! Talks to Claude through the Claude Code command-line tool, which is signed in to the user's
//! Claude plan. Each tutor reply is one `claude -p` run that resumes the
//! track's conversation, streaming its text back to the page.

use crate::{events, store, system};
use regex::RegexBuilder;
use serde_json::{json, Map, Value};
use shared_child::SharedChild;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

const LOOKUP_TOOLS: [&str; 3] = ["Read", "Grep", "Glob"];
/// The model aliases and effort levels the page's pickers offer (MODELS and EFFORTS in web/js/chat.js).
const MODELS: [&str; 4] = ["opus", "sonnet", "haiku", "fable"];
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
const WEB_TOOLS: [&str; 2] = ["WebSearch", "WebFetch"];
/// The only sites `WebFetch` may open (search results can only lead to these). The tutor's system prompt
/// names the same sites (`WEB_SITES_TEXT` in web/js/prompts.js); keep the two in step.
const WEB_SITES: [&str; 12] = [
    "plutiedev.com",             // Plutiedev: Genesis programming
    "md.railgun.works",          // the Mega Drive wiki
    "gendev.spritesmind.net",    // the SpritesMind forum
    "info.sonicretro.org",       // the Sonic Retro wiki
    "forums.sonicretro.org",     //
    "nesdev.org",                // the NESdev wiki
    "www.nesdev.org",            //
    "forums.nesdev.org",         //
    "cc65.github.io",            // the cc65 documentation
    "github.com",                // source repositories
    "raw.githubusercontent.com", //
    "www.nxp.com",               // Motorola's 68000 manuals, now hosted by NXP
];

/// The oldest Claude Code with every flag the tutor uses (`--restricted`, `--safe-mode`, …). An older one
/// would refuse to start, so ACT says to update it instead.
const MIN_VERSION: [u32; 3] = [2, 1, 248];

/// The running replies, by the page's message id, and the ones the learner stopped.
static PROCESSES: LazyLock<Mutex<HashMap<String, Arc<SharedChild>>>> =
    LazyLock::new(Default::default);
static STOPPED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

fn emit(id: &str, kind: &str, mut fields: Value) {
    fields["id"] = json!(id);
    events::emit(kind, fields);
}

/// A lock that still works after a thread panicked while holding it.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A string field of a JSON object, or "".
fn field<'v>(v: &'v Value, key: &str) -> &'v str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

// ---------- finding the CLI and signing in ----------

/// Where Claude Code was last found. It's checked again before each use, so a moved or removed CLI is
/// looked for afresh; a CLI installed later is found on the next message.
static FOUND: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn find_cli() -> Option<PathBuf> {
    // Not locked while it looks: asking the shell can take seconds, and nothing else should wait on
    // that lock meanwhile (review FR02).
    let known = lock(&FOUND).clone();
    if let Some(p) = known.filter(|p| system::is_executable(p)) {
        return Some(p);
    }
    let hit = look_for_cli();
    lock(&FOUND).clone_from(&hit);
    hit
}

fn look_for_cli() -> Option<PathBuf> {
    let home = system::home();
    let mut candidates = vec![
        home.join(".local/bin/claude"),
        home.join(".claude/local/claude"),
        PathBuf::from("/opt/homebrew/bin/claude"),
        PathBuf::from("/usr/local/bin/claude"),
        home.join(".npm-global/bin/claude"),
    ];
    // Windows: untested: ACT has only been built for macOS so far (Windows is a later goal).
    if cfg!(windows) {
        candidates = vec![
            home.join(".local/bin/claude.exe"),
            home.join("AppData/Roaming/npm/claude.cmd"),
        ];
    }
    if let Some(hit) = candidates.into_iter().find(|p| system::is_executable(p)) {
        return Some(hit);
    }
    // Apps started from the Dock don't get the shell's PATH, so ask your shell, as a Terminal window
    // would start it: interactive, so it reads ~/.zshrc too, where nvm and fnm set PATH (audit ACT-B13).
    // It gives up after 10 seconds, and whatever else the shell prints is skipped.
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| s.starts_with('/'))
            .unwrap_or_else(|| "/bin/zsh".into());
        let out = run_quick(
            Path::new(&shell),
            &["-ilc", "command -v claude"],
            Duration::from_secs(10),
        );
        let hit = out
            .lines()
            .rev()
            .map(|l| PathBuf::from(l.trim()))
            .find(|p| p.is_absolute() && system::is_executable(p));
        if hit.is_some() {
            return hit;
        }
    }
    // Windows: untested: ACT has only been built for macOS so far (Windows is a later goal).
    #[cfg(windows)]
    {
        let out = Command::new("where").arg("claude").output().ok()?;
        let s = String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if !s.is_empty() {
            return Some(PathBuf::from(s));
        }
    }
    None
}

/// Variables the CLI must not inherit: ones that would make it think it's nested inside another
/// Claude Code session, and Anthropic's (with `ANTHROPIC_API_KEY` set, for example when ACT is started
/// from a terminal, Claude Code would bill that API key instead of the user's Claude plan).
fn hidden_from_cli(key: &str) -> bool {
    key == "CLAUDECODE"
        || key.starts_with("CLAUDE_CODE_")
        || key == "CLAUDE_EFFORT"
        || key.starts_with("ANTHROPIC_")
}

fn clean_env(cmd: &mut Command, extra: &[(&str, &str)]) {
    for (key, _) in std::env::vars() {
        if hidden_from_cli(&key) {
            cmd.env_remove(&key);
        }
    }
    #[cfg(unix)]
    {
        let home = system::home();
        let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin:/usr/sbin:/sbin".into());
        cmd.env(
            "PATH",
            format!(
                "{}/.local/bin:/opt/homebrew/bin:/usr/local/bin:{path}",
                home.display()
            ),
        );
        cmd.env("HOME", &home);
    }
    for (k, v) in extra {
        cmd.env(k, v);
    }
}

/// Runs a short CLI command and returns what it printed, giving up after `timeout`.
fn run_quick(path: &Path, args: &[&str], timeout: Duration) -> String {
    run_quick_in(&store::tutor_dir(), path, args, timeout)
}

fn run_quick_in(dir: &Path, path: &Path, args: &[&str], timeout: Duration) -> String {
    let mut cmd = Command::new(path);
    cmd.args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    clean_env(&mut cmd, &[]);
    let Ok(mut child) = cmd.spawn() else {
        return String::new();
    };
    // Read on a thread: something a shell starts in the background (from ~/.zshrc, say) can keep the
    // pipe open long after the command is gone, and a plain read would wait for it forever (review FR02).
    let out = Arc::new(Mutex::new(Vec::new()));
    let (done, read_all) = std::sync::mpsc::channel::<()>();
    if let Some(mut stdout) = child.stdout.take() {
        let out = out.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n @ 1..) = stdout.read(&mut buf) {
                lock(&out).extend_from_slice(&buf[..n]);
            }
            drop(done);
        });
    }
    let deadline = Instant::now() + timeout;
    let mut exited = false;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            exited = true;
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    if !exited {
        let _ = child.kill();
        let _ = child.wait();
    }
    // What's still in the pipe arrives at once; a pipe something else holds open is given up on.
    let _ = read_all.recv_timeout(Duration::from_millis(500));
    let out = lock(&out);
    String::from_utf8_lossy(&out).into_owned()
}

pub fn status() -> Value {
    let Some(path) = find_cli() else {
        return json!({ "found": false });
    };
    let v = run_quick(&path, &["--version"], Duration::from_secs(15));
    let version = v.split_whitespace().next().unwrap_or("").to_string();
    let s = run_quick(&path, &["auth", "status"], Duration::from_secs(15));
    let too_old = is_too_old(&version);
    let mut d = json!({
        "found": true, "path": path.to_string_lossy(), "version": version,
        "minVersion": MIN_VERSION.map(|n| n.to_string()).join("."), "tooOld": too_old,
    });
    if let Some(signed) = serde_json::from_str::<Value>(&s)
        .ok()
        .and_then(|o| o.get("loggedIn").and_then(Value::as_bool))
    {
        d["signedIn"] = json!(signed);
    }
    d
}

/// Whether `claude --version`'s number ("2.1.284") is older than `MIN_VERSION`. A number ACT can't read
/// counts as new enough, so an unexpected format never blocks the tutor.
fn is_too_old(version: &str) -> bool {
    let parts: Vec<u32> = version.split('.').map_while(|p| p.parse().ok()).collect();
    parts.len() == 3 && parts[..] < MIN_VERSION[..]
}

/// `claude auth login` opens the browser; the user approves there and it finishes by itself.
pub fn sign_in() -> bool {
    let Some(path) = find_cli() else { return false };
    run_quick(&path, &["auth", "login"], Duration::from_secs(600));
    status().get("signedIn").and_then(Value::as_bool) == Some(true)
}

// ---------- replies ----------

pub fn send(id: String, args: Map<String, Value>) -> Result<(), String> {
    check_args(&args)?;
    let path = find_cli().ok_or_else(|| {
        "Claude Code wasn't found. Install it from claude.com/code, then sign in.".to_string()
    })?;
    thread::spawn(move || {
        let _activity = system::Activity::begin("Tutor is replying");
        run(&id, &path, &args);
    });
    Ok(())
}

/// Stop sends SIGKILL. SIGINT didn't stop `claude -p` mid-reply in Claude Code 2.1.284 (it finished the
/// reply 27 s later). After a SIGKILL, `--resume` still works: the message in progress is lost, but what
/// Claude Code had already saved (the learner's prompt, finished tool steps) stays in the conversation
/// (audit question 7, review R10).
pub fn stop(id: &str) {
    lock(&STOPPED).insert(id.to_string());
    let p = lock(&PROCESSES).get(id).cloned();
    if let Some(p) = p {
        let _ = p.kill();
    }
}

pub fn stop_all() {
    let all: Vec<String> = lock(&PROCESSES).keys().cloned().collect();
    for id in all {
        stop(&id);
    }
}

fn arg_str(a: &Map<String, Value>, key: &str, default: &str) -> String {
    a.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or(default)
        .to_string()
}

/// The page's choices go onto Claude Code's command line, so only the values the page offers are
/// accepted: a model alias, an effort level, and a session id that is a UUID (audit ACT-B07).
fn check_args(a: &Map<String, Value>) -> Result<(), String> {
    let text = |key: &str| match a.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(format!("The tutor's {key} isn't text.")),
    };
    if let Some(m) = text("model")? {
        if !MODELS.contains(&m) {
            return Err(format!("Unknown model {m:?}."));
        }
    }
    if let Some(e) = text("effort")? {
        if !e.is_empty() && !EFFORTS.contains(&e) {
            return Err(format!("Unknown effort level {e:?}."));
        }
    }
    if let Some(id) = text("sessionId")? {
        if !id.is_empty() && !is_uuid(id) {
            return Err("The tutor's session id isn't a UUID.".into());
        }
    }
    text("system")?;
    text("prompt")?;
    for key in ["resume", "web"] {
        if a.get(key).is_some_and(|v| !v.is_boolean() && !v.is_null()) {
            return Err(format!("The tutor's {key} isn't true or false."));
        }
    }
    Ok(())
}

/// "8-4-4-4-12" hex digits, as `crypto.randomUUID()` makes them.
fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

/// The Claude Code command line for one reply (the prompt itself goes in on stdin).
fn cli_args(a: &Map<String, Value>) -> Vec<String> {
    let model = arg_str(a, "model", "opus");
    let effort = arg_str(a, "effort", "");
    let system_prompt = arg_str(a, "system", "");
    let session_id = arg_str(a, "sessionId", "");
    let resume = a.get("resume").and_then(Value::as_bool).unwrap_or(false);
    let web = a.get("web").and_then(Value::as_bool).unwrap_or(true);

    let mut tools: Vec<&str> = LOOKUP_TOOLS.to_vec();
    if web {
        tools.extend(WEB_TOOLS);
    }
    let tools = tools.join(",");
    // Pre-approved: web searches and pages on WEB_SITES. Everything else is refused (dontAsk), except
    // reading inside the tutor's folder, which needs no rule.
    let allowed: Vec<String> = if web {
        std::iter::once("WebSearch".to_string())
            .chain(
                WEB_SITES
                    .iter()
                    .map(|site| format!("WebFetch(domain:{site})")),
            )
            .collect()
    } else {
        Vec::new()
    };
    // Isolation: --restricted ignores every settings file (so nothing planted in the tutor's folder
    // applies) and keeps the file tools inside the tutor's folder; --safe-mode skips CLAUDE.md, hooks,
    // skills and plugins; --strict-mcp-config skips MCP servers. Needs Claude Code 2.1.248 or later.
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--restricted",
        "--safe-mode",
        "--strict-mcp-config",
        "--disable-slash-commands",
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect();
    args.extend([
        "--model".into(),
        model,
        "--system-prompt".into(),
        system_prompt,
    ]);
    args.extend([
        "--tools".into(),
        tools,
        "--permission-mode".into(),
        "dontAsk".into(),
    ]);
    if !allowed.is_empty() {
        args.extend(["--allowedTools".into(), allowed.join(",")]);
    }
    args.extend(["--max-turns".into(), "16".into()]);
    if !effort.is_empty() {
        args.extend(["--effort".into(), effort]);
    }
    if !session_id.is_empty() {
        args.extend([
            if resume { "--resume" } else { "--session-id" }.to_string(),
            session_id,
        ]);
    }
    args
}

/// What kind of failure an error message describes, for the page: "session-missing", "signed-out",
/// "busy" or "" (anything else).
fn error_code(text: &str) -> &'static str {
    let matches = |pat: &str| {
        RegexBuilder::new(pat)
            .case_insensitive(true)
            .build()
            .is_ok_and(|r| r.is_match(text))
    };
    if matches("No conversation found|session.*not found") {
        "session-missing"
    } else if matches("not logged in|/login|invalid api key|oauth|authenticat") {
        "signed-out"
    } else if matches(r"overloaded|rate limit|\b529\b|usage limit|limit reached") {
        "busy"
    } else {
        ""
    }
}

/// Why a finished run isn't a reply, for the page's "tutor.error" (None when it is one). `result` is
/// Claude Code's closing "result" line: None if there was none, `Err` if it reported an error. An error
/// Claude Code reported is classified by its own message, not by whatever is on stderr. A run without
/// the closing line was cut off, even if text arrived; then stderr is all there is to go on (audit
/// ACT-B11).
fn failure(
    text: &str,
    result: Option<Result<(), String>>,
    stderr: &str,
    exit: i32,
) -> Option<Value> {
    let said = stderr.trim();
    let (message, code) = match result {
        // A run that worked but said nothing would be an empty bubble (review FR05).
        Some(Ok(())) if text.trim().is_empty() => (
            format!("Claude Code stopped without a reply (exit code {exit})."),
            "",
        ),
        Some(Ok(())) => return None,
        Some(Err(e)) => {
            let code = match error_code(&e) {
                "" if error_code(said) == "session-missing" => "session-missing",
                code => code,
            };
            (e, code)
        }
        None if text.is_empty() && !said.is_empty() => (said.to_string(), error_code(said)),
        None if text.is_empty() => (
            format!("Claude Code stopped without a reply (exit code {exit})."),
            "",
        ),
        None => (
            format!("Claude Code stopped before it finished the reply (exit code {exit}). {said}")
                .trim_end()
                .to_string(),
            error_code(said),
        ),
    };
    Some(json!({ "message": message, "code": code, "partial": text }))
}

fn run(id: &str, path: &Path, a: &Map<String, Value>) {
    let prompt = arg_str(a, "prompt", "");
    let session_id = arg_str(a, "sessionId", "");
    let args = cli_args(a);

    let mut cmd = Command::new(path);
    cmd.args(&args)
        .current_dir(store::tutor_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    clean_env(&mut cmd, &[("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "32000")]);
    let child = match SharedChild::spawn(&mut cmd) {
        Ok(c) => Arc::new(c),
        Err(e) => {
            emit(
                id,
                "tutor.error",
                json!({ "message": format!("Couldn't start Claude Code: {e}") }),
            );
            return;
        }
    };
    lock(&PROCESSES).insert(id.to_string(), child.clone());
    // A Stop pressed before the process started (finding the CLI can take a few seconds) still
    // counts (audit ACT-B12).
    if lock(&STOPPED).contains(id) {
        let _ = child.kill();
    }

    if let Some(mut stdin) = child.take_stdin() {
        let _ = stdin.write_all(prompt.as_bytes());
    }
    // Error messages, collected on their own thread (the first 20,000 characters are plenty).
    let stderr_reader = child.take_stderr().map(|mut stderr| {
        thread::spawn(move || {
            let mut text = String::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buf) {
                if n == 0 {
                    break;
                }
                if text.len() < 20000 {
                    text.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            }
            text
        })
    });

    let mut reply = Reply::new(id, session_id);
    if let Some(stdout) = child.take_stdout() {
        // A line that isn't JSON is skipped and the reading goes on, so Claude Code's output is
        // always drained and it can't block writing to it (audit ACT-B11).
        for line in BufReader::new(stdout).split(b'\n') {
            let Ok(line) = line else { break };
            reply.take(&line);
        }
    }
    let status = child.wait();
    lock(&PROCESSES).remove(id);
    let was_stopped = lock(&STOPPED).remove(id);
    let err_string = stderr_reader
        .and_then(|t| t.join().ok())
        .unwrap_or_default();
    let Reply {
        text,
        result,
        usage,
        model,
        session,
        ..
    } = reply;

    if was_stopped {
        emit(
            id,
            "tutor.done",
            json!({ "text": text, "stopped": true, "sessionId": session, "model": model }),
        );
        return;
    }
    let exit = status.ok().and_then(|s| s.code()).unwrap_or(-1);
    if let Some(error) = failure(&text, result, &err_string, exit) {
        emit(id, "tutor.error", error);
        return;
    }
    emit(id, "tutor.delta", json!({ "text": text }));
    emit(
        id,
        "tutor.done",
        json!({ "text": text, "sessionId": session, "model": model, "usage": usage }),
    );
}

/// What one reply has streamed so far, read a line at a time from Claude Code's `stream-json` output.
struct Reply<'a> {
    id: &'a str,
    text: String,
    messages: u32,
    last_emit: Option<Instant>,
    tool_name: String,
    tool_json: String,
    result: Option<Result<(), String>>,
    usage: Value,
    model: String,
    session: String,
}

impl<'a> Reply<'a> {
    fn new(id: &'a str, session: String) -> Self {
        Reply {
            id,
            text: String::new(),
            messages: 0,
            last_emit: None,
            tool_name: String::new(),
            tool_json: String::new(),
            result: None,
            usage: Value::Object(Map::new()),
            model: String::new(),
            session,
        }
    }

    /// One line of output. A line that isn't JSON, or isn't a kind the tutor uses, changes nothing.
    fn take(&mut self, line: &[u8]) {
        let Ok(obj) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let Some(kind) = obj.get("type").and_then(Value::as_str) else {
            return;
        };
        let sid = field(&obj, "session_id");
        if !sid.is_empty() {
            self.session = sid.to_string();
        }
        match kind {
            "stream_event" => {
                if let Some(ev) = obj.get("event") {
                    self.stream_event(ev);
                }
            }
            "result" => self.finished(&obj),
            _ => {}
        }
    }

    /// The reply as it's written: its text, what it's doing, and the tools it uses.
    fn stream_event(&mut self, ev: &Value) {
        let id = self.id;
        match field(ev, "type") {
            "message_start" => {
                self.messages += 1;
                if let Some(m) = ev.pointer("/message/model").and_then(Value::as_str) {
                    self.model = m.to_string();
                }
                // Each message after a tool step starts a new paragraph.
                let text = &mut self.text;
                if self.messages > 1 && !text.is_empty() && !text.ends_with("\n\n") {
                    text.push_str(if text.ends_with('\n') { "\n" } else { "\n\n" });
                }
            }
            "content_block_start" => {
                let block = ev.get("content_block").unwrap_or(&Value::Null);
                match field(block, "type") {
                    "thinking" => emit(id, "tutor.status", json!({ "status": "thinking" })),
                    "text" => emit(id, "tutor.status", json!({ "status": "writing" })),
                    "tool_use" | "server_tool_use" => {
                        self.tool_name = block
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_string();
                        self.tool_json.clear();
                    }
                    _ => {}
                }
            }
            "content_block_delta" => {
                let Some(delta) = ev.get("delta") else {
                    return;
                };
                match field(delta, "type") {
                    "text_delta" => {
                        self.text.push_str(field(delta, "text"));
                        // The page gets the text at most 20 times a second.
                        if self
                            .last_emit
                            .is_none_or(|t| t.elapsed() > Duration::from_millis(50))
                        {
                            self.last_emit = Some(Instant::now());
                            emit(id, "tutor.delta", json!({ "text": self.text }));
                        }
                    }
                    "input_json_delta" => self.tool_json.push_str(field(delta, "partial_json")),
                    _ => {}
                }
            }
            "content_block_stop" if !self.tool_name.is_empty() => {
                let input: Value = serde_json::from_str(&self.tool_json).unwrap_or(Value::Null);
                let detail = ["file_path", "pattern", "query", "url"]
                    .iter()
                    .map(|k| field(&input, k))
                    .find(|d| !d.is_empty())
                    .unwrap_or("");
                emit(
                    id,
                    "tutor.tool",
                    json!({ "name": self.tool_name, "detail": detail }),
                );
                self.tool_name.clear();
            }
            _ => {}
        }
    }

    /// The run's last line: whether it worked, what it used, and the whole text if none was streamed.
    fn finished(&mut self, obj: &Value) {
        if let Some(u) = obj.get("usage") {
            self.usage = u.clone();
        }
        let subtype = field(obj, "subtype");
        if obj.get("is_error").and_then(Value::as_bool) == Some(true)
            || subtype.starts_with("error")
        {
            let said = obj
                .get("result")
                .and_then(Value::as_str)
                .map(String::from)
                .or_else(|| {
                    obj.get("errors").and_then(Value::as_array).map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                });
            self.result =
                Some(Err(said.unwrap_or_else(|| {
                    format!("Claude Code reported an error ({subtype}).")
                })));
        } else {
            self.result = Some(Ok(()));
            if self.text.is_empty() {
                self.text = field(obj, "result").to_string();
            }
        }
    }
}

// Characterization tests: they pin what the code does today (December 2026), not what it should do.
#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &Value) -> Vec<String> {
        cli_args(v.as_object().unwrap())
    }

    const FLAGS: [&str; 9] = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--restricted",
        "--safe-mode",
        "--strict-mcp-config",
        "--disable-slash-commands",
    ];

    #[test]
    fn only_the_pages_own_choices_reach_the_command_line() {
        let ok = |v: Value| check_args(v.as_object().unwrap()).is_ok();
        let uuid = "0b7c3f1e-9a2d-4c5b-8e6f-1a2b3c4d5e6f";
        assert!(ok(json!({})));
        assert!(ok(
            json!({ "model": "fable", "effort": "xhigh", "sessionId": uuid, "resume": true, "web": false })
        ));
        assert!(ok(json!({ "effort": "", "sessionId": "" })));
        for bad in [
            json!({ "model": "claude-opus-5-5" }),
            json!({ "model": "--dangerously-skip-permissions" }),
            json!({ "model": 4 }),
            json!({ "effort": "extreme" }),
            json!({ "sessionId": "abc" }),
            json!({ "sessionId": "0b7c3f1e-9a2d-4c5b-8e6f-1a2b3c4d5e6g" }),
            json!({ "sessionId": format!("{uuid} ") }),
            json!({ "system": ["x"] }),
            json!({ "resume": "yes" }),
        ] {
            assert!(!ok(bad.clone()), "{bad} should be refused");
        }
    }

    #[test]
    fn versions_older_than_the_minimum_are_too_old() {
        for old in ["2.1.247", "2.0.999", "1.9.300", "0.0.1"] {
            assert!(is_too_old(old), "{old}");
        }
        for ok in ["2.1.248", "2.1.284", "2.2.0", "3.0.0", "10.0.0"] {
            assert!(!is_too_old(ok), "{ok}");
        }
        // Unreadable numbers never block the tutor.
        for odd in ["", "2.1", "2.1.x", "v2.1.100", "unknown"] {
            assert!(!is_too_old(odd), "{odd:?}");
        }
    }

    #[test]
    fn first_reply_starts_a_named_session_with_web_tools() {
        let a = json!({ "model": "opus", "effort": "high", "system": "SYS", "sessionId": "abc", "prompt": "hi" });
        let mut want: Vec<&str> = FLAGS.to_vec();
        want.extend([
            "--model",
            "opus",
            "--system-prompt",
            "SYS",
            "--tools",
            "Read,Grep,Glob,WebSearch,WebFetch",
            "--permission-mode",
            "dontAsk",
            "--allowedTools",
            "WebSearch,WebFetch(domain:plutiedev.com),WebFetch(domain:md.railgun.works),\
             WebFetch(domain:gendev.spritesmind.net),WebFetch(domain:info.sonicretro.org),\
             WebFetch(domain:forums.sonicretro.org),WebFetch(domain:nesdev.org),\
             WebFetch(domain:www.nesdev.org),WebFetch(domain:forums.nesdev.org),\
             WebFetch(domain:cc65.github.io),WebFetch(domain:github.com),\
             WebFetch(domain:raw.githubusercontent.com),WebFetch(domain:www.nxp.com)",
            "--max-turns",
            "16",
            "--effort",
            "high",
            "--session-id",
            "abc",
        ]);
        assert_eq!(args(&a), want);
    }

    #[test]
    fn later_replies_resume_and_web_tools_can_be_left_out() {
        let a = json!({ "model": "sonnet", "system": "S", "sessionId": "abc", "resume": true, "web": false });
        let got = args(&a);
        assert_eq!(got[got.len() - 2..], ["--resume", "abc"]);
        assert!(got.contains(&"Read,Grep,Glob".to_string()));
        assert!(!got.iter().any(|x| x.contains("WebSearch")));
        assert!(!got.contains(&"--allowedTools".to_string()));
        assert!(!got.contains(&"--effort".to_string()));
    }

    #[test]
    fn defaults_when_the_page_sends_nothing() {
        let got = args(&json!({}));
        let model = got.iter().position(|x| x == "--model").unwrap();
        assert_eq!(got[model + 1], "opus");
        assert!(!got.contains(&"--session-id".to_string()));
        assert!(!got.contains(&"--resume".to_string()));
    }

    #[test]
    fn the_cli_never_sees_api_keys_or_a_parent_session() {
        for key in [
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_BASE_URL",
            "CLAUDECODE",
            "CLAUDE_CODE_ENTRYPOINT",
            "CLAUDE_EFFORT",
        ] {
            assert!(hidden_from_cli(key), "{key}");
        }
        // Kept: the user's own Claude Code config folder, and ordinary variables.
        for key in ["CLAUDE_CONFIG_DIR", "PATH", "HOME"] {
            assert!(!hidden_from_cli(key), "{key}");
        }
    }

    #[test]
    fn error_codes() {
        assert_eq!(
            error_code("No conversation found with session ID x"),
            "session-missing"
        );
        assert_eq!(error_code("Session abc not found"), "session-missing");
        assert_eq!(
            error_code("Invalid API key · Please run /login"),
            "signed-out"
        );
        assert_eq!(error_code("OAuth token has expired"), "signed-out");
        assert_eq!(error_code("Error: 529 overloaded"), "busy");
        assert_eq!(error_code("Claude usage limit reached"), "busy");
        assert_eq!(error_code("something else broke"), "");
        assert_eq!(
            error_code("Request 15290 failed"),
            "",
            "529 only as a number of its own"
        );
    }

    #[test]
    fn a_reply_is_read_from_the_stream() {
        let mut r = Reply::new("t", "old".into());
        for line in [
            r#"{"type":"system","subtype":"init","session_id":"new"}"#,
            "not JSON",
            r#"{"no":"type"}"#,
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"model":"claude-opus-5-5"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Let me "}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"look."}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use","name":"Read"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\"file_path\":"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"\"main.c\"}"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_stop"}}"#,
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"model":"claude-opus-5-5"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Found it."}}}"#,
            r#"{"type":"result","subtype":"success","result":"Found it.","usage":{"output_tokens":9}}"#,
        ] {
            r.take(line.as_bytes());
        }
        assert_eq!(r.text, "Let me look.\n\nFound it.");
        assert_eq!(r.session, "new");
        assert_eq!(r.model, "claude-opus-5-5");
        assert_eq!(r.result, Some(Ok(())));
        assert_eq!(r.usage["output_tokens"], 9);
        assert!(r.tool_name.is_empty(), "the tool step was finished");

        // Nothing streamed: the closing line has the whole text.
        let mut r = Reply::new("t", String::new());
        r.take(br#"{"type":"result","subtype":"success","result":"All of it."}"#);
        assert_eq!(r.text, "All of it.");

        // An error: Claude Code's own words, or its list of errors, or what kind of error it was.
        let mut r = Reply::new("t", String::new());
        r.take(br#"{"type":"result","subtype":"success","is_error":true,"result":"Prompt is too long"}"#);
        assert_eq!(r.result, Some(Err("Prompt is too long".into())));
        assert!(r.text.is_empty(), "an error's words aren't the reply");
        r.take(br#"{"type":"result","subtype":"error_max_turns","errors":["a","b"]}"#);
        assert_eq!(r.result, Some(Err("a; b".into())));
        r.take(br#"{"type":"result","subtype":"error_during_execution"}"#);
        assert_eq!(
            r.result,
            Some(Err(
                "Claude Code reported an error (error_during_execution).".into()
            ))
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_quick_command_never_waits_on_what_it_left_running() {
        let dir = std::env::temp_dir();
        let sh = Path::new("/bin/sh");
        // Something left in the background holds the pipe open after the shell exits (review FR02).
        let t0 = Instant::now();
        let out = run_quick_in(
            &dir,
            sh,
            &["-c", "(sleep 30 &); echo x"],
            Duration::from_secs(10),
        );
        assert_eq!(out.trim(), "x");
        assert!(t0.elapsed() < Duration::from_secs(3), "{:?}", t0.elapsed());
        // A command that hangs is stopped at the timeout, and what it printed is kept.
        let t0 = Instant::now();
        let out = run_quick_in(
            &dir,
            sh,
            &["-c", "echo y; sleep 30"],
            Duration::from_secs(1),
        );
        assert_eq!(out.trim(), "y");
        assert!(t0.elapsed() < Duration::from_secs(3), "{:?}", t0.elapsed());
    }

    #[test]
    fn how_a_run_ends() {
        assert_eq!(failure("Hi!", Some(Ok(())), "", 0), None);
        // A run that worked but said nothing is no reply either (review FR05).
        let empty = failure("", Some(Ok(())), "", 0).unwrap();
        assert_eq!(
            empty["message"],
            "Claude Code stopped without a reply (exit code 0)."
        );
        assert_eq!(empty["code"], "");
        // No closing line: the reply was cut off, and what arrived is kept.
        let cut = failure("Half a re", None, "", 1).unwrap();
        assert_eq!(cut["partial"], "Half a re");
        assert_eq!(
            cut["message"],
            "Claude Code stopped before it finished the reply (exit code 1)."
        );
        let silent = failure("", None, "", 137).unwrap();
        assert_eq!(
            silent["message"],
            "Claude Code stopped without a reply (exit code 137)."
        );
        // Claude Code's own error is classified by its message, not by what's on stderr.
        let own = failure(
            "",
            Some(Err("Something failed".into())),
            "debug: OAuth refresh",
            1,
        );
        assert_eq!(own.unwrap()["code"], "");
        let own = failure(
            "",
            Some(Err("Invalid API key · Please run /login".into())),
            "",
            1,
        );
        assert_eq!(own.unwrap()["code"], "signed-out");
        let own = failure(
            "",
            Some(Err("Error".into())),
            "No conversation found with session ID: x",
            1,
        );
        assert_eq!(own.unwrap()["code"], "session-missing");
        // Without a closing line, stderr is all there is.
        let missing = failure("", None, "No conversation found with session ID: x\n", 1).unwrap();
        assert_eq!(missing["code"], "session-missing");
        assert_eq!(
            missing["message"],
            "No conversation found with session ID: x"
        );
    }
}
