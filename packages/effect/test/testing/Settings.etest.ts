import { assert } from "@effect/vitest"
import { Config, ConfigProvider, Duration, Effect, Layer, Option, Schema } from "effect"
import { Test, TestAnnotation, TestEnvironment, TestReport, TestSettings } from "effect/testing"
import { failureText, outcomes } from "./support.ts"

export default Test.root("Settings")(function*() {
  yield* Test.suite("run settings and overrides")(function*() {
    // J1
    yield* Test.test("a run's settings give every test its timeout")(function*() {
      const report = yield* Test.run(
        Test.suite({ label: "s", concurrency: 2 })([
          Test.test("a")(Effect.never),
          Test.test("b")(Effect.never)
        ]),
        { settings: { timeout: Duration.millis(30) } }
      )
      assert.deepStrictEqual(outcomes(report), { "s › a": "Failed", "s › b": "Failed" })
      assert.include(failureText(TestReport.test(report, ["s", "a"])), "Timeout of 30ms exceeded")
      assert.include(failureText(TestReport.test(report, ["s", "b"])), "Timeout of 30ms exceeded")
    })

    yield* Test.test("a run's settings give every test its retries")(function*() {
      const attempts = { a: 0, b: 0 }
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("a")(function*() {
            attempts.a++
            if (attempts.a < 3) return yield* Effect.fail("not yet")
          }),
          Test.test("b")(function*() {
            attempts.b++
            if (attempts.b < 3) return yield* Effect.fail("not yet")
          })
        ]),
        { settings: { retries: 2 } }
      )
      assert.deepStrictEqual(outcomes(report), { "s › a": "Succeeded", "s › b": "Succeeded" })
      assert.deepStrictEqual(attempts, { a: 3, b: 3 })
      assert.strictEqual(
        TestAnnotation.get(TestReport.test(report, ["s", "a"])!.annotations, TestAnnotation.retried),
        2
      )
      assert.strictEqual(
        TestAnnotation.get(TestReport.test(report, ["s", "b"])!.annotations, TestAnnotation.retried),
        2
      )
    })

    yield* Test.test("a run's settings give every test its repeats")(function*() {
      const runs = { a: 0, b: 0 }
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("a")(function*() {
            runs.a++
          }),
          Test.test("b")(function*() {
            runs.b++
          })
        ]),
        { settings: { repeats: 3 } }
      )
      assert.deepStrictEqual(outcomes(report), { "s › a": "Succeeded", "s › b": "Succeeded" })
      assert.deepStrictEqual(runs, { a: 3, b: 3 })
      assert.strictEqual(
        TestAnnotation.get(TestReport.test(report, ["s", "a"])!.annotations, TestAnnotation.repeated),
        2
      )
      assert.strictEqual(
        TestAnnotation.get(TestReport.test(report, ["s", "b"])!.annotations, TestAnnotation.repeated),
        2
      )
    })

    // J2
    yield* Test.test("TestSettings.override lets the later value win and merges env per variable")(function*() {
      const base = TestSettings.override(TestSettings.defaults, {
        timeout: Duration.seconds(5),
        retries: 1,
        env: { A: "1", B: "2" }
      })
      const next = TestSettings.override(base, {
        retries: 3,
        repeats: 2,
        seed: 42,
        env: { B: "3", C: "4", A: null }
      })
      assert.isTrue(Duration.equals(next.timeout, Duration.seconds(5)))
      assert.strictEqual(next.retries, 3)
      assert.strictEqual(next.repeats, 2)
      assert.strictEqual(next.seed, 42)
      assert.deepStrictEqual(next.env, { A: null, B: "3", C: "4" })
      assert.deepStrictEqual(TestSettings.override(next, { size: 5 }).env, { A: null, B: "3", C: "4" })
      assert.strictEqual(TestSettings.override(next, undefined), next)
    })

    // J3
    yield* Test.suite("serialization")(function*() {
      const settingsCodec = Schema.toCodecJson(TestSettings.Settings)
      const overridesCodec = Schema.toCodecJson(TestSettings.Overrides)

      yield* Test.test("Settings encodes timeout as a duration string and round-trips all fields")(function*() {
        const value: TestSettings.Settings = {
          timeout: Duration.seconds(5),
          retries: 2,
          repeats: 3,
          runs: 50,
          shrinks: 20,
          size: 8,
          env: { HOST: "localhost", SECRET: null },
          seed: 99
        }
        const encoded = yield* Schema.encodeEffect(settingsCodec)(value)
        assert.strictEqual((encoded as { readonly timeout: unknown }).timeout, "5000 millis")
        const decoded = yield* Schema.decodeUnknownEffect(settingsCodec)(encoded)
        assert.isTrue(Duration.equals(decoded.timeout, Duration.seconds(5)))
        assert.strictEqual(decoded.retries, 2)
        assert.strictEqual(decoded.repeats, 3)
        assert.strictEqual(decoded.runs, 50)
        assert.strictEqual(decoded.shrinks, 20)
        assert.strictEqual(decoded.size, 8)
        assert.deepStrictEqual(decoded.env, { HOST: "localhost", SECRET: null })
        assert.strictEqual(decoded.seed, 99)
      })

      yield* Test.test("Settings encodes an infinite timeout as Infinity and round-trips defaults")(function*() {
        const encoded = yield* Schema.encodeEffect(settingsCodec)(TestSettings.defaults)
        assert.strictEqual((encoded as { readonly timeout: unknown }).timeout, "Infinity")
        const decoded = yield* Schema.decodeUnknownEffect(settingsCodec)(encoded)
        assert.isTrue(Duration.equals(decoded.timeout, Duration.infinity))
        assert.isUndefined(decoded.seed)
      })

      yield* Test.test("Overrides encodes partial settings with timeout as a duration string")(function*() {
        const encoded = yield* Schema.encodeEffect(overridesCodec)({
          timeout: Duration.millis(250),
          env: { FLAG: "1", REMOVED: null }
        })
        assert.strictEqual((encoded as { readonly timeout: unknown }).timeout, "250 millis")
        const decoded = yield* Schema.decodeUnknownEffect(overridesCodec)(encoded)
        assert.isTrue(Duration.equals(decoded.timeout!, Duration.millis(250)))
        assert.deepStrictEqual(decoded.env, { FLAG: "1", REMOVED: null })
      })
    })
  })

  // J4 & J5
  yield* Test.suite({
    label: "env inheritance",
    env: { OVERRIDDEN_BY_SUITE: "suite", OVERRIDDEN_BY_TEST: "suite", SUITE_ONLY: "suite", OUTER: "outer" }
  })(function*() {
    const fallbackEnv = Layer.provide(
      TestEnvironment.layer,
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({
          FROM_PROCESS: "proc",
          OVERRIDDEN_BY_SUITE: "proc",
          OVERRIDDEN_BY_TEST: "proc"
        })
      )
    )

    // J4
    yield* Test.test({
      label: "a test reads its env through Config with the nearest variable winning",
      env: { OVERRIDDEN_BY_TEST: "test", TEST_ONLY: "test" }
    })(function*() {
      assert.strictEqual(yield* Config.String("SUITE_ONLY"), "suite")
      assert.strictEqual(yield* Config.String("OVERRIDDEN_BY_TEST"), "test")
      assert.strictEqual(yield* Config.String("TEST_ONLY"), "test")
    })

    yield* Test.test({
      label: "a test reads its env over the fallback ConfigProvider, the nearest variable winning",
      env: { OVERRIDDEN_BY_TEST: "test", TEST_ONLY: "test" },
      layer: fallbackEnv
    })(function*() {
      assert.strictEqual(yield* Config.String("FROM_PROCESS"), "proc")
      assert.strictEqual(yield* Config.String("OVERRIDDEN_BY_SUITE"), "suite")
      assert.strictEqual(yield* Config.String("OVERRIDDEN_BY_TEST"), "test")
      assert.strictEqual(yield* Config.String("SUITE_ONLY"), "suite")
      assert.strictEqual(yield* Config.String("TEST_ONLY"), "test")
    })

    // J5
    yield* Test.test({
      label: "null unsets a variable, whether an outer suite's or the process's",
      env: { OUTER: null, FROM_PROCESS: null },
      layer: fallbackEnv
    })(function*() {
      assert.isTrue(Option.isNone(yield* Config.option(Config.String("OUTER"))))
      assert.isTrue(Option.isNone(yield* Config.option(Config.String("FROM_PROCESS"))))
    })
  })

  // J6
  yield* Test.suite("suite env")(function*() {
    const readSuiteVars = Effect.all({
      a: Config.option(Config.String("A")),
      b: Config.option(Config.String("B")),
      c: Config.option(Config.String("C"))
    })
    const expected = { a: Option.some("outer"), b: Option.some("suite"), c: Option.none() }
    const rows: ReadonlyArray<{
      readonly name: string
      readonly makeSpec: (
        capture: (seen: { a: Option.Option<string>; b: Option.Option<string>; c: Option.Option<string> }) => void
      ) => Test.Spec<never>
    }> = [
      {
        name: "beforeAll",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({ label: "inner", env: { B: "suite" } })([
              Test.beforeAll(Effect.map(readSuiteVars, capture)),
              Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
            ])
          ])
      },
      {
        name: "afterAll",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({ label: "inner", env: { B: "suite" } })([
              Test.afterAll(Effect.map(readSuiteVars, capture)),
              Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
            ])
          ])
      },
      {
        name: "beforeEach",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({ label: "inner", env: { B: "suite" } })([
              Test.beforeEach(Effect.map(readSuiteVars, capture)),
              Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
            ])
          ])
      },
      {
        name: "afterEach",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({ label: "inner", env: { B: "suite" } })([
              Test.afterEach(Effect.map(readSuiteVars, capture)),
              Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
            ])
          ])
      },
      {
        name: "shared layer",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({
              label: "inner",
              env: { B: "suite" },
              shared: Layer.effectDiscard(Effect.map(readSuiteVars, capture))
            })([
              Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
            ])
          ])
      },
      {
        name: "dynamic maker",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({ label: "inner", env: { B: "suite" } })([
              Test.dynamic(function*() {
                capture(yield* readSuiteVars)
                return Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
              })
            ])
          ])
      },
      {
        name: "ignore Effect above a dynamic spec",
        makeSpec: (capture) =>
          Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
            Test.suite({
              label: "inner",
              env: { B: "suite" },
              ignore: Effect.as(Effect.map(readSuiteVars, capture), true)
            })([
              Test.dynamic(Effect.succeed(Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)))
            ])
          ])
      }
    ]

    for (const row of rows) {
      yield* Test.test(`${row.name} reads the env of its suite and above, not that of a test beneath`)(function*() {
        let seen: { a: Option.Option<string>; b: Option.Option<string>; c: Option.Option<string> } | undefined
        const report = yield* Test.run(row.makeSpec((value) => {
          seen = value
        }))
        assert.strictEqual(report.summary.failed, 0)
        assert.deepStrictEqual(seen, expected)
      })
    }

    // Rulebook §5 & §6.6: an ignore Effect on a non-dynamic suite runs once per test with the env in place
    yield* Test.test("a suite's ignore Effect runs per test with the env in place for that test")(function*() {
      let seen: { a: Option.Option<string>; b: Option.Option<string>; c: Option.Option<string> } | undefined
      const report = yield* Test.run(
        Test.suite({ label: "outer", env: { A: "outer", B: "outer" } })([
          Test.suite({
            label: "inner",
            env: { B: "suite" },
            ignore: Effect.as(
              Effect.map(readSuiteVars, (value) => {
                seen = value
              }),
              true
            )
          })([
            Test.test({ label: "t", env: { B: "test", C: "test" } })(Effect.void)
          ])
        ])
      )
      assert.deepStrictEqual(outcomes(report), { "outer › inner › t": "Ignored" })
      assert.deepStrictEqual(seen, { a: Option.some("outer"), b: Option.some("test"), c: Option.some("test") })
    })
  })

  // J7, J8, J9
  yield* Test.suite("scoped env, nested paths and standalone layer")(function*() {
    // J7
    yield* Test.test({
      label: "a step of a test changes its env in a scope of its own",
      env: { STEP: "outside", KEPT: "yes", UNSET_IN_STEP: "present" }
    })(function*() {
      assert.strictEqual(yield* Config.String("STEP"), "outside")
      assert.strictEqual(yield* Config.String("UNSET_IN_STEP"), "present")
      const inside = yield* Effect.all({
        step: Config.String("STEP"),
        kept: Config.String("KEPT"),
        unset: Config.option(Config.String("UNSET_IN_STEP"))
      }).pipe(
        Effect.updateService(
          TestSettings.CurrentSettings,
          (settings) => TestSettings.override(settings, { env: { STEP: "inside", UNSET_IN_STEP: null } })
        )
      )
      assert.deepStrictEqual(inside, { step: "inside", kept: "yes", unset: Option.none() })
      assert.strictEqual(yield* Config.String("STEP"), "outside")
      assert.strictEqual(yield* Config.String("UNSET_IN_STEP"), "present")
    })

    // J8
    yield* Test.test({
      label: "a nested config path reads the variable of its segments joined by _",
      env: { APP_DB_HOST: "localhost", APP_DB_PORT: "5432", APP_DB_SECRET: null },
      layer: Layer.provide(
        TestEnvironment.layer,
        ConfigProvider.layer(ConfigProvider.fromEnvRecord({ APP_DB_SECRET: "from-fallback" }))
      )
    })(function*() {
      const db = yield* Config.nested("APP")(
        Config.nested("DB")(
          Config.all({
            host: Config.String("HOST"),
            port: Config.Number("PORT"),
            secret: Config.option(Config.String("SECRET"))
          })
        )
      )
      assert.deepStrictEqual(db, { host: "localhost", port: 5432, secret: Option.none() })
    })

    // J9
    yield* Test.test("TestEnvironment.layer gives any Effect that env, outside a test run")(function*() {
      const program = Effect.all({
        outside: Config.String("OUTSIDE"),
        base: Config.String("BASE"),
        removed: Config.option(Config.String("REMOVED"))
      }).pipe(
        Effect.provide(TestEnvironment.layer),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ BASE: "proc", REMOVED: "proc" }))),
        Effect.provideService(
          TestSettings.CurrentSettings,
          TestSettings.override(TestSettings.defaults, { env: { OUTSIDE: "yes", REMOVED: null } })
        )
      )
      assert.deepStrictEqual(Effect.runSync(program), { outside: "yes", base: "proc", removed: Option.none() })
    })
  })
})
