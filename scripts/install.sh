#!/bin/sh
# Builds Pocket Deck, installs it as ~/Applications/Pocket Deck.app, and (re)starts it.
# Usage: sh scripts/install.sh [--no-launch]
set -eu
cd "$(dirname "$0")/.."

launch=1
for arg in "$@"; do
  case "$arg" in
    --no-launch) launch=0 ;;
    *) echo "install: unknown option $arg (usage: install.sh [--no-launch])" >&2; exit 2 ;;
  esac
done

npm install --silent
npm run --silent build
sh scripts/build-app.sh

# Sign with a certificate, so macOS keeps the Accessibility permission from one install to the next: it knows an
# ad-hoc signed app only by the hash of that very build, and a permission granted to one build doesn't carry to the
# next. POCKET_DECK_LOCAL_IDENTITY picks the identity; otherwise the first "Apple Development" one there is.
identity=${POCKET_DECK_LOCAL_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/^ *[0-9]*) \([0-9A-F]\{40\}\) "Apple Development: .*$/\1/p' | head -n 1)}
if [ -n "$identity" ]; then
  # Inside out: the executable, then the bundle (which seals the resources). With the hardened runtime, as
  # scripts/release.sh signs a release, so anything it would block shows up here first.
  codesign --force --options runtime -s "$identity" "build/Pocket Deck.app/Contents/MacOS/PocketDeck"
  codesign --force --options runtime -s "$identity" "build/Pocket Deck.app"
else
  echo "install: no Apple Development identity, so the app stays signed ad hoc and macOS asks for Accessibility again after each install" >&2
fi

target="$HOME/Applications/Pocket Deck.app"
# Quit a running copy first (it stops its plugins), so the new one starts clean.
if pgrep -xq PocketDeck; then
  osascript -e 'tell application id "me.alexcarvalho.pocketdeck" to quit'
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -xq PocketDeck || break
    sleep 1
  done
fi
mkdir -p "$HOME/Applications"
rm -rf "$target"
cp -R "build/Pocket Deck.app" "$target"
# Register it, so pocketdeck:// links open it.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$target"
[ "$launch" -eq 1 ] && open "$target"
echo "Pocket Deck is installed: $target"
