import { Effect } from "effect"
import { Test } from "effect/testing"

export const concat = Test.test("concatenates", Effect.fail(new Error("not a string")))
