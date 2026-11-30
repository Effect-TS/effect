// A test file, as NodeTestRunner workers import it
import { Effect } from "effect"
import { Test } from "effect/testing"

export const addition = Test.suite("addition", [
  Test.test("adds", () => {}),
  Test.test("tagged", () => {}).pipe(Test.tag("unit"))
])

export const division = Test.test("divides by zero", Effect.fail("not a number"))
