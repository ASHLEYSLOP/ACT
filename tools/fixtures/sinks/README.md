A data folder for tools/test_sinks.js (tools/selftest.sh copies it in first). Each value below is
damaged or hand-edited, and many try to run code when put into the page (by setting `window.__xss`):
- `settings.json`: the font size (shown in Preferences), your avatar, a name that's a number, and a
  color scheme named `constructor`.
- `tracks/c/chat.json`: a message id with markup, a number for an id, two messages with one id, a
  message whose text isn't text, and a reply that dresses text up as one of ACT's lesson chips.
- `tracks/c/state.json`: `added` is an object whose `length` is markup (it used to reach the course
  list's lesson count).
