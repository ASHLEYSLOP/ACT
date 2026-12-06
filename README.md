![Ashley's Code Tutor: from your first line of C to Sega Genesis and NES homebrew, with a Claude tutor beside the code. For Mac.](.github/social-preview.png)

# ACT (Ashley's Code Tutor)

A Mac app for learning to program, from your first line of C to Sega Genesis homebrew, with an AI tutor
beside the code editor. Vibe-coded by Ashley Rojas with Claude. Version 0.10.

## What's in it
- **Courses:** C, C++, C (SGDK), 68000 Assembly (Sega Genesis) and 6502 Assembly (NES). Each course is a
  roadmap of lesson titles and goals (`curriculum/roadmaps.json`); the tutor writes each lesson live.
- **The tutor** is Claude, through Claude Code on your Claude plan. With every message it sees the lesson,
  your files, the last build and run, and any selected text. It can put code in the editor (⌘Z undoes it),
  highlight lines, run your code, and move between lessons. For Genesis and NES facts it checks the
  reference library in `knowledge/`.
- **Skill level:** Beginner (every term explained), Intermediate (knows the basics, wants help) or Expert
  (focused questions, tutoring when asked). It changes how the tutor talks to you.
- **Tutor characters** (optional): a character tutors you in Ace Attorney style. Replies type out with voice
  blips while the character's sprite talks and reacts, and after five quiet minutes they chat idly.
  Maya Fey is the test character.
- **Running code:** C and C++ build with Apple's clang and run in the terminal pane, where you can type
  input. Genesis and NES code can't be built or run yet; built-in assemblers and emulators are planned.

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

## Building
You need Rust (Homebrew's `rustup`) and Apple's Command Line Tools; the tutor also needs Claude Code 2.1.248
or later (it runs the tutor with `--restricted`).

```bash
./build.sh            # builds build.noindex/ACT.app
./build.sh --install  # also copies it to /Applications
```

The version number lives only in `src-tauri/Cargo.toml`. Your data is in
`~/Library/Application Support/ACT/` (settings, and each course's progress, chat and files).

## Testing
`tools/check.sh` runs every check: formatting and lints (cargo fmt, Clippy, Biome, Ruff; `brew install biome
ruff`), the Rust tests and the JavaScript tests. `tools/check.sh --app` also builds the app and runs the
in-app self-tests (`tools/test_render.js`: chat text can't run script; `tools/test_actions.js`: when the
tutor's code waits for a click).

```bash
tools/check.sh --app
tools/selftest.sh tools/test_vn.js   # one in-app self-test, with a scratch data folder
```

`test_vn.js` and `test_idle.js` check the character mode with a faked tutor; `test_flow.js` and
`test_m68k.js` talk to the real tutor, so they use your Claude plan.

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
- `.github/social-preview.png`: the picture at the top of this README (the teal and white icon from
  Preferences), also uploaded as the repo's social preview (Settings › General › Social preview).

## Sharing ACT
ACT is built for this Mac only: `build.sh` signs it ad hoc. Sharing it with other Macs would need an Apple
Developer ID signature and notarization, and the custom app icon (Preferences › App icon) would have to
stop writing into the app bundle, because changing the bundle breaks its signature.

## Credits
Monaco Editor and marked (MIT), DOMPurify (MPL-2.0 or Apache-2.0), DotGothic16 (SIL Open Font License, `web/fonts/OFL.txt`), Tauri
(MIT/Apache-2.0) and the Rust libraries in `src-tauri/Cargo.toml`. Maya Fey's sprites were ripped by Shada;
the sound effects are from *Phoenix Wright: Ace Attorney* via The Sounds Resource (`web/sfx/CREDITS.txt`).
Ace Attorney characters and sounds © Capcom, used for personal, non-commercial learning.
