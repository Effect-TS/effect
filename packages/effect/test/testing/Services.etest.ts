import {
  Cause,
  Clock,
  Config,
  Console,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  Random,
  References
} from "effect"
import {
  Assert,
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  TestLogger,
  TestRandom,
  TestServices
} from "effect/testing"
import { type TestEvent, TestExecutor, TestReport } from "effect/testing/runner"
import * as v8 from "node:v8"
import * as vm from "node:vm"
import { nameOf, outcomes, outputOf } from "./support.ts"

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

// Forces a full collection where the runtime allows it: `Bun.gc` on Bun, and
// V8's `gc` exposed at runtime on Node and Deno
const collect = ((): (() => void) | undefined => {
  const bun = (globalThis as { readonly Bun?: { readonly gc: (force: boolean) => void } }).Bun
  if (bun !== undefined) return () => bun.gc(true)
  try {
    const existing = vm.runInNewContext("typeof gc === 'function' && gc")
    if (existing) return existing
    v8.setFlagsFromString("--expose-gc")
    try {
      return vm.runInNewContext("gc") as () => void
    } finally {
      v8.setFlagsFromString("--no-expose-gc")
    }
  } catch {
    return undefined
  }
})()

// A defect that holds a value
class Holding extends Error {
  readonly held: object
  constructor(held: object) {
    super("holding")
    this.held = held
  }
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
          Assert.strictEquals(yield* Clock.currentTimeMillis, 10_000)
        }),
        second: Effect.gen(function*() {
          Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
        })
      },
      {
        name: "TestConsole",
        first: Effect.gen(function*() {
          yield* Console.log("from-first")
          Assert.equals(yield* TestConsole.logLines, ["from-first"])
        }),
        second: Effect.gen(function*() {
          Assert.equals(yield* TestConsole.logLines, [])
        })
      },
      {
        name: "TestLogger",
        first: Effect.gen(function*() {
          yield* Effect.log("from-first")
          Assert.strictEquals((yield* TestLogger.entries).length, 1)
        }),
        second: Effect.gen(function*() {
          Assert.equals(yield* TestLogger.entries, [])
        })
      },
      {
        name: "TestRandom",
        first: Effect.gen(function*() {
          yield* TestRandom.feedInts(111, 222)
          Assert.strictEquals(yield* Random.nextInt, 111)
        }),
        second: Effect.gen(function*() {
          yield* TestRandom.setSeed(7)
          const firstDraw = yield* Random.nextInt
          yield* TestRandom.setSeed(7)
          Assert.strictEquals(yield* Random.nextInt, firstDraw)
          Assert.notStrictEquals(firstDraw, 222)
        })
      },
      {
        name: "env",
        firstOptions: { env: { ISOLATED_SERVICE_VAR: "from-first" } } as const,
        first: Effect.gen(function*() {
          Assert.strictEquals(yield* Config.String("ISOLATED_SERVICE_VAR"), "from-first")
        }),
        second: Effect.gen(function*() {
          Assert.strictEquals(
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

        Assert.equals(outcomes(report), { "s › first": "Succeeded", "s › second": "Succeeded" })
      })
    }

    yield* Test.test("a successful body waits for release and retries a release defect with fresh services")(
      function*() {
        const events: Array<string> = []
        let attempts = 0
        const layer = Layer.effect(
          LiveMarker,
          Effect.acquireRelease(
            Effect.gen(function*() {
              events.push(`acquire ${++attempts}`)
              Assert.equals(yield* TestConsole.logLines, [])
              Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
              return "ready"
            }),
            () =>
              Effect.gen(function*() {
                events.push(`release ${attempts}`)
                if (attempts === 1) return yield* Effect.die("release defect")
                yield* Effect.yieldNow
                events.push("closed")
              })
          )
        )
        const report = yield* Test.run(
          Test.test({ label: "t", layer, retries: 1 })(function*() {
            events.push(yield* LiveMarker)
            yield* Console.log("dirty")
          })
        )
        Assert.equals(outcomes(report), { t: "Succeeded" })
        Assert.equals(events, ["acquire 1", "ready", "release 1", "acquire 2", "ready", "release 2", "closed"])
      }
    )

    yield* Test.test("overlapping attempts keep their own service contexts across a yield")(function*() {
      const outer = yield* TestExecutor.CurrentTest
      const outerClock = yield* Clock.Clock
      const ready = [yield* Deferred.make<void>(), yield* Deferred.make<void>()] as const
      const memoMaps = new Set<Layer.MemoMap>()
      const child = (i: 0 | 1) =>
        Test.test(String(i))(function*() {
          const clock = yield* Clock.Clock
          const identity = yield* TestExecutor.CurrentTest
          memoMaps.add(Option.getOrThrow(yield* Effect.serviceOption(Layer.CurrentMemoMap)))
          yield* TestClock.adjust(i + 1)
          yield* Deferred.succeed(ready[i], undefined)
          yield* Deferred.await(ready[i === 0 ? 1 : 0])
          yield* Effect.yieldNow
          Assert.notStrictEquals(clock, outerClock)
          Assert.strictEquals(yield* Clock.Clock, clock)
          Assert.strictEquals(yield* Clock.currentTimeMillis, i + 1)
          Assert.strictEquals(yield* TestExecutor.CurrentTest, identity)
          Assert.equals(identity?.labels, ["par", String(i)])
        })
      const report = yield* Test.run(Test.suite({ label: "par", concurrency: 2 })([child(0), child(1)]))
      Assert.strictEquals(TestReport.summarize(report).passed, 2)
      Assert.strictEquals(memoMaps.size, 2)
      Assert.strictEquals(yield* TestExecutor.CurrentTest, outer)
      Assert.strictEquals(yield* Clock.Clock, outerClock)
    })

    const attemptRows = [
      { name: "every retry", options: { retries: 1 } as const, failFirst: true },
      { name: "every repeat", options: { repeats: 2 } as const, failFirst: false }
    ] as const

    for (const row of attemptRows) {
      yield* Test.test(`every attempt gets fresh test services on ${row.name}`)(function*() {
        let attempt = 0
        const memoMaps = new Set<Layer.MemoMap>()
        const identities: Array<unknown> = []
        let firstSeededDraw = 0
        let secondSeededDraw = 0

        const report = yield* Test.run(
          Test.test({ label: "t", seed: 42, ...row.options })(function*() {
            attempt++
            identities.push(yield* TestExecutor.CurrentTest)
            memoMaps.add(Option.getOrThrow(yield* Effect.serviceOption(Layer.CurrentMemoMap)))
            Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
            Assert.equals(yield* TestConsole.logLines, [])
            Assert.equals(yield* TestLogger.entries, [])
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

        Assert.equals(outcomes(report), { t: "Succeeded" })
        Assert.strictEquals(attempt, 2)
        const identity = { id: TestExecutor.idOf(["t"]), labels: ["t"] }
        Assert.equals(identities, [identity, identity])
        Assert.strictEquals(memoMaps.size, 2)
        Assert.strictEquals(secondSeededDraw, firstSeededDraw)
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

        Assert.equals(outcomes(report), { clock: "Succeeded" })
        Assert.strictEquals(initial, 0)
        Assert.strictEquals(afterYield, 0)
        Assert.strictEquals(midpoint, 30 * 60 * 1000)
        Assert.isFalse(wokeAtMidpoint)
        Assert.strictEquals(finalTime, 60 * 60 * 1000)
        Assert.isTrue(wokeAtEnd)
      }
    )

    yield* Test.test("the default clock tracks sleeps registered after a fork and join")(function*() {
      const ticks: Array<number> = []
      const report = yield* Test.run(
        Test.test("clock")(function*() {
          const fiber = yield* Effect.forkChild(Effect.gen(function*() {
            yield* Effect.sleep("1 second")
            ticks.push(yield* Clock.currentTimeMillis)
            yield* Fiber.join(yield* Effect.forkChild(Effect.yieldNow))
            yield* Effect.sleep("1 second")
            ticks.push(yield* Clock.currentTimeMillis)
          }))
          yield* TestClock.adjust("3 seconds")
          yield* Fiber.interrupt(fiber)
        })
      )
      Assert.equals(outcomes(report), { clock: "Succeeded" })
      Assert.equals(ticks, [1000, 2000])
    })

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

      Assert.equals(outcomes(report), { t: "Succeeded" })
      Assert.isUndefined(frameInsideTest)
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

          Assert.strictEquals(TestReport.summarize(report).passed, 1)
          Assert.greaterThan(before, 0)
          Assert.greaterThanOrEqualTo(after, before)
          Assert.isFalse(hasTestClock)
          Assert.isTrue(isLiveConsole)
          Assert.isFalse(hasTestRandom)
          Assert.greaterThanOrEqualTo(draw, 0)
          Assert.lessThan(draw, 1)
          Assert.isUndefined(TestAnnotation.get(TestReport.tests(report)[0].annotations, TestAnnotation.seed))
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

        Assert.equals(outcomes(report), {
          "live › inherits-live": "Succeeded",
          "live › opts-back-in": "Succeeded"
        })
        Assert.greaterThan(liveClockTime, 0)
        Assert.strictEquals(testClockBefore, 0)
        Assert.strictEquals(testClockAfter, 60_000)
        Assert.equals(testConsoleLines, ["captured"])
        Assert.strictEquals(fedInt, 73)
        Assert.equals(testLogMessages, ["logged"])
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

        Assert.equals(outcomes(report), { t: "Succeeded" })
        Assert.greaterThan(dbBuiltAt, 0)
        Assert.strictEquals(testClockBefore, 0)
        Assert.strictEquals(testClockAfter, 10_000)
      }
    )

    yield* Test.test("the test logger is added next to the default and tracer loggers, which keep logging")(
      function*() {
        let loggers: ReadonlySet<unknown> = new Set()
        let consoleLines: ReadonlyArray<unknown> = []
        let nestedEntries: ReadonlyArray<string> = []

        const report = yield* Test.run(
          Test.suite("s")([
            Test.test("t")(function*() {
              loggers = yield* References.CurrentLoggers
              yield* Effect.log("hello")
              consoleLines = yield* TestConsole.logLines
            }),
            // test services again beneath test services: the log is kept and captured once
            Test.test({ label: "nested", layer: TestServices.layer })(function*() {
              yield* Effect.log("once")
              nestedEntries = (yield* TestLogger.entries).map((entry) => entry.message)
            })
          ]),
          { settings: { telemetry: "always" } }
        )

        Assert.equals(outcomes(report), { "s › t": "Succeeded", "s › nested": "Succeeded" })
        Assert.strictEquals(loggers.size, 3)
        Assert.isTrue(loggers.has(Logger.defaultLogger))
        Assert.isTrue(loggers.has(Logger.tracerLogger))
        // the default logger writes to the test's TestConsole
        Assert.strictEquals(consoleLines.length, 2)
        Assert.strictEquals(consoleLines[1], "hello")
        Assert.equals(nestedEntries, ["once"])
        Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "nested"]))), ["Info once"])
      }
    )

    yield* Test.test("an attempt replaces the enclosing test logger and keeps user loggers")(function*() {
      const messages: Array<unknown> = []
      const user = Logger.make(({ message }) => {
        messages.push(message)
      })
      const enclosing = yield* Logger.CurrentLoggers
      const report = yield* Test.run(
        Test.test("inner")(function*() {
          yield* Effect.logInfo("inside")
          Assert.equals((yield* TestLogger.entries).map((entry) => entry.message), ["inside"])
        }),
        { settings: { telemetry: "always" } }
      ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([...enclosing, user])))
      Assert.equals(outcomes(report), { inner: "Succeeded" })
      Assert.strictEquals(messages.length, 1)
      Assert.equals(yield* TestLogger.entries, [])
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["inner"]))), ["Info inside"])
    })

    yield* Test.test("a live test's logs are still captured as its output")(function*() {
      let entriesInBody: ReadonlyArray<string> = []

      const report = yield* Test.run(
        Test.test({ label: "live-logs", layer: TestServices.live })(function*() {
          yield* Effect.logInfo("live info")
          yield* Effect.logWarning("live warn")
          entriesInBody = (yield* TestLogger.entries).map((entry) => `${entry.level} ${entry.message}`)
        }),
        { settings: { telemetry: "always" } }
      )

      Assert.equals(outcomes(report), { "live-logs": "Succeeded" })
      Assert.equals(entriesInBody, ["Info live info", "Warn live warn"])
      Assert.equals(outputOf(Assert.present(TestReport.test(report, ["live-logs"]))), [
        "Info live info",
        "Warn live warn"
      ])
    })

    yield* Test.test("a decorated TestConsole still exposes its captured lines")(function*() {
      const decorated = { ...yield* TestConsole.make }
      decorated.log("hello")
      const lines = yield* TestConsole.logLines.pipe(Effect.provideService(Console.Console, decorated))
      Assert.equals(lines, ["hello"])
    })

    yield* Test.test({ label: "reading the TestConsole of a live test dies, saying why", layer: TestServices.live })(
      function*() {
        const exit = yield* Effect.exit(TestConsole.logLines)
        Assert.isExitFailure(exit)
        Assert.isTrue(Cause.hasDies(exit.cause))
        Assert.includes(String(exit.cause), "the current Console is not a TestConsole")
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

        Assert.equals(outcomes(report), { "s › first": "Succeeded", "s › second": "Succeeded" })
        Assert.greaterThan(builtAt, 0)
        Assert.strictEquals(firstBefore, 0)
        Assert.strictEquals(firstAfter, 5_000)
        Assert.strictEquals(secondBefore, 0)
        Assert.isTrue(backgroundWoke)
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

        Assert.equals(outcomes(report), {
          "s › first": "Succeeded",
          "s › second": "Succeeded",
          "s › own-clock": "Succeeded",
          "s › third": "Succeeded"
        })
        Assert.equals(hookTimes, [10_000, 15_000, 15_000, 15_000])
        Assert.equals(testTimes, {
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

        Assert.equals(outcomes(report), { "s › made": "Succeeded" })
        Assert.strictEquals(testSeed, 42)
        Assert.equals(observed, {
          shared: { hasTestRandom: false, drew: true },
          beforeAll: { hasTestRandom: false, drew: true },
          beforeEach: { hasTestRandom: false, drew: true },
          afterEach: { hasTestRandom: false, drew: true },
          afterAll: { hasTestRandom: false, drew: true },
          dynamicMaker: { hasTestRandom: false, drew: true }
        })
        const ended = Assert.present(
          report.events.find((event): event is TestEvent.SuiteEnded =>
            event._tag === "SuiteEnded" && nameOf(event) === "s"
          )
        )
        Assert.isUndefined(TestAnnotation.get(ended.annotations, TestAnnotation.seed))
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

      Assert.equals(outcomes(report), { "s › t": "Ignored" })
      Assert.greaterThan(clockTime, 0)
      Assert.isFalse(hasTestClock)
      Assert.isTrue(isLiveConsole)
      Assert.isFalse(hasTestRandom)
      Assert.greaterThanOrEqualTo(draw, 0)
      Assert.lessThan(draw, 1)
      Assert.strictEquals(outerEnv, "from-suite")
      Assert.strictEquals(testEnv, "test")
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
          ]),
          { settings: { telemetry: "always" } }
        )

        Assert.equals(outcomes(report), { "dyn › t": "Succeeded" })
        Assert.greaterThan(clockTime, 0)
        Assert.isFalse(hasTestClock)
        Assert.isFalse(hasTestRandom)
        Assert.greaterThanOrEqualTo(draw, 0)
        Assert.lessThan(draw, 1)
        Assert.strictEquals(envValue, "from-dynamic")
        Assert.equals(consoleLines, ["from-maker"])
        Assert.equals(logMessages, ["maker-log"])
        Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["dyn"]))), ["Info maker-log"])
      }
    )
  })

  yield* Test.suite("what a test body sees")(function*() {
    // The runner tracks live fibers but has no use for a history of completed defects.
    yield* Test.test({
      label: "what a fiber that died with nobody waiting on it referenced can be collected",
      ignore: collect === undefined
    })(function*() {
      const ref = yield* Effect.suspend(() => {
        const held = {}
        return Effect.gen(function*() {
          const fiber = yield* Effect.forkChild(Effect.die(new Holding(held)))
          while (fiber.pollUnsafe() === undefined) yield* Effect.yieldNow
          return new WeakRef(held)
        })
      }).pipe(
        // no log of the unhandled defect, which would hold it too
        Effect.provideService(References.UnhandledLogLevel, undefined)
      )
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 0)))
      collect!()
      Assert.isUndefined(ref.deref())
    })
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

      Assert.equals(outcomes(report), { "s › t": "Succeeded", "s › made": "Succeeded" })
      Assert.equals(observed, {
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
