import { assert } from "@effect/vitest"

import { Effect, Schema } from "effect"

import { SchemaBinary } from "effect/encoding"

import { Test, TestAnnotation } from "effect/testing"

export const testAnnotation = Test.suite("TestAnnotation", function*() {
  const lastRun = TestAnnotation.make("test/LastRun", {
    schema: Schema.Date,
    initial: new Date(0),
    combine: (_, that) => that
  })
  const json = Schema.toCodecJson(TestAnnotation.AnnotationMap)
  const binary = SchemaBinary.toCodec(TestAnnotation.AnnotationMap)
  const recorded = TestAnnotation.add(TestAnnotation.empty, lastRun, new Date(1000))
  return [
    Test.test("are serialized with a codec, carried as the codec serialized them, and read with it", function*() {
      const encoded = Schema.encodeSync(json)(yield* TestAnnotation.serialize(recorded, Schema.toCodecJson))
      assert.deepStrictEqual(encoded, { "test/LastRun": "1970-01-01T00:00:01.000Z" })
      const received = TestAnnotation.deserialize(Schema.decodeUnknownSync(json)(encoded), Schema.toCodecJson)
      assert.deepStrictEqual(TestAnnotation.get(received, lastRun), new Date(1000))
      assert.deepStrictEqual(TestAnnotation.get(TestAnnotation.empty, lastRun), new Date(0))
    }),
    Test.test("can't be encoded before they are serialized, or read before they are deserialized", function*() {
      assert.throws(() => Schema.encodeSync(json)(recorded), /not serialized/)
      const received = Schema.decodeUnknownSync(json)({ "test/LastRun": "1970-01-01T00:00:01.000Z" })
      assert.throws(() => TestAnnotation.get(received, lastRun), /deserialize the annotations first/)
    }),
    Test.test("are forwarded as they were received, with the values whose annotation is unknown", function*() {
      const wire = { "test/LastRun": "1970-01-01T00:00:01.000Z", "elsewhere/Unknown": { a: [1, 2] } }
      const received = TestAnnotation.deserialize(Schema.decodeUnknownSync(json)(wire), Schema.toCodecJson)
      assert.deepStrictEqual(TestAnnotation.get(received, lastRun), new Date(1000))
      const forwarded = yield* TestAnnotation.serialize(received, Schema.toCodecJson)
      assert.deepStrictEqual(Schema.encodeSync(json)(forwarded), wire)
    }),
    Test.test("are only read from a serialized map: recording on it or merging it throws", function*() {
      const serialized = yield* TestAnnotation.serialize(recorded, Schema.toCodecJson)
      assert.throws(() => TestAnnotation.add(serialized, TestAnnotation.retried, 1), /serialized map/)
      assert.throws(() => TestAnnotation.merge(recorded, serialized), /serialized map/)
    }),
    Test.test("can't be serialized with another codec than the one they arrived with", function*() {
      const bytes = Schema.encodeSync(binary)(yield* TestAnnotation.serialize(recorded, SchemaBinary.toCodec))
      const received = TestAnnotation.deserialize(Schema.decodeUnknownSync(binary)(bytes), SchemaBinary.toCodec)
      assert.deepStrictEqual(TestAnnotation.get(received, lastRun), new Date(1000))
      const error = yield* Effect.flip(TestAnnotation.serialize(received, Schema.toCodecJson))
      assert.include(error.message, "serialized with another codec")
    }),
    Test.test("are read from a serialized map, which reading leaves as it is", function*() {
      const serialized = yield* TestAnnotation.serialize(recorded, Schema.toCodecJson)
      assert.deepStrictEqual(TestAnnotation.get(serialized, lastRun), new Date(1000))
      assert.deepStrictEqual(TestAnnotation.get(serialized, lastRun), new Date(1000))
      assert.deepStrictEqual(Schema.encodeSync(json)(serialized), { "test/LastRun": "1970-01-01T00:00:01.000Z" })
    })
  ]
}) satisfies Test.Spec<never>
