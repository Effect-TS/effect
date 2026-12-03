#!/usr/bin/env bash
# Runs krausest/js-framework-benchmark for Effect UI (built from this checkout), Foldkit, React, Vue,
# Svelte, Solid and vanilla JS. See README.md.
#
# Run from the repository root, inside `nix develop`:
#
#   packages/effect/benchmark/ui/js-framework-benchmark/run.sh <dir> [--count <n>] [--benchmark <prefix>...]
#
# <dir> is where the harness is cloned, outside the repository. The browser is $CHROMIUM, else
# `chromium` on PATH. FRAMEWORKS="vanillajs effect-ui" runs a subset of the frameworks. REVERSE=1
# runs the frameworks in reverse order. Extra arguments go to each of the harness's `npm run bench`.
# Results and load.txt are written to <dir>/webdriver-ts/results and summarized by summarize.mjs.
set -euo pipefail

HARNESS_REV=0f4e78932bf85ed60b163b801bbdbd720fdda54f
read -ra frameworks <<< "${FRAMEWORKS:-vanillajs effect-ui foldkit react-hooks vue svelte solid}"

mkdir -p "$1"
dir=$(cd "$1" && pwd)
shift
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../../.." && pwd)
chromium=$(readlink -f "${CHROMIUM:-$(command -v chromium)}")

if [ ! -d "$dir/.git" ]; then
  git clone --filter=blob:none --sparse https://github.com/krausest/js-framework-benchmark.git "$dir"
fi
cd "$dir"
git checkout --quiet "$HARNESS_REV"
sparse=('/*' '!/frameworks/')
for f in "${frameworks[@]}"; do sparse+=("/frameworks/keyed/$f/"); done
git sparse-checkout set --no-cone "${sparse[@]}"

server=
foldkit_dirty=0
cleanup() {
  if [ -n "$server" ]; then kill -- -"$server" 2>/dev/null || true; fi
  if [ "$foldkit_dirty" = 1 ]; then
    git -C "$dir" checkout --quiet -- frameworks/keyed/foldkit/package.json frameworks/keyed/foldkit/package-lock.json
  fi
}
trap cleanup EXIT

# The root package.json only holds lint tools, whose peer ranges conflict.
npm ci --legacy-peer-deps
(cd server && npm ci)
(cd webdriver-ts && npm ci && npm run compile)
(cd webdriver-ts-results && npm ci)

for f in "${frameworks[@]}"; do
  entry="$dir/frameworks/keyed/$f"
  case $f in
    effect-ui)
      # A tarball of packages/effect as `pnpm publish` would pack it, versioned with the commit.
      (cd "$repo" && pnpm --filter effect build)
      rm -rf "$entry" && mkdir -p "$entry" && cp -r "$here/effect-ui/." "$entry/"
      (cd "$repo/packages/effect" && pnpm pack --out "$entry/effect.tgz")
      version="$(node -p 'require(process.argv[1]).version' "$repo/packages/effect/package.json")-$(git -C "$repo" rev-parse --short=7 HEAD)"
      (cd "$entry" && npm pkg set "js-framework-benchmark.frameworkVersion=$version" && npm install)
      ;;
    foldkit)
      # The harness entry, moved to the latest Foldkit and the Effect release of the published results.
      if ! git -C "$dir" diff --quiet HEAD -- frameworks/keyed/foldkit/package.json frameworks/keyed/foldkit/package-lock.json; then
        echo "error: uncommitted changes in $entry/package.json or package-lock.json; commit or revert them before running" >&2
        exit 1
      fi
      foldkit_dirty=1
      (cd "$entry" && npm install --save-exact foldkit@0.171.0 effect@4.1.6 @effect/platform-browser@4.1.6)
      ;;
    *) (cd "$entry" && npm ci) ;;
  esac
  (cd "$entry" && npm run build-prod)
done

# In its own process group, so that stopping it stops npm's children too.
setsid bash -c 'cd server && exec npm start' &
server=$!
until curl -sf localhost:8080/ls > /dev/null; do sleep 1; done

cd webdriver-ts
npm run isKeyed -- --headless --chromeBinary "$chromium" "${frameworks[@]/#/keyed/}"
rm -rf results && mkdir results
order=("${frameworks[@]}")
if [ "${REVERSE:-}" = 1 ]; then mapfile -t order < <(printf '%s\n' "${frameworks[@]}" | tac); fi
load() { echo "$1 $(date -u +%FT%TZ) $(cut -d' ' -f1-3 /proc/loadavg)" >> results/load.txt; }
# One framework at a time: given several, the harness sorts them by name.
for f in "${order[@]}"; do
  load "$f start"
  npm run bench -- --headless --chromeBinary "$chromium" "$@" --framework "keyed/$f"
done
load end
node "$here/summarize.mjs" results
