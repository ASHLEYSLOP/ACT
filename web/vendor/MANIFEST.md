# Vendored libraries

These are copied in by hand (ACT has no package manager). To update one: replace its files, update its
row here (version, source, SHA-256 of the main file), then run `tools/check.sh --app`.

| Library | Version | License | Source | Main file | SHA-256 of the main file |
|---|---|---|---|---|---|
| DOMPurify | 3.5.1 | MPL-2.0 or Apache-2.0 (`dompurify/LICENSE`) | npm `dompurify@3.5.1`, via cdn.jsdelivr.net | `dompurify/purify.min.js` | `a13be6d8a4a810f42894a3112b219d642e403146100afee22d923a0ae9476d64` |
| marked | 12.0.2 | MIT (`marked/LICENSE.md`) | npm `marked@12.0.2` | `marked/marked.min.js` | `15fabce5b65898b32b03f5ed25e9f891a729ad4c0d6d877110a7744aa847a894` |
| Monaco Editor | 0.52.2 | MIT (`monaco/LICENSE`) | npm `monaco-editor@0.52.2`, `min/vs` | `monaco/vs/editor/editor.main.js` | `90b588bc0b624e24052a576e1bcab2eaffec7bc666895188862eebd9c9745782` |

## Before upgrading (audit ACT-F23)

- **marked:** `web/js/chat.js` overrides the renderer with marked 12's API (plain values). From marked 13 the
  methods get token objects, so those overrides must be rewritten in the same change.
- **Monaco:** `web/js/editor.js` draws highlights with `deltaDecorations`, which Monaco has deprecated in
  favor of `createDecorationsCollection`; move to that when Monaco is upgraded. Monaco's 81 unused
  `basic-languages` folders are left as shipped.
