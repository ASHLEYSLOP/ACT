![Ashley's Code Tutor: from your first line of C to Sega Genesis and NES homebrew, with a Claude tutor beside the code. For Mac.](.github/social-preview.png)

# ACT (Ashley's Code Tutor)

A Mac app for learning to program, from your first line of C to Sega Genesis homebrew, with an AI tutor
beside the code editor. Vibe-coded by Ashley Rojas with Claude.

## What's in it
- **Courses:** C, C++, C (SGDK), 68000 Assembly (Sega Genesis) and 6502 Assembly (NES). Each course is a
  roadmap of lesson titles and goals (`curriculum/roadmaps.json`); the tutor writes each lesson live.
- **The tutor** is Claude, through Claude Code on your Claude plan. With every message it sees the lesson,
  your files, the last build and run, and any selected text. It can put code in the editor (⌘Z undoes it),
  highlight lines, run your code, and move between lessons. After it looks something up on the web, its
  code and runs wait for your click. For Genesis and NES facts it checks the reference library in
  `knowledge/` and a short list of retro-development sites.
- **Lesson files** can sit in folders inside the lesson, up to three deep (`src/player.c`,
  `res/sprites.res`). The lesson's `out/` and `build/` folders are left to build tools: ACT doesn't open
  them.
- **Skill level:** Beginner (every term explained), Intermediate (knows the basics, wants help) or Expert
  (focused questions, tutoring when asked). It changes how the tutor talks to you.
- **Tutor characters** (optional): a character tutors you in Ace Attorney style. Replies type out with voice
  blips while the character's sprite talks and reacts, and after five quiet minutes they chat idly.
  Maya Fey is the one character so far.
- **Running code:** C and C++ build with Apple's clang (every source file in the lesson, in any folder) and
  run in the terminal pane, where you can type input. Genesis and NES code can't be built or run yet;
  built-in assemblers and emulators are planned.

## Screens
1. **Select A Course:** styled like a PS1/Saturn game menu. Pick a course with the arrow keys or the mouse;
   set your skill level underneath.
2. **Select A Tutor:** a carousel of tutors (or none), with Special Instructions for the one you pick
   (for example "call me Captain").
3. **The workspace:** the code editor on the left (Monaco, VS Code's editor, with its shortcuts); the
   terminal, problems and console preview at the top right, next to the character's window; the tutor chat
   below; the lesson list on the far right.

**Preferences** (⌘,) has colors (ACT's VS Code look or AIM's themes, each following light or dark mode),
the app icon, your name and avatar, editor and terminal options, sound, and the character's text speed.

The workspace works from the keyboard: Tab reaches the file tabs, lessons, Problems rows, menus and the
chat's buttons, Return or Space presses them, and VoiceOver reads them. With Reduce Motion on (System Settings › Accessibility › Display), the backgrounds stop scrolling
and nothing shakes or flashes.

## Download
ACT runs on a Mac with Apple silicon (M1 or later) and macOS 13 or later. You also need:
- Apple's Command Line Tools, to build C and C++: run `xcode-select --install` in Terminal.
- Claude Code 2.1.248 or later, signed in to your Claude account, for the tutor.

Unzip `ACT-<version>-mac-arm64.zip` and drag ACT into Applications. ACT isn't notarized by Apple, so the
first time you open it macOS says it couldn't check it and doesn't open it. To open it anyway:
1. Click Done.
2. Open System Settings › Privacy & Security, scroll down to the note that ACT was blocked, and click
   Open Anyway.
3. Click Open Anyway again, and enter your Mac's password if it asks.

After that, ACT opens like any other app.

## Building
You need:
- Rust (Homebrew's `rustup`; `rust-toolchain.toml` picks the version) and Apple's Command Line Tools
  (`xcode-select --install`, which also brings `python3`).
- Claude Code 2.1.248 or later, for the tutor (ACT runs it with `--restricted`).
- Pillow (`python3 -m pip install Pillow`), only for `tools/slice_sprites.py`, and for `build.sh` when
  `Resources/AppIcon.icns` is missing.

```bash
./build.sh            # builds build.noindex/ACT.app
./build.sh --install  # also copies it to /Applications
./build.sh --zip      # also makes build.noindex/ACT-<version>-mac-arm64.zip, the file to upload
```

`build.sh` copies `web/` and adds two generated files to the copy: `js/roadmaps.js` (from
`curriculum/roadmaps.json`) and `js/characters-data.js` (from each character's `character.json` and
`atlas.json`). They aren't in git, so `web/index.html` opened straight from the checkout won't start.
To see the page's console messages in Terminal, start the build from there:
`ACT_DEV=1 build.noindex/ACT.app/Contents/MacOS/ACT`.

The version number lives only in `src-tauri/Cargo.toml`, with the full name ("Ashley's Code Tutor", its
`description`). The short name ("ACT", `productName`) and the bundle id live only in
`src-tauri/tauri.conf.json`. `web/index.html`'s title repeats the full name, and `tools/check.sh` checks
that it matches.

## Where your data lives
`~/Library/Application Support/ACT/` holds everything you make:
- `settings.json`: your preferences.
- `tracks/<course>/`: each course's progress (`state.json`), tutor chat (`chat.json`) and files
  (`lessons/<lesson>/`).
- `tutor/` (the tutor's working folder and its copy of the reference library), `builds/` (compiler output)
  and `app-icon.png` (the icon you picked).

Three other places hold a little more, kept by the libraries ACT uses and by Claude Code:
- the window's size and place: `~/Library/Application Support/local.act.codetutor/.window-state.json`;
- the pane sizes: WebKit's storage for ACT, in `~/Library/WebKit/local.act.codetutor/`;
- Claude Code's own copy of each tutor conversation: `~/.claude/projects/`.

ACT never saves over a file it couldn't read. A damaged settings, progress or chat file is kept next to
the original as `<name>.bad-<date>` before ACT starts it fresh, and a save that fails shows in the status
bar until it works.

## Testing
`tools/check.sh` runs every check that doesn't need the app: formatting and lints (cargo fmt, Clippy,
Biome, Ruff; `brew install biome ruff`), the vendored files' checksums, the Rust tests, and the
JavaScript tests in `tools/test_js.sh`. Those compare what the tutor is told, and how its replies are
read, with saved copies in `tools/js-golden/`: after an intended change, check the difference and run
`tools/test_js.sh --update`. `tools/check.sh --fix` fixes what the formatters can.

`tools/check.sh --app` also builds ACT and runs the in-app self-tests, each with a scratch data folder.
Each prints how many of its checks passed and failed.

| Self-test | What it checks |
|---|---|
| `test_render.js` | chat text can't run script or load pictures from the web |
| `test_actions.js` | the tutor's code and runs, and when they wait for a click |
| `test_files.js` | files ACT can't read are never lost, and failed saves are reported |
| `test_stop.js` | Stop always stops a program |
| `test_sinks.js` | values from damaged files never run as code |
| `test_lessons.js` | a reply stays with its lesson; dialogs answer one at a time |
| `test_editor.js` | the editor, Problems rows, the keyboard, and lessons with folders |
| `test_vn.js`, `test_idle.js` | the character mode |

```bash
tools/check.sh --app
tools/selftest.sh tools/test_vn.js   # one self-test
```

`test_flow.js` and `test_m68k.js` talk to the real tutor, so they use your Claude plan and run only when
you start them. On GitHub, every pull request runs `tools/check.sh` on a Mac, a compile check on Windows,
and a check of the Rust crates for security advisories (`.github/workflows/check.yml`). Before a release,
`SMOKE_TEST.md` is a ten-minute check by hand.

## Project layout
- `web/`: the app itself, a web page. `js/` has one file per part (`app.js` runs it; `home.js`, `select.js`,
  `editor.js`, `output.js`, `chat.js`, `scene.js` and so on), plus `css/`, `characters/`, `backgrounds/`,
  `sfx/`, `fonts/` and `vendor/` (Monaco, marked and DOMPurify; versions in `vendor/MANIFEST.md`).
- `src-tauri/`: the Rust shell around the page (Tauri), so ACT can later run on Windows too: the window and
  menus (`main.rs`), the page's commands (`bridge.rs`), building and running code (`runner.rs`), Claude Code
  (`tutor.rs`), the data folder (`store.rs`), the app icon (`appicon.rs`).
- `curriculum/` and `knowledge/`: the roadmaps and the tutor's reference library.
- `tools/`: tests, the sprite slicer (`slice_sprites.py`, which cuts a character's sprite sheet into
  `web/characters/<id>/`) and the icon makers.
- `Resources/`: the bundle's Info.plist and icons.
- `ARCHITECTURE.md`: how the parts fit together, and the rules that keep them working.
  `CHANGELOG.md`: what changed in each version. `CLAUDE.md`: the rules for Claude Code when it works on ACT.
- `.github/social-preview.png`: the picture at the top of this README (the teal and white icon from
  Preferences), also uploaded as the repo's social preview (Settings › General › Social preview).

## Sharing ACT
`./build.sh --zip` makes the download. It stops if anything in the app still names your home folder (the
build swaps the paths Rust records for `/home`, `/cargo` and `/act`). `build.sh` signs ACT ad hoc, not with an Apple Developer ID, so it
isn't notarized, and macOS asks each person to allow it once (see Download). Only Macs with Apple silicon
can run it. The custom app icon (Preferences › App icon) writes into the app bundle, which breaks its
signature. That's fine on the Mac that built it; on a downloaded copy it hasn't been tried yet.

## Credits
Monaco Editor and marked (MIT), DOMPurify (MPL-2.0 or Apache-2.0), DotGothic16 (SIL Open Font License, `web/fonts/OFL.txt`), Tauri
(MIT/Apache-2.0) and the Rust libraries in `src-tauri/Cargo.toml`. Maya Fey's sprites were ripped by Shada;
the sound effects are from *Phoenix Wright: Ace Attorney* via The Sounds Resource (`web/sfx/CREDITS.txt`).
Ace Attorney characters and sounds © Capcom, used for personal, non-commercial learning.
