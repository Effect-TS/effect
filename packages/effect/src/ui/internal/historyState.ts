/**
 * Where the Router keeps its part of `history.state`, shared with the hosts
 * that write the rest.
 *
 * @internal
 */
import * as Predicate from "../../Predicate.ts"

/** @internal */
export const stateKey = "effect/ui"

/**
 * The route's URL in a masked entry's `history.state`, or `undefined`.
 *
 * @internal
 */
export const maskedUrl = (state: unknown): string | undefined => {
  const entry = Predicate.hasProperty(state, stateKey) ? state[stateKey] : undefined
  return Predicate.hasProperty(entry, "url") && Predicate.isString(entry.url) ? entry.url : undefined
}
