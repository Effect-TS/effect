import { Arbitrary, Cause, Effect, Layer, Redacted, Schema } from "effect"
import { Assert, Test, TestModel, TestProperty } from "effect/testing"
import { TestReporter, TestResult } from "effect/testing/runner"

const options = { seed: 0, size: 20, runs: 1, traceShrinks: true }
const twoBugs = TestModel.commands({
  initial: 0,
  commands: ["a", "b"].map((name) => TestModel.command({ name, run: () => Effect.fail(name) }))
})

export default Test.root("Check diagnostics")(function*() {
  yield* Test.test("counts all shrink attempts and traces decisions only when requested")(function*() {
    const law = ([xs]: readonly [ReadonlyArray<number>]) => xs.length === 0
    const schema = [Schema.Array(Schema.Int)] as const
    const first = yield* Effect.flip(TestProperty.check(schema, law, { ...options, seed: "roundtrip" }))
    Assert.hasTag(first.result, "Falsified")
    const diagnostic = Assert.present(first.diagnostic)
    Assert.equals([diagnostic.runs, diagnostic.discards, diagnostic.attempts, diagnostic.reductions], [1, 0, 11, 5])
    Assert.equals(diagnostic.initial, first.result.initialInput)
    Assert.equals(diagnostic.reduced, [[0]])
    Assert.equals(diagnostic.trace?.map((step) => step.outcome), [
      "Passed",
      "Accepted",
      "Passed",
      "Accepted",
      "Passed",
      "Accepted",
      "Passed",
      "Accepted",
      "Passed",
      "Accepted",
      "Passed"
    ])
    Assert.isFalse(diagnostic.truncated)
    const plain = yield* Effect.flip(TestProperty.check(schema, law, { seed: "roundtrip", size: 20, runs: 1 }))
    Assert.equals(plain.result, first.result)
    Assert.isUndefined(plain.diagnostic?.trace)
    const replay = yield* Effect.flip(
      TestProperty.check(schema, law, { replay: first.result.replay, traceShrinks: true })
    )
    Assert.equals(replay.diagnostic?.trace?.map((step) => step.outcome), [
      "Skipped",
      "Accepted",
      "Skipped",
      "Accepted",
      "Skipped",
      "Accepted",
      "Skipped",
      "Accepted",
      "Skipped",
      "Accepted"
    ])
    Assert.equals(replay.diagnostic?.reduced, diagnostic.reduced)
    const changed = yield* Effect.flip(TestProperty.check(schema, ([xs]) => xs.length < 4, {
      replay: first.result.replay,
      traceShrinks: true
    }))
    const mismatch = Assert.present(changed.diagnostic)
    Assert.equals([mismatch.reason, mismatch.runs, mismatch.attempts, mismatch.reductions], ["ShrinkPassed", 1, 4, 1])
  })

  yield* Test.test("caps the trace independently of the shrink budget")(function*() {
    const error = yield* Effect.flip(TestProperty.check([Schema.Array(Schema.Int)], ([xs]) => xs.length < 7, {
      ...options,
      size: 40,
      maxShrinks: 50
    }))
    const d = Assert.present(error.diagnostic)
    Assert.strictEquals(d.attempts, 50)
    Assert.strictEquals(d.trace?.length, 24)
    Assert.isTrue(d.truncated)
    Assert.notIncludes(error.message, "Shrink 1:")
    const rendered = TestReporter.failure({
      kind: "test",
      file: "laws.ts",
      job: 0,
      error: { name: "CheckError", message: error.message, diagnostic: d }
    })
    Assert.includes(rendered, "Shrink 1:")
    Assert.includes(rendered, "26 more shrink attempts")
    Assert.isTrue(new TextEncoder().encode(JSON.stringify(d)).length < 32768)
  })

  yield* Test.test("distinguishes exhaustion and stale replay from falsification")(function*() {
    const none = Arbitrary.filter(Arbitrary.Constant(1), () => false)
    const exhausted = yield* Effect.flip(TestProperty.check([none], () => false, { maxDiscards: 2 }))
    Assert.equals(exhausted.diagnostic, {
      kind: "property",
      outcome: "Exhausted",
      runs: 0,
      discards: 3,
      attempts: 0,
      reductions: 0,
      truncated: false
    })
    const stale = yield* Effect.flip(TestProperty.check([Schema.Int], () => false, { replay: "bad" }))
    Assert.equals(stale.diagnostic, {
      kind: "property",
      outcome: "ReplayMismatch",
      reason: "InvalidReplay",
      runs: 0,
      discards: 0,
      attempts: 0,
      reductions: 0,
      truncated: false
    })
  })

  yield* Test.test("keeps the first bug and rejected Exit even when release also fails")(function*() {
    const release = Layer.effectDiscard(Effect.addFinalizer(() => Effect.die("release failed")))
    for (const fixture of [undefined, release]) {
      const error = yield* Effect.flip(TestModel.check(twoBugs, { ...options, fixture }))
      const d = Assert.present(error.diagnostic)
      Assert.equals(d.model, {
        phase: "Postcondition",
        step: 1,
        command: "a",
        reference: 17,
        before: 0,
        after: 0,
        exit: { _tag: "Failure", value: "a" }
      })
      Assert.equals(d.trace?.[0].outcome, "DifferentFailure")
      Assert.equals(d.cleanup, fixture === undefined ? undefined : ["release failed"])
      Assert.includes(error.message, "Model falsified at step 1 \"a\" (Postcondition)")
      if (fixture) Assert.includes(error.message, "Cleanup failed: \"release failed\"")
    }
  })

  yield* Test.test("distinguishes failed setup, release and the initial invariant")(function*() {
    const empty = TestModel.commands({
      initial: 0,
      commands: [TestModel.command({ name: "noop", run: () => Effect.void })]
    })
    const setup = yield* Effect.flip(
      TestModel.check(empty, { ...options, fixture: Layer.effectDiscard(Effect.fail("build")) })
    )
    Assert.strictEquals(setup.diagnostic?.outcome, "SetupFailed")
    const release = yield* Effect.flip(TestModel.check(empty, {
      ...options,
      fixture: Layer.effectDiscard(Effect.addFinalizer(() => Effect.die("finalize")))
    }))
    Assert.strictEquals(release.diagnostic?.outcome, "CleanupFailed")
    const invariant = yield* Effect.flip(TestModel.check(
      TestModel.commands({
        initial: 3,
        invariant: () => false,
        commands: [TestModel.command({ name: "noop", run: () => Effect.void })]
      }),
      { ...options, size: 0 }
    ))
    Assert.equals(invariant.diagnostic?.model, { phase: "Invariant", step: 0, after: 3 })
    Assert.includes(invariant.message, "initial invariant")
  })

  yield* Test.test("shows command arguments, transitions and a redacted observation")(function*() {
    const commands = TestModel.commands({
      initial: new Map<string, number>(),
      commands: [TestModel.command({
        name: "write",
        args: () => Arbitrary.Constant({ key: "a", n: 2 }),
        next: (model: ReadonlyMap<string, number>, args) => new Map(model).set(args.key, args.n),
        run: () => Effect.succeed(Redacted.make("NEVER_PRINT")),
        postcondition: () => false
      })]
    })
    const error = yield* Effect.flip(TestModel.check(commands, options))
    const model = Assert.present(error.diagnostic?.model)
    Assert.equals(model.args, { key: "a", n: 2 })
    Assert.equals(model.before, { _tag: "Map", entries: [] })
    Assert.equals(model.after, { _tag: "Map", entries: [["a", 2]] })
    Assert.equals(model.exit, { _tag: "Success", value: "<redacted>" })
    const wire = yield* Schema.encodeEffect(Schema.toCodecJson(TestProperty.CheckError))(error)
    Assert.notIncludes(JSON.stringify(wire), "NEVER_PRINT")
    Assert.notIncludes(error.message, "NEVER_PRINT")
  })

  yield* Test.test("keeps a short error stack without serializing the raw nested cause")(function*() {
    const failure = new Error("boom", { cause: Redacted.make("NEVER_PRINT") })
    failure.stack = "Error: boom\n    at law (law.ts:1:2)"
    const error = yield* Effect.flip(TestProperty.check([Arbitrary.Constant(1)], () => Effect.fail(failure)))
    const codec = Schema.toCodecJson(TestProperty.CheckError)
    const wire = yield* Schema.encodeEffect(codec)(error)
    Assert.notIncludes(JSON.stringify(wire), "NEVER_PRINT")
    const decoded = yield* Schema.decodeUnknownEffect(codec)(wire)
    Assert.instanceOf(decoded.cause, Error)
    Assert.strictEquals(decoded.cause.stack, failure.stack)
    Assert.strictEquals(error.cause, failure)
  })

  yield* Test.test("bounds large examples, preserves replay and redacts every serialized copy")(function*() {
    let reads = 0
    const data = {
      secret: Redacted.make("NEVER_PRINT"),
      cycle: {} as unknown,
      get lazy() {
        reads++
        return "NEVER_PRINT"
      },
      toJSON() {
        reads++
        return "NEVER_PRINT"
      },
      large: "🎲".repeat(20000)
    }
    data.cycle = data
    const error = yield* Effect.flip(TestProperty.check([Arbitrary.Constant(data)], () => Effect.fail(data), options))
    Assert.hasTag(error.result, "Falsified")
    const codec = Schema.toCodecJson(TestResult.FailureCause)
    const encoded = yield* Schema.encodeEffect(codec)(Cause.fail(error))
    const json = JSON.stringify(encoded)
    Assert.notIncludes(json, "NEVER_PRINT")
    Assert.includes(json, "<redacted>")
    Assert.includes(json, "[Circular]")
    Assert.includes(json, "<accessor>")
    Assert.isTrue(new TextEncoder().encode(json).length < 32768)
    const decoded = Cause.squash(yield* Schema.decodeUnknownEffect(codec)(JSON.parse(json)))
    Assert.instanceOf(decoded, TestProperty.CheckError)
    Assert.hasTag(decoded.result, "Falsified")
    Assert.strictEquals(decoded.result.replay, error.result.replay)
    Assert.equals(decoded.diagnostic, error.diagnostic)
    Assert.isTrue(Assert.present(decoded.diagnostic).truncated)
    Assert.includes(decoded.message, "Diagnostic truncated")
    Assert.strictEquals(reads, 0)
  })
})
