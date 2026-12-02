import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  inject,
  it,
  layer,
  type TestContext,
  vi
} from "@effect/vitest"
import { Arbitrary, Effect, Layer, Schema } from "effect"

const expectRuns = (expected: number) => {
  let runs = 0
  return (ctx: TestContext) => {
    if (runs++ === 0) ctx.onTestFinished(() => assert.strictEqual(runs, expected))
  }
}

const passedProvidedRuns = Effect.map(Arbitrary.checkEffect(Arbitrary.Constant(true), () => true), (result) => {
  assert.deepStrictEqual(result, { _tag: "Passed", runs: 7, discards: 0 })
})

// The `@effect/vitest-provide` project sets `provide: { "effect/Arbitrary/CheckDefaults": { runs: 7, size: undefined } }`.
describe("check defaults from Vitest's provide option", { concurrent: false }, () => {
  beforeAll(() => passedProvidedRuns)

  describe("valid provided defaults", () => {
    beforeEach(() => passedProvidedRuns)

    const countPlain = expectRuns(7)
    it.prop("applies to plain property tests", [Schema.Boolean], (_, ctx) => {
      countPlain(ctx)
    })

    const countEffect = expectRuns(7)
    it.effect.prop("applies to Effect property tests", [Schema.Boolean], (_, ctx) =>
      Effect.sync(() => {
        countEffect(ctx)
      }))

    layer(Layer.empty)("layer blocks", (it) => {
      const countLayer = expectRuns(7)
      it.effect.prop("inherits provided defaults in a layer", [Schema.Boolean], (_, ctx) =>
        Effect.sync(() => {
          countLayer(ctx)
        }))
    })

    layer(Layer.succeed(Arbitrary.CheckDefaults, { runs: 2 }))("layer overrides", (it) => {
      const countLayerProp = expectRuns(2)
      it.prop("applies layer defaults to plain property tests", [Schema.Boolean], (_, ctx) => {
        countLayerProp(ctx)
      })

      const events: Array<string> = []
      let scopedRuns = 0
      it.effect.prop(
        "applies layer defaults while scoping each run",
        [Schema.Boolean],
        (_, ctx) => {
          if (scopedRuns++ === 0) {
            ctx.onTestFinished(() => {
              assert.strictEqual(scopedRuns, 2)
              assert.deepStrictEqual(events, ["acquire", "release", "acquire", "release"])
            })
          }
          return Effect.acquireRelease(
            Effect.sync(() => {
              events.push("acquire")
            }),
            () =>
              Effect.sync(() => {
                events.push("release")
              })
          )
        }
      )

      const countPerCall = expectRuns(4)
      it.effect.prop("keeps per-call options above layer defaults", [Schema.Boolean], (_, ctx) =>
        Effect.sync(() => {
          countPerCall(ctx)
        }), { arbitrary: { runs: 4 } })
    })

    it.effect("applies to checks in Effect tests and lets the test override them", () =>
      Effect.gen(function*() {
        yield* passedProvidedRuns
        const overridden = yield* Arbitrary.checkEffect(Arbitrary.Constant(true), () => true).pipe(
          Effect.provideService(Arbitrary.CheckDefaults, { runs: 3 })
        )
        assert.deepStrictEqual(overridden, { _tag: "Passed", runs: 3, discards: 0 })
      }))
  })

  describe("validation", () => {
    const provided = inject("effect/Arbitrary/CheckDefaults") as Record<string, unknown>
    const logged: Array<string> = []
    const collect = (...args: Array<unknown>) => {
      logged.push(args.map(String).join(" "))
    }

    beforeAll(() => {
      vi.spyOn(console, "log").mockImplementation(collect)
      vi.spyOn(console, "error").mockImplementation(collect)
    })
    afterAll(() => vi.restoreAllMocks())

    const testInvalid = (name: string, key: string, value: unknown, restore: () => void) => {
      describe(name, () => {
        beforeAll(() => {
          logged.length = 0
          provided[key] = value
        })
        afterAll(() => {
          restore()
          assert.isTrue(
            logged.some((line) =>
              line.includes("Invalid \"effect/Arbitrary/CheckDefaults\"") && line.includes(`["${key}"]`)
            )
          )
        })

        it.effect.fails(name, () => Effect.void)
      })
    }

    testInvalid("rejects unknown keys", "run", 7, () => {
      delete provided.run
    })

    testInvalid("rejects non-positive runs", "runs", 0, () => {
      provided.runs = 7
    })

    describe("teardown with invalidated defaults", () => {
      let released = false

      beforeEach(() =>
        Effect.acquireRelease(
          Effect.void,
          () =>
            Effect.sync(() => {
              released = true
            })
        )
      )

      afterAll(() => {
        provided.runs = 7
        assert.isTrue(released)
      })

      it("runs hook cleanup even if provided defaults become invalid during the test", () => {
        provided.runs = 0
      })
    })
  })
})
