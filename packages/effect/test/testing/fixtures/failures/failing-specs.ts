import { assert } from "@effect/vitest"
import { Cause, Data, Duration, Effect } from "effect"
import { Test, TestFailure, TestProperty } from "effect/testing"

const boom = new Error("boom")

// The errors of `TestFailure` and `TestProperty`, each failing a test of its label
export const known: ReadonlyArray<
  readonly [
    string,
    | TestFailure.AssertionError
    | TestFailure.TimeoutError
    | TestFailure.NoTestsError
    | TestFailure.UnexpectedPassError
    | TestFailure.IncompleteError
    | TestProperty.CheckError
  ]
> = [
  [
    "AssertionError",
    new TestFailure.AssertionError({ message: "1 !== 2", actual: { n: [1] }, expected: 2, operator: "strictEqual" })
  ],
  ["TimeoutError", new TestFailure.TimeoutError({ timeout: Duration.millis(25), phase: "setup" })],
  ["NoTestsError", new TestFailure.NoTestsError()],
  ["UnexpectedPassError", new TestFailure.UnexpectedPassError()],
  ["IncompleteError", new TestFailure.IncompleteError()],
  [
    "CheckError Falsified",
    new TestProperty.CheckError({
      result: {
        _tag: "Falsified",
        initialInput: [7, "seven"],
        shrunkInput: [5, ""],
        failure: { _tag: "PropertyError", error: Cause.die(boom) },
        runs: 3,
        discards: 1,
        shrinks: 2,
        replay: "[0,\"1\",2]"
      },
      cause: boom
    })
  ],
  [
    "CheckError Exhausted",
    new TestProperty.CheckError({
      result: {
        _tag: "Exhausted",
        runs: 4,
        discards: 100,
        seed: "seed",
        diagnostics: [{ _tag: "UnsupportedPattern", path: ["name", 0], source: "^(?=a)", flags: "u" }]
      }
    })
  ],
  [
    "CheckError ReplayMismatch",
    new TestProperty.CheckError({ result: { _tag: "ReplayMismatch", reason: "ShrinkPassed" } })
  ]
]

// Assertion errors of other libraries, each thrown by a test of its label
export const foreign: ReadonlyArray<readonly [string, () => void]> = [
  // as Node's assertion errors are known: by their code, whatever their name
  [
    "ERR_ASSERTION",
    () => {
      throw Object.assign(new Error("1 !== 2"), {
        code: "ERR_ASSERTION",
        actual: 1,
        expected: 2,
        operator: "strictEqual"
      })
    }
  ],
  ["assert strictEqual", () => assert.strictEqual(1, 2)],
  ["assert deepStrictEqual", () => assert.deepStrictEqual({ a: [1] }, { a: [2] })],
  ["assert include", () => assert.include("abc", "z")],
  ["assert fail", () => assert.fail("nope")]
]

// What each test of `foreign` threw, by its label
export const thrown = new Map<string, unknown>()

export class UserNoTestsError extends Data.TaggedError("NoTestsError")<{ readonly reason: string }> {}

export const userError = new UserNoTestsError({ reason: "mine" })

export default Test.root("failures")([
  ...known.map(([label, error]) => Test.test(label)(Effect.fail(error))),
  ...foreign.map(([label, raise]) =>
    Test.test(label)(Effect.sync(() => {
      try {
        raise()
      } catch (error) {
        thrown.set(label, error)
        throw error
      }
    }))
  ),
  Test.test("a user NoTestsError")(Effect.fail(userError))
])
