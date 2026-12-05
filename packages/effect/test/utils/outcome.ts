import { assertTrue } from "@effect/vitest/utils"
import { Quantity } from "effect"

// Unwraps an outcome, failing the test with its reason
export const defined = <A>(outcome: Quantity.Outcome<A>): A => {
  if (!Quantity.isDefined(outcome)) throw new Error(`expected a value, got "${outcome}"`)
  return outcome
}

// Asserts that an outcome is a reason rather than a value
export const assertUndefined = (outcome: unknown): void => assertTrue(typeof outcome === "string", "expected a reason")

// Chains a partial operation after another
export const andThen = <A, B>(
  outcome: Quantity.Outcome<A>,
  f: (a: A) => Quantity.Outcome<B>
): Quantity.Outcome<B> => Quantity.isDefined(outcome) ? f(outcome) : outcome
