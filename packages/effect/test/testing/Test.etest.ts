import { assert } from "@effect/vitest"

import {
  type Arbitrary,
  Cause,
  Clock,
  Console,
  Context,
  Deferred,
  Effect,
  Exit,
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
  TestEnvironment,
  type TestEvent,
  TestExecutor,
  type TestResult
} from "effect/testing"

const boom = new Error("boom")

class Counter extends Context.Service<Counter, {
  readonly id: number
}>()("Counter") {
}

// The test case of a spec built by Test.test, below its labels and any Exec
const testCase = (spec: Test.Spec.Any): Test.Case<never> => {
  let current = spec
  while (current._tag === "Labeled" || current._tag === "Exec") {
    current = current.spec
  }
  assert.strictEqual(current._tag, "Case")
  return current as Test.Case<never>
}

// Runs a test case the way a runner will: with a Scope for the test
const runCase = (spec: Test.Spec.Any) =>
  Effect.scoped(Effect.exit(testCase(spec).test)) as Effect.Effect<Exit.Exit<TestResult.Success, TestResult.Failure>>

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

// Runs a spec of one test with the executor, as often as its retries and
// repeats say, and returns how it ended
const endedOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => {
    const ended = events.filter((event) => event._tag === "TestEnded")
    assert.strictEqual(ended.length, 1)
    return ended[0] as TestEvent.TestEnded
  })

// A body that fails its first `failures` runs, then passes
const failingTimes = Effect.fnUntraced(function*(failures: number) {
  const runs = yield* Ref.make(0)
  const body = Effect.flatMap(Ref.updateAndGet(runs, (n) => n + 1), (n) => n <= failures ? Effect.fail(n) : Effect.void)
  return { runs, body }
})

const cases: ReadonlyArray<
  readonly [
    string,
    Test.Spec,
    boolean
  ]
> = [
  ["an expected failure passes", Test.test("t", Effect.fail("nope")).pipe(Test.failing()), true],
  ["an unexpected success fails", Test.test("t", Effect.void).pipe(Test.failing()), false],
  [
    "a failure the predicate accepts passes",
    Test.test("t", Effect.fail("nope")).pipe(Test.failing((f) => Cause.squash(f.cause) === "nope")),
    true
  ],
  [
    "a failure the predicate rejects fails",
    Test.test("t", Effect.fail("other")).pipe(Test.failing((f) => Cause.squash(f.cause) === "nope")),
    false
  ],
  [
    "a timeout inside it is the expected failure",
    Test.test("t", Effect.never).pipe(Test.timeout(10), Test.failing()),
    true
  ]
]

const passing: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
  ["an Effect", Test.test("t", Effect.succeed(1))],
  [
    "a generator function",
    Test.test("t", function*() {
      yield* Effect.succeed(1)
    })
  ],
  ["a plain function given to Test.fn", Test.fn("t", () => {})],
  ["an async function given to Test.fn", Test.fn("t", async () => 1)]
]
const failing: ReadonlyArray<readonly [string, Test.Spec<never>, unknown]> = [
  ["a typed failure", Test.test("t", Effect.fail("nope")), "nope"],
  ["a defect", Test.test("t", Effect.die(boom)), boom],
  [
    "a generator function that throws",
    Test.test("t", function*() {
      yield* Effect.void
      throw boom
    }),
    boom
  ],
  [
    "a plain function that throws, given to Test.fn",
    Test.fn("t", () => {
      throw boom
    }),
    boom
  ],
  ["a rejected Promise, given to Test.fn", Test.fn("t", () => Promise.reject(boom)), boom]
]

export const test = Test.suite("Test", [
  Test.suite("structure", [
    Test.test("a test is a labeled test case, and a suite a labeled group", function*() {
      const spec = Test.suite("math", [Test.test("adds", Effect.void)])
      assert.strictEqual(spec._tag, "Labeled")
      assert.strictEqual((spec as Test.Labeled).label, "math")
      const group = (spec as Test.Labeled).spec as Test.Multiple
      assert.strictEqual(group._tag, "Multiple")
      assert.strictEqual(group.specs.length, 1)
      assert.strictEqual(group.specs[0]._tag, "Labeled")
      assert.strictEqual((group.specs[0] as Test.Labeled).spec._tag, "Case")
    }),
    Test.test("per-test aspects keep the shape of the tree", function*() {
      const spec = Test.suite("s", [Test.test("a", Effect.void)]).pipe(
        Test.timeout("1 second"),
        Test.retries(1),
        Test.repeats(2),
        Test.failing(),
        Test.tag("slow")
      )
      assert.strictEqual(spec._tag, "Labeled")
      assert.strictEqual((spec as Test.Labeled).spec._tag, "Multiple")
    }),
    Test.test("concurrency aspects add an Exec, shared setup an Around", function*() {
      const spec = Test.test("a", Effect.void)
      assert.deepStrictEqual(Test.concurrent(4)(spec)._tag, "Exec")
      assert.deepStrictEqual((Test.concurrent(4)(spec) as Test.Exec).concurrency, 4)
      assert.deepStrictEqual(Test.sequential(spec)._tag, "Exec")
      assert.deepStrictEqual(Test.beforeAll(Effect.void)(spec)._tag, "Around")
      assert.deepStrictEqual(Test.provideShared(spec, Layer.succeed(Counter, { id: 1 }))._tag, "Around")
    }),
    Test.test("tags are recorded on every test beneath and merge", function*() {
      const spec = Test.suite("s", [Test.test("a", Effect.void).pipe(Test.tag("unit"))]).pipe(Test.tag("db"))
      assert.deepStrictEqual([
        ...TestAnnotation.get(
          testCase(((spec as Test.Labeled).spec as Test.Multiple).specs[0]).annotations,
          TestAnnotation.tagged
        )
      ], ["unit", "db"])
    })
  ]),
  Test.suite("running a test", [
    ...Array.from(passing).flatMap(([label, spec]) => [Test.test(`succeeds with ${label}`, function*() {
      assert.strictEqual(successOf(yield* runCase(spec))._tag, "Succeeded")
    })]),
    ...Array.from(failing).flatMap(([label, spec, expected]) => [
      Test.test(`fails holding the cause for ${label}`, function*() {
        const failure = failureOf(yield* runCase(spec))
        assert.strictEqual(failure._tag, "Failed")
        assert.strictEqual(Cause.squash(failure.cause), expected)
      })
    ]),
    Test.test("a body interrupting itself fails the test", function*() {
      assert.isTrue(Cause.hasInterruptsOnly(failureOf(yield* runCase(Test.test("self", Effect.interrupt))).cause))
    }),
    Test.test("fibers the body forked are interrupted when the run ends", function*() {
      const interrupted = yield* Ref.make(false)
      const started = yield* Deferred.make<void>()
      const exit = yield* runCase(Test.test("forks", function*() {
        yield* Effect.forkChild(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Ref.set(interrupted, true))
          )
        )
        yield* Deferred.await(started)
      }))
      assert.strictEqual(successOf(exit)._tag, "Succeeded")
      assert.isTrue(yield* Ref.get(interrupted))
    })
  ]),
  Test.suite("timeout", [
    Test.test("fails the run in real time under a TestClock with a TimeoutError", function*() {
      const failure = failureOf(yield* runCase(Test.test("slow", Effect.never).pipe(Test.timeout(10))))
      assert.isTrue(Cause.isTimeoutError(Cause.squash(failure.cause)))
    }),
    Test.test("returns without waiting for a body that cannot be interrupted", function*() {
      const failure = failureOf(
        yield* runCase(Test.test("stuck", Effect.uninterruptible(Effect.never)).pipe(Test.timeout(10)))
      )
      assert.isTrue(Cause.isTimeoutError(Cause.squash(failure.cause)))
    }),
    Test.test("the timeout nearest to the test wins", function*() {
      const slow = (spec: Test.Spec) => testCase(((spec as Test.Labeled).spec as Test.Multiple).specs[0])
      const raised = Test.suite("s", [Test.test("t", Effect.sleep(30)).pipe(Test.timeout("1 second"))]).pipe(
        Test.timeout(5)
      )
      const lowered = Test.suite("s", [Test.test("t", Effect.never).pipe(Test.timeout(5))]).pipe(
        Test.timeout("1 hour")
      )
      const exitRaised = yield* TestClock.withLive(Effect.scoped(Effect.exit(slow(raised).test)))
      assert.isTrue(Exit.isSuccess(exitRaised))
      const exitLowered = yield* Effect.scoped(Effect.exit(slow(lowered).test))
      assert.isTrue(Exit.isFailure(exitLowered))
    })
  ]),
  Test.suite("retries and repeats", [
    Test.test("retries a failing test and counts the retries", function*() {
      const { body, runs } = yield* failingTimes(2)
      const { annotations, result } = yield* endedOf(Test.test("flaky", body).pipe(Test.retries(2)))
      assert.strictEqual(result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.retried), 2)
      assert.strictEqual(yield* Ref.get(runs), 3)
    }),
    Test.test("fails once the retries are used up", function*() {
      const { body, runs } = yield* failingTimes(2)
      const { annotations, result } = yield* endedOf(Test.test("flaky", body).pipe(Test.retries(1)))
      assert.strictEqual(result._tag, "Failed")
      assert.strictEqual(Cause.squash((result as TestResult.Failure).cause), 2)
      assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.retried), 1)
      assert.strictEqual(yield* Ref.get(runs), 2)
    }),
    Test.test("repeats a passing test and counts the extra runs", function*() {
      const runs = yield* Ref.make(0)
      const { annotations, result } = yield* endedOf(
        Test.test("stable", Ref.update(runs, (n) => n + 1)).pipe(Test.repeats(3))
      )
      assert.strictEqual(result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(annotations, TestAnnotation.repeated), 2)
      assert.strictEqual(yield* Ref.get(runs), 3)
    }),
    Test.test("stops repeating at the first run that fails", function*() {
      const runs = yield* Ref.make(0)
      const body = Effect.flatMap(
        Ref.updateAndGet(runs, (n) => n + 1),
        (n) => n === 2 ? Effect.fail("second") : Effect.void
      )
      const { result } = yield* endedOf(Test.test("unstable", body).pipe(Test.repeats(5)))
      assert.strictEqual(result._tag, "Failed")
      assert.strictEqual(Cause.squash((result as TestResult.Failure).cause), "second")
      assert.strictEqual(yield* Ref.get(runs), 2)
    }),
    Test.test("the settings nearest to the test win", function*() {
      const spec = Test.suite("s", [Test.test("t", Effect.void).pipe(Test.retries(1), Test.repeats(2))]).pipe(
        Test.retries(5),
        Test.repeats(7)
      )
      const inner = testCase(((spec as Test.Labeled).spec as Test.Multiple).specs[0])
      assert.strictEqual(inner.retries, 1)
      assert.strictEqual(inner.repeats, 2)
    }),
    Test.test("each run starts with a scope and an environment of its own", function*() {
      const log: Array<string> = []
      const { body } = yield* failingTimes(1)
      const spec = Test.test("flaky", function*() {
        log.push(`starts at ${yield* Clock.currentTimeMillis}`)
        yield* Effect.addFinalizer(() => Effect.sync(() => log.push("closes")))
        yield* TestClock.adjust("1 hour")
        yield* body
      }).pipe(Test.retries(1))
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.deepStrictEqual(log, ["starts at 0", "closes", "starts at 0", "closes"])
    }),
    Test.test("what provide gives a test is built again for each run, wherever retries is placed", function*() {
      for (const place of ["inside", "outside"] as const) {
        let built = 0
        const counted = Layer.effectDiscard(Effect.sync(() => built++))
        const { body } = yield* failingTimes(1)
        const flaky = Test.test("flaky", body)
        const spec = place === "inside"
          ? flaky.pipe(Test.retries(1), Test.provide(counted))
          : flaky.pipe(Test.provide(counted), Test.retries(1))
        assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
        assert.strictEqual(built, 2, place)
      }
    }),
    Test.test("a run does not reset an environment its suite shares", function*() {
      const { body } = yield* failingTimes(1)
      const times: Array<number> = []
      const spec = Test.suite("s", [
        Test.test("flaky", function*() {
          times.push(yield* Clock.currentTimeMillis)
          yield* TestClock.adjust("1 hour")
          yield* body
        }).pipe(Test.retries(1))
      ]).pipe(Test.provideShared(TestEnvironment.layer))
      assert.strictEqual((yield* endedOf(spec)).result._tag, "Succeeded")
      assert.deepStrictEqual(times, [0, 3_600_000])
    })
  ]),
  Test.suite("failing", [
    ...Array.from(cases).flatMap(([label, spec, passes]) => [Test.test(label, function*() {
      assert.strictEqual(Exit.isSuccess(yield* runCase(spec)), passes)
    })]),
    Test.test("an ignored test stays ignored", function*() {
      assert.strictEqual(
        successOf(yield* runCase(Test.test("t", Effect.void).pipe(Test.ignore, Test.failing())))._tag,
        "Ignored"
      )
    })
  ]),
  Test.suite("ignore", [
    Test.test("an ignored test reports Ignored without running", function*() {
      const ran = yield* Ref.make(false)
      const exit = yield* runCase(Test.test("t", Ref.set(ran, true)).pipe(Test.ignore))
      assert.strictEqual(successOf(exit)._tag, "Ignored")
      assert.isFalse(yield* Ref.get(ran))
    }),
    Test.test("removes setup beneath", function*() {
      const shared = Test.suite("s", [Test.test("t", Effect.void)]).pipe(Test.beforeAll(Effect.void), Test.ignore)
      assert.strictEqual(shared._tag, "Labeled")
    })
  ]),
  Test.suite("properties", [
    Test.test("a property that holds passes, drawing tuples and records", function*() {
      const results = yield* Effect.forEach([
        Test.prop("tuple", [Schema.Int, Schema.Int], ([a, b]) => a + b === b + a),
        Test.prop("record", { list: Schema.Array(Schema.Int) }, ({ list }) => {
          assert.deepStrictEqual([...list].reverse().reverse(), list)
        }),
        Test.prop("generator", { n: Schema.Int }, function*({ n }) {
          return (yield* Effect.succeed(n * 2)) % 2 === 0
        })
      ], (spec) => Effect.map(endedOf(spec), (ended) => ended.result._tag))
      assert.deepStrictEqual(results, ["Succeeded", "Succeeded", "Succeeded"])
    }),
    Test.test("a property that does not hold fails with the values it shrank to", function*() {
      const cases = [
        Test.prop("returns false", [Schema.Int], ([n]) => n < 10),
        Test.prop("throws", { n: Schema.Int }, ({ n }) => {
          assert.isBelow(n, 10)
        }),
        Test.prop("fails", { n: Schema.Int }, ({ n }) => n < 10 ? Effect.void : Effect.fail("too big"))
      ]
      const shrunk = []
      const causes = []
      for (const spec of cases) {
        const ended = yield* endedOf(spec)
        assert.strictEqual(ended.result._tag, "Failed")
        const error = Cause.squash((ended.result as TestResult.Failure).cause)
        assert.instanceOf(error, Test.CheckError)
        assert.strictEqual(error.result._tag, "Falsified")
        assert.match(error.message, /^Property falsified after \d+ run\(s\) and \d+ shrink\(s\)\n/)
        shrunk.push((error.result as Arbitrary.Falsified<unknown, unknown>).shrunkInput)
        causes.push(error.cause)
      }
      assert.deepStrictEqual(shrunk, [[10], { n: 10 }, { n: 10 }])
      // what the property failed with, for the input it shrank to
      assert.isUndefined(causes[0])
      assert.match(String(causes[1]), /^AssertionError: expected 10 to be below 10/)
      assert.strictEqual(causes[2], "too big")
    }),
    Test.test("the seed of the test replays the values a property drew", function*() {
      const spec = Test.prop("p", [Schema.Array(Schema.Int)], ([list]) => list.length < 3)
      const first = yield* endedOf(spec)
      const seed = TestAnnotation.get(first.annotations, TestAnnotation.seed)
      assert.isNumber(seed)
      const replayed = yield* endedOf(spec.pipe(Test.seed(seed!)))
      const resultOf = (ended: TestEvent.TestEnded) =>
        (Cause.squash((ended.result as TestResult.Failure).cause) as Test.CheckError).result
      assert.deepStrictEqual(resultOf(replayed), resultOf(first))
    }),
    Test.test("check runs in any test, with the options it is given", function*() {
      let runs = 0
      yield* Test.check([Schema.Int], () => {
        runs++
      }, { runs: 7 })
      assert.strictEqual(runs, 7)
    })
  ]),
  Test.suite("eventually", [
    Test.test("runs a test until it passes, counting its retries", function*() {
      const { body, runs } = yield* failingTimes(5)
      const ended = yield* endedOf(Test.test("t", body).pipe(Test.eventually))
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.strictEqual(yield* Ref.get(runs), 6)
      assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.retried), 5)
    })
  ]),
  Test.suite("when", [
    Test.test("a boolean runs or ignores the tests beneath", function*() {
      const ran = yield* Ref.make(0)
      const spec = (holds: boolean) => Test.test("t", Ref.update(ran, (n) => n + 1)).pipe(Test.when(holds))
      assert.strictEqual(successOf(yield* runCase(spec(true)))._tag, "Succeeded")
      assert.strictEqual((yield* endedOf(spec(false))).result._tag, "Ignored")
      assert.strictEqual(yield* Ref.get(ran), 1)
    }),
    Test.test("an Effect decides as each test runs, live", function*() {
      // the clock of a test starts at 0; the live one does not
      const isLive = Effect.map(Clock.currentTimeMillis, (now) => now > 0)
      const ran = yield* Ref.make(false)
      const ended = yield* endedOf(Test.test("t", Ref.set(ran, true)).pipe(Test.when(isLive)))
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.isTrue(yield* Ref.get(ran))
      const ignored = yield* endedOf(Test.test("t", Effect.void).pipe(Test.when(Effect.map(isLive, (live) => !live))))
      assert.strictEqual(ignored.result._tag, "Ignored")
    }),
    Test.test("a condition that fails fails the test", function*() {
      const failure = failureOf(yield* runCase(Test.test("t", Effect.void).pipe(Test.when(Effect.fail("nope")))))
      assert.strictEqual(Cause.squash(failure.cause), "nope")
    })
  ]),
  Test.suite("verify", [
    Test.test("checks a condition after each test passes, in its environment", function*() {
      const wrote = Effect.flatMap(
        TestConsole.logLines,
        (lines) => lines.length === 1 ? Effect.void : Effect.die(new Error(`wrote ${lines.length} lines`))
      )
      const results = yield* Effect.forEach(
        [Effect.asVoid(Console.log("one")), Effect.void],
        (body) => Effect.map(endedOf(Test.test("t", body).pipe(Test.verify(wrote))), (ended) => ended.result._tag)
      )
      assert.deepStrictEqual(results, ["Succeeded", "Failed"])
    }),
    Test.test("does not check a test that failed or was ignored", function*() {
      const checked = yield* Ref.make(0)
      const verified = Test.verify(Ref.update(checked, (n) => n + 1))
      yield* endedOf(Test.test("t", Effect.fail("nope")).pipe(verified))
      yield* endedOf(Test.test("t", Effect.void).pipe(Test.ignore, verified))
      assert.strictEqual(yield* Ref.get(checked), 0)
    })
  ]),
  Test.suite("diagnose", [
    Test.test("records the fibers of a body still running after the delay, and what each waits on", function*() {
      const waitFor = Effect.fn("waitFor")(function*(deferred: Deferred.Deferred<void>) {
        yield* Deferred.await(deferred)
      })
      const spec = Test.test("hangs", function*() {
        const deferred = yield* Deferred.make<void>()
        yield* Effect.forkChild(Effect.never)
        yield* waitFor(deferred)
      }).pipe(Test.diagnose(10), Test.timeout(100))
      const ended = yield* endedOf(spec)
      assert.strictEqual(ended.result._tag, "Failed")
      const output = TestAnnotation.get(ended.annotations, TestAnnotation.output)
      assert.strictEqual(output.length, 1)
      assert.strictEqual(output[0].level, "Warn")
      const dump = output[0].message
      assert.match(dump, /^Still running after 10ms, with 2 fiber\(s\):\n/)
      assert.match(dump, / {2}#\d+ waiting on a Deferred\n {4}at waitFor \(.*Test\.etest\.ts:\d+:\d+\)/)
      assert.match(dump, / {2}#\d+ waiting on nothing, forever \(Effect\.never\)/)
    }),
    Test.test("a run that ends sooner records nothing", function*() {
      const ended = yield* endedOf(Test.test("t", Effect.void).pipe(Test.diagnose("1 second")))
      assert.deepStrictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.output), [])
    })
  ]),
  Test.suite("debug and silent", [
    Test.test("debug writes logs and console output to the live console as well, unless silent is nearer", function*() {
      const live: Array<string> = []
      const body = Effect.gen(function*() {
        yield* Console.log("to the console")
        yield* Effect.logInfo("logged")
        // the test console keeps what was written
        assert.deepStrictEqual(yield* TestConsole.logLines, ["to the console"])
      })
      const spec = Test.suite("s", [
        Test.test("debugged", body),
        Test.test("silenced", body).pipe(Test.silent)
      ]).pipe(Test.debug)
      const original = globalThis.console.log
      globalThis.console.log = (...args: ReadonlyArray<unknown>) => {
        live.push(args.join(" "))
      }
      const events = yield* Stream.runCollect(TestExecutor.stream(spec)).pipe(
        Effect.ensuring(Effect.sync(() => {
          globalThis.console.log = original
        }))
      )
      assert.deepStrictEqual(
        events.flatMap((event) => event._tag === "TestEnded" ? [event.result._tag] : []),
        ["Succeeded", "Succeeded"]
      )
      assert.deepStrictEqual(live, ["to the console", "INFO: logged"])
    })
  ]),
  Test.suite("aroundEach and aroundAll", [
    Test.test("aroundEach runs before and after each test, even when it fails", function*() {
      const log = yield* Ref.make<Array<string>>([])
      const note = (entry: string) => Ref.update(log, (l) => [...l, entry])
      const spec = Test.test("t", Effect.andThen(note("body"), Effect.fail("nope"))).pipe(
        Test.aroundEach(note("before"), note("after"))
      )
      assert.isTrue(Exit.isFailure(yield* runCase(spec)))
      assert.deepStrictEqual(yield* Ref.get(log), ["before", "body", "after"])
    }),
    Test.test("a failing before fails the test without running it", function*() {
      const ran = yield* Ref.make(false)
      const spec = Test.test("t", Ref.set(ran, true)).pipe(Test.aroundEach(Effect.fail("setup"), Effect.void))
      assert.strictEqual(Cause.squash(failureOf(yield* runCase(spec)).cause), "setup")
      assert.isFalse(yield* Ref.get(ran))
    }),
    Test.test("aroundAll's setup runs before in a scope and after when the scope closes", function*() {
      const log = yield* Ref.make<Array<string>>([])
      const note = (entry: string) => Ref.update(log, (l) => [...l, entry])
      const spec = Test.suite("s", [Test.test("t", Effect.void)]).pipe(Test.aroundAll(note("before"), note("after")))
      assert.strictEqual(spec._tag, "Around")
      yield* Effect.scoped(Effect.andThen((spec as Test.Around).setup, note("tests")))
      assert.deepStrictEqual(yield* Ref.get(log), ["before", "tests", "after"])
    })
  ]),
  Test.suite("layers", [
    Test.test("provide builds the layer for each test", function*() {
      const built = yield* Ref.make(0)
      const layer = Layer.effect(Counter, Effect.map(Ref.updateAndGet(built, (n) => n + 1), (id) => ({ id })))
      const seen: Array<number> = []
      const spec = Test.suite("s", [
        Test.test("a", Effect.map(Effect.service(Counter), (c) => seen.push(c.id))),
        Test.test("b", Effect.map(Effect.service(Counter), (c) => seen.push(c.id)))
      ]).pipe(Test.provide(layer))
      for (const child of ((spec as Test.Labeled).spec as Test.Multiple).specs) {
        successOf(yield* runCase(child))
      }
      assert.deepStrictEqual(seen, [1, 2])
    }),
    Test.test("a layer that fails to build fails the test", function*() {
      const spec = Test.test("t", Effect.service(Counter)).pipe(
        Test.provide(Layer.effect(Counter, Effect.fail("no counter")))
      )
      assert.strictEqual(Cause.squash(failureOf(yield* runCase(spec)).cause), "no counter")
    }),
    Test.test("provideShared builds the layer once, in the setup's scope", function*() {
      const released = yield* Ref.make(false)
      const layer = Layer.effect(
        Counter,
        Effect.acquireRelease(Effect.succeed({ id: 7 }), () => Ref.set(released, true))
      )
      const spec = Test.suite("s", [Test.test("t", Effect.service(Counter))]).pipe(Test.provideShared(layer))
      assert.strictEqual(spec._tag, "Around")
      const id = yield* Effect.scoped(
        Effect.map(
          (spec as Test.Around).setup,
          (context) => Context.get(context as Context.Context<Counter>, Counter).id
        )
      )
      assert.strictEqual(id, 7)
      assert.isTrue(yield* Ref.get(released))
    })
  ])
]) satisfies Test.Spec<never>
