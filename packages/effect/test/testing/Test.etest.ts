import { assert } from "@effect/vitest"

import { Cause, Clock, Context, Deferred, Effect, Exit, Layer, Ref, Schema, Stream } from "effect"

import { Test, TestAnnotation, TestClock, TestEnvironment, TestExecutor } from "effect/testing"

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
  Effect.scoped(Effect.exit(testCase(spec).test)) as Effect.Effect<Exit.Exit<Test.Success, Test.Failure>>

const failureOf = (exit: Exit.Exit<Test.Success, Test.Failure>): Test.Failure => {
  assert.isTrue(Exit.isFailure(exit))
  const failure = Cause.findErrorOption((exit as Exit.Failure<unknown, Test.Failure>).cause)
  assert.isTrue(failure._tag === "Some")
  return (failure as {
    readonly value: Test.Failure
  }).value
}

const successOf = (exit: Exit.Exit<Test.Success, Test.Failure>): Test.Success => {
  assert.isTrue(Exit.isSuccess(exit), Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "")
  return (exit as Exit.Success<Test.Success>).value
}

// Runs a spec of one test with the executor, as often as its retries and
// repeats say, and returns its result
const resultOf = (spec: Test.Spec<never>) =>
  Effect.map(Stream.runCollect(TestExecutor.stream(spec)), (events) => {
    const ended = events.filter((event) => event._tag === "TestEnded")
    assert.strictEqual(ended.length, 1)
    return (ended[0] as TestExecutor.TestEnded).result
  })

// A body that fails its first `failures` runs, then passes
const failingTimes = Effect.fnUntraced(function*(failures: number) {
  const runs = yield* Ref.make(0)
  const body = Effect.flatMap(Ref.updateAndGet(runs, (n) => n + 1), (n) => n <= failures ? Effect.fail(n) : Effect.void)
  return { runs, body }
})

export const test = Test.suite("Test", [
  Test.suite("structure", [
    Test.test("a test is a labeled test case, and a suite a labeled group", () => {
      const spec = Test.suite("math", [Test.test("adds", () => {})])
      assert.strictEqual(spec._tag, "Labeled")
      assert.strictEqual((spec as Test.Labeled).label, "math")
      const group = (spec as Test.Labeled).spec as Test.Multiple
      assert.strictEqual(group._tag, "Multiple")
      assert.strictEqual(group.specs.length, 1)
      assert.strictEqual(group.specs[0]._tag, "Labeled")
      assert.strictEqual((group.specs[0] as Test.Labeled).spec._tag, "Case")
    }),
    Test.test("children given as a function are produced only when the suite runs", () => {
      let produced = 0
      const spec = Test.suite("dynamic", () => {
        produced++
        return [Test.test("a", () => {})]
      })
      assert.strictEqual((spec as Test.Labeled).spec._tag, "Dynamic")
      assert.strictEqual(produced, 0)
    }),
    Test.test("per-test aspects keep the shape of the tree", () => {
      const spec = Test.suite("s", [Test.test("a", () => {})]).pipe(
        Test.timeout("1 second"),
        Test.retries(1),
        Test.repeats(2),
        Test.failing(),
        Test.tag("slow")
      )
      assert.strictEqual(spec._tag, "Labeled")
      assert.strictEqual((spec as Test.Labeled).spec._tag, "Multiple")
    }),
    Test.test("concurrency aspects add an Exec, shared setup an Around", () => {
      const spec = Test.test("a", () => {})
      assert.deepStrictEqual(Test.concurrent(4)(spec)._tag, "Exec")
      assert.deepStrictEqual((Test.concurrent(4)(spec) as Test.Exec).concurrency, 4)
      assert.deepStrictEqual(Test.sequential(spec)._tag, "Exec")
      assert.deepStrictEqual(Test.beforeAll(Effect.void)(spec)._tag, "Around")
      assert.deepStrictEqual(Test.provideShared(spec, Layer.succeed(Counter, { id: 1 }))._tag, "Around")
    }),
    Test.test("tags are recorded on every test beneath and merge", () => {
      const spec = Test.suite("s", [Test.test("a", () => {}).pipe(Test.tag("unit"))]).pipe(Test.tag("db"))
      assert.deepStrictEqual([
        ...TestAnnotation.get(
          testCase(((spec as Test.Labeled).spec as Test.Multiple).specs[0]).annotations,
          TestAnnotation.tagged
        )
      ], ["unit", "db"])
    })
  ]),
  Test.suite("running a test", function*() {
    const passing: ReadonlyArray<
      readonly [
        string,
        Test.Body
      ]
    > = [
      ["an Effect", Effect.succeed(1)],
      ["a generator function", function*() {
        yield* Effect.succeed(1)
      }],
      ["a sync function", () => {}],
      ["an async function", async () => 1]
    ]
    const failing: ReadonlyArray<
      readonly [
        string,
        Test.Body,
        unknown
      ]
    > = [
      ["a typed failure", Effect.fail("nope"), "nope"],
      ["a defect", Effect.die(boom), boom],
      ["a sync throw", () => {
        throw boom
      }, boom],
      ["a rejected Promise", () => Promise.reject(boom), boom]
    ]
    return [
      ...Array.from(passing).flatMap((
        [label, body]
      ) => [Test.test(`succeeds with ${label}`, function*() {
        assert.strictEqual(successOf(yield* runCase(Test.test(label, body)))._tag, "Succeeded")
      })]),
      ...Array.from(failing).flatMap((
        [label, body, expected]
      ) => [Test.test(`fails holding the cause for ${label}`, function*() {
        const failure = failureOf(yield* runCase(Test.test(label, body)))
        assert.strictEqual(failure._tag, "Failed")
        assert.strictEqual(Cause.squash(failure.cause), expected)
      })]),
      Test.test("a function returning an Effect fails the test: the Effect is passed as it is", function*() {
        const body = (() => Effect.void) as unknown as Test.Body
        const failure = failureOf(yield* runCase(Test.test("returns", body)))
        assert.include(String(Cause.squash(failure.cause)), "A test body returned an Effect")
      }),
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
    ]
  }),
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
      const result = yield* resultOf(Test.test("flaky", body).pipe(Test.retries(2)))
      assert.strictEqual(result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(result.annotations, TestAnnotation.retried), 2)
      assert.strictEqual(yield* Ref.get(runs), 3)
    }),
    Test.test("fails once the retries are used up", function*() {
      const { body, runs } = yield* failingTimes(2)
      const result = yield* resultOf(Test.test("flaky", body).pipe(Test.retries(1)))
      assert.strictEqual(result._tag, "Failed")
      assert.strictEqual(Cause.squash((result as Test.Failure).cause), 2)
      assert.strictEqual(TestAnnotation.get(result.annotations, TestAnnotation.retried), 1)
      assert.strictEqual(yield* Ref.get(runs), 2)
    }),
    Test.test("repeats a passing test and counts the extra runs", function*() {
      const runs = yield* Ref.make(0)
      const result = yield* resultOf(Test.test("stable", Ref.update(runs, (n) => n + 1)).pipe(Test.repeats(3)))
      assert.strictEqual(result._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(result.annotations, TestAnnotation.repeated), 2)
      assert.strictEqual(yield* Ref.get(runs), 3)
    }),
    Test.test("stops repeating at the first run that fails", function*() {
      const runs = yield* Ref.make(0)
      const body = Effect.flatMap(
        Ref.updateAndGet(runs, (n) => n + 1),
        (n) => n === 2 ? Effect.fail("second") : Effect.void
      )
      const result = yield* resultOf(Test.test("unstable", body).pipe(Test.repeats(5)))
      assert.strictEqual(result._tag, "Failed")
      assert.strictEqual(Cause.squash((result as Test.Failure).cause), "second")
      assert.strictEqual(yield* Ref.get(runs), 2)
    }),
    Test.test("the settings nearest to the test win", () => {
      const spec = Test.suite("s", [Test.test("t", () => {}).pipe(Test.retries(1), Test.repeats(2))]).pipe(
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
      assert.strictEqual((yield* resultOf(spec))._tag, "Succeeded")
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
        assert.strictEqual((yield* resultOf(spec))._tag, "Succeeded")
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
      assert.strictEqual((yield* resultOf(spec))._tag, "Succeeded")
      assert.deepStrictEqual(times, [0, 3_600_000])
    })
  ]),
  Test.suite("failing", function*() {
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
    return [
      ...Array.from(cases).flatMap(([label, spec, passes]) => [Test.test(label, function*() {
        assert.strictEqual(Exit.isSuccess(yield* runCase(spec)), passes)
      })]),
      Test.test("an ignored test stays ignored", function*() {
        assert.strictEqual(
          successOf(yield* runCase(Test.test("t", Effect.void).pipe(Test.ignore, Test.failing())))._tag,
          "Ignored"
        )
      })
    ]
  }),
  Test.suite("ignore", [
    Test.test("an ignored test reports Ignored without running", function*() {
      const ran = yield* Ref.make(false)
      const exit = yield* runCase(Test.test("t", Ref.set(ran, true)).pipe(Test.ignore))
      assert.strictEqual(successOf(exit)._tag, "Ignored")
      assert.isFalse(yield* Ref.get(ran))
    }),
    Test.test("removes setup beneath and empties dynamic suites", () => {
      const shared = Test.suite("s", [Test.test("t", () => {})]).pipe(Test.beforeAll(Effect.void), Test.ignore)
      assert.strictEqual(shared._tag, "Labeled")
      const dynamic = Test.suite("d", () => [Test.test("t", () => {})]).pipe(Test.ignore)
      const group = (dynamic as Test.Labeled).spec
      assert.strictEqual(group._tag, "Multiple")
      assert.strictEqual((group as Test.Multiple).specs.length, 0)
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
      const spec = Test.suite("s", [Test.test("t", () => {})]).pipe(Test.aroundAll(note("before"), note("after")))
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
  ]),
  Test.suite("results", [
    Test.test("errorProperties formats an error's own properties, as they were after it crossed", () => {
      const error = Object.assign(new Error("not found", { cause: boom }), { id: 1, path: ["a"] })
      const properties = Test.errorProperties(error)
      assert.deepStrictEqual(Object.keys(properties), ["id", "path"])
      assert.strictEqual(properties.id, "1")
      const codec = Schema.toCodecJson(Test.FailureValue)
      const crossed = Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(error))))
      assert.deepStrictEqual(Test.errorProperties(crossed as Error), properties)
    })
  ])
]) satisfies Test.Spec<never>
