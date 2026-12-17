#!/usr/bin/env bash
set -euo pipefail

# Runs the CI bundle-size comparison locally (see the Bundle job in
# .github/workflows/check.yml): builds only effect in the current checkout and
# the base ref in a cached git worktree, then compares fixture bundle sizes.
# The stable fixtures import only effect; the CLI runs directly from source.
#
# Usage: scripts/bundle-compare.sh [base-ref]   (default: main)
#
# A successful effect build can be reused for the same base commit.
# Remove it with: git worktree remove --force tmp/bundle-base

BASE_REF="${1:-main}"
ROOT="$(git rev-parse --show-toplevel)"
BASE_DIR="$ROOT/tmp/bundle-base"
BASE_STAMP="$BASE_DIR/.bundle-build-stamp"
OUTPUT_PATH="$ROOT/tmp/bundle-stats.txt"

cd "$ROOT"

echo "Building effect in the current checkout..."
pnpm --filter effect build

BASE_COMMIT="$(git rev-parse "$BASE_REF")"

if [ -d "$BASE_DIR/packages/effect/dist" ] &&
  [ -f "$BASE_STAMP" ] &&
  [ "$(git -C "$BASE_DIR" rev-parse HEAD)" = "$BASE_COMMIT" ] &&
  [ "$(cat "$BASE_STAMP")" = "effect:$BASE_COMMIT" ]; then
  echo "Reusing built base worktree at $BASE_DIR ($BASE_REF @ ${BASE_COMMIT:0:8})"
else
  if [ -d "$BASE_DIR" ]; then
    git worktree remove --force "$BASE_DIR"
  fi
  echo "Creating base worktree at $BASE_DIR ($BASE_REF @ ${BASE_COMMIT:0:8})"
  git worktree add --detach "$BASE_DIR" "$BASE_COMMIT"
  echo "Building effect in the base checkout..."
  (cd "$BASE_DIR" && pnpm install --frozen-lockfile && pnpm --filter effect build)
  printf "%s\n" "effect:$BASE_COMMIT" > "$BASE_STAMP"
fi

node packages/tools/bundle/src/bin.ts compare \
  --base-dir "$BASE_DIR/packages/tools/bundle/fixtures" \
  --output-path "$OUTPUT_PATH"

echo
cat "$OUTPUT_PATH"
