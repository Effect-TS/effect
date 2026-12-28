import { Cause, Clock, Config, Console, Context, Deferred, Effect, type Exit, Layer, Option, Random } from "effect"
import { Assert, Test, TestAnnotation, TestClock, TestConsole, TestLogger, TestRandom } from "effect/testing"
import { type TestEvent, TestReport } from "effect/testing/runner"
import { failureText, makeNotes, nameOf, outcomes, outputOf } from "./support.ts"

class OuterStore extends Context.Service<OuterStore, { readonly tag: string }>()("OuterStore") {
  static readonly layer = Layer.sync(OuterStore, () => ({ tag: "outer" }))
}

class InnerStore extends Context.Service<InnerStore, { readonly tag: string }>()("InnerStore") {
  static readonly layer = Layer.sync(InnerStore, () => ({ tag: "inner" }))
}

class SuiteOnly extends Context.Service<SuiteOnly, string>()("SuiteOnly") {
  static readonly layer = Layer.succeed(SuiteOnly, "suite-layer")
}

class TestOnly extends Context.Service<TestOnly, string>()("TestOnly") {
  static readonly layer = Layer.succeed(TestOnly, "test-layer")
}

class Url extends Context.Service<Url, string>()("Url") {}

class SharedBoard extends Context.Service<
  SharedBoard,
  { seed: string; turn: number; readonly rows: Array<string> }
>()("SharedBoard") {
  static readonly layer = Layer.sync(SharedBoard, () => ({ seed: "", turn: 0, rows: [] }))
}

class RunSnapshot extends Context.Service<
  RunSnapshot,
  { readonly seed: string; readonly turn: number; readonly rows: ReadonlyArray<string> }
>()("RunSnapshot") {
  static readonly layer = Layer.effect(
    RunSnapshot,
    Effect.map(SharedBoard, (board) => ({
      seed: board.seed,
      turn: board.turn,
      rows: board.rows.slice()
    }))
  )
}

export default Test.root("Hooks")(function*() {
  yield* Test.suite("running hooks")(function*() {
    yield* Test.test("beforeEach, afterEach and aroundEach run around every test of their suite and nested suites")(
      function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite("outer")([
            Test.beforeEach(note("before")),
            Test.aroundEach(note("around-before"), note("around-after")),
            Test.afterEach(note("after")),
            Test.test("direct")(note("direct")),
            Test.suite("inner")([Test.test("nested")(note("nested"))])
          ])
        )
        Assert.equals(outcomes(report), {
          "outer › direct": "Succeeded",
          "outer › inner › nested": "Succeeded"
        })
        Assert.equals(notes, [
          "before",
          "around-before",
          "direct",
          "after",
          "around-after",
          "before",
          "around-before",
          "nested",
          "after",
          "around-after"
        ])
      }
    )

    yield* Test.test("beforeAll, afterAll and aroundAll run once around the suite's tests within its start and end")(
      function*() {
        const { note, notes } = makeNotes()
        const spec = Test.suite("s")([
          Test.beforeAll(note("beforeAll")),
          Test.aroundAll(note("aroundAll-before"), note("aroundAll-after")),
          Test.afterAll(note("afterAll")),
          Test.test("a")(note("a")),
          Test.suite("inner")([Test.test("b")(note("b"))])
        ])

        const summary = TestReport.summarize(
          yield* Test.run(spec, {
            onEvent: (event) =>
              event._tag === "SuiteStarted" || event._tag === "SuiteEnded"
                ? note(`${event._tag} ${nameOf(event)}`)
                : Effect.void
          })
        )
        Assert.strictEquals(summary.passed, 2)
        Assert.strictEquals(summary.failed, 0)
        Assert.equals(notes, [
          "SuiteStarted s",
          "beforeAll",
          "aroundAll-before",
          "a",
          "SuiteStarted s › inner",
          "b",
          "SuiteEnded s › inner",
          "afterAll",
          "aroundAll-after",
          "SuiteEnded s"
        ])
      }
    )

    yield* Test.suite("a hook body is an Effect or a generator function")(function*() {
      const hooks: ReadonlyArray<
        readonly [
          string,
          (note: (text: string) => Effect.Effect<void>) => ReadonlyArray<Test.Hook>,
          ReadonlyArray<string>
        ]
      > = [
        [
          "beforeEach",
          (note) => [
            Test.beforeEach(note("effect")),
            Test.beforeEach(function*() {
              yield* note("gen")
            })
          ],
          ["effect", "gen", "body"]
        ],
        [
          "afterEach",
          (note) => [
            Test.afterEach(note("effect")),
            Test.afterEach(function*() {
              yield* note("gen")
            })
          ],
          ["body", "gen", "effect"]
        ],
        [
          "aroundEach",
          (note) => [
            Test.aroundEach(note("effect-before"), note("effect-after")),
            Test.aroundEach(
              function*() {
                yield* note("gen-before")
              },
              function*() {
                yield* note("gen-after")
              }
            )
          ],
          ["effect-before", "gen-before", "body", "gen-after", "effect-after"]
        ],
        [
          "beforeAll",
          (note) => [
            Test.beforeAll(note("effect")),
            Test.beforeAll(function*() {
              yield* note("gen")
            })
          ],
          ["effect", "gen", "body"]
        ],
        [
          "afterAll",
          (note) => [
            Test.afterAll(note("effect")),
            Test.afterAll(function*() {
              yield* note("gen")
            })
          ],
          ["body", "gen", "effect"]
        ],
        [
          "aroundAll",
          (note) => [
            Test.aroundAll(note("effect-before"), note("effect-after")),
            Test.aroundAll(
              function*() {
                yield* note("gen-before")
              },
              function*() {
                yield* note("gen-after")
              }
            )
          ],
          ["effect-before", "gen-before", "body", "gen-after", "effect-after"]
        ]
      ]

      for (const [name, makeHooks, expected] of hooks) {
        yield* Test.test(`${name} accepts an Effect and a generator function`)(function*() {
          const { note, notes } = makeNotes()
          const report = yield* Test.run(
            Test.suite("s")([
              ...makeHooks(note),
              Test.test("t")(note("body"))
            ])
          )
          Assert.equals(outcomes(report), { "s › t": "Succeeded" })
          Assert.equals(notes, expected)
        })
      }
    })

    yield* Test.suite("placement")(function*() {
      const forms: ReadonlyArray<readonly [string, (note: (text: string) => Effect.Effect<void>) => Test.Spec<never>]> =
        [
          [
            "a list",
            (note) =>
              Test.suite("s")([
                Test.test("t")(note("body")),
                Test.beforeAll(note("beforeAll")),
                Test.beforeEach(note("beforeEach")),
                Test.afterEach(note("afterEach")),
                Test.afterAll(note("afterAll"))
              ])
          ],
          [
            "a block",
            (note) =>
              Test.suite("s")(function*() {
                yield* Test.test("t")(note("body"))
                yield* Test.beforeAll(note("beforeAll"))
                yield* Test.beforeEach(note("beforeEach"))
                yield* Test.afterEach(note("afterEach"))
                yield* Test.afterAll(note("afterAll"))
              })
          ]
        ]

      for (const [name, build] of forms) {
        yield* Test.test(`hooks declared after a test still apply to it in ${name}`)(function*() {
          const { note, notes } = makeNotes()
          const report = yield* Test.run(build(note))
          Assert.equals(outcomes(report), { "s › t": "Succeeded" })
          Assert.equals(notes, ["beforeAll", "beforeEach", "body", "afterEach", "afterAll"])
        })
      }
    })

    yield* Test.test("before-hooks run outermost first in order given, and after-hooks in reverse")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.suite("s")([
          Test.aroundEach(note("a before"), note("a after")),
          Test.suite("inner")([
            Test.test("t")(note("body")),
            Test.aroundEach(note("inner-1 before"), note("inner-1 after")),
            Test.aroundEach(note("inner-2 before"), note("inner-2 after"))
          ]),
          Test.aroundEach(note("b before"), note("b after"))
        ])
      )
      Assert.equals(outcomes(report), { "s › inner › t": "Succeeded" })
      Assert.equals(notes, [
        "a before",
        "b before",
        "inner-1 before",
        "inner-2 before",
        "body",
        "inner-2 after",
        "inner-1 after",
        "b after",
        "a after"
      ])
    })

    yield* Test.test("outer suite beforeAll runs first and its afterAll runs last")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.suite("outer")([
          Test.aroundAll(note("outer-1 before"), note("outer-1 after")),
          Test.suite("inner")([
            Test.aroundAll(note("inner before"), note("inner after")),
            Test.test("t")(note("body"))
          ]),
          Test.aroundAll(note("outer-2 before"), note("outer-2 after"))
        ])
      )
      Assert.equals(outcomes(report), { "outer › inner › t": "Succeeded" })
      Assert.equals(notes, [
        "outer-1 before",
        "outer-2 before",
        "inner before",
        "body",
        "inner after",
        "outer-2 after",
        "outer-1 after"
      ])
    })

    yield* Test.suite("each-hooks run for every attempt")(function*() {
      yield* Test.test("each-hooks run on every retry while all-hooks run once")(function*() {
        const { note, notes } = makeNotes()
        let attempts = 0
        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeAll(note("beforeAll")),
            Test.afterAll(note("afterAll")),
            Test.beforeEach(note("before")),
            Test.afterEach(note("after")),
            Test.test({ label: "flaky", retries: 2 })(function*() {
              attempts++
              yield* note(`try-${attempts}`)
              if (attempts < 3) return yield* Effect.fail("again")
            })
          ])
        )
        Assert.equals(outcomes(report), { "s › flaky": "Succeeded" })
        Assert.equals(notes, [
          "beforeAll",
          "before",
          "try-1",
          "after",
          "before",
          "try-2",
          "after",
          "before",
          "try-3",
          "after",
          "afterAll"
        ])
      })

      yield* Test.test("each-hooks run on every repeat while all-hooks run once")(function*() {
        const { note, notes } = makeNotes()
        let count = 0
        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeAll(note("beforeAll")),
            Test.afterAll(note("afterAll")),
            Test.beforeEach(note("before")),
            Test.afterEach(note("after")),
            Test.test({ label: "repeated", repeats: 3 })(function*() {
              count++
              yield* note(`run-${count}`)
            })
          ])
        )
        Assert.equals(outcomes(report), { "s › repeated": "Succeeded" })
        Assert.equals(notes, [
          "beforeAll",
          "before",
          "run-1",
          "after",
          "before",
          "run-2",
          "after",
          "before",
          "run-3",
          "after",
          "afterAll"
        ])
      })
    })
  })

  yield* Test.suite("failures and skipping")(function*() {
    yield* Test.suite("a failing beforeEach")(function*() {
      yield* Test.test("fails the test without running it, runs earlier after-hooks, and skips later hooks")(
        function*() {
          const { note, notes } = makeNotes()
          const report = yield* Test.run(
            Test.suite("outer")([
              Test.aroundEach(note("h1 before"), note("h1 after")),
              Test.aroundEach(Effect.andThen(note("h2 before"), Effect.fail("beforeEach boom")), note("h2 after")),
              Test.aroundEach(note("h3 before"), note("h3 after")),
              Test.suite("inner")([
                Test.aroundEach(note("inner before"), note("inner after")),
                Test.test("t")(note("body"))
              ])
            ])
          )
          Assert.equals(outcomes(report), { "outer › inner › t": "Failed" })
          Assert.includes(failureText(TestReport.test(report, ["outer", "inner", "t"])), "beforeEach boom")
          Assert.equals(notes, ["h1 before", "h2 before", "h1 after"])
        }
      )

      yield* Test.test("runs an outer suite's after-hook when an inner suite's beforeEach fails")(function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite("outer")([
            Test.aroundEach(note("outer before"), note("outer after")),
            Test.suite("inner")([
              Test.beforeEach(Effect.andThen(note("inner before"), Effect.fail("inner boom"))),
              Test.test("t")(note("body"))
            ])
          ])
        )
        Assert.equals(outcomes(report), { "outer › inner › t": "Failed" })
        Assert.includes(failureText(TestReport.test(report, ["outer", "inner", "t"])), "inner boom")
        Assert.equals(notes, ["outer before", "inner before", "outer after"])
      })
    })

    yield* Test.suite("a failing afterEach")(function*() {
      yield* Test.test("fails a passing test")(function*() {
        const report = yield* Test.run(
          Test.suite("s")([
            Test.afterEach(Effect.fail("afterEach boom")),
            Test.test("t")(Effect.void)
          ])
        )
        Assert.equals(outcomes(report), { "s › t": "Failed" })
        Assert.includes(failureText(TestReport.test(report, ["s", "t"])), "afterEach boom")
      })

      yield* Test.test("combines its failure with the body's failure and still runs earlier after-hooks")(function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite("s")([
            Test.afterEach(Effect.andThen(note("outer-after"), Effect.fail("outer after boom"))),
            Test.afterEach(Effect.andThen(note("inner-after"), Effect.fail("inner after boom"))),
            Test.test("t")(Effect.fail("body boom"))
          ])
        )
        Assert.equals(outcomes(report), { "s › t": "Failed" })
        Assert.equals(notes, ["inner-after", "outer-after"])
        const text = failureText(TestReport.test(report, ["s", "t"]))
        Assert.includes(text, "body boom")
        Assert.includes(text, "inner after boom")
        Assert.includes(text, "outer after boom")
      })
    })

    yield* Test.suite("afterEach runs however the test ended")(function*() {
      const endings: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
        ["failure", Test.test("t")(Effect.fail("boom"))],
        ["defect", Test.test("t")(Effect.die(new Error("crash")))],
        ["timeout", Test.test({ label: "t", timeout: "20 millis" })(Effect.never)],
        ["interruption", Test.test("t")(Effect.interrupt)]
      ]

      for (const [kind, testCase] of endings) {
        yield* Test.test(`afterEach runs after ${kind}`)(function*() {
          const { note, notes } = makeNotes()
          const report = yield* Test.run(Test.suite("s")([Test.afterEach(note("after")), testCase]))
          Assert.equals(outcomes(report), { "s › t": "Failed" })
          Assert.equals(notes, ["after"])
        })
      }
    })

    yield* Test.test(
      "a failing beforeAll fails every test beneath with its cause without running or starting them"
    )(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.suite("outer")([
          Test.aroundAll(note("all1-before"), note("all1-after")),
          Test.aroundAll(Effect.andThen(note("all2-before"), Effect.fail("setup boom")), note("all2-after")),
          Test.beforeEach(note("outer-beforeEach")),
          Test.test("direct")(note("direct")),
          Test.suite("inner")([
            Test.beforeAll(note("inner-beforeAll")),
            Test.beforeEach(note("inner-beforeEach")),
            Test.test("nested")(note("nested"))
          ])
        ])
      )
      Assert.equals(outcomes(report), {
        "outer › direct": "Failed",
        "outer › inner › nested": "Failed"
      })
      Assert.includes(failureText(TestReport.test(report, ["outer", "direct"])), "setup boom")
      Assert.includes(failureText(TestReport.test(report, ["outer", "inner", "nested"])), "setup boom")
      Assert.equals(report.events.filter((event) => event._tag === "TestStarted"), [])
      Assert.equals(notes, ["all1-before", "all2-before", "all1-after"])
    })

    yield* Test.test("a failing afterAll fails the suite after its tests, which keep their results")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.afterAll(Effect.fail("teardown boom")),
          Test.test("ok")(Effect.void),
          Test.test("bad")(Effect.fail("test boom"))
        ])
      )
      Assert.equals(outcomes(report), {
        "s › ok": "Succeeded",
        "s › bad": "Failed"
      })
      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.strictEquals(TestReport.summarize(report).failed, 2)

      const suiteFailed = Assert.present(
        report.events.find((event): event is TestEvent.SuiteFailed =>
          event._tag === "SuiteFailed" && nameOf(event) === "s"
        )
      )
      Assert.includes(Cause.pretty(suiteFailed.cause), "teardown boom")

      const failedIdx = report.events.indexOf(suiteFailed)
      const lastTestEndedIdx = report.events.findIndex((event) =>
        event._tag === "TestEnded" && nameOf(event) === "s › bad"
      )
      const suiteEndedIdx = report.events.findIndex((event) => event._tag === "SuiteEnded" && nameOf(event) === "s")
      Assert.greaterThan(failedIdx, lastTestEndedIdx)
      Assert.lessThan(failedIdx, suiteEndedIdx)
    })

    yield* Test.test("afterAll runs when tests beneath failed")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.suite("s")([
          Test.afterAll(note("afterAll")),
          Test.test("fails")(Effect.fail("boom"))
        ])
      )
      Assert.equals(outcomes(report), { "s › fails": "Failed" })
      Assert.equals(notes, ["afterAll"])
    })

    yield* Test.suite("skipped and ignored specs")(function*() {
      yield* Test.test("beforeAll and afterAll do not run when no test beneath is selected")(function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite("root")([
            Test.suite("unselected")([
              Test.beforeAll(note("beforeAll")),
              Test.afterAll(note("afterAll")),
              Test.test({ label: "t", tags: ["a"] })(note("unselected-body"))
            ]),
            Test.test({ label: "kept", tags: ["b"] })(note("kept-body"))
          ]),
          { select: { tags: ["b"] } }
        )
        Assert.equals(outcomes(report), { "root › kept": "Succeeded" })
        Assert.equals(notes, ["kept-body"])
      })

      yield* Test.test("beforeAll, afterAll and each-hooks do not run when the suite is ignored")(function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite({ label: "s", ignore: true })([
            Test.beforeAll(note("beforeAll")),
            Test.afterAll(note("afterAll")),
            Test.beforeEach(note("beforeEach")),
            Test.afterEach(note("afterEach")),
            Test.test("t")(note("body"))
          ])
        )
        Assert.equals(outcomes(report), { "s › t": "Ignored" })
        Assert.equals(notes, [])
      })

      const ignoredTests: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
        ["ignore: true", Test.test({ label: "t", ignore: true })(Effect.void)],
        ["ignore: Effect.succeed(true)", Test.test({ label: "t", ignore: Effect.succeed(true) })(Effect.void)]
      ]

      for (const [name, ignoredTest] of ignoredTests) {
        yield* Test.test(`each-hooks do not run for a test with ${name}`)(function*() {
          const { note, notes } = makeNotes()
          const report = yield* Test.run(
            Test.suite("s")([
              Test.beforeEach(note("beforeEach")),
              Test.afterEach(note("afterEach")),
              ignoredTest
            ])
          )
          Assert.equals(outcomes(report), { "s › t": "Ignored" })
          Assert.equals(notes, [])
        })
      }
    })
  })

  yield* Test.suite("what hooks see")(function*() {
    const positions = [
      ["beforeAll", Test.beforeAll],
      ["beforeEach", Test.beforeEach],
      ["afterEach", Test.afterEach],
      ["afterAll", Test.afterAll]
    ] as const

    yield* Test.suite("every hook runs on the live clock and live random generator")(function*() {
      for (const [name, makeHook] of positions) {
        yield* Test.test(`${name} runs on the live clock and live random generator`)(function*() {
          const draws: Array<ReadonlyArray<number>> = []
          const clocks: Array<number> = []
          let seedExit: Exit.Exit<number, never> | undefined
          let testDraws: Array<number> = []

          const spec = Test.suite({ label: "s", seed: 42 })([
            makeHook(function*() {
              clocks.push(yield* Clock.currentTimeMillis)
              seedExit = yield* Effect.exit(TestRandom.seed)
              draws.push(yield* Effect.all([Random.nextInt, Random.nextInt, Random.nextInt, Random.nextInt]))
            }),
            Test.test({ label: "t", seed: 42 })(function*() {
              Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
              yield* TestClock.adjust("1 hour")
              testDraws = [yield* Random.nextInt, yield* Random.nextInt]
            })
          ])

          const first = yield* Test.run(spec)
          const firstTestDraws = testDraws
          const second = yield* Test.run(spec)
          const secondTestDraws = testDraws

          Assert.strictEquals(TestReport.summarize(first).failed, 0)
          Assert.strictEquals(TestReport.summarize(second).failed, 0)
          Assert.equals(firstTestDraws, secondTestDraws)

          // Live clock reports wall-clock millis rather than the test's 0 / 1 hour TestClock
          Assert.greaterThan(clocks[0], 1_000_000_000_000)
          Assert.greaterThan(clocks[1], 1_000_000_000_000)
          Assert.isExitFailure(seedExit)
          Assert.notEquals(draws[0], draws[1])
          const ended = Assert.present(
            first.events.find((event): event is TestEvent.SuiteEnded =>
              event._tag === "SuiteEnded" && nameOf(event) === "s"
            )
          )
          Assert.isUndefined(TestAnnotation.get(ended.annotations, TestAnnotation.seed))
        })
      }
    })

    yield* Test.suite("a hook reads the env of its suite's settings, not that of a suite or test beneath")(
      function*() {
        const readEnv = Effect.all({
          outer: Config.option(Config.String("FROM_OUTER")),
          shared: Config.option(Config.String("SHARED")),
          inner: Config.option(Config.String("FROM_INNER")),
          test: Config.option(Config.String("FROM_TEST"))
        })
        type EnvSnapshot = Effect.Success<typeof readEnv>

        for (const [name, makeHook] of positions) {
          yield* Test.test(`${name} reads its suite's env, not that of a suite or test beneath`)(function*() {
            let outerSeen: EnvSnapshot | undefined
            let innerSeen: EnvSnapshot | undefined
            let testSeen: EnvSnapshot | undefined

            const report = yield* Test.run(
              Test.suite({ label: "outer", env: { FROM_OUTER: "outer", SHARED: "outer" } })([
                makeHook(function*() {
                  outerSeen = yield* readEnv
                }),
                Test.suite({ label: "inner", env: { SHARED: "inner", FROM_INNER: "inner" } })([
                  makeHook(function*() {
                    innerSeen = yield* readEnv
                  }),
                  Test.test({ label: "t", env: { SHARED: "test", FROM_TEST: "test" } })(function*() {
                    testSeen = yield* readEnv
                  })
                ])
              ])
            )

            Assert.strictEquals(TestReport.summarize(report).passed, 1)
            Assert.equals(outerSeen, {
              outer: Option.some("outer"),
              shared: Option.some("outer"),
              inner: Option.none(),
              test: Option.none()
            })
            Assert.equals(innerSeen, {
              outer: Option.some("outer"),
              shared: Option.some("inner"),
              inner: Option.some("inner"),
              test: Option.none()
            })
            Assert.equals(testSeen, {
              outer: Option.some("outer"),
              shared: Option.some("test"),
              inner: Option.some("inner"),
              test: Option.some("test")
            })
          })
        }
      }
    )

    yield* Test.test("a hook sees the shared layers of its suite and suites above, the same instances tests get")(
      function*() {
        const outerSeen: Array<unknown> = []
        const innerSeen: Array<unknown> = []
        const readStores = Effect.gen(function*() {
          outerSeen.push(yield* OuterStore)
          innerSeen.push(yield* InnerStore)
        })

        const report = yield* Test.run(
          Test.suite({ label: "outer", shared: OuterStore.layer })([
            Test.suite({ label: "inner", shared: InnerStore.layer })([
              Test.beforeAll(readStores),
              Test.beforeEach(readStores),
              Test.afterEach(readStores),
              Test.afterAll(readStores),
              Test.test("t1")(readStores),
              Test.test("t2")(readStores)
            ])
          ])
        )

        Assert.strictEquals(TestReport.summarize(report).passed, 2)
        Assert.strictEquals(outerSeen.length, 8)
        Assert.strictEquals(innerSeen.length, 8)
        for (const instance of outerSeen) Assert.strictEquals(instance, outerSeen[0])
        for (const instance of innerSeen) Assert.strictEquals(instance, innerSeen[0])
      }
    )

    yield* Test.suite("a hook never sees a layer, of a suite or of a test")(function*() {
      for (const [name, makeHook] of positions) {
        yield* Test.test(`${name} never sees a layer of a suite or of a test`)(function*() {
          let outerSaw: readonly [Option.Option<string>, Option.Option<string>] | undefined
          let innerSaw: readonly [Option.Option<string>, Option.Option<string>] | undefined
          let testSaw: readonly [Option.Option<string>, Option.Option<string>] | undefined

          const report = yield* Test.run(
            Test.suite({ label: "outer", layer: SuiteOnly.layer })([
              makeHook(function*() {
                outerSaw = [yield* Effect.serviceOption(SuiteOnly), yield* Effect.serviceOption(TestOnly)]
              }),
              Test.suite("inner")([
                makeHook(function*() {
                  innerSaw = [yield* Effect.serviceOption(SuiteOnly), yield* Effect.serviceOption(TestOnly)]
                }),
                Test.test({ label: "t", layer: TestOnly.layer })(function*() {
                  testSaw = [yield* Effect.serviceOption(SuiteOnly), yield* Effect.serviceOption(TestOnly)]
                })
              ])
            ])
          )

          Assert.strictEquals(TestReport.summarize(report).passed, 1)
          Assert.equals(outerSaw, [Option.none(), Option.none()])
          Assert.equals(innerSaw, [Option.none(), Option.none()])
          Assert.equals(testSaw, [Option.some("suite-layer"), Option.some("test-layer")])
        })
      }
    })

    yield* Test.suite("hook logger and TestConsole")(function*() {
      yield* Test.test("a hook uses its suite's logger and does not see a test's logs")(function*() {
        let afterEachLogs: ReadonlyArray<string> = []
        let afterAllLogs: ReadonlyArray<string> = []
        let testLogs: ReadonlyArray<string> = []

        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeAll(Effect.logInfo("log-beforeAll")),
            Test.beforeEach(Effect.logInfo("log-beforeEach")),
            Test.afterEach(function*() {
              afterEachLogs = (yield* TestLogger.entries).map((entry) => entry.message)
            }),
            Test.afterAll(function*() {
              afterAllLogs = (yield* TestLogger.entries).map((entry) => entry.message)
            }),
            Test.test("t")(function*() {
              yield* Effect.logInfo("log-test")
              testLogs = (yield* TestLogger.entries).map((entry) => entry.message)
            })
          ]),
          { settings: { telemetry: "always" } }
        )

        Assert.strictEquals(TestReport.summarize(report).passed, 1)
        Assert.equals(testLogs, ["log-test"])
        Assert.equals(afterEachLogs, ["log-beforeAll", "log-beforeEach"])
        Assert.equals(afterAllLogs, ["log-beforeAll", "log-beforeEach"])
        Assert.equals(outputOf(Assert.present(TestReport.test(report, ["s", "t"]))), ["Info log-test"])
        Assert.equals(outputOf(Assert.present(TestReport.suite(report, ["s"]))), [
          "Info log-beforeAll",
          "Info log-beforeEach"
        ])
      })

      yield* Test.test("a hook uses its suite's TestConsole and does not see a test's console writes")(function*() {
        let afterEachConsole: ReadonlyArray<unknown> = []
        let afterAllConsole: ReadonlyArray<unknown> = []
        let testConsole: ReadonlyArray<unknown> = []

        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeAll(Console.log("con-beforeAll")),
            Test.beforeEach(Console.log("con-beforeEach")),
            Test.afterEach(function*() {
              afterEachConsole = yield* TestConsole.logLines
            }),
            Test.afterAll(function*() {
              afterAllConsole = yield* TestConsole.logLines
            }),
            Test.test("t")(function*() {
              yield* Console.log("con-test")
              testConsole = yield* TestConsole.logLines
            })
          ])
        )

        Assert.strictEquals(TestReport.summarize(report).passed, 1)
        Assert.equals(testConsole, ["con-test"])
        Assert.equals(afterEachConsole, ["con-beforeAll", "con-beforeEach"])
        Assert.equals(afterAllConsole, ["con-beforeAll", "con-beforeEach"])
      })
    })

    yield* Test.suite("sharing state through a shared service")(function*() {
      yield* Test.test("what beforeAll puts in a shared service is seen by every test")(function*() {
        const seen: Array<string> = []
        const report = yield* Test.run(
          Test.suite({ label: "s", shared: SharedBoard.layer })([
            Test.beforeAll(function*() {
              const board = yield* SharedBoard
              board.seed = "initialized"
            }),
            Test.test("first")(function*() {
              seen.push((yield* SharedBoard).seed)
            }),
            Test.test("second")(function*() {
              seen.push((yield* SharedBoard).seed)
            })
          ])
        )

        Assert.strictEquals(TestReport.summarize(report).passed, 2)
        Assert.equals(seen, ["initialized", "initialized"])
      })

      yield* Test.test("what beforeEach puts in a shared service is seen by the run's layers and the test")(
        function*() {
          const seen: Array<{
            readonly snapshot: { readonly turn: number; readonly rows: ReadonlyArray<string> }
            readonly board: { readonly turn: number; readonly rows: ReadonlyArray<string> }
          }> = []

          const report = yield* Test.run(
            Test.suite({ label: "s", shared: SharedBoard.layer, layer: RunSnapshot.layer })([
              Test.beforeEach(function*() {
                const board = yield* SharedBoard
                board.turn++
                board.rows.length = 0
                board.rows.push(`ready-${board.turn}`)
              }),
              Test.test("first")(function*() {
                const snapshot = yield* RunSnapshot
                const board = yield* SharedBoard
                seen.push({
                  snapshot: { turn: snapshot.turn, rows: snapshot.rows },
                  board: { turn: board.turn, rows: board.rows.slice() }
                })
                board.rows.push("mutated-by-first")
              }),
              Test.test("second")(function*() {
                const snapshot = yield* RunSnapshot
                const board = yield* SharedBoard
                seen.push({
                  snapshot: { turn: snapshot.turn, rows: snapshot.rows },
                  board: { turn: board.turn, rows: board.rows.slice() }
                })
              })
            ])
          )

          Assert.strictEquals(TestReport.summarize(report).passed, 2)
          Assert.equals(seen, [
            { snapshot: { turn: 1, rows: ["ready-1"] }, board: { turn: 1, rows: ["ready-1"] } },
            { snapshot: { turn: 2, rows: ["ready-2"] }, board: { turn: 2, rows: ["ready-2"] } }
          ])
        }
      )
    })

    yield* Test.suite("resources acquired by hooks")(function*() {
      yield* Test.test("what an each-hook acquired is released after the afterEach hooks of the run")(function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeEach(Effect.acquireRelease(note("acquire-before"), () => note("release-before"))),
            Test.afterEach(Effect.acquireRelease(note("afterEach"), () => note("release-after"))),
            Test.test("t")(note("body"))
          ])
        )
        Assert.equals(outcomes(report), { "s › t": "Succeeded" })
        Assert.equals(notes, ["acquire-before", "body", "afterEach", "release-after", "release-before"])
      })

      yield* Test.test("what an all-hook acquired is released after the afterAll hooks, during suite cleanup")(
        function*() {
          const { note, notes } = makeNotes()
          const spec = Test.suite("s")([
            Test.beforeAll(Effect.acquireRelease(note("acquire-before"), () => note("release-before"))),
            Test.afterAll(Effect.acquireRelease(note("afterAll"), () => note("release-after"))),
            Test.test("a")(note("a")),
            Test.test("b")(note("b"))
          ])

          const report = yield* Test.run(spec, {
            onEvent: (event) =>
              event._tag === "SuiteStarted" || event._tag === "SuiteEnded"
                ? note(event._tag)
                : Effect.void
          })
          Assert.strictEquals(TestReport.summarize(report).passed, 2)
          Assert.equals(notes, [
            "SuiteStarted",
            "acquire-before",
            "a",
            "b",
            "afterAll",
            "release-after",
            "release-before",
            "SuiteEnded"
          ])
        }
      )
    })
  })

  yield* Test.suite("values of hooks")(function*() {
    yield* Test.test("a beforeAll value is the one instance the tests of its suite and of nested suites read")(
      function*() {
        let made = 0
        const seen: Array<object> = []
        const report = yield* Test.run(
          Test.suite("s")(function*() {
            const server = yield* Test.beforeAll(Effect.sync(() => ({ id: ++made })))

            yield* Test.test("a")(function*() {
              seen.push(yield* server)
            })

            yield* Test.suite("inner")(function*() {
              yield* Test.test("b")(function*() {
                seen.push(yield* server)
              })
            })
          })
        )
        Assert.equals(outcomes(report), { "s › a": "Succeeded", "s › inner › b": "Succeeded" })
        Assert.strictEquals(made, 1)
        Assert.strictEquals(seen.length, 2)
        Assert.strictEquals(seen[0], seen[1])
      }
    )

    yield* Test.test("a beforeEach value is fresh for every run of every test, retries included")(function*() {
      let made = 0
      let attempts = 0
      const seen: Array<string> = []
      const report = yield* Test.run(
        Test.suite("s")(function*() {
          const id = yield* Test.beforeEach(Effect.sync(() => ++made))

          yield* Test.test("a")(function*() {
            seen.push(`a ${yield* id}`)
          })

          yield* Test.test({ label: "flaky", retries: 1 })(function*() {
            seen.push(`flaky ${yield* id}`)
            if (++attempts < 2) return yield* Effect.fail("again")
          })
        })
      )
      Assert.equals(outcomes(report), { "s › a": "Succeeded", "s › flaky": "Succeeded" })
      Assert.equals(seen, ["a 1", "flaky 2", "flaky 3"])
    })

    yield* Test.test("concurrent tests each read the beforeEach value of their own run")(function*() {
      let made = 0
      let arrived = 0
      const seen: Array<readonly [number, number]> = []
      const together = yield* Deferred.make<void>()
      const report = yield* Test.run(
        Test.suite({ label: "s", concurrency: "unbounded" })(function*() {
          const id = yield* Test.beforeEach(Effect.sync(() => ++made))

          for (const label of ["a", "b", "c"]) {
            yield* Test.test(label)(function*() {
              const first = yield* id
              if (++arrived === 3) yield* Deferred.succeed(together, undefined)
              yield* Deferred.await(together)
              seen.push([first, yield* id])
            })
          }
        })
      )
      Assert.strictEquals(TestReport.summarize(report).passed, 3)
      Assert.equals([...seen].sort(([a], [b]) => a - b), [[1, 1], [2, 2], [3, 3]])
    })

    yield* Test.test("later hooks and after parts read the values of the hooks before them")(function*() {
      const seen: Array<string> = []
      const report = yield* Test.run(
        Test.suite("s")(function*() {
          const db = yield* Test.beforeAll(Effect.succeed("db"))

          const conn = yield* Test.beforeEach(Effect.map(db, (name) => `${name}-conn`))

          yield* Test.afterEach(function*() {
            seen.push(`afterEach ${yield* conn}`)
          })

          yield* Test.afterAll(function*() {
            seen.push(`afterAll ${yield* db}`)
          })

          yield* Test.test("t")(function*() {
            seen.push(`t ${yield* conn}`)
          })
        })
      )
      Assert.equals(outcomes(report), { "s › t": "Succeeded" })
      Assert.equals(seen, ["t db-conn", "afterEach db-conn", "afterAll db"])
    })

    yield* Test.test("in a list, a hook held in a const is read through its value")(function*() {
      let seen: number | undefined
      const id = Test.beforeEach(Effect.succeed(7))
      const report = yield* Test.run(
        Test.suite("s")([
          id,
          Test.test("t")(function*() {
            seen = yield* id.value
          })
        ])
      )
      Assert.equals(outcomes(report), { "s › t": "Succeeded" })
      Assert.strictEquals(seen, 7)
    })

    yield* Test.test("a hook that returns undefined has a value")(function*() {
      const nothing = Test.beforeAll(Effect.succeed(undefined))
      const report = yield* Test.run(
        Test.suite("s")([
          nothing,
          Test.test("t")(function*() {
            Assert.isUndefined(yield* nothing.value)
          })
        ])
      )
      Assert.equals(outcomes(report), { "s › t": "Succeeded" })
    })

    yield* Test.test("reading a value where its hook has not run fails with why")(function*() {
      const server = Test.beforeAll(Effect.succeed("server"))
      const dir = Test.beforeEach(Effect.succeed("dir"))
      const report = yield* Test.run(
        Test.suite("s")([
          Test.suite("owner")([server, Test.test("t")(server.value)]),
          Test.suite("sibling")([Test.test("t")(server.value)]),
          Test.suite("early")([dir, Test.beforeAll(dir.value), Test.test("t")(Effect.void)])
        ])
      )
      Assert.equals(outcomes(report), {
        "s › owner › t": "Succeeded",
        "s › sibling › t": "Failed",
        "s › early › t": "Failed"
      })
      Assert.includes(
        failureText(TestReport.test(report, ["s", "sibling", "t"])),
        "The value of a Test.beforeAll/aroundAll hook was read where that hook has not run: it is readable in the tests of the hook's suite and in the hooks that run after it"
      )
      Assert.includes(
        failureText(TestReport.test(report, ["s", "early", "t"])),
        "The value of a Test.beforeEach/aroundEach hook was read where that hook has not run"
      )
    })

    yield* Test.test("the layers and dynamic specs beneath a suite read its beforeAll value")(function*() {
      const seen: Array<string> = []
      const report = yield* Test.run(
        Test.suite("s")(function*() {
          const server = yield* Test.beforeAll(Effect.succeed("server"))

          yield* Test.suite({ label: "inner", layer: Layer.effect(Url, server) })(function*() {
            yield* Test.test("t")(function*() {
              seen.push(yield* Url)
            })
          })

          yield* Test.dynamic(Effect.map(server, (name) => Test.test(`made with ${name}`)(Effect.void)))
        })
      )
      Assert.equals(outcomes(report), { "s › inner › t": "Succeeded", "s › made with server": "Succeeded" })
      Assert.equals(seen, ["server"])
    })
  })
})
