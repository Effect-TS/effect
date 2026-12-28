/** @internal */
import * as Context from "../../Context.ts"
import type * as Deferred from "../../Deferred.ts"

/** @internal */
export type UpdateSnapshots = "none" | "new" | "all"

/** @internal */
export interface AttemptEntry {
  readonly value: string | Uint8Array
  readonly deferred: Deferred.Deferred<void, any>
}

/** @internal */
export interface RunOwner {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  value?: string | Uint8Array | undefined
}

/** @internal */
export interface SnapshotContext {
  readonly updateSnapshots: UpdateSnapshots
  readonly attemptKeys: Map<string, AttemptEntry>
  readonly repeatKeys: Map<string, string | Uint8Array>
  readonly runKeys: Map<string, RunOwner>
}

/** @internal */
export const CurrentSnapshot: Context.Reference<SnapshotContext | undefined> = Context.Reference<
  SnapshotContext | undefined
>(
  "effect/testing/internal/Snapshot/CurrentSnapshot",
  { defaultValue: () => undefined }
)
