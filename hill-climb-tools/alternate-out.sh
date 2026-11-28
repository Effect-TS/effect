#!/usr/bin/env bash
# Alternating hostperf chunks on head and on the main worktree (tmp/bundle-base),
# written outside the measured checkout: alternate.sh HEAD_DIR OUT_DIR TOOLS_DIR [chunks] [rounds]
set -uo pipefail
head="$(realpath "$1")"; mkdir -p "$2"; out="$(realpath "$2")"; tools="$(realpath "$3")"
chunks="${4:-8}"; rounds="${5:-5}"; first="${6:-1}"
run() {
  echo "$(date +%T) $1 chunk $2, load $(cut -d' ' -f1-3 /proc/loadavg)" >> "$out/alternate.log"
  (cd "$3" && pnpm hostperf --host node,bun,chromium --rounds "$rounds" --out "$out/chunk-$1-$2.json") >> "$out/alternate.log" 2>&1
}
for i in $(seq "$first" "$((first + chunks - 1))"); do
  # Swap the order every chunk so neither side always runs first
  if [ $((i % 2)) -eq 1 ]; then run head "$i" "$head"; run main "$i" "$head/tmp/bundle-base"
  else run main "$i" "$head/tmp/bundle-base"; run head "$i" "$head"; fi
done
cd "$tools"
node hill-climb-tools/merge-reports.ts "$out/hostperf-head.json" "$out"/chunk-head-*.json
node hill-climb-tools/merge-reports.ts "$out/hostperf-main-alternating.json" "$out"/chunk-main-*.json
node hill-climb-tools/compare-reports.ts "$out/hostperf-main-alternating.json" "$out/hostperf-head.json" > "$out/hostperf-vs-main-alternating.txt"
echo "$(date +%T) done" >> "$out/alternate.log"
