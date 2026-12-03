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
  TestConsole,
  type TestEvent,
  TestExecutor,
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
// `Counter` that numbers the instances of its layer, given as `options`
const countedSuite = Effect.fnUntraced(function*(
  options: (layer: Layer.Layer<Counter>) => Test.Options<Layer.Layer<Counter>, Layer.Layer<Counter>>
) {
  const counted = yield* Ref.make(0)
  const layer = Layer.effect(Counter, Effect.map(Ref.updateAndGet(counted, (n) => n + 1), (id) => ({ id })))
  const seen: Array<number> = []
  const { body } = yield* failingTimes(1)
  const read = Effect.map(Effect.service(Counter), ({ id }) => seen.push(id))
  const spec: Test.Spec<never> = Test.suite({ label: "s", ...options(layer) })([
    Test.test({ label: "a", retries: 1 })(Effect.andThen(read, body)),
    Test.test("b")(read)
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

export default Test.register(function*() {
  yield* Test.suite("Test")(function*() {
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
        const spec = Test.suite({ label: "s", local: Layer.succeed(Counter, { id: 1 }) })([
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
          Test.test({ label: "t", timeout: "1 second", local: TestServices.live })(Effect.sleep(30))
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
        const spec = Test.test({ label: "flaky", retries: 1, local: counted })(body)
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
            local: Layer.effectDiscard(Effect.sync(() => ran.push("layer"))),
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
      yield* Test.test("checks what each test left behind, with its services, and fails it")(function*() {
        const wrote = Effect.flatMap(
          TestConsole.logLines,
          (lines) => lines.length === 1 ? Effect.void : Effect.fail(`wrote ${lines.length} lines`)
        )
        const results = yield* Effect.forEach(
          [Effect.asVoid(Console.log("one")), Effect.void],
          (body) =>
            Effect.map(
              endedOf(Test.suite([Test.afterEach(wrote), Test.test("t")(body)])),
              (ended) => ended.result._tag
            )
        )
        assert.deepStrictEqual(results, ["Succeeded", "Failed"])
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

      yield* Test.test("do not see a local layer, which only the test sees")(function*() {
        const seen: Array<boolean> = []
        const spec = Test.suite({ label: "s", local: Layer.succeed(Counter, { id: 3 }) })([
          Test.beforeEach(Effect.map(Effect.serviceOption(Counter), (counter) => seen.push(counter._tag === "Some"))),
          Test.test("t")(Effect.map(Effect.serviceOption(Counter), (counter) => seen.push(counter._tag === "Some")))
        ])
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
        assert.deepStrictEqual(seen, [false, true])
      })
    })

    yield* Test.suite("layers")(function*() {
      yield* Test.test("a local layer is built for each run of each test")(function*() {
        const { counted, seen, spec } = yield* countedSuite((layer) => ({ local: layer }))
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.deepStrictEqual(seen, [1, 2, 3])
        assert.strictEqual(yield* Ref.get(counted), 3)
      })

      yield* Test.test("a shared layer is built once, for every run of every test beneath")(function*() {
        const { counted, seen, spec } = yield* countedSuite((layer) => ({ shared: layer }))
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.deepStrictEqual(seen, [1, 1, 1])
        assert.strictEqual(yield* Ref.get(counted), 1)
      })

      yield* Test.test("a shared layer of a test is shared by its runs only")(function*() {
        const counted = yield* Ref.make(0)
        const layer = Layer.effect(Counter, Effect.map(Ref.updateAndGet(counted, (n) => n + 1), (id) => ({ id })))
        const seen: Array<number> = []
        const { body } = yield* failingTimes(1)
        const read = Effect.map(Effect.service(Counter), ({ id }) => seen.push(id))
        const spec = Test.suite("s")([
          Test.test({ label: "a", shared: layer, retries: 1 })(Effect.andThen(read, body)),
          Test.test({ label: "b", shared: layer })(read)
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.deepStrictEqual(seen, [1, 1, 2])
      })

      yield* Test.test("a shared layer is built with the live services")(function*() {
        const now = Layer.effect(Counter, Effect.map(Clock.currentTimeMillis, (id) => ({ id })))
        const spec = Test.test({ label: "t", shared: now })(
          Effect.flatMap(Effect.service(Counter), ({ id }) => id > 0 ? Effect.void : Effect.fail(id))
        )
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      })

      yield* Test.test("a shared layer that fails to build fails every test beneath")(function*() {
        const spec = Test.suite({ label: "s", shared: Layer.effect(Counter, Effect.fail("no counter")) })([
          Test.test("a")(Effect.service(Counter)),
          Test.test("b")(Effect.service(Counter))
        ])
        const summary = yield* TestExecutor.run(spec)
        assert.strictEqual(summary.failed, 2)
      })

      yield* Test.test("a layer that fails to build fails the test")(function*() {
        const spec = Test.test({ label: "t", local: Layer.effect(Counter, Effect.fail("no counter")) })(
          Effect.service(Counter)
        )
        assert.strictEqual(Cause.squash(failureOf(yield* resultOf(spec)).cause), "no counter")
      })

      yield* Test.test("layers stack in two tracks, the nearest winning in each, and locals over shared ones")(
        function*() {
          const counter = (id: number) => Layer.succeed(Counter, { id })
          const expect = (expected: number) =>
            Effect.flatMap(Effect.service(Counter), ({ id }) => id === expected ? Effect.void : Effect.fail(id))
          const spec = Test.suite({ label: "outer", shared: counter(1) })([
            Test.suite({ label: "inner", shared: counter(2) })([
              Test.test("the nearest shared")(expect(2)),
              Test.beforeEach(expect(2)),
              Test.test({ label: "a local over the shared beside it", local: counter(3) })(expect(3))
            ]),
            Test.suite({ label: "with a local", local: counter(4) })([
              Test.suite({ label: "inner", shared: counter(5) })([
                Test.test("an outer local over an inner shared")(expect(4)),
                Test.beforeEach(expect(5))
              ])
            ])
          ])
          assert.strictEqual((yield* TestExecutor.run(spec)).passed, 3)
        }
      )

      yield* Test.test("a local layer is built with the layers at its node and above, never one further down")(
        function*() {
          class Db extends Context.Service<Db, { readonly name: string }>()("Db") {}
          class Repo extends Context.Service<Repo, { readonly db: string }>()("Repo") {}
          const db = (name: string) => Layer.succeed(Db, { name })
          const repo = Layer.effect(Repo, Effect.map(Effect.service(Db), ({ name }) => ({ db: name })))
          const seen: Array<string> = []
          const read = (label: string) =>
            Test.test(label)(function*() {
              seen.push(`${label}: repo on ${(yield* Repo).db}, db ${(yield* Db).name}`)
            })
          const spec = Test.suite({ label: "repo", shared: db("sqlite"), local: repo })([
            read("a"),
            Test.suite({ label: "pg", shared: db("postgres") })([read("b")])
          ])
          assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
          assert.deepStrictEqual(seen, ["a: repo on sqlite, db sqlite", "b: repo on sqlite, db postgres"])
        }
      )

      yield* Test.test("a local layer can use the layers above it and the shared layer beside it")(function*() {
        const doubled = Layer.effect(Counter, Effect.map(Effect.service(Counter), ({ id }) => ({ id: id * 2 })))
        const expect = (expected: number) =>
          Effect.flatMap(Effect.service(Counter), ({ id }) => id === expected ? Effect.void : Effect.fail(id))
        const spec = Test.suite("s")([
          Test.suite({ local: Layer.succeed(Counter, { id: 3 }) })([
            Test.test({ label: "above", local: doubled })(expect(6))
          ]),
          Test.test({ label: "beside", shared: Layer.succeed(Counter, { id: 4 }), local: doubled })(expect(8))
        ])
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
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
        const { ended } = yield* runOf(Test.suite({ local: Layer.succeed(Counter, { id: 1 }) })([spec]))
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

    yield* Test.suite("Test.register")(function*() {
      yield* Test.test("makes the specs of a file: what it yields, with no label, at ids from 0")(function*() {
        const specs = Test.register(function*() {
          yield* Test.test("a")(Effect.void)

          yield* Test.suite("s")(function*() {
            yield* Test.test("b")(Effect.void)
          })
        })
        assert.isTrue(Test.isRegistered(specs))
        const { ended } = yield* runOf(specs)
        assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels]), [["0", ["a"]], ["1/0", ["s", "b"]]])
      })

      yield* Test.test("register's options apply to every spec of the file")(function*() {
        const { ended } = yield* runOf(
          Test.register({ tags: ["file"] })(function*() {
            yield* Test.test("a")(Effect.void)
          })
        )
        assert.deepStrictEqual(TestAnnotation.get(ended[0].annotations, TestAnnotation.tagged), ["file"])
      })

      yield* Test.test("a suite is not registered")(function*() {
        assert.isFalse(Test.isRegistered(Test.suite([Test.test("a")(Effect.void)])))
      })

      yield* Test.test("throws when its block yields something other than a spec or a hook")(function*() {
        assert.throws(
          () =>
            Test.register(
              function*() {
                yield* Effect.void
              } as any
            ),
          /Test.register: a suite holds specs and hooks only/
        )
      })
    })
  })
})
