import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root(function*() {
  // More start/end events than the worker queue can hold at once.
  for (let i = 0; i < 300; i++) {
    yield* Test.test(String(i))(Effect.yieldNow)
  }
  yield* Test.test("blocked")(Effect.never)
})
