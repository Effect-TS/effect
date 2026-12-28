import { Arbitrary, Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.concurrent("lost update")(Arbitrary.Constant({ actors: [[1], [1]], choices: [] }), {
    initial: 0,
    execute: (n: number) => Effect.succeed(n),
    step: (state, n) => ({ state: state + n, result: { _tag: "Success", value: state + n } })
  })
])
