import { Arbitrary, Cause, Config, Context, Data, Deferred, Effect, Fiber, Layer, Random, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestProperty, TestRandom } from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { failureOf, makeNotes, outcomes } from "./support.ts"

const boundedInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
const wideInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10000 }))

const checkErrorOf = (report: TestReport.Report, labels: ReadonlyArray<string>): TestProperty.CheckError => {
  const found = Cause.findError(failureOf(TestReport.test(report, labels)?.result).cause)
  Assert.isSuccess(found)
  const error = found.success
  Assert.instanceOf(error, TestProperty.CheckError)
  return error
}

class Multiplier extends Context.Service<Multiplier, number>()("test/Multiplier") {
  static readonly layer = Layer.succeed(Multiplier, 2)
}

export default Test.root("Property")(function*() {
  // L1
  yield* Test.suite("passing properties")(function*() {
    const rows: ReadonlyArray<readonly [string, (label: string) => Test.Spec<never>]> = [
      [
        "tuple of Schemas returning boolean",
        (label) => Test.prop({ label, runs: 25 })([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)
      ],
      [
        "record of Schemas returning nothing",
        (label) =>
          Test.prop({ label, runs: 25 })({ a: Schema.Int, b: Schema.Int }, ({ a, b }) => {
            Assert.strictEquals(a + b, b + a)
          })
      ],
      [
        "tuple of arbitraries returning an Effect of boolean",
        (label) =>
          Test.prop({ label, runs: 25 })(
            [Arbitrary.schema(Schema.Int), Arbitrary.Constant(0)],
            ([n, zero]) => Effect.succeed(n + zero === n)
          )
      ],
      [
        "record of Schema and arbitrary returning an Effect of void",
        (label) =>
          Test.prop({ label, runs: 25 })(
            { n: Schema.Int, even: Arbitrary.map(Arbitrary.schema(boundedInt), (x) => x * 2) },
            ({ even, n }) =>
              Effect.sync(() => {
                Assert.equals(even % 2, 0)
                Assert.equals(n + even - even, n)
              })
          )
      ],
      [
        "tuple of Schemas with generator function returning boolean",
        (label) =>
          Test.prop({ label, runs: 25 })([Schema.Int, Schema.Int], function*([a, b]) {
            const sum = yield* Effect.succeed(a + b)
            return sum === b + a
          })
      ],
      [
        "record of Schemas with generator function returning nothing",
        (label) =>
          Test.prop({ label, runs: 25 })({ a: Schema.Int, b: Schema.Int }, function*({ a, b }) {
            const sum = yield* Effect.succeed(a + b)
            Assert.strictEquals(sum, b + a)
          })
      ]
    ]

    for (const [kind, makeProp] of rows) {
      yield* makeProp(`a passing property holds for ${kind}`)
    }
  })

  yield* Test.test("keeps a violation when its generation recipe exceeds the replay budget")(function*() {
    const spec = Test.prop("p")([Arbitrary.Constant(1)], () => false, { runs: 1, size: 100_001 })
    const error = checkErrorOf(yield* Test.run(spec), ["p"])
    Assert.hasTag(error.result, "Falsified")
    Assert.isTrue(error.isViolation)
    Assert.equals(error.result.shrunkInput, [1])
    Assert.strictEquals(error.result.replay, null)
    Assert.isUndefined(error.check)
    Assert.includes(error.message, "Replay unavailable")
    Assert.notIncludes(error.message, "Replay:")
    const invalid = yield* Effect.flip(TestProperty.check([Schema.Int], () => true, { replay: error.result.replay }))
    Assert.equals(invalid.result, { _tag: "ReplayMismatch", reason: "InvalidReplay" })
  })

  // L2
  yield* Test.suite("failing properties")(function*() {
    const rows: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
      ["returned false", Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], ([n]) => n < 5)],
      [
        "threw",
        Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], ([n]) => {
          if (n >= 5) throw new Error("too big")
        })
      ],
      [
        "returned a failing Effect",
        Test.prop({ label: "p", seed: 1, runs: 50 })(
          [boundedInt],
          ([n]) => n < 5 ? Effect.void : Effect.fail("too big")
        )
      ],
      [
        "generator failed",
        Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], function*([n]) {
          if (n >= 5) return yield* Effect.fail("too big")
        })
      ],
      [
        "generator threw",
        Test.prop({ label: "p", seed: 1, runs: 50 })([boundedInt], function*([n]) {
          yield* Effect.void
          if (n >= 5) throw new Error("too big")
        })
      ]
    ]

    for (const [kind, spec] of rows) {
      yield* Test.test(`a property that ${kind} fails with CheckError holding its shrunk input`)(function*() {
        const report = yield* Test.run(spec)
        Assert.equals(outcomes(report), { p: "Failed" })
        const error = checkErrorOf(report, ["p"])
        Assert.hasTag(error.result, "Falsified")
        Assert.equals(error.result.shrunkInput, [5])
      })
    }
  })

  // L3
  yield* Test.suite("CheckError cause and replay")(function*() {
    yield* Test.test("a CheckError of a property that threw has that error as cause and says how to replay it")(
      function*() {
        const boom = new Error("exploded")
        const report = yield* Test.run(
          Test.prop({ label: "throws", seed: 1, runs: 50 })([boundedInt], ([n]) => {
            if (n >= 5) throw boom
          })
        )
        const error = checkErrorOf(report, ["throws"])
        Assert.strictEquals(error.cause, boom)
        Assert.hasTag(error.result, "Falsified")
        Assert.includes(error.message, `Replay: ${error.result.replay}`)
        const replayed = yield* Effect.flip(
          TestProperty.check([boundedInt], ([n]) => {
            if (n >= 5) throw boom
          }, { replay: error.result.replay })
        )
        Assert.hasTag(replayed.result, "Falsified")
        Assert.equals(replayed.result.shrunkInput, error.result.shrunkInput)
      }
    )

    yield* Test.test("a CheckError of a property that failed has that error as cause and says how to replay it")(
      function*() {
        const report = yield* Test.run(
          Test.prop({ label: "fails", seed: 1, runs: 50 })(
            [boundedInt],
            ([n]) => n < 5 ? Effect.void : Effect.fail("bad value")
          )
        )
        const error = checkErrorOf(report, ["fails"])
        Assert.strictEquals(error.cause, "bad value")
        Assert.hasTag(error.result, "Falsified")
        Assert.includes(error.message, `Replay: ${error.result.replay}`)
      }
    )

    yield* Test.test("a CheckError of a property that returned false has no cause and says how to replay it")(
      function*() {
        const report = yield* Test.run(
          Test.prop({ label: "false", seed: 1, runs: 50 })([boundedInt], ([n]) => n < 5)
        )
        const error = checkErrorOf(report, ["false"])
        Assert.isUndefined(error.cause)
        Assert.includes(error.message, "It returned false")
        Assert.hasTag(error.result, "Falsified")
        Assert.includes(error.message, `Replay: ${error.result.replay}`)
      }
    )
  })

  yield* Test.suite("targeted replay")(function*() {
    const target = (error: TestProperty.CheckError) => {
      Assert.hasTag(error.result, "Falsified")
      return {
        version: 1 as const,
        project: "unit",
        file: "law.ts",
        id: TestExecutor.idOf(["law"]),
        check: Assert.present(error.check),
        recipe: Assert.present(error.result.replay)
      }
    }
    const label = { label: "law", seed: 123 }
    yield* Test.test("requires the same typed failure payload")(function*() {
      class Bad extends Data.TaggedError("Bad")<{ readonly code: number }> {}
      const law = (code: number) => Test.prop(label)([Schema.Literal(1)], () => Effect.fail(new Bad({ code })))
      const checkReplay = target(checkErrorOf(yield* Test.run(law(1)), ["law"]))
      Assert.isTrue(checkErrorOf(yield* Test.run(law(1), { checkReplay }), ["law"]).reproduced)
      Assert.equals(checkErrorOf(yield* Test.run(law(2), { checkReplay }), ["law"]).result, {
        _tag: "ReplayMismatch",
        reason: "InputOrFailureChanged"
      })
    })
    yield* Test.test("requires the same collection data, input hash and evidence version")(function*() {
      const law = (n: number) => Test.prop(label)([Arbitrary.Constant(new Map([["key", n]]))], () => false)
      const replay = target(checkErrorOf(yield* Test.run(law(1)), ["law"]))
      const unchanged = checkErrorOf(yield* Test.run(law(1), { checkReplay: replay }), ["law"])
      Assert.isTrue(unchanged.reproduced)
      for (
        const [n, check, reason] of [
          [2, replay.check, "InputOrFailureChanged"],
          [1, { ...replay.check, inputHash: "0000000000000000" }, "InputOrFailureChanged"],
          [1, { ...replay.check, evidence: 2 }, "LegacyEvidence"],
          [1, { ...replay.check, evidence: undefined }, "LegacyEvidence"]
        ] as const
      ) {
        const error = checkErrorOf(yield* Test.run(law(n), { checkReplay: { ...replay, check } }), ["law"])
        Assert.equals(error.result, { _tag: "ReplayMismatch", reason })
      }
      const clipped = Test.prop(label)([Arbitrary.Constant("x".repeat(4097))], () => false)
      Assert.isUndefined(checkErrorOf(yield* Test.run(clipped), ["law"]).check)
    })

    yield* Test.test("isolates fixture and body randomness from generation, skipped siblings and prior runs")(
      function*() {
        for (const seed of [undefined, "roundtrip"]) {
          const draws: Array<readonly [number, number]> = []
          const fixture = Layer.effect(Multiplier, Random.nextInt)
          const law = Test.prop(label)([Schema.Array(Schema.Int)], function*([xs]) {
            const a = yield* Multiplier
            const b = yield* Random.nextInt
            draws.push([a, b])
            if (xs.length > 0) return yield* Effect.fail([a, b])
          }, { runs: 30, size: 20, seed, fixture, traceShrinks: true })
          const first = checkErrorOf(yield* Test.run(law), ["law"])
          const checkReplay = target(first)
          const pair = first.cause
          Assert.isTrue(new Set(draws.map(([n]) => n)).size > 1)
          const replayed = checkErrorOf(yield* Test.run(law, { checkReplay }), ["law"])
          Assert.isTrue(replayed.reproduced)
          Assert.equals(replayed.cause, pair)
          if (seed) Assert.isTrue(replayed.diagnostic?.trace?.some((step) => step.outcome === "Skipped"))
        }
      }
    )

    yield* Test.test("retries restart the first sample and exact replay runs it only once")(function*() {
      const seen: Array<number> = []
      const law = Test.prop({ ...label, retries: 1 })([Arbitrary.Constant(1)], function*() {
        const draw = yield* Random.nextInt
        seen.push(draw)
        return yield* Effect.fail(draw)
      })
      const first = checkErrorOf(yield* Test.run(law), ["law"])
      const checkReplay = target(first)
      const replay = checkErrorOf(yield* Test.run(law, { checkReplay }), ["law"])
      Assert.isTrue(replay.reproduced)
      Assert.equals(seen, [seen[0], seen[0], seen[0]])
    })

    yield* Test.test("respects an explicitly supplied Random service")(function*() {
      let next = 0
      const custom = { nextIntUnsafe: () => ++next, nextDoubleUnsafe: () => 0.25 }
      const run = TestProperty.check([Schema.Int], function*() {
        yield* Random.nextInt
      }, { seed: 1, runs: 3 })
      yield* Effect.provideService(run, Random.Random, custom)
      Assert.strictEquals(next, 3)
    })

    yield* Test.test("restarts the fed prefix and leaves the enclosing random service intact")(function*() {
      yield* TestRandom.feedInts(42)
      const seen: Array<number> = []
      yield* TestProperty.check([Schema.Int], function*() {
        seen.push(yield* Random.nextInt)
      }, { seed: 1, runs: 3, concurrency: 2 })
      Assert.equals(seen, [42, 42, 42])
      Assert.strictEquals(yield* Random.nextInt, 42)
    })

    yield* Test.test("children keep their trial stream after the next evaluation has finished")(function*() {
      const gate = yield* Deferred.make<void>()
      const children: Array<Fiber.Fiber<number>> = []
      yield* TestRandom.feedInts(11, 12, 13)
      yield* TestProperty.check([Schema.Int], function*() {
        Assert.strictEquals(yield* Random.nextInt, 11)
        if (children.length === 0) {
          children.push(yield* Effect.forkChild(Effect.andThen(Deferred.await(gate), Random.nextInt)))
        } else {
          Assert.strictEquals(yield* Random.nextInt, 12)
        }
      }, { seed: 1, runs: 2 })
      yield* Deferred.succeed(gate, undefined)
      Assert.strictEquals(yield* Fiber.join(children[0]), 12)
      Assert.strictEquals(yield* Random.nextInt, 11)
    })

    yield* Test.test("fixture release sees the trial stream and the normalized body exit")(function*() {
      const releases: Array<readonly [number, unknown]> = []
      const fixture = Layer.effectDiscard(Effect.gen(function*() {
        Assert.strictEquals(yield* Random.nextInt, 11)
        yield* Effect.addFinalizer((exit) =>
          Effect.gen(function*() {
            Assert.hasTag(exit, "Success")
            releases.push([yield* Random.nextInt, exit.value])
          })
        )
      }))
      yield* TestRandom.feedInts(11, 12, 13)
      yield* TestProperty.check([Schema.Int], function*() {
        Assert.strictEquals(yield* Random.nextInt, 12)
      }, { fixture, seed: 1, runs: 2 })
      Assert.equals(releases, [[13, true], [13, true]])
      Assert.strictEquals(yield* Random.nextInt, 11)
    })

    yield* Test.test("fixture acquisition and release cannot satisfy expected failure or replay")(function*() {
      const schema = [Schema.Array(Schema.Int)] as const
      const options = { seed: "roundtrip", size: 20, runs: 1 }
      const original = Test.prop(label)(schema, () => Effect.fail("boom"), options)
      const checkReplay = target(checkErrorOf(yield* Test.run(original), ["law"]))
      for (
        const [fixture, outcome] of [
          [Layer.effectDiscard(Effect.fail("boom")), "SetupFailed"],
          [Layer.effectDiscard(Effect.addFinalizer(() => Effect.die("boom"))), "CleanupFailed"]
        ] as const
      ) {
        const law = Test.prop({ ...label, failing: true })(schema, () => true, { ...options, fixture })
        for (const config of [undefined, { checkReplay }]) {
          const error = checkErrorOf(yield* Test.run(law, config), ["law"])
          Assert.hasTag(error.result, "EvaluationFailed")
          Assert.strictEquals(error.result.reason, outcome)
          Assert.strictEquals(error.diagnostic?.outcome, outcome)
          Assert.strictEquals(error.diagnostic?.attempts, 0)
          Assert.isUndefined(error.check)
          Assert.isUndefined(error.reproduced)
          Assert.notIncludes(error.message, "Replay:")
        }
      }
      let builds = 0
      const fixture = Layer.effectDiscard(Effect.suspend(() => ++builds === 1 ? Effect.void : Effect.fail("setup")))
      const error = yield* Effect.flip(TestProperty.check(schema, () => Effect.fail("body"), { ...options, fixture }))
      Assert.isTrue(builds > 1)
      Assert.strictEquals(error.cause, "body")
      Assert.strictEquals(error.diagnostic?.reductions, 0)
    })

    yield* Test.test("missing or swallowed named checks and invalid searches cannot pass")(function*() {
      const check = (name: string) => TestProperty.check([Schema.Int], () => false, { name })
      const original = Test.test(label)(check("target"))
      const checkReplay = target(checkErrorOf(yield* Test.run(original), ["law"]))
      for (const name of ["target", "other"]) {
        const swallowed = Test.test(label)(Effect.ignore(check(name)))
        const error = checkErrorOf(yield* Test.run(swallowed, { checkReplay }), ["law"])
        Assert.equals(error.result, { _tag: "ReplayMismatch", reason: "CheckNotReached" })
      }
      const expected = Test.prop({ ...label, failing: true })
      const never = Arbitrary.filter(Arbitrary.Constant(0), () => false)
      for (
        const law of [
          expected([never], () => false, { maxDiscards: 1 }),
          expected([Schema.Int], () => false, { replay: "bad" })
        ]
      ) {
        Assert.isFalse(checkErrorOf(yield* Test.run(law), ["law"]).isViolation)
      }
    })

    yield* Test.test("never invokes a custom Error accessor while reporting or certifying a failure")(function*() {
      let accessed = false
      const bad = Object.defineProperty(new Error("body"), "message", {
        get() {
          accessed = true
          throw new Error("inspection")
        }
      })
      const law = Test.prop(label)([Arbitrary.Constant(1)], () => Effect.fail(bad))
      const error = checkErrorOf(yield* Test.run(law), ["law"])
      Assert.hasTag(error.result, "Falsified")
      Assert.hasTag(error.result.failure, "PropertyError")
      Assert.strictEquals(Cause.squash(error.result.failure.error), bad)
      Assert.isUndefined(error.check)
      yield* Schema.encodeEffect(Schema.toCodecJson(TestProperty.CheckError))(error)
      Assert.isFalse(accessed)
    })

    yield* Test.test("detects a fixed law, a changed input and a different assertion")(function*() {
      const check = (n: number, message: string) =>
        Test.prop("law")([Arbitrary.Constant(n)], () => {
          if (message) throw new Error(message)
        })
      const original = checkErrorOf(yield* Test.run(check(1, "first")), ["law"])
      Assert.hasTag(original.result, "Falsified")
      const checkReplay = {
        version: 1 as const,
        project: "unit",
        file: "law.ts",
        id: TestExecutor.idOf(["law"]),
        check: Assert.present(original.check),
        recipe: Assert.present(original.result.replay)
      }
      for (
        const [n, message, reason] of [
          [1, "", "PropertyPassed"],
          [2, "first", "InputOrFailureChanged"],
          [1, "second", "InputOrFailureChanged"]
        ] as const
      ) {
        const error = checkErrorOf(yield* Test.run(check(n, message), { checkReplay }), ["law"])
        Assert.equals(error.result, { _tag: "ReplayMismatch", reason })
      }
    })

    yield* Test.test("interrupting replay cancels the check and runs cleanup exactly once")(function*() {
      const started = yield* Deferred.make<void>()
      let cleaned = 0
      const spec = Test.prop({ label: "hangs", retries: 2 })([Arbitrary.Constant(1)], () =>
        Effect.ensuring(
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
          Effect.sync(() => cleaned++)
        ))
      const fiber = yield* Effect.forkChild(Test.run(spec, {
        checkReplay: {
          version: 1,
          project: "unit",
          file: "law.ts",
          id: TestExecutor.idOf(["hangs"]),
          check: { kind: "property", fingerprint: "0000000000000000" },
          recipe: JSON.stringify([0, "0", 0, 1, [], "ReturnedFalse"])
        }
      }))
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)
      Assert.strictEquals(cleaned, 1)
    })

    yield* Test.test("nested checks need unique names per attempt")(function*() {
      const duplicate = Test.test("nested")(function*() {
        yield* TestProperty.check([Schema.Int], () => true, { name: "twice" })
        yield* TestProperty.check([Schema.Int], () => false, { name: "twice" })
      })
      Assert.equals(checkErrorOf(yield* Test.run(duplicate), ["nested"]).result, {
        _tag: "ReplayMismatch",
        reason: "DuplicateCheck"
      })
      const anonymous = Test.test("anonymous")(TestProperty.check([Schema.Int], () => false))
      Assert.isUndefined(checkErrorOf(yield* Test.run(anonymous), ["anonymous"]).check)
    })
  })

  // L4, L5, L6, L7, L8
  yield* Test.suite("seeds and settings")(function*() {
    // L4
    yield* Test.test("the seed of the test replays the values a property drew")(function*() {
      const first: Array<number> = []
      const firstReport = yield* Test.run(
        Test.prop({ label: "p", runs: 20 })([Schema.Int], ([n]) => {
          first.push(n)
        })
      )
      const p = Assert.present(TestReport.test(firstReport, ["p"]))
      const recorded = Assert.present(TestAnnotation.get(p.annotations, TestAnnotation.seed))

      const second: Array<number> = []
      yield* Test.run(
        Test.prop({ label: "p", runs: 20, seed: recorded })([Schema.Int], ([n]) => {
          second.push(n)
        })
      )
      Assert.equals(second, first)
      Assert.strictEquals(second.length, 20)
    })

    // L5
    yield* Test.test({
      label: "TestProperty.check runs in any test using the test's settings by default",
      runs: 12
    })(function*() {
      let seen = 0
      yield* TestProperty.check([Schema.Int], () => {
        seen++
      })
      Assert.strictEquals(seen, 12)
    })

    yield* Test.test({
      label: "TestProperty.check options win over the test's settings",
      runs: 50,
      shrinks: 50,
      size: 20
    })(function*() {
      let seen = 0
      yield* TestProperty.check([Schema.Int], () => {
        seen++
      }, { runs: 7 })
      Assert.strictEquals(seen, 7)

      let maxLength = 0
      yield* TestProperty.check([Schema.Array(Schema.Int)], ([xs]) => {
        if (xs.length > maxLength) maxLength = xs.length
      }, { size: 0, runs: 20, seed: 1 })
      Assert.strictEquals(maxLength, 0)

      const error = yield* Effect.flip(
        TestProperty.check([wideInt], ([n]) => n < 1, { maxShrinks: 0, seed: 1 })
      )
      Assert.hasTag(error.result, "Falsified")
      Assert.strictEquals(error.result.shrinks, 0)
      Assert.equals(error.result.shrunkInput, error.result.initialInput)
    })

    // L6
    yield* Test.suite("runs")(function*() {
      let count = 0
      yield* Test.beforeEach(Effect.sync(() => void (count = 0)))
      yield* Test.afterEach(Effect.sync(() => Assert.strictEquals(count, 17)))

      yield* Test.prop({ label: "runs controls how many values a property tries", runs: 17 })([Schema.Int], () => {
        count++
      })
    })

    yield* Test.prop({ label: "size: 0 keeps generated arrays empty", runs: 25, size: 0, seed: 1 })(
      [Schema.Array(Schema.Int)],
      ([xs]) => xs.length === 0
    )

    yield* Test.test({ label: "a larger size allows larger generated values", runs: 25, size: 20, seed: 1 })(
      function*() {
        let maxLength = 0
        yield* TestProperty.check([Schema.Array(Schema.Int)], ([xs]) => {
          if (xs.length > maxLength) maxLength = xs.length
        })
        Assert.greaterThan(maxLength, 0)
      }
    )

    yield* Test.test("shrinks controls how far a failing value shrinks")(function*() {
      const noShrinkReport = yield* Test.run(
        Test.prop({ label: "p", seed: 1, runs: 50, shrinks: 0 })([wideInt], ([n]) => n < 1)
      )
      const fullShrinkReport = yield* Test.run(
        Test.prop({ label: "p", seed: 1, runs: 50, shrinks: 100 })([wideInt], ([n]) => n < 1)
      )
      const noShrink = checkErrorOf(noShrinkReport, ["p"]).result
      const fullShrink = checkErrorOf(fullShrinkReport, ["p"]).result
      Assert.hasTag(noShrink, "Falsified")
      Assert.hasTag(fullShrink, "Falsified")
      Assert.strictEquals(noShrink.shrinks, 0)
      Assert.equals(noShrink.shrunkInput, noShrink.initialInput)
      Assert.greaterThan(fullShrink.shrinks, 0)
      Assert.equals(fullShrink.shrunkInput, [1])
    })

    // L7
    yield* Test.prop({
      label: "Test.prop accepts env and layer options",
      env: { OFFSET: "10" },
      layer: Multiplier.layer,
      runs: 10
    })([boundedInt], function*([n]) {
      const offset = yield* Config.Number("OFFSET")
      const mult = yield* Multiplier
      Assert.strictEquals(n * mult + offset, n * 2 + 10)
    })

    yield* Test.test("the samples of a property share one run of its test: one build of its layer, one scope")(
      function*() {
        const { note, notes } = makeNotes()
        const layer = Layer.effect(Multiplier, Effect.as(note("build"), 2))
        const report = yield* Test.run(
          Test.prop({ label: "p", layer, runs: 3, seed: 1 })([boundedInt], function*() {
            yield* Effect.addFinalizer(() => note("release"))
            yield* note("sample")
          })
        )
        Assert.equals({ outcomes: outcomes(report), notes }, {
          outcomes: { p: "Succeeded" },
          notes: ["build", "sample", "sample", "sample", "release", "release", "release"]
        })
      }
    )

    yield* Test.prop({ label: "Test.prop accepts failing: true", failing: true, runs: 5 })([boundedInt], () => false)

    yield* Test.test("Test.prop accepts tags and ignore options")(function*() {
      let ranIgnored = false
      const report = yield* Test.run(
        Test.suite("s")([
          Test.prop({ label: "tagged", tags: ["prop"], runs: 5 })([boundedInt], () => true),
          Test.prop({ label: "ignored", ignore: true, runs: 5 })([boundedInt], () => {
            ranIgnored = true
            return false
          })
        ])
      )
      Assert.equals(outcomes(report), { "s › tagged": "Succeeded", "s › ignored": "Ignored" })
      Assert.isFalse(ranIgnored)
      const tagged = Assert.present(TestReport.test(report, ["s", "tagged"]))
      Assert.equals(TestAnnotation.get(tagged.annotations, TestAnnotation.tagged), ["prop"])
    })

    // L8
    yield* Test.test("a property that fails for every value reports the first failure shrank after one run")(
      function*() {
        const report = yield* Test.run(
          Test.prop({ label: "always-fails", seed: 1, runs: 50 })([boundedInt], () => false)
        )
        const error = checkErrorOf(report, ["always-fails"])
        Assert.hasTag(error.result, "Falsified")
        Assert.strictEquals(error.result.runs, 1)
        Assert.equals(error.result.shrunkInput, [0])
      }
    )
  })
})
