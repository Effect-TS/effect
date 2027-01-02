import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as esbuild from "esbuild"
import { Miniflare } from "miniflare"
import { fileURLToPath } from "node:url"

describe("Jwks.makeRemote on workerd", () => {
  it.live("shares overlapping requests and recovers from an abandoned one", () =>
    Effect.gen(function*() {
      const result = yield* Effect.promise(() =>
        esbuild.build({
          entryPoints: [fileURLToPath(new URL("./fixtures/workerd.ts", import.meta.url))],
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
                name: "jwks",
                compatibilityDate: "2026-09-11",
                compatibilityFlags: ["nodejs_compat"],
                manifest: {
                  mainModule: "index.mjs",
                  modules: { "index.mjs": { type: "esm", contents: result.outputFiles[0].text } }
                }
              }
            }]
          })
        ),
        (miniflare) => Effect.promise(() => miniflare.dispose())
      )
      const get = (path: string) =>
        Effect.promise(async () => (await miniflare.dispatchFetch(`http://localhost${path}`)).text()).pipe(
          Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.succeed("stalled") })
        )

      const finalizers = yield* get("/finalizers")
      const overlapping = yield* Effect.all([get("/a"), get("/b"), get("/c")], { concurrency: 3 })
      assert.deepStrictEqual(overlapping, ["resolved", "resolved", "resolved"])
      assert.strictEqual(yield* get("/requests"), "1")

      // Lets the key set expire, then abandons a fetch mid-flight.
      yield* Effect.sleep(30)
      assert.strictEqual(yield* get("/abandon"), "abandoned")
      const later = yield* Effect.all([get("/a"), get("/b")], { concurrency: 2 })
      assert.deepStrictEqual(later, ["resolved", "resolved"])
      assert.strictEqual(yield* get("/requests"), "3")
      // The ended request's fiber never exits, so the scope must not keep it.
      assert.strictEqual(yield* get("/finalizers"), finalizers)
    }), 30_000)
})
