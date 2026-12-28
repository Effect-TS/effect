// A test stuck in a synchronous loop, which no fiber can interrupt
import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.test("loops")(Effect.sync(() => {
    while (true) {
      // never yields
    }
  }))
])
