import { assert } from "@effect/vitest"

import {
  Cause,
  Clock,
  Console,
  Context,
  Deferred,
  Duration,
  Effect,
  Inspectable,
  Layer,
  Ref,
  Schema,
  Stream
} from "effect"

import {
  Test,
  TestAnnotation,
  TestClock,
  type TestEvent,
  TestExecutor,
  TestLogger,
  type TestResult,
  TestServices
} from "effect/testing"

const boom = new Error("boom")

class Counter extends Context.Service<Counter, {
  readonly id: number
}>()("Counter") {
}

// Runs a spec of one test with the executor, as often as its retries and
// repeats say, and returns how it ended
const endedOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => {
    const ended = events.filter((event) => event._tag === "TestEnded")
    assert.strictEqual(ended.length, 1)
    return ended[0] as TestEvent.TestEnded
  })

// Runs a spec of one test with the executor, and returns its result
const resultOf = (spec: Test.Spec<never>) => Effect.map(endedOf(spec), ({ result }) => result)

// The tree a run of `spec` discovers before anything runs
const discoveredOf = (spec: Test.Spec<never>) =>
  Effect.map(
    Stream.runCollect(Stream.take(TestExecutor.stream(spec), 1)),
    (events) => (events[0] as TestEvent.Discovered).root
  )

// The failure of a result that has to be one
const failureOf = (result: TestResult.Result): TestResult.Failure => {
  assert.strictEqual(result._tag, "Failed")
  return result as TestResult.Failure
}

// A body that fails its first `failures` runs, then passes
const failingTimes = Effect.fnUntraced(function*(failures: number) {
  const runs = yield* Ref.make(0)
  const body = Effect.flatMap(Ref.updateAndGet(runs, (n) => n + 1), (n) => n <= failures ? Effect.fail(n) : Effect.void)
  return { runs, body }
})

// A suite of two tests, the first failing once and retried, reading a
// `Counter` that numbers the instances of a layer, which is the suite's
// shared layer, the suite's layer, or each test's
const countedSuite = Effect.fnUntraced(function*(on: "shared" | "suite" | "tests") {
  const counted = yield* Ref.make(0)
  const layer = Layer.effect(Counter, Effect.map(Ref.updateAndGet(counted, (n) => n + 1), (id) => ({ id })))
  const seen: Array<number> = []
  const { body } = yield* failingTimes(1)
  const read = Effect.map(Effect.service(Counter), ({ id }) => seen.push(id))
  const tests = on === "tests" ? layer : undefined
  const spec: Test.Spec<never> = Test.suite({
    label: "s",
    shared: on === "shared" ? layer : undefined,
    layer: on === "suite" ? layer : undefined
  })([
    Test.test({ label: "a", retries: 1, layer: tests })(Effect.andThen(read, body)),
    Test.test({ label: "b", layer: tests })(read)
  ])
  return { counted, seen, spec }
})

// Runs specs and returns the tree they were discovered as, and how each test ended
const runOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => ({
    root: events.flatMap((event) => event._tag === "Discovered" ? [event.root] : [])[0],
    ended: events.flatMap((event) => event._tag === "TestEnded" ? [event] : [])
  }))

// A discovered node by its id, labels and tags, and its children
type Shape = readonly [string, string, ReadonlyArray<string> | undefined, ReadonlyArray<Shape>]
const nodeShape = (node: TestEvent.Node): Shape => [
  node.id,
  node.labels.join(" › "),
  node._tag === "Test" ? TestAnnotation.get(node.annotations, TestAnnotation.tagged) : undefined,
  node._tag === "Suite" ? node.children.map(nodeShape) : []
]

// What a run of specs is known by, its timestamps left out
const shapeOf = (spec: Test.Spec<never>) =>
  Effect.map(runOf(spec), ({ ended, root }) => ({
    root: nodeShape(root),
    ended: ended.map(({ id, labels, result }) => ({ id, labels, result: result._tag }))
  }))

const inputs = [1, 2, 3]

const existing = Test.test("existing")(Effect.void)

// The same suite twice, as a list and as a block
const asList = Test.suite({ label: "math", tags: ["math"], timeout: "5 seconds" })([
  Test.test("adds")(Effect.void),
  ...inputs.map((n) => Test.test(`doubles ${n}`)(Effect.void)),
  Test.suite("division")([Test.test({ label: "by zero", tags: ["edge"] })(Effect.void)]),
  Test.prop("commutes")([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a),
  existing
])

const asBlock = Test.suite({ label: "math", tags: ["math"], timeout: "5 seconds" })(function*() {
  yield* Test.test("adds")(Effect.void)

  for (const n of inputs) yield* Test.test(`doubles ${n}`)(Effect.void)

  yield* Test.suite("division")(function*() {
    yield* Test.test({ label: "by zero", tags: ["edge"] })(Effect.void)
  })

  yield* Test.prop("commutes")([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)

  yield* existing
})

export default Test.root("Test")(function*() {
  yield* Test.suite("structure")(function*() {
    yield* Test.test("a test is a case with its label, a suite a group of its children")(function*() {
      const spec = Test.suite("math")([Test.test("adds")(Effect.void)])
      assert.strictEqual(spec._tag, "Suite")
      assert.strictEqual((spec as Test.Suite).label, "math")
      const [child] = (spec as Test.Suite).children
      assert.strictEqual(child._tag, "Case")
      assert.strictEqual((child as Test.Case).label, "adds")
    })

    yield* Test.test("options configure the spec they are given to, and nothing beneath")(function*() {
      const spec = Test.suite({
        label: "s",
        timeout: "1 second",
        retries: 1,
        failing: true,
        tags: ["slow"],
        concurrency: 4
      })([Test.test("a")(Effect.void)])
      assert.strictEqual(spec._tag, "Suite")
      assert.deepStrictEqual(spec.config.settings, { timeout: Duration.seconds(1), retries: 1 })
      assert.isTrue(spec.config.failing)
      assert.deepStrictEqual(spec.config.tags, ["slow"])
      assert.strictEqual(spec.config.concurrency, 4)
      assert.deepStrictEqual((spec as Test.Suite).children[0].config.settings, {})
    })

    yield* Test.test("tags add up on every test beneath, the outermost first")(function*() {
      const spec = Test.suite({ label: "s", tags: ["db"] })([Test.test({ label: "a", tags: ["unit"] })(Effect.void)])
      const { annotations } = yield* endedOf(spec)
      assert.deepStrictEqual([...TestAnnotation.get(annotations, TestAnnotation.tagged)], ["db", "unit"])
    })
  })

  yield* Test.suite("running a test")(function*() {
    const passing: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
      ["an Effect", Test.test("t")(Effect.succeed(1))],
      [
        "a generator function",
        Test.test("t")(function*() {
          yield* Effect.succeed(1)
        })
      ],
      ["a plain function given to Test.fn", Test.fn("t")(() => {})],
      ["an async function given to Test.fn", Test.fn("t")(async () => 1)]
    ]

    const failing: ReadonlyArray<readonly [string, Test.Spec<never>, unknown]> = [
      ["a typed failure", Test.test("t")(Effect.fail("nope")), "nope"],
      ["a defect", Test.test("t")(Effect.die(boom)), boom],
      [
        "a generator function that throws",
        Test.test("t")(function*() {
          yield* Effect.void
          throw boom
        }),
        boom
      ],
      [
        "a plain function that throws, given to Test.fn",
        Test.fn("t")(() => {
          throw boom
        }),
        boom
      ],
      ["a rejected Promise, given to Test.fn", Test.fn("t")(() => Promise.reject(boom)), boom]
    ]

    for (const [label, spec] of passing) {
      yield* Test.test(`succeeds with ${label}`)(function*() {
        assert.strictEqual((yield* resultOf(spec))._tag, "Succeeded")
      })
    }

    for (const [label, spec, expected] of failing) {
      yield* Test.test(`fails holding the cause for ${label}`)(function*() {
        const failure = failureOf(yield* resultOf(spec))
        assert.strictEqual(failure._tag, "Failed")
        assert.strictEqual(Cause.squash(failure.cause), expected)
      })
    }

    yield* Test.test("a body or hook that is a service, which is an Effect, runs as one")(function*() {
      const spec = Test.suite({ label: "s", layer: Layer.succeed(Counter, { id: 1 }) })([
        Test.test("t")(Counter)
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      const hooked = Test.suite({ label: "s", shared: Layer.succeed(Counter, { id: 1 }) })([
        Test.beforeEach(Counter),
        Test.test("t")(Effect.void)
      ])
      assert.strictEqual((yield* endedOf(hooked)).result._tag, "Succeeded")
    })

    yield* Test.test("a body interrupting itself fails the test")(function*() {
      assert.isTrue(Cause.hasInterruptsOnly(failureOf(yield* resultOf(Test.test("self")(Effect.interrupt))).cause))
    })

    yield* Test.test("fibers the body forked are interrupted when the run ends")(function*() {
      const interrupted = yield* Ref.make(false)
      const started = yield* Deferred.make<void>()
      const result = yield* resultOf(
        Test.test("forks")(function*() {
          yield* Effect.forkChild(
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Ref.set(interrupted, true))
            )
          )
          yield* Deferred.await(started)
        })
      )
      assert.strictEqual(result._tag, "Succeeded")
      assert.isTrue(yield* Ref.get(interrupted))
    })
  })

  yield* Test.suite("timeout")(function*() {
    yield* Test.test("fails the run in real time under a TestClock with a TimeoutError")(function*() {
      const { result } = yield* endedOf(Test.test({ label: "slow", timeout: 10 })(Effect.never))
      assert.isTrue(Cause.isTimeoutError(Cause.squash((result as TestResult.Failure).cause)))
    })

    yield* Test.test("returns without waiting for a body that cannot be interrupted")(function*() {
      const { result } = yield* endedOf(
        Test.test({ label: "stuck", timeout: 10 })(Effect.uninterruptible(Effect.never))
      )
      assert.isTrue(Cause.isTimeoutError(Cause.squash((result as TestResult.Failure).cause)))
    })

    yield* Test.test("the timeout nearest to the test wins")(function*() {
      // sleeps on the live clock, as timeouts run on it
      const raised = Test.suite({ label: "s", timeout: 5 })([
        Test.test({ label: "t", timeout: "1 second", layer: TestServices.live })(Effect.sleep(30))
      ])
      const lowered = Test.suite({ label: "s", timeout: "1 hour" })([
        Test.test({ label: "t", timeout: 5 })(Effect.never)
      ])
      assert.strictEqual((yield* endedOf(raised)).result._tag, "Succeeded")
      assert.strictEqual((yield* endedOf(lowered)).result._tag, "Failed")
    })
  })

  yield* Test.suite("retries and repeats")(function*() {
    yield* Test.test("retries a failing test and counts the retries")(function*() {
      const { body, runs } = yield* failingTimes(2)
      const { annotations, result } = yield* endedOf(Test.test({ label: "flaky", retries: 2 })(body))
      assert.strictEqual(result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.retried), 2)
      assert.strictEqual(yield* Ref.get(runs), 3)
    })

    yield* Test.test("fails once the retries are used up")(function*() {
      const { body, runs } = yield* failingTimes(2)
      const { annotations, result } = yield* endedOf(Test.test({ label: "flaky", retries: 1 })(body))
      assert.strictEqual(result._tag, "Failed")
      assert.strictEqual(Cause.squash((result as TestResult.Failure).cause), 2)
      assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.retried), 1)
      assert.strictEqual(yield* Ref.get(runs), 2)
    })

    yield* Test.test("repeats a passing test and counts the extra runs")(function*() {
      const runs = yield* Ref.make(0)
      const { annotations, result } = yield* endedOf(
        Test.test({ label: "stable", repeats: 3 })(Ref.update(runs, (n) => n + 1))
      )
      assert.strictEqual(result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.repeated), 2)
      assert.strictEqual(yield* Ref.get(runs), 3)
    })

    yield* Test.test("stops repeating at the first run that fails")(function*() {
      const runs = yield* Ref.make(0)
      const body = Effect.flatMap(
        Ref.updateAndGet(runs, (n) => n + 1),
        (n) => n === 2 ? Effect.fail("second") : Effect.void
      )
      const { result } = yield* endedOf(Test.test({ label: "unstable", repeats: 5 })(body))
      assert.strictEqual(result._tag, "Failed")
      assert.strictEqual(Cause.squash((result as TestResult.Failure).cause), "second")
      assert.strictEqual(yield* Ref.get(runs), 2)
    })

    yield* Test.test("the settings nearest to the test win")(function*() {
      const spec = Test.suite({ label: "s", retries: 5, repeats: 7, timeout: "1 second" })([
        Test.test({ label: "t", retries: 1, repeats: 2 })(Effect.void)
      ])
      const root = (yield* discoveredOf(spec)) as TestEvent.SuiteNode
      assert.deepStrictEqual((root.children[0] as TestEvent.TestNode).settings, {
        retries: 1,
        repeats: 2,
        timeout: Duration.seconds(1)
      })
      assert.deepStrictEqual(((yield* discoveredOf(Test.test("t")(Effect.void))) as TestEvent.TestNode).settings, {})
    })

    yield* Test.test("each run starts with a scope and services of its own")(function*() {
      const log: Array<string> = []
      const { body } = yield* failingTimes(1)
      const spec = Test.test({ label: "flaky", retries: 1 })(function*() {
        log.push(`starts at ${yield* Clock.currentTimeMillis}`)
        yield* Effect.addFinalizer(() => Effect.sync(() => log.push("closes")))
        yield* TestClock.adjust("1 hour")
        yield* body
      })
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.deepStrictEqual(log, ["starts at 0", "closes", "starts at 0", "closes"])
    })

    yield* Test.test("the layer of a test is built again for each run")(function*() {
      let built = 0
      const counted = Layer.effectDiscard(Effect.sync(() => built++))
      const { body } = yield* failingTimes(1)
      const spec = Test.test({ label: "flaky", retries: 1, layer: counted })(body)
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.strictEqual(built, 2)
    })
  })

  yield* Test.suite("failing")(function*() {
    const cases: ReadonlyArray<readonly [string, Test.Spec<never>, boolean]> = [
      ["an expected failure passes", Test.test({ label: "t", failing: true })(Effect.fail("nope")), true],
      ["an unexpected success fails", Test.test({ label: "t", failing: true })(Effect.void), false],
      [
        "failing(false) on a test turns off its suite's",
        Test.suite({ label: "s", failing: true })(function*() {
          yield* Test.test({ label: "t", failing: false })(Effect.void)
        }),
        true
      ],
      [
        "a timeout is an expected failure",
        Test.test({ label: "t", timeout: 10, failing: true })(Effect.never),
        true
      ],
      [
        "a timeout set around it is an expected failure too",
        Test.test({ label: "t", failing: true, timeout: 10 })(Effect.never),
        true
      ]
    ]

    for (const [label, spec, passes] of cases) {
      yield* Test.test(label)(function*() {
        assert.strictEqual((yield* endedOf(spec)).result._tag === "Succeeded", passes)
      })
    }

    yield* Test.test("an ignored test stays ignored")(function*() {
      assert.strictEqual(
        (yield* resultOf(Test.test({ label: "t", ignore: true, failing: true })(Effect.void)))._tag,
        "Ignored"
      )
    })
  })

  yield* Test.suite("ignore")(function*() {
    yield* Test.test("an ignored test reports Ignored without running")(function*() {
      const ran = yield* Ref.make(false)
      const result = yield* resultOf(Test.test({ label: "t", ignore: true })(Ref.set(ran, true)))
      assert.strictEqual(result._tag, "Ignored")
      assert.isFalse(yield* Ref.get(ran))
    })

    yield* Test.test("runs none of the hooks and layers of an ignored test")(function*() {
      const ran: Array<string> = []
      const spec = Test.suite([
        Test.beforeEach(Effect.sync(() => ran.push("hook"))),
        Test.test({
          label: "t",
          layer: Layer.effectDiscard(Effect.sync(() => ran.push("layer"))),
          ignore: true
        })(Effect.void)
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Ignored")
      assert.deepStrictEqual(ran, [])
    })
  })

  yield* Test.suite("eventually")(function*() {
    yield* Test.test("runs a test until it passes, counting its retries")(function*() {
      const { body, runs } = yield* failingTimes(5)
      const ended = yield* endedOf(Test.test({ label: "t", retries: Infinity })(body))
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.strictEqual(yield* Ref.get(runs), 6)
      assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.retried), 5)
    })
  })

  yield* Test.suite("ignore")(function*() {
    yield* Test.test("a boolean ignores the tests beneath or not")(function*() {
      const ran = yield* Ref.make(0)
      const spec = (ignore: boolean) => Test.test({ label: "t", ignore })(Ref.update(ran, (n) => n + 1))
      assert.strictEqual((yield* resultOf(spec(false)))._tag, "Succeeded")
      assert.strictEqual((yield* endedOf(spec(true))).result._tag, "Ignored")
      assert.strictEqual(yield* Ref.get(ran), 1)
    })

    yield* Test.test("an Effect decides before each test runs, live")(function*() {
      // the clock of a test starts at 0; the live one does not
      const isLive = Effect.map(Clock.currentTimeMillis, (now) => now > 0)
      const ran = yield* Ref.make(false)
      const ended = yield* endedOf(
        Test.test({ label: "t", ignore: Effect.map(isLive, (live) => !live) })(Ref.set(ran, true))
      )
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.isTrue(yield* Ref.get(ran))
      const ignored = yield* endedOf(Test.test({ label: "t", ignore: isLive })(Effect.void))
      assert.strictEqual(ignored.result._tag, "Ignored")
    })

    yield* Test.test("an Effect is checked once per test, not again for its retries")(function*() {
      let checked = 0
      const { body } = yield* failingTimes(2)
      const ignore = Effect.sync(() => ++checked > 1)
      const ended = yield* endedOf(Test.test({ label: "t", ignore, retries: 2 })(body))
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.strictEqual(checked, 1)
    })

    yield* Test.test("an Effect that fails fails the test")(function*() {
      const failure = failureOf(yield* resultOf(Test.test({ label: "t", ignore: Effect.fail("nope") })(Effect.void)))
      assert.strictEqual(Cause.squash(failure.cause), "nope")
    })
  })

  yield* Test.suite("afterEach")(function*() {
    yield* Test.test("checks what each test left behind in what the suite shares, and fails it")(function*() {
      class Open extends Context.Service<Open, { count: number }>()("Open") {}
      const balanced = Effect.flatMap(
        Effect.service(Open),
        (open) => open.count === 0 ? Effect.void : Effect.fail(`left ${open.count} open`)
      )
      const { ended } = yield* runOf(
        Test.suite({ label: "s", shared: Layer.sync(Open, () => ({ count: 0 })) })([
          Test.afterEach(balanced),
          Test.test("closes")(Effect.void),
          Test.test("leaks")(Effect.map(Effect.service(Open), (open) => void open.count++))
        ])
      )
      assert.deepStrictEqual(ended.map((event) => event.result._tag), ["Succeeded", "Failed"])
    })

    yield* Test.test("fails a test that failed with both failures")(function*() {
      const spec = Test.suite([Test.afterEach(Effect.fail("after")), Test.test("t")(Effect.fail("body"))])
      const failure = failureOf(yield* resultOf(spec))
      const pretty = Cause.pretty(failure.cause)
      assert.include(pretty, "body")
      assert.include(pretty, "after")
    })

    yield* Test.test("runs when the test is interrupted by its timeout")(function*() {
      let ran = false
      const spec = Test.suite([
        Test.afterEach(Effect.sync(() => {
          ran = true
        })),
        Test.test({ label: "t", timeout: 10 })(Effect.never)
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Failed")
      assert.isTrue(ran)
    })
  })

  yield* Test.suite("hooks")(function*() {
    yield* Test.test("aroundEach runs before and after each test, even when it fails")(function*() {
      const log = yield* Ref.make<Array<string>>([])
      const note = (entry: string) => Ref.update(log, (l) => [...l, entry])
      const spec = Test.suite([
        Test.aroundEach(note("before"), note("after")),
        Test.test("t")(Effect.andThen(note("body"), Effect.fail("nope")))
      ])
      assert.strictEqual((yield* resultOf(spec))._tag, "Failed")
      assert.deepStrictEqual(yield* Ref.get(log), ["before", "body", "after"])
    })

    yield* Test.test("a failing before fails the test without running it")(function*() {
      const ran = yield* Ref.make(false)
      const spec = Test.suite([
        Test.aroundEach(Effect.fail("setup"), Effect.void),
        Test.test("t")(Ref.set(ran, true))
      ])
      assert.strictEqual(Cause.squash(failureOf(yield* resultOf(spec)).cause), "setup")
      assert.isFalse(yield* Ref.get(ran))
    })

    yield* Test.test("run the outermost first, in the order given, and after-hooks the other way")(function*() {
      const log: Array<string> = []
      const note = (entry: string) => Effect.sync(() => log.push(entry))
      const spec = Test.suite("s")([
        Test.aroundEach(note("a before"), note("a after")),
        Test.suite("inner")([
          Test.test("t")(note("body")),
          Test.aroundEach(note("inner before"), note("inner after"))
        ]),
        Test.aroundEach(note("b before"), note("b after"))
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.deepStrictEqual(log, [
        "a before",
        "b before",
        "inner before",
        "body",
        "inner after",
        "b after",
        "a after"
      ])
    })

    yield* Test.test("run for every run of a test, retries included")(function*() {
      const log: Array<string> = []
      const { body } = yield* failingTimes(1)
      const spec = Test.suite([
        Test.beforeEach(Effect.sync(() => log.push("before"))),
        Test.afterEach(Effect.sync(() => log.push("after"))),
        Test.test({ label: "t", retries: 1 })(body)
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.deepStrictEqual(log, ["before", "after", "before", "after"])
    })

    yield* Test.test("see the shared layer of their suite")(function*() {
      const spec = Test.suite({ label: "s", shared: Layer.succeed(Counter, { id: 3 }) })(function*() {
        yield* Test.beforeEach(
          Effect.flatMap(Effect.service(Counter), ({ id }) => id === 3 ? Effect.void : Effect.fail(id))
        )

        yield* Test.test("t")(Effect.void)
      })
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
    })

    yield* Test.test("see the shared layers only, never a layer, which is the tests' alone")(function*() {
      const seen: Array<string> = []
      const see = (what: string) =>
        Effect.map(Effect.serviceOption(Counter), (counter) => seen.push(`${what} ${counter._tag}`))
      const counter = Layer.succeed(Counter, { id: 1 })
      const hooks = (label: string) => [
        Test.aroundAll(see(`${label} beforeAll`), see(`${label} afterAll`)),
        Test.aroundEach(see(`${label} beforeEach`), see(`${label} afterEach`)),
        Test.test("t")(see(`${label} test`))
      ]
      yield* TestExecutor.run(Test.suite({ label: "layer", layer: counter })(hooks("layer")))
      yield* TestExecutor.run(Test.suite({ label: "shared", shared: counter })(hooks("shared")))
      assert.deepStrictEqual(seen, [
        "layer beforeAll None",
        "layer beforeEach None",
        "layer test Some",
        "layer afterEach None",
        "layer afterAll None",
        "shared beforeAll Some",
        "shared beforeEach Some",
        "shared test Some",
        "shared afterEach Some",
        "shared afterAll Some"
      ])
    })

    yield* Test.test("run with what their suite runs with, not the test services of the run")(function*() {
      const seen: Array<string> = []
      const see = Effect.fnUntraced(function*(what: string) {
        seen.push(`${what}: live clock ${(yield* Clock.currentTimeMillis) > 0}`)
        return yield* Console.Console
      })
      let hookConsole: unknown
      let testConsole: unknown
      const spec = Test.suite("s")([
        Test.beforeEach(Effect.map(see("beforeEach"), (console) => void (hookConsole = console))),
        Test.afterEach(Effect.flatMap(see("afterEach"), () => TestClock.adjust("1 second"))),
        Test.test("t")(Effect.map(see("test"), (console) => void (testConsole = console)))
      ])
      const failure = failureOf(yield* resultOf(spec))
      assert.include(Cause.pretty(failure.cause), "TestClock")
      assert.deepStrictEqual(seen, [
        "beforeEach: live clock true",
        "test: live clock false",
        "afterEach: live clock true"
      ])
      assert.notStrictEqual(hookConsole, testConsole)
    })

    yield* Test.test("what a suite runs itself, its hooks included, is recorded on the suite, not on a test")(
      function*() {
        const hookSaw: Array<ReadonlyArray<string>> = []
        const messages = (entries: ReadonlyArray<TestAnnotation.OutputEntry>) => entries.map((entry) => entry.message)
        const spec = Test.suite({ label: "s", shared: Layer.effectDiscard(Effect.logInfo("shared built")) })([
          Test.beforeAll(Effect.logInfo("beforeAll")),
          Test.beforeEach(Effect.logInfo("beforeEach")),
          Test.afterEach(function*() {
            yield* Effect.logInfo("afterEach")
            // the logs of the suite, and what is recorded on it: nothing of the test
            hookSaw.push(messages(yield* TestLogger.entries))
            const recorded = (yield* TestAnnotation.CurrentRecorder).annotations()
            hookSaw.push(messages(TestAnnotation.get(recorded, TestAnnotation.output)))
          }),
          Test.afterAll(Effect.logInfo("afterAll")),
          Test.test("t")(function*() {
            yield* Effect.logInfo("test")
            assert.deepStrictEqual(messages(yield* TestLogger.entries), ["test"])
          })
        ])
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        const outputOf = (event: TestEvent.Event | undefined) =>
          event !== undefined && (event._tag === "TestEnded" || event._tag === "SuiteEnded")
            ? messages(TestAnnotation.get(event.annotations, TestAnnotation.output))
            : undefined
        const test = events.find((event) => event._tag === "TestEnded")
        assert.strictEqual((test as TestEvent.TestEnded).result._tag, "Succeeded")
        assert.deepStrictEqual(outputOf(test), ["test"])
        const ofSuite = ["shared built", "beforeAll", "beforeEach", "afterEach"]
        assert.deepStrictEqual(outputOf(events.find((event) => event._tag === "SuiteEnded")), [...ofSuite, "afterAll"])
        assert.deepStrictEqual(hookSaw, [ofSuite, ofSuite])
      }
    )

    yield* Test.test("an each-hook records on the suite it is in, whatever suite the test is in")(function*() {
      const spec = Test.suite("outer")([
        Test.beforeEach(Effect.logInfo("outer hook")),
        Test.suite("inner")([
          Test.beforeEach(Effect.logInfo("inner hook")),
          Test.test("a")(Effect.void),
          Test.test("b")(Effect.void)
        ])
      ])
      const events = yield* Stream.runCollect(TestExecutor.stream(spec))
      const suites = events.flatMap((event) =>
        event._tag === "SuiteEnded"
          ? [[
            event.labels.join(" › "),
            TestAnnotation.get(event.annotations, TestAnnotation.output).map((entry) => entry.message)
          ]]
          : []
      )
      assert.deepStrictEqual(suites, [
        ["outer › inner", ["inner hook", "inner hook"]],
        ["outer", ["outer hook", "outer hook"]]
      ])
    })

    yield* Test.test("what a failing setup logged is on its suite, and its cause on every test beneath")(function*() {
      const spec = Test.suite("s")([
        Test.beforeAll(Effect.andThen(Effect.logInfo("connecting"), Effect.fail("no database"))),
        Test.test("a")(Effect.void),
        Test.test("b")(Effect.void)
      ])
      const events = yield* Stream.runCollect(TestExecutor.stream(spec))
      const tests = events.flatMap((event) => event._tag === "TestEnded" ? [event] : [])
      assert.deepStrictEqual(tests.map((event) => Cause.squash(failureOf(event.result).cause)), [
        "no database",
        "no database"
      ])
      assert.deepStrictEqual(tests.map((event) => TestAnnotation.get(event.annotations, TestAnnotation.output)), [
        [],
        []
      ])
      const suite = events.find((event) => event._tag === "SuiteEnded") as TestEvent.SuiteEnded
      assert.deepStrictEqual(
        TestAnnotation.get(suite.annotations, TestAnnotation.output).map((entry) => entry.message),
        ["connecting"]
      )
    })

    yield* Test.test("do not see the layer of a test, which only the test sees")(function*() {
      const seen: Array<boolean> = []
      const spec = Test.suite("s")([
        Test.beforeEach(Effect.map(Effect.serviceOption(Counter), (counter) => seen.push(counter._tag === "Some"))),
        Test.test({ label: "t", layer: Layer.succeed(Counter, { id: 3 }) })(
          Effect.map(Effect.serviceOption(Counter), (counter) => seen.push(counter._tag === "Some"))
        )
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.deepStrictEqual(seen, [false, true])
    })
  })

  yield* Test.suite("layers")(function*() {
    yield* Test.test("a suite's shared layer is built once, for every run of every test beneath")(function*() {
      const { counted, seen, spec } = yield* countedSuite("shared")
      assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
      assert.deepStrictEqual(seen, [1, 1, 1])
      assert.strictEqual(yield* Ref.get(counted), 1)
    })

    for (const on of ["suite", "tests"] as const) {
      yield* Test.test(`a layer on ${on} is built for every run of every test`)(function*() {
        const { counted, seen, spec } = yield* countedSuite(on)
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.deepStrictEqual(seen, [1, 2, 3])
        assert.strictEqual(yield* Ref.get(counted), 3)
      })
    }

    yield* Test.test("a shared layer is built with the live services, a layer with the run's test services")(
      function*() {
        const now = Layer.effect(Counter, Effect.map(Clock.currentTimeMillis, (id) => ({ id })))
        const live = Effect.flatMap(Effect.service(Counter), ({ id }) => id > 0 ? Effect.void : Effect.fail(id))
        const not = Effect.flatMap(Effect.service(Counter), ({ id }) => id === 0 ? Effect.void : Effect.fail(id))
        const spec = Test.suite("s")([
          Test.suite({ label: "shared", shared: now })([Test.test("t")(live)]),
          Test.suite({ label: "a suite's", layer: now })([Test.test("t")(not)]),
          Test.test({ label: "a test's", layer: now })(not)
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
      }
    )

    yield* Test.test("a fiber a suite's layer forks sleeps on the clock of the test")(function*() {
      const ticking = Layer.effect(
        Counter,
        Effect.gen(function*() {
          const counter = { id: 0 }
          yield* Effect.forkScoped(
            Effect.forever(Effect.andThen(Effect.sleep("1 minute"), Effect.sync(() => counter.id++)))
          )
          return counter
        })
      )
      const ticks = (minutes: number) =>
        Test.test(`${minutes}`)(function*() {
          yield* TestClock.adjust(Duration.minutes(minutes))
          assert.strictEqual((yield* Counter).id, minutes)
        })
      const spec = Test.suite({ label: "s", layer: ticking })([ticks(3), ticks(1)])
      assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
    })

    yield* Test.test("a layer a shared layer above built is that instance wherever it is built again beneath")(
      function*() {
        class Db extends Context.Service<Db, { readonly id: number }>()("Db") {}
        class Repo extends Context.Service<Repo, { readonly id: number; readonly db: number }>()("Repo") {}
        let dbs = 0
        let repos = 0
        const db = Layer.sync(Db, () => ({ id: ++dbs }))
        const repo = Layer.effect(Repo, Effect.map(Effect.service(Db), (db) => ({ id: ++repos, db: db.id })))
        // as an application has it: the repository with its database
        const live = Layer.provideMerge(repo, db)
        const seen: Array<string> = []
        const see = Effect.fnUntraced(function*(what: string) {
          seen.push(`${what}: repo ${(yield* Repo).id} on db ${(yield* Repo).db}, db ${(yield* Db).id}`)
        })
        const spec = Test.suite({ label: "s", shared: db })([
          Test.suite({ label: "a suite's layer", layer: live })([Test.test("a")(see("a")), Test.test("b")(see("b"))]),
          Test.test({ label: "a test's layer", layer: live })(see("c")),
          Test.suite({ label: "a shared layer beneath", shared: live })([Test.test("d")(see("d"))]),
          Test.test("built by the test")(Effect.provide(see("e"), live)),
          Test.test({ label: "fresh", layer: Layer.fresh(live) })(see("f"))
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 6)
        assert.deepStrictEqual(seen, [
          "a: repo 1 on db 1, db 1",
          "b: repo 2 on db 1, db 1",
          "c: repo 3 on db 1, db 1",
          "d: repo 4 on db 1, db 1",
          "e: repo 5 on db 1, db 1",
          "f: repo 6 on db 2, db 2"
        ])
      }
    )

    yield* Test.test(
      "a layer a layer above it built in its run is that instance too, and no other run's, as nested provides"
    )(
      function*() {
        class Payments extends Context.Service<Payments, { readonly id: number }>()("Payments") {}
        class Db extends Context.Service<Db, { readonly id: number }>()("Db") {}
        class Orders extends Context.Service<Orders, { readonly payments: number; readonly db: number }>()("Orders") {}
        let fakes = 0
        let dbs = 0
        const fake = Layer.sync(Payments, () => ({ id: ++fakes }))
        const db = Layer.sync(Db, () => ({ id: ++dbs }))
        const orders = Layer.effect(
          Orders,
          Effect.gen(function*() {
            return { payments: (yield* Payments).id, db: (yield* Db).id }
          })
        )
        // as an application has it: orders with their payments and database
        const app = Layer.provideMerge(orders, Layer.merge(fake, db))
        const seen: Array<string> = []
        const see = Effect.fnUntraced(function*(what: string) {
          const orders = yield* Orders
          seen.push(
            `${what}: orders on payments ${orders.payments} and db ${orders.db}, payments ${(yield* Payments).id}`
          )
        })
        // payments for every run, and beneath them one database for a suite
        const spec = Test.suite({ label: "s", layer: fake })([
          Test.suite({ label: "db", shared: db })([
            Test.test({ label: "a test's layer", layer: app })(see("a")),
            Test.test("built by the test")(Effect.provide(see("b"), app)),
            Test.test({ label: "fresh", layer: Layer.fresh(app) })(see("c"))
          ])
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
        assert.deepStrictEqual(seen, [
          "a: orders on payments 1 and db 1, payments 1",
          "b: orders on payments 2 and db 1, payments 2",
          "c: orders on payments 4 and db 2, payments 4"
        ])
      }
    )

    yield* Test.test("the same layer given again beneath is the instance above, unless it is fresh")(function*() {
      class Db extends Context.Service<Db, { readonly name: string }>()("Db") {}
      class Repo extends Context.Service<Repo, { readonly db: string }>()("Repo") {}
      const db = (name: string) => Layer.succeed(Db, { name })
      const repo = Layer.effect(Repo, Effect.map(Effect.service(Db), ({ name }) => ({ db: name })))
      const seen: Array<string> = []
      const see = (what: string) => Effect.map(Effect.service(Repo), (repo) => seen.push(`${what}: ${repo.db}`))
      const spec = Test.suite({ label: "sqlite", layer: Layer.provideMerge(repo, db("sqlite")) })([
        Test.test("a")(see("a")),
        Test.suite({ label: "again", layer: Layer.provideMerge(repo, db("postgres")) })([Test.test("b")(see("b"))]),
        Test.suite({ label: "fresh", layer: Layer.provideMerge(Layer.fresh(repo), db("postgres")) })([
          Test.test("c")(see("c"))
        ])
      ])
      assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
      assert.deepStrictEqual(seen, ["a: sqlite", "b: sqlite", "c: postgres"])
    })

    yield* Test.test("a suite's shared layer that fails to build fails every test beneath")(function*() {
      const spec = Test.suite({ label: "s", shared: Layer.effect(Counter, Effect.fail("no counter")) })([
        Test.test("a")(Effect.service(Counter)),
        Test.test("b")(Effect.service(Counter))
      ])
      const summary = yield* TestExecutor.run(spec)
      assert.strictEqual(summary.failed, 2)
    })

    yield* Test.test("a suite's layer that fails to build fails that run, after its beforeEach hooks")(function*() {
      let built = 0
      let hooked = 0
      const flaky = Layer.effect(
        Counter,
        Effect.suspend(() => ++built === 1 ? Effect.fail("no counter") : Effect.succeed({ id: built }))
      )
      const spec = Test.suite({ label: "s", layer: flaky })([
        Test.beforeEach(Effect.sync(() => hooked++)),
        Test.test({ label: "t", retries: 1 })(Effect.service(Counter))
      ])
      const ended = yield* endedOf(spec)
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.retried), 1)
      assert.strictEqual(hooked, 2)
    })

    yield* Test.test(
      "the layers of a run are built after its beforeEach hooks, and released before its afterEach hooks"
    )(
      function*() {
        const log: Array<string> = []
        const note = (entry: string) => Effect.sync(() => void log.push(entry))
        const scoped = (name: string) =>
          Layer.effectDiscard(Effect.acquireRelease(note(`${name} built`), () => note(`${name} released`)))
        const spec = Test.suite({ label: "outer", shared: scoped("shared"), layer: scoped("outer") })([
          Test.aroundEach(note("outer before"), note("outer after")),
          Test.suite({ label: "inner", layer: scoped("inner") })([
            Test.aroundEach(note("inner before"), note("inner after")),
            Test.test({ label: "t", layer: scoped("own") })(note("body"))
          ])
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 1)
        assert.deepStrictEqual(log, [
          "shared built",
          "outer before",
          "inner before",
          "outer built",
          "inner built",
          "own built",
          "body",
          "own released",
          "inner released",
          "outer released",
          "inner after",
          "outer after",
          "shared released"
        ])
      }
    )

    yield* Test.test("a suite's layer is built with its shared layer, a shared layer never with a layer")(
      function*() {
        class Db extends Context.Service<Db, { readonly name: string }>()("Db") {}
        const seen: Array<string> = []
        const db = Layer.succeed(Db, { name: "db" })
        const sees = (what: string) =>
          Layer.effectDiscard(
            Effect.map(Effect.serviceOption(Db), (found) => seen.push(`${what}: ${found._tag}`))
          )
        yield* TestExecutor.run(
          Test.suite({ label: "s", shared: db, layer: sees("layer on shared") })([Test.test("t")(Effect.void)])
        )
        yield* TestExecutor.run(
          Test.suite({ label: "s", layer: db })([
            Test.suite({ label: "inner", shared: sees("shared under layer") })([Test.test("t")(Effect.void)])
          ])
        )
        assert.deepStrictEqual(seen, ["layer on shared: Some", "shared under layer: None"])
      }
    )

    yield* Test.test("a shared layer of a suite beneath is built with the shared layers above, once")(function*() {
      class Db extends Context.Service<Db, { readonly name: string }>()("Db") {}
      let built = 0
      const seen: Array<string> = []
      const client = Layer.effect(Counter, Effect.map(Effect.service(Db), () => ({ id: ++built })))
      const read = Effect.gen(function*() {
        seen.push(`${(yield* Db).name} ${(yield* Counter).id}`)
      })
      const spec = Test.suite({ label: "container", shared: Layer.succeed(Db, { name: "pg" }) })([
        Test.suite({ label: "one", shared: client })([Test.test("a")(read), Test.test("b")(read)]),
        Test.suite({ label: "two", shared: client })([Test.test("c")(read)])
      ])
      assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
      assert.deepStrictEqual(seen, ["pg 1", "pg 1", "pg 2"])
    })

    yield* Test.test("a test's layer that fails to build fails the test")(function*() {
      const spec = Test.test({ label: "t", layer: Layer.effect(Counter, Effect.fail("no counter")) })(
        Effect.service(Counter)
      )
      assert.strictEqual(Cause.squash(failureOf(yield* resultOf(spec)).cause), "no counter")
    })

    yield* Test.test("the nearest layer that provides a service wins")(function*() {
      const counter = (id: number) => Layer.succeed(Counter, { id })
      const expect = (expected: number) =>
        Effect.flatMap(Effect.service(Counter), ({ id }) => id === expected ? Effect.void : Effect.fail(id))
      const spec = Test.suite({ label: "outer", layer: counter(1) })([
        Test.test("the outer suite's")(expect(1)),
        Test.suite({ label: "inner", layer: counter(2) })([
          Test.test("the inner suite's")(expect(2)),
          Test.test({ label: "the test's", layer: counter(3) })(expect(3))
        ])
      ])
      assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
    })

    yield* Test.test("the nearest wins whether it is shared or not, a suite's layer over its shared layer")(
      function*() {
        const counter = (id: number) => Layer.succeed(Counter, { id })
        const expect = (expected: number) =>
          Effect.flatMap(Effect.service(Counter), ({ id }) => id === expected ? Effect.void : Effect.fail(id))
        const spec = Test.suite({ label: "outer", shared: counter(1), layer: counter(2) })([
          Test.beforeAll(expect(1)),
          Test.test("the layer over the shared layer")(expect(2)),
          Test.suite({ label: "inner", shared: counter(3) })([
            Test.test("a shared layer beneath over a layer above")(expect(3))
          ])
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
      }
    )

    yield* Test.test("a layer is built with the layers above it, never one further down")(function*() {
      class Db extends Context.Service<Db, { readonly name: string }>()("Db") {}
      class Repo extends Context.Service<Repo, { readonly db: string }>()("Repo") {}
      const db = (name: string) => Layer.succeed(Db, { name })
      const repo = Layer.effect(Repo, Effect.map(Effect.service(Db), ({ name }) => ({ db: name })))
      const seen: Array<string> = []
      const report = Effect.fnUntraced(function*(label: string) {
        seen.push(`${label}: repo on ${(yield* Repo).db}, db ${(yield* Db).name}`)
      })
      const spec = Test.suite({ label: "sqlite", layer: db("sqlite") })([
        Test.suite({ label: "repo", layer: repo })([
          Test.test("a")(report("a")),
          Test.suite({ label: "pg", layer: db("postgres") })([
            Test.test("b")(report("b")),
            // given again as it is, it would be the repository built above
            Test.test({ label: "c", layer: Layer.fresh(repo) })(report("c"))
          ])
        ])
      ])
      assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
      assert.deepStrictEqual(seen, [
        "a: repo on sqlite, db sqlite",
        "b: repo on sqlite, db postgres",
        "c: repo on postgres, db postgres"
      ])
    })

    yield* Test.test("a test's layer can use the layers above it")(function*() {
      const doubled = Layer.effect(Counter, Effect.map(Effect.service(Counter), ({ id }) => ({ id: id * 2 })))
      const spec = Test.suite({ label: "s", layer: Layer.succeed(Counter, { id: 3 }) })([
        Test.test({ label: "t", layer: doubled })(
          Effect.flatMap(Effect.service(Counter), ({ id }) => id === 6 ? Effect.void : Effect.fail(id))
        )
      ])
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
    })
  })

  yield* Test.suite("blocks")(function*() {
    yield* Test.test("builds the same tree, ids, labels and annotations as the list form")(function*() {
      const list = yield* shapeOf(asList)
      const block = yield* shapeOf(asBlock)
      assert.deepStrictEqual(block, list)
      assert.deepStrictEqual(Inspectable.toJson(asBlock), Inspectable.toJson(asList))
      assert.deepStrictEqual(block.ended.map(({ id, labels }) => [id, labels.join(" › ")]), [
        ["0", "math › adds"],
        ["1", "math › doubles 1"],
        ["2", "math › doubles 2"],
        ["3", "math › doubles 3"],
        ["4/0", "math › division › by zero"],
        ["5", "math › commutes"],
        ["6", "math › existing"]
      ])
    })

    yield* Test.test("runs the block once, when the suite is built")(function*() {
      let runs = 0
      const spec = Test.suite("s")(function*() {
        runs++

        yield* Test.test("a")(Effect.void)
      })
      assert.strictEqual(runs, 1)
      yield* runOf(spec)
      yield* runOf(spec)
      assert.strictEqual(runs, 1)
    })

    yield* Test.test("keeps the services the specs it yields need, for the suite to be provided with")(function*() {
      const read = (label: string) =>
        Test.test(label)(function*() {
          assert.strictEqual((yield* Counter).id, 1)
        })
      const spec = Test.suite("s")(function*() {
        yield* read("a")

        yield* Test.suite("nested")(function*() {
          yield* read("b")
        })
      })
      const { ended } = yield* runOf(Test.suite({ layer: Layer.succeed(Counter, { id: 1 }) })([spec]))
      assert.deepStrictEqual(ended.map((event) => event.result._tag), ["Succeeded", "Succeeded"])
    })

    yield* Test.test("throws when a block yields something other than a spec or a hook")(function*() {
      assert.throws(
        () =>
          Test.suite("s")(function*() {
            yield* Effect.void
          } as any),
        /a suite holds specs and hooks only/
      )
    })
  })

  yield* Test.suite("hooks yielded in a block")(function*() {
    yield* Test.test("apply to the whole suite, wherever they are yielded, in the order given")(function*() {
      const log: Array<string> = []
      const note = (entry: string) => Effect.sync(() => log.push(entry))
      yield* runOf(
        Test.suite("s")(function*() {
          yield* Test.beforeEach(note("first"))

          yield* Test.test("a")(note("a"))

          yield* Test.test("b")(note("b"))

          yield* Test.beforeEach(note("second"))
        })
      )
      assert.deepStrictEqual(log, ["first", "second", "a", "first", "second", "b"])
    })
  })

  yield* Test.suite("Test.root")(function*() {
    yield* Test.test("makes the root suite of a file: what it holds, with no label, at ids from 0")(function*() {
      const specs = Test.root(function*() {
        yield* Test.test("a")(Effect.void)

        yield* Test.suite("s")(function*() {
          yield* Test.test("b")(Effect.void)
        })
      })
      assert.isTrue(Test.isRoot(specs))
      const { ended } = yield* runOf(specs)
      assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels]), [["0", ["a"]], ["1/0", ["s", "b"]]])
    })

    yield* Test.test("takes a label and options, as a suite, which apply to every spec of the file")(function*() {
      const { ended } = yield* runOf(
        Test.root({ label: "file", tags: ["file"] })([Test.test("a")(Effect.void)])
      )
      assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels]), [["0", ["file", "a"]]])
      assert.deepStrictEqual(TestAnnotation.get(ended[0].annotations, TestAnnotation.tagged), ["file"])
    })

    yield* Test.test("a suite is not a root")(function*() {
      assert.isFalse(Test.isRoot(Test.suite([Test.test("a")(Effect.void)])))
    })

    yield* Test.test("throws when its block yields something other than a spec or a hook")(function*() {
      assert.throws(
        () =>
          Test.root(
            function*() {
              yield* Effect.void
            } as any
          ),
        /Test.root: a suite holds specs and hooks only/
      )
    })
  })
})
