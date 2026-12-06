# ACT: notes for working on it

ACT (Ashley's Code Tutor) is a Mac app: a Rust shell (Tauri, `src-tauri/`) around a web page (`web/`),
with a Claude tutor run through Claude Code. How it works, and the rules that keep it working, are in
[ARCHITECTURE.md](ARCHITECTURE.md). What to try by hand before a release is in
[SMOKE_TEST.md](SMOKE_TEST.md).

## Conventions

### Checks

Run these before every commit. GitHub runs `tools/check.sh` (plus a Windows compile check) on every pull
request, and it must stay green.

```bash
./build.sh --stage-only   # once: the Rust code embeds build.noindex/web, so it must exist
tools/check.sh            # formatting, Clippy, Biome, Ruff, vendored checksums, Rust and JS tests
tools/check.sh --app      # also builds ACT and runs the in-app self-tests
```

`tools/check.sh --fix` fixes the formatting. After a change on purpose to what the tutor is told, check
the difference and run `tools/test_js.sh --update`. `tools/test_flow.js` and `tools/test_m68k.js` talk
to the real tutor on Ashley's Claude plan: run them only when asked.

### Tests

- **Never edit a test to make it pass.** A failing test means the code is wrong, or the behaviour is
  changing on purpose. In that case, say so in the commit message and change the test in the same commit.
- A fixed bug gets a check that fails without the fix: a Rust test, a case in `tools/js-cases.js`, or an
  in-app self-test (`tools/test_*.js`).
- Self-tests run with a scratch data folder (`tools/selftest.sh` makes one). Never point a test at the real
  `~/Library/Application Support/ACT/`.

### The page

- Plain scripts on `window.ACT`, no build step and no npm (a deliberate choice).
- Every value put into HTML goes through `ACT.util.escapeHTML`, and the tutor's Markdown through marked and
  then DOMPurify. Nothing from a reply or a file may run as code.
- Colors are CSS variables, never bare hex values in rules.
- Text boxes start blank: no hint text inside them.

### Your work and the tutor

- **A file ACT couldn't read is never written back,** and **a failure says so** (status bar or warning
  chip). See "Rules that keep ACT working" in ARCHITECTURE.md before changing saving, lessons or the chat.
- Claude Code runs restricted (`tutor.rs`): no settings files, no Bash or editing tools, its own folder
  only, a short list of sites. Loosening any of that is Ashley's call.

### Commits

- One kind of change per commit, with a prefix: `fix`, `feat`, `refactor`, `docs`, `test`, `style`,
  `build`, `ci` or `chore`, plus the part touched, such as `fix(runner): …`. Name the audit or review item
  it closes (`ACT-F09`, `review FR03`) if there is one.
- Words a person sees in ACT are Ashley's to approve. So is anything that changes what ACT does, beyond a
  bug fix. Keep them plain.
- Update CHANGELOG.md ("Not released yet") for anything a person would notice.
- The version lives only in `src-tauri/Cargo.toml`: bump it only when Ashley ships a release. Install into
  `/Applications` (`./build.sh --install`) only when she asks.
