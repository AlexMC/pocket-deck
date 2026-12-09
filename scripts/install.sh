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
