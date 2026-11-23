#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

DELAYS=("$@")
[ ${#DELAYS[@]} -gt 0 ] || DELAYS=(45 30 20 10 5 0)
TRIALS="${TRIALS:-20}"
OUT=build/bench/grab-delay
BIN=build/PopzlipTS.app/Contents/MacOS/popzlip
GESTURE="$OUT/gesture"
SAMPLE="$OUT/grab-delay-sample.txt"

if pgrep -xq PopClip; then
  echo "Quit PopClip first. It reacts to the same selections and its popup can take the next click." >&2
  exit 1
fi
if pgrep -fq 'MacOS/popzlip'; then
  echo "Quit the running popzlip daemon first." >&2
  exit 1
fi

mkdir -p "$OUT"
swiftc -O bench/gesture.swift -o "$GESTURE"
[ -x "$BIN" ] || bash build.sh >/dev/null
if [ "$("$GESTURE" trusted)" != "true" ]; then
  echo "This terminal needs Accessibility access (System Settings > Privacy & Security > Accessibility)." >&2
  exit 1
fi

words=(alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo)
: >"$SAMPLE"
for line in $(seq 1 120); do
  printf '%s %s %s %s %s %s %s %s %s %s %s %s\n' "$line" "${words[@]:$((line % 6)):11}" >>"$SAMPLE"
done

daemon=""
cleanup() {
  [ -n "$daemon" ] && kill "$daemon" 2>/dev/null || true
  osascript -e 'tell application "TextEdit" to close (every window whose name is "grab-delay-sample.txt") saving no' >/dev/null 2>&1 || true
}
trap cleanup EXIT

open -a TextEdit "$SAMPLE"
sleep 1.5
osascript -e 'tell application "TextEdit" to activate' \
  -e 'tell application "TextEdit" to set index of (first window whose name is "grab-delay-sample.txt") to 1' >/dev/null
sleep 0.8
read -r left top width height < <("$GESTURE" textframe)
height=$((height < 420 ? height : 420))
echo "text area: x=$left y=$top w=$width h=$height"
echo "Hands off the mouse and keyboard until the results table prints."

grab_line() {
  { grep '^\[popzlip\] grab' "$1" || true; } | sed -n "$2p"
}

summary="$OUT/results.txt"
printf '%-10s %8s %8s %8s %8s %8s %18s\n' "delay_ms" "trials" "seen" "match" "short" "empty" "mouse-up->popup" | tee "$summary"
for delay in "${DELAYS[@]}"; do
  log="$OUT/delay-$delay.log"
  "$BIN" --trace --grab-delay "$delay" >"$log" 2>&1 &
  daemon=$!
  for _ in $(seq 1 50); do
    grep -q 'daemon active' "$log" && break
    sleep 0.1
  done
  grep -q 'daemon active' "$log" || { echo "daemon did not start; see $log" >&2; exit 1; }

  RANDOM=42
  seen=0 match=0 short=0 empty=0
  : >"$log.trials"
  for trial in $(seq 1 "$TRIALS"); do
    before=$(grep -c '^\[popzlip\] grab' "$log" || true)
    x1=$((left + 20 + RANDOM % (width / 2)))
    y1=$((top + 20 + RANDOM % (height - 60)))
    if [ $((trial % 2)) -eq 0 ]; then
      "$GESTURE" dclick "$x1" "$y1"
    else
      x2=$((x1 + 60 + RANDOM % (width / 2 - 40)))
      y2=$((y1 + (RANDOM % 3) * 16))
      "$GESTURE" drag "$x1" "$y1" "$x2" "$y2"
    fi
    sleep 0.4
    settled=$("$GESTURE" sellen)
    line=$(grab_line "$log" $((before + 1)))
    grabbed=none
    if [[ "$line" =~ ([0-9]+)\ chars ]]; then
      grabbed=${BASH_REMATCH[1]}
    elif [ -n "$line" ]; then
      grabbed=0
    fi
    echo "trial=$trial settled=$settled grabbed=$grabbed" >>"$log.trials"
    if [ "$grabbed" != none ]; then
      seen=$((seen + 1))
      if [ "$grabbed" -eq "$settled" ]; then
        match=$((match + 1))
      elif [ "$grabbed" -eq 0 ]; then
        empty=$((empty + 1))
      elif [ "$grabbed" -lt "$settled" ]; then
        short=$((short + 1))
      fi
    fi
    "$GESTURE" escape
    sleep 0.15
  done
  kill "$daemon" 2>/dev/null || true
  wait "$daemon" 2>/dev/null || true
  daemon=""
  latency=$(awk '/mouse-up to popup/ { for (i = 1; i <= NF; i++) if ($i == "popup") { sum += $(i + 1); n++ } } END { if (n) printf "%.1f ms", sum / n; else print "-" }' "$log")
  printf '%-10s %8s %8s %8s %8s %8s %18s\n' "$delay" "$TRIALS" "$seen" "$match" "$short" "$empty" "$latency" | tee -a "$summary"
done
echo "per-trial detail: $OUT/delay-*.log.trials"
