import { assert } from "@effect/vitest"
import { Clock, Config, Console, Context, Deferred, Effect, Exit, Fiber, Layer, Random, References } from "effect"
import {
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  type TestEvent,
  TestLogger,
  TestRandom,
  TestReport,
  TestServices
} from "effect/testing"
import { outcomes, outputOf } from "./support.ts"

class LiveMarker extends Context.Service<LiveMarker, string>()("LiveMarker") {
  static readonly layer = Layer.succeed(LiveMarker, "live")
}

class Db extends Context.Service<Db, { readonly builtAt: number }>()("Db") {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function*() {
      const builtAt = yield* Clock.currentTimeMillis
      yield* Effect.sleep("5 millis")
      return { builtAt }
    })
  )
}

class SharedClockService extends Context.Service<
  SharedClockService,
  {
    readonly builtAt: number
    readonly backgroundWoke: Deferred.Deferred<boolean>
    readonly now: Effect.Effect<number>
  }
>()("SharedClockService") {
  static readonly layer = Layer.effect(
    SharedClockService,
    Effect.gen(function*() {
      const builtAt = yield* Clock.currentTimeMillis
      const backgroundWoke = yield* Deferred.make<boolean>()
      yield* Effect.sleep("5 millis").pipe(
        Effect.andThen(Deferred.succeed(backgroundWoke, true)),
        Effect.forkScoped
      )
      return {
        builtAt,
        backgroundWoke,
        now: Clock.currentTimeMillis
      }
    })
  )
}

const CustomRunRef = Context.Reference<string>("CustomRunRef", {
  defaultValue: () => "default"
})

export default Test.root("Services")(function*() {
  yield* Test.suite("isolation")(function*() {
    const isolationRows = [
      {
        name: "TestClock",
        first: Effect.gen(function*() {
          yield* TestClock.adjust("10 seconds")
          assert.strictEqual(yield* Clock.currentTimeMillis, 10_000)
        }),
        second: Effect.gen(function*() {
          assert.strictEqual(yield* Clock.currentTimeMillis, 0)
        })
      },
      {
        name: "TestConsole",
        first: Effect.gen(function*() {
          yield* Console.log("from-first")
          assert.deepStrictEqual(yield* TestConsole.logLines, ["from-first"])
        }),
        second: Effect.gen(function*() {
          assert.deepStrictEqual(yield* TestConsole.logLines, [])
        })
      },
      {
        name: "TestLogger",
        first: Effect.gen(function*() {
          yield* Effect.log("from-first")
          assert.strictEqual((yield* TestLogger.entries).length, 1)
        }),
        second: Effect.gen(function*() {
          assert.deepStrictEqual(yield* TestLogger.entries, [])
        })
      },
      {
        name: "TestRandom",
        first: Effect.gen(function*() {
          yield* TestRandom.feedInts(111, 222)
          assert.strictEqual(yield* Random.nextInt, 111)
        }),
        second: Effect.gen(function*() {
          yield* TestRandom.setSeed(7)
          const firstDraw = yield* Random.nextInt
          yield* TestRandom.setSeed(7)
          assert.strictEqual(yield* Random.nextInt, firstDraw)
          assert.notStrictEqual(firstDraw, 222)
        })
      },
      {
        name: "env",
        firstOptions: { env: { ISOLATED_SERVICE_VAR: "from-first" } } as const,
        first: Effect.gen(function*() {
          assert.strictEqual(yield* Config.String("ISOLATED_SERVICE_VAR"), "from-first")
        }),
        second: Effect.gen(function*() {
          assert.strictEqual(
            yield* Config.String("ISOLATED_SERVICE_VAR").pipe(Config.withDefault("missing")),
            "missing"
          )
        })
      }
    ] as const

    for (const row of isolationRows) {
      yield* Test.test(`every run of every test gets its own ${row.name}`)(function*() {
        const firstOptions = "firstOptions" in row ? row.firstOptions : {}
        const report = yield* Test.run(
          Test.suite("s")([
            Test.test({ label: "first", ...firstOptions })(row.first),
            Test.test("second")(row.second)
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "s › first": "Succeeded", "s › second": "Succeeded" })
      })
    }

    const attemptRows = [
      { name: "every retry", options: { retries: 1 } as const, failFirst: true },
      { name: "every repeat", options: { repeats: 2 } as const, failFirst: false }
    ] as const

    for (const row of attemptRows) {
      yield* Test.test(`every attempt gets fresh test services on ${row.name}`)(function*() {
        let attempt = 0
        let firstSeededDraw = 0
        let secondSeededDraw = 0

        const report = yield* Test.run(
          Test.test({ label: "t", seed: 42, ...row.options })(function*() {
            attempt++
            assert.strictEqual(yield* Clock.currentTimeMillis, 0)
            assert.deepStrictEqual(yield* TestConsole.logLines, [])
            assert.deepStrictEqual(yield* TestLogger.entries, [])
            const drawn = yield* Random.nextInt
            if (attempt === 1) {
              firstSeededDraw = drawn
              yield* TestClock.adjust("5 seconds")
              yield* Console.log("attempt-1")
              yield* Effect.log("attempt-1")
              yield* TestRandom.feedInts(999_999)
              if (row.failFirst) return yield* Effect.fail("retry me")
            } else {
              secondSeededDraw = drawn
            }
          })
        )

        assert.deepStrictEqual(outcomes(report), { t: "Succeeded" })
        assert.strictEqual(attempt, 2)
        assert.strictEqual(secondSeededDraw, firstSeededDraw)
      })
    }

    yield* Test.test(
      "a test's clock starts at zero and moves only when adjusted; a sleeping fiber wakes on TestClock.adjust"
    )(
      function*() {
        let initial = -1
        let afterYield = -1
        let midpoint = -1
        let wokeAtMidpoint = true
        let finalTime = -1
        let wokeAtEnd = false

        const report = yield* Test.run(
          Test.test("clock")(function*() {
            initial = yield* Clock.currentTimeMillis
            yield* Effect.yieldNow
            afterYield = yield* Clock.currentTimeMillis

            const woke = yield* Deferred.make<boolean>()
            const fiber = yield* Effect.sleep("1 hour").pipe(
              Effect.andThen(Deferred.succeed(woke, true)),
              Effect.forkChild
            )

            yield* TestClock.adjust("30 minutes")
            midpoint = yield* Clock.currentTimeMillis
            wokeAtMidpoint = yield* Deferred.isDone(woke)

            yield* TestClock.adjust("30 minutes")
            finalTime = yield* Clock.currentTimeMillis
            wokeAtEnd = yield* Deferred.await(woke)
            yield* Fiber.join(fiber)
          })
        )

        assert.deepStrictEqual(outcomes(report), { clock: "Succeeded" })
        assert.strictEqual(initial, 0)
        assert.strictEqual(afterYield, 0)
        assert.strictEqual(midpoint, 30 * 60 * 1000)
        assert.isFalse(wokeAtMidpoint)
        assert.strictEqual(finalTime, 60 * 60 * 1000)
        assert.isTrue(wokeAtEnd)
      }
    )

    yield* Test.test("tests run without the stack frames of whatever runs the executor")(function*() {
      const hostFrame: References.StackFrame = {
        name: "host-runner-frame",
        stack: () => "at host-runner-frame (host.ts:1:1)",
        parent: undefined
      }
      let frameInsideTest: References.StackFrame | undefined = hostFrame

      const report = yield* Test.run(
        Test.test("t")(function*() {
          frameInsideTest = yield* References.CurrentStackFrame
        })
      ).pipe(Effect.provideService(References.CurrentStackFrame, hostFrame))

      assert.deepStrictEqual(outcomes(report), { t: "Succeeded" })
      assert.isUndefined(frameInsideTest)
    })
  })

  yield* Test.suite("live services")(function*() {
    const livePlacementRows = [
      {
        name: "on a test",
        build: (body: Effect.Effect<void>) => Test.test({ label: "t", layer: TestServices.live })(body)
      },
      {
        name: "on a suite",
        build: (body: Effect.Effect<void>) =>
          Test.suite({ label: "s", layer: TestServices.live })([Test.test("t")(body)])
      }
    ] as const

    for (const row of livePlacementRows) {
      yield* Test.test(
        `layer: TestServices.live ${row.name} runs tests on the live clock, console and random generator`
      )(
        function*() {
          let before = 0
          let after = 0
          let hasTestClock = true
          let isLiveConsole = false
          let hasTestRandom = true
          let draw = -1

          const report = yield* Test.run(row.build(Effect.gen(function*() {
            before = yield* Clock.currentTimeMillis
            yield* Effect.sleep("5 millis")
            after = yield* Clock.currentTimeMillis
            hasTestClock = Exit.isSuccess(yield* Effect.exit(TestClock.adjust(0)))
            isLiveConsole = (yield* Effect.service(Console.Console)) === Console.Console.defaultValue()
            hasTestRandom = Exit.isSuccess(yield* Effect.exit(TestRandom.seed))
            draw = yield* Random.next
          })))

          assert.strictEqual(report.summary.passed, 1)
          assert.isAbove(before, 0)
          assert.isAtLeast(after, before)
          assert.isFalse(hasTestClock)
          assert.isTrue(isLiveConsole)
          assert.isFalse(hasTestRandom)
          assert.isAtLeast(draw, 0)
          assert.isBelow(draw, 1)
          assert.isUndefined(TestAnnotation.get(report.tests[0].annotations, TestAnnotation.seed))
        }
      )
    }

    yield* Test.test("layer: TestServices.layer on a test under a live suite gives it test services again")(
      function*() {
        let liveClockTime = 0
        let testClockBefore = -1
        let testClockAfter = -1
        let testConsoleLines: ReadonlyArray<unknown> = []
        let fedInt = 0
        let testLogMessages: ReadonlyArray<string> = []

        const report = yield* Test.run(
          Test.suite({ label: "live", layer: TestServices.live })([
            Test.test("inherits-live")(function*() {
              liveClockTime = yield* Clock.currentTimeMillis
            }),
            Test.test({ label: "opts-back-in", layer: TestServices.layer })(function*() {
              testClockBefore = yield* Clock.currentTimeMillis
              yield* TestClock.adjust("1 minute")
              testClockAfter = yield* Clock.currentTimeMillis
              yield* Console.log("captured")
              testConsoleLines = yield* TestConsole.logLines
              yield* TestRandom.feedInts(73)
              fedInt = yield* Random.nextInt
              yield* Effect.log("logged")
              testLogMessages = (yield* TestLogger.entries).map((entry) => entry.message)
            })
          ])
        )

        assert.deepStrictEqual(outcomes(report), {
          "live › inherits-live": "Succeeded",
          "live › opts-back-in": "Succeeded"
        })
        assert.isAbove(liveClockTime, 0)
        assert.strictEqual(testClockBefore, 0)
        assert.strictEqual(testClockAfter, 60_000)
        assert.deepStrictEqual(testConsoleLines, ["captured"])
        assert.strictEqual(fedInt, 73)
        assert.deepStrictEqual(testLogMessages, ["logged"])
      }
    )

    yield* Test.test(
      "Layer.provide(Db.layer, TestServices.live) builds only Db on the live clock; the test keeps its TestClock"
    )(
      function*() {
        let dbBuiltAt = 0
        let testClockBefore = -1
        let testClockAfter = -1

        const report = yield* Test.run(
          Test.test({ label: "t", layer: Layer.provide(Db.layer, TestServices.live) })(function*() {
            dbBuiltAt = (yield* Db).builtAt
            testClockBefore = yield* Clock.currentTimeMillis
            yield* TestClock.adjust("10 seconds")
            testClockAfter = yield* Clock.currentTimeMillis
          })
        )

        assert.deepStrictEqual(outcomes(report), { t: "Succeeded" })
        assert.isAbove(dbBuiltAt, 0)
        assert.strictEqual(testClockBefore, 0)
        assert.strictEqual(testClockAfter, 10_000)
      }
    )

    yield* Test.test("a live test's logs are still captured as its output")(function*() {
      let entriesInBody: ReadonlyArray<string> = []

      const report = yield* Test.run(
        Test.test({ label: "live-logs", layer: TestServices.live })(function*() {
          yield* Effect.logInfo("live info")
          yield* Effect.logWarning("live warn")
          entriesInBody = (yield* TestLogger.entries).map((entry) => `${entry.level} ${entry.message}`)
        })
      )

      assert.deepStrictEqual(outcomes(report), { "live-logs": "Succeeded" })
      assert.deepStrictEqual(entriesInBody, ["Info live info", "Warn live warn"])
      assert.deepStrictEqual(outputOf(TestReport.test(report, ["live-logs"])!), ["Info live info", "Warn live warn"])
    })

    yield* Test.test({ label: "reading the TestConsole of a live test dies, saying why", layer: TestServices.live })(
      function*() {
        const exit = yield* Effect.exit(TestConsole.logLines)
        assert.isTrue(Exit.hasDies(exit))
        assert.include(String(Exit.isFailure(exit) && exit.cause), "the current Console is not a TestConsole")
      }
    )
  })

  yield* Test.suite("suite and shared services")(function*() {
    yield* Test.test(
      "a service of a shared layer reads the calling test's TestClock when called, while its build uses the live clock"
    )(
      function*() {
        let builtAt = 0
        let firstBefore = -1
        let firstAfter = -1
        let secondBefore = -1
        let backgroundWoke = false

        const report = yield* Test.run(
          Test.suite({ label: "s", shared: SharedClockService.layer })([
            Test.test("first")(function*() {
              const service = yield* SharedClockService
              builtAt = service.builtAt
              firstBefore = yield* service.now
              yield* TestClock.adjust("5 seconds")
              firstAfter = yield* service.now
            }),
            Test.test("second")(function*() {
              const service = yield* SharedClockService
              secondBefore = yield* service.now
              backgroundWoke = yield* Deferred.await(service.backgroundWoke)
            })
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "s › first": "Succeeded", "s › second": "Succeeded" })
        assert.isAbove(builtAt, 0)
        assert.strictEqual(firstBefore, 0)
        assert.strictEqual(firstAfter, 5_000)
        assert.strictEqual(secondBefore, 0)
        assert.isTrue(backgroundWoke)
      }
    )

    yield* Test.test(
      "a shared layer that provides a Clock replaces that of every test and hook beneath; TestServices.layer gives a test its own again"
    )(
      function*() {
        const hookTimes: Array<number> = []
        const testTimes: Record<string, number> = {}

        const report = yield* Test.run(
          Test.suite({ label: "s", shared: TestClock.layer() })([
            Test.beforeAll(TestClock.adjust("10 seconds")),
            Test.beforeEach(Effect.map(Clock.currentTimeMillis, (now) => void hookTimes.push(now))),
            Test.test("first")(function*() {
              testTimes.first = yield* Clock.currentTimeMillis
              yield* TestClock.adjust("5 seconds")
            }),
            Test.test("second")(function*() {
              testTimes.second = yield* Clock.currentTimeMillis
            }),
            Test.test({ label: "own-clock", layer: TestServices.layer })(function*() {
              testTimes.ownBefore = yield* Clock.currentTimeMillis
              yield* TestClock.adjust("1 minute")
              testTimes.ownAfter = yield* Clock.currentTimeMillis
            }),
            Test.test("third")(function*() {
              testTimes.third = yield* Clock.currentTimeMillis
            })
          ])
        )

        assert.deepStrictEqual(outcomes(report), {
          "s › first": "Succeeded",
          "s › second": "Succeeded",
          "s › own-clock": "Succeeded",
          "s › third": "Succeeded"
        })
        assert.deepStrictEqual(hookTimes, [10_000, 15_000, 15_000, 15_000])
        assert.deepStrictEqual(testTimes, {
          first: 10_000,
          second: 15_000,
          ownBefore: 0,
          ownAfter: 60_000,
          third: 15_000
        })
      }
    )

    yield* Test.test(
      "a seed never reaches what a suite runs itself: hooks, shared layers and dynamic makers draw from the live generator"
    )(
      function*() {
        const observed: Record<string, { readonly hasTestRandom: boolean; readonly drew: boolean }> = {}
        const record = Effect.fnUntraced(function*(name: string) {
          const hasTestRandom = Exit.isSuccess(yield* Effect.exit(TestRandom.seed))
          const value = yield* Random.next
          observed[name] = { hasTestRandom, drew: value >= 0 && value < 1 }
        })

        const sharedLayer = Layer.effect(
          LiveMarker,
          record("shared").pipe(Effect.as("ok"))
        )

        let testSeed = 0
        const report = yield* Test.run(
          Test.suite({ label: "s", seed: 42, shared: sharedLayer })([
            Test.beforeAll(record("beforeAll")),
            Test.beforeEach(record("beforeEach")),
            Test.afterEach(record("afterEach")),
            Test.afterAll(record("afterAll")),
            Test.dynamic(function*() {
              yield* record("dynamicMaker")
              return Test.test("made")(function*() {
                testSeed = yield* TestRandom.seed
                yield* Random.nextInt
              })
            })
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "s › made": "Succeeded" })
        assert.strictEqual(testSeed, 42)
        assert.deepStrictEqual(observed, {
          shared: { hasTestRandom: false, drew: true },
          beforeAll: { hasTestRandom: false, drew: true },
          beforeEach: { hasTestRandom: false, drew: true },
          afterEach: { hasTestRandom: false, drew: true },
          afterAll: { hasTestRandom: false, drew: true },
          dynamicMaker: { hasTestRandom: false, drew: true }
        })
        const ended = report.events.find((event): event is TestEvent.SuiteEnded =>
          event._tag === "SuiteEnded" && event.id === ""
        )
        assert.isDefined(ended)
        assert.isUndefined(TestAnnotation.get(ended.annotations, TestAnnotation.seed))
      }
    )

    yield* Test.test("an ignore Effect runs with the live services and the env in place")(function*() {
      let clockTime = 0
      let hasTestClock = true
      let isLiveConsole = false
      let hasTestRandom = true
      let draw = -1
      let outerEnv = ""
      let testEnv = ""

      const report = yield* Test.run(
        Test.suite({ label: "s", env: { OUTER_FLAG: "from-suite", OVERRIDE_FLAG: "suite" }, seed: 99 })([
          Test.test({
            label: "t",
            env: { OVERRIDE_FLAG: "test" },
            ignore: Effect.gen(function*() {
              clockTime = yield* Clock.currentTimeMillis
              yield* Effect.sleep("5 millis")
              hasTestClock = Exit.isSuccess(yield* Effect.exit(TestClock.adjust(0)))
              isLiveConsole = (yield* Effect.service(Console.Console)) === Console.Console.defaultValue()
              hasTestRandom = Exit.isSuccess(yield* Effect.exit(TestRandom.seed))
              draw = yield* Random.next
              outerEnv = yield* Config.String("OUTER_FLAG")
              testEnv = yield* Config.String("OVERRIDE_FLAG")
              return true
            })
          })(Effect.die("should not run"))
        ])
      )

      assert.deepStrictEqual(outcomes(report), { "s › t": "Ignored" })
      assert.isAbove(clockTime, 0)
      assert.isFalse(hasTestClock)
      assert.isTrue(isLiveConsole)
      assert.isFalse(hasTestRandom)
      assert.isAtLeast(draw, 0)
      assert.isBelow(draw, 1)
      assert.strictEqual(outerEnv, "from-suite")
      assert.strictEqual(testEnv, "test")
    })

    yield* Test.test(
      "a dynamic maker runs with the live clock and random generator, its suite's env, and its suite's logger and TestConsole"
    )(
      function*() {
        let clockTime = 0
        let hasTestClock = true
        let hasTestRandom = true
        let draw = -1
        let envValue = ""
        let consoleLines: ReadonlyArray<unknown> = []
        let logMessages: ReadonlyArray<string> = []

        const report = yield* Test.run(
          Test.suite({ label: "dyn", env: { DYN_ENV: "from-dynamic" }, seed: 12 })([
            Test.dynamic(function*() {
              clockTime = yield* Clock.currentTimeMillis
              yield* Effect.sleep("5 millis")
              hasTestClock = Exit.isSuccess(yield* Effect.exit(TestClock.adjust(0)))
              hasTestRandom = Exit.isSuccess(yield* Effect.exit(TestRandom.seed))
              draw = yield* Random.next
              envValue = yield* Config.String("DYN_ENV")
              yield* Console.log("from-maker")
              consoleLines = yield* TestConsole.logLines
              yield* Effect.logInfo("maker-log")
              logMessages = (yield* TestLogger.entries).map((entry) => entry.message)
              return Test.test("t")(Effect.void)
            })
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "dyn › t": "Succeeded" })
        assert.isAbove(clockTime, 0)
        assert.isFalse(hasTestClock)
        assert.isFalse(hasTestRandom)
        assert.isAtLeast(draw, 0)
        assert.isBelow(draw, 1)
        assert.strictEqual(envValue, "from-dynamic")
        assert.deepStrictEqual(consoleLines, ["from-maker"])
        assert.deepStrictEqual(logMessages, ["maker-log"])
        assert.deepStrictEqual(outputOf(TestReport.suite(report, ["dyn"])!), ["Info maker-log"])
      }
    )
  })

  yield* Test.suite("run services option")(function*() {
    // Current behaviour listed as open in rulebook §10: `RunOptions.services`
    // replaces the tests' services only, not what a suite runs itself.
    yield* Test.test("the services run option replaces the tests' services, not what a suite runs with")(function*() {
      const customServices: Layer.Layer<never> = Layer.merge(
        TestServices.layer,
        Layer.succeed(CustomRunRef, "from-run-services")
      )

      const observed: Record<string, string> = {}
      const read = (name: string) =>
        Effect.map(CustomRunRef, (value) => {
          observed[name] = value
        })

      const sharedLayer = Layer.effect(LiveMarker, read("shared").pipe(Effect.as("ok")))

      const report = yield* Test.run(
        Test.suite({ label: "s", shared: sharedLayer })([
          Test.beforeAll(read("beforeAll")),
          Test.beforeEach(read("beforeEach")),
          Test.afterEach(read("afterEach")),
          Test.afterAll(read("afterAll")),
          Test.test("t")(read("test")),
          Test.dynamic(function*() {
            yield* read("dynamicMaker")
            return Test.test("made")(read("dynamicTest"))
          })
        ]),
        { services: customServices }
      )

      assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded", "s › made": "Succeeded" })
      assert.deepStrictEqual(observed, {
        shared: "default",
        beforeAll: "default",
        beforeEach: "default",
        afterEach: "default",
        afterAll: "default",
        dynamicMaker: "default",
        test: "from-run-services",
        dynamicTest: "from-run-services"
      })
    })
  })
})
