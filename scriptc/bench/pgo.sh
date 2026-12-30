#!/usr/bin/env bash
set -euo pipefail

TS_DIR="$(cd "$(dirname "$0")/.." >/dev/null && pwd)"
OUT="$TS_DIR/build/pgo"
RUNS="${RUNS:-50}"
rm -rf "$OUT"
mkdir -p "$OUT/raw"
export LANG=en_US.UTF-8
cd "$TS_DIR"

PLAIN="$OUT/popzlip-plain"
INSTR="$OUT/popzlip-instr"
PGO="$OUT/popzlip-pgo"
PROFILE="$TS_DIR/bench/popzlip.profdata"
URL="https://github.com/vercel-labs/scriptc"
SCRIPTC=(bunx scriptc build src/main.ts --ffi native/ffi.json --strict)

MCP="$OUT/mcp.jsonl"
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"popclip_list_actions\",\"arguments\":{\"text\":\"$URL\"}}}" \
  >"$MCP"

flows() {
  "$1" config get search_engine >/dev/null
  "$1" --mcp <"$MCP" >/dev/null
  "$1" bench-engine 200000 "$URL" >/dev/null
  "$1" --simulate "Initial Line" --exit-after 300 >/dev/null 2>&1
}

echo "== plain build"
./build.sh >/dev/null
"${SCRIPTC[@]}" -o "$PLAIN" >/dev/null

echo "== instrumented build and profile run"
"${SCRIPTC[@]}" --profile-generate "$OUT/raw/popzlip-%p.profraw" -o "$INSTR" >/dev/null
flows "$INSTR"
bunx scriptc merge-profiles -o "$PROFILE" "$OUT"/raw/*.profraw >/dev/null

echo "== profile-guided build"
"${SCRIPTC[@]}" --profile-use "$PROFILE" -o "$PGO" 2>"$OUT/profile-match.txt" >/dev/null

echo "== hyperfine: CLI startup and MCP session"
hyperfine -N --warmup 5 --runs "$RUNS" --export-json "$OUT/startup.json" \
  -n plain "$PLAIN config get search_engine" \
  -n pgo "$PGO config get search_engine"
hyperfine -N --input "$MCP" --warmup 5 --runs "$RUNS" --export-json "$OUT/mcp.json" \
  -n plain "$PLAIN --mcp" \
  -n pgo "$PGO --mcp"

peak_rss_kb() { /usr/bin/time -l "$@" 2>&1 >/dev/null | awk '/maximum resident set size/ {printf "%d\n", $1 / 1024}'; }
popup_rss_kb() {
  "$@" >/dev/null 2>&1 &
  local pid=$!
  sleep 1.5
  local rss
  rss=$(ps -o rss= -p "$pid" | tr -d ' ')
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  echo "${rss:-0}"
}
popup_ms() {
  local all=()
  for _ in 1 2 3 4 5; do
    all+=("$("$1" --simulate "Initial Line" --trace --exit-after 200 2>&1 | awk '/startup to popup/ {print $5}')")
  done
  echo "${all[*]}"
}
engine_ns() {
  local all=()
  for _ in 1 2 3 4 5; do
    all+=("$("$1" bench-engine 200000 "$URL" | jq -r '.ns_per_op * 100 | round / 100')")
  done
  printf '%s\n' "${all[@]}" | sort -n | awk '{a[NR]=$1} END {print a[int((NR+1)/2)]}'
}

wall() { jq -r --arg n "$2" '.results[] | select(.name == $n) | .summary.time_wall_clock' "$1"; }
mean_ms() { wall "$1" "$2" | jq -r '"\(.mean * 1e5 | round / 100) ± \(.stddev * 1e5 | round / 100)"'; }
min_ms() { wall "$1" "$2" | jq -r '.min * 1e5 | round / 100'; }
minstr() { jq -r --arg n "$2" '.results[] | select(.name == $n) | .summary.instructions.mean / 1e4 | round / 100' "$1"; }

row() {
  local name=$1 bin=$2
  printf '%-34s %18s\n' "binary size (KB)" "$(($(stat -f %z "$bin") / 1024))"
  printf '%-34s %18s\n' "CLI startup mean (ms)" "$(mean_ms "$OUT/startup.json" "$name")"
  printf '%-34s %18s\n' "CLI startup min (ms)" "$(min_ms "$OUT/startup.json" "$name")"
  printf '%-34s %18s\n' "CLI startup instructions (M)" "$(minstr "$OUT/startup.json" "$name")"
  printf '%-34s %18s\n' "MCP 3-request session mean (ms)" "$(mean_ms "$OUT/mcp.json" "$name")"
  printf '%-34s %18s\n' "MCP session instructions (M)" "$(minstr "$OUT/mcp.json" "$name")"
  printf '%-34s %18s\n' "CLI peak RSS (MB)" "$(($(peak_rss_kb "$bin" config get search_engine) / 1024))"
  printf '%-34s %18s\n' "popup shown, resident (MB)" "$(($(popup_rss_kb "$bin" --simulate "Initial Line" --exit-after 5000) / 1024))"
  printf '%-34s %18s\n' "action engine, median of 5 (ns/op)" "$(engine_ns "$bin")"
  echo "startup to popup (ms, 5 runs): $(popup_ms "$bin")"
}

echo "== report"
{
  echo "scriptc $(bunx scriptc --version) plain vs profile-guided, same source, --strict"
  echo "date: $(date '+%Y-%m-%d %H:%M')  host: $(sysctl -n machdep.cpu.brand_string)  macOS $(sw_vers -productVersion)"
  echo "runs per hyperfine case: $RUNS. profile: config get, MCP session, bench-engine 200000, one --simulate popup"
  echo "profile match: $(tr '\n' ' ' <"$OUT/profile-match.txt")"
  echo
  echo "-- plain"
  row plain "$PLAIN"
  echo
  echo "-- profile-guided"
  row pgo "$PGO"
} | tee "$OUT/report.txt"
