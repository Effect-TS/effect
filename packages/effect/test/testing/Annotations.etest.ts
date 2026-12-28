import { Context, Effect, pipe, Schema } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation } from "effect/testing"
import { TestReport } from "effect/testing/runner"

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
      const t = Assert.present(TestReport.test(report, ["t"]))
      Assert.strictEquals(TestAnnotation.get(t.annotations, queries), 5)
    })

    yield* Test.test("TestAnnotation.record outside a test is discarded")(function*() {
      const recorded = yield* Effect.setContext(
        Effect.gen(function*() {
          yield* TestAnnotation.record(queries, 7)
          const recorder = yield* TestAnnotation.CurrentRecorder
          return TestAnnotation.get(recorder.annotations(), queries)
        }),
        Context.empty()
      )
      Assert.strictEquals(recorded, 0)
    })

    // I12
    yield* Test.test("an unrecorded annotation reads as its initial value")(function*() {
      Assert.strictEquals(TestAnnotation.get(TestAnnotation.empty, queries), 0)
      Assert.strictEquals(TestAnnotation.get(TestAnnotation.empty, labelNote), "")
    })

    yield* Test.test("add combines a new value with the recorded one without mutating the map")(function*() {
      const first = TestAnnotation.add(TestAnnotation.empty, queries, 2)
      const second = TestAnnotation.add(first, queries, 3)
      Assert.strictEquals(TestAnnotation.get(TestAnnotation.empty, queries), 0)
      Assert.strictEquals(TestAnnotation.get(first, queries), 2)
      Assert.strictEquals(TestAnnotation.get(second, queries), 5)
    })

    yield* Test.test("merge keeps the later map's values for shared keys and preserves others")(function*() {
      const earlier = pipe(
        TestAnnotation.empty,
        TestAnnotation.add(queries, 5),
        TestAnnotation.add(labelNote, "a")
      )
      const later = TestAnnotation.add(TestAnnotation.empty, queries, 10)
      const merged = TestAnnotation.merge(earlier, later)
      Assert.strictEquals(TestAnnotation.get(merged, queries), 10)
      Assert.strictEquals(TestAnnotation.get(merged, labelNote), "a")
      Assert.strictEquals(TestAnnotation.merge(earlier, TestAnnotation.empty), earlier)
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
      }
    ]

    for (const row of rows) {
      yield* Test.test(`${row.name} combines and renders as documented`)(function*() {
        Assert.equals(row.annotation.initial, row.initial)
        for (const [left, right, expected] of row.combined) {
          Assert.equals(row.annotation.combine(left, right), expected)
        }
        if (row.rendered === undefined) {
          Assert.isUndefined(row.annotation.render)
        } else {
          for (const [value, expected] of row.rendered) {
            Assert.strictEquals(row.annotation.render?.(value), expected)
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
          TestAnnotation.add(secret, { token: "ok" })
        )
        const encoded = yield* TestAnnotation.serialize(map, codecFor)
        if (name === "JSON") {
          Assert.strictEquals(encoded[createdAt.id], instant.toISOString())
        } else {
          Assert.instanceOf(encoded[createdAt.id], Uint8Array)
        }
        const wire = yield* Schema.encodeEffect(codecFor(TestAnnotation.Encoded))(encoded)
        const across = yield* Schema.decodeUnknownEffect(codecFor(TestAnnotation.Encoded))(wire)
        Assert.strictEquals(yield* TestAnnotation.decode(across, queries, codecFor), 4)
        Assert.equals(yield* TestAnnotation.decode(across, createdAt, codecFor), instant)
        Assert.equals(yield* TestAnnotation.decode(across, TestAnnotation.tagged, codecFor), ["fast", "unit"])
        Assert.equals(
          yield* TestAnnotation.decode(across, secret, codecFor),
          { token: "ok" }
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
        Assert.strictEquals(yield* TestAnnotation.decode(across, queries, codecFor), 3)
        Assert.strictEquals(yield* TestAnnotation.decode(across, labelNote, codecFor), "")
        Assert.equals(yield* TestAnnotation.decode(across, secret, codecFor), { token: "xyz" })
      })

      // I16
      yield* Test.test({
        label: `reading an annotation value that does not decode fails with SchemaError (${name})`,
        layer
      })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        const wrong = yield* Schema.encodeEffect(codecFor(Schema.String))("not-a-number")
        const error = yield* Effect.flip(TestAnnotation.decode({ [queries.id]: wrong }, queries, codecFor))
        Assert.instanceOf(error, Schema.SchemaError)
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
              TestAnnotation.add(TestAnnotation.seed, 1234),
              TestAnnotation.add(TestAnnotation.tagged, ["unit"])
            ),
            codecFor
          ),
        annotations: [TestAnnotation.tagged, queries, TestAnnotation.seed],
        expected: ["#unit", "2 queries", "seed 1234"]
      },
      {
        label: "leaves out annotations that were not recorded",
        makeEncoded: () => TestAnnotation.serialize(TestAnnotation.add(TestAnnotation.empty, queries, 1), codecFor),
        annotations: [TestAnnotation.tagged, queries, TestAnnotation.seed],
        expected: ["1 queries"]
      },
      {
        label: "leaves out annotations without a render function",
        makeEncoded: () =>
          TestAnnotation.serialize(
            pipe(
              TestAnnotation.empty,
              TestAnnotation.add(secret, { token: "hi" }),
              TestAnnotation.add(queries, 1)
            ),
            codecFor
          ),
        annotations: [secret, queries],
        expected: ["1 queries"]
      },
      {
        label: "leaves out annotations whose render function returns undefined",
        makeEncoded: () =>
          TestAnnotation.serialize(
            pipe(
              TestAnnotation.empty,
              TestAnnotation.add(TestAnnotation.tagged, []),
              TestAnnotation.add(queries, 3)
            ),
            codecFor
          ),
        annotations: [TestAnnotation.tagged, queries],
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
        Assert.equals(lines, row.expected)
      })
    }
  })
})
