// A test file, as NodeTestRunner workers import it
// ids: "0" addition > "0/0" adds, "0/1" tagged; "1" divides by zero
import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.register(function*() {
  yield* Test.suite("addition")([
    Test.test("adds")(Effect.void),
    Test.test({ label: "tagged", tags: ["unit"] })(Effect.void)
  ])

  yield* Test.test("divides by zero")(Effect.fail("not a number"))
})
