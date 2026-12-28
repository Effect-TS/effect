// A test file with one of each way to end, for the text of its run
import { Effect, Random } from "effect"
import { Test } from "effect/testing"

// odd attempts fail, so every run of the test fails once and passes on its retry
let attempts = 0

export default Test.root("reporter")(function*() {
  yield* Test.test("passes")(Effect.void)

  yield* Test.test({ label: "ignored", ignore: true })(Effect.void)

  yield* Test.test("draws and fails")(function*() {
    yield* Random.nextInt
    return yield* Effect.fail(new Error("drawn boom"))
  })

  yield* Test.test({ label: "fails every attempt", retries: 2 })(Effect.fail(new Error("again boom")))

  yield* Test.test({ label: "passes on its retry", retries: 1 })(function*() {
    attempts++
    if (attempts % 2 === 1) return yield* Effect.fail(new Error("first attempt boom"))
  })

  yield* Test.suite("broken cleanup")(function*() {
    yield* Test.afterAll(Effect.fail(new Error("cleanup boom")))
    yield* Test.test("passes before it")(Effect.void)
  })
})
