import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import * as esbuild from "esbuild"
import { Miniflare } from "miniflare"
import { fileURLToPath } from "node:url"

const workerPath = fileURLToPath(new URL("./fixtures/transaction.ts", import.meta.url))

const dispatch = Effect.fnUntraced(function*(mode: string) {
  const bundle = yield* Effect.promise(() =>
    esbuild.build({
      entryPoints: [workerPath],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      conditions: ["workerd", "worker", "browser"],
      write: false
    })
  )
  const miniflare = yield* Effect.acquireRelease(
    Effect.sync(() =>
      new Miniflare({
        workers: [{
          config: {
            name: "test",
            compatibilityDate: "2026-09-11",
            compatibilityFlags: ["nodejs_compat"],
            manifest: {
              mainModule: "index.mjs",
              modules: {
                "index.mjs": { type: "esm", contents: bundle.outputFiles[0].text }
              }
            },
            exports: {
              TransactionObject: { type: "durable-object", storage: "sqlite" }
            },
            env: {
              TEST: { type: "durable-object", worker: "test", exportName: "TransactionObject" }
            }
          }
        }]
      })
    ),
    (miniflare) => Effect.promise(() => miniflare.dispose())
  )
  const response = yield* Effect.promise(() => miniflare.dispatchFetch(`http://localhost/${mode}`))
  assert.strictEqual(response.status, 200, yield* Effect.promise(() => response.clone().text()))
  return yield* Effect.promise(() => response.json())
})

describe("storage transaction scheduling", () => {
  it.live.each([
    { mode: "commit", success: true, count: 64 },
    { mode: "bound", success: true, count: 64 },
    { mode: "nested", success: true, count: 64 },
    { mode: "rollback", success: false, count: 0 }
  ])(
    "$mode completes after automatic yields with an outside fiber queued",
    ({ count, mode, success }) =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* dispatch(mode), {
          success,
          outsideRows: [{ n: count }],
          rows: [{ n: count }]
        })
      }),
    { timeout: 40_000 }
  )

  it.live(
    "overlapping transactions complete when bodies suspend on timers",
    () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* dispatch("concurrent"), {
          rows: [{ n: 3 }]
        })
      }),
    { timeout: 40_000 }
  )

  it.live(
    "overlapping transactions, statements and streams across clients on the same storage complete when bodies suspend on timers",
    () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* dispatch("concurrent-clients"), {
          rows: [{ n: 8 }]
        })
      }),
    { timeout: 40_000 }
  )
})
