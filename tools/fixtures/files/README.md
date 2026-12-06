A data folder for tools/test_files.js (tools/selftest.sh copies it in first):
- `tracks/c/lessons/c-01/tiles.chr` isn't text, so the lesson must not open it or save over it.
- `tracks/c/lessons/c-03/main.c` is the lesson's only file and isn't UTF-8 (it's Windows-1252), so ACT
  must not open it, make an empty main.c in its place, or let anything else write to it.
- `tracks/cpp/state.json` is damaged, so ACT must set it aside and say so.
- `tracks/nes/lessons/nes-01` is a file, not a folder, so saving the lesson fails: ACT must say so and
  ask before you leave the lesson, so the changes aren't lost.
