import { Cause, Config, Duration, Effect, Schema } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation } from "effect/testing"
import { TestEvent, TestReport, TestResult, TestTelemetry } from "effect/testing/runner"
import { failureOf, nodesOf, renderTree, trace } from "./support.ts"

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
      "a run's first event is Discovered with the whole tree: labels, selection, tags and settings"
    )(
      function*() {
        const report = yield* Test.run(
          Test.suite({
            label: "math",
            tags: ["unit"],
            timeout: "2 seconds",
            env: { OUTER: "private-sentinel", SHARED: "a" }
          })(
            function*() {
              yield* Test.suite({ label: "ops", retries: 2, env: { SHARED: "b" } })(function*() {
                yield* Test.test({ label: "adds", tags: ["fast"], repeats: 3 })(function*() {
                  Assert.strictEquals(yield* Config.String("OUTER"), "private-sentinel")
                  Assert.strictEquals(yield* Config.String("SHARED"), "b")
                })
              })
              yield* Test.test("subtracts")(Effect.void)
            }
          )
        )

        const first = report.events[0]
        Assert.hasTag(first, "Discovered")

        Assert.strictEquals(renderTree(first.root), "{math {ops adds} subtracts}")

        const nodes = nodesOf(first.root)
        Assert.equals(
          nodes.map((node) => ({ tag: node._tag, labels: node.labels, selected: node.selected })),
          [
            { tag: "Suite", labels: ["math"], selected: true },
            { tag: "Suite", labels: ["math", "ops"], selected: true },
            { tag: "Test", labels: ["math", "ops", "adds"], selected: true },
            { tag: "Test", labels: ["math", "subtracts"], selected: true }
          ]
        )

        const adds = nodes[2]
        Assert.hasTag(adds, "Test")
        Assert.equals(TestAnnotation.get(adds.annotations, TestAnnotation.tagged), ["unit", "fast"])
        Assert.equals(adds.settings.timeout, Duration.seconds(2))
        Assert.strictEquals(adds.settings.retries, 2)
        Assert.strictEquals(adds.settings.repeats, 3)
        Assert.isFalse("env" in adds.settings)
        Assert.strictEquals(TestReport.summarize(report).passed, 2)
        Assert.isFalse(JSON.stringify(report).includes("private-sentinel"))

        const subtracts = nodes[3]
        Assert.hasTag(subtracts, "Test")
        Assert.equals(TestAnnotation.get(subtracts.annotations, TestAnnotation.tagged), ["unit"])
        Assert.isFalse("env" in subtracts.settings)
      }
    )

    yield* Test.test("an unselected test has selected: false and a suite is selected when something beneath it is")(
      function*() {
        const report = yield* Test.run(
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

        const discovered = Assert.present(report.events.find((event) => event._tag === "Discovered"))
        Assert.strictEquals(renderTree(discovered.root), "{root {kept match (other)} ({dropped (unmatched)})}")
        Assert.equals(
          TestReport.tests(report).flatMap((test) => test.result === undefined ? [] : [test.labels]),
          [["root", "kept", "match"]]
        )
      }
    )

    yield* Test.test("each dynamic spec made emits one more Discovered in the order the run reached them")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")(function*() {
            yield* Test.dynamic(Effect.succeed(Test.suite("first")([Test.test("a")(Effect.void)])))
            yield* Test.dynamic(Effect.succeed(Test.test("second")(Effect.void)))
          })
        )

        const discovered = report.events.filter((event) => event._tag === "Discovered")
        Assert.equals(
          discovered.map((event) => renderTree(event.root)),
          ["{root <> <>}", "{first a}", "second"]
        )
      }
    )
  })

  yield* Test.suite("ordering and pre-run data")(function*() {
    yield* Test.test("suites start before and end after what they hold, and each test starts then ends")(function*() {
      const report = yield* Test.run(
        Test.suite("outer")(function*() {
          yield* Test.suite("inner")(function*() {
            yield* Test.test("passes")(Effect.void)
            yield* Test.test("fails")(Effect.fail("boom"))
          })
          yield* Test.test("last")(Effect.void)
        })
      )

      Assert.equals(trace(report.events), [
        "Discovered",
        "SuiteStarted outer",
        "SuiteStarted outer › inner",
        "TestStarted outer › inner › passes",
        "TestEnded outer › inner › passes Succeeded",
        "TestStarted outer › inner › fails",
        "TestEnded outer › inner › fails Failed",
        "SuiteEnded outer › inner",
        "TestStarted outer › last",
        "TestEnded outer › last Succeeded",
        "SuiteEnded outer"
      ])
    })

    yield* Test.test("TestStarted carries what is known before the test runs, such as its tags")(function*() {
      const custom = TestAnnotation.make("test/events/Custom", {
        schema: Schema.Number,
        initial: 0,
        combine: (a, b) => a + b
      })

      const report = yield* Test.run(
        Test.suite({ label: "outer", tags: ["suite-tag"] })(function*() {
          yield* Test.test({ label: "t", tags: ["test-tag"] })(TestAnnotation.record(custom, 7))
        })
      )

      const started = report.events.find((event) => event._tag === "TestStarted")
      const ended = report.events.find((event) => event._tag === "TestEnded")
      Assert.hasTag(started, "TestStarted")
      Assert.hasTag(ended, "TestEnded")

      Assert.equals(TestAnnotation.get(started.annotations, TestAnnotation.tagged), ["suite-tag", "test-tag"])
      Assert.strictEquals(TestAnnotation.get(started.annotations, custom), 0)
      Assert.equals(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["suite-tag", "test-tag"])
      Assert.strictEquals(TestAnnotation.get(ended.annotations, custom), 7)
    })
  })

  yield* Test.suite("event serialization")(function*() {
    const taggedMap = TestAnnotation.add(TestAnnotation.empty, TestAnnotation.tagged, ["unit", "fast"])
    const logsPayload = (message: string) => ({
      resourceLogs: [{
        resource: { attributes: [], droppedAttributesCount: 0 },
        scopeLogs: [{
          scope: { name: "effect" },
          logRecords: [{
            timeUnixNano: "1000000000",
            observedTimeUnixNano: "1000000000",
            severityNumber: 9 as const,
            severityText: "Info",
            body: { stringValue: message },
            attributes: [],
            droppedAttributesCount: 0
          }]
        }]
      }]
    })
    const logsMap = TestAnnotation.add(TestAnnotation.empty, TestTelemetry.logs, logsPayload("hello"))
    const endedMap = TestAnnotation.add(logsMap, TestAnnotation.seed, 99)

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
                settings: { timeout: Duration.seconds(3), retries: 1 }
              },
              {
                _tag: "Dynamic",
                id: "1",
                labels: ["root"],
                selected: true
              }
            ]
          }
        },
        check: Effect.fnUntraced(function*(decoded) {
          Assert.hasTag(decoded, "Discovered")
          Assert.strictEquals(decoded.timestamp, 1000)
          Assert.hasTag(decoded.root, "Suite")
          const [first, second] = decoded.root.children
          Assert.hasTag(first, "Test")
          Assert.equals(
            yield* TestAnnotation.decode(first.annotations, TestAnnotation.tagged, jsonCodec),
            ["unit", "fast"]
          )
          Assert.equals(first.settings.timeout, Duration.seconds(3))
          Assert.strictEquals(first.settings.retries, 1)
          Assert.isFalse("env" in first.settings)
          Assert.equals(second, { _tag: "Dynamic", id: "1", labels: ["root"], selected: true })
        })
      },
      {
        name: "a later Discovered naming the placeholder it replaces",
        event: {
          _tag: "Discovered",
          timestamp: 1000,
          replaces: "1",
          root: { _tag: "Suite", id: "2", labels: ["root", "made"], selected: true, children: [] }
        },
        check: (decoded) =>
          Effect.sync(() => {
            Assert.strictEquals(decoded._tag === "Discovered" ? decoded.replaces : undefined, "1")
          })
      },
      {
        name: "SuiteStarted",
        event: { _tag: "SuiteStarted", id: "0", labels: ["root", "math"], timestamp: 1001 },
        check: (decoded) =>
          Effect.sync(() => {
            Assert.equals(decoded, {
              _tag: "SuiteStarted",
              id: "0",
              labels: ["root", "math"],
              timestamp: 1001
            })
          })
      },
      {
        name: "SuiteEnded with telemetry log annotations",
        event: { _tag: "SuiteEnded", id: "0", labels: ["root", "math"], annotations: logsMap, timestamp: 1005 },
        check: Effect.fnUntraced(function*(decoded) {
          Assert.hasTag(decoded, "SuiteEnded")
          Assert.strictEquals(decoded.id, "0")
          Assert.strictEquals(decoded.timestamp, 1005)
          const tel = yield* TestTelemetry.of(decoded, jsonCodec)
          Assert.equals(
            TestTelemetry.queryLogs(tel).rows.map((row) => [row.severity, row.text]),
            [["Info", "hello"]]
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
            Assert.hasTag(decoded, "SuiteFailed")
            Assert.strictEquals(decoded.id, "0")
            Assert.includes(Cause.pretty(decoded.cause), "cleanup exploded")
          })
      },
      {
        name: "TestStarted with tags",
        event: { _tag: "TestStarted", id: "0/0", labels: ["root", "adds"], annotations: taggedMap, timestamp: 1002 },
        check: Effect.fnUntraced(function*(decoded) {
          Assert.hasTag(decoded, "TestStarted")
          Assert.strictEquals(decoded.id, "0/0")
          Assert.equals(
            yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.tagged, jsonCodec),
            ["unit", "fast"]
          )
        })
      },
      {
        name: "TestEnded passing after a failed attempt, with durations and annotations",
        event: {
          _tag: "TestEnded",
          id: "0/0",
          labels: ["root", "adds"],
          result: TestResult.succeeded,
          duration: Duration.millis(42),
          annotations: endedMap,
          attempts: [{
            result: TestResult.failed(Cause.fail(new Error("first try"))),
            duration: Duration.millis(5),
            annotations: TestAnnotation.add(
              TestAnnotation.empty,
              TestTelemetry.logs,
              logsPayload("before the failure")
            )
          }],
          timestamp: 1003
        },
        check: Effect.fnUntraced(function*(decoded) {
          Assert.hasTag(decoded, "TestEnded")
          Assert.hasTag(decoded.result, "Succeeded")
          Assert.equals(decoded.duration, Duration.millis(42))
          Assert.strictEquals(decoded.attempts.length, 1)
          const attempt = decoded.attempts[0]
          Assert.includes(Cause.pretty(failureOf(attempt.result).cause), "first try")
          Assert.equals(attempt.duration, Duration.millis(5))
          Assert.equals(
            TestTelemetry.queryLogs(yield* TestTelemetry.of(attempt, jsonCodec)).rows.map((row) => row.text),
            ["before the failure"]
          )
          Assert.strictEquals(yield* TestAnnotation.decode(decoded.annotations, TestAnnotation.seed, jsonCodec), 99)
          Assert.equals(
            TestTelemetry.queryLogs(yield* TestTelemetry.of(decoded, jsonCodec)).rows.map((row) => row.text),
            ["hello"]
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
          attempts: [],
          timestamp: 1004
        },
        check: (decoded) =>
          Effect.sync(() => {
            Assert.hasTag(decoded, "TestEnded")
            Assert.hasTag(decoded.result, "Failed")
            Assert.includes(Cause.pretty(decoded.result.cause), "assertion mismatch")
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
        check: (decoded) => Assert.equals(decoded, TestResult.succeeded)
      },
      {
        name: "Ignored",
        result: TestResult.ignored,
        check: (decoded) => Assert.equals(decoded, TestResult.ignored)
      },
      {
        name: "Failed with an Error cause",
        result: TestResult.failed(Cause.fail(new Error("expected 4"))),
        check: (decoded) => {
          Assert.hasTag(decoded, "Failed")
          const pretty = Cause.pretty(decoded.cause)
          Assert.includes(pretty, "expected 4")
        }
      },
      {
        name: "Failed with a defect cause",
        result: TestResult.failed(Cause.die("unexpected defect")),
        check: (decoded) => {
          Assert.hasTag(decoded, "Failed")
          Assert.includes(Cause.pretty(decoded.cause), "unexpected defect")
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
          Assert.equals(decoded, event)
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
          Assert.equals(decoded, event)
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
          Assert.hasTag(decoded, "FileFailed")
          Assert.strictEquals(decoded.job, 0)
          Assert.strictEquals(decoded.id, "a.etest.ts")
          Assert.strictEquals(decoded.timestamp, 30)
          Assert.includes(Cause.pretty(decoded.cause), "worker crashed")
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
          Assert.equals(decoded, event)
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
          Assert.equals(decoded, event)
        })
      }
    ]

    for (const row of cases) {
      yield* Test.test(`${row.name} crosses a process boundary`)(row.run)
    }
  })
})
