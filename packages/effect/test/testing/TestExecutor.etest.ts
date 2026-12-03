import { assert } from "@effect/vitest"

import {
  Cause,
  Clock,
  Console,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Logger,
  References,
  Schema,
  Stream
} from "effect"

import {
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  type TestEvent,
  TestExecutor,
  TestLogger,
  type TestResult,
  TestServices
} from "effect/testing"

const boom = new Error("boom")

class Store extends Context.Service<Store, {
  readonly entries: Array<string>
}>()("Store") {}

const endedOf = (events: ReadonlyArray<TestEvent.Event>, id: string) =>
  events.find((event) => event._tag === "TestEnded" && event.id === id) as TestEvent.TestEnded
const outputOf = (event: TestEvent.TestEnded) =>
  TestAnnotation.get(event.annotations, TestAnnotation.output).map((entry) => `${entry.level} ${entry.message}`)

// ids: "0" db suite (with a hook) > "0/0" a; "1" b; "2" more > "2/0" c, "2/1" d
const tagged = (log: Array<string>) =>
  Test.suite("s")([
    Test.suite({ label: "db", tags: ["db"] })([
      Test.beforeEach(Effect.sync(() => log.push("db hook"))),
      Test.test("a")(Effect.void)
    ]),
    Test.test({ label: "b", tags: ["unit"] })(Effect.void),
    Test.suite("more")([Test.test({ label: "c", tags: ["unit"] })(Effect.void), Test.test("d")(Effect.void)])
  ])
const selections: ReadonlyArray<
  readonly [
    string,
    TestExecutor.Selection,
    ReadonlyArray<string>,
    ReadonlyArray<string>
  ]
> = [
  ["ids", { ids: ["0"] }, ["TestEnded 0/0 Succeeded"], ["db hook"]],
  ["tags", { tags: ["unit"] }, ["TestEnded 1 Succeeded", "TestEnded 2/0 Succeeded"], []],
  ["excludeTags", { excludeTags: ["db", "unit"] }, ["TestEnded 2/1 Succeeded"], []],
  ["name", { name: "s db" }, ["TestEnded 0/0 Succeeded"], ["db hook"]]
]

// A tree of suites and tests, as `{suite children…}`, with what is not selected in parentheses
const renderNode = (node: TestEvent.Node<unknown>): string => {
  const text = node._tag === "Test" ? node.id : `{${[node.id, ...node.children.map(renderNode)].join(" ")}}`
  return node.selected ? text : `(${text})`
}
const nodesOf = (node: TestEvent.Node): ReadonlyArray<TestEvent.Node> =>
  node._tag === "Test" ? [node] : [node, ...node.children.flatMap(nodesOf)]
const describeEvent = (event: TestEvent.Event) =>
  event._tag === "Discovered"
    ? `Discovered ${renderNode(event.root)}`
    : event._tag === "TestEnded"
    ? `${event._tag} ${event.id} ${event.result._tag}`
    : `${event._tag} ${event.id}`
const runWithEvents = Effect.fnUntraced(function*(
  spec: Test.Spec<never> | {
    readonly [name: string]: Test.Spec<never>
  },
  options?: TestExecutor.RunOptions
) {
  const events: Array<TestEvent.Event> = []
  const summary = yield* TestExecutor.run(spec, {
    ...options,
    onEvent: (event) => Effect.sync(() => events.push(event))
  })
  return { summary, events, trace: events.map(describeEvent) }
})
const endedResult = (
  events: ReadonlyArray<TestEvent.Event>,
  id: string
): TestResult.Success | TestResult.Failure => {
  const ended = events.find((event) => event._tag === "TestEnded" && event.id === id)
  assert.isDefined(ended)
  return (ended as TestEvent.TestEnded).result
}

export default Test.register(function*() {
  yield* Test.suite("TestExecutor")(function*() {
    yield* Test.suite("run")(function*() {
      yield* Test.test("walks a spec in order, one child at a time by default, and sums up the results")(function*() {
        const spec = Test.suite("s")([
          Test.test("a")(Effect.void),
          Test.suite("inner")([Test.test("b")(Effect.fail("nope"))]),
          Test.test({ label: "c", ignore: true })(Effect.void)
        ])
        const { events, summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace, [
          "Discovered { 0 {1 1/0} 2}",
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Succeeded",
          "SuiteStarted 1",
          "TestStarted 1/0",
          "TestEnded 1/0 Failed",
          "SuiteEnded 1",
          "TestStarted 2",
          "TestEnded 2 Ignored",
          "SuiteEnded "
        ])
        assert.deepStrictEqual(
          events.find((event): event is TestEvent.TestStarted => event._tag === "TestStarted" && event.id === "1/0")
            ?.labels,
          [
            "s",
            "inner",
            "b"
          ]
        )
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual(summary.ignored, 1)
        assert.deepStrictEqual(summary.failures.map((failure) => failure.id), ["1/0"])
      })

      yield* Test.test("runs the children of a group at once under concurrent")(function*() {
        // Run one at a time, "waits" would never see "signals" finish
        const signal = yield* Deferred.make<void>()
        const spec = Test.suite({ label: "s", concurrency: "unbounded" })([
          Test.test("waits")(Deferred.await(signal)),
          Test.test("signals")(Deferred.succeed(signal, undefined))
        ])
        const { summary } = yield* runWithEvents(spec)
        assert.strictEqual(summary.passed, 2)
      })

      yield* Test.test("the concurrency nearest to a group wins over the run's")(function*() {
        const spec = Test.suite({ label: "s", concurrency: 1 })([
          Test.test("a")(Effect.yieldNow),
          Test.test("b")(Effect.yieldNow)
        ])
        const { trace } = yield* runWithEvents(spec, { concurrency: "unbounded" })
        assert.deepStrictEqual(trace.slice(2, 6), [
          "TestStarted 0",
          "TestEnded 0 Succeeded",
          "TestStarted 1",
          "TestEnded 1 Succeeded"
        ])
      })

      yield* Test.test("gives each test its own TestClock and TestConsole")(function*() {
        const now = Effect.clockWith((clock) => Effect.succeed(clock.currentTimeMillisUnsafe()))
        const spec = Test.suite("s")([
          Test.test("adjusts")(Effect.andThen(TestClock.adjust("1 hour"), Console.log("logged"))),
          Test.test("starts at zero")(
            Effect.flatMap(now, (millis) => millis === 0 ? Effect.void : Effect.fail(millis))
          ),
          Test.test("logs nothing yet")(
            Effect.flatMap(TestConsole.logLines, (lines) => lines.length === 0 ? Effect.void : Effect.fail(lines))
          )
        ])
        const { summary } = yield* runWithEvents(spec)
        assert.strictEqual(summary.passed, 3)
      })

      yield* Test.test("tests do not inherit the layer memo map of whatever runs them")(function*() {
        let built = 0
        const counted = Layer.effectDiscard(Effect.sync(() => built++))
        // a host that already built `counted` in its memo map
        const host = yield* Layer.makeMemoMap
        yield* Layer.buildWithMemoMap(counted, host, yield* Effect.scope)
        const spec = Test.test("builds")(Effect.asVoid(Layer.build(counted)))
        const summary = yield* TestExecutor.run(spec).pipe(Effect.provideService(Layer.CurrentMemoMap, host))
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(built, 2)
      })

      yield* Test.test("tests run without the stack frames of whatever runs them")(function*() {
        const host: References.StackFrame = { name: "Host", stack: () => "at host", parent: undefined }
        const { events } = yield* runWithEvents(Test.test("fails")(Effect.fail(boom))).pipe(
          Effect.provideService(References.CurrentStackFrame, host)
        )
        const result = endedResult(events, "")
        assert.strictEqual(result._tag, "Failed")
        for (const reason of (result as TestResult.Failure).cause.reasons) {
          assert.isUndefined(Context.getOrUndefined(Cause.reasonAnnotations(reason), Cause.StackTrace))
        }
      })

      yield* Test.test("events are stamped with the live clock, whatever clock the tests run with")(function*() {
        const before = Date.now()
        const spec = Test.suite("s")([Test.test("a")(TestClock.adjust("1 hour"))])
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        const after = Date.now()
        const timestamps = events.map((event) => event.timestamp)
        assert.isTrue(timestamps.every((timestamp) => timestamp >= before && timestamp <= after), String(timestamps))
        assert.deepStrictEqual(timestamps, [...timestamps].sort((a, b) => a - b))
      })

      yield* Test.test("a local layer of the live services runs the tests beneath live, not their hooks")(
        function*() {
          const times: Array<string> = []
          const now = (what: string) =>
            Effect.flatMap(Clock.currentTimeMillis, (millis) => Effect.sync(() => times.push(`${what} ${millis > 0}`)))
          const summary = yield* TestExecutor.run(
            Test.suite({ label: "s", local: TestServices.live })([
              Test.beforeEach(now("hook")),
              Test.test("sleeps")(Effect.sleep("10 millis")),
              Test.test("reads the clock")(now("test"))
            ])
          )
          assert.strictEqual(summary.passed, 2)
          assert.deepStrictEqual(times, ["hook false", "hook false", "test true"])
        }
      )

      yield* Test.test("a shared layer of the live services runs the tests beneath and their hooks live")(
        function*() {
          const times: Array<string> = []
          const now = (what: string) =>
            Effect.flatMap(Clock.currentTimeMillis, (millis) => Effect.sync(() => times.push(`${what} ${millis > 0}`)))
          const spec = Test.suite({ label: "s", shared: TestServices.live })([
            Test.beforeEach(now("hook")),
            Test.test("a")(now("test"))
          ])
          assert.strictEqual((yield* TestExecutor.run(spec)).passed, 1)
          assert.deepStrictEqual(times, ["hook true", "test true"])
        }
      )

      yield* Test.test("a test opts back out with a local layer of the test services")(function*() {
        const live = Effect.map(Clock.currentTimeMillis, (millis) => millis > 0)
        const seen: Array<boolean> = []
        const spec = Test.suite({ label: "s", local: TestServices.live })([
          Test.test("live")(Effect.map(live, (is) => seen.push(is))),
          Test.test({ label: "not", local: TestServices.layer })(Effect.map(live, (is) => seen.push(is)))
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.deepStrictEqual(seen, [true, false])
      })

      yield* Test.test("a failing before-hook fails every test it is on, running none of them")(function*() {
        let ran = false
        const spec = Test.suite("s")([
          Test.beforeEach(Effect.fail("setup")),
          Test.test("a")(function*() {
            ran = true
          }),
          Test.suite("inner")([
            Test.test("b")(function*() {
              ran = true
            })
          ])
        ])
        const { events, summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace, [
          "Discovered { 0 {1 1/0}}",
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Failed",
          "SuiteStarted 1",
          "TestStarted 1/0",
          "TestEnded 1/0 Failed",
          "SuiteEnded 1",
          "SuiteEnded "
        ])
        assert.isFalse(ran)
        assert.strictEqual(Cause.squash((endedResult(events, "1/0") as TestResult.Failure).cause), "setup")
        assert.strictEqual(summary.failed, 2)
        assert.strictEqual(summary.failures.length, 2)
      })

      yield* Test.test("interrupting a run still ends the running test and its group")(function*() {
        const started = yield* Deferred.make<void>()
        const events: Array<TestEvent.Event> = []
        const spec = Test.suite("s")([
          Test.test("hangs")(Effect.andThen(Deferred.succeed(started, undefined), Effect.never))
        ])
        const fiber = yield* Effect.forkChild(
          TestExecutor.run(spec, { onEvent: (event) => Effect.sync(() => events.push(event)) })
        )
        yield* Deferred.await(started)
        yield* Fiber.interrupt(fiber)
        assert.deepStrictEqual(events.map(describeEvent), [
          "Discovered { 0}",
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Failed",
          "SuiteEnded "
        ])
        assert.isTrue(Cause.hasInterrupts((endedResult(events, "0") as TestResult.Failure).cause))
      })

      yield* Test.test("bail: after that many failures nothing new starts")(function*() {
        const spec = Test.suite("s")([
          Test.test("a")(Effect.fail("nope")),
          Test.test("b")(Effect.fail("nope")),
          Test.test("c")(Effect.void)
        ])
        const { summary, trace } = yield* runWithEvents(spec, { bail: 1 })
        // b and c were planned, but never start
        assert.deepStrictEqual(trace, [
          "Discovered { 0 1 2}",
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Failed",
          "SuiteEnded "
        ])
        assert.strictEqual(summary.failed, 1)
      })

      yield* Test.suite("files")(function*() {
        yield* Test.test("specs given by name form one group, with their names as ids")(function*() {
          const { trace } = yield* runWithEvents({
            addition: Test.suite("addition")([Test.test("adds")(Effect.void)]),
            division: Test.test("divides")(Effect.void)
          })
          assert.deepStrictEqual(trace, [
            "Discovered { {addition addition/0} division}",
            "SuiteStarted ",
            "SuiteStarted addition",
            "TestStarted addition/0",
            "TestEnded addition/0 Succeeded",
            "SuiteEnded addition",
            "TestStarted division",
            "TestEnded division Succeeded",
            "SuiteEnded "
          ])
        })
      })

      yield* Test.suite("selection")(function*() {
        for (const [label, select, ended, log] of selections) {
          yield* Test.test(`selects by ${label}, keeping ids, and runs no hooks with nothing selected beneath`)(
            function*() {
              const entries: Array<string> = []
              const { events, trace } = yield* runWithEvents(tagged(entries), { select })
              assert.deepStrictEqual(trace.filter((entry) => entry.startsWith("TestEnded")), ended)
              assert.deepStrictEqual(entries, log)
              // every test and suite is discovered, and what is selected is exactly what runs
              const nodes = nodesOf((events[0] as TestEvent.Discovered).root)
              const tests = nodes.filter((node) => node._tag === "Test")
              const suites = nodes.filter((node) => node._tag === "Suite")
              assert.deepStrictEqual(tests.map(({ id }) => id), ["0/0", "1", "2/0", "2/1"])
              assert.deepStrictEqual(suites.map(({ id }) => id), ["", "0", "2"])
              assert.deepStrictEqual(
                tests.flatMap(({ id, selected }) => selected ? [id] : []),
                events.flatMap((event) => event._tag === "TestEnded" ? [event.id] : [])
              )
              assert.deepStrictEqual(
                suites.flatMap(({ id, selected }) => selected ? [id] : []),
                events.flatMap((event) => event._tag === "SuiteStarted" ? [event.id] : [])
              )
            }
          )
        }
      })
    })

    yield* Test.suite("suite hooks")(function*() {
      yield* Test.test("beforeAll and afterAll run once, within the suite's start and end")(function*() {
        const log: Array<string> = []
        const note = (entry: string) => Effect.sync(() => log.push(entry))
        const spec = Test.suite("s")([
          Test.test("a")(Effect.void),
          Test.aroundAll(note("before"), note("after")),
          Test.test("b")(Effect.void)
        ])
        yield* TestExecutor.run(spec, {
          onEvent: (event) => event._tag === "TestStarted" ? Effect.void : note(describeEvent(event))
        })
        assert.deepStrictEqual(log, [
          "Discovered { 0 1}",
          "SuiteStarted ",
          "before",
          "TestEnded 0 Succeeded",
          "TestEnded 1 Succeeded",
          "after",
          "SuiteEnded "
        ])
      })

      yield* Test.test("an outer suite's run first, and its afterAll last")(function*() {
        const log: Array<string> = []
        const note = (entry: string) => Effect.sync(() => log.push(entry))
        const spec = Test.suite("outer")(function*() {
          yield* Test.aroundAll(note("outer before"), note("outer after"))

          yield* Test.suite("inner")(function*() {
            yield* Test.aroundAll(note("inner before"), note("inner after"))

            yield* Test.test("t")(note("test"))
          })
        })
        yield* TestExecutor.run(spec)
        assert.deepStrictEqual(log, ["outer before", "inner before", "test", "inner after", "outer after"])
      })

      yield* Test.test("when beforeAll fails, every test beneath fails with its cause without running")(function*() {
        let ran = false
        const spec = Test.suite("s")([
          Test.beforeAll(Effect.fail("setup")),
          Test.test("a")(function*() {
            ran = true
          }),
          Test.suite("inner")([
            Test.test("b")(function*() {
              ran = true
            })
          ])
        ])
        const { events, summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace, [
          "Discovered { 0 {1 1/0}}",
          "SuiteStarted ",
          "TestEnded 0 Failed",
          "SuiteStarted 1",
          "TestEnded 1/0 Failed",
          "SuiteEnded 1",
          "SuiteEnded "
        ])
        assert.isFalse(ran)
        assert.strictEqual(Cause.squash((endedResult(events, "1/0") as TestResult.Failure).cause), "setup")
        assert.strictEqual(summary.failed, 2)
      })

      yield* Test.test("when afterAll fails, the suite fails after its tests")(function*() {
        const spec = Test.suite("s")([Test.afterAll(Effect.fail("teardown")), Test.test("a")(Effect.void)])
        const { summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace.filter((entry) => !entry.startsWith("TestStarted")), [
          "Discovered { 0}",
          "SuiteStarted ",
          "TestEnded 0 Succeeded",
          "SuiteFailed ",
          "SuiteEnded "
        ])
        assert.deepStrictEqual([summary.passed, summary.failed], [1, 1])
      })

      yield* Test.test("they do not run when nothing beneath is selected")(function*() {
        let ran = 0
        const spec = Test.suite("s")([
          Test.suite("hooked")([Test.beforeAll(Effect.sync(() => ran++)), Test.test("a")(Effect.void)]),
          Test.test("b")(Effect.void)
        ])
        yield* TestExecutor.run(spec, { select: { ids: ["1"] } })
        assert.strictEqual(ran, 0)
      })

      yield* Test.test("they share the suite's shared layer with its tests, on the live clock")(function*() {
        let built = 0
        const shared = Layer.sync(Store, () => {
          built++
          return { entries: [] }
        })
        let millis = 0
        const read = Effect.flatMap(
          Effect.service(Store),
          ({ entries }) => entries.join() === "seeded" ? Effect.void : Effect.fail(entries)
        )
        const spec = Test.suite({ label: "s", shared })([
          Test.beforeAll(function*() {
            millis = yield* Clock.currentTimeMillis
            ;(yield* Store).entries.push("seeded")
          }),
          Test.test("a")(read),
          Test.test("b")(read)
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.strictEqual(built, 1)
        assert.isAbove(millis, 0)
      })
    })

    yield* Test.suite("stream")(function*() {
      yield* Test.test("emits the events of the run")(function*() {
        const spec = Test.suite("s")([Test.test("a")(Effect.void), Test.test("b")(Effect.fail("nope"))])
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        assert.deepStrictEqual(events.map((event) => event._tag), [
          "Discovered",
          "SuiteStarted",
          "TestStarted",
          "TestEnded",
          "TestStarted",
          "TestEnded",
          "SuiteEnded"
        ])
        const summary = events.reduce<TestExecutor.Summary>(TestExecutor.summarize, TestExecutor.emptySummary)
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
      })

      yield* Test.test("stopping the stream interrupts the run")(function*() {
        // If the run went on, the second test would never end
        const spec = Test.suite("s")([Test.test("fails")(Effect.fail("nope")), Test.test("hangs")(Effect.never)])
        const events = yield* TestExecutor.stream(spec).pipe(
          Stream.takeUntil((event) => event._tag === "TestEnded" && event.result._tag === "Failed"),
          Stream.runCollect
        )
        assert.deepStrictEqual(events.map((event) => event._tag), [
          "Discovered",
          "SuiteStarted",
          "TestStarted",
          "TestEnded"
        ])
      })
    })

    yield* Test.suite("failOnNoTests")(function*() {
      yield* Test.test("specs that define no tests fail with NoTestsError")(function*() {
        for (
          const specs of [{}, Test.suite("empty")([]), { helper: Test.suite("nested")([Test.suite("empty")([])]) }]
        ) {
          const summary = yield* TestExecutor.run(specs)
          assert.strictEqual(summary.failed, 1)
          const failure = summary.failures[0] as TestEvent.SuiteFailed
          assert.instanceOf(Cause.squash(failure.cause), TestExecutor.NoTestsError)
        }
      })

      yield* Test.test("is on by default, and can be turned off")(function*() {
        const summary = yield* TestExecutor.run({}, { failOnNoTests: false })
        assert.deepStrictEqual([summary.passed, summary.failed], [0, 0])
      })

      yield* Test.test("specs whose tests are all left out by a selection do not fail")(function*() {
        const summary = yield* TestExecutor.run(Test.test("a")(Effect.void), { select: { tags: ["none"] } })
        assert.deepStrictEqual([summary.passed, summary.failed], [0, 0])
      })
    })

    yield* Test.suite("output")(function*() {
      yield* Test.test("a test run again keeps what the run that decided its result recorded")(function*() {
        const queries = TestAnnotation.make("test/Queries", {
          schema: Schema.Number,
          initial: 0,
          combine: (a, b) => a + b
        })
        let runs = 0
        const spec = Test.test({ label: "flaky", retries: 2 })(function*() {
          runs++
          yield* Effect.log(`run ${runs}`)
          yield* TestAnnotation.record(queries, 1)
          if (runs < 3) return yield* Effect.fail("not yet")
        })
        const ended = endedOf(yield* Stream.runCollect(TestExecutor.stream(spec)), "")
        assert.strictEqual(ended.result._tag, "Succeeded")
        assert.deepStrictEqual(outputOf(ended), ["Info run 3"])
        assert.strictEqual(TestAnnotation.get(ended.annotations, queries), 1)
        assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.retried), 2)
      })

      yield* Test.test("captures each test's logs in order, and leaves its console calls to its TestConsole")(
        function*() {
          const spec = Test.test("a")(function*() {
            yield* Effect.log("one")
            yield* Console.error("two", { n: 2 })
            yield* Effect.logWarning("three").pipe(Effect.annotateLogs("key", "value"))
            // the test's TestConsole still has its lines
            const lines = yield* TestConsole.errorLines
            if (lines.length !== 2) {
              return yield* Effect.fail(lines)
            }
          })
          const events = yield* Stream.runCollect(TestExecutor.stream(spec))
          const ended = endedOf(events, "")
          assert.strictEqual(ended.result._tag, "Succeeded")
          assert.deepStrictEqual(outputOf(ended), ["Info one", "Warn three"])
          assert.deepStrictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.output)[1].annotations, {
            key: "value"
          })
        }
      )

      yield* Test.test("attributes the output of tests that run at once to the test that wrote it")(function*() {
        const writes = (name: string) =>
          Test.test(name)(function*() {
            for (let i = 0; i < 3; i++) {
              yield* Effect.log(`${name} ${i}`)
              yield* Effect.yieldNow
            }
          })
        const events = yield* Stream.runCollect(
          TestExecutor.stream(Test.suite({ label: "s", concurrency: "unbounded" })([writes("a"), writes("b")]))
        )
        assert.deepStrictEqual(outputOf(endedOf(events, "0")), ["Info a 0", "Info a 1", "Info a 2"])
        assert.deepStrictEqual(outputOf(endedOf(events, "1")), ["Info b 0", "Info b 1", "Info b 2"])
      })

      yield* Test.test("captures logs on the live services too")(function*() {
        const events = yield* Stream.runCollect(
          TestExecutor.stream(Test.test({ label: "a", local: TestServices.live })(Effect.log("captured")))
        )
        assert.deepStrictEqual(outputOf(endedOf(events, "")), ["Info captured"])
      })

      yield* Test.test("the output of a failing hook goes with the test it fails")(function*() {
        const spec = Test.suite("s")([
          Test.beforeEach(Effect.andThen(Effect.log("connecting"), Effect.fail("no database"))),
          Test.test("a")(Effect.void)
        ])
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        const ended = endedOf(events, "0")
        assert.strictEqual(ended.result._tag, "Failed")
        assert.deepStrictEqual(outputOf(ended), ["Info connecting"])
      })

      yield* Test.test("a run can give its tests and hooks other services than the default")(function*() {
        const logs = Test.test("a")(Effect.log("logged"))
        const defaults = yield* Stream.runCollect(TestExecutor.stream(logs))
        assert.deepStrictEqual(outputOf(endedOf(defaults, "")), ["Info logged"])
        // with no loggers, nothing is captured
        const silent = Logger.layer([])
        const without = yield* Stream.runCollect(TestExecutor.stream(logs, { services: silent }))
        assert.deepStrictEqual(outputOf(endedOf(without, "")), [])
        const hooked = Test.suite("s")([
          Test.beforeEach(Effect.andThen(Effect.log("connecting"), Effect.fail("no database"))),
          Test.test("a")(Effect.void)
        ])
        const failed = yield* Stream.runCollect(TestExecutor.stream(hooked, { services: silent }))
        assert.strictEqual(endedOf(failed, "0").result._tag, "Failed")
        assert.deepStrictEqual(outputOf(endedOf(failed, "0")), [])
      })

      yield* Test.test("a test reads what it logged with TestLogger.entries")(function*() {
        const spec = Test.test("a")(function*() {
          yield* Effect.logWarning("checked")
          const entries = yield* TestLogger.entries
          if (entries.length !== 1 || entries[0].message !== "checked" || entries[0].level !== "Warn") {
            return yield* Effect.fail(entries)
          }
        })
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        assert.strictEqual(endedOf(events, "").result._tag, "Succeeded")
        // without a test logger among its loggers, reading its entries is a defect
        const without = yield* Stream.runCollect(TestExecutor.stream(spec, { services: Logger.layer([]) }))
        assert.strictEqual(endedOf(without, "").result._tag, "Failed")
      })

      yield* Test.test("what a test records while it runs is added to its result")(function*() {
        const queries = TestAnnotation.make("test/Queries", {
          schema: Schema.Number,
          initial: 0,
          combine: (a, b) => a + b
        })
        const query = TestAnnotation.record(queries, 1)
        const spec = Test.suite("s")([
          Test.test("a")(Effect.andThen(query, query)),
          Test.test("b")(Effect.andThen(query, Effect.fail(boom)))
        ])
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        assert.strictEqual(TestAnnotation.get(endedOf(events, "0").annotations, queries), 2)
        assert.strictEqual(TestAnnotation.get(endedOf(events, "1").annotations, queries), 1)
        // outside the runner, nothing is recorded
        yield* query
      })
    })
  })
})
