#!/usr/bin/env bash
# Alternating head/main hostperf chunks, run as parallel lanes: each lane measures
# one host on its own CPUs and alternates head and main within itself, so both
# sides of a lane see the same load. Every lane has its own detached worktrees at
# the head and base commits, because `pnpm hostperf` rebuilds into a fixed
# tmp/hostperf/bundle in the checkout it runs from.
#
#   hill-climb-tools/alternate-lanes.sh HEAD_DIR BASE_DIR OUT_DIR [lanes per host] [chunks per lane] [rounds per chunk]
#
# Run inside `nix develop` from the tools worktree. HEAD_DIR and BASE_DIR must be
# committed, installed checkouts (BASE_DIR is usually HEAD_DIR/tmp/bundle-base).
# Rounds per side and host = lanes * chunks * rounds (defaults: 2 * 2 * 5 = 20).
# Writes OUT_DIR/hostperf-head.json, OUT_DIR/hostperf-main-alternating.json,
# OUT_DIR/hostperf-vs-main-alternating.txt and the per-chunk log in OUT_DIR/alternate.log.
set -uo pipefail
headDir="$(realpath "$1")"; baseDir="$(realpath "$2")"; mkdir -p "$3"; out="$(realpath "$3")"
lanes="${4:-2}"; chunks="${5:-2}"; rounds="${6:-5}"
tools="$(pwd)"
headSha="$(git -C "$headDir" rev-parse HEAD)"; baseSha="$(git -C "$baseDir" rev-parse HEAD)"
laneRoot="$(dirname "$headDir")/hostperf-lanes"
mkdir -p "$laneRoot"
: > "$out/alternate.log"
log() { echo "$(date +%T) $*, load $(cut -d' ' -f1-3 /proc/loadavg)" >> "$out/alternate.log"; }

# A real node_modules directory of symlinks stays ignored by `node_modules/`, so the
# report does not mark the worktree dirty. pnpm's pre-run dependency check does not
# accept the links, so the lanes skip it.
linkModules() {
  for dir in node_modules packages/effect/node_modules; do
    mkdir -p "$2/$dir"
    for entry in "$1/$dir"/* "$1/$dir"/.[!.]*; do [ -e "$entry" ] && ln -s "$entry" "$2/$dir/"; done
  done
}
worktree() {
  git -C "$headDir" worktree add --force --detach "$2" "$1" > /dev/null 2>&1 && linkModules "$3" "$2"
}

# CPUs per lane: Chromium runs browser, GPU and renderer processes and Bun runs JIT
# threads beside the benchmark, so they get three. The defaults fill CPUs 0-15.
cpus() { case "$1" in node) echo 2 ;; *) echo 3 ;; esac; }
next=0
lane() {
  local host="$1" n="$2" set="$3"
  local head="$laneRoot/head-$host-$n" main="$laneRoot/main-$host-$n"
  for c in $(seq "$chunks"); do
    # Swap the order every chunk, and start neighbouring lanes on opposite sides
    if [ $(((c + n) % 2)) -eq 0 ]; then order="head main"; else order="main head"; fi
    for side in $order; do
      if [ "$side" = head ]; then dir="$head"; else dir="$main"; fi
      log "$side $host lane $n chunk $c on CPUs $set"
      (cd "$dir" && taskset -c "$set" pnpm --config.verify-deps-before-run=false hostperf --host "$host" --rounds "$rounds" \
        --out "$out/chunk-$side-$host-$n-$c.json") >> "$out/lane-$host-$n.log" 2>&1 \
        || log "FAILED $side $host lane $n chunk $c"
    done
  done
}
start=$SECONDS
pids=()
for host in node bun chromium; do
  for n in $(seq "$lanes"); do
    k="$(cpus "$host")"; set="$next-$((next + k - 1))"; next=$((next + k))
    worktree "$headSha" "$laneRoot/head-$host-$n" "$headDir"
    worktree "$baseSha" "$laneRoot/main-$host-$n" "$baseDir"
    lane "$host" "$n" "$set" &
    pids+=($!)
  done
done
wait "${pids[@]}"
log "lanes done in $((SECONDS - start))s"
for host in node bun chromium; do for n in $(seq "$lanes"); do
  git -C "$headDir" worktree remove --force "$laneRoot/head-$host-$n"
  git -C "$headDir" worktree remove --force "$laneRoot/main-$host-$n"
done; done
rmdir "$laneRoot" 2> /dev/null
node hill-climb-tools/merge-reports.ts "$out/hostperf-head.json" "$out"/chunk-head-*.json
node hill-climb-tools/merge-reports.ts "$out/hostperf-main-alternating.json" "$out"/chunk-main-*.json
node hill-climb-tools/compare-reports.ts "$out/hostperf-main-alternating.json" "$out/hostperf-head.json" \
  > "$out/hostperf-vs-main-alternating.txt"
log "done"
