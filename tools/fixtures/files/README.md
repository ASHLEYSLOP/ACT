A data folder for tools/test_files.js (tools/selftest.sh copies it in first):
- `tracks/c/lessons/c-01/tiles.chr` isn't text, so the lesson must not open it or save over it.
- `tracks/cpp/state.json` is damaged, so ACT must set it aside and say so.
- `tracks/nes/lessons/nes-01/main.s` is a folder, so saving the lesson's main.s fails and ACT must say so.
