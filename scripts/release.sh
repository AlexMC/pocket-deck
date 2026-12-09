#!/bin/sh
# Builds "build/Pocket Deck-<version>.dmg": the app plus an Applications link.
# With POCKET_DECK_SIGN_IDENTITY (a "Developer ID Application: …" identity, name or SHA-1) and
# POCKET_DECK_NOTARY_PROFILE (an `xcrun notarytool store-credentials` profile), the app is signed with the
# hardened runtime and a secure timestamp, and the DMG is signed, notarized and stapled.
# Without them, the app is signed ad hoc and the DMG is for testing only.
# Usage: sh scripts/release.sh
set -eu
cd "$(dirname "$0")/.."

fail() {
  printf 'release: %s\n' "$1" >&2
  exit 1
}

identity=${POCKET_DECK_SIGN_IDENTITY:-}
profile=${POCKET_DECK_NOTARY_PROFILE:-}
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" app/Info.plist)
app="build/Pocket Deck.app"
dmg="build/Pocket Deck-$version.dmg"

# Check the signing setup before building anything.
signed=0
if [ -n "$identity" ] || [ -n "$profile" ]; then
  [ -n "$identity" ] || fail "POCKET_DECK_NOTARY_PROFILE is set but POCKET_DECK_SIGN_IDENTITY isn't: set both for a Developer ID release, or neither for a test build"
  [ -n "$profile" ] || fail "POCKET_DECK_SIGN_IDENTITY is set but POCKET_DECK_NOTARY_PROFILE isn't: set both for a Developer ID release, or neither for a test build"
  identities=$(security find-identity -v -p codesigning)
  matches=$(printf '%s\n' "$identities" | grep -F -- "$identity" || true)
  [ -n "$matches" ] || fail "no valid code signing identity matches \"$identity\" in your keychains. \`security find-identity -v -p codesigning\` lists:
$identities"
  [ "$(printf '%s\n' "$matches" | wc -l | tr -d ' ')" -eq 1 ] || fail "\"$identity\" matches several identities; use its full name or SHA-1 hash:
$matches"
  case "$matches" in
    *"Developer ID Application:"*) ;;
    *) fail "\"$identity\" isn't a Developer ID Application identity: $matches" ;;
  esac
  xcrun notarytool history --keychain-profile "$profile" >/dev/null 2>&1 \
    || fail "notarytool can't use the keychain profile \"$profile\" (missing, or no network). Create it with: xcrun notarytool store-credentials \"$profile\""
  signed=1
fi

npm run --silent build
sh scripts/build-app.sh

if [ "$signed" -eq 1 ]; then
  # Inside out: the executable, then the bundle (which seals the resources).
  codesign --force --options runtime --timestamp -s "$identity" "$app/Contents/MacOS/PocketDeck"
  codesign --force --options runtime --timestamp -s "$identity" "$app"
  codesign --verify --strict --deep --verbose=2 "$app"
fi

staging=$(mktemp -d "${TMPDIR:-/tmp}/pocket-deck-dmg.XXXXXX")
trap 'rm -rf "$staging"' EXIT
ditto "$app" "$staging/Pocket Deck.app"
ln -s /Applications "$staging/Applications"
rm -f "$dmg"
hdiutil create -quiet -volname "Pocket Deck" -srcfolder "$staging" -format UDZO -ov "$dmg"

if [ "$signed" -eq 0 ]; then
  echo "Built $dmg"
  echo "FOR TESTING ONLY: the app is signed ad hoc and not notarized, so Gatekeeper blocks it on other Macs."
  echo "For a release, set POCKET_DECK_SIGN_IDENTITY and POCKET_DECK_NOTARY_PROFILE."
  exit 0
fi

codesign --force --timestamp -s "$identity" "$dmg"
result=$(xcrun notarytool submit "$dmg" --keychain-profile "$profile" --wait --output-format plist)
status=$(printf '%s' "$result" | plutil -extract status raw -o - - 2>/dev/null || true)
if [ "$status" != "Accepted" ]; then
  submission=$(printf '%s' "$result" | plutil -extract id raw -o - - 2>/dev/null || true)
  if [ -n "$submission" ]; then xcrun notarytool log "$submission" --keychain-profile "$profile" >&2 || true; fi
  fail "notarization ended with status \"${status:-unknown}\""
fi
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature --verbose "$dmg"
echo "Built $dmg: Developer ID signed, notarized and stapled."
