import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import * as SchemaParser from "effect/SchemaParser"
import assert from "node:assert/strict"
import { it } from "node:test"
import {
  array32SuspendedConcurrent4,
  literalWithFallbackValid,
  object32SuspendedConcurrent4,
  object32SuspendedMiddleValid,
  record32Suspended,
  record32SuspendedConcurrent4,
  record32ValidAll,
  taggedWithFallbackValid,
  transformedKeyRecordValid
} from "../suites/schema/fixtures/behavior.ts"
import {
  effectArray32InvalidLast,
  effectObject32InvalidLast,
  effectRecord32InvalidLast
} from "../suites/schema/fixtures/comparison.ts"

it("rejects a fallback result when an exact literal matches", () => {
  const { run, validate } = literalWithFallbackValid()
  validate(run())
  assert.throws(() => validate(Exit.succeed("DISABLED")), assert.AssertionError)
})

it("rejects an early failure when the last entry should fail", () => {
  const record = SchemaParser.decodeUnknownExit(Schema.Record(Schema.String, Schema.String))({ field0: 1 })
  const array = SchemaParser.decodeUnknownExit(Schema.Array(Schema.String))([1])
  for (const [make, early] of [
    [effectObject32InvalidLast, record],
    [effectRecord32InvalidLast, record],
    [effectArray32InvalidLast, array]
  ]) {
    const { run, validate } = make()
    validate(run())
    assert.throws(() => validate(early), assert.AssertionError)
  }
})

it("rejects a missing tag and dropped or unconverted keys", () => {
  const tagged = taggedWithFallbackValid()
  assert.throws(() => tagged.validate(Exit.succeed({ value: "value" })), assert.AssertionError)
  const keys = transformedKeyRecordValid()
  assert.throws(() => keys.validate(Exit.succeed({})), assert.AssertionError)
  const original = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`field_${i}_value`, `value${i}`]))
  assert.throws(() => keys.validate(Exit.succeed(original)), assert.AssertionError)
})

it("rejects skipped or partial transformations in suspended benchmarks", () => {
  const plain = record32ValidAll().run()
  assert.throws(() => array32SuspendedConcurrent4().validate(Exit.succeed([])), assert.AssertionError)
  assert.throws(() => object32SuspendedMiddleValid().validate(plain), assert.AssertionError)
  for (const make of [record32Suspended, record32SuspendedConcurrent4, object32SuspendedConcurrent4]) {
    const { run, validate } = make()
    const result = run()
    validate(result)
    assert.throws(() => validate(plain), assert.AssertionError)
    const partial = { ...result.value, field31: plain.value.field31 }
    assert.throws(() => validate(Exit.succeed(partial)), assert.AssertionError)
  }
})
