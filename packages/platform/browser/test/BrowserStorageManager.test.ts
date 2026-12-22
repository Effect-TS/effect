import * as BrowserStorageManager from "@effect/platform-browser/BrowserStorageManager"
import { afterEach, assert, describe, it, vi } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as StorageManager from "effect/persistence/StorageManager"

describe("BrowserStorageManager", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.effect("uses navigator.storage and fails when persist is unavailable", () =>
    Effect.gen(function*() {
      // Workers expose `navigator.storage` without `persist`
      vi.stubGlobal("navigator", {
        storage: {
          estimate: () => Promise.resolve({ usage: 10, quota: 100 }),
          persisted: () => Promise.resolve(true)
        }
      })
      const storage = yield* StorageManager.StorageManager
      assert.deepStrictEqual(yield* storage.estimate, { usage: 10, quota: 100 })
      assert.isTrue(yield* storage.persisted)
      assert.strictEqual((yield* Effect.flip(storage.persist))._tag, "StorageManagerError")
    }).pipe(Effect.provide(BrowserStorageManager.layer)))
})
