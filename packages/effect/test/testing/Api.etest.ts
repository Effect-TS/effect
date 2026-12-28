// The test API of `effect/testing`, in the order a newcomer learns it. Every
// test here shows one piece of it used as it is meant to be; the other files of
// this directory prove the rules in full.
import { Clock, Config, Console, Context, Effect, Fiber, Layer, Random, Schema, Stream } from "effect"
import {
  Assert,
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  TestLogger,
  TestProperty,
  TestRandom,
  TestServices,
  TestSettings
} from "effect/testing"
import { TestConfig, TestExecutor, TestLoader, TestReport, TestTelemetry } from "effect/testing/runner"

// A database every test of a suite shares
class Database extends Context.Service<Database, { readonly rows: Array<string> }>()("Database") {
  static readonly layer = Layer.sync(Database, () => ({ rows: [] }))
}

// An app service, built on the database, that every test gets afresh
class Orders extends Context.Service<Orders, {
  readonly placed: Array<string>
  readonly place: (item: string) => Effect.Effect<void>
}>()("Orders") {
  static readonly layer = Layer.effect(
    Orders,
    Effect.gen(function*() {
      const database = yield* Database
      const placed: Array<string> = []
      return {
        placed,
        place: (item: string) => Effect.sync(() => void (placed.push(item), database.rows.push(item)))
      }
    })
  )
}

// What a test can record on its result, next to what the runner records
const slowQueries = TestAnnotation.make<number>("example/SlowQueries", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b,
  render: (count) => count === 0 ? undefined : `${count} slow queries`
})

// A file is its default export: the root suite, a block that yields its specs
export default Test.root({ label: "The test API", timeout: "10 seconds" })(function*() {
  // ---------------------------------------------------------------------------
  // 1. Tests: a label, then a body
  // ---------------------------------------------------------------------------

  yield* Test.suite("1. a test")(function*() {
    yield* Test.test("is a label and an Effect")(Effect.void)

    yield* Test.test("or a generator function, which fails the test when it throws or fails")(function*() {
      const sum = yield* Effect.succeed(1 + 1)
      Assert.strictEquals(sum, 2)
    })

    yield* Test.fn("or, with Test.fn, a plain function")(() => {
      Assert.strictEquals("a".repeat(3), "aaa")
    })

    yield* Test.fn("or an async function, which is awaited")(async () => {
      Assert.strictEquals(await Promise.resolve(1), 1)
    })

    yield* Test.fn("which starts outside any fiber, as in a runner that knows nothing of Effect")(() => {
      Assert.isUndefined(Fiber.getCurrent())
    })

    yield* Test.test("and fails the test when it throws or rejects")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.fn("throws")(() => {
            throw new Error("thrown")
          }),
          Test.fn("rejects")(() => Promise.reject(new Error("rejected"))),
          Test.fn("passes")(async () => {
            await Promise.resolve()
          })
        ])
      )
      Assert.equals(TestReport.summarize(report).failed, 2)
      Assert.equals(TestReport.summarize(report).passed, 1)
    })
  })

  // ---------------------------------------------------------------------------
  // 2. Suites: a block or a list
  // ---------------------------------------------------------------------------

  yield* Test.suite("2. a suite")(function*() {
    // a block runs once, when the suite is built: its locals are shared, and a
    // loop yields a test per row
    const rows = [[1, 1, 2], [2, 3, 5], [-1, 1, 0]] as const

    for (const [a, b, sum] of rows) {
      yield* Test.test(`groups tests, one per row of a table: ${a} + ${b} = ${sum}`)(function*() {
        Assert.strictEquals(a + b, sum)
      })
    }

    yield* Test.suite("nests, adding its label to those of its tests")([
      // a suite also takes a list
      Test.test("as a list")(Effect.void),
      Test.test("of specs")(Effect.void)
    ])
  })

  // ---------------------------------------------------------------------------
  // 3. Options: configuration as data, for a spec and everything beneath it
  // ---------------------------------------------------------------------------

  yield* Test.suite({ label: "3. options", tags: ["options"], retries: 1 })(function*() {
    let attempts = 0

    yield* Test.test({ label: "retries run a failing test again", retries: 2 })(function*() {
      attempts++
      Assert.strictEquals(attempts, 3)
    })

    let passes = 0

    yield* Test.test({ label: "repeats run a passing test again", repeats: 3 })(function*() {
      passes++
    })

    yield* Test.test("the nearest option wins: this test has its suite's one retry")(function*() {
      Assert.strictEquals(passes, 3)
      Assert.strictEquals((yield* TestSettings.CurrentSettings).retries, 1)
    })

    yield* Test.test({ label: "failing expects a test to fail", failing: true })(Effect.fail("not fixed yet"))

    yield* Test.test({ label: "a timeout fails a test that takes longer", timeout: "20 millis", failing: true })(
      Effect.never
    )

    yield* Test.test({ label: "ignore leaves a test out", ignore: true })(Effect.die("never runs"))

    yield* Test.test({
      label: "ignore takes an Effect that decides when the run reaches the test",
      ignore: Effect.sync(() => process.platform === "win32")
    })(Effect.void)

    yield* Test.suite({ label: "concurrency runs the children of a suite at once", concurrency: 2 })(function*() {
      const started: Array<string> = []

      for (const name of ["a", "b"]) {
        yield* Test.test(name)(function*() {
          started.push(name)
          // both have started before either goes on
          while (started.length < 2) yield* Effect.yieldNow
        })
      }
    })
  })

  // ---------------------------------------------------------------------------
  // 4. Test services: every run of every test gets its own
  // ---------------------------------------------------------------------------

  yield* Test.suite("4. test services")(function*() {
    yield* Test.test("TestClock: time moves only when the test moves it")(function*() {
      const fiber = yield* Effect.forkChild(Effect.as(Effect.sleep("1 hour"), "woke"))
      Assert.strictEquals(yield* Clock.currentTimeMillis, 0)

      yield* TestClock.adjust("1 hour")

      Assert.strictEquals(yield* Fiber.join(fiber), "woke")
      Assert.strictEquals(yield* Clock.currentTimeMillis, 60 * 60 * 1000)
    })

    yield* Test.test("TestConsole: what the test writes is kept for it to check")(function*() {
      yield* Console.log("hello")
      Assert.equals(yield* TestConsole.logLines, ["hello"])
    })

    yield* Test.test("TestLogger: what the test logs is its output, which it can read")(function*() {
      yield* Effect.logWarning("careful")
      const entries = yield* TestLogger.entries
      Assert.equals(entries.map((entry) => [entry.level, entry.message]), [["Warn", "careful"]])
    })

    yield* Test.test({ label: "TestRandom: a seed replays what a test drew", seed: 42 })(function*() {
      Assert.strictEquals(yield* TestRandom.seed, 42)
      const first = yield* Random.nextInt
      yield* TestRandom.setSeed(42)
      Assert.strictEquals(yield* Random.nextInt, first)
    })

    yield* Test.test("TestRandom: values fed are drawn first")(function*() {
      yield* TestRandom.feedInts(7, 8)
      Assert.equals([yield* Random.nextInt, yield* Random.nextInt], [7, 8])
    })

    yield* Test.suite({ label: "env", env: { SHOP_CURRENCY: "EUR", SHOP_REGION: "eu" } })(function*() {
      yield* Test.test("is read through Config")(function*() {
        Assert.strictEquals(yield* Config.String("SHOP_CURRENCY"), "EUR")
      })

      yield* Test.test({
        label: "the nearest variable wins, and null unsets one",
        env: { SHOP_CURRENCY: "USD", SHOP_REGION: null }
      })(function*() {
        Assert.strictEquals(yield* Config.String("SHOP_CURRENCY"), "USD")
        Assert.strictEquals(yield* Config.String("SHOP_REGION").pipe(Config.withDefault("unset")), "unset")
      })
    })
  })

  // ---------------------------------------------------------------------------
  // 5. Layers: `layer` for every run of every test, `shared` once for the suite
  // ---------------------------------------------------------------------------

  yield* Test.suite({ label: "5. layers", shared: Database.layer, layer: Orders.layer })(function*() {
    // hooks are the suite's: they see `shared` layers, never a `layer`
    yield* Test.beforeEach(Database.use((database) => Effect.sync(() => void (database.rows.length = 0))))

    yield* Test.test("a layer gives every test its services")(function*() {
      const orders = yield* Orders
      yield* orders.place("mug")
      Assert.equals(orders.placed, ["mug"])
    })

    yield* Test.test("built afresh for every run, on what the suite shares")(function*() {
      const orders = yield* Orders
      Assert.equals(orders.placed, [])
      yield* orders.place("tea")
      // the one database of the suite, which the hook emptied before this test
      Assert.equals((yield* Database).rows, ["tea"])
    })

    yield* Test.test({
      label: "a test's own layer is over those above it",
      layer: Layer.succeed(Orders, { placed: ["fake"], place: () => Effect.void })
    })(function*() {
      Assert.equals((yield* Orders).placed, ["fake"])
    })
  })

  // ---------------------------------------------------------------------------
  // 6. Hooks: children of a suite, which apply to all of its tests
  // ---------------------------------------------------------------------------

  yield* Test.suite("6. hooks")(function*() {
    const calls: Array<string> = []
    const call = (name: string) => Effect.sync(() => void calls.push(name))

    yield* Test.beforeAll(call("beforeAll"))
    yield* Test.beforeEach(call("beforeEach"))
    yield* Test.afterEach(call("afterEach"))

    yield* Test.test("run around each test")(function*() {
      Assert.equals(calls, ["beforeAll", "beforeEach"])
    })

    yield* Test.test("and once around all of them")(function*() {
      Assert.equals(calls, ["beforeAll", "beforeEach", "afterEach", "beforeEach"])
    })

    // a hook applies wherever it is among the specs; a failing afterAll fails the suite
    yield* Test.afterAll(function*() {
      Assert.equals(calls.slice(-1), ["afterEach"])
    })

    yield* Test.suite("aroundEach and aroundAll pair a before with its after")(function*() {
      let open = 0

      yield* Test.aroundAll(Effect.sync(() => void open++), Effect.sync(() => void open--))
      yield* Test.aroundEach(Effect.sync(() => void open++), Effect.sync(() => void open--))

      yield* Test.test("both are open in a test")(function*() {
        Assert.strictEquals(open, 2)
      })
    })
  })

  // ---------------------------------------------------------------------------
  // 7. Live services: a layer, for the tests that need real time
  // ---------------------------------------------------------------------------

  yield* Test.suite("7. live services")(function*() {
    yield* Test.test({ label: "TestServices.live runs a test on the live clock", layer: TestServices.live })(
      function*() {
        const before = yield* Clock.currentTimeMillis
        yield* Effect.sleep("5 millis")
        Assert.greaterThan(before, 0)
        Assert.greaterThanOrEqualTo(yield* Clock.currentTimeMillis, before)
      }
    )

    yield* Test.test("TestClock.withLive runs one step of a test on it")(function*() {
      Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
      Assert.greaterThan(yield* TestClock.withLive(Clock.currentTimeMillis), 0)
    })
  })

  // ---------------------------------------------------------------------------
  // 8. Property tests
  // ---------------------------------------------------------------------------

  yield* Test.suite("8. property tests")(function*() {
    yield* Test.prop("draw a tuple of values from Schemas")(
      [Schema.Int, Schema.Int],
      ([a, b]) => a + b === b + a
    )

    yield* Test.prop({ label: "or a record, as often as runs says", runs: 20 })(
      { list: Schema.Array(Schema.Int) },
      function*({ list }) {
        const reversed = yield* Effect.sync(() => [...list].reverse())
        Assert.equals(reversed.reverse(), list)
      }
    )

    yield* Test.test("TestProperty.check is the same check, as a step of any test")(function*() {
      const error = yield* Effect.flip(TestProperty.check([Schema.Int], ([n]) => n < 10))
      Assert.hasTag(error, "CheckError")
      // the failure is shrunk to the smallest value that breaks the property
      Assert.equals(error.result._tag === "Falsified" && error.result.shrunkInput, [10])
    })
  })

  // ---------------------------------------------------------------------------
  // 9. Dynamic specs: a spec an Effect makes when the run reaches it
  // ---------------------------------------------------------------------------

  yield* Test.suite({ label: "9. dynamic specs", shared: Database.layer })(function*() {
    yield* Test.beforeAll(Database.use((database) => Effect.sync(() => void database.rows.push("ada", "grace"))))

    // the maker is the suite's, as a hook is: it sees `shared` layers. It
    // makes one suite or one test, which takes its place, with its own label
    // and options
    yield* Test.dynamic(function*() {
      const { rows } = yield* Database
      return Test.suite("make a test per row found")(
        rows.map((row) =>
          Test.test(`for ${row}`)(function*() {
            Assert.contains((yield* Database).rows, row)
          })
        )
      )
    })
  })

  // ---------------------------------------------------------------------------
  // 10. Running specs: what the runner does with a file
  // ---------------------------------------------------------------------------

  yield* Test.suite("10. running specs")(function*() {
    const specs = Test.suite("orders")([
      Test.test({ label: "places", tags: ["fast"] })(function*() {
        yield* Effect.log("placing")
        yield* TestAnnotation.record(slowQueries, 2)
      }),
      Test.test({ label: "refunds", tags: ["slow"] })(Effect.fail("declined"))
    ])

    yield* Test.test("Test.run runs specs, and TestReport.summarize sums up the results")(function*() {
      const summary = TestReport.summarize(yield* Test.run(specs))
      Assert.equals([summary.passed, summary.failed, summary.ignored], [1, 1, 0])
      Assert.equals(
        summary.failures.map((failure) => failure._tag === "Test" ? failure.test.labels : []),
        [["orders", "refunds"]]
      )
    })

    yield* Test.test("a selection picks tests by id, tag or name")(function*() {
      const summary = TestReport.summarize(yield* Test.run(specs, { select: { tags: ["fast"] } }))
      Assert.equals([summary.passed, summary.failed], [1, 0])
    })

    yield* Test.test("TestExecutor.stream gives the events of a run: the tree, then each start and end")(function*() {
      const events = yield* Stream.runCollect(TestExecutor.stream(specs))
      Assert.equals(events.map((event) => event._tag), [
        "Discovered",
        "SuiteStarted",
        "TestStarted",
        "TestEnded",
        "TestStarted",
        "TestEnded",
        "SuiteEnded"
      ])
    })

    yield* Test.test("a test ends with its result and its annotations: tags, telemetry, what it recorded")(function*() {
      const events = yield* Stream.runCollect(
        TestExecutor.stream(specs, { select: { name: "places" }, settings: { telemetry: "always" } })
      )
      const ended = events.find((event) => event._tag === "TestEnded")
      Assert.hasTag(ended, "TestEnded")
      Assert.hasTag(ended.result, "Succeeded")
      Assert.equals(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["fast"])
      Assert.equals(
        TestTelemetry.queryLogs(TestTelemetry.of(ended)).rows.map((entry) => entry.text),
        ["placing"]
      )
      Assert.strictEquals(TestAnnotation.get(ended.annotations, slowQueries), 2)
    })
  })

  // ---------------------------------------------------------------------------
  // 11. Files: the runner reads a file's default export, and a configuration
  //     says which files to run. `TestRunner.run(jobs)` runs them on the
  //     workers provided (`TestRunner.Workers`), such as those in this process
  //     (`TestRpc.layerWorkersInProcess`).
  // ---------------------------------------------------------------------------

  yield* Test.suite("11. files")(function*() {
    yield* Test.test("TestLoader.fromModule keeps the root suite a file exports by default")(function*() {
      const module = yield* Effect.promise(() => import("./fixtures/math-specs.ts"))
      const summary = TestReport.summarize(yield* Test.run(TestLoader.fromModule(module)))
      Assert.equals([summary.passed, summary.failed], [1, 1])
    })

    yield* Test.test("TestConfig describes projects: which files, with which settings")(function*() {
      const config = yield* TestConfig.decode(TestConfig.make({
        projects: [{ name: "unit", files: "test/**/*.etest.ts", timeout: "1 minute", settings: { retries: 1 } }],
        settings: { timeout: "5 seconds" }
      }))
      Assert.equals(config.projects.map((project) => project.name), ["unit"])
    })
  })
})
