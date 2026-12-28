import { Effect } from "effect"
import { Assert, Test } from "effect/testing"

export default Test.root([
  Test.test("adds")(Effect.sync(() => Assert.strictEquals(1 + 1, 2)))
])
