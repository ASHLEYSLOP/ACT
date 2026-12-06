# Smoke test

A ten-minute check by hand before a release, after `tools/check.sh --app` passes. It covers what the
self-tests can't: the real tutor, real sounds and how things look. Build with `./build.sh` and open
`build.noindex/ACT.app`. If a step goes wrong, note what you did and what you saw.

## Getting in
1. The course screen shows. The arrow keys move between courses and Return picks one; the mouse works too.
2. On the tutor select screen, the arrow keys turn the carousel. Pick **None** and start.
3. The C course opens at its current lesson, and the tutor introduces it (this needs Claude Code signed in
   to your Claude plan).

## Writing and running code
4. Ask the tutor for a program that asks for your name and says hello. Its code goes into `main.c`; ⌘Z takes
   it out and ⇧⌘Z puts it back.
5. Run (⌘R). Type your name in the terminal and press Return: the program answers.
6. Change the program to loop forever (`while (1) {}`), run it, and press Stop (⌘.). It stops within a second.
7. Delete a semicolon and Build Only (⇧⌘B). The Problems list shows the error; clicking it puts the cursor on
   that line.
8. New File (⌘N), named `src/helper.c`. Its tab opens, and File › Show Lesson Files in Finder shows it inside
   a `src` folder.

## Lessons and keyboard
9. Click another lesson in the list on the right, then come back: your code is still there.
10. Press Tab until a file tab or a lesson has a focus ring, then Return: it opens.
11. Reset Lesson Code… asks first; Escape answers Cancel and nothing changes.

## Looks and sound
12. Preferences (⌘,): try two themes in light and dark. The Send button's text is readable in each.
13. Change Tutor Character… and pick Maya. Her replies type out with blips, and clicking the reply skips
    the typing.
14. With Reduce Motion on (System Settings › Accessibility › Display), the course screen's background stops
    scrolling and nothing shakes.

## Leaving
15. Quit (⌘Q) and open ACT again. Pick the C course: the same lesson opens with your code, and the panes keep
    their sizes.
