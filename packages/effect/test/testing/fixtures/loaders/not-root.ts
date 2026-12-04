import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.suite("not a root")([Test.test("t")(Effect.void)])
