#!/bin/bash
# ACT's checks, cheapest first: formatting, lints, then tests. Stops at the first failure.
#   tools/check.sh         check everything
#   tools/check.sh --fix   apply the formatters first
# Needs Rust (Homebrew rustup), Biome and Ruff (brew install biome ruff), and one ./build.sh run
# first, because compiling the Rust code embeds build.noindex/web.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:$PATH"

if [ "${1:-}" = "--fix" ]; then
  (cd src-tauri && cargo fmt)
  biome format --write
  ruff format tools
fi

echo "== Rust: format and lints"
(cd src-tauri && cargo fmt --check)
(cd src-tauri && cargo clippy --all-targets --quiet)

echo "== JavaScript and CSS: format and lints (Biome)"
biome check

echo "== Python tools: format and lints (Ruff)"
ruff format --check tools
ruff check tools

echo "== Tests: Rust unit tests, then the JavaScript characterization tests"
(cd src-tauri && cargo test --quiet)
tools/test_js.sh

echo "All checks passed."
