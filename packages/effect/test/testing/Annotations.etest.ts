import { assert } from "@effect/vitest"
import { Effect, pipe, Schema } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Test, TestAnnotation, TestReport } from "effect/testing"

const queries = TestAnnotation.make("test/Queries", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b,
  render: (count) => count === 0 ? undefined : `${count} queries`
})

const labelNote = TestAnnotation.make("test/Note", {
  schema: Schema.String,
  initial: "",
  combine: (a, b) => a === "" ? b : `${a}, ${b}`,
  render: (note) => note === "" ? undefined : `note: ${note}`
})

const createdAt = TestAnnotation.make("test/CreatedAt", {
  schema: Schema.Date,
  initial: new Date(0),
  combine: (_a, b) => b,
  render: (date) => date.getTime() === 0 ? undefined : `at ${date.toISOString()}`
})

const secret = TestAnnotation.make("test/Secret", {
  schema: Schema.Struct({ token: Schema.String }),
  initial: { token: "" },
  combine: (_a, b) => b
})

const codecs = [
  ["JSON", RpcSerialization.layerJson],
  ["SchemaBinary", RpcSerialization.layerSchemaBinary()]
] as const

export default Test.root("Annotations")(function*() {
  yield* Test.suite("recording and maps")(function*() {
    // I11
    yield* Test.test("TestAnnotation.record in a test adds to its result and combines prior values")(function*() {
      const report = yield* Test.run(
        Test.test("t")(function*() {
          yield* TestAnnotation.record(queries, 2)
          yield* TestAnnotation.record(queries, 3)
        })
      )
      const t = TestReport.test(report, ["t"])
      assert.isDefined(t)
      assert.strictEqual(TestAnnotation.get(t.annotations, queries), 5)
    })

    yield* Test.test("TestAnnotation.record outside a test is discarded")(function*() {
      const recorded = Effect.runSync(
        Effect.gen(function*() {
          yield* TestAnnotation.record(queries, 7)
          const recorder = yield* TestAnnotation.CurrentRecorder
          return TestAnnotation.get(recorder.annotations(), queries)
        })
      )
      assert.strictEqual(recorded, 0)
    })

    // I12
    yield* Test.test("an unrecorded annotation reads as its initial value")(function*() {
      assert.strictEqual(TestAnnotation.get(TestAnnotation.empty, queries), 0)
      assert.strictEqual(TestAnnotation.get(TestAnnotation.empty, labelNote), "")
    })

    yield* Test.test("add combines a new value with the recorded one without mutating the map")(function*() {
      const first = TestAnnotation.add(TestAnnotation.empty, queries, 2)
      const second = TestAnnotation.add(first, queries, 3)
      assert.strictEqual(TestAnnotation.get(TestAnnotation.empty, queries), 0)
      assert.strictEqual(TestAnnotation.get(first, queries), 2)
      assert.strictEqual(TestAnnotation.get(second, queries), 5)
    })

    yield* Test.test("merge keeps the later map's values for shared keys and preserves others")(function*() {
      const earlier = pipe(
        TestAnnotation.empty,
        TestAnnotation.add(queries, 5),
        TestAnnotation.add(labelNote, "a")
      )
      const later = TestAnnotation.add(TestAnnotation.empty, queries, 10)
      const merged = TestAnnotation.merge(earlier, later)
      assert.strictEqual(TestAnnotation.get(merged, queries), 10)
      assert.strictEqual(TestAnnotation.get(merged, labelNote), "a")
      assert.strictEqual(TestAnnotation.merge(earlier, TestAnnotation.empty), earlier)
    })
  })

  // I13
  yield* Test.suite("built-in annotations")(function*() {
    const rows: ReadonlyArray<{
      readonly name: string
      readonly annotation: TestAnnotation.TestAnnotation<any>
      readonly initial: unknown
      readonly combined: ReadonlyArray<readonly [unknown, unknown, unknown]>
      readonly rendered: ReadonlyArray<readonly [unknown, string | undefined]> | undefined
    }> = [
      {
        name: "retried",
        annotation: TestAnnotation.retried,
        initial: 0,
        combined: [[1, 2, 3]],
        rendered: [[0, undefined], [2, "retried 2×"]]
      },
      {
        name: "repeated",
        annotation: TestAnnotation.repeated,
        initial: 0,
        combined: [[1, 2, 3]],
        rendered: [[0, undefined], [3, "repeated 3×"]]
      },
      {
        name: "tagged",
        annotation: TestAnnotation.tagged,
        initial: [],
        combined: [
          [["unit", "db"], ["db", "slow"], ["unit", "db", "slow"]],
          [["unit"], [], ["unit"]]
        ],
        rendered: [[[], undefined], [["unit", "db"], "#unit #db"]]
      },
      {
        name: "seed",
        annotation: TestAnnotation.seed,
        initial: undefined,
        combined: [
          [111, 222, 222],
          [111, undefined, 111],
          [undefined, 222, 222]
        ],
        rendered: [[undefined, undefined], [1234, "seed 1234"]]
      },
      {
        name: "output",
        annotation: TestAnnotation.output,
        initial: [],
        combined: [
          [[{ level: "Info", message: "a" }], [{ level: "Warn", message: "b" }], [
            { level: "Info", message: "a" },
            { level: "Warn", message: "b" }
          ]]
        ],
        rendered: undefined
      }
    ]

    for (const row of rows) {
      yield* Test.test(`${row.name} combines and renders as documented`)(function*() {
        assert.deepStrictEqual(row.annotation.initial, row.initial)
        for (const [left, right, expected] of row.combined) {
          assert.deepStrictEqual(row.annotation.combine(left, right), expected)
        }
        if (row.rendered === undefined) {
          assert.isUndefined(row.annotation.render)
        } else {
          for (const [value, expected] of row.rendered) {
            assert.strictEqual(row.annotation.render?.(value), expected)
          }
        }
      })
    }
  })

  // I14, I15, I16
  yield* Test.suite("serialization")(function*() {
    for (const [name, layer] of codecs) {
      // I14
      yield* Test.test({
        label: `annotations serialize through each annotation's schema with ${name}`,
        layer
      })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        const instant = new Date("2026-01-02T03:04:05.000Z")
        const map = pipe(
          TestAnnotation.empty,
          TestAnnotation.add(queries, 4),
          TestAnnotation.add(createdAt, instant),
          TestAnnotation.add(TestAnnotation.tagged, ["fast", "unit"]),
          TestAnnotation.add(TestAnnotation.output, [{ level: "Info", message: "ok" }])
        )
        const encoded = yield* TestAnnotation.serialize(map, codecFor)
        if (name === "JSON") {
          assert.strictEqual(encoded[createdAt.id], instant.toISOString())
        } else {
          assert.instanceOf(encoded[createdAt.id], Uint8Array)
        }
        const wire = yield* Schema.encodeEffect(codecFor(TestAnnotation.Encoded))(encoded)
        const across = yield* Schema.decodeUnknownEffect(codecFor(TestAnnotation.Encoded))(wire)
        assert.strictEqual(yield* TestAnnotation.decode(across, queries, codecFor), 4)
        assert.strictEqual((yield* TestAnnotation.decode(across, createdAt, codecFor)).getTime(), instant.getTime())
        assert.deepStrictEqual(yield* TestAnnotation.decode(across, TestAnnotation.tagged, codecFor), ["fast", "unit"])
        assert.deepStrictEqual(
          yield* TestAnnotation.decode(across, TestAnnotation.output, codecFor),
          [{ level: "Info", message: "ok" }]
        )
      })

      // I15
      yield* Test.test({
        label:
          `serialized annotations are read one at a time, keeping unknown ones and defaulting missing ones (${name})`,
        layer
      })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        const map = pipe(
          TestAnnotation.empty,
          TestAnnotation.add(queries, 3),
          TestAnnotation.add(secret, { token: "xyz" })
        )
        const encoded = yield* TestAnnotation.serialize(map, codecFor)
        const wire = yield* Schema.encodeEffect(codecFor(TestAnnotation.Encoded))(encoded)
        const across = yield* Schema.decodeUnknownEffect(codecFor(TestAnnotation.Encoded))(wire)
        assert.strictEqual(yield* TestAnnotation.decode(across, queries, codecFor), 3)
        assert.strictEqual(yield* TestAnnotation.decode(across, labelNote, codecFor), "")
        assert.deepStrictEqual(yield* TestAnnotation.decode(across, secret, codecFor), { token: "xyz" })
      })

      // I16
      yield* Test.test({
        label: `reading an annotation value that does not decode fails with SchemaError (${name})`,
        layer
      })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        const wrong = yield* Schema.encodeEffect(codecFor(Schema.String))("not-a-number")
        const error = yield* Effect.flip(TestAnnotation.decode({ [queries.id]: wrong }, queries, codecFor))
        assert.isTrue(Schema.isSchemaError(error))
      })
    }
  })

  // I17
  yield* Test.suite("render")(function*() {
    const codecFor = RpcSerialization.json.codecFor
    const rows: ReadonlyArray<{
      readonly label: string
      readonly makeEncoded: () => Effect.Effect<TestAnnotation.Encoded, Schema.SchemaError>
      readonly annotations: ReadonlyArray<TestAnnotation.TestAnnotation<any>>
      readonly expected: ReadonlyArray<string>
    }> = [
      {
        label: "renders recorded annotations in the order given",
        makeEncoded: () =>
          TestAnnotation.serialize(
            pipe(
              TestAnnotation.empty,
              TestAnnotation.add(queries, 2),
              TestAnnotation.add(TestAnnotation.retried, 1),
              TestAnnotation.add(TestAnnotation.tagged, ["unit"])
            ),
            codecFor
          ),
        annotations: [TestAnnotation.tagged, queries, TestAnnotation.retried],
        expected: ["#unit", "2 queries", "retried 1×"]
      },
      {
        label: "leaves out annotations that were not recorded",
        makeEncoded: () => TestAnnotation.serialize(TestAnnotation.add(TestAnnotation.empty, queries, 1), codecFor),
        annotations: [TestAnnotation.retried, queries, TestAnnotation.seed],
        expected: ["1 queries"]
      },
      {
        label: "leaves out annotations without a render function",
        makeEncoded: () =>
          TestAnnotation.serialize(
            pipe(
              TestAnnotation.empty,
              TestAnnotation.add(TestAnnotation.output, [{ level: "Info", message: "hi" }]),
              TestAnnotation.add(queries, 1)
            ),
            codecFor
          ),
        annotations: [TestAnnotation.output, queries],
        expected: ["1 queries"]
      },
      {
        label: "leaves out annotations whose render function returns undefined",
        makeEncoded: () =>
          TestAnnotation.serialize(
            pipe(
              TestAnnotation.empty,
              TestAnnotation.add(TestAnnotation.retried, 0),
              TestAnnotation.add(queries, 3)
            ),
            codecFor
          ),
        annotations: [TestAnnotation.retried, queries],
        expected: ["3 queries"]
      },
      {
        label: "leaves out annotations whose encoded value fails to decode",
        makeEncoded: () =>
          Effect.map(
            TestAnnotation.serialize(TestAnnotation.add(TestAnnotation.empty, labelNote, "ok"), codecFor),
            (encoded) => ({ ...encoded, [queries.id]: "corrupt" })
          ),
        annotations: [queries, labelNote],
        expected: ["note: ok"]
      }
    ]

    for (const row of rows) {
      yield* Test.test(`render ${row.label}`)(function*() {
        const encoded = yield* row.makeEncoded()
        const lines = yield* TestAnnotation.render(encoded, row.annotations, codecFor)
        assert.deepStrictEqual(lines, row.expected)
      })
    }
  })
})
