import { assert } from "@effect/vitest"
import { Config, Context, Deferred, Duration, Effect, Layer, Option } from "effect"
import {
  Test,
  TestAnnotation,
  type TestEvent,
  TestExecutor,
  TestFailure,
  TestReport,
  TestSettings
} from "effect/testing"
import { makeNotes, outcomes, outputOf, renderTree, trace } from "./support.ts"

class Shared extends Context.Service<Shared, { readonly id: number }>()("Shared") {}
class PerRun extends Context.Service<PerRun, { readonly id: number }>()("PerRun") {}

export default Test.root("Dynamic specs")(function*() {
  // ---------------------------------------------------------------------------
  // What it makes: one suite or one test, which takes its place
  // ---------------------------------------------------------------------------

  yield* Test.suite("what it makes")(function*() {
    const makers: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
      ["an Effect", Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))],
      [
        "a generator function",
        Test.dynamic(function*() {
          const label = yield* Effect.succeed("t")
          return Test.test(label)(Effect.void)
        })
      ]
    ]

    for (const [name, dynamic] of makers) {
      yield* Test.test(`a dynamic spec takes ${name} as its maker`)(function*() {
        const report = yield* Test.run(Test.suite("root")([dynamic]))
        assert.deepStrictEqual(outcomes(report), { "root › t": "Succeeded" })
      })
    }

    yield* Test.test("a test it makes sits at its id, with the labels of the suites above and its own")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.test("sibling")(Effect.void),
          Test.dynamic(Effect.succeed(Test.test("made")(Effect.void)))
        ])
      )
      assert.deepStrictEqual(report.tests.map((test) => [test.id, test.labels]), [
        ["0", ["root", "sibling"]],
        ["1", ["root", "made"]]
      ])
    })

    yield* Test.test("a suite it makes sits at its id, its tests beneath, with the labels of the suites above")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")([
            Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("a")(Effect.void), Test.test("b")(Effect.void)])))
          ])
        )
        assert.deepStrictEqual(TestReport.suite(report, "0")?.labels, ["root", "made"])
        assert.deepStrictEqual(report.tests.map((test) => [test.id, test.labels]), [
          ["0/0", ["root", "made", "a"]],
          ["0/1", ["root", "made", "b"]]
        ])
      }
    )

    yield* Test.test("what it makes is run in its place: a made test starts no suite of its own")(function*() {
      const report = yield* Test.run(Test.suite("root")([Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))]))
      assert.deepStrictEqual(trace(report.events), [
        "Discovered",
        "SuiteStarted ",
        "Discovered",
        "TestStarted 0",
        "TestEnded 0 Succeeded",
        "SuiteEnded "
      ])
    })

    // the types accept another dynamic spec, which is a `Spec`; anything that
    // is not a spec only JavaScript can pass
    const notMade: ReadonlyArray<readonly [string, Test.Spec<never>, string]> = [
      [
        "another dynamic spec",
        Test.dynamic(Effect.succeed(Test.dynamic(Effect.succeed(Test.test("t")(Effect.void))))),
        "a Dynamic"
      ],
      [
        "an array of tests",
        Test.dynamic(Effect.succeed([Test.test("t")(Effect.void)] as unknown as Test.Spec<never>)),
        "Case"
      ]
    ]

    for (const [name, dynamic, expectedGiven] of notMade) {
      yield* Test.test(`making ${name} fails the suite it is in with InvalidSpec (DynamicResult), and runs nothing`)(
        function*() {
          const report = yield* Test.run(Test.suite("root")([dynamic]))
          assert.deepStrictEqual(report.tests, [])
          const failure = TestReport.suite(report, "")?.failure
          assert.isDefined(failure)
          const item = TestFailure.failures(failure!)[0]
          assert.strictEqual(item?._tag, "InvalidSpec")
          if (item?._tag === "InvalidSpec") {
            assert.strictEqual(item.rule, "DynamicResult")
            assert.include(item.given, expectedGiven)
          }
        }
      )
    }
  })

  // ---------------------------------------------------------------------------
  // Discovery: a placeholder, then what was made in its place
  // ---------------------------------------------------------------------------

  yield* Test.suite("discovery")(function*() {
    yield* Test.test("the first Discovered holds a placeholder with its id and the labels of the suites above")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")([Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("t")(Effect.void)])))])
        )
        const first = report.events.find((event) => event._tag === "Discovered")
        assert.deepStrictEqual(first?.root._tag === "Suite" ? first.root.children : undefined, [
          { _tag: "Dynamic", id: "0", labels: ["root"], selected: true }
        ])
      }
    )

    yield* Test.test("a later Discovered replaces the placeholder with the node of what was made")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("t")(Effect.void)])))])
      )
      const discovered = report.events.filter((event) => event._tag === "Discovered")
      assert.deepStrictEqual(discovered.map((event) => renderTree(event.root)), ["{ <0>}", "{0 0/0}"])
      assert.deepStrictEqual(discovered[1].root.labels, ["root", "made"])
    })
  })

  // ---------------------------------------------------------------------------
  // Making: work of the suite it is in
  // ---------------------------------------------------------------------------

  yield* Test.suite("making")(function*() {
    yield* Test.test("the maker runs once, when the run reaches it, not when declared or first discovered")(
      function*() {
        const { note, notes } = makeNotes()
        let made = 0
        let madeAtFirstDiscovered = -1

        const spec = Test.suite("root")([
          Test.test("first")(note("first")),
          Test.dynamic(function*() {
            made++
            yield* note("make")
            return Test.test({ label: "made", repeats: 2 })(note("made"))
          }),
          Test.test("last")(note("last"))
        ])
        assert.strictEqual(made, 0)

        yield* TestExecutor.run(spec, {
          onEvent: (event) =>
            Effect.sync(() => {
              if (event._tag === "Discovered" && madeAtFirstDiscovered === -1) madeAtFirstDiscovered = made
            })
        })

        assert.strictEqual(madeAtFirstDiscovered, 0)
        assert.strictEqual(made, 1)
        assert.deepStrictEqual(notes, ["first", "make", "made", "made", "last"])
      }
    )

    yield* Test.test("the maker sees the shared layers above, never a layer")(function*() {
      const seen: Record<string, boolean> = {}
      const report = yield* Test.run(
        Test.suite({
          label: "root",
          shared: Layer.succeed(Shared, { id: 1 }),
          layer: Layer.succeed(PerRun, { id: 1 })
        })([
          Test.dynamic(function*() {
            seen.shared = Option.isSome(yield* Effect.serviceOption(Shared))
            seen.layer = Option.isSome(yield* Effect.serviceOption(PerRun))
            return Test.test("t")(Effect.void)
          })
        ])
      )
      assert.strictEqual(report.summary.passed, 1)
      assert.deepStrictEqual(seen, { shared: true, layer: false })
    })

    yield* Test.test("the maker reads the env and the settings of the suite it is in")(function*() {
      let seen: ReadonlyArray<unknown> = []
      const report = yield* Test.run(
        Test.suite({ label: "outer", env: { OUTER: "1", BOTH: "outer" } })([
          Test.suite({ label: "inner", env: { BOTH: "inner" }, retries: 3 })([
            Test.dynamic(function*() {
              seen = [
                yield* Config.String("OUTER"),
                yield* Config.String("BOTH"),
                (yield* TestSettings.CurrentSettings).retries
              ]
              return Test.test({ label: "t", env: { BOTH: "test" }, retries: 0 })(Effect.void)
            })
          ])
        ])
      )
      assert.strictEqual(report.summary.passed, 1)
      assert.deepStrictEqual(seen, ["1", "inner", 3])
    })

    yield* Test.test("what the maker logs is on the SuiteEnded of the suite it is in")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.beforeAll(Effect.log("beforeAll")),
          Test.dynamic(function*() {
            yield* Effect.log("making")
            return Test.suite("made")([Test.test("t")(Effect.log("body"))])
          })
        ])
      )
      const root = TestReport.suite(report, "")
      // the SuiteEnded itself, so that empty output also proves the made suite ended
      const made = report.events.find((event): event is TestEvent.SuiteEnded =>
        event._tag === "SuiteEnded" && event.id === "0"
      )
      const test = TestReport.test(report, ["root", "made", "t"])
      assert.isDefined(root)
      assert.isDefined(made)
      assert.isDefined(test)
      assert.deepStrictEqual(outputOf(root), ["Info beforeAll", "Info making"])
      assert.deepStrictEqual(outputOf(made), [])
      assert.deepStrictEqual(outputOf(test), ["Info body"])
    })

    yield* Test.test("what the maker acquired is released once what it made has run")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite("root")([
        Test.dynamic(function*() {
          yield* Effect.acquireRelease(note("acquire"), () => note("release"))
          return Test.suite("made")([Test.test("a")(note("a")), Test.test("b")(note("b"))])
        })
      ])

      yield* TestExecutor.run(spec, {
        onEvent: (event) => event._tag === "SuiteEnded" ? note(`SuiteEnded ${event.id}`) : Effect.void
      })

      assert.deepStrictEqual(notes, ["acquire", "a", "b", "SuiteEnded 0", "release", "SuiteEnded "])
    })

    yield* Test.test("what a made suite holds can be dynamic too, made with what the outer made suite shares")(
      function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(
          Test.suite("root")([
            Test.dynamic(function*() {
              yield* Effect.addFinalizer(() => note("outer:release"))
              return Test.suite({ label: "outer", shared: Layer.succeed(Shared, { id: 7 }) })([
                Test.dynamic(function*() {
                  const { id } = yield* Shared
                  yield* Effect.addFinalizer(() => note("inner:release"))
                  yield* Effect.log(`inner:make:${id}`)
                  return Test.test("leaf")(note("leaf"))
                })
              ])
            })
          ])
        )
        assert.deepStrictEqual(report.tests.map((test) => [test.id, test.labels]), [["0/0", ["root", "outer", "leaf"]]])
        const outer = TestReport.suite(report, "0")
        assert.isDefined(outer)
        assert.deepStrictEqual(outputOf(outer), ["Info inner:make:7"])
        assert.deepStrictEqual(notes, ["leaf", "inner:release", "outer:release"])
      }
    )
  })

  // ---------------------------------------------------------------------------
  // Timeouts: the nearest one above
  // ---------------------------------------------------------------------------

  yield* Test.suite("timeouts")(function*() {
    yield* Test.test("making is bounded by the nearest timeout above, and fails the suite it is in")(function*() {
      const report = yield* Test.run(
        Test.suite({ label: "root", timeout: "25 millis" })([Test.dynamic(Effect.never)])
      )
      const failure = TestReport.suite(report, "")?.failure
      assert.isDefined(failure)
      const item = TestFailure.failures(failure!)[0]
      assert.strictEqual(item?._tag, "TimedOut")
      if (item?._tag === "TimedOut") {
        assert.strictEqual(item.phase, "setup")
        assert.isTrue(Duration.equals(item.timeout, Duration.millis(25)))
      }
    })

    yield* Test.test("releasing is bounded by the timeout again, and fails the suite it is in")(function*() {
      const gate = yield* Deferred.make<void>()
      const report = yield* Test.run(
        Test.suite({ label: "root", timeout: "25 millis" })([
          Test.dynamic(function*() {
            yield* Effect.addFinalizer(() => Deferred.await(gate))
            return Test.test("t")(Effect.void)
          })
        ])
      )
      yield* Deferred.succeed(gate, undefined)

      assert.deepStrictEqual(outcomes(report), { "root › t": "Succeeded" })
      const failure = TestReport.suite(report, "")?.failure
      assert.isDefined(failure)
      const item = TestFailure.failures(failure!)[0]
      assert.strictEqual(item?._tag, "TimedOut")
      if (item?._tag === "TimedOut") {
        assert.strictEqual(item.phase, "cleanup")
        assert.isTrue(Duration.equals(item.timeout, Duration.millis(25)))
      }
    })
  })

  // ---------------------------------------------------------------------------
  // Failures: the suite it is in fails, with no event of its own
  // ---------------------------------------------------------------------------

  yield* Test.suite("failures")(function*() {
    yield* Test.test("a failing maker fails the suite it is in, the dynamic spec's parent, with its cause")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")([
            Test.suite("inner")([Test.dynamic(Effect.fail("maker boom"))])
          ])
        )
        assert.deepStrictEqual(trace(report.events), [
          "Discovered",
          "SuiteStarted ",
          "SuiteStarted 0",
          "SuiteFailed 0",
          "SuiteEnded 0",
          "SuiteEnded "
        ])
        assert.deepStrictEqual(TestReport.suite(report, "0")?.labels, ["root", "inner"])
        const failure = TestReport.suite(report, "0")?.failure
        assert.isDefined(failure)
        assert.include(TestFailure.failures(failure!).map(TestFailure.message).join("\n"), "maker boom")
        assert.strictEqual(report.summary.failed, 1)
      }
    )

    yield* Test.test("a failing release fails the suite it is in, after what it made has run")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.dynamic(function*() {
            yield* Effect.addFinalizer(() => Effect.die("release boom"))
            return Test.test("t")(Effect.void)
          })
        ])
      )
      assert.deepStrictEqual(outcomes(report), { "root › t": "Succeeded" })
      const failure = TestReport.suite(report, "")?.failure
      assert.isDefined(failure)
      assert.include(TestFailure.failures(failure!).map(TestFailure.message).join("\n"), "release boom")
    })

    const setups: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
      [
        "a shared layer",
        Test.suite({ label: "root", shared: Layer.effect(Shared, Effect.fail("setup boom")) })([
          Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))
        ])
      ],
      [
        "a beforeAll hook",
        Test.suite("root")([
          Test.beforeAll(Effect.fail("setup boom")),
          Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))
        ])
      ]
    ]

    for (const [name, spec] of setups) {
      yield* Test.test(`when ${name} above failed, the maker does not run and the suite fails with that cause`)(
        function*() {
          const report = yield* Test.run(spec)
          assert.deepStrictEqual(report.tests, [])
          const failure = TestReport.suite(report, "")?.failure
          assert.isDefined(failure)
          assert.include(TestFailure.failures(failure!).map(TestFailure.message).join("\n"), "setup boom")
        }
      )
    }
  })

  // ---------------------------------------------------------------------------
  // Ignore: nothing is made, and the placeholder stays
  // ---------------------------------------------------------------------------

  yield* Test.suite("ignore")(function*() {
    const ignores: ReadonlyArray<readonly [string, boolean | Effect.Effect<boolean>]> = [
      ["true", true],
      ["an Effect that returns true", Effect.succeed(true)]
    ]

    for (const [name, ignore] of ignores) {
      yield* Test.test(`with ignore ${name} above, the maker does not run and the placeholder stays`)(function*() {
        let made = false
        const report = yield* Test.run(
          Test.suite("root")([
            Test.suite({ label: "skipped", ignore })([
              Test.dynamic(Effect.sync(() => {
                made = true
                return Test.test("t")(Effect.void)
              }))
            ])
          ])
        )
        assert.isFalse(made)
        assert.deepStrictEqual(
          report.events.flatMap((event) => event._tag === "Discovered" ? [renderTree(event.root)] : []),
          ["{ {0 <0/0>}}"]
        )
        assert.deepStrictEqual(report.tests, [])
      })
    }
  })

  // ---------------------------------------------------------------------------
  // Selection: made when it may hold a selected test, then applied as usual
  // ---------------------------------------------------------------------------

  yield* Test.suite("selection")(function*() {
    const rows: ReadonlyArray<readonly [string, TestExecutor.Selection, boolean, ReadonlyArray<string>]> = [
      ["ids naming only a sibling leave it unmade", { ids: ["0"] }, false, ["0"]],
      ["ids naming it make it and run all it made", { ids: ["1"] }, true, ["1/0", "1/1"]],
      ["ids naming a test it makes make it and run that test only", { ids: ["1/1"] }, true, ["1/1"]],
      ["ids naming a suite above make it and run everything", { ids: [""] }, true, ["0", "1/0", "1/1"]],
      ["tags make it and run the matching tests it made", { tags: ["pick"] }, true, ["1/0"]],
      ["excludeTags make it and skip the excluded tests it made", { excludeTags: ["skip", "sib"] }, true, ["1/0"]],
      ["a name makes it and runs the matching tests it made", { name: "beta" }, true, ["1/1"]],
      ["tags matching nothing still make it and release it, and run nothing", { tags: ["none"] }, true, []]
    ]

    for (const [label, select, isMade, ids] of rows) {
      yield* Test.test(label)(function*() {
        let made = false
        let released = false
        const report = yield* Test.run(
          Test.suite("root")([
            Test.test({ label: "sibling", tags: ["sib"] })(Effect.void),
            Test.dynamic(function*() {
              made = true
              yield* Effect.addFinalizer(() => Effect.sync(() => void (released = true)))
              return Test.suite("made")([
                Test.test({ label: "alpha", tags: ["pick"] })(Effect.void),
                Test.test({ label: "beta", tags: ["skip"] })(Effect.void)
              ])
            })
          ]),
          { select }
        )
        assert.strictEqual(made, isMade)
        assert.strictEqual(released, isMade)
        assert.deepStrictEqual(report.tests.flatMap((test) => test.result === undefined ? [] : [test.id]), ids)
      })
    }
  })

  // ---------------------------------------------------------------------------
  // Options: those of the suites above apply to what it makes
  // ---------------------------------------------------------------------------

  yield* Test.suite("options")(function*() {
    yield* Test.test("the settings, env, tags and failing of the suites above apply to what it makes")(function*() {
      let attempts = 0
      const report = yield* Test.run(
        Test.suite({ label: "root", tags: ["outer"], retries: 2, failing: true, env: { A: "1" } })([
          Test.dynamic(Effect.succeed(
            Test.test({ label: "t", tags: ["own"] })(function*() {
              attempts++
              assert.strictEqual((yield* TestSettings.CurrentSettings).retries, 2)
              assert.strictEqual(yield* Config.String("A"), "1")
              return yield* Effect.fail("expected failure")
            })
          ))
        ])
      )
      const ended = TestReport.test(report, ["root", "t"])
      assert.isDefined(ended)
      assert.strictEqual(ended.result?._tag, "Succeeded")
      assert.strictEqual(attempts, 1)
      assert.deepStrictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["outer", "own"])
    })

    yield* Test.test("a layer above is built for every run of every test it makes")(function*() {
      let builds = 0
      const seen: Array<number> = []
      const report = yield* Test.run(
        Test.suite({ label: "root", layer: Layer.sync(PerRun, () => ({ id: ++builds })) })([
          Test.dynamic(Effect.succeed(
            Test.suite("made")([
              Test.test("a")(Effect.map(PerRun, ({ id }) => void seen.push(id))),
              Test.test("b")(Effect.map(PerRun, ({ id }) => void seen.push(id)))
            ])
          ))
        ])
      )
      assert.strictEqual(report.summary.passed, 2)
      assert.deepStrictEqual(seen, [1, 2])
    })

    yield* Test.test("a shared layer above is the one instance the maker and the tests it makes see")(function*() {
      let builds = 0
      const seen: Array<number> = []
      const report = yield* Test.run(
        Test.suite({ label: "root", shared: Layer.sync(Shared, () => ({ id: ++builds })) })([
          Test.dynamic(function*() {
            seen.push((yield* Shared).id)
            return Test.test("t")(Effect.map(Shared, ({ id }) => void seen.push(id)))
          })
        ])
      )
      assert.strictEqual(report.summary.passed, 1)
      assert.strictEqual(builds, 1)
      assert.deepStrictEqual(seen, [1, 1])
    })
  })
})
