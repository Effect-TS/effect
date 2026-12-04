import { assert } from "@effect/vitest"
import { Data, Effect, Schema } from "effect"
import { Test } from "effect/testing"

class DomainError extends Data.TaggedError("DomainError")<{
  readonly code: number
  readonly reason: string
}> {}

export default Test.root("wire-failures")(function*() {
  yield* Test.test("assertion")(function*() {
    assert.strictEqual(1, 2)
  })

  yield* Test.prop({ label: "property", seed: 1, runs: 50 })(
    [Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))],
    ([n]) => {
      assert.isBelow(n, 5)
    }
  )

  yield* Test.test({ label: "timeout", timeout: "20 millis" })(Effect.never)

  yield* Test.test({ label: "failing-passed", failing: true })(Effect.void)

  yield* Test.test("unexpected-tagged")(Effect.fail(new DomainError({ code: 422, reason: "invalid" })))
})
