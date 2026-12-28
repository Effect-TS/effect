import { Arbitrary, Cause, Clock, Context, Deferred, Effect, Exit, Fiber, Layer, Queue, Ref, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestConcurrent, TestProperty, TestSearch } from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { failureOf, outcomes } from "./support.ts"

class Counter extends Context.Service<Counter, Ref.Ref<number>>()("concurrent/Counter") {}
const ok = <A>(value: A) => ({ _tag: "Success", value } as const)
const spec = {
  initial: 0,
  step: (n: number, x: number) => ({ state: n + x, result: ok(n + x) })
}
const split = {
  ...spec,
  execute: Effect.fnUntraced(function*(x: number) {
    const ref = yield* Counter
    const start = yield* Ref.get(ref)
    if (x) yield* Effect.yieldNow
    yield* Ref.set(ref, start + x)
    return start + x
  })
}
const atomic = { ...spec, execute: (x: number) => Counter.use((ref) => Ref.updateAndGet(ref, (n) => n + x)) }
const scenario = { actors: [[1], [1]], choices: [1], final: [0] }
const programs = TestConcurrent.scenarios(
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 }))),
  { maxActors: 3, final: [0] }
)
const errorOf = (report: TestReport.Report) => {
  const error = Cause.squash(failureOf(TestReport.test(report, ["law"])?.result).cause)
  Assert.instanceOf(error, TestProperty.CheckError)
  return error
}
const id = TestExecutor.idOf(["law"])

export default Test.root("Concurrent models")(function*() {
  yield* Test.test("rejects malformed and excessive schedules before evaluation")(function*() {
    const scheduled = (steps: unknown, version = 1) =>
      JSON.stringify({
        version: 3,
        seed: 0,
        attempt: 0,
        size: 1,
        path: [],
        failureTag: "ReturnedFalse",
        schedule: { version, steps }
      })
    for (
      const [replay, reason] of [
        [scheduled([[3, 2]]), "InvalidReplay"],
        [scheduled([[64, 1]]), "InvalidReplay"],
        [scheduled([[0, -1]]), "InvalidReplay"],
        [scheduled([[3, 0, 1]]), "InvalidReplay"],
        [scheduled([[3, 0]], 2), "InvalidReplay"],
        [scheduled(Array.from({ length: 257 }, () => [1, 0])), "ReplayLimit"]
      ] as const
    ) {
      const error = yield* Effect.flip(TestProperty.check([Schema.Int], () => true, { replay }))
      Assert.equals(error.result, { _tag: "ReplayMismatch", reason })
    }
  })

  yield* Test.test("keeps the lost update if adding the schedule would exceed the recipe budget")(function*() {
    const law = (seed: string) =>
      Test.concurrent("law")(Arbitrary.Constant(scenario), split, {
        fixture: Layer.effect(Counter, Ref.make(0)),
        runs: 1,
        seed
      })
    const control = errorOf(yield* Test.run(law("s")))
    Assert.hasTag(control.result, "Falsified")
    const { schedule, ...recipe } = JSON.parse(Assert.present(control.result.replay))
    Assert.isTrue(schedule.steps.length > 0)
    const size = new TextEncoder().encode(JSON.stringify(recipe)).length
    const error = errorOf(yield* Test.run(law("s".repeat(65536 - size + 1))))
    Assert.hasTag(error.result, "Falsified")
    Assert.isTrue(error.isViolation)
    Assert.equals(error.diagnostic?.concurrent?.schedule, schedule)
    Assert.strictEquals(error.result.replay, null)
    Assert.isUndefined(error.check)
    Assert.includes(error.message, "Replay unavailable")
  })

  yield* Test.test("shrinks the lost update, verifies exact replay and runs the saved schedule in isolation")(
    function*() {
      let builds = 0
      let releases = 0
      const fixture = Layer.effect(
        Counter,
        Effect.acquireRelease(
          Effect.suspend(() => {
            builds++
            return Ref.make(0)
          }),
          () => Effect.sync(() => releases++)
        )
      )
      const law = Test.concurrent("law")(programs, split, { fixture, seed: 1, size: 28, runs: 100 })
      const error = errorOf(yield* Test.run(law))
      Assert.hasTag(error.result, "Falsified")
      Assert.isTrue(error.result.shrinks > 0)
      Assert.equals(error.result.shrunkInput, { scenario: { ...scenario, setup: [] } })
      Assert.includes(error.message, "NonLinearizable")
      Assert.includes(error.message, "expected")
      const diagnostic = Assert.present(error.diagnostic?.concurrent)
      Assert.strictEquals(diagnostic.history.length, 3)
      const check = Assert.present(error.check)
      const recipe = Assert.present(error.result.replay)
      const data = JSON.parse(recipe)
      Assert.strictEquals(data.version, 3)
      Assert.equals(data.schedule, diagnostic.schedule)
      Assert.strictEquals(builds, releases)
      const target = { version: 1, project: "unit", file: "law.ts", id, recipe, check } as const
      builds = releases = 0
      const replayed = errorOf(yield* Test.run(law, { checkReplay: target }))
      Assert.isTrue(replayed.reproduced)
      Assert.equals(replayed.diagnostic?.concurrent, diagnostic)
      Assert.strictEquals(builds, 1 + error.result.shrinks)
      Assert.strictEquals(releases, builds)
      const entry = {
        _tag: "Recipe",
        id,
        file: "law.ts",
        kind: "property",
        recipe,
        inputHash: Assert.present(check.inputHash)
      } as const
      builds = releases = 0
      const saved = errorOf(yield* Test.run(law, { regressions: [entry] }))
      Assert.hasTag(saved.result, "RegressionFailed")
      Assert.equals(saved.diagnostic?.concurrent, diagnostic)
      Assert.equals([builds, releases], [1, 1])
      data.schedule.steps[0] = [2, 1]
      const stale = JSON.stringify(data)
      const wrong = errorOf(yield* Test.run(law, { checkReplay: { ...target, recipe: stale } }))
      Assert.equals(wrong.result, { _tag: "ReplayMismatch", reason: "StaleSchedule" })
      const changed = errorOf(yield* Test.run(law, { regressions: [{ ...entry, recipe: stale }] }))
      Assert.includes(changed.message, "StaleSchedule")
      Assert.strictEquals(builds, releases)
    }
  )

  yield* Test.test("accepts an atomic Ref and records scheduling feedback only when enabled")(function*() {
    const report = yield* Test.run(
      Test.concurrent("law")(programs, atomic, {
        seed: 7,
        runs: 75,
        size: 25,
        fixture: Layer.effect(Counter, Ref.make(0)),
        search: { strategy: "choices" }
      })
    )
    Assert.equals(outcomes(report), { law: "Succeeded" })
    const summary = TestAnnotation.get(Assert.present(TestReport.test(report, ["law"])).annotations, TestSearch.summary)
    Assert.strictEquals(summary.runs, 75)
    Assert.isTrue(summary.features > 2)
    Assert.isTrue(summary.mutations > 0)
  })

  yield* Test.test("replays guided schedules without training on replay or discarded shrinks")(function*() {
    const reports: Array<TestSearch.Summary> = []
    const fixture = Layer.effect(Counter, Ref.make(0))
    const law = Test.concurrent("law")(programs, split, {
      fixture,
      seed: 4,
      runs: 100,
      size: 28,
      search: { strategy: "choices", onSummary: (value) => reports.push(value) }
    })
    const error = errorOf(yield* Test.run(law))
    Assert.hasTag(error.result, "Falsified")
    const checkReplay = {
      version: 1,
      project: "unit",
      file: "law.ts",
      id,
      recipe: Assert.present(error.result.replay),
      check: Assert.present(error.check)
    } as const
    const replayed = errorOf(yield* Test.run(law, { checkReplay }))
    Assert.isTrue(replayed.reproduced)
    Assert.equals(replayed.diagnostic?.concurrent, error.diagnostic?.concurrent)
    Assert.strictEquals(reports.length, 1)
    Assert.strictEquals(reports[0].runs, error.result.runs)
  })

  yield* Test.test("executes a queue with a real wait and checks invariants only at quiescent boundaries")(function*() {
    // The queue captures the dispatcher where it is allocated.
    let queue: Queue.Queue<number> | undefined
    const seen: Array<string> = []
    const report = yield* TestConcurrent.run({ actors: [[0], [42]], choices: [] }, {
      initial: Array<number>(),
      execute: Effect.fnUntraced(function*(n: number) {
        const shared = queue ??= yield* Queue.unbounded<number>()
        return n === 0 ? yield* Queue.take(shared) : yield* Effect.as(Queue.offer(shared, n), n)
      }),
      step: (state, n) =>
        n === 0
          ? { state: state.slice(1), result: ok(state[0] ?? -1) }
          : { state: [...state, n], result: ok(n) },
      invariant: (phase) =>
        Effect.sync(() => {
          seen.push(phase)
          return true
        })
    })
    Assert.hasTag(report.verdict, "Linearizable")
    Assert.equals(report.verdict.order, [1, 0])
    Assert.equals(seen, ["setup", "final"])
  })

  yield* Test.test("models expected withdrawal errors and observes a final balance")(function*() {
    const balance = yield* Ref.make(10)
    const report = yield* TestConcurrent.run({ actors: [[7], [6]], choices: [1], final: [0] }, {
      initial: 10,
      execute: Effect.fnUntraced(function*(n: number) {
        const current = yield* Ref.get(balance)
        if (n > current) return yield* Effect.fail("overdraft")
        return yield* Ref.updateAndGet(balance, (x) => x - n)
      }),
      step: (state, n) =>
        n > state
          ? { state, result: { _tag: "Failure", error: "overdraft" } }
          : { state: state - n, result: ok(state - n) }
    })
    Assert.hasTag(report.verdict, "Linearizable")
    Assert.strictEquals(yield* Ref.get(balance), 4)
  })

  yield* Test.test("uses only setup or previously completed same-actor results")(function*() {
    const model: TestConcurrent.Model<number, number, number> = {
      initial: 0,
      bind: (input, resolve) => input === -1 ? resolve("setup", 0) : input === -2 ? resolve("actor", 0) : input,
      execute: Effect.succeed,
      step: (state, input) => ({ state, result: ok(input) })
    }
    const report = yield* TestConcurrent.run({ setup: [10], actors: [[-1, -2], [20, -2]], choices: [] }, model)
    Assert.hasTag(report.verdict, "Linearizable")
    Assert.equals(report.history.map((op) => op.input), [10, 10, 10, 20, 20])
    const invalid = yield* TestConcurrent.run({ actors: [[20], [-2]], choices: [] }, model)
    Assert.equals(invalid.verdict, { _tag: "Inconclusive", reason: "InvalidReference" })
  })

  yield* Test.test("advances a private clock only at idle and checks all replay decisions")(function*() {
    const time = yield* Clock.currentTimeMillis
    const timed = { ...spec, execute: (x: number) => Effect.as(Effect.sleep(x), x) }
    const delay = { actors: [[5000]], choices: [] }
    const report = yield* TestConcurrent.run(delay, timed)
    Assert.hasTag(report.verdict, "Linearizable")
    Assert.equals(report.schedule.steps, [[1, 0], [0, 5000]])
    Assert.strictEquals(yield* Clock.currentTimeMillis, time)
    Assert.equals(yield* TestConcurrent.run(delay, timed, { replay: report.schedule }), report)
    for (const steps of [[], [[1, 0], [0, 4000]], [...report.schedule.steps, [1, 0]]] as const) {
      const stale = yield* TestConcurrent.run(delay, timed, { replay: { version: 1, steps } })
      Assert.equals(stale.verdict, { _tag: "Inconclusive", reason: "StaleSchedule" })
    }
  })

  yield* Test.test("distinguishes invariant, fixture and assertion failures from histories")(function*() {
    const input = Arbitrary.Constant(scenario)
    const invariant = yield* TestConcurrent.run(scenario, {
      ...spec,
      execute: Effect.succeed,
      invariant: () => Effect.succeed(false)
    })
    Assert.equals(invariant.verdict, { _tag: "Invariant", phase: "setup" })
    const setup = errorOf(
      yield* Test.run(
        Test.concurrent("law")(input, atomic, { fixture: Layer.effect(Counter, Effect.fail("unavailable")) })
      )
    )
    Assert.strictEquals(setup.diagnostic?.outcome, "SetupFailed")
    Assert.isUndefined(setup.check)
    const cleanup = errorOf(
      yield* Test.run(
        Test.concurrent("law")(input, atomic, {
          fixture: Layer.effect(Counter, Effect.acquireRelease(Ref.make(0), () => Effect.die("close")))
        })
      )
    )
    Assert.strictEquals(cleanup.diagnostic?.outcome, "CleanupFailed")
    const assertion = errorOf(
      yield* Test.run(
        Test.concurrent("law")(input, {
          ...spec,
          execute: (n) =>
            Effect.sync(() => {
              Assert.strictEquals(n, -1)
              return n
            })
        })
      )
    )
    Assert.strictEquals(assertion.diagnostic?.outcome, "AssertionFailed")
    Assert.isUndefined(assertion.check)
    const foreign = yield* Queue.unbounded<number>()
    const blocked = yield* TestConcurrent.run(scenario, { ...spec, execute: () => Queue.take(foreign) })
    Assert.equals(blocked.verdict, { _tag: "Inconclusive", reason: "External" })
  })

  yield* Test.test("stops at an exhausted bound without shrinking or publishing a counterexample")(function*() {
    let builds = 0
    const fixture = Layer.effect(
      Counter,
      Effect.suspend(() => {
        builds++
        return Ref.make(0)
      })
    )
    const law = Test.concurrent("law")(programs, atomic, { seed: 1, size: 28, fixture, limits: { maxStates: 0 } })
    const error = errorOf(yield* Test.run(law))
    Assert.hasTag(error.result, "Inconclusive")
    Assert.strictEquals(error.result.reason, "States")
    Assert.strictEquals(error.diagnostic?.attempts, 0)
    Assert.strictEquals(builds, 1)
    Assert.isUndefined(error.check)
  })

  yield* Test.test("reports bounded stalls and rejects uncontrolled waits without a replay token")(function*() {
    const blocked = yield* Deferred.make<number>()
    const effect = Test.concurrent({ label: "law", failing: true })(Arbitrary.Constant(scenario), {
      ...spec,
      execute: () => Deferred.await(blocked)
    })
    const error = errorOf(yield* Test.run(effect))
    Assert.hasTag(error.result, "Inconclusive")
    Assert.strictEquals(error.result.reason, "Stalled")
    Assert.isUndefined(error.check)
    Assert.includes(error.message, "inconclusive")
    const external = yield* TestConcurrent.run(scenario, {
      ...spec,
      execute: () => Effect.promise(() => Promise.resolve(1))
    })
    Assert.equals(external.verdict, { _tag: "Inconclusive", reason: "External" })
  })

  yield* Test.test({ label: "drives finite scoped releases outside the recorded schedule", timeout: 1500 })(
    function*() {
      const single = { actors: [[1]], choices: [] }
      let released = 0
      const model = {
        ...spec,
        execute: () =>
          Effect.acquireRelease(
            Effect.succeed(1),
            () => Effect.andThen(Effect.sleep(10), Effect.sync(() => released++))
          )
      }
      const first = yield* TestConcurrent.run(single, model)
      Assert.hasTag(first.verdict, "Linearizable")
      Assert.equals(first.schedule.steps, [[1, 0]])
      const again = yield* TestConcurrent.run(single, model, { replay: first.schedule })
      Assert.equals(again, first)
      Assert.strictEquals(released, 2)
    }
  )

  yield* Test.test("keeps cancellation defects and compound operation failures")(function*() {
    const single = { actors: [[1]], choices: [] }
    const limited = yield* Effect.exit(TestConcurrent.run(single, {
      ...spec,
      execute: () => Effect.ensuring(Effect.as(Effect.sleep(10000), 1), Effect.die("close"))
    }, { maxSteps: 1 }))
    Assert.hasTag(limited, "Failure")
    Assert.strictEquals(Cause.squash(limited.cause), "close")
    const law = Test.concurrent({ label: "law", failing: true })(Arbitrary.Constant(single), {
      ...spec,
      execute: () => Effect.andThen(Effect.addFinalizer(() => Effect.die("release")), Effect.die("operation"))
    })
    const error = errorOf(yield* Test.run(law))
    Assert.strictEquals(error.diagnostic?.outcome, "OperationFailed")
    Assert.equals(error.diagnostic?.cleanup, ["release"])
    Assert.isUndefined(error.check)
  })

  yield* Test.test("interrupts sleeping actors and detached work before returning")(function*() {
    let cleaned = 0
    const sleep = Effect.ensuring(
      Effect.sleep(10000),
      Effect.andThen(Effect.yieldNow, Effect.andThen(Effect.sleep(1234), Effect.sync(() => cleaned++)))
    )
    const limited = yield* TestConcurrent.run(scenario, { ...spec, execute: () => Effect.as(sleep, 1) }, {
      maxSteps: 2
    })
    Assert.equals(limited.verdict, { _tag: "Inconclusive", reason: "Steps" })
    Assert.strictEquals(cleaned, 2)
    const detached = yield* TestConcurrent.run(scenario, {
      ...spec,
      execute: () => Effect.as(Effect.forkDetach(sleep, { startImmediately: true }), 1)
    })
    Assert.equals(detached.verdict, { _tag: "Inconclusive", reason: "External" })
    Assert.strictEquals(cleaned, 3)
  })

  yield* Test.test("propagates caller cancellation and releases the interrupted actor")(function*() {
    const started = yield* Deferred.make<void>()
    let released = 0
    const fiber = yield* Effect.forkChild(TestConcurrent.run({ actors: [[1]], choices: [] }, {
      ...spec,
      execute: () =>
        Effect.ensuring(
          Effect.andThen(Deferred.succeed(started, undefined), Effect.forever(Effect.yieldNow)),
          Effect.andThen(Effect.sleep(10), Effect.sync(() => released++))
        )
    }))
    yield* Deferred.await(started)
    yield* Fiber.interrupt(fiber)
    Assert.isTrue(Exit.isFailure(yield* Fiber.await(fiber)))
    Assert.strictEquals(released, 1)
  })
})
