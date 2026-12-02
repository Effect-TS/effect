// A test file, as TestLoader.layerImport loads it
import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.register(function*() {
  yield* Test.suite("addition", [Test.test("adds", Effect.void)])

  yield* Test.test("divides by zero", Effect.fail("not a number"))
})

export const helper = (n: number) => n + 1
