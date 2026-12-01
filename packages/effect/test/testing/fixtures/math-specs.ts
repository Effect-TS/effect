// A test file, as TestLoader.layerImport loads it
import { Effect } from "effect"
import { Test } from "effect/testing"

export const addition = Test.suite("addition", [Test.test("adds", Effect.void)])

export const division = Test.test("divides by zero", Effect.fail("not a number"))

export const helper = (n: number) => n + 1
