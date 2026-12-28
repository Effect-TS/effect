import { Effect, Random, Schema } from "effect"
import { Test, TestAnnotation } from "effect/testing"

export const queries = TestAnnotation.make("test/protocol/Queries", {
  schema: Schema.Struct({
    count: Schema.Number,
    label: Schema.String
  }),
  initial: { count: 0, label: "" },
  combine: (a, b) => ({ count: a.count + b.count, label: b.label || a.label }),
  render: (value) => value.count === 0 ? undefined : `${value.count} ${value.label}`
})

// odd attempts fail, so every run of the test fails once and passes on its retry
let attempts = 0

export default Test.root({ label: "annotated", tags: ["rpc"] })(function*() {
  yield* Test.beforeAll(Effect.log("suite setup log"))

  yield* Test.test({ label: "records annotations", tags: ["unit"] })(function*() {
    yield* Effect.log("worker log line")
    yield* Random.nextInt
    yield* TestAnnotation.record(queries, { count: 2, label: "reads" })
    yield* TestAnnotation.record(queries, { count: 1, label: "writes" })
  })

  yield* Test.test({ label: "ignored test", ignore: true })(Effect.void)

  yield* Test.test("fails with error")(Effect.fail(new Error("worker boom")))

  yield* Test.test({ label: "passes on its retry", retries: 1 })(function*() {
    attempts++
    if (attempts % 2 === 1) {
      yield* Effect.log("first attempt log")
      return yield* Effect.fail(new Error("first attempt boom"))
    }
  })
})
