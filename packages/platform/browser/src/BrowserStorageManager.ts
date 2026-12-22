/**
 * Browser-backed `StorageManager` layer for client-side Effect programs.
 *
 * This module implements the `StorageManager` service from `effect/persistence`
 * with the browser's `navigator.storage` API, which covers the current origin.
 *
 * @stability unstable
 * @since 4.2.2
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as StorageManager from "effect/persistence/StorageManager"

/**
 * Layer that provides `StorageManager` using the browser's `navigator.storage` API.
 *
 * **Gotchas**
 *
 * Every operation fails with `StorageManagerError` when the API is unavailable,
 * such as in an insecure context. `persist` is also unavailable in workers.
 *
 * @stability unstable
 * @category layers
 * @since 4.2.2
 */
export const layer: Layer.Layer<StorageManager.StorageManager> = Layer.succeed(StorageManager.StorageManager, {
  estimate: Effect.tryPromise({
    try: () => navigator.storage.estimate(),
    catch: (cause) => new StorageManager.StorageManagerError({ cause, message: "Unable to estimate storage usage" })
  }),
  persist: Effect.tryPromise({
    try: () => navigator.storage.persist(),
    catch: (cause) => new StorageManager.StorageManagerError({ cause, message: "Unable to request persistent storage" })
  }),
  persisted: Effect.tryPromise({
    try: () => navigator.storage.persisted(),
    catch: (cause) =>
      new StorageManager.StorageManagerError({ cause, message: "Unable to check for persistent storage" })
  })
})
