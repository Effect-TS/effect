// A test file, as NodeTestRunner workers import it
import { Effect } from "effect"
import { Test } from "effect/testing"

export const addition = Test.suite("addition", [
  Test.test("adds", Effect.void),
  Test.test("tagged", Effect.void).pipe(Test.tag("unit"))
])

export const division = Test.test("divides by zero", Effect.fail("not a number"))
