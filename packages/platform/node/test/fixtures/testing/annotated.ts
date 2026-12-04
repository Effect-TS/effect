// A test file that records a custom annotation and built-in annotations on a worker
import { Effect, Schema } from "effect"
import { Test, TestAnnotation } from "effect/testing"

export const queries = TestAnnotation.make<number>("node-runner-test/Queries", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b,
  render: (count) => count === 0 ? undefined : `${count} queries`
})

export default Test.root(function*() {
  yield* Test.test({ label: "records annotations", tags: ["worker"] })(function*() {
    yield* TestAnnotation.record(queries, 2)
    yield* TestAnnotation.record(queries, 3)
    yield* Effect.log("logged on worker")
  })
})
