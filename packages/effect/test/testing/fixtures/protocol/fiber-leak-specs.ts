// A test that forks a fiber outside its scope, which outlives the file, and
// one whose forked fiber ends with it
import { Effect } from "effect"
import { Test } from "effect/testing"

const poll = Effect.fn("poll")(function*() {
  return yield* Effect.never
})

export default Test.root([
  Test.test("forks a fiber of its own")(Effect.asVoid(Effect.forkChild(Effect.never))),
  Test.test("forks a detached fiber")(Effect.asVoid(Effect.forkDetach(poll())))
])
