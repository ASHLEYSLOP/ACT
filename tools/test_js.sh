#!/bin/bash
# Characterization tests for the page's pure logic: what the tutor is told, and how its markup is
# parsed (cases in tools/js-cases.js). They run in macOS's built-in JavaScript engine, so no Node is
# needed, and compare each case's output with its saved copy in tools/js-golden/. They pin today's
# behavior: when a change is intended, check the difference, then run with --update to save it.
set -euo pipefail
cd "$(dirname "$0")/.."
JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

"$JSC" tools/js-cases.js -- "$PWD" | awk -v dir="$OUT" '/^@@@ case /{ file = dir "/" $3 ".txt"; next } { print > file }'

if [ "${1:-}" = "--update" ]; then
  rm -rf tools/js-golden
  cp -R "$OUT" tools/js-golden
  echo "Saved $(ls tools/js-golden | wc -l | tr -d ' ') cases to tools/js-golden."
  exit 0
fi
diff -ru tools/js-golden "$OUT"
echo "JavaScript characterization tests passed ($(ls "$OUT" | wc -l | tr -d ' ') cases)."
