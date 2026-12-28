import { Arbitrary, Cause, Context, Data, Effect, Layer } from "effect"
import { Assert, Test, TestModel, TestProperty } from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { failureOf, outcomes } from "./support.ts"

class Counter extends Context.Service<Counter, { value: number }>()("model/Counter") {}

export default Test.root("Test.model")(function*() {
  yield* Test.test("shares the test layer but rebuilds the fixture for every sequence")(function*() {
    let builds = 0
    let releases = 0
    let attempts = 0
    const fixture = Layer.effect(
      Counter,
      Effect.acquireRelease(
        Effect.sync(() => {
          builds++
          return { value: 0 }
        }),
        () => Effect.sync(() => releases++)
      )
    )
    const layer = Layer.effectDiscard(Effect.sync(() => attempts++))
    const sequences = TestModel.commands({
      initial: 0,
      commands: [
        TestModel.command({
          name: "increment",
          next: (n: number) => n + 1,
          run: () => Counter.useSync((counter) => ++counter.value)
        })
      ],
      invariant: (n) => Counter.useSync((counter) => counter.value === n)
    })
    const report = yield* Test.run(
      Test.model({ label: "counter", runs: 12, layer })(sequences, { fixture, concurrency: 3 })
    )
    Assert.equals(outcomes(report), { counter: "Succeeded" })
    Assert.equals([attempts, builds, releases], [1, 12, 12])
  })

  yield* Test.test("matches the exact occurrence and successful exit of a repeated command")(function*() {
    const law = (index: number, value: number) =>
      Test.model("law")(
        TestModel.commands({
          initial: 0,
          minCommands: 2,
          maxCommands: 2,
          commands: [TestModel.command({
            name: "inc",
            next: (n: number) => n + 1,
            run: () => Effect.succeed(value),
            postcondition: (n) => n !== index
          })]
        }),
        { seed: 0, runs: 1, size: 2 }
      )
    const failed = (report: TestReport.Report) => {
      const error = Cause.squash(failureOf(TestReport.test(report, ["law"])?.result).cause)
      Assert.instanceOf(error, TestProperty.CheckError)
      return error
    }
    const first = failed(yield* Test.run(law(0, 1)))
    Assert.hasTag(first.result, "Falsified")
    const checkReplay = {
      version: 1,
      project: "unit",
      file: "law.ts",
      id: TestExecutor.idOf(["law"]),
      check: Assert.present(first.check),
      recipe: Assert.present(first.result.replay)
    } as const
    for (const changed of [law(1, 1), law(0, 2)]) {
      Assert.equals(failed(yield* Test.run(changed, { checkReplay })).result, {
        _tag: "ReplayMismatch",
        reason: "InputOrFailureChanged"
      })
    }
  })

  yield* Test.test("a different error in the same command is a replay mismatch")(function*() {
    class ReadError extends Data.TaggedError("ReadError")<{ readonly reason: string }> {}
    const model = (reason: string) =>
      Test.model("store")(
        TestModel.commands({
          initial: 0,
          commands: [TestModel.command({ name: "read", run: () => Effect.fail(new ReadError({ reason })) })]
        }),
        { seed: 0, size: 20, runs: 1 }
      )
    const errorOf = (report: TestReport.Report) => {
      const found = Cause.findError(failureOf(TestReport.test(report, ["store"])?.result).cause)
      Assert.isSuccess(found)
      Assert.instanceOf(found.success, TestProperty.CheckError)
      return found.success
    }
    const error = errorOf(yield* Test.run(model("missing")))
    Assert.hasTag(error.result, "Falsified")
    const replay = yield* Test.run(model("unavailable"), {
      checkReplay: {
        version: 1,
        project: "unit",
        file: "store.ts",
        id: TestExecutor.idOf(["store"]),
        check: Assert.present(error.check),
        recipe: Assert.present(error.result.replay)
      }
    })
    Assert.equals(errorOf(replay).result, { _tag: "ReplayMismatch", reason: "InputOrFailureChanged" })
  })

  yield* Test.test("fixture failures are not replayable model counterexamples")(function*() {
    const sequences = TestModel.commands({
      initial: 0,
      commands: [TestModel.command({ name: "op", run: () => Effect.void, postcondition: () => false })]
    })
    for (
      const fixture of [
        Layer.effectDiscard(Effect.fail("setup")),
        Layer.effectDiscard(Effect.addFinalizer(() => Effect.die("cleanup")))
      ]
    ) {
      const report = yield* Test.run(Test.model("bad fixture")(sequences, { fixture, seed: 0, size: 20, runs: 1 }))
      const found = Cause.findError(failureOf(TestReport.test(report, ["bad fixture"])?.result).cause)
      Assert.isSuccess(found)
      Assert.instanceOf(found.success, TestProperty.CheckError)
      Assert.isUndefined(found.success.check)
      Assert.isUndefined(found.success.reproduced)
    }
  })

  yield* Test.test("closes the sequence scope on failure, shrinking and replay")(function*() {
    let runs = 0
    let releases = 0
    const sequences = TestModel.commands({
      initial: 0,
      commands: [
        TestModel.command({
          name: "fail",
          args: () => Arbitrary.Constant(1),
          run: () => Effect.acquireRelease(Effect.sync(() => ++runs), () => Effect.sync(() => releases++)),
          postcondition: () => false
        })
      ]
    })
    const error = yield* Effect.flip(TestModel.check(sequences, { seed: 0, size: 20, runs: 1 }))
    Assert.equals(error.result._tag, "Falsified")
    if (error.result._tag !== "Falsified") return
    Assert.isTrue(error.result.shrinks > 0)
    Assert.equals(runs, releases)
    const original = runs
    const replayed = yield* Effect.flip(TestModel.check(sequences, { replay: error.result.replay }))
    Assert.equals(replayed.result._tag, "Falsified")
    Assert.equals(runs, original + 1 + error.result.shrinks)
    Assert.equals(runs, releases)
  })
})
