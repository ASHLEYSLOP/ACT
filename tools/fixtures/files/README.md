A data folder for tools/test_files.js (tools/selftest.sh copies it in first):
- `tracks/c/lessons/c-01/tiles.chr` and `palette.pal` aren't text, so the lesson must not open them or save
  over them, and one chat note names both.
- `tracks/c/lessons/c-01/out/` is a build folder, so ACT doesn't list it.
- `tracks/c/lessons/c-03/main.c` is the lesson's only file and isn't UTF-8 (it's Windows-1252), so ACT
  must not open it, make an empty main.c in its place, or let anything else write to it.
- `tracks/cpp/state.json` is damaged, so ACT must set it aside and say so.
- `tracks/nes/lessons/nes-01/main.s` is a folder, not a file, so saving the lesson's main.s fails: ACT must
  say so and ask before you leave the lesson, so the changes aren't lost. The folder holds only a hidden
  file, which ACT doesn't list, so the lesson looks empty and ACT makes a new main.s.
- `tracks/nes/lessons/nes-03` is a file, not a folder, so the lesson can't be listed: ACT must say so and
  not take it for an empty lesson that needs a new main.s.
- `tracks/c/lessons/c-01/util.h` starts with a byte-order mark and mixes Windows and Mac line endings,
  which the editor evens out: opening the lesson must not rewrite it.
- `tracks/sgdk/chat.json` and `tracks/m68k/chat.json` are Latin-1, not UTF-8. ACT must keep a byte-for-byte
  copy of each before starting the chat fresh; the test makes m68k's copy fail, and then ACT must not
  save over it. (`.gitattributes` keeps git from changing these files' bytes.)
