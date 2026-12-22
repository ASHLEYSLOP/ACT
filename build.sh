#!/bin/bash
# Builds ACT.app (named by productName in src-tauri/tauri.conf.json) into ./build.noindex: the web app
# in ./web, wrapped by the Tauri (Rust) shell in ./src-tauri. (The .noindex suffix keeps Spotlight and
# Launchpad from listing the build copy.)
# Pass --install to also install it in /Applications, --zip to also make the zip to upload for
# downloading, or --stage-only to only stage the page (step 1), which is all `cargo check`,
# `cargo clippy` and `cargo test` need (tools/check.sh, the CI checks).
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:$PATH"
# cargo builds with the Rust version in rust-toolchain.toml (review FR09).

# 1. The page, plus files generated from the curriculum and the characters. Tauri embeds this
#    folder into the program when it compiles.
STAGE="build.noindex/web"
mkdir -p build.noindex
rm -rf "$STAGE"
cp -R web "$STAGE"
# Everything in web/ goes into the app, so a file git doesn't know about is named here (audit ACT-B16).
UNTRACKED=$(git ls-files --others --exclude-standard web 2>/dev/null || true)
if [ -n "$UNTRACKED" ]; then
  echo "Note: these files in web/ aren't in git, but they go into the app:"
  echo "$UNTRACKED" | sed 's/^/  /'
fi
{ printf 'window.ACT_ROADMAPS = '; cat curriculum/roadmaps.json; printf ';\n'; } > "$STAGE/js/roadmaps.js"
python3 -I - "$STAGE/js/characters-data.js" <<'PY'
import json, sys, pathlib
out = []
for d in sorted(pathlib.Path("web/characters").iterdir()):
    cj, aj = d / "character.json", d / "atlas.json"
    if cj.exists() and aj.exists():
        c = json.loads(cj.read_text())
        c["atlas"] = json.loads(aj.read_text())
        out.append(c)
pathlib.Path(sys.argv[1]).write_text("window.ACT_CHARACTERS = " + json.dumps(out) + ";\n")
PY

if [ "${1:-}" = "--stage-only" ]; then
  echo "Staged $STAGE"
  exit 0
fi

# 2. The program.
# --locked: exactly the crate versions in Cargo.lock, never newly resolved ones (audit ACT-B16).
# Rust writes the source paths of ACT and its crates into the program (for panic messages), and they
# name this Mac's home folder. The remaps swap them for /home, /cargo and /act; when several match,
# rustc uses the last, so the general one comes first. CARGO_ENCODED_RUSTFLAGS keeps a path with
# spaces in one piece (and replaces any RUSTFLAGS you've set).
SEP=$'\x1f'
REMAP="--remap-path-prefix=$HOME=/home${SEP}--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
REMAP="$REMAP${SEP}--remap-path-prefix=$PWD=/act"
(cd src-tauri && CARGO_ENCODED_RUSTFLAGS="$REMAP" cargo build --release --locked --quiet)

# 3. The app bundle.
# The version lives in one place, src-tauri/Cargo.toml; the name and the bundle id in
# src-tauri/tauri.conf.json (Tauri keeps the window's place in a folder named after the id).
NAME=$(python3 -I -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["productName"])')
APP="build.noindex/$NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp src-tauri/target/release/act "$APP/Contents/MacOS/$NAME"
cp Resources/Info.plist "$APP/Contents/Info.plist"
PLIST="$APP/Contents/Info.plist"
plutil -replace CFBundleName -string "$NAME" "$PLIST"
plutil -replace CFBundleDisplayName -string "$NAME" "$PLIST"
plutil -replace CFBundleExecutable -string "$NAME" "$PLIST"
VERSION=$(sed -n 's/^version = "\(.*\)"$/\1/p' src-tauri/Cargo.toml | head -1)
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PLIST"
plutil -replace CFBundleVersion -string "$VERSION" "$PLIST"
BUNDLE_ID=$(python3 -I -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["identifier"])')
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$PLIST"
# The tutor's reference library (lesson roadmaps + researched notes).
K="$APP/Contents/Resources/knowledge"
mkdir -p "$K/genesis" "$K/nes"
cp -R curriculum "$K/curriculum"
cp knowledge/research_notes/"Genesis 68k programming library"/*.md "$K/genesis/"
if [ -f "knowledge/reports/Genesis 68k programming library.md" ]; then
  cp "knowledge/reports/Genesis 68k programming library.md" "$K/genesis/00-overview.md"
fi
cp knowledge/research_notes/"NES 6502 programming library"/*.md "$K/nes/"
if [ ! -f Resources/AppIcon.icns ]; then python3 -I tools/make_icon.py; fi
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
# ACT's first icon, offered as "Original" in Preferences > App icon.
cp Resources/OriginalIcon.png "$APP/Contents/Resources/OriginalIcon.png"
codesign --force --sign - "$APP" >/dev/null
echo "Built $APP"

if [ "${1:-}" = "--install" ]; then
  DEST="/Applications"
  [ -w "$DEST" ] || DEST="$HOME/Applications"
  mkdir -p "$DEST"
  rm -rf "${DEST:?}/$NAME.app"
  cp -R "$APP" "$DEST/"
  echo "Installed to $DEST/$NAME.app"
fi

if [ "${1:-}" = "--zip" ]; then
  ZIP="build.noindex/$NAME-$VERSION-mac-$(uname -m).zip"
  rm -f "$ZIP"
  # Nothing that goes out may name this Mac's home folder (and with it the account name).
  LEFT=$(grep -r -a -l -F "$HOME" "$APP" || true)
  if [ -n "$LEFT" ]; then
    echo "Not zipped: these files in $APP still contain $HOME:"
    echo "$LEFT" | sed 's/^/  /'
    exit 1
  fi
  # ditto keeps the bundle as it is (its signature included), the way Finder's Compress does.
  ditto -c -k --keepParent "$APP" "$ZIP"
  echo "Made $ZIP"
fi
