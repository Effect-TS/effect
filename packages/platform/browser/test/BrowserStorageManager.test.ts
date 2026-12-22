import * as BrowserStorageManager from "@effect/platform-browser/BrowserStorageManager"
import { afterEach, assert, describe, it, vi } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as StorageManager from "effect/persistence/StorageManager"

describe("BrowserStorageManager", { concurrent: false }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.effect("reads usage and persistence from the browser", () =>
    Effect.gen(function*() {
      vi.stubGlobal("navigator", {
        storage: {
          estimate: () => Promise.resolve({ usage: 10, quota: 100 }),
          persist: () => Promise.resolve(false),
          persisted: () => Promise.resolve(true)
        }
      })
      const storage = yield* StorageManager.StorageManager
      assert.deepStrictEqual(yield* storage.estimate, { usage: 10, quota: 100 })
      assert.isFalse(yield* storage.persist)
      assert.isTrue(yield* storage.persisted)
    }).pipe(Effect.provide(BrowserStorageManager.layer)))

  it.effect("fails when the browser rejects or lacks the API", () =>
    Effect.gen(function*() {
      const cause = new Error("rejected")
      vi.stubGlobal("navigator", { storage: { estimate: () => Promise.reject(cause) } })
      const storage = yield* StorageManager.StorageManager
      const rejected = yield* Effect.flip(storage.estimate)
      assert.strictEqual(rejected._tag, "StorageManagerError")
      assert.strictEqual(rejected.cause, cause)

      vi.stubGlobal("navigator", {})
      const unavailable = yield* Effect.flip(storage.persist)
      assert.strictEqual(unavailable._tag, "StorageManagerError")
    }).pipe(Effect.provide(BrowserStorageManager.layer)))
})
