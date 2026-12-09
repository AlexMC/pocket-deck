#!/bin/sh
# Builds the Swift app and assembles "build/Pocket Deck.app" around build/host.mjs and build/ui/.
# Usage: sh scripts/build-app.sh [--allow-missing-host]
set -eu
cd "$(dirname "$0")/.."

allow_missing_host=0
for arg in "$@"; do
  case "$arg" in
    --allow-missing-host) allow_missing_host=1 ;;
    *) echo "build-app: unknown option $arg (usage: build-app.sh [--allow-missing-host])" >&2; exit 2 ;;
  esac
done

if [ ! -f build/host.mjs ] && [ "$allow_missing_host" -eq 0 ]; then
  echo "build-app: build/host.mjs is missing; build the host first (npm run build)" >&2
  exit 1
fi

swift build -c release --package-path app
bin_dir=$(swift build -c release --package-path app --show-bin-path)

app="build/Pocket Deck.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin_dir/PocketDeck" "$app/Contents/MacOS/PocketDeck"
cp app/Info.plist "$app/Contents/Info.plist"
cp app/AppIcon.icns "$app/Contents/Resources/AppIcon.icns"
if [ -f build/host.mjs ]; then
  cp build/host.mjs "$app/Contents/Resources/host.mjs"
  if [ -f build/host.mjs.map ]; then cp build/host.mjs.map "$app/Contents/Resources/host.mjs.map"; fi
else
  echo "build-app: warning: no build/host.mjs; the app will start without a host" >&2
fi
if [ -d build/ui ]; then
  cp -R build/ui "$app/Contents/Resources/ui"
else
  echo "build-app: warning: no build/ui; the panel will be empty" >&2
fi

codesign --force --deep -s - "$app"

echo "Built $app"
