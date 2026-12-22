# Changelog

What changed in each version of ACT, newest first.

## 0.11 (December 21, 2026)

The cleanup after the December 2026 audit and review: safety, your work, and readability. And the first
version anyone can download.

**Getting ACT**
- A zip to download (`./build.sh --zip`), and a Download section in the README: what your Mac needs and how
  to open ACT the first time.
- The tutor goes by the goals you tell it about, or the course you picked, instead of one person's goals.

**Safety**
- Nothing in a tutor reply can run in ACT: its Markdown is cleaned (DOMPurify), pictures from the web show as
  links, and a content security policy backs both up.
- After the tutor looks something up on the web, its code and runs wait for your click.
- The tutor reads only its own folder and fetches only a short list of retro-development sites. Claude Code
  runs with `--restricted`, and Anthropic keys never reach it or your programs.
- The page can reach only your settings and courses, not the tutor's folder.

**Your work**
- A file ACT can't read (a picture, tile data, text in another encoding) is never opened as an empty tab or
  saved over, and a damaged settings, progress or chat file is kept as `<name>.bad-<date>`.
- A save that fails shows in the status bar until it works, and ACT asks before you leave the lesson or
  quit. A lesson folder that can't be read is reported, not taken for an empty lesson.
- A reply and its code stay with the lesson you asked in, even if you've moved on: every code card applies
  to its reply's lesson, and says which when you're in another. Quick lesson switches can't save one
  lesson's code into another.
- A reply that fails while you're away from its course leaves a note in its chat, with a Try again button.
- Lesson files can be in folders, up to three deep (`src/player.c`, `res/sprites.res`), and C and C++ build
  every source file in them. A lesson's `out/` and `build/` folders are left to build tools, files ACT
  can't open are named in one chat note, and a message sends the tutor at most 100,000 characters of
  the lesson's files (the open file always goes).
- Deleting a file or resetting a lesson deletes nothing if a reply opens another lesson while ACT asks.

**Running code**
- Stop always stops a program, even one that ignores it or is still being built. Leaving a lesson stops its
  program.
- Program output keeps every character and color code whole, and programs get a UTF-8 locale.
- Claude Code is found the way your Terminal finds it, and something your shell leaves running can't make
  ACT wait. A reply that finishes with no text is an error with Try again, not an empty bubble.

**The workspace**
- File tabs, lessons, Problems rows, menus and the chat's buttons work from the keyboard, VoiceOver reads
  them, and Reduce Motion stops the moving backgrounds, shakes and flashes. Text on the accent color is
  readable in every theme.
- Only the newest dialog answers Return and Escape, Return answers the button that has the focus, Tab stays
  inside dialogs and Preferences, and menu shortcuts wait until they're closed.
- The editor suggests words from the file and outlines invisible characters pasted from the web. A Problems
  row for a system header no longer moves the cursor, and a new lesson opens at its top.
- The run chip says what happened, a failed lesson action shows a warning, and the model picker keeps its
  labels.
- Voice blips play only while ACT is the front app; the text still types out. A sound that can't load
  plays nothing, without an error.

**Under the hood**
- Checks on every pull request: formatting and lints, Rust and JavaScript tests, a Windows compile check, and
  security advisories for the Rust crates. The in-app self-tests count what passed and failed.
- A rewritten README, `ARCHITECTURE.md`, this changelog and `SMOKE_TEST.md`.
- The Rust version is pinned (`rust-toolchain.toml`), the app's name is set in one place, and serde_json
  is updated for three security advisories.

## 0.10 (November 28, 2026)
- The tutor select screen is a PS1-style carousel.
- Text boxes start blank, with no hint text inside them.
- A shorter README.

## 0.9 (November 28, 2026)
- The course screen is styled like a PS1 game menu.
- Skill levels: Beginner, Intermediate or Expert.
- The Sonic course is gone.

## 0.8.1 (November 28, 2026)
- Open files are saved when you quit from the Dock.

## 0.8 (November 28, 2026)
- The character's window fits the character, the editor has a minimap button, the terminal is quieter, and
  expressions can be brief.

## 0.7 (November 27, 2026)
- ACT moved from Swift to Tauri (Rust), so it can later run on Windows too. Quitting or closing the window
  always saves open files first, and ACT's own dialogs replace the browser's.

## 0.6 (November 25, 2026)
- The first version as Ashley's Code Tutor: courses from C to Sega Genesis and NES homebrew, a Claude tutor,
  Maya as a tutor character, lesson roadmaps and researched reference libraries.
