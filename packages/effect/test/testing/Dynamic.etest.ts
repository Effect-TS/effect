import { Cause, Config, Context, Deferred, Effect, Layer, Option } from "effect"
import { Assert, Test, TestAnnotation, TestFailure, TestSettings } from "effect/testing"
import { type TestEvent, TestExecutor, TestReport } from "effect/testing/runner"
import { makeNotes, nodesOf, outcomes, outputOf, renderTree, trace } from "./support.ts"

class Shared extends Context.Service<Shared, { readonly id: number }>()("Shared") {}
class PerRun extends Context.Service<PerRun, { readonly id: number }>()("PerRun") {}

export default Test.root("Dynamic specs")(function*() {
  // ---------------------------------------------------------------------------
  // What it makes: one suite or one test, which takes its place
  // ---------------------------------------------------------------------------

  yield* Test.test("a standalone maker keeps an owner for release failures after replacement")(function*() {
    const test = Test.test("child")(Effect.void)
    for (const made of [test, Test.suite("group")([test]), Test.suite([test])]) {
      const report = yield* Test.run(Test.dynamic(function*() {
        yield* Effect.addFinalizer(() => Effect.die("cleanup"))
        return made
      }))
      const direct = yield* Test.run(made)
      for (const view of [report, TestReport.fromEvents(report.events)]) {
        Assert.strictEquals(TestReport.tests(view)[0].id, TestReport.tests(direct)[0].id)
        const summary = TestReport.summarize(view)
        Assert.equals([summary.passed, summary.failed], [1, 1])
        Assert.hasTag(view.root, "Suite")
        Assert.strictEquals(Cause.squash(Assert.present(view.root.failure)), "cleanup")
      }
    }
  })

  yield* Test.test("only a resolved empty spec fails the no-tests check")(function*() {
    const empty = Test.dynamic(Effect.succeed(Test.suite("empty")([])))
    const nested = Test.suite("outer")([Test.dynamic(Effect.succeed(Test.suite([empty])))])
    for (const spec of [empty, nested]) {
      const report = yield* Test.run(spec)
      Assert.hasTag(report.root, "Suite")
      Assert.instanceOf(Cause.squash(Assert.present(report.root.failure)), TestFailure.NoTestsError)
      const allowed = yield* Test.run(spec, { failOnNoTests: false })
      Assert.strictEquals(TestReport.summarize(allowed).failed, 0)
    }
    const selectedOut = yield* Test.run(Test.dynamic(Effect.succeed(Test.test("leaf")(Effect.void))), {
      select: { ids: ["other"] }
    })
    Assert.strictEquals(TestReport.summarize(selectedOut).failed, 0)
    const failed = yield* Test.run(Test.dynamic(Effect.fail("maker")))
    Assert.strictEquals(failed.events.filter((e) => e._tag === "SuiteFailed").length, 1)
  })

  yield* Test.test("bail counts failed suites once while retaining every cause")(function*() {
    const group = (label: string) => Test.suite(label)([Test.dynamic(Effect.fail(1)), Test.dynamic(Effect.fail(2))])
    const report = yield* Test.run(
      Test.root([
        group("first"),
        Test.test("between")(Effect.void),
        group("second"),
        Test.test("last")(Effect.void)
      ]),
      { bail: 2 }
    )
    const first = Assert.present(TestReport.suite(report, ["first"]))
    Assert.strictEquals(Assert.present(first.failure).reasons.length, 2)
    Assert.strictEquals(TestReport.summarize(report).failed, 2)
    Assert.equals(TestReport.tests(report).map((test) => test.status), ["passed", "skipped"])
  })

  yield* Test.test("an inherited predicate checks the maker and each made test separately")(function*() {
    let calls = 0
    const report = yield* Test.run(
      Test.root({ ignore: Effect.sync(() => ++calls > 1) })([
        Test.dynamic(Effect.succeed(Test.test("child")(Effect.void)))
      ])
    )
    Assert.strictEquals(calls, 2)
    Assert.strictEquals(TestReport.tests(report)[0].status, "ignored")
  })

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
        Assert.equals(outcomes(report), { "root › t": "Succeeded" })
      })
    }

    yield* Test.test("a test it makes takes its place, with the labels of the suites above and its own")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.test("sibling")(Effect.void),
          Test.dynamic(Effect.succeed(Test.test("made")(Effect.void)))
        ])
      )
      Assert.equals(TestReport.tests(report).map((test) => test.labels), [["root", "sibling"], ["root", "made"]])
    })

    yield* Test.test("a suite it makes takes its place, its tests beneath, with the labels of the suites above")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")([
            Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("a")(Effect.void), Test.test("b")(Effect.void)])))
          ])
        )
        const made = Assert.present(TestReport.suite(report, ["root", "made"]))
        Assert.equals(TestReport.tests(made).map((test) => test.labels), [["root", "made", "a"], ["root", "made", "b"]])
      }
    )

    yield* Test.test("what it makes has the ids of the same specs declared in its place")(function*() {
      const made = Test.suite("made")([Test.test("a")(Effect.void)])
      const dynamic = yield* Test.run(Test.suite("root")([Test.dynamic(Effect.succeed(made))]))
      const declared = yield* Test.run(Test.suite("root")([made]))
      Assert.equals(
        TestReport.tests(dynamic).map((test) => test.id),
        TestReport.tests(declared).map((test) => test.id)
      )
    })

    yield* Test.test("what it makes is run in its place: a made test starts no suite of its own")(function*() {
      const report = yield* Test.run(Test.suite("root")([Test.dynamic(Effect.succeed(Test.test("t")(Effect.void)))]))
      Assert.equals(trace(report.events), [
        "Discovered",
        "SuiteStarted root",
        "Discovered",
        "TestStarted root › t",
        "TestEnded root › t Succeeded",
        "SuiteEnded root"
      ])
    })

    // the types accept another dynamic spec, which is a `Spec`; anything that
    // is not a spec only JavaScript can pass
    const notMade: ReadonlyArray<readonly [string, Test.Spec<never>, string]> = [
      [
        "another dynamic spec",
        Test.dynamic(Effect.succeed(Test.dynamic(Effect.succeed(Test.test("t")(Effect.void))))),
        "Test.dynamic made a Dynamic, but a dynamic spec makes a suite or a test"
      ],
      [
        "an array of tests",
        Test.dynamic(Effect.succeed([Test.test("t")(Effect.void)] as unknown as Test.Spec<never>)),
        "Test.dynamic made object, but a dynamic spec makes a suite or a test"
      ]
    ]

    for (const [name, dynamic, message] of notMade) {
      yield* Test.test(`making ${name} fails the suite it is in with a defect, and runs nothing`)(function*() {
        const report = yield* Test.run(Test.suite("root")([dynamic]))
        Assert.equals(TestReport.tests(report), [])
        const failure = Assert.present(TestReport.suite(report, ["root"])?.failure)
        const defect = Cause.squash(failure)
        Assert.strictEquals(defect instanceof Error ? defect.message : undefined, message)
      })
    }
  })

  // ---------------------------------------------------------------------------
  // Discovery: a placeholder, then what was made in its place
  // ---------------------------------------------------------------------------

  yield* Test.suite("discovery")(function*() {
    yield* Test.test("the first Discovered holds a placeholder with the labels of the suites above")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")([Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("t")(Effect.void)])))])
        )
        const first = report.events.find((event) => event._tag === "Discovered")
        Assert.equals(
          first?.root._tag === "Suite" ? first.root.children.map(({ _tag, labels }) => ({ _tag, labels })) : undefined,
          [{ _tag: "Dynamic", labels: ["root"] }]
        )
      }
    )

    yield* Test.test("a later Discovered replaces the placeholder it names with the node of what was made")(
      function*() {
        const report = yield* Test.run(
          Test.suite("root")([Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("t")(Effect.void)])))])
        )
        const discovered = report.events.filter((event) => event._tag === "Discovered")
        Assert.equals(discovered.map((event) => renderTree(event.root)), ["{root <>}", "{made t}"])
        Assert.equals(discovered[1].root.labels, ["root", "made"])
        const placeholder = Assert.present(nodesOf(discovered[0].root).find((node) => node._tag === "Dynamic"))
        Assert.strictEquals(discovered[1].replaces, placeholder.id)
      }
    )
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
        Assert.strictEquals(made, 0)

        yield* TestExecutor.run(spec, {
          onEvent: (event) =>
            Effect.sync(() => {
              if (event._tag === "Discovered" && madeAtFirstDiscovered === -1) madeAtFirstDiscovered = made
            })
        })

        Assert.strictEquals(madeAtFirstDiscovered, 0)
        Assert.strictEquals(made, 1)
        Assert.equals(notes, ["first", "make", "made", "made", "last"])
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
      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.equals(seen, { shared: true, layer: false })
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
      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.equals(seen, ["1", "inner", 3])
    })

    yield* Test.test("what the maker logs is on the SuiteEnded of the suite it is in")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.beforeAll(Effect.log("beforeAll")),
          Test.dynamic(function*() {
            yield* Effect.log("making")
            return Test.suite("made")([Test.test("t")(Effect.log("body"))])
          })
        ]),
        { settings: { telemetry: "always" } }
      )
      const root = Assert.present(TestReport.suite(report, ["root"]))
      // the SuiteEnded itself, so that empty output also proves the made suite ended
      const made = Assert.present(
        report.events.find((event): event is TestEvent.SuiteEnded =>
          event._tag === "SuiteEnded" && event.labels.join(" › ") === "root › made"
        )
      )
      const test = Assert.present(TestReport.test(report, ["root", "made", "t"]))
      Assert.equals(outputOf(root), ["Info beforeAll", "Info making"])
      Assert.equals(outputOf(made), [])
      Assert.equals(outputOf(test), ["Info body"])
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
        onEvent: (event) => event._tag === "SuiteEnded" ? note(`SuiteEnded ${event.labels.join(" › ")}`) : Effect.void
      })

      Assert.equals(notes, ["acquire", "a", "b", "SuiteEnded root › made", "release", "SuiteEnded root"])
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
          ]),
          { settings: { telemetry: "always" } }
        )
        Assert.equals(TestReport.tests(report).map((test) => test.labels), [["root", "outer", "leaf"]])
        const outer = Assert.present(TestReport.suite(report, ["root", "outer"]))
        Assert.equals(outputOf(outer), ["Info inner:make:7"])
        Assert.equals(notes, ["leaf", "inner:release", "outer:release"])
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
      const failure = Assert.present(TestReport.suite(report, ["root"])?.failure)
      const found = Cause.findError(failure)
      Assert.isSuccess(found)
      const error = found.success
      Assert.instanceOf(error, TestFailure.TimeoutError)
      Assert.strictEquals(error.phase, "setup")
      Assert.includes(Cause.pretty(failure), "Timeout of 25ms exceeded while setting up")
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

      Assert.equals(outcomes(report), { "root › t": "Succeeded" })
      const failure = Assert.present(TestReport.suite(report, ["root"])?.failure)
      const found = Cause.findError(failure)
      Assert.isSuccess(found)
      const error = found.success
      Assert.instanceOf(error, TestFailure.TimeoutError)
      Assert.strictEquals(error.phase, "cleanup")
      Assert.includes(Cause.pretty(failure), "Timeout of 25ms exceeded while cleaning up")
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
        Assert.equals(trace(report.events), [
          "Discovered",
          "SuiteStarted root",
          "SuiteStarted root › inner",
          "SuiteFailed root › inner",
          "SuiteEnded root › inner",
          "SuiteEnded root"
        ])
        const failure = Assert.present(TestReport.suite(report, ["root", "inner"])?.failure)
        Assert.includes(Cause.pretty(failure), "maker boom")
        Assert.strictEquals(TestReport.summarize(report).failed, 1)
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
      Assert.equals(outcomes(report), { "root › t": "Succeeded" })
      const failure = Assert.present(TestReport.suite(report, ["root"])?.failure)
      Assert.includes(Cause.pretty(failure), "release boom")
    })

    yield* Test.test("what a failing maker acquired is released before the suite goes on")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.suite("root")([
          Test.dynamic(function*() {
            yield* Effect.addFinalizer(() => Effect.andThen(Effect.sleep("20 millis"), note("released")))
            return yield* Effect.fail("maker boom")
          }),
          Test.test("next")(note("next"))
        ])
      )
      Assert.equals(outcomes(report), { "root › next": "Succeeded" })
      Assert.equals(notes, ["released", "next"])
    })

    yield* Test.test("a failing ignore Effect above it fails the suite it is in with its own cause, like a maker")(
      function*() {
        let made = false
        const report = yield* Test.run(
          Test.suite({ label: "root", ignore: Effect.fail("ignore boom") })([
            Test.dynamic(Effect.sync(() => {
              made = true
              return Test.test("t")(Effect.void)
            }))
          ])
        )
        Assert.isFalse(made)
        const failure = Assert.present(TestReport.suite(report, ["root"])?.failure)
        Assert.success(Cause.findError(failure), "ignore boom")
      }
    )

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
          Assert.equals(TestReport.tests(report), [])
          const failure = Assert.present(TestReport.suite(report, ["root"])?.failure)
          Assert.includes(Cause.pretty(failure), "setup boom")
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
        Assert.isFalse(made)
        Assert.strictEquals(TestReport.summarize(report).failed, 0)
        Assert.equals(
          report.events.flatMap((event) => event._tag === "Discovered" ? [renderTree(event.root)] : []),
          ["{root {skipped <>}}"]
        )
        Assert.equals(TestReport.tests(report), [])
      })
    }
  })

  // ---------------------------------------------------------------------------
  // Selection: always made, as what it makes is not known; then applied as usual
  // ---------------------------------------------------------------------------

  yield* Test.suite("selection")(function*() {
    // the id of a node of an unselected run by its labels, or of the placeholder
    type IdOf = (labels: ReadonlyArray<string> | "placeholder") => string
    const rows: ReadonlyArray<readonly [string, (idOf: IdOf) => TestExecutor.Selection, ReadonlyArray<string>]> = [
      [
        "ids naming only a sibling still make it, and run the sibling",
        (idOf) => ({ ids: [idOf(["root", "sibling"])] }),
        [
          "root › sibling"
        ]
      ],
      ["ids naming it make it and run all it made", (idOf) => ({ ids: [idOf("placeholder")] }), [
        "root › made › alpha",
        "root › made › beta"
      ]],
      ["ids naming a test it makes make it and run that test only", (idOf) => ({
        ids: [idOf(["root", "made", "beta"])]
      }), ["root › made › beta"]],
      ["ids naming a suite it makes make it and run that suite", (idOf) => ({ ids: [idOf(["root", "made"])] }), [
        "root › made › alpha",
        "root › made › beta"
      ]],
      ["ids naming a suite above make it and run everything", (idOf) => ({ ids: [idOf(["root"])] }), [
        "root › sibling",
        "root › made › alpha",
        "root › made › beta"
      ]],
      ["tags make it and run the matching tests it made", () => ({ tags: ["pick"] }), ["root › made › alpha"]],
      ["excludeTags make it and skip the excluded tests it made", () => ({ excludeTags: ["skip", "sib"] }), [
        "root › made › alpha"
      ]],
      ["a name makes it and runs the matching tests it made", () => ({ name: "beta" }), ["root › made › beta"]],
      ["tags matching nothing still make it and release it, and run nothing", () => ({ tags: ["none"] }), []]
    ]

    for (const [label, select, ran] of rows) {
      yield* Test.test(label)(function*() {
        let made = false
        let released = false
        const spec = Test.suite("root")([
          Test.test({ label: "sibling", tags: ["sib"] })(Effect.void),
          Test.dynamic(function*() {
            made = true
            yield* Effect.addFinalizer(() => Effect.sync(() => void (released = true)))
            return Test.suite("made")([
              Test.test({ label: "alpha", tags: ["pick"] })(Effect.void),
              Test.test({ label: "beta", tags: ["skip"] })(Effect.void)
            ])
          })
        ])
        const all = yield* Test.run(spec)
        const first = Assert.present(all.events.find((event) => event._tag === "Discovered"))
        const idOf: IdOf = (labels) =>
          Assert.present(
            labels === "placeholder"
              ? nodesOf(first.root).find((node) => node._tag === "Dynamic")
              : TestReport.test(all, labels) ?? TestReport.suite(all, labels)
          ).id
        made = false
        released = false

        const report = yield* Test.run(spec, { select: select(idOf) })
        Assert.isTrue(made)
        Assert.isTrue(released)
        Assert.equals(
          TestReport.tests(report).flatMap((test) => test.result === undefined ? [] : [test.labels.join(" › ")]),
          ran
        )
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
              Assert.strictEquals((yield* TestSettings.CurrentSettings).retries, 2)
              Assert.strictEquals(yield* Config.String("A"), "1")
              return yield* Effect.fail("expected failure")
            })
          ))
        ])
      )
      const ended = Assert.present(TestReport.test(report, ["root", "t"]))
      Assert.hasTag(ended.result, "Succeeded")
      Assert.strictEquals(attempts, 1)
      Assert.equals(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["outer", "own"])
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
      Assert.strictEquals(TestReport.summarize(report).passed, 2)
      Assert.equals(seen, [1, 2])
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
      Assert.strictEquals(TestReport.summarize(report).passed, 1)
      Assert.strictEquals(builds, 1)
      Assert.equals(seen, [1, 1])
    })
  })
})
