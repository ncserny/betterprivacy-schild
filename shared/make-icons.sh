#!/bin/sh
# Renders the BetterPrivacy shield (extension/static/icons/icon.svg) into the icons of the desktop apps. The
# results are checked in; run this again only when the logo changes. Needs ImageMagick and, for the .icns, a Mac.
set -eu
cd "$(dirname "$0")/.."
svg=extension/static/icons/icon.svg
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
magick -background none -density 2000 "$svg" -resize 1024x1024 "$tmp/shield.png"

# Mac app icon: the shield on a white rounded square, with the margins macOS icons keep.
magick -size 1024x1024 xc:none -fill white -draw "roundrectangle 100,100 924,924 185,185" \
  \( "$tmp/shield.png" -resize 540x540 \) -gravity center -composite "$tmp/app.png"
set=$tmp/AppIcon.iconset
mkdir "$set"
for size in 16 32 128 256 512; do
  magick "$tmp/app.png" -resize ${size}x${size} "$set/icon_${size}x${size}.png"
  magick "$tmp/app.png" -resize $((size * 2))x$((size * 2)) "$set/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$set" -o mac/Resources/AppIcon.icns

# Menu bar: the shield alone in black, used as a template image so macOS tints it.
magick "$tmp/shield.png" -alpha extract -background black -alpha shape -resize 18x18 mac/Resources/MenuBarIcon.png
magick "$tmp/shield.png" -alpha extract -background black -alpha shape -resize 36x36 mac/Resources/MenuBarIcon@2x.png

# Windows: one .ico for the program file and the notification area.
magick "$tmp/shield.png" -define icon:auto-resize=256,64,48,40,32,24,20,16 windows/assets/app.ico
