/** @internal */
export interface EntryState {
  readonly index: number
  /** The mounted route's URL and the displayed one, restored only by the Router that wrote them. */
  readonly mask?: { readonly owner: number; readonly url: string; readonly href: string } | undefined
  readonly snapshot?: Record<string, unknown> | undefined
}

const stateKey = "effect/ui"

/** @internal */
export const readState = (state: unknown): EntryState | undefined => {
  if (typeof state !== "object" || state === null) return undefined
  const value = (state as Record<string, unknown>)[stateKey]
  return typeof value === "object" && value !== null &&
      typeof (value as EntryState).index === "number"
    ? value as EntryState
    : undefined
}

/** @internal */
export const writeState = (entry: EntryState): unknown => ({ [stateKey]: entry })
