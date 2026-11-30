import { Test } from "effect/testing"

export const math = Test.suite("math", [
  Test.test("adds", () => {}),
  Test.test("divides", () => {}).pipe(Test.tag("slow"))
])
