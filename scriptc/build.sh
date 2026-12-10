#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p build
clang -fobjc-arc -O2 -mmacosx-version-min=15.0 -Wall -Werror -c native/shim.m -o build/shim.o
rm -f build/libpopzlip_shim.a
ar rcs build/libpopzlip_shim.a build/shim.o
bunx scriptc build src/main.ts --ffi native/ffi.json --strict -o build/popzlip >/dev/null

app=build/PopzlipTS.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp bundle/Info.plist "$app/Contents/Info.plist"
cp build/popzlip "$app/Contents/MacOS/popzlip"
bundle_id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' bundle/Info.plist)
codesign --force --sign - --requirements "=designated => identifier \"$bundle_id\"" "$app" >/dev/null 2>&1
echo "built build/popzlip and $app"
