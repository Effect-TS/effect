import { Effect } from "effect"
import { Test } from "effect/testing"

export const math = Test.suite("math", [
  Test.test("adds", Effect.void),
  Test.test("divides", Effect.void).pipe(Test.tag("slow"))
])
