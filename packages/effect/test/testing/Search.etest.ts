import { Arbitrary, Cause, Deferred, Effect, Exit, Fiber, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestModel, TestProperty, TestSearch } from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { failureOf, outcomes } from "./support.ts"

const errorOf = (report: TestReport.Report) => {
  const error = Cause.squash(failureOf(TestReport.test(report, ["law"])?.result).cause)
  Assert.instanceOf(error, TestProperty.CheckError)
  return error
}
const summary = (report: TestReport.Report) =>
  TestAnnotation.get(Assert.present(TestReport.test(report, ["law"])).annotations, TestSearch.summary)
const digit = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 }))
const header = Schema.Tuple([digit, digit, digit])
const parser = ([xs]: readonly [ReadonlyArray<number>]) => {
  for (const [i, value] of [3, 2, 6].entries()) {
    if (xs[i] !== value) return true
    TestSearch.cover("prefix-" + i)
  }
  return false
}
const choices = { strategy: "choices" } as const

export default Test.root("Search")(function*() {
  yield* Test.test("reports observer errors separately and preserves the primary violation")(function*() {
    const fail = () => {
      throw new Error("feedback")
    }
    const search = { ...choices, onSummary: fail, onCorpus: fail, onFeatures: fail }
    const law = (pass: boolean) => Test.prop({ label: "law", failing: true })([digit], () => pass, { runs: 1, search })
    const passing = errorOf(yield* Test.run(law(true)))
    Assert.hasTag(passing.result, "FeedbackFailed")
    Assert.strictEquals(passing.diagnostic?.feedback?.length, 3)
    const failed = errorOf(yield* Test.run(law(false)))
    Assert.hasTag(failed.result, "Falsified")
    Assert.hasTag(failed.result.failure, "ReturnedFalse")
    Assert.strictEquals(failed.diagnostic?.feedback?.length, 2)
    Assert.isUndefined(failed.check)
    const sequences = TestModel.commands({
      initial: 0,
      commands: [TestModel.command({ name: "noop", run: () => Effect.void })]
    })
    const model = Test.model("law")(sequences, { runs: 1, search: { ...choices, stateBucket: fail } })
    const bucket = errorOf(yield* Test.run(model))
    Assert.strictEquals(bucket.diagnostic?.outcome, "FeedbackFailed")
    Assert.strictEquals(bucket.diagnostic?.attempts, 0)
  })

  yield* Test.test("falls back to the exact ordinary draw stream without feedback")(function*() {
    const values: Array<ReadonlyArray<number>> = []
    const spec = (search?: TestSearch.Options) =>
      Test.prop("law")([Schema.Array(Schema.Int)], ([xs]) => {
        values.push(xs)
      }, { seed: 5, runs: 30, search })
    yield* Test.run(spec())
    const ordinary = values.splice(0)
    const result = yield* Test.run(spec(choices))
    Assert.equals(values, ordinary)
    Assert.equals(summary(result), { ...TestSearch.summary.initial, runs: 30 })
  })

  yield* Test.test("repeats seeded edits and replays and promotes a mutation without feedback")(function*() {
    const spec = Test.prop("law")([header], parser, { seed: 0, runs: 300, search: choices })
    const report = yield* Test.run(spec)
    const error = errorOf(report)
    Assert.hasTag(error.result, "Falsified")
    Assert.strictEquals(JSON.parse(Assert.present(error.result.replay)).version, 2)
    Assert.equals(error.result.shrunkInput, [[3, 2, 6]])
    const check = Assert.present(error.check)
    const again = yield* Test.run(spec)
    Assert.equals(summary(again), summary(report))
    Assert.equals(errorOf(again).result, error.result)
    Assert.strictEquals(summary(report).reason, "failure")
    Assert.strictEquals(summary(report).strategy, "choices")
    const id = TestExecutor.idOf(["law"])
    const recipe = Assert.present(error.result.replay)
    const replay = yield* Test.run(Test.prop("law")([header], parser), {
      checkReplay: { version: 1, project: "unit", file: "law.ts", id, recipe, check }
    })
    Assert.isTrue(errorOf(replay).reproduced)
    Assert.equals(summary(replay), TestSearch.summary.initial)
    const saved = yield* Test.run(spec, {
      regressions: [{
        _tag: "Recipe",
        file: "law.ts",
        id,
        kind: "property",
        recipe,
        inputHash: Assert.present(check.inputHash)
      }]
    })
    Assert.hasTag(errorOf(saved).result, "RegressionFailed")
    Assert.equals(summary(saved), TestSearch.summary.initial)
  })

  yield* Test.test("remeasures imported cases and rejects changed inputs before execution")(function*() {
    let corpus: ReadonlyArray<TestSearch.Input> = []
    const seen: Array<number> = []
    const spec = (search: TestSearch.Options) =>
      Test.prop("law")([Schema.Int], ([x]) => {
        seen.push(x)
        TestSearch.cover("low")
      }, { seed: 1, runs: 3, search })
    yield* Test.run(spec({
      ...choices,
      onCorpus: (items) => {
        corpus = items
      }
    }))
    Assert.strictEquals(corpus.length, 1)
    const keys: Array<ReadonlyArray<string>> = []
    const measured = yield* Test.run(spec({ ...choices, initial: corpus, onFeatures: (k) => keys.push(k) }))
    Assert.strictEquals(summary(measured).imported, 1)
    Assert.strictEquals(seen[0], seen[3])
    Assert.strictEquals(keys.length, 3)
    Assert.strictEquals(keys[0].length, 1)
    Assert.notIncludes(JSON.stringify(keys), "low")
    const changed = yield* Test.run(spec({ ...choices, initial: [{ ...corpus[0], inputHash: "0000000000000000" }] }))
    Assert.equals(errorOf(changed).result, { _tag: "ReplayMismatch", reason: "StaleCampaign" })
    Assert.strictEquals(summary(changed).reason, "stale")
    Assert.strictEquals(seen.length, 6)
  })

  yield* Test.test("caps feature and corpus retention and keeps independent draws")(function*() {
    let i = 0
    const report = yield* Test.run(
      Test.prop("law")([Schema.Int], () => {
        TestSearch.cover(String(++i))
        if (i === 100) { for (let j = 0; j < 5000; j++) TestSearch.cover("extra-" + j) }
      }, { seed: 6, runs: 100, search: choices })
    )
    Assert.equals(outcomes(report), { law: "Succeeded" })
    Assert.strictEquals(summary(report).corpus, 64)
    Assert.strictEquals(summary(report).features, 4096)
    Assert.strictEquals(summary(report).mutations, 75)
  })

  yield* Test.test("rebuilds references and observes successful and rejected transitions")(function*() {
    type Handles = ReadonlyArray<TestModel.Reference<number>>
    let uses = 0
    const commands = TestModel.commands<Handles>({
      initial: [],
      commands: [
        TestModel.command({
          name: "create",
          run: () => Effect.succeed(42),
          next: (handles: Handles, _, id) => [...handles, id]
        }),
        TestModel.command({
          name: "use",
          args: (handles: Handles) => handles.length ? Arbitrary.Constant(handles[handles.length - 1]) : undefined,
          precondition: (handles, id) => handles.includes(id),
          run: (id, resolve) => {
            uses++
            return Effect.succeed(resolve(id))
          },
          postcondition: (_, __, exit) => Exit.isSuccess(exit) && exit.value === 42
        }),
        TestModel.command({
          name: "reject",
          run: () => Effect.fail("expected"),
          postcondition: (_, __, exit) => Exit.isFailure(exit)
        })
      ]
    })
    const report = yield* Test.run(
      Test.model("law")(commands, {
        runs: 100,
        seed: 8,
        size: 20,
        search: { strategy: "commands", stateBucket: (m) => m.length ? "some" : "none" }
      })
    )
    Assert.equals(outcomes(report), { law: "Succeeded" })
    Assert.isTrue(uses > 0)
    Assert.strictEquals(summary(report).strategy, "commands")
    Assert.isTrue(summary(report).features > 8)
    Assert.isTrue(summary(report).commandMutations > 0)
  })

  yield* Test.test("isolates edge counts across fibers, evaluations and campaigns")(function*() {
    const keys: Array<ReadonlyArray<string>> = []
    const spec = Test.prop("law")([Schema.Int], function*() {
      yield* Effect.yieldNow
      for (let i = 0; i < 3; i++) Assert.strictEquals(TestSearch.edge("app", 42), 42)
      yield* Effect.andThen(Effect.yieldNow, Effect.sync(() => TestSearch.cover("child"))).pipe(
        Effect.forkChild,
        Effect.flatMap(Fiber.join)
      )
    }, { runs: 5, search: { ...choices, onFeatures: (k) => keys.push(k) } })
    const reports = yield* Effect.all([Test.run(spec), Test.run(spec)], { concurrency: 2 })
    for (const report of reports) Assert.strictEquals(summary(report).features, 3)
    Assert.strictEquals(keys.length, 10)
    for (const k of keys) Assert.equals(k, keys[0])
  })

  yield* Test.test("late child hits cannot reach the next evaluation")(function*() {
    const release = yield* Deferred.make<void>()
    const done = yield* Deferred.make<void>()
    let first = true
    const report = yield* Test.run(
      Test.prop("law")([Schema.Int], function*() {
        if (first) {
          first = false
          yield* Effect.forkDetach(Effect.gen(function*() {
            yield* Deferred.await(release)
            TestSearch.edge("late", true)
            TestSearch.cover("late")
            yield* Deferred.succeed(done, undefined)
          }))
        } else {
          yield* Deferred.succeed(release, undefined)
          yield* Deferred.await(done)
        }
      }, { runs: 2, search: choices })
    )
    Assert.equals(outcomes(report), { law: "Succeeded" })
    Assert.strictEquals(summary(report).features, 0)
  })

  yield* Test.test("reports generator exhaustion separately from evaluation budgets")(function*() {
    const none = Arbitrary.filter(Arbitrary.Constant(1), () => false)
    const report = yield* Test.run(Test.prop("law")([none], () => true, { runs: 10, maxDiscards: 2, search: choices }))
    Assert.hasTag(errorOf(report).result, "Exhausted")
    Assert.equals(summary(report), { ...TestSearch.summary.initial, reason: "exhausted", discards: 3 })
  })

  yield* Test.test("invalid campaign inputs cannot satisfy expected failures")(function*() {
    const report = yield* Test.run(
      Test.prop({ label: "law", failing: true })([Schema.Int], () => false, {
        search: { ...choices, initial: [{ recipe: "{}", inputHash: "" }] }
      })
    )
    Assert.equals(errorOf(report).result, { _tag: "ReplayMismatch", reason: "StaleCampaign" })
  })

  yield* Test.test("stops between evaluations on the live clock and rejects empty campaigns")(function*() {
    const spec = (timeLimitMs: number) =>
      Test.prop("law")(
        [Schema.Int],
        () => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 35))),
        { runs: 100, search: { ...choices, timeLimitMs } }
      )
    const timed = yield* Test.run(spec(25))
    Assert.equals(outcomes(timed), { law: "Succeeded" })
    Assert.strictEquals(summary(timed).reason, "time")
    Assert.strictEquals(summary(timed).runs, 1)
    const empty = yield* Test.run(spec(Number.MIN_VALUE))
    Assert.hasTag(errorOf(empty).result, "Exhausted")
    Assert.strictEquals(summary(empty).reason, "time")
  })

  yield* Test.test("interruption releases the evaluation and cannot publish a pass")(function*() {
    const started = yield* Deferred.make<void>()
    let releases = 0
    const summaries: Array<TestSearch.Summary> = []
    const spec = Test.prop("law")([Schema.Int], () =>
      Effect.ensuring(
        Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
        Effect.sync(() => releases++)
      ), { search: { ...choices, onSummary: (s) => summaries.push(s) } })
    const fiber = yield* Effect.forkChild(Test.run(spec))
    yield* Deferred.await(started)
    yield* Fiber.interrupt(fiber)
    Assert.strictEquals(releases, 1)
    Assert.equals(summaries.map((s) => s.reason), ["interrupted"])
  })

  yield* Test.test("rejects nested, concurrent and invalid timed searches")(function*() {
    const nested = Test.test("law")(TestProperty.check([Schema.Int], () => true, { search: choices }))
    for (
      const spec of [
        nested,
        Test.prop("law")([Schema.Int], () => true, { concurrency: 2, search: choices }),
        Test.prop("law")([Schema.Int], () => true, { search: { ...choices, timeLimitMs: 0 } })
      ]
    ) {
      Assert.equals(errorOf(yield* Test.run(spec)).result, { _tag: "ReplayMismatch", reason: "InvalidSearch" })
    }
  })
})
