/**
 * Storage quota and persistence for client-side Effect programs.
 *
 * This module defines the `StorageManager` service, which estimates how much
 * storage the application uses, requests persistent storage, and checks whether
 * it was granted. It does not provide an implementation itself. Use
 * `BrowserStorageManager` from `@effect/platform-browser` in browsers.
 *
 * @stability unstable
 * @since 4.2.2
 */
import * as Context from "../Context.ts"
import * as Data from "../Data.ts"
import type * as Effect from "../Effect.ts"

/**
 * Tagged error raised when a storage manager operation fails or is unavailable.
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
 * Approximate storage usage and quota in bytes.
 *
 * **Details**
 *
 * A missing field means the platform did not report that value.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface StorageEstimate {
  readonly usage?: number | undefined
  readonly quota?: number | undefined
}

/**
 * Service for estimating the application's storage usage and managing its persistence.
 *
 * **When to use**
 *
 * Use to check the available quota before storing a lot of data, or to ask the
 * platform not to evict the application's data under storage pressure.
 *
 * **Gotchas**
 *
 * - `estimate` is approximate, so writes can still exceed the quota and fail.
 * - `persist` succeeds with `false` when the request is denied.
 * - Every operation fails with `StorageManagerError` when it is unavailable.
 *
 * @stability unstable
 * @category services
 * @since 4.2.2
 */
export class StorageManager extends Context.Service<StorageManager, {
  /**
   * Estimates the storage used by, and available to, the application.
   */
  readonly estimate: Effect.Effect<StorageEstimate, StorageManagerError>
  /**
   * Requests persistent storage and returns whether it was granted.
   */
  readonly persist: Effect.Effect<boolean, StorageManagerError>
  /**
   * Returns whether the application's storage is persistent.
   */
  readonly persisted: Effect.Effect<boolean, StorageManagerError>
}>()("effect/persistence/StorageManager") {}
