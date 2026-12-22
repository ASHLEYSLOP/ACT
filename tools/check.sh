#!/bin/bash
# ACT's checks, cheapest first: formatting, lints, then tests. Stops at the first failure.
#   tools/check.sh         check everything
#   tools/check.sh --fix   apply the formatters first
#   tools/check.sh --app   also build the app and run the in-app self-tests
# Needs Rust (Homebrew rustup), Biome and Ruff (brew install biome ruff), and one ./build.sh run
# first (./build.sh --stage-only is enough without --app), because compiling the Rust code embeds
# build.noindex/web. The same checks, without --app, run on GitHub for every pull request
# (.github/workflows/check.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:$PATH"

for arg in "$@"; do
  case "$arg" in
    --fix) FIX=1 ;;
    --app) APP=1 ;;
    *) echo "Unknown option $arg"; exit 1 ;;
  esac
done

if [ -n "${FIX:-}" ]; then
  (cd src-tauri && cargo fmt)
  biome format --write
  ruff format tools
fi

echo "== Rust: format and lints"
(cd src-tauri && cargo fmt --check)
# Any Clippy warning fails the check (audit ACT-B17).
(cd src-tauri && cargo clippy --all-targets --locked --quiet -- -D warnings)

echo "== JavaScript and CSS: format and lints (Biome)"
biome check

echo "== Vendored libraries: each main file matches web/vendor/MANIFEST.md"
sed -n 's/^| [^|]* | [^|]* | [^|]* | [^|]* | `\([^`]*\)` | `\([0-9a-f]*\)` |$/\2  web\/vendor\/\1/p' web/vendor/MANIFEST.md |
  shasum -a 256 -c --quiet

echo "== The app's full name: web/index.html's <title> matches Cargo.toml's description (review FR09)"
FULL=$(sed -n 's/^description = "\(.*\)".*$/\1/p' src-tauri/Cargo.toml | head -1)
TITLE=$(sed -n 's/^ *<title>\(.*\)<\/title>$/\1/p' web/index.html | head -1)
[ -n "$FULL" ] && [ "$FULL" = "$TITLE" ] || {
  echo "Cargo.toml says \"$FULL\" but web/index.html's <title> says \"$TITLE\""
  exit 1
}

echo "== Python tools: format and lints (Ruff)"
ruff format --check tools
ruff check tools

echo "== Tests: Rust unit tests, then the JavaScript characterization tests"
(cd src-tauri && cargo test --locked --quiet)
tools/test_js.sh

if [ -n "${APP:-}" ]; then
  echo "== In-app self-tests"
  ./build.sh > /dev/null
  tools/selftest.sh tools/test_render.js
  tools/selftest.sh tools/test_actions.js 90
  SEED=tools/fixtures/files tools/selftest.sh tools/test_files.js
  tools/selftest.sh tools/test_stop.js 120
  SEED=tools/fixtures/sinks tools/selftest.sh tools/test_sinks.js
  tools/selftest.sh tools/test_lessons.js 180
  tools/selftest.sh tools/test_editor.js 90
  tools/selftest.sh tools/test_vn.js 120
  tools/selftest.sh tools/test_idle.js 120
fi

echo "All checks passed."
