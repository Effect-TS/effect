import { assert } from "@effect/vitest"
import { Console, Deferred, Effect, Layer } from "effect"
import { Test, TestAnnotation, TestConsole, type TestEvent, TestLogger, TestReport } from "effect/testing"
import { failureText, outcomes, outputOf } from "./support.ts"

export default Test.root("Output")(function*() {
  yield* Test.suite("test output")(function*() {
    // I1
    yield* Test.test("a test's output is what it logged, in order, with levels and log annotations")(function*() {
      const report = yield* Test.run(
        Test.test("t")(function*() {
          yield* Effect.logInfo("first")
          yield* Effect.logWarning("second").pipe(Effect.annotateLogs({ requestId: "r1" }))
          yield* Effect.logError("third")
        })
      )
      assert.deepStrictEqual(
        TestAnnotation.get(TestReport.test(report, ["t"])!.annotations, TestAnnotation.output),
        [
          { level: "Info", message: "first" },
          { level: "Warn", message: "second", annotations: { requestId: "r1" } },
          { level: "Error", message: "third" }
        ]
      )
    })

    // I2
    yield* Test.test("a test's console writes go to its TestConsole, not to its output")(function*() {
      let seenLogs: ReadonlyArray<unknown> = []
      let seenErrors: ReadonlyArray<unknown> = []
      const report = yield* Test.run(
        Test.test("t")(function*() {
          yield* Console.log("hello", 1)
          yield* Console.error("oops")
          seenLogs = yield* TestConsole.logLines
          seenErrors = yield* TestConsole.errorLines
        })
      )
      assert.deepStrictEqual(seenLogs, ["hello", 1])
      assert.deepStrictEqual(seenErrors, ["oops"])
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["t"])!), [])
    })

    // I3
    yield* Test.test("the output of tests that run at once goes to the test that wrote it")(function*() {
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
        ])
      )
      assert.deepStrictEqual(outcomes(report), { "concurrent › a": "Succeeded", "concurrent › b": "Succeeded" })
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["concurrent", "a"])!), ["Info a1", "Info a2"])
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["concurrent", "b"])!), ["Info b1", "Info b2"])
    })

    // I4
    yield* Test.test("a test reads what it logged with TestLogger.entries")(function*() {
      yield* Effect.logInfo("first")
      yield* Effect.logWarning("second").pipe(Effect.annotateLogs({ key: "val" }))
      const entries = yield* TestLogger.entries
      assert.deepStrictEqual(entries, [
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
          const report = yield* Test.run(makeSpec({ count: 0 }))
          assert.deepStrictEqual(outcomes(report), { t: outcome })
          assert.deepStrictEqual(outputOf(TestReport.test(report, ["t"])!), expected)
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
          ])
        )
        assert.strictEqual(report.events.filter((event) => event._tag === "SuiteEnded" && event.id === "").length, 1)
        assert.deepStrictEqual(outputOf(TestReport.suite(report, ["s"])!), [
          "Info shared-acquire",
          "Info beforeAll",
          "Info beforeEach",
          "Info afterEach",
          "Info beforeEach",
          "Info afterEach",
          "Info afterAll",
          "Info shared-release"
        ])
        assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "a"])!), ["Info body-a"])
        assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "b"])!), ["Info body-b"])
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
          ])
        )
        assert.deepStrictEqual(outputOf(TestReport.suite(report, ["s"])!), [
          "Info shared-acquire",
          "Info making",
          "Info maker-release",
          "Info shared-release"
        ])
        const made = report.events.find((event): event is TestEvent.SuiteEnded =>
          event._tag === "SuiteEnded" && event.id === "0"
        )
        assert.isDefined(made)
        assert.deepStrictEqual(outputOf(made), [])
        assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "made", "t"])!), ["Info body"])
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
        ])
      )
      assert.deepStrictEqual(outputOf(TestReport.suite(report, ["outer"])!), ["Info outer-before", "Info outer-after"])
      assert.deepStrictEqual(outputOf(TestReport.suite(report, ["outer", "inner"])!), [
        "Info inner-before",
        "Info inner-after"
      ])
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["outer", "inner", "t"])!), ["Info body"])
    })

    // I8
    yield* Test.test("a failing beforeEach leaves its failure on the test and its logs on the suite")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.beforeEach(Effect.andThen(Effect.logError("hook-log"), Effect.fail("hook-boom"))),
          Test.test("t")(Effect.logInfo("unreachable"))
        ])
      )
      assert.deepStrictEqual(outcomes(report), { "s › t": "Failed" })
      assert.include(failureText(TestReport.test(report, ["s", "t"])), "hook-boom")
      assert.isUndefined(report.events.find((event) => event._tag === "SuiteFailed"))
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "t"])!), [])
      assert.deepStrictEqual(outputOf(TestReport.suite(report, ["s"])!), ["Error hook-log"])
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
          assert.deepStrictEqual(outcomes(report), { "s › a": "Failed", "s › b": "Failed" })
          assert.include(failureText(TestReport.test(report, ["s", "a"])), expectedError)
          assert.include(failureText(TestReport.test(report, ["s", "b"])), expectedError)
          assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "a"])!), [])
          assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "b"])!), [])
          assert.deepStrictEqual(outputOf(TestReport.suite(report, ["s"])!), [expectedLog])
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
        ])
      )
      assert.deepStrictEqual(suiteConsoleLines, ["from-shared", "from-beforeAll", "from-beforeEach"])
      assert.deepStrictEqual(testConsoleLines, ["from-test"])
      const ended = report.events.find((event): event is TestEvent.SuiteEnded =>
        event._tag === "SuiteEnded" && event.id === ""
      )
      assert.isDefined(ended)
      assert.deepStrictEqual(outputOf(ended), [])
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["s", "t"])!), [])
    })
  })
})
