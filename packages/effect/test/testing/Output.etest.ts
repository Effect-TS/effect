import { Console, Deferred, Effect, Layer } from "effect"
import { Assert, Test, TestConsole, TestLogger } from "effect/testing"
import { type TestEvent, TestReport, TestTelemetry } from "effect/testing/runner"
import { failureText, nameOf, outcomes, outputOf } from "./support.ts"

export default Test.root("Output")(function*() {
  yield* Test.suite("test output")(function*() {
    // I1
    yield* Test.test("a test's logs are captured in order, with levels and log annotations")(function*() {
      const report = yield* Test.run(
        Test.test("t")(function*() {
          yield* Effect.logInfo("first")
          yield* Effect.logWarning("second").pipe(Effect.annotateLogs({ requestId: "r1" }))
          yield* Effect.logError("third")
        }),
        { settings: { telemetry: "always" } }
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["t"])))
      Assert.equals(
        TestTelemetry.queryLogs(tel).rows.map((row) => [row.severity, row.text]),
        [
          ["Info", "first"],
          ["Warn", "second"],
          ["Error", "third"]
        ]
      )
      const secondRecord = tel.logs.resourceLogs[0].scopeLogs[0].logRecords![1]
      Assert.someSatisfy(secondRecord.attributes, (kv) => kv.key === "requestId" && kv.value.stringValue === "r1")
    })

    // I2
    yield* Test.test("a test's console writes go to its TestConsole, not to its logs")(function*() {
      let seenLogs: ReadonlyArray<unknown> = []
      let seenErrors: ReadonlyArray<unknown> = []
      const report = yield* Test.run(
        Test.test("t")(function*() {
          yield* Console.log("hello", 1)
          yield* Console.error("oops")
          seenLogs = yield* TestConsole.logLines
          seenErrors = yield* TestConsole.errorLines
        }),
        { settings: { telemetry: "always" } }
      )
      Assert.equals(seenLogs, ["hello", 1])
      Assert.equals(seenErrors, ["oops"])
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["t"]))), [])
    })

    // I3
    yield* Test.test("the logs of tests that run at once go to the test that wrote them")(function*() {
      const aFirst = yield* Deferred.make<void>()
      const bFirst = yield* Deferred.make<void>()
      const report = yield* Test.run(
        Test.suite({ label: "concurrent", concurrency: 2 })([
          Test.test("a")(function*() {
            yield* Effect.logInfo("a1")
            yield* Deferred.succeed(aFirst, undefined)
            yield* Deferred.await(bFirst)
            yield* Effect.logInfo("a2")
          }),
          Test.test("b")(function*() {
            yield* Deferred.await(aFirst)
            yield* Effect.logInfo("b1")
            yield* Deferred.succeed(bFirst, undefined)
            yield* Effect.logInfo("b2")
          })
        ]),
        { settings: { telemetry: "always" } }
      )
      Assert.equals(outcomes(report), { "concurrent › a": "Succeeded", "concurrent › b": "Succeeded" })
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["concurrent", "a"]))), ["Info a1", "Info a2"])
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["concurrent", "b"]))), ["Info b1", "Info b2"])
    })

    // I4
    yield* Test.test("a test reads what it logged with TestLogger.entries")(function*() {
      yield* Effect.logInfo("first")
      yield* Effect.logWarning("second").pipe(Effect.annotateLogs({ key: "val" }))
      const entries = yield* TestLogger.entries
      Assert.equals(entries, [
        { level: "Info", message: "first" },
        { level: "Warn", message: "second", annotations: { key: "val" } }
      ])
    })

    // I5
    yield* Test.suite("attempts")(function*() {
      const rows = [
        [
          "passing retry",
          (calls: { count: number }) =>
            Test.test({ label: "t", retries: 1 })(function*() {
              calls.count++
              yield* Effect.logInfo(`attempt ${calls.count}`)
              if (calls.count === 1) return yield* Effect.fail("flaky")
            }),
          "Succeeded",
          ["Info attempt 2"]
        ],
        [
          "exhausted retries",
          (calls: { count: number }) =>
            Test.test({ label: "t", retries: 1 })(function*() {
              calls.count++
              yield* Effect.logInfo(`attempt ${calls.count}`)
              return yield* Effect.fail(`boom ${calls.count}`)
            }),
          "Failed",
          ["Info attempt 2"]
        ],
        [
          "passing repeats",
          (calls: { count: number }) =>
            Test.test({ label: "t", repeats: 2 })(function*() {
              calls.count++
              yield* Effect.logInfo(`repeat ${calls.count}`)
            }),
          "Succeeded",
          ["Info repeat 2"]
        ],
        [
          "failing repeat",
          (calls: { count: number }) =>
            Test.test({ label: "t", repeats: 3 })(function*() {
              calls.count++
              yield* Effect.logInfo(`repeat ${calls.count}`)
              if (calls.count === 2) return yield* Effect.fail("stopped")
            }),
          "Failed",
          ["Info repeat 2"]
        ]
      ] as const

      for (const [kind, makeSpec, outcome, expected] of rows) {
        yield* Test.test(`a test with ${kind} keeps what the deciding attempt recorded`)(function*() {
          const report = yield* Test.run(makeSpec({ count: 0 }), { settings: { telemetry: "always" } })
          Assert.equals(outcomes(report), { t: outcome })
          Assert.equals(outputOf(Assert.present(TestReport.test(report, ["t"]))), expected)
        })
      }
    })
  })

  yield* Test.suite("suite output")(function*() {
    // I6 (suite)
    yield* Test.test("a suite's output is what its shared layer and hooks logged, reported once on SuiteEnded")(
      function*() {
        const shared = Layer.effectDiscard(
          Effect.acquireRelease(
            Effect.logInfo("shared-acquire"),
            () => Effect.logInfo("shared-release")
          )
        )
        const report = yield* Test.run(
          Test.suite({ label: "s", shared })([
            Test.beforeAll(Effect.logInfo("beforeAll")),
            Test.afterAll(Effect.logInfo("afterAll")),
            Test.beforeEach(Effect.logInfo("beforeEach")),
            Test.afterEach(Effect.logInfo("afterEach")),
            Test.test("a")(Effect.logInfo("body-a")),
            Test.test("b")(Effect.logInfo("body-b"))
          ]),
          { settings: { telemetry: "always" } }
        )
        Assert.strictEquals(
          report.events.filter((event) => event._tag === "SuiteEnded" && nameOf(event) === "s").length,
          1
        )
        Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["s"]))), [
          "Info shared-acquire",
          "Info beforeAll",
          "Info beforeEach",
          "Info afterEach",
          "Info beforeEach",
          "Info afterEach",
          "Info afterAll",
          "Info shared-release"
        ])
        Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "a"]))), ["Info body-a"])
        Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "b"]))), ["Info body-b"])
      }
    )

    // I6 (dynamic spec)
    yield* Test.test("what makes a dynamic spec logs on the suite it is in, next to that suite's shared layer")(
      function*() {
        const shared = Layer.effectDiscard(
          Effect.acquireRelease(
            Effect.logInfo("shared-acquire"),
            () => Effect.logInfo("shared-release")
          )
        )
        const report = yield* Test.run(
          Test.suite({ label: "s", shared })([
            Test.dynamic(function*() {
              yield* Effect.logInfo("making")
              yield* Effect.addFinalizer(() => Effect.logInfo("maker-release"))
              return Test.suite("made")([Test.test("t")(Effect.logInfo("body"))])
            })
          ]),
          { settings: { telemetry: "always" } }
        )
        Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["s"]))), [
          "Info shared-acquire",
          "Info making",
          "Info maker-release",
          "Info shared-release"
        ])
        const made = Assert.present(
          report.events.find((event): event is TestEvent.SuiteEnded =>
            event._tag === "SuiteEnded" && nameOf(event) === "s › made"
          )
        )
        Assert.equals(outputOf(made), [])
        Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "made", "t"]))), ["Info body"])
      }
    )

    // I7
    yield* Test.test("a hook records on the suite it is declared in, whatever suite the test is in")(function*() {
      const report = yield* Test.run(
        Test.suite("outer")([
          Test.beforeEach(Effect.logInfo("outer-before")),
          Test.afterEach(Effect.logInfo("outer-after")),
          Test.suite("inner")([
            Test.beforeEach(Effect.logInfo("inner-before")),
            Test.afterEach(Effect.logInfo("inner-after")),
            Test.test("t")(Effect.logInfo("body"))
          ])
        ]),
        { settings: { telemetry: "always" } }
      )
      Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["outer"]))), [
        "Info outer-before",
        "Info outer-after"
      ])
      Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["outer", "inner"]))), [
        "Info inner-before",
        "Info inner-after"
      ])
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["outer", "inner", "t"]))), ["Info body"])
    })

    // I8
    yield* Test.test("a failing beforeEach leaves its failure on the test and its logs on the suite")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.beforeEach(Effect.andThen(Effect.logError("hook-log"), Effect.fail("hook-boom"))),
          Test.test("t")(Effect.logInfo("unreachable"))
        ])
      )
      Assert.equals(outcomes(report), { "s › t": "Failed" })
      Assert.includes(failureText(TestReport.test(report, ["s", "t"])), "hook-boom")
      Assert.isUndefined(report.events.find((event) => event._tag === "SuiteFailed"))
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "t"]))), [])
      Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["s"]))), ["Error hook-log"])
    })

    // I9
    yield* Test.suite("failing setup output")(function*() {
      const rows = [
        [
          "beforeAll",
          Test.suite("s")([
            Test.beforeAll(Effect.andThen(Effect.logWarning("setup-log"), Effect.fail("setup-boom"))),
            Test.test("a")(Effect.void),
            Test.test("b")(Effect.void)
          ]),
          "Warn setup-log",
          "setup-boom"
        ],
        [
          "shared layer",
          Test.suite({
            label: "s",
            shared: Layer.effectDiscard(Effect.andThen(Effect.logWarning("layer-log"), Effect.fail("layer-boom")))
          })([
            Test.test("a")(Effect.void),
            Test.test("b")(Effect.void)
          ]),
          "Warn layer-log",
          "layer-boom"
        ]
      ] as const

      for (const [kind, spec, expectedLog, expectedError] of rows) {
        yield* Test.test(`a failing ${kind}'s output is on the suite once, never on the tests beneath`)(function*() {
          const report = yield* Test.run(spec)
          Assert.equals(outcomes(report), { "s › a": "Failed", "s › b": "Failed" })
          Assert.includes(failureText(TestReport.test(report, ["s", "a"])), expectedError)
          Assert.includes(failureText(TestReport.test(report, ["s", "b"])), expectedError)
          Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "a"]))), [])
          Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "b"]))), [])
          Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["s"]))), [expectedLog])
        })
      }
    })

    // I10
    yield* Test.test("console writes of what a suite runs go to its TestConsole, not its output")(function*() {
      let suiteConsoleLines: ReadonlyArray<unknown> = []
      let testConsoleLines: ReadonlyArray<unknown> = []
      const shared = Layer.effectDiscard(Console.log("from-shared"))
      const report = yield* Test.run(
        Test.suite({ label: "s", shared })([
          Test.beforeAll(Console.log("from-beforeAll")),
          Test.beforeEach(Console.log("from-beforeEach")),
          Test.afterAll(function*() {
            suiteConsoleLines = yield* TestConsole.logLines
          }),
          Test.test("t")(function*() {
            yield* Console.log("from-test")
            testConsoleLines = yield* TestConsole.logLines
          })
        ]),
        { settings: { telemetry: "always" } }
      )
      Assert.equals(suiteConsoleLines, ["from-shared", "from-beforeAll", "from-beforeEach"])
      Assert.equals(testConsoleLines, ["from-test"])
      const ended = Assert.present(
        report.events.find((event): event is TestEvent.SuiteEnded =>
          event._tag === "SuiteEnded" && nameOf(event) === "s"
        )
      )
      Assert.equals(outputOf(ended), [])
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "t"]))), [])
    })
  })
})
