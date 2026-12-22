/**
 * Browser storage quota and persistence for Effect programs.
 *
 * This module defines the `StorageManager` service, the `StorageManagerError`
 * raised by failed browser operations, and a browser-backed `layer` that uses
 * `navigator.storage`. The service estimates how much storage the current
 * origin uses, requests persistent storage, and checks whether it was granted.
 *
 * @stability unstable
 * @since 4.2.2
 */
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/**
 * Tagged error raised when a browser storage manager operation fails or is unavailable.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.2
 */
export class StorageManagerError extends Data.TaggedError("StorageManagerError")<{
  readonly message: string
  readonly cause: unknown
}> {}

/**
 * Service for estimating the current origin's storage usage and managing its persistence.
 *
 * **When to use**
 *
 * Use to check the available quota before storing a lot of data, or to ask the
 * browser not to evict the origin's data under storage pressure.
 *
 * **Gotchas**
 *
 * - `estimate` is approximate, so writes can still fail with a
 *   `QuotaExceededError`.
 * - `persist` succeeds with `false` when the browser denies the request.
 * - Every operation fails with `StorageManagerError` when the API is
 *   unavailable, such as in an insecure context. `persist` is also unavailable
 *   in workers.
 *
 * @see {@link layer} for providing the browser-backed service
 *
 * @stability unstable
 * @category services
 * @since 4.2.2
 */
export class StorageManager extends Context.Service<StorageManager, {
  /**
   * Estimates the storage used by, and available to, the current origin in bytes.
   */
  readonly estimate: Effect.Effect<StorageEstimate, StorageManagerError>
  /**
   * Requests persistent storage and returns whether it was granted.
   */
  readonly persist: Effect.Effect<boolean, StorageManagerError>
  /**
   * Returns whether the current origin's storage is persistent.
   */
  readonly persisted: Effect.Effect<boolean, StorageManagerError>
}>()("@effect/platform-browser/StorageManager") {}

/**
 * Layer that provides `StorageManager` using the browser's `navigator.storage` API.
 *
 * @stability unstable
 * @category layers
 * @since 4.2.2
 */
export const layer: Layer.Layer<StorageManager> = Layer.succeed(StorageManager, {
  estimate: Effect.tryPromise({
    try: () => navigator.storage.estimate(),
    catch: (cause) => new StorageManagerError({ cause, message: "Unable to estimate storage usage" })
  }),
  persist: Effect.tryPromise({
    try: () => navigator.storage.persist(),
    catch: (cause) => new StorageManagerError({ cause, message: "Unable to request persistent storage" })
  }),
  persisted: Effect.tryPromise({
    try: () => navigator.storage.persisted(),
    catch: (cause) => new StorageManagerError({ cause, message: "Unable to check for persistent storage" })
  })
})
