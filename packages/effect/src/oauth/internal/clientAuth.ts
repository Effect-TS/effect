import * as Redacted from "../../Redacted.ts"
import type * as ClientAuth from "../ClientAuth.ts"

/** @internal */
export const TypeId = "~effect/oauth/ClientAuth/Method" as const

// Tracks per-request Redacted values allocated by built-in methods so request
// assembly can wipe them after encoding without touching caller-owned
// `Redacted` values returned by custom `ClientAuth.make` implementations.
const ephemeralRedacted = new WeakSet<Redacted.Redacted<string>>()

/** @internal */
export const makeEphemeral = (value: string): Redacted.Redacted<string> => {
  const redacted = Redacted.make(value)

  ephemeralRedacted.add(redacted)

  return redacted
}

/** @internal */
export const registerEphemeral = (redacted: Redacted.Redacted<string>): void => {
  ephemeralRedacted.add(redacted)
}

const wipeIfEphemeral = (value: string | Redacted.Redacted<string>): void => {
  if (Redacted.isRedacted(value) && ephemeralRedacted.has(value)) {
    Redacted.wipeUnsafe(value)
  }
}

/**
 * Wipes every registered ephemeral `Redacted` handle produced by built-in
 * authentication methods while leaving caller-owned handles untouched.
 *
 * @internal
 */
export const wipeApplied = (applied: ClientAuth.Applied): void => {
  for (const value of Object.values(applied.headers)) {
    wipeIfEphemeral(value)
  }

  for (const [, value] of applied.form) {
    wipeIfEphemeral(value)
  }
}
