import { assert } from "@effect/vitest"
import { Config, Context, Deferred, Duration, Effect, Layer, Option } from "effect"
import { Test, TestAnnotation, TestReport, TestSettings } from "effect/testing"
import { makeNotes, nodesOf, outcomes } from "./support.ts"

// A service a suite shares, which its tests need
class Database extends Context.Service<Database, { readonly name: string }>()("test/Options/Database") {
  static readonly layer = Layer.succeed(Database, { name: "shared" })
}

export default Test.root("Options")(function*() {
  yield* Test.suite("nearest setting wins")(function*() {
    const rows: ReadonlyArray<{
      readonly name: string
      readonly run: TestSettings.Overrides
      readonly outer: Test.SuiteOptions
      readonly inner: Test.SuiteOptions
      readonly test: Omit<Test.TestOptions, "label">
      readonly read: (settings: TestSettings.Settings) => number | undefined
      readonly expected: ReadonlyArray<number | undefined>
    }> = [
      {
        name: "timeout",
        run: { timeout: Duration.seconds(40) },
        outer: { timeout: "30 seconds" },
        inner: { timeout: "20 seconds" },
        test: { timeout: "10 seconds" },
        read: (settings) => Duration.toMillis(settings.timeout),
        expected: [40_000, 30_000, 20_000, 10_000]
      },
      {
        name: "retries",
        run: { retries: 4 },
        outer: { retries: 3 },
        inner: { retries: 2 },
        test: { retries: 0 },
        read: (settings) => settings.retries,
        expected: [4, 3, 2, 0]
      },
      {
        name: "repeats",
        run: { repeats: 4 },
        outer: { repeats: 3 },
        inner: { repeats: 2 },
        test: { repeats: 1 },
        read: (settings) => settings.repeats,
        expected: [4, 3, 2, 1]
      },
      {
        name: "runs",
        run: { runs: 400 },
        outer: { runs: 300 },
        inner: { runs: 200 },
        test: { runs: 100 },
        read: (settings) => settings.runs,
        expected: [400, 300, 200, 100]
      },
      {
        name: "shrinks",
        run: { shrinks: 40 },
        outer: { shrinks: 30 },
        inner: { shrinks: 20 },
        test: { shrinks: 0 },
        read: (settings) => settings.shrinks,
        expected: [40, 30, 20, 0]
      },
      {
        name: "size",
        run: { size: 40 },
        outer: { size: 30 },
        inner: { size: 20 },
        test: { size: 10 },
        read: (settings) => settings.size,
        expected: [40, 30, 20, 10]
      },
      {
        name: "seed",
        run: { seed: 444 },
        outer: { seed: 333 },
        inner: { seed: 222 },
        test: { seed: 0 },
        read: (settings) => settings.seed,
        expected: [444, 333, 222, 0]
      }
    ]

    for (const row of rows) {
      yield* Test.test(`${row.name}: test wins over inner suite, outer suite and run`)(function*() {
        const seen: Record<string, number | undefined> = {}
        const spec = Test.suite([
          Test.test("from-run")(function*() {
            seen["from-run"] = row.read(yield* TestSettings.CurrentSettings)
          }),
          Test.suite({ label: "outer", ...row.outer })([
            Test.test("from-outer")(function*() {
              seen["from-outer"] = row.read(yield* TestSettings.CurrentSettings)
            }),
            Test.suite({ label: "inner", ...row.inner })([
              Test.test("from-inner")(function*() {
                seen["from-inner"] = row.read(yield* TestSettings.CurrentSettings)
              }),
              Test.test({ label: "from-test", ...row.test })(function*() {
                seen["from-test"] = row.read(yield* TestSettings.CurrentSettings)
              })
            ])
          ])
        ])

        const report = yield* Test.run(spec, { settings: row.run })
        assert.strictEqual(report.summary.failed, 0)
        assert.deepStrictEqual(
          [seen["from-run"], seen["from-outer"], seen["from-inner"], seen["from-test"]],
          row.expected
        )
      })
    }
  })

  yield* Test.suite("env")(function*() {
    yield* Test.test("nearest env wins per variable and null unsets one")(function*() {
      const observed: Record<string, Option.Option<string>> = {}
      const spec = Test.suite({ label: "outer", env: { B: "outer", C: "outer", D: "outer", F: null, G: "outer" } })([
        Test.suite({ label: "inner", env: { C: "inner", D: null, G: "inner" } })([
          Test.test({ label: "leaf", env: { E: "test", F: "restored", G: null } })(function*() {
            for (const key of ["A", "B", "C", "D", "E", "F", "G"]) {
              observed[key] = yield* Config.option(Config.String(key))
            }
          })
        ])
      ])

      const report = yield* Test.run(spec, {
        settings: { env: { A: "run", B: "run", C: "run", D: "run", F: "run", G: "run" } }
      })
      assert.strictEqual(report.summary.failed, 0)
      assert.deepStrictEqual(observed, {
        A: Option.some("run"),
        B: Option.some("outer"),
        C: Option.some("inner"),
        D: Option.none(),
        E: Option.some("test"),
        F: Option.some("restored"),
        G: Option.none()
      })
    })
  })

  yield* Test.suite("failing, ignore and concurrency")(function*() {
    yield* Test.test("nearest failing wins so a test or inner suite can undo its suite's")(function*() {
      const spec = Test.suite({ label: "outer", failing: true })([
        Test.test("inherits-fail")(Effect.fail("expected")),
        Test.test("inherits-pass")(Effect.void),
        Test.test({ label: "undoes-pass", failing: false })(Effect.void),
        Test.test({ label: "undoes-fail", failing: false })(Effect.fail("real")),
        Test.suite({ label: "inner", failing: false })([
          Test.test("inner-pass")(Effect.void),
          Test.test({ label: "inner-re-enables", failing: true })(Effect.fail("expected"))
        ])
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), {
        "outer › inherits-fail": "Succeeded",
        "outer › inherits-pass": "Failed",
        "outer › undoes-pass": "Succeeded",
        "outer › undoes-fail": "Failed",
        "outer › inner › inner-pass": "Succeeded",
        "outer › inner › inner-re-enables": "Succeeded"
      })
    })

    yield* Test.test("nearest ignore wins so a test can undo its suite's")(function*() {
      const spec = Test.suite([
        Test.suite({ label: "static", ignore: true })([
          Test.test("stays-ignored")(Effect.fail("must not run")),
          Test.test({ label: "unignored", ignore: false })(Effect.void)
        ]),
        Test.suite({ label: "effectful", ignore: Effect.succeed(true) })([
          Test.test("stays-ignored")(Effect.fail("must not run")),
          Test.test({ label: "unignored-bool", ignore: false })(Effect.void),
          Test.test({ label: "unignored-effect", ignore: Effect.succeed(false) })(Effect.void)
        ])
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), {
        "static › stays-ignored": "Ignored",
        "static › unignored": "Succeeded",
        "effectful › stays-ignored": "Ignored",
        "effectful › unignored-bool": "Succeeded",
        "effectful › unignored-effect": "Succeeded"
      })
    })

    yield* Test.test("a test that undoes its suite's ignore runs with the suite's shared layer and beforeAll hooks")(
      function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite({ label: "s", ignore: true, shared: Database.layer })([
            Test.beforeAll(note("beforeAll")),
            Test.test({ label: "unignored", ignore: false })(function*() {
              yield* note(`body sees ${(yield* Database).name}`)
            })
          ])
        )
        assert.deepStrictEqual(outcomes(report), { "s › unignored": "Succeeded" })
        assert.deepStrictEqual(notes, ["beforeAll", "body sees shared"])
      }
    )

    yield* Test.test("a suite whose tests are all ignored sets nothing up")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.suite({ label: "s", ignore: true, shared: Database.layer })([
          Test.beforeAll(note("beforeAll")),
          Test.test("ignored")(Effect.void),
          Test.suite("inner")([Test.test("also ignored")(Effect.void)])
        ])
      )
      assert.deepStrictEqual(outcomes(report), { "s › ignored": "Ignored", "s › inner › also ignored": "Ignored" })
      assert.deepStrictEqual(notes, [])
    })

    yield* Test.test("an inner suite with concurrency 1 undoes its outer suite's concurrency")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite({ label: "outer", concurrency: 2 })([
        Test.suite({ label: "serial", concurrency: 1 })([
          Test.test("first")(function*() {
            yield* note("start-1")
            yield* Effect.yieldNow
            yield* Effect.yieldNow
            yield* note("end-1")
          }),
          Test.test("second")(function*() {
            yield* note("start-2")
            yield* note("end-2")
          })
        ])
      ])

      const report = yield* Test.run(spec)
      assert.strictEqual(report.summary.failed, 0)
      assert.deepStrictEqual(notes, ["start-1", "end-1", "start-2", "end-2"])
    })

    yield* Test.test("an inner suite with concurrency 2 overrides its outer suite's concurrency 1")(function*() {
      const arrived = yield* Deferred.make<void>()
      const spec = Test.suite({ label: "outer", concurrency: 1 })([
        Test.suite({ label: "parallel", concurrency: 2, timeout: "50 millis" })([
          Test.test("waiter")(Deferred.await(arrived)),
          Test.test("signaler")(Deferred.succeed(arrived, undefined))
        ])
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), {
        "outer › parallel › waiter": "Succeeded",
        "outer › parallel › signaler": "Succeeded"
      })
    })
  })

  yield* Test.suite("tags")(function*() {
    yield* Test.test("tags add up outermost first without duplicates")(function*() {
      const spec = Test.suite({ label: "outer", tags: ["outer", "shared"] })([
        Test.suite({ label: "inner", tags: ["inner", "shared"] })([
          Test.test({ label: "leaf", tags: ["leaf", "outer"] })(Effect.void)
        ])
      ])

      const report = yield* Test.run(spec)
      const expected = ["outer", "shared", "inner", "leaf"]

      const discovered = report.events.find((e) => e._tag === "Discovered")
      assert.isDefined(discovered)
      const node = nodesOf(discovered.root).find((n) => n._tag === "Test")
      assert.isDefined(node)
      assert.deepStrictEqual(TestAnnotation.get(node!.annotations, TestAnnotation.tagged), expected)

      const started = report.events.find((e) => e._tag === "TestStarted")
      assert.isDefined(started)
      assert.deepStrictEqual(TestAnnotation.get(started!.annotations, TestAnnotation.tagged), expected)

      const leaf = TestReport.test(report, ["outer", "inner", "leaf"])
      assert.isDefined(leaf)
      assert.deepStrictEqual(TestAnnotation.get(leaf.annotations, TestAnnotation.tagged), expected)
    })
  })

  yield* Test.suite("scoping")(function*() {
    yield* Test.test("a suite's settings, tags and env do not leak to siblings or above")(function*() {
      const settingsByTest: Record<string, TestSettings.Settings> = {}
      const envByTest: Record<string, Option.Option<string>> = {}

      const spec = Test.suite("parent")([
        Test.test("before")(function*() {
          settingsByTest.before = yield* TestSettings.CurrentSettings
          envByTest.before = yield* Config.option(Config.String("SCOPED"))
        }),
        Test.suite({
          label: "configured",
          retries: 3,
          repeats: 2,
          timeout: "5 seconds",
          runs: 12,
          shrinks: 7,
          size: 4,
          seed: 99,
          tags: ["scoped"],
          env: { SCOPED: "yes" }
        })([
          Test.test("inside")(function*() {
            settingsByTest.inside = yield* TestSettings.CurrentSettings
            envByTest.inside = yield* Config.option(Config.String("SCOPED"))
          })
        ]),
        Test.test("after")(function*() {
          settingsByTest.after = yield* TestSettings.CurrentSettings
          envByTest.after = yield* Config.option(Config.String("SCOPED"))
        })
      ])

      const report = yield* Test.run(spec)
      assert.strictEqual(report.summary.passed, 3)
      assert.deepStrictEqual(settingsByTest.before, TestSettings.defaults)
      assert.deepStrictEqual(settingsByTest.after, TestSettings.defaults)
      assert.strictEqual(settingsByTest.inside.retries, 3)
      assert.deepStrictEqual(envByTest.before, Option.none())
      assert.deepStrictEqual(envByTest.after, Option.none())
      assert.deepStrictEqual(envByTest.inside, Option.some("yes"))
      const expectedTags = [
        [["parent", "before"], []],
        [["parent", "after"], []],
        [["parent", "configured", "inside"], ["scoped"]]
      ] as const
      for (const [labels, tags] of expectedTags) {
        const test = TestReport.test(report, labels)
        assert.isDefined(test)
        assert.deepStrictEqual(TestAnnotation.get(test.annotations, TestAnnotation.tagged), tags)
      }
    })

    yield* Test.test("a suite's failing and ignore options do not leak to siblings")(function*() {
      const spec = Test.suite("parent")([
        Test.test("before")(Effect.void),
        Test.suite({ label: "failing", failing: true })([Test.test("expected-fail")(Effect.fail("boom"))]),
        Test.suite({ label: "ignored", ignore: true })([Test.test("skipped")(Effect.fail("must not run"))]),
        Test.test("after")(Effect.void)
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), {
        "parent › before": "Succeeded",
        "parent › failing › expected-fail": "Succeeded",
        "parent › ignored › skipped": "Ignored",
        "parent › after": "Succeeded"
      })
    })
  })

  yield* Test.suite("defaults, run settings, CurrentSettings and TestNode.settings")(function*() {
    yield* Test.test("RunOptions.settings apply below suite and test options")(function*() {
      const observed: Record<string, TestSettings.Settings> = {}
      const spec = Test.suite([
        Test.test("plain")(function*() {
          observed.plain = yield* TestSettings.CurrentSettings
        }),
        Test.suite({ label: "s", retries: 2, env: { B: "suite" } })([
          Test.test("from-suite")(function*() {
            observed.fromSuite = yield* TestSettings.CurrentSettings
          })
        ]),
        Test.test({
          label: "overridden",
          timeout: "1 second",
          retries: 1,
          repeats: 2,
          runs: 50,
          shrinks: 25,
          size: 5,
          seed: 7,
          env: { B: "spec" }
        })(function*() {
          observed.overridden = yield* TestSettings.CurrentSettings
        })
      ])

      const runSettings: TestSettings.Overrides = {
        timeout: Duration.seconds(9),
        retries: 4,
        repeats: 3,
        runs: 200,
        shrinks: 80,
        size: 20,
        seed: 42,
        env: { A: "run", B: "run" }
      }

      const report = yield* Test.run(spec, { settings: runSettings })
      assert.strictEqual(report.summary.failed, 0)
      assert.deepStrictEqual(observed.plain, { ...TestSettings.defaults, ...runSettings })
      assert.deepStrictEqual(observed.fromSuite, {
        ...TestSettings.defaults,
        ...runSettings,
        retries: 2,
        env: { A: "run", B: "suite" }
      })
      assert.deepStrictEqual(observed.overridden, {
        timeout: Duration.seconds(1),
        retries: 1,
        repeats: 2,
        runs: 50,
        shrinks: 25,
        size: 5,
        seed: 7,
        env: { A: "run", B: "spec" }
      })
    })

    yield* Test.test("a test without overrides runs with TestSettings.defaults")(function*() {
      let seen: TestSettings.Settings | undefined
      const report = yield* Test.run(
        Test.test("plain")(function*() {
          seen = yield* TestSettings.CurrentSettings
        })
      )
      assert.strictEqual(report.summary.passed, 1)
      assert.deepStrictEqual(seen, TestSettings.defaults)
    })

    yield* Test.test("a test reads its resolved settings through TestSettings.CurrentSettings")(function*() {
      let outside: TestSettings.Settings | undefined
      let insideUpdate: TestSettings.Settings | undefined

      const report = yield* Test.run(
        Test.suite({ label: "s", runs: 25, env: { KEY: "val" } })([
          Test.test({ label: "t", seed: 123 })(function*() {
            outside = yield* TestSettings.CurrentSettings
            insideUpdate = yield* Effect.updateService(
              TestSettings.CurrentSettings,
              (current) => ({ ...current, runs: 5 })
            )(TestSettings.CurrentSettings)
          })
        ])
      )

      assert.strictEqual(report.summary.passed, 1)
      assert.strictEqual(outside?.runs, 25)
      assert.strictEqual(outside?.seed, 123)
      assert.deepStrictEqual(outside?.env, { KEY: "val" })
      assert.strictEqual(insideUpdate?.runs, 5)
      assert.strictEqual(insideUpdate?.seed, 123)
    })

    yield* Test.test("TestNode.settings holds only the overrides set by the test and its enclosing suites")(
      function*() {
        const spec = Test.suite({ label: "outer", retries: 2, env: { A: "outer", B: "outer" } })([
          Test.test("from-outer")(Effect.void),
          Test.test({ label: "from-both", repeats: 3, timeout: "2 seconds", env: { B: "test" } })(Effect.void)
        ])
        const plain = Test.test("plain")(Effect.void)

        const report = yield* Test.run({ grouped: spec, plain }, { settings: { runs: 50, seed: 9 } })
        const discovered = report.events.find((event) => event._tag === "Discovered")
        assert.isDefined(discovered)
        const testNodes = nodesOf(discovered.root).filter((node) => node._tag === "Test")
        const byLabel = Object.fromEntries(
          testNodes.map((node) => [node.labels[node.labels.length - 1], node.settings])
        )

        assert.deepStrictEqual(byLabel.plain, {})
        assert.deepStrictEqual(byLabel["from-outer"], {
          retries: 2,
          env: { A: "outer", B: "outer" }
        })
        assert.deepStrictEqual(byLabel["from-both"], {
          retries: 2,
          repeats: 3,
          timeout: Duration.seconds(2),
          env: { A: "outer", B: "test" }
        })
      }
    )
  })

  yield* Test.suite("retries and repeats bounds")(function*() {
    const clamping = [
      ["negative retries clamps to 0", { retries: -3 }, false, 1, 0],
      ["zero retries runs once with no retries", { retries: 0 }, false, 1, 0],
      ["fractional retries floors down", { retries: 2.9 }, false, 3, 2],
      ["zero repeats clamps to 1", { repeats: 0 }, true, 1, 1],
      ["negative repeats clamps to 1", { repeats: -5 }, true, 1, 1],
      ["fractional repeats floors down", { repeats: 2.8 }, true, 2, 2]
    ] as const

    for (const [label, options, succeeds, expectedRuns, expectedSetting] of clamping) {
      yield* Test.test(label)(function*() {
        let runs = 0
        let seenSetting: number | undefined
        const report = yield* Test.run(
          Test.test({ label: "t", ...options })(function*() {
            runs++
            const settings = yield* TestSettings.CurrentSettings
            seenSetting = "retries" in options ? settings.retries : settings.repeats
            if (!succeeds) return yield* Effect.fail("fail")
          })
        )
        assert.strictEqual(runs, expectedRuns)
        assert.strictEqual(seenSetting, expectedSetting)
        assert.deepStrictEqual(outcomes(report), { t: succeeds ? "Succeeded" : "Failed" })
      })
    }

    yield* Test.test("retries: Infinity runs a test until it passes")(function*() {
      let attempts = 0
      const report = yield* Test.run(
        Test.test({ label: "eventually", retries: Infinity })(function*() {
          attempts++
          if (attempts < 5) return yield* Effect.fail(`attempt ${attempts}`)
        })
      )
      assert.strictEqual(attempts, 5)
      assert.deepStrictEqual(outcomes(report), { eventually: "Succeeded" })
      const eventually = TestReport.test(report, ["eventually"])
      assert.isDefined(eventually)
      assert.strictEqual(TestAnnotation.get(eventually.annotations, TestAnnotation.retried), 4)
    })
  })
})
