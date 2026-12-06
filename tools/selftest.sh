#!/bin/bash
# Runs one in-app self-test (a tools/test_*.js script) in the built app, with a scratch data folder so
# your real lessons are never touched. Prints the test's "TEST" lines, and fails if it reports
# "TEST FAIL", logs a page error, or doesn't finish.
#   ./build.sh && tools/selftest.sh tools/test_render.js [seconds to wait, default 60]
#   SEED=tools/fixtures/files tools/selftest.sh tools/test_files.js   (start from a prepared data folder)
set -euo pipefail
cd "$(dirname "$0")/.."
APP=build.noindex/ACT.app/Contents/MacOS/ACT
[ -x "$APP" ] || { echo "Build ACT first: ./build.sh"; exit 1; }
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# tools/devlog.js forwards the page's log lines to this terminal.
cat tools/devlog.js "$1" > "$WORK/test.js"
mkdir "$WORK/data"
if [ -n "${SEED:-}" ]; then cp -R "$SEED"/. "$WORK/data"/; fi
ACT_DATA_DIR="$WORK/data" ACT_SELFTEST="$WORK/test.js" "$APP" > "$WORK/log" 2>&1 &
PID=$!
# A test that logs "TEST QUIT" gets a quit request like the Dock's (an Apple Event), sent to this test's
# ACT only, never to another copy that's open.
quits=0
for _ in $(seq 1 "${2:-60}"); do
  sleep 1
  asked=$(grep -c "\[page\] TEST QUIT" "$WORK/log" || true)
  while [ "$quits" -lt "$asked" ]; do
    osascript -l JavaScript -e "ObjC.import('AppKit'); \$.NSRunningApplication.runningApplicationWithProcessIdentifier($PID).terminate" > /dev/null
    quits=$((quits + 1))
  done
  grep -q "TEST DONE" "$WORK/log" && break
done
kill "$PID" 2>/dev/null || true
wait "$PID" 2>/dev/null || true

# Monaco's "Canceled" promise rejections (from closing files) are expected noise.
grep -E "\[page\] (TEST|ERROR|REJECTION)" "$WORK/log" | grep -v "REJECTION cancel" || true
grep -q "TEST DONE" "$WORK/log" || { echo "The test didn't finish."; exit 1; }
if grep -qE "\[page\] (TEST FAIL|ERROR)" "$WORK/log"; then exit 1; fi
