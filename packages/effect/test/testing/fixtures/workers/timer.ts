// A test that passes and leaves an interval running
import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.test("leaves a timer")(Effect.sync(() => {
    setInterval(() => {}, 1000)
  }))
])
