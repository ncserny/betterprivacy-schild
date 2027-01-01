#!/bin/sh
# Builds build/BetterPrivacy.app.
#
#   mac/build.sh                                   signs for this Mac only (ad hoc)
#   SIGN_IDENTITY="Developer ID Application: …" mac/build.sh     signs for distribution (then notarise the result)
#
# Needs Xcode's command line tools, Rust and the model files (cargo run -p schild-assets).
set -eu
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
[ -f model/libonnxruntime.dylib ] || cargo run --release -p schild-assets
cargo build --release -p schild-core
(cd mac && swift build -c release)

app=build/BetterPrivacy.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp mac/.build/release/BetterPrivacy "$app/Contents/MacOS/"
sed "s/VERSION/$version/" mac/Resources/Info.plist > "$app/Contents/Info.plist"
cp mac/Resources/AppIcon.icns mac/Resources/MenuBarIcon.png mac/Resources/MenuBarIcon@2x.png shared/strings.json "$app/Contents/Resources/"
cp -R mac/Resources/*.lproj "$app/Contents/Resources/"
# the model, ONNX Runtime and their licences
cp -R model "$app/Contents/Resources/model"
cp LICENSE "$app/Contents/Resources/LICENSE.txt"
cp NOTICE "$app/Contents/Resources/NOTICE.txt"

identity=${SIGN_IDENTITY:--}
if [ "$identity" = "-" ]; then
  codesign --force --sign - "$app/Contents/Resources/model/libonnxruntime.dylib"
  codesign --force --sign - "$app"
else
  # hardened runtime, as notarisation requires; the library carries the same signature, so it loads
  codesign --force --options runtime --timestamp --sign "$identity" "$app/Contents/Resources/model/libonnxruntime.dylib"
  codesign --force --options runtime --timestamp --sign "$identity" "$app"
fi
codesign --verify --strict "$app"
echo "built $app ($(du -sh "$app" | cut -f1))"
