import { Effect } from "effect"
import { Assert, Test } from "effect/testing"

export default Test.root([
  Test.test("subtracts wrongly")(Effect.sync(() => Assert.strictEquals(2 - 1, 0)))
])
