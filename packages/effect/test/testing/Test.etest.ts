import { assert } from "@effect/vitest"

import { Cause, Clock, Console, Context, Deferred, Duration, Effect, Exit, Layer, Ref, Stream } from "effect"

import {
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  type TestEvent,
  TestExecutor,
  type TestResult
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

// Runs a spec of one test with the executor, and returns its result as an Exit
const runCase = (spec: Test.Spec<never>) =>
  Effect.map(
    endedOf(spec),
    ({ result }): Exit.Exit<TestResult.Success, TestResult.Failure> =>
      result._tag === "Failed" ? Exit.fail(result) : Exit.succeed(result)
  )

// The tree a run of `spec` discovers before anything runs
const discoveredOf = (spec: Test.Spec<never>) =>
  Effect.map(
    Stream.runCollect(Stream.take(TestExecutor.stream(spec), 1)),
    (events) => (events[0] as TestEvent.Discovered).root
  )

const failureOf = (exit: Exit.Exit<TestResult.Success, TestResult.Failure>): TestResult.Failure => {
  assert.isTrue(Exit.isFailure(exit))
  const failure = Cause.findErrorOption((exit as Exit.Failure<unknown, TestResult.Failure>).cause)
  assert.isTrue(failure._tag === "Some")
  return (failure as {
    readonly value: TestResult.Failure
  }).value
}

const successOf = (exit: Exit.Exit<TestResult.Success, TestResult.Failure>): TestResult.Success => {
  assert.isTrue(Exit.isSuccess(exit), Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "")
  return (exit as Exit.Success<TestResult.Success>).value
}

// A body that fails its first `failures` runs, then passes
const failingTimes = Effect.fnUntraced(function*(failures: number) {
  const runs = yield* Ref.make(0)
  const body = Effect.flatMap(Ref.updateAndGet(runs, (n) => n + 1), (n) => n <= failures ? Effect.fail(n) : Effect.void)
  return { runs, body }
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

      yield* Test.test("aspects configure the spec they are piped onto, and nothing beneath")(function*() {
        const spec = Test.suite("s")([Test.test("a")(Effect.void)]).pipe(
          Test.timeout("1 second"),
          Test.retries(1),
          Test.failing(),
          Test.tag("slow"),
          Test.concurrent(4)
        )
        assert.strictEqual(spec._tag, "Suite")
        assert.deepStrictEqual(spec.config.settings, { timeout: Duration.seconds(1), retries: 1 })
        assert.isTrue(spec.config.failing)
        assert.deepStrictEqual(spec.config.tags, ["slow"])
        assert.strictEqual(spec.config.concurrency, 4)
        assert.deepStrictEqual((spec as Test.Suite).children[0].config.settings, {})
      })

      yield* Test.test("options configure a spec as aspects do")(function*() {
        const options = Test.test({ label: "t", timeout: "1 second", retries: 2, tags: ["db"] })(Effect.void)
        const piped = Test.test("t")(Effect.void).pipe(Test.timeout("1 second"), Test.retries(2), Test.tag("db"))
        assert.deepStrictEqual(options.config.settings, piped.config.settings)
        assert.deepStrictEqual(options.config.tags, piped.config.tags)
      })

      yield* Test.test("the same setting given twice to one spec: the last wins")(function*() {
        const spec = Test.test("t")(Effect.void).pipe(Test.timeout(10), Test.timeout("1 hour"))
        assert.deepStrictEqual(spec.config.settings, { timeout: Duration.hours(1) })
      })

      yield* Test.test("tags add up on every test beneath, the outermost first")(function*() {
        const spec = Test.suite("s")([Test.test("a")(Effect.void).pipe(Test.tag("unit"))]).pipe(Test.tag("db"))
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
          assert.strictEqual(successOf(yield* runCase(spec))._tag, "Succeeded")
        })
      }

      for (const [label, spec, expected] of failing) {
        yield* Test.test(`fails holding the cause for ${label}`)(function*() {
          const failure = failureOf(yield* runCase(spec))
          assert.strictEqual(failure._tag, "Failed")
          assert.strictEqual(Cause.squash(failure.cause), expected)
        })
      }

      yield* Test.test("a body interrupting itself fails the test")(function*() {
        assert.isTrue(Cause.hasInterruptsOnly(failureOf(yield* runCase(Test.test("self")(Effect.interrupt))).cause))
      })

      yield* Test.test("fibers the body forked are interrupted when the run ends")(function*() {
        const interrupted = yield* Ref.make(false)
        const started = yield* Deferred.make<void>()
        const exit = yield* runCase(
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
        assert.strictEqual(successOf(exit)._tag, "Succeeded")
        assert.isTrue(yield* Ref.get(interrupted))
      })
    })

    yield* Test.suite("timeout")(function*() {
      yield* Test.test("fails the run in real time under a TestClock with a TimeoutError")(function*() {
        const { result } = yield* endedOf(Test.test("slow")(Effect.never).pipe(Test.timeout(10)))
        assert.isTrue(Cause.isTimeoutError(Cause.squash((result as TestResult.Failure).cause)))
      })

      yield* Test.test("returns without waiting for a body that cannot be interrupted")(function*() {
        const { result } = yield* endedOf(
          Test.test("stuck")(Effect.uninterruptible(Effect.never)).pipe(Test.timeout(10))
        )
        assert.isTrue(Cause.isTimeoutError(Cause.squash((result as TestResult.Failure).cause)))
      })

      yield* Test.test("the timeout nearest to the test wins")(function*() {
        // sleeps on the live clock, as timeouts run on it
        const raised = Test.suite("s")([
          Test.test("t")(Effect.sleep(30)).pipe(Test.timeout("1 second"), Test.live)
        ]).pipe(Test.timeout(5))
        const lowered = Test.suite("s")([Test.test("t")(Effect.never).pipe(Test.timeout(5))]).pipe(
          Test.timeout("1 hour")
        )
        assert.strictEqual((yield* endedOf(raised)).result._tag, "Succeeded")
        assert.strictEqual((yield* endedOf(lowered)).result._tag, "Failed")
      })
    })

    yield* Test.suite("retries and repeats")(function*() {
      yield* Test.test("retries a failing test and counts the retries")(function*() {
        const { body, runs } = yield* failingTimes(2)
        const { annotations, result } = yield* endedOf(Test.test("flaky")(body).pipe(Test.retries(2)))
        assert.strictEqual(result._tag, "Succeeded")
        assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.retried), 2)
        assert.strictEqual(yield* Ref.get(runs), 3)
      })

      yield* Test.test("fails once the retries are used up")(function*() {
        const { body, runs } = yield* failingTimes(2)
        const { annotations, result } = yield* endedOf(Test.test("flaky")(body).pipe(Test.retries(1)))
        assert.strictEqual(result._tag, "Failed")
        assert.strictEqual(Cause.squash((result as TestResult.Failure).cause), 2)
        assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.retried), 1)
        assert.strictEqual(yield* Ref.get(runs), 2)
      })

      yield* Test.test("repeats a passing test and counts the extra runs")(function*() {
        const runs = yield* Ref.make(0)
        const { annotations, result } = yield* endedOf(
          Test.test("stable")(Ref.update(runs, (n) => n + 1)).pipe(Test.repeats(3))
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
        const { result } = yield* endedOf(Test.test("unstable")(body).pipe(Test.repeats(5)))
        assert.strictEqual(result._tag, "Failed")
        assert.strictEqual(Cause.squash((result as TestResult.Failure).cause), "second")
        assert.strictEqual(yield* Ref.get(runs), 2)
      })

      yield* Test.test("the settings nearest to the test win")(function*() {
        const spec = Test.suite("s")([Test.test("t")(Effect.void).pipe(Test.retries(1), Test.repeats(2))]).pipe(
          Test.retries(5),
          Test.repeats(7),
          Test.timeout("1 second")
        )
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
        const spec = Test.test("flaky")(function*() {
          log.push(`starts at ${yield* Clock.currentTimeMillis}`)
          yield* Effect.addFinalizer(() => Effect.sync(() => log.push("closes")))
          yield* TestClock.adjust("1 hour")
          yield* body
        }).pipe(Test.retries(1))
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
        assert.deepStrictEqual(log, ["starts at 0", "closes", "starts at 0", "closes"])
      })

      yield* Test.test("what provide gives a test is built again for each run, wherever retries is placed")(
        function*() {
          for (const place of ["inside", "outside"] as const) {
            let built = 0
            const counted = Layer.effectDiscard(Effect.sync(() => built++))
            const { body } = yield* failingTimes(1)
            const flaky = Test.test("flaky")(body)
            const spec = place === "inside"
              ? flaky.pipe(Test.retries(1), Test.provide(counted))
              : flaky.pipe(Test.provide(counted), Test.retries(1))
            assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
            assert.strictEqual(built, 2, place)
          }
        }
      )
    })

    yield* Test.suite("failing")(function*() {
      const cases: ReadonlyArray<readonly [string, Test.Spec<never>, boolean]> = [
        ["an expected failure passes", Test.test("t")(Effect.fail("nope")).pipe(Test.failing()), true],
        ["an unexpected success fails", Test.test("t")(Effect.void).pipe(Test.failing()), false],
        [
          "failing(false) on a test turns off its suite's",
          Test.suite("s")([Test.test("t")(Effect.void).pipe(Test.failing(false))]).pipe(Test.failing()),
          true
        ],
        [
          "a timeout is an expected failure",
          Test.test("t")(Effect.never).pipe(Test.timeout(10), Test.failing()),
          true
        ],
        [
          "a timeout set around it is an expected failure too",
          Test.test("t")(Effect.never).pipe(Test.failing(), Test.timeout(10)),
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
          successOf(yield* runCase(Test.test("t")(Effect.void).pipe(Test.ignore, Test.failing())))._tag,
          "Ignored"
        )
      })
    })

    yield* Test.suite("ignore")(function*() {
      yield* Test.test("an ignored test reports Ignored without running")(function*() {
        const ran = yield* Ref.make(false)
        const exit = yield* runCase(Test.test("t")(Ref.set(ran, true)).pipe(Test.ignore))
        assert.strictEqual(successOf(exit)._tag, "Ignored")
        assert.isFalse(yield* Ref.get(ran))
      })

      yield* Test.test("runs none of the hooks and layers of an ignored test")(function*() {
        const ran: Array<string> = []
        const spec = Test.test("t")(Effect.void).pipe(
          Test.beforeEach(Effect.sync(() => ran.push("hook"))),
          Test.provide(Layer.effectDiscard(Effect.sync(() => ran.push("layer")))),
          Test.ignore
        )
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Ignored")
        assert.deepStrictEqual(ran, [])
      })
    })

    yield* Test.suite("eventually")(function*() {
      yield* Test.test("runs a test until it passes, counting its retries")(function*() {
        const { body, runs } = yield* failingTimes(5)
        const ended = yield* endedOf(Test.test("t")(body).pipe(Test.eventually))
        assert.strictEqual(ended.result._tag, "Succeeded")
        assert.strictEqual(yield* Ref.get(runs), 6)
        assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.retried), 5)
      })
    })

    yield* Test.suite("when")(function*() {
      yield* Test.test("a boolean runs or ignores the tests beneath")(function*() {
        const ran = yield* Ref.make(0)
        const spec = (holds: boolean) => Test.test("t")(Ref.update(ran, (n) => n + 1)).pipe(Test.when(holds))
        assert.strictEqual(successOf(yield* runCase(spec(true)))._tag, "Succeeded")
        assert.strictEqual((yield* endedOf(spec(false))).result._tag, "Ignored")
        assert.strictEqual(yield* Ref.get(ran), 1)
      })

      yield* Test.test("an Effect decides as each test runs, live")(function*() {
        // the clock of a test starts at 0; the live one does not
        const isLive = Effect.map(Clock.currentTimeMillis, (now) => now > 0)
        const ran = yield* Ref.make(false)
        const ended = yield* endedOf(Test.test("t")(Ref.set(ran, true)).pipe(Test.when(isLive)))
        assert.strictEqual(ended.result._tag, "Succeeded")
        assert.isTrue(yield* Ref.get(ran))
        const ignored = yield* endedOf(Test.test("t")(Effect.void).pipe(Test.when(Effect.map(isLive, (live) => !live))))
        assert.strictEqual(ignored.result._tag, "Ignored")
      })

      yield* Test.test("a condition that fails fails the test")(function*() {
        const failure = failureOf(yield* runCase(Test.test("t")(Effect.void).pipe(Test.when(Effect.fail("nope")))))
        assert.strictEqual(Cause.squash(failure.cause), "nope")
      })
    })

    yield* Test.suite("verify")(function*() {
      yield* Test.test("checks a condition after each test passes, with its services")(function*() {
        const wrote = Effect.flatMap(
          TestConsole.logLines,
          (lines) => lines.length === 1 ? Effect.void : Effect.die(new Error(`wrote ${lines.length} lines`))
        )
        const results = yield* Effect.forEach(
          [Effect.asVoid(Console.log("one")), Effect.void],
          (body) => Effect.map(endedOf(Test.test("t")(body).pipe(Test.verify(wrote))), (ended) => ended.result._tag)
        )
        assert.deepStrictEqual(results, ["Succeeded", "Failed"])
      })

      yield* Test.test("does not check a test that failed or was ignored")(function*() {
        const checked = yield* Ref.make(0)
        const verified = Test.verify(Ref.update(checked, (n) => n + 1))
        yield* endedOf(Test.test("t")(Effect.fail("nope")).pipe(verified))
        yield* endedOf(Test.test("t")(Effect.void).pipe(Test.ignore, verified))
        assert.strictEqual(yield* Ref.get(checked), 0)
      })
    })

    yield* Test.suite("hooks")(function*() {
      yield* Test.test("aroundEach runs before and after each test, even when it fails")(function*() {
        const log = yield* Ref.make<Array<string>>([])
        const note = (entry: string) => Ref.update(log, (l) => [...l, entry])
        const spec = Test.test("t")(Effect.andThen(note("body"), Effect.fail("nope"))).pipe(
          Test.aroundEach(note("before"), note("after"))
        )
        assert.isTrue(Exit.isFailure(yield* runCase(spec)))
        assert.deepStrictEqual(yield* Ref.get(log), ["before", "body", "after"])
      })

      yield* Test.test("a failing before fails the test without running it")(function*() {
        const ran = yield* Ref.make(false)
        const spec = Test.test("t")(Ref.set(ran, true)).pipe(Test.aroundEach(Effect.fail("setup"), Effect.void))
        assert.strictEqual(Cause.squash(failureOf(yield* runCase(spec)).cause), "setup")
        assert.isFalse(yield* Ref.get(ran))
      })

      yield* Test.test("run the outermost first, in the order given, and after-hooks the other way")(function*() {
        const log: Array<string> = []
        const note = (entry: string) => Effect.sync(() => log.push(entry))
        const spec = Test.suite("s")([
          Test.test("t")(note("body")).pipe(Test.aroundEach(note("test before"), note("test after")))
        ]).pipe(Test.aroundEach(note("a before"), note("a after")), Test.aroundEach(note("b before"), note("b after")))
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
        assert.deepStrictEqual(log, [
          "a before",
          "b before",
          "test before",
          "body",
          "test after",
          "b after",
          "a after"
        ])
      })

      yield* Test.test("run for every run of a test, retries included")(function*() {
        const log: Array<string> = []
        const { body } = yield* failingTimes(1)
        const spec = Test.test("t")(body).pipe(
          Test.beforeEach(Effect.sync(() => log.push("before"))),
          Test.afterEach(Effect.sync(() => log.push("after"))),
          Test.retries(1)
        )
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
        assert.deepStrictEqual(log, ["before", "after", "before", "after"])
      })

      yield* Test.test("see the layers of the spec they are on, whatever the order they were given in")(function*() {
        const spec = Test.test("t")(Effect.void).pipe(
          Test.beforeEach(
            Effect.flatMap(Effect.service(Counter), ({ id }) => id === 3 ? Effect.void : Effect.fail(id))
          ),
          Test.provide(Layer.succeed(Counter, { id: 3 }))
        )
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      })
    })

    yield* Test.suite("layers")(function*() {
      yield* Test.test("provide builds the layer for each test")(function*() {
        const built = yield* Ref.make(0)
        const layer = Layer.effect(Counter, Effect.map(Ref.updateAndGet(built, (n) => n + 1), (id) => ({ id })))
        const seen: Array<number> = []
        const spec = Test.suite("s")([
          Test.test("a")(Effect.map(Effect.service(Counter), (c) => seen.push(c.id))),
          Test.test("b")(Effect.map(Effect.service(Counter), (c) => seen.push(c.id)))
        ]).pipe(Test.provide(layer))
        assert.strictEqual((yield* TestExecutor.run(spec)).passed, 2)
        assert.deepStrictEqual(seen, [1, 2])
      })

      yield* Test.test("a layer that fails to build fails the test")(function*() {
        const spec = Test.test("t")(Effect.service(Counter)).pipe(
          Test.provide(Layer.effect(Counter, Effect.fail("no counter")))
        )
        assert.strictEqual(Cause.squash(failureOf(yield* runCase(spec)).cause), "no counter")
      })

      yield* Test.test("the layers of a test can use those of its suite")(function*() {
        const doubled = Layer.effect(Counter, Effect.map(Effect.service(Counter), ({ id }) => ({ id: id * 2 })))
        const spec = Test.suite("s")([
          Test.test("t")(Effect.flatMap(Effect.service(Counter), ({ id }) => id === 6 ? Effect.void : Effect.fail(id)))
            .pipe(Test.provide(doubled))
        ]).pipe(Test.provide(Layer.succeed(Counter, { id: 3 })))
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      })
    })
  })
})
