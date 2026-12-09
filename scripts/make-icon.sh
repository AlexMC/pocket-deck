#!/bin/sh
# Makes app/AppIcon.icns from app/AppIcon.svg. Run it after changing the SVG; the .icns is kept in the repo, so
# building the app doesn't need rsvg-convert (brew install librsvg).
set -eu
cd "$(dirname "$0")/.."

set_dir=$(mktemp -d)/AppIcon.iconset
mkdir -p "$set_dir"
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" app/AppIcon.svg -o "$set_dir/icon_${size}x${size}.png"
  rsvg-convert -w $((size * 2)) -h $((size * 2)) app/AppIcon.svg -o "$set_dir/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$set_dir" -o app/AppIcon.icns
rm -rf "$(dirname "$set_dir")"
echo "Made app/AppIcon.icns"
