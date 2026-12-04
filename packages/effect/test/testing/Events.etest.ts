import { assert } from "@effect/vitest"
import { Cause, Duration, Effect, Schema } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Test, TestAnnotation, TestEvent, TestResult } from "effect/testing"
import { nodesOf, renderTree, runSpec } from "./support.ts"

const jsonCodec = RpcSerialization.json.codecFor

const roundTripJson = <A>(schema: Schema.Codec<A, unknown>, value: A): Effect.Effect<A, Schema.SchemaError> => {
  const codec = jsonCodec(schema)
  return Schema.encodeEffect(codec)(value).pipe(
    Effect.map((encoded) => JSON.parse(JSON.stringify(encoded))),
    Effect.flatMap(Schema.decodeUnknownEffect(codec))
  )
}

export default Test.root("Events")(function*() {
  yield* Test.suite("discovery")(function*() {
    yield* Test.test(
      "a run's first event is Discovered with the whole tree: ids, labels, selection, tags and settings"
    )(
      function*() {
        const run = yield* runSpec(
          Test.suite({ label: "math", tags: ["unit"], timeout: "2 seconds", env: { OUTER: "1", SHARED: "a" } })(
            function*() {
              yield* Test.suite({ label: "ops", retries: 2, env: { SHARED: "b" } })(function*() {
                yield* Test.test({ label: "adds", tags: ["fast"], repeats: 3 })(Effect.void)
              })
              yield* Test.test("subtracts")(Effect.void)
            }
          )
        )

        const first = run.events[0]
        assert.strictEqual(first._tag, "Discovered")
        if (first._tag !== "Discovered") return

        assert.strictEqual(renderTree(first.root), "{ {0 0/0} 1}")

        const nodes = nodesOf(first.root)
        assert.deepStrictEqual(
          nodes.map((node) => ({ tag: node._tag, id: node.id, labels: node.labels, selected: node.selected })),
          [
            { tag: "Suite", id: "", labels: ["math"], selected: true },
            { tag: "Suite", id: "0", labels: ["math", "ops"], selected: true },
            { tag: "Test", id: "0/0", labels: ["math", "ops", "adds"], selected: true },
            { tag: "Test", id: "1", labels: ["math", "subtracts"], selected: true }
          ]
        )

        const adds = nodes[2]
        assert.strictEqual(adds._tag, "Test")
        if (adds._tag !== "Test") return
        assert.deepStrictEqual(TestAnnotation.get(adds.annotations, TestAnnotation.tagged), ["unit", "fast"])
        assert.isTrue(
          adds.settings.timeout !== undefined && Duration.equals(adds.settings.timeout, Duration.seconds(2))
        )
        assert.strictEqual(adds.settings.retries, 2)
        assert.strictEqual(adds.settings.repeats, 3)
        assert.deepStrictEqual(adds.settings.env, { OUTER: "1", SHARED: "b" })

        const subtracts = nodes[3]
        assert.strictEqual(subtracts._tag, "Test")
        if (subtracts._tag !== "Test") return
        assert.deepStrictEqual(TestAnnotation.get(subtracts.annotations, TestAnnotation.tagged), ["unit"])
        assert.deepStrictEqual(subtracts.settings.env, { OUTER: "1", SHARED: "a" })
      }
    )

    yield* Test.test("an unselected test has selected: false and a suite is selected when something beneath it is")(
      function*() {
        const run = yield* runSpec(
          Test.suite("root")(function*() {
            yield* Test.suite("kept")(function*() {
              yield* Test.test({ label: "match", tags: ["pick"] })(Effect.void)
              yield* Test.test("other")(Effect.void)
            })
            yield* Test.suite("dropped")(function*() {
              yield* Test.test("unmatched")(Effect.void)
            })
          }),
          { select: { tags: ["pick"] } }
        )

        assert.strictEqual(renderTree(run.root), "{ {0 0/0 (0/1)} ({1 (1/0)})}")
        assert.deepStrictEqual(
          run.tests.map((test) => test.id),
          ["0/0"]
        )
      }
    )

    yield* Test.test("each dynamic suite made emits one more Discovered in the order the run reached them")(
      function*() {
        const run = yield* runSpec(
          Test.suite("root")(function*() {
            yield* Test.dynamic("first")(Effect.succeed([Test.test("a")(Effect.void)]))
            yield* Test.dynamic("second")(Effect.succeed([Test.test("b")(Effect.void), Test.test("c")(Effect.void)]))
          })
        )

        const discovered = run.events.filter((event) => event._tag === "Discovered")
        assert.strictEqual(discovered.length, 3)

        const initial = discovered[0].root
        assert.strictEqual(initial._tag, "Suite")
        if (initial._tag !== "Suite") return
        assert.deepStrictEqual(
          initial.children.map((child) =>
            child._tag === "Suite"
              ? { id: child.id, dynamic: child.dynamic, children: child.children.length }
              : undefined
          ),
          [
            { id: "0", dynamic: true, children: 0 },
            { id: "1", dynamic: true, children: 0 }
          ]
        )

        assert.strictEqual(discovered[1].root.id, "0")
        assert.strictEqual(discovered[1].root._tag, "Suite")
        if (discovered[1].root._tag === "Suite") {
          assert.isUndefined(discovered[1].root.dynamic)
          assert.deepStrictEqual(discovered[1].root.children.map((child) => child.id), ["0/0"])
        }

        assert.strictEqual(discovered[2].root.id, "1")
        assert.strictEqual(discovered[2].root._tag, "Suite")
        if (discovered[2].root._tag === "Suite") {
          assert.isUndefined(discovered[2].root.dynamic)
          assert.deepStrictEqual(discovered[2].root.children.map((child) => child.id), ["1/0", "1/1"])
        }
      }
    )
  })

  yield* Test.suite("ordering and pre-run data")(function*() {
    yield* Test.test("suites start before and end after what they hold, and each test starts then ends")(function*() {
      const run = yield* runSpec(
        Test.suite("outer")(function*() {
          yield* Test.suite("inner")(function*() {
            yield* Test.test("passes")(Effect.void)
            yield* Test.test("fails")(Effect.fail("boom"))
          })
          yield* Test.test("last")(Effect.void)
        })
      )

      assert.deepStrictEqual(run.trace, [
        "Discovered",
        "SuiteStarted ",
        "SuiteStarted 0",
        "TestStarted 0/0",
        "TestEnded 0/0 Succeeded",
        "TestStarted 0/1",
        "TestEnded 0/1 Failed",
        "SuiteEnded 0",
        "TestStarted 1",
        "TestEnded 1 Succeeded",
        "SuiteEnded "
      ])
    })

    yield* Test.test("TestStarted carries what is known before the test runs, such as its tags")(function*() {
      const custom = TestAnnotation.make("test/events/Custom", {
        schema: Schema.Number,
        initial: 0,
        combine: (a, b) => a + b
      })

      const run = yield* runSpec(
        Test.suite({ label: "outer", tags: ["suite-tag"] })(function*() {
          yield* Test.test({ label: "t", tags: ["test-tag"] })(TestAnnotation.record(custom, 7))
        })
      )

      const started = run.events.find((event) => event._tag === "TestStarted")
      const ended = run.events.find((event) => event._tag === "TestEnded")
      assert.isDefined(started)
      assert.isDefined(ended)
      if (started?._tag !== "TestStarted" || ended?._tag !== "TestEnded") return

      assert.deepStrictEqual(TestAnnotation.get(started.annotations, TestAnnotation.tagged), ["suite-tag", "test-tag"])
      assert.strictEqual(TestAnnotation.get(started.annotations, custom), 0)
      assert.deepStrictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["suite-tag", "test-tag"])
      assert.strictEqual(TestAnnotation.get(ended.annotations, custom), 7)
    })
  })

  yield* Test.suite("event serialization")(function*() {
    const taggedMap = TestAnnotation.add(TestAnnotation.empty, TestAnnotation.tagged, ["unit", "fast"])
    const outputMap = TestAnnotation.add(TestAnnotation.empty, TestAnnotation.output, [
      { level: "Info", message: "hello" }
    ])
    const endedMap = TestAnnotation.add(
      TestAnnotation.add(outputMap, TestAnnotation.retried, 2),
      TestAnnotation.seed,
      99
    )

    const cases: ReadonlyArray<{
      readonly name: string
      readonly event: TestEvent.Event
      readonly check: (decoded: TestEvent.PartialEvent) => Effect.Effect<void, Schema.SchemaError>
    }> = [
      {
        name: "Discovered with dynamic node, tags and settings",
        event: {
          _tag: "Discovered",
          timestamp: 1000,
          root: {
            _tag: "Suite",
            id: "",
            labels: ["root"],
            selected: true,
            children: [
              {
                _tag: "Test",
                id: "0",
                labels: ["root", "adds"],
                selected: true,
                annotations: taggedMap,
                settings: { timeout: Duration.seconds(3), retries: 1, env: { KEY: "val", DROP: null } }
              },
              {
                _tag: "Suite",
                id: "1",
                labels: ["root", "dyn"],
                selected: true,
                dynamic: true,
                children: []
              }
            ]
          }
        },
        check: Effect.fnUntraced(function*(decoded) {
          assert.strictEqual(decoded._tag, "Discovered")
          if (decoded._tag !== "Discovered") return
          assert.strictEqual(decoded.timestamp, 1000)
          assert.strictEqual(decoded.root._tag, "Suite")
          if (decoded.root._tag !== "Suite") return
          const [first, second] = decoded.root.children
          assert.strictEqual(first._tag, "Test")
          if (first._tag === "Test") {
            assert.deepStrictEqual(
              yield* TestAnnotation.decode(first.annotations, TestAnnotation.tagged, jsonCodec),
              ["unit", "fast"]
            )
            assert.isTrue(
              first.settings.timeout !== undefined && Duration.equals(first.settings.timeout, Duration.seconds(3))
            )
            assert.strictEqual(first.settings.retries, 1)
            assert.deepStrictEqual(first.settings.env, { KEY: "val", DROP: null })
          }
          assert.strictEqual(second._tag, "Suite")
          if (second._tag === "Suite") {
            assert.strictEqual(second.dynamic, true)
          }
        })
      },
      {
        name: "SuiteStarted",
        event: { _tag: "SuiteStarted", id: "0", labels: ["root", "math"], timestamp: 1001 },
        check: (decoded) =>
          Effect.sync(() => {
            assert.deepStrictEqual(decoded, {
              _tag: "SuiteStarted",
              id: "0",
              labels: ["root", "math"],
              timestamp: 1001
            })
          })
      },
      {
        name: "SuiteEnded with output annotations",
        event: { _tag: "SuiteEnded", id: "0", labels: ["root", "math"], annotations: outputMap, timestamp: 1005 },
        check: Effect.fnUntraced(function*(decoded) {
          assert.strictEqual(decoded._tag, "SuiteEnded")
          if (decoded._tag !== "SuiteEnded") return
          assert.strictEqual(decoded.id, "0")
          assert.strictEqual(decoded.timestamp, 1005)
          assert.deepStrictEqual(
            yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.output, jsonCodec),
            [{ level: "Info", message: "hello" }]
          )
        })
      },
      {
        name: "SuiteFailed with failure cause",
        event: {
          _tag: "SuiteFailed",
          id: "0",
          labels: ["root", "math"],
          cause: Cause.fail(new Error("cleanup exploded")),
          timestamp: 1004
        },
        check: (decoded) =>
          Effect.sync(() => {
            assert.strictEqual(decoded._tag, "SuiteFailed")
            if (decoded._tag !== "SuiteFailed") return
            assert.strictEqual(decoded.id, "0")
            assert.include(Cause.pretty(decoded.cause), "cleanup exploded")
          })
      },
      {
        name: "TestStarted with tags",
        event: { _tag: "TestStarted", id: "0/0", labels: ["root", "adds"], annotations: taggedMap, timestamp: 1002 },
        check: Effect.fnUntraced(function*(decoded) {
          assert.strictEqual(decoded._tag, "TestStarted")
          if (decoded._tag !== "TestStarted") return
          assert.strictEqual(decoded.id, "0/0")
          assert.deepStrictEqual(
            yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.tagged, jsonCodec),
            ["unit", "fast"]
          )
        })
      },
      {
        name: "TestEnded passing with duration and annotations",
        event: {
          _tag: "TestEnded",
          id: "0/0",
          labels: ["root", "adds"],
          result: TestResult.succeeded,
          duration: Duration.millis(42),
          annotations: endedMap,
          timestamp: 1003
        },
        check: Effect.fnUntraced(function*(decoded) {
          assert.strictEqual(decoded._tag, "TestEnded")
          if (decoded._tag !== "TestEnded") return
          assert.strictEqual(decoded.result._tag, "Succeeded")
          assert.isTrue(Duration.equals(decoded.duration, Duration.millis(42)))
          assert.strictEqual(yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.retried, jsonCodec), 2)
          assert.strictEqual(yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.seed, jsonCodec), 99)
          assert.deepStrictEqual(
            yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.output, jsonCodec),
            [{ level: "Info", message: "hello" }]
          )
        })
      },
      {
        name: "TestEnded failing with failure cause",
        event: {
          _tag: "TestEnded",
          id: "0/1",
          labels: ["root", "fails"],
          result: TestResult.failed(Cause.fail(new Error("assertion mismatch"))),
          duration: Duration.millis(7),
          annotations: TestAnnotation.empty,
          timestamp: 1004
        },
        check: (decoded) =>
          Effect.sync(() => {
            assert.strictEqual(decoded._tag, "TestEnded")
            if (decoded._tag !== "TestEnded") return
            assert.strictEqual(decoded.result._tag, "Failed")
            if (decoded.result._tag !== "Failed") return
            assert.include(Cause.pretty(decoded.result.cause), "assertion mismatch")
          })
      }
    ]

    for (const row of cases) {
      yield* Test.test(`${row.name} crosses a process boundary`)(function*() {
        const partial = yield* TestEvent.serializeEvent(row.event, jsonCodec)
        const decoded = yield* roundTripJson(TestEvent.PartialEvent, partial)
        yield* row.check(decoded)
      })
    }
  })

  yield* Test.suite("TestResult serialization")(function*() {
    const cases: ReadonlyArray<{
      readonly name: string
      readonly result: TestResult.Result
      readonly check: (decoded: TestResult.Result) => void
    }> = [
      {
        name: "Succeeded",
        result: TestResult.succeeded,
        check: (decoded) => assert.deepStrictEqual(decoded, TestResult.succeeded)
      },
      {
        name: "Ignored",
        result: TestResult.ignored,
        check: (decoded) => assert.deepStrictEqual(decoded, TestResult.ignored)
      },
      {
        name: "Failed with an Error cause",
        result: TestResult.failed(Cause.fail(new Error("expected 4"))),
        check: (decoded) => {
          assert.strictEqual(decoded._tag, "Failed")
          if (decoded._tag !== "Failed") return
          const pretty = Cause.pretty(decoded.cause)
          assert.include(pretty, "expected 4")
        }
      },
      {
        name: "Failed with a defect cause",
        result: TestResult.failed(Cause.die("unexpected defect")),
        check: (decoded) => {
          assert.strictEqual(decoded._tag, "Failed")
          if (decoded._tag !== "Failed") return
          assert.include(Cause.pretty(decoded.cause), "unexpected defect")
        }
      }
    ]

    for (const row of cases) {
      yield* Test.test(`${row.name} crosses a process boundary`)(function*() {
        const decoded = yield* roundTripJson(TestResult.Result, row.result)
        row.check(decoded)
      })
    }
  })

  yield* Test.suite("file run event serialization")(function*() {
    const cases: ReadonlyArray<{
      readonly name: string
      readonly run: Effect.Effect<void, Schema.SchemaError>
    }> = [
      {
        name: "RunStarted",
        run: Effect.gen(function*() {
          const event: TestEvent.RunStarted = {
            _tag: "RunStarted",
            jobs: [
              { id: "a.etest.ts", file: "/repo/a.etest.ts", project: "core" },
              { id: "virtual:b" }
            ],
            timestamp: 10
          }
          const decoded = yield* roundTripJson(TestEvent.RunStarted, event)
          assert.deepStrictEqual(decoded, event)
        })
      },
      {
        name: "FileStarted",
        run: Effect.gen(function*() {
          const event: TestEvent.FileStarted = {
            _tag: "FileStarted",
            job: 0,
            id: "a.etest.ts",
            file: "/repo/a.etest.ts",
            project: "core",
            timestamp: 20
          }
          const decoded = yield* roundTripJson(TestEvent.FileStarted, event)
          assert.deepStrictEqual(decoded, event)
        })
      },
      {
        name: "FileFailed",
        run: Effect.gen(function*() {
          const event: TestEvent.FileFailed = {
            _tag: "FileFailed",
            job: 0,
            id: "a.etest.ts",
            cause: Cause.fail(new Error("worker crashed")),
            timestamp: 30
          }
          const decoded = yield* roundTripJson(TestEvent.FileFailed, event)
          assert.strictEqual(decoded._tag, "FileFailed")
          assert.strictEqual(decoded.job, 0)
          assert.strictEqual(decoded.id, "a.etest.ts")
          assert.strictEqual(decoded.timestamp, 30)
          assert.include(Cause.pretty(decoded.cause), "worker crashed")
        })
      },
      {
        name: "FileEnded",
        run: Effect.gen(function*() {
          const event: TestEvent.FileEnded = {
            _tag: "FileEnded",
            job: 0,
            id: "a.etest.ts",
            timestamp: 40
          }
          const decoded = yield* roundTripJson(TestEvent.FileEnded, event)
          assert.deepStrictEqual(decoded, event)
        })
      },
      {
        name: "RunEnded",
        run: Effect.gen(function*() {
          const event: TestEvent.RunEnded = {
            _tag: "RunEnded",
            timestamp: 50
          }
          const decoded = yield* roundTripJson(TestEvent.RunEnded, event)
          assert.deepStrictEqual(decoded, event)
        })
      }
    ]

    for (const row of cases) {
      yield* Test.test(`${row.name} crosses a process boundary`)(row.run)
    }
  })
})
