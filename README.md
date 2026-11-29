# ACT (Ashley's Code Tutor)

Vibe-coded by Ashley Rojas with Claude. Version 0.9 (ACT > About Ashley's Code Tutor shows it; the version is
set in one place, `src-tauri/Cargo.toml`).

A Mac app for learning to program, from zero to Sega Genesis homebrew.

## Select A Course
ACT opens on a course screen styled like a PS1/Saturn game menu: a tiled background scrolling behind
see-through boxes (black pixels dithered with clear ones, the way those games faked transparency), the
DotGothic16 pixel font, and a bobbing cursor (`web/js/home.js`). The courses sit in two columns, so it all
fits on one screen. Pick a course with the arrow keys and Return, or the mouse. Under the courses, **Skill** (Beginner, Intermediate, Expert; ←/→ changes it) sets how
the tutor talks to you:
- **Beginner:** knows nothing yet. Every new term is explained, in small steps.
- **Intermediate:** knows the terms and some basics, but wants help.
- **Expert:** here with focused, specific questions; tutoring only when asked.

The levels' wording is `SKILLS` in `web/js/prompts.js`. Changing the level starts a fresh tutor conversation
(with a recap), like changing the character.

## Layout
- **Left:** the code editor. It is Monaco, the editor inside VS Code, with VS Code's Dark Modern / Light Modern
  colors and its keyboard shortcuts (⌘/ comment, ⌥↑/⌥↓ move line, ⌘D next match, ⌘⇧P command palette…).
  File tabs sit on top, with a minimap button at their right end; the status bar below shows errors,
  line/column and the tutor's model.
- **Top right:** TERMINAL (build output and the running program; type into it when a program asks for input),
  PROBLEMS (compiler errors and warnings; click one to jump to it), and GENESIS or NES (for those tracks).
  With a tutor character, the character is always on the right, in a window exactly the size of its background
  (the DS screen at a whole-number scale, so no black bars); the tabs take the rest. Widen the right column to
  make it bigger. The terminal shows just your program's output, plus a message when something goes wrong;
  Preferences > Terminal can show the build steps too.
- **Bottom right:** the tutor, an IM-style chat with Claude. The tutor can write code into the editor (⌘Z undoes it),
  highlight lines with notes, run your code, switch lessons, mark them finished, and add detour lessons.
  Pick the model and effort at the top of the chat.
- **Far right:** the lesson tabs, top to bottom. ⌥⌘B collapses them.

## Tutor characters (roleplay)
After choosing a course, a Street Fighter II-style select screen picks the tutor: the first slot is
"No character" (the plain tutor), then each character (click a slot or use the arrow keys). Under the slots,
**Special Instructions** for the highlighted tutor (for example "call me Captain") are added to the tutor's
instructions; they're remembered per tutor, and changing them starts a fresh conversation (with a recap).
With a character:
- **Replies type out in the chat** at Ace Attorney's text speed (about 34 letters a second, a short beat
  after each sentence, measured from the DS game), with the character's voice blips. Click a reply to show
  the rest at once. Code cards and chips appear whole, and the tutor's actions happen as the text reaches
  them (the code lands in the editor right when its card appears).
- **The right half of the top-right area is the character's window** (always open): their sprite on a stage, mouth moving while
  the reply types, expressions the tutor picks (`<act:emote name="..."/>`), sound cues with flashes and
  shakes (`<act:sfx name="..."/>`), and the green date-and-place caption when a lesson opens.
- **Idle chatter**: the stage has no dialogue box, except after five minutes without the tutor speaking or
  being asked anything. Then the character says something casual (not about the lesson) in an Ace
  Attorney-style box for one minute, and a new line comes every five minutes while it stays quiet. Lines
  are in `character.json` (`chatter`), with `[emotion]` markers. Expressions listed under `brief` in
  `character.json` (Maya's wide-eyed `surprised` and `shocked`) play for about a second, then go back to the
  expression from before; the tutor is told to use them only for genuine shock.
- Changing character starts a fresh tutor conversation (with a recap), because Claude keeps a
  conversation's instructions fixed.

Sprites are pixel-exact: `python3 tools/slice_sprites.py assets-src/<id>/slice.json web/characters/<id>`
cuts the original, lossless sprite sheet (PNG) by removing exactly the sheet's background colour, keeps
every other pixel as it is, and lines frames up (each expression's frames by matching pixels, poses by the
bottom edge where the screen cuts them off). The scene draws them at a whole number of screen pixels per
sprite pixel, like an emulator, so they stay sharp. Each character folder has `character.json` (name,
style, personality, voice, expression descriptions, chatter) plus the generated `atlas.png`/`atlas.json`
and `avatar.png` (a face crop at the sheet's own size).
- Maya Fey is the test character (sprites ripped by Shada; Ace Attorney sound effects in `web/sfx`, see CREDITS.txt).
- Backgrounds: the scene is a DS-sized screen (256×192) drawn at a whole-number scale with the character, centred
  in the window. Hover the window and click the small arrows in its top-right corner to switch between Gourd Lake
  Nature Park and the Office (`web/backgrounds/`, listed in `scene.js`); the choice is remembered. A full
  SF2-style stage select is still an idea for later.

## Preferences (File > Preferences, ⌘,)
- **Appearance**, as in AIM: **Colors** (ACT's own VS Code look, or AIM's themes with AIM's exact colors:
  Classic, Paper, Coral, Arcade, Pastel, Magazine, Terminal; each has a light and a dark version and follows
  the Mac, and recolors the code editor too) and **App icon** (the pixel "ACT" in AIM's eight colour pairs,
  shadowed or outlined, plus "Original", ACT's first blue icon). Both change at once while you try them;
  Save keeps them (the icon also changes in Finder and Launchpad) and Cancel puts the old ones back.
- Your name (the first letter replaces "U" on your messages) and avatar picture.
- Editor minimap and word wrap (⌥Z); font size.
- Terminal: whether to show the build steps (the compiler command, build time and exit code).
- Sound effects and blips, and a **Sound volume** slider (0, 25, 50, 70, 100).
- The tutor character's **Dialog speed** slider (Natural = Ace Attorney's pace, Fast, Instant), and whether
  idle chatter turns its own pages.

## App icon
ACT ships with the pixel "ACT" in purple and yellow, outlined (the letters match AIM's hand-drawn ones: the A
is AIM's, the C and T were drawn to match). The letters live in `web/js/appicon.js`;
`python3 tools/make_icon.py` renders `Resources/AppIcon.icns` from them. "Original" is
`Resources/OriginalIcon.png` (drawn by `tools/make_original_icon.swift`). A picked icon is saved as
`app-icon.png` in the data folder and put back on the app each time it opens, like AIM.

## Tracks
C, C++, C (SGDK) for the Genesis, 68000 Assembly (Sega Genesis), and 6502 Assembly (NES). There's no ROM
hacking course: the old Sonic ROM Hacking course was removed because much of that scene's practice is
hacky in ways that shouldn't be taught. Its sound parts moved into the 68000 course as two lessons:
"Debugging Crashes" and "Reading Real Game Code" (building a game's disassembly and studying how it's built).
Each track has a roadmap (`curriculum/roadmaps.json`: titles and goals); the tutor builds each lesson live the
first time it's opened.

The NES track (24 lessons, ca65 syntax, NROM cartridges) has its own reference library in
`knowledge/research_notes/NES 6502 programming library/` (copied into the app as `knowledge/nes/`): the 6502,
memory map and booting, the PPU, the APU, the ca65/ld65 toolchain, and a complete commented example program.
Hardware facts were checked against the NESdev Wiki and the cc65 manuals on 2026-11-25; each note marks what
was verified. The editor colors 6502 assembly (`.s` files in the NES track).

## How the tutor works
Each reply runs Claude Code (`claude -p`) on your Claude plan, the same way AIM does, resuming that track's
conversation. Every message carries the lesson, your files with line numbers, the last build/run output and
any selected text. The tutor can read the researched reference library (`knowledge/`, copied into the app)
and search the web, but it can't edit files or run commands except through ACT.

## Running code
- **C / C++:** Apple's clang (Command Line Tools), with warnings and UndefinedBehaviorSanitizer on
  (AddressSanitizer hangs on this macOS version, so it's off). Programs run in a pseudo-terminal, so input works.
- **Genesis (68000, SGDK):** not yet. Planned: the AS assembler (what the Sonic disassemblies use),
  and Genesis Plus GX compiled into the app for the GENESIS pane, with register/VRAM/palette views.
- **NES (6502):** not yet. It would need ca65/ld65 (the cc65 suite) and an NES emulator for the NES pane.

## Files
- The app is a web page (`web/`) inside a **Tauri** shell (`src-tauri/`, Rust), so the same code can later run on
  Windows too. `src-tauri/src/`: `main.rs` (window, menus, saving before quitting), `bridge.rs` (the page's
  commands), `runner.rs` (building and running C/C++ in a terminal), `tutor.rs` (Claude Code), `store.rs` (the
  data folder), `appicon.rs` (the app icon), `system.rs`, `events.rs`. Also `curriculum/`, `knowledge/`.
- Build: `./build.sh` builds `build.noindex/ACT.app`; `./build.sh --install` also copies it to /Applications.
  It needs Rust (installed with Homebrew's `rustup`); the first build downloads Tauri and takes a few minutes.
  The page is copied to `build.noindex/web` (with the generated roadmaps and character data) and embedded in
  the program when it compiles.
- Data: `~/Library/Application Support/ACT/` (settings, each track's state, chat and lesson files).
- Testing: `ACT_SELFTEST=<script.js> ./build.noindex/ACT.app/Contents/MacOS/ACT` runs a script in the page once it loads.
  Put `tools/devlog.js` in front of a test (`cat tools/devlog.js tools/test_vn.js > test.js`) so its log lines
  reach the terminal, and add `ACT_DATA_DIR=<folder>` to use a scratch data folder instead of your real one.
  `tools/test_flow.js` and `tools/test_m68k.js` talk to the real tutor; `tools/test_vn.js` and
  `tools/test_idle.js` check the character mode with a faked tutor reply.
- Third-party: Monaco Editor 0.52.2 (MIT), marked 12.0.2 (MIT), in `web/vendor/`; DotGothic16 (SIL Open Font
  License 1.1, license in `web/fonts/OFL.txt`); Tauri 2 (MIT/Apache-2.0) and the
  Rust libraries listed in `src-tauri/Cargo.toml`.
