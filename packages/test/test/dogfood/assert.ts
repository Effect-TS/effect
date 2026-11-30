// The chai-style assertions the translated files use, on node:assert, until
// effect/testing has assertions of its own
import * as Assert from "node:assert/strict"

export const strictEqual = <A>(actual: unknown, expected: A): void => Assert.strictEqual(actual, expected)
export const deepStrictEqual = <A>(actual: unknown, expected: A): void => Assert.deepStrictEqual(actual, expected)
export const deepEqual = <A>(actual: unknown, expected: A): void => Assert.deepEqual(actual, expected)
export const isTrue = (actual: unknown, message = "expected true"): void => Assert.strictEqual(actual, true, message)
export const isFalse = (actual: unknown): void => Assert.strictEqual(actual, false)
export const isUndefined = (actual: unknown): void => Assert.strictEqual(actual, undefined)
export const lengthOf = (actual: { readonly length: number }, length: number): void =>
  Assert.strictEqual(actual.length, length)
export const fail = (message: string): never => Assert.fail(message)
