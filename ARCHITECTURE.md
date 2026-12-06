# How ACT fits together

ACT is a web page (`web/`) inside a small Rust program (`src-tauri/`, built with Tauri). The page draws
everything and holds the app's logic; the Rust side does what a page can't: files, compiling and running
code, starting Claude Code, menus and the window.

## The page

`web/index.html` loads plain scripts, no bundler and no modules, in this order: marked, DOMPurify, Monaco's
loader, the two files `build.sh` generates (`roadmaps.js`, `characters-data.js`), then `native`, `ui`,
`sound`, `themes`, `appicon`, `characters`, `languages`, `editor`, `scene`, `typewriter`, `output`, `prompts`,
`chat`, `select`, `home`, `prefs`, `about` and `app`. Each file adds one object to `window.ACT` and keeps its
state inside itself. Files mostly call each other once the app is running, but the order matters in three
places: the others use `ACT.util` (`native.js`) as they load, `typewriter.js` reads `ACT.scene.BLIP_GAP`
as it loads, and `ui.js` comes before the rest so its keyboard listener runs first.

| File | What it does |
|---|---|
| `native.js` | The only way to the Rust side (`ACT.native.call`, `on`), file access (`ACT.store`), small helpers (`ACT.util`: `escapeHTML`, `pressable`, `uuid`, `imageData`) |
| `ui.js` | Alert, confirm and prompt dialogs; only the newest one answers Return and Escape |
| `sound.js`, `themes.js`, `appicon.js` | Sound effects and blips; color themes (CSS variables and Monaco themes); the app icon |
| `characters.js`, `scene.js`, `typewriter.js` | Tutor characters: sprites, the scene with its captions and idle chatter, and replies typed out at the character's pace |
| `languages.js` | Syntax colors for C, C++, 68000 and 6502, and `FILE_KINDS`, the one list of file types |
| `editor.js` | Monaco: one model per lesson file, tabs, the tutor's edits, highlights and flashes |
| `output.js` | The terminal, the Problems list and the console preview |
| `prompts.js` | What the tutor is told: its instructions, and the context sent with each message |
| `chat.js` | The chat: reading the tutor's markup, showing replies safely, and running their actions |
| `home.js`, `select.js`, `prefs.js`, `about.js` | The course screen, the tutor select screen, Preferences, About |
| `app.js` | The hub: settings, screens, courses and lessons, saving, running code, menus, pane sizes |

**Screens.** `start()` loads settings and Monaco, then `showHome()` shows the courses. Picking one calls
`showSelect(id)` (the tutor select screen), and confirming calls `openTrack(id, choice)`, which opens the
current lesson with `switchLesson()`. The Home and Character menu items go back to those screens;
Preferences and About open over any screen.

## The Rust side

| File | What it does |
|---|---|
| `main.rs` | The window, the menus (each sends a `menu` event to the page), quitting |
| `bridge.rs` | `bridge(cmd, args)`, the one command the page can call: `store.*`, `run.*`, `tutor.*`, `claude.*`, `app.*` |
| `store.rs` | The data folder: reads, whole-file writes, listing a lesson's files, the Trash |
| `runner.rs` | Builds C and C++ with clang and runs the program in a pseudo-terminal |
| `tutor.rs` | Runs Claude Code for each tutor message and streams its reply back |
| `system.rs`, `appicon.rs`, `events.rs` | Opening links and folders, the dev and test switches, keeping App Nap from slowing ACT while the tutor replies; the app icon; events to the page |

The Rust side answers each `bridge` call and sends everything else as events: `run.phase`, `run.built`,
`run.out` and `run.exit` go to `output.js`; `tutor.delta`, `tutor.status`, `tutor.tool`, `tutor.done` and
`tutor.error` go to `chat.js`.

## What happens when you ask the tutor

1. `chat.send()` adds your message and sends `tutor.send` with the conversation id, the tutor's
   instructions and the context (`prompts.js`: the lesson, your files, the last build and run, any
   selected text).
2. `tutor.rs` runs `claude -p --output-format stream-json --restricted` in the `tutor/` folder, with only
   the reading and web tools, and web fetches limited to a list of reference sites.
3. The reply streams back as events. `chat.js` accepts only those for the request it's waiting for.
4. When it's done, `chat.js` reads its markup (code blocks with `file=`, `<act:highlight/>`, `<act:run/>`,
   `<act:lesson/>`, `<act:complete/>`, `<act:add-lesson/>`) and runs each action once, through the
   typewriter when a character is talking.

## What happens when you run code

`app.run()` saves the lesson, then sends `run.start` with the editor's files. `runner.rs` copies them,
folders and all, into `builds/<course>/src/`, builds every C or C++ source file there with clang, and
reports the build and its problems (named as the editor names the files). If it built, the program runs
in a pseudo-terminal: what you type in the terminal goes to it with `run.stdin`, and Stop (`run.stop`)
sends a hang-up, then kills the program if it ignores that.

## Where things are saved

Everything goes through `ACT.store` to `store.rs`, which writes each file to a temporary name and renames
it over the old one, so a crash never leaves half a file. In the data folder
(`~/Library/Application Support/ACT/`):

- `settings.json`: preferences.
- `tracks/<course>/state.json`: the current lesson, started and finished lessons, added lessons, the
  chosen character, the tutor's conversation id, and the open file in each lesson.
- `tracks/<course>/chat.json`: the chat.
- `tracks/<course>/lessons/<lesson>/`: your files, in folders up to three deep.
- `tutor/`, `builds/`, `app-icon.png`: the tutor's folder, compiler output, your app icon.

The pane sizes are the exception: they're in the page's own storage (`localStorage`, `act.layout`),
outside the data folder. `store.rs` lists the other places ACT's things end up.

## Rules that keep ACT working

Each of these was broken once and is now held by the code and checked by a test.

- **The page reaches only `settings.json` and `tracks/`** (`store::resolve`). Nothing it asks for can
  leave the data folder or touch the tutor's folder.
- **A file ACT couldn't read is never written back.** Files that aren't text are left out of the editor,
  only files that changed are saved, and a damaged settings, progress or chat file is kept as
  `<name>.bad-<date>` before it's replaced.
- **A failure says so.** A save that fails shows in the status bar until it works; an action that fails
  shows a warning chip; a lesson folder that can't be read is reported, not taken for an empty one, and
  nothing is written into it.
- **`lessonId` names the lesson whose files the editor holds**, so a save always writes a lesson's files
  into its own folder, however fast you switch.
- **A reply acts on the course and lesson it was asked in.** Code that arrives after you've moved on isn't
  put in; it waits as a suggestion, and every code card's Apply goes to that lesson (`msg.lesson`). A reply
  that arrives or fails after you leave the course is saved in that course's chat.
- **One tutor request at a time.** `chat.js` claims the tutor before it waits for anything.
- **A running program belongs to the open lesson.** Leaving the lesson or course stops it.
- **Only the newest dialog answers the keyboard**, Return answers the button that has the focus, Tab stays
  inside a dialog, Preferences or About, and menu shortcuts and what's behind wait until it's closed.
- **Nothing from a reply or a file runs as code.** Every value put into HTML goes through
  `ACT.util.escapeHTML`; the tutor's Markdown goes through marked and then DOMPurify; the page's
  content security policy blocks scripts and pictures from anywhere else.
- **After a web lookup, the tutor's code and runs wait for your click.**
- **Claude Code runs restricted:** no settings files, no Bash or file-editing tools, reading only in its own
  folder, and no Anthropic keys passed to it or to your programs.

## Conventions

- Plain scripts on `window.ACT`, no build step for the page (a deliberate choice).
- Comments say why, in plain English. An ID like `ACT-F09`, `review R4` or `LB06` marks where a fix from an
  audit or review lives.
- Colors are CSS variables (`--accent-fg` for text on the accent color, `--lang-*`, `--ps-*`), never
  bare hex values in rules.
- `tools/check.sh --fix` formats everything (cargo fmt, Biome, Ruff). Clippy warnings fail the checks.
- A fixed bug gets a check: a Rust test, a case in `tools/js-cases.js`, or an in-app self-test
  (`tools/test_*.js`, see the README).
- Windows: the code builds there (GitHub checks it) but hasn't been run there yet.
