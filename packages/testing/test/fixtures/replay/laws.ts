import { Schema } from "effect"
import { Test, TestProperty } from "effect/testing"

export default Test.root([
  Test.prop({ label: "fails", retries: 2, seed: 11 })([Schema.Int], ([n]) => n === 0),
  Test.prop("oversized")([Schema.Literal(1)], () => false, { size: 100_001, runs: 1 }),
  Test.prop({ label: "ignored", ignore: true })([Schema.Int], () => false),
  Test.test("nested")(function*() {
    yield* TestProperty.check([Schema.Int], () => true, { name: "before" })
    yield* TestProperty.check([Schema.Int], () => false, { name: "after", revision: "1" })
  })
])
