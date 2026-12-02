import { assert } from "@effect/vitest"

import { Effect, Schema } from "effect"

import { SchemaBinary } from "effect/encoding"

import { Test, TestAnnotation } from "effect/testing"

const lastRun = TestAnnotation.make("test/LastRun", {
  schema: Schema.Date,
  initial: new Date(0),
  combine: (_, that) => that
})
const recorded = TestAnnotation.add(TestAnnotation.empty, lastRun, new Date(1000))
// A map crossing a transport: serialized with its codec, carried by the
// Encoded schema with the same codec, and read with that codec
const codecs = [
  ["JSON", Schema.toCodecJson, Schema.toCodecJson(TestAnnotation.Encoded)],
  ["binary", SchemaBinary.toCodec, SchemaBinary.toCodec(TestAnnotation.Encoded)]
] as const

export default Test.register(function*() {
  yield* Test.suite("TestAnnotation")(function*() {
    for (
      const spec of codecs.map(([name, codecFor, carrier]) =>
        Test.test(`cross ${name} transports serialized, and are read with the codec they crossed with`)(function*() {
          const encoded = yield* TestAnnotation.serialize(recorded, codecFor)
          const received = Schema.decodeUnknownSync(carrier)(Schema.encodeSync(carrier)(encoded))
          assert.deepStrictEqual(yield* TestAnnotation.decode(received, lastRun, codecFor), new Date(1000))
          assert.deepStrictEqual(yield* TestAnnotation.decode(received, TestAnnotation.retried, codecFor), 0)
        })
      )
    ) yield* spec

    yield* Test.test("are serialized as each annotation's schema encodes its value")(function*() {
      assert.deepStrictEqual(yield* TestAnnotation.serialize(recorded, Schema.toCodecJson), {
        "test/LastRun": "1970-01-01T00:00:01.000Z"
      })
    })

    yield* Test.test("are read one at a time, so values of annotations unknown here stay as they are")(function*() {
      const received = { "test/LastRun": "1970-01-01T00:00:01.000Z", "elsewhere/Unknown": { a: [1, 2] } }
      assert.deepStrictEqual(yield* TestAnnotation.decode(received, lastRun, Schema.toCodecJson), new Date(1000))
      const json = Schema.toCodecJson(TestAnnotation.Encoded)
      assert.deepStrictEqual(Schema.encodeSync(json)(Schema.decodeUnknownSync(json)(received)), received)
    })

    yield* Test.test("fail to be read with a SchemaError when the value does not decode")(function*() {
      const error = yield* Effect.flip(
        TestAnnotation.decode({ "test/LastRun": "not a date" }, lastRun, Schema.toCodecJson)
      )
      assert.isTrue(Schema.isSchemaError(error))
    })

    yield* Test.test("render what was recorded, in the order given, leaving out what renders nothing")(function*() {
      const issue = TestAnnotation.make("test/Issue", {
        schema: Schema.String,
        initial: "",
        combine: (_, that) => that,
        render: (issue) => issue === "" ? undefined : `issue ${issue}`
      })
      const map = [
        [issue, "#123"],
        [TestAnnotation.retried, 2],
        [TestAnnotation.repeated, 0],
        [TestAnnotation.tagged, ["unit", "db"]],
        [TestAnnotation.seed, 1234],
        [lastRun, new Date(1000)]
      ].reduce(
        (map, [annotation, value]) =>
          TestAnnotation.add(map, annotation as TestAnnotation.TestAnnotation<unknown>, value),
        TestAnnotation.empty
      )
      const encoded = {
        ...(yield* TestAnnotation.serialize(map, Schema.toCodecJson)),
        // a value that does not decode is left out
        "test/Broken": "x"
      }
      const broken = TestAnnotation.make("test/Broken", {
        schema: Schema.Number,
        initial: 0,
        combine: (_, that) => that,
        render: String
      })
      const all = [
        TestAnnotation.retried,
        TestAnnotation.repeated,
        TestAnnotation.tagged,
        TestAnnotation.seed,
        issue,
        lastRun,
        broken,
        TestAnnotation.output
      ]
      assert.deepStrictEqual(yield* TestAnnotation.render(encoded, all, Schema.toCodecJson), [
        "retried 2×",
        "#unit #db",
        "seed 1234",
        "issue #123"
      ])
      assert.isTrue(TestAnnotation.isTestAnnotation(issue))
      assert.isFalse(TestAnnotation.isTestAnnotation({ id: "test/Issue" }))
    })
  })
})
