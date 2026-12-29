#!/bin/bash
# Tests and builds popzlip in Blood on this Mac, and shows its popup for a moment. It writes only inside this folder.
# The one button it clicks runs a test extension that only compares two words. It never touches the clipboard. The settings window may flash, because this new app has no access yet.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
exec > >(tee build/check.log) 2>&1
[ "$(uname -sm)" = "Darwin arm64" ] || { echo "This needs an Apple silicon Mac."; exit 1; }
xcrun --find clang >/dev/null || { echo "Install Xcode's command line tools first: xcode-select --install"; exit 1; }
version=0.0.25
sum=d480f13c805a11a829297fd5dcc9cb0cef71fbcbbacae87725dd3edaabdbe566
blood=$(command -v blood || true)
if [ -z "$blood" ] || ! "$blood" --version 2>/dev/null | grep -qF "blood $version "; then
    blood="$PWD/.tools/blood-$version/blood"
    if [ ! -x "$blood" ]; then
        echo "Getting Blood $version into blood/.tools"
        mkdir -p "$(dirname "$blood")"
        file="blood-$version-macos-arm64.tar.gz"
        curl -fsSL -o ".tools/$file" "https://github.com/anomalyco/blood/releases/download/v$version/$file"
        echo "$sum  .tools/$file" | shasum -a 256 -c -
        tar xzf ".tools/$file" -C "$(dirname "$blood")"
    fi
fi
within() { perl -e 'alarm shift; exec @ARGV or die "cannot start $ARGV[0]\n"' "$@"; } # SECONDS COMMAND...

"$blood" --version
"$blood" pkg fetch
"$blood" check --all-errors
"$blood" test
app="$PWD/build/PopzlipBlood.app"
window="$app/Contents/Helpers/PopzlipSettings.app"
mkdir -p "$app/Contents/MacOS" "$window/Contents/MacOS" "$window/Contents/Resources"
"$blood" build popzlip.main --release -o "$app/Contents/MacOS/popzlip"
"$blood" build settings.main --release -o "$window/Contents/MacOS/settings"
info() {
    cat <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$1</string>
<key>CFBundleIdentifier</key><string>$2</string>
<key>CFBundleName</key><string>$3</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.3.0</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
${4:-}</dict></plist>
P
}
info popzlip com.fpc.popzlip.blood "Popzlip Blood" "<key>NSAppleEventsUsageDescription</key><string>Popzlip Blood saves the text you select to Notes and Drafts.</string>
" > "$app/Contents/Info.plist"
info settings com.fpc.popzlip.blood.settings "Popzlip Settings" > "$window/Contents/Info.plist"
cp -R licenses "$window/Contents/Resources/"
codesign --force --sign - --requirements '=designated => identifier "com.fpc.popzlip.blood.settings"' "$window"
codesign --force --sign - --requirements '=designated => identifier "com.fpc.popzlip.blood"' "$app"
codesign --verify --deep --strict "$app"
diff -r licenses "$window/Contents/Resources/licenses"
bin="$app/Contents/MacOS/popzlip"
if otool -L "$bin" | grep -q Metal; then echo "The popup's program loads Metal, which only the settings window needs."; failed=1; fi

echo "== the popup, on screen for a second"
within 15 "$bin" --simulate "Hello from Blood" --trace --exit-after 1000

echo "== an extension's button, pressed by the app itself"
export XDG_CONFIG_HOME="$PWD/tests/config"
"$bin" extensions
within 15 "$bin" --simulate Hello --trace --press 4 --exit-after 5000 2>&1 | tee build/extension.log
unset XDG_CONFIG_HOME
grep -q "A tick: done" build/extension.log || { echo "The extension did not run."; failed=1; }

old="${1:-$PWD/../../popzlip/scriptc/build/popzlip}"
if [ -x "$old" ] && [ "$(within 5 "$old" --version 2>/dev/null)" = "0.2.0-scriptc" ]; then
    echo "== the same texts in scriptc and Blood"
    for text in "12 * 8" "github.com" "me@example.com" "10/3" $'two\nlines' "你好 ™" "  "; do
        if [ "$(within 5 "$old" actions "$text")" = "$(within 5 "$bin" actions "$text")" ]; then echo "SAME: ${text//$'\n'/ }"
        else echo "DIFFERENT: ${text//$'\n'/ }"; failed=1; fi
    done
    echo "== speed: scriptc, then Blood"
    for one in "$old" "$bin" "$old" "$bin"; do within 60 "$one" bench-engine 200000 "https://github.com/vercel-labs/scriptc"; done
    echo "== size in bytes: scriptc, then Blood"
    stat -f %z "$old" "$bin"
    echo "== scriptc's popup"
    within 15 "$old" --simulate "Hello from scriptc" --trace --exit-after 1000
else
    echo "No scriptc build found, so there is nothing to compare with."
fi
[ -z "${failed:-}" ] || { echo "Something above did not pass."; exit 1; }
echo "All checks passed. Try it: open $app"
echo "Its settings window: $bin settings"
