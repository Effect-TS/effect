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
FOLDKIT_EFFECT_VERSION=4.1.6
if [ -n "${FRAMEWORKS:-}" ]; then
  read -ra frameworks <<< "$FRAMEWORKS"
else
  frameworks=(vanillajs effect-ui foldkit react-hooks vue svelte solid)
fi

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
git checkout --quiet --force "$HARNESS_REV"
sparse=('/*' '!/frameworks/')
for f in "${frameworks[@]}"; do sparse+=("/frameworks/keyed/$f/"); done
git sparse-checkout set --no-cone "${sparse[@]}"

# The root package.json only holds lint tools, whose peer ranges conflict.
npm ci --legacy-peer-deps
(cd server && npm ci)
(cd webdriver-ts && npm ci && npm run compile)
(cd webdriver-ts-results && npm ci)

if [[ " ${frameworks[*]} " == *" effect-ui "* ]]; then
  # Effect UI: a tarball of packages/effect as `pnpm publish` would pack it, versioned with the commit.
  (cd "$repo" && pnpm --filter effect build)
  entry="$dir/frameworks/keyed/effect-ui"
  rm -rf "$entry" && mkdir -p "$entry"
  cp -r "$here/effect-ui/." "$entry/"
  (cd "$repo/packages/effect" && pnpm pack --pack-destination "$entry")
  tarballs=("$entry"/effect-*.tgz)
  mv "${tarballs[0]}" "$entry/effect.tgz"
  effect_version=$(node -p 'require(process.argv[1]).version' "$repo/packages/effect/package.json")
  version="${effect_version}-$(git -C "$repo" rev-parse --short=7 HEAD)"
  (cd "$entry" && node -e '
    const fs = require("node:fs")
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"))
    pkg["js-framework-benchmark"].frameworkVersion = process.argv[1]
    fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n")
  ' "$version")
fi

if [[ " ${frameworks[*]} " == *" foldkit "* ]]; then
  # Foldkit: the harness entry, moved to the latest Foldkit and its pinned Effect release.
  (cd frameworks/keyed/foldkit && npm install --save-exact foldkit@0.171.0 "effect@$FOLDKIT_EFFECT_VERSION" "@effect/platform-browser@$FOLDKIT_EFFECT_VERSION")
fi

for f in "${frameworks[@]}"; do
  (cd "frameworks/keyed/$f" && if [ "$f" = effect-ui ]; then npm install; else npm ci; fi && npm run build-prod)
done

# In its own process group, so that stopping it stops npm's children too.
setsid bash -c 'cd server && exec npm start' &
server=$!
trap 'kill -- -$server' EXIT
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
