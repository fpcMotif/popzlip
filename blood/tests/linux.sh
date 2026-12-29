#!/bin/bash
# The tests that need the pretend Mac: the whole app on scripted events, then the comparison with scriptc.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(uname)" = Linux ] || { echo "This is for Linux. On a Mac, run ./check.sh."; exit 1; }
blood build popzlip.main --release -o build/popzlip
export XDG_CONFIG_HOME=/nonexistent
diff tests/daemon.expected <(POPZLIP_FAKE=tests/daemon.txt build/popzlip 2>&1)
echo "The app did what tests/daemon.expected says."
diff tests/extensions.expected <(SHELL=/bin/bash XDG_CONFIG_HOME=$PWD/tests/config POPZLIP_FAKE=tests/extensions.txt build/popzlip 2>&1)
echo "The extensions did what tests/extensions.expected says."
diff tests/look.expected <(POPZLIP_FAKE=tests/look.txt build/popzlip 2>&1)
echo "The popup came at once and stayed closed when tests/look.expected says so."
rm -rf build/changes && mkdir -p build/changes/popzlip && cp -R tests/config/popzlip/extensions build/changes/popzlip/
diff tests/changes.expected <(SHELL=/bin/bash XDG_CONFIG_HOME=$PWD/build/changes POPZLIP_FAKE=tests/changes.txt build/popzlip --trace 2>&1 | sed "s|$PWD/||")
echo "Changed settings were used when tests/changes.expected says."
[ "$(XDG_CONFIG_HOME=$PWD/build/changes/new build/popzlip config set theme blood 2>&1 >/dev/null)" = "mac: tell changed" ]
echo "A setting changed by a command reached the running app."
[ "$(POPZLIP_FAKE=/dev/null build/popzlip settings 2>&1)" = "mac: open settings" ]
[ "$(build/popzlip settings 2>&1 || echo "exit $?")" = "mac: open settings
Could not open Popzlip Settings. Run the popzlip that is inside PopzlipBlood.app.
exit 1" ]
echo "The settings command opened the window, or said why not."
pids=()
for seed in 1 2 3 4; do bun tests/parity.ts build/popzlip 15000 "$seed" & pids+=($!); done
for pid in "${pids[@]}"; do wait "$pid"; done
