import { assert } from "@effect/vitest"
import { Cause, Config, Context, Effect, Layer, Option } from "effect"
import { Test, TestAnnotation, TestExecutor, TestSettings } from "effect/testing"
import { makeNotes, outcomes, outputOf, runSpec, suiteOf, testOf } from "./support.ts"

class OuterShared extends Context.Service<OuterShared, { readonly id: number }>()("OuterShared") {}
class DynShared extends Context.Service<DynShared, { readonly id: number }>()("DynShared") {}
class OuterLayer extends Context.Service<OuterLayer, { readonly id: number }>()("OuterLayer") {}
class DynLayer extends Context.Service<DynLayer, { readonly id: number }>()("DynLayer") {}

export default Test.root("Dynamic suites")(function*() {
  yield* Test.suite("making and discovery")(function*() {
    yield* Test.test("a maker runs once when the run reaches it, not when declared or first discovered")(function*() {
      const { note, notes } = makeNotes()
      let made = 0
      let madeAtInitialDiscovered = -1

      const spec = Test.suite("root")([
        Test.test("first")(function*() {
          assert.strictEqual(made, 0)
          yield* note("first")
        }),
        Test.dynamic("dyn")(function*() {
          made++
          yield* note("make")
          return Test.test("inner")(note("inner"))
        }),
        Test.test("last")(function*() {
          assert.strictEqual(made, 1)
          yield* note("last")
        })
      ])

      assert.strictEqual(made, 0)

      yield* TestExecutor.run(spec, {
        onEvent: (event) =>
          Effect.sync(() => {
            if (event._tag === "Discovered" && madeAtInitialDiscovered === -1) {
              madeAtInitialDiscovered = made
            }
          })
      })

      assert.strictEqual(madeAtInitialDiscovered, 0)
      assert.strictEqual(made, 1)
      assert.deepStrictEqual(notes, ["first", "make", "inner", "last"])
    })

    yield* Test.test("what it makes is discovered then in a new Discovered, and its initial node is marked dynamic")(
      function*() {
        const spec = Test.suite("root")([
          Test.dynamic("dyn")(Effect.succeed([Test.test("a")(Effect.void), Test.test("b")(Effect.void)]))
        ])

        const run = yield* runSpec(spec)
        const discovered = run.events.filter((event) => event._tag === "Discovered")
        assert.strictEqual(discovered.length, 2)

        const initialRoot = discovered[0].root
        assert.strictEqual(initialRoot._tag, "Suite")
        if (initialRoot._tag === "Suite") {
          const placeholder = initialRoot.children[0]
          assert.strictEqual(placeholder._tag, "Suite")
          if (placeholder._tag === "Suite") {
            assert.strictEqual(placeholder.id, "0")
            assert.deepStrictEqual(placeholder.labels, ["root", "dyn"])
            assert.isTrue(placeholder.selected)
            assert.isTrue(placeholder.dynamic)
            assert.deepStrictEqual(placeholder.children, [])
          }
        }

        const grown = discovered[1].root
        assert.strictEqual(grown._tag, "Suite")
        if (grown._tag === "Suite") {
          assert.strictEqual(grown.id, "0")
          assert.deepStrictEqual(grown.labels, ["root", "dyn"])
          assert.isUndefined(grown.dynamic)
          assert.deepStrictEqual(
            grown.children.map((child) => [child._tag, child.id, child.labels]),
            [
              ["Test", "0/0", ["root", "dyn", "a"]],
              ["Test", "0/1", ["root", "dyn", "b"]]
            ]
          )
        }
      }
    )

    yield* Test.test("a dynamic suite is a suite of its own that starts and ends whatever it makes")(function*() {
      const spec = Test.suite("root")([
        Test.dynamic("dyn")(Effect.succeed(Test.test("only")(Effect.void)))
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(run.trace, [
        "Discovered",
        "SuiteStarted ",
        "Discovered",
        "SuiteStarted 0",
        "TestStarted 0/0",
        "TestEnded 0/0 Succeeded",
        "SuiteEnded 0",
        "SuiteEnded "
      ])
    })

    yield* Test.test("a suite it makes is that suite, with one id and the labels of both")(function*() {
      const spec = Test.suite("outer")([
        Test.dynamic("dyn")(Effect.succeed(Test.suite("inner")([Test.test("t")(Effect.void)])))
      ])

      const run = yield* runSpec(spec)
      const started = suiteOf(run, "SuiteStarted", "0")
      const ended = suiteOf(run, "SuiteEnded", "0")
      const test = testOf(run, "0/0")

      assert.deepStrictEqual(started.labels, ["outer", "dyn", "inner"])
      assert.deepStrictEqual(ended.labels, ["outer", "dyn", "inner"])
      assert.deepStrictEqual(test.labels, ["outer", "dyn", "inner", "t"])
      assert.strictEqual(run.events.filter((event) => event._tag === "SuiteStarted").length, 2)
    })

    const shapes: ReadonlyArray<
      readonly [string, Effect.Effect<Test.Spec<never> | Iterable<Test.Spec<never>>>, ReadonlyArray<string>]
    > = [
      ["a single test at id/0", Effect.succeed(Test.test("only")(Effect.void)), ["0/0"]],
      [
        "an array of tests in order",
        Effect.succeed([Test.test("a")(Effect.void), Test.test("b")(Effect.void)]),
        ["0/0", "0/1"]
      ],
      [
        "a generator iterable of tests in order",
        Effect.sync(function*() {
          yield Test.test("a")(Effect.void)
          yield Test.test("b")(Effect.void)
        }),
        ["0/0", "0/1"]
      ]
    ]

    for (const [label, maker, expectedIds] of shapes) {
      yield* Test.test(`anything else it makes is what the suite holds: ${label}`)(function*() {
        const spec = Test.suite("outer")([Test.dynamic("dyn")(maker)])
        const run = yield* runSpec(spec)
        assert.deepStrictEqual(run.tests.map((test) => test.id), expectedIds)
        assert.strictEqual(run.summary.passed, expectedIds.length)
      })
    }

    yield* Test.test("without a label it adds none")(function*() {
      const spec = Test.suite("outer")([
        Test.dynamic(Effect.succeed(Test.test("plain")(Effect.void))),
        Test.dynamic({ tags: ["x"] })(Effect.succeed(Test.test("with options")(Effect.void)))
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(testOf(run, "0/0").labels, ["outer", "plain"])
      assert.deepStrictEqual(testOf(run, "1/0").labels, ["outer", "with options"])
      assert.deepStrictEqual(suiteOf(run, "SuiteStarted", "0").labels, ["outer"])
    })
  })

  yield* Test.suite("options, env and layers")(function*() {
    yield* Test.test("options above it and its own apply to what it makes")(function*() {
      const spec = Test.suite({ label: "outer", tags: ["outer"], retries: 1, env: { A: "1", B: "outer" } })([
        Test.dynamic({ label: "dyn", tags: ["dyn"], retries: 2, failing: true, env: { B: "dyn", C: "2" } })(
          Effect.succeed(
            Test.test("t")(function*() {
              assert.strictEqual((yield* TestSettings.CurrentSettings).retries, 2)
              assert.strictEqual(yield* Config.String("A"), "1")
              assert.strictEqual(yield* Config.String("B"), "dyn")
              assert.strictEqual(yield* Config.String("C"), "2")
              return yield* Effect.fail("expected failure")
            })
          )
        )
      ])

      const run = yield* runSpec(spec)
      const ended = testOf(run, "0/0")
      assert.strictEqual(ended.result._tag, "Succeeded")
      assert.deepStrictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["outer", "dyn"])
    })

    yield* Test.test("its maker sees shared layers above and its own, no layer, and its own layer is built per run")(
      function*() {
        let outerSharedBuilds = 0
        let dynSharedBuilds = 0
        let dynLayerBuilds = 0
        let makerOuterSharedId = 0
        let makerDynSharedId = 0
        let secondAttempts = 0
        const seenDynLayers: Array<number> = []

        const outerShared = Layer.sync(OuterShared, () => ({ id: ++outerSharedBuilds }))
        const dynShared = Layer.sync(DynShared, () => ({ id: ++dynSharedBuilds }))
        const outerLayer = Layer.sync(OuterLayer, () => ({ id: 1 }))
        const dynLayer = Layer.effect(
          DynLayer,
          Effect.map(DynShared, (shared) => {
            assert.strictEqual(shared.id, 1)
            return { id: ++dynLayerBuilds }
          })
        )

        const spec = Test.suite({ label: "outer", shared: outerShared, layer: outerLayer })([
          Test.dynamic({ label: "dyn", shared: dynShared, layer: dynLayer })(function*() {
            makerOuterSharedId = (yield* OuterShared).id
            makerDynSharedId = (yield* DynShared).id
            assert.isTrue(Option.isNone(yield* Effect.serviceOption(OuterLayer)))
            assert.isTrue(Option.isNone(yield* Effect.serviceOption(DynLayer)))
            assert.strictEqual(dynLayerBuilds, 0)

            return [
              Test.test("first")(function*() {
                assert.strictEqual((yield* OuterShared).id, makerOuterSharedId)
                assert.strictEqual((yield* DynShared).id, makerDynSharedId)
                seenDynLayers.push((yield* DynLayer).id)
              }),
              Test.test({ label: "second", retries: 1 })(function*() {
                assert.strictEqual((yield* OuterShared).id, makerOuterSharedId)
                assert.strictEqual((yield* DynShared).id, makerDynSharedId)
                seenDynLayers.push((yield* DynLayer).id)
                secondAttempts++
                if (secondAttempts === 1) return yield* Effect.fail("retry me")
              })
            ]
          })
        ])

        const run = yield* runSpec(spec)
        assert.deepStrictEqual(outcomes(run), {
          "outer › dyn › first": "Succeeded",
          "outer › dyn › second": "Succeeded"
        })
        assert.strictEqual(outerSharedBuilds, 1)
        assert.strictEqual(dynSharedBuilds, 1)
        assert.strictEqual(dynLayerBuilds, 3)
        assert.deepStrictEqual(seenDynLayers, [1, 2, 3])
      }
    )

    yield* Test.test("what its maker acquired stays open until what it made has run, and is released then")(
      function*() {
        const { note, notes } = makeNotes()
        const spec = Test.suite("root")([
          Test.dynamic("dyn")(function*() {
            yield* Effect.acquireRelease(note("acquire"), () => note("release"))
            return [Test.test("a")(note("a")), Test.test("b")(note("b"))]
          })
        ])

        yield* TestExecutor.run(spec, {
          onEvent: (event) => event._tag === "SuiteEnded" && event.id === "0" ? note("SuiteEnded:0") : Effect.void
        })

        assert.deepStrictEqual(notes, ["acquire", "a", "b", "release", "SuiteEnded:0"])
      }
    )

    yield* Test.test("its maker reads the env of the settings above it and its own")(function*() {
      let seen: ReadonlyArray<string> = []
      const spec = Test.suite({ label: "outer", env: { OUTER: "1", BOTH: "outer", REMOVED: "yes" } })([
        Test.dynamic({ label: "dyn", env: { BOTH: "dyn", OWN: "2", REMOVED: null } })(function*() {
          seen = [
            yield* Config.String("OUTER"),
            yield* Config.String("BOTH"),
            yield* Config.String("OWN"),
            yield* Config.String("REMOVED").pipe(Config.withDefault("unset"))
          ]
          return Test.test("t")(Effect.void)
        })
      ])

      const run = yield* runSpec(spec)
      assert.strictEqual(run.summary.passed, 1)
      assert.deepStrictEqual(seen, ["1", "dyn", "2", "unset"])
    })
  })

  yield* Test.suite("ignore, failure and output")(function*() {
    yield* Test.test("a dynamic suite with ignore: true makes nothing")(function*() {
      let made = false
      const spec = Test.suite("root")([
        Test.dynamic({ label: "dyn", ignore: true })(function*() {
          made = true
          return Test.test("t")(Effect.void)
        })
      ])

      const run = yield* runSpec(spec)
      assert.isFalse(made)
      assert.strictEqual(run.events.filter((event) => event._tag === "Discovered").length, 1)
      assert.isUndefined(run.events.find((event) => event._tag === "SuiteStarted" && event.id === "0"))
      if (run.root._tag === "Suite" && run.root.children[0]._tag === "Suite") {
        assert.isUndefined(run.root.children[0].dynamic)
      }
    })

    yield* Test.test("a dynamic suite with ignore: Effect returning true makes nothing")(function*() {
      let made = false
      const spec = Test.suite("root")([
        Test.dynamic({ label: "dyn", ignore: Effect.succeed(true) })(function*() {
          made = true
          return Test.test("t")(Effect.void)
        })
      ])

      const run = yield* runSpec(spec)
      assert.isFalse(made)
      assert.isUndefined(run.events.find((event) => event._tag === "SuiteStarted" && event.id === "0"))
    })

    yield* Test.test("a dynamic suite whose maker fails emits SuiteFailed with its logs on SuiteEnded")(function*() {
      const spec = Test.suite("root")([
        Test.dynamic("dyn")(function*() {
          yield* Effect.log("starting make")
          return yield* Effect.fail("maker boom")
        })
      ])

      const run = yield* runSpec(spec)
      assert.strictEqual(run.summary.failed, 1)
      assert.deepStrictEqual(run.trace, [
        "Discovered",
        "SuiteStarted ",
        "Discovered",
        "SuiteStarted 0",
        "SuiteFailed 0",
        "SuiteEnded 0",
        "SuiteEnded "
      ])
      assert.include(Cause.pretty(suiteOf(run, "SuiteFailed", "0").cause), "maker boom")
      assert.deepStrictEqual(outputOf(suiteOf(run, "SuiteEnded", "0")), ["Info starting make"])
    })

    yield* Test.test("what its maker and shared layer log is recorded on it, not on the suite it is in")(function*() {
      const shared = Layer.effect(
        DynShared,
        Effect.as(Effect.log("dyn:shared"), { id: 1 })
      )

      const spec = Test.suite("outer")([
        Test.beforeAll(Effect.log("outer:beforeAll")),
        Test.dynamic({ label: "dyn", shared })(function*() {
          yield* Effect.log("dyn:maker")
          return Test.test("leaf")(Effect.log("leaf:body"))
        })
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(outputOf(suiteOf(run, "SuiteEnded", "")), ["Info outer:beforeAll"])
      assert.deepStrictEqual(outputOf(suiteOf(run, "SuiteEnded", "0")), ["Info dyn:shared", "Info dyn:maker"])
      assert.deepStrictEqual(outputOf(testOf(run, "0/0")), ["Info leaf:body"])
    })
  })

  yield* Test.suite("selection")(function*() {
    // `mayBeSelected` skips a dynamic suite only when `ids` are given and none
    // is the dynamic suite, an ancestor of it, or a descendant beneath it;
    // tag and name selections must make it first because its tests are not known yet.
    const rows: ReadonlyArray<readonly [string, TestExecutor.Selection, boolean, ReadonlyArray<string>]> = [
      ["ids naming only a sibling leaves it unmade", { ids: ["0"] }, false, ["0"]],
      ["ids naming the dynamic suite itself makes and runs all beneath", { ids: ["1"] }, true, ["1/0", "1/1"]],
      ["ids naming a test beneath it makes and runs only that test", { ids: ["1/1"] }, true, ["1/1"]],
      ["ids naming an ancestor makes and runs everything", { ids: [""] }, true, ["0", "1/0", "1/1"]],
      ["tags makes it and runs only matching tests", { tags: ["pick"] }, true, ["1/0"]],
      ["excludeTags makes it and skips excluded tests", { excludeTags: ["skip", "sib"] }, true, ["1/0"]],
      ["name makes it and runs only matching tests", { name: "beta" }, true, ["1/1"]],
      ["tags matching nothing still makes it, runs nothing, and releases", { tags: ["missing"] }, true, []]
    ]

    for (const [label, select, expectedMade, expectedIds] of rows) {
      yield* Test.test(label)(function*() {
        let made = false
        let released = false

        const spec = Test.suite("root")([
          Test.test({ label: "sibling", tags: ["sib"] })(Effect.void),
          Test.dynamic("dyn")(function*() {
            made = true
            yield* Effect.addFinalizer(() => Effect.sync(() => void (released = true)))
            return [
              Test.test({ label: "alpha", tags: ["pick"] })(Effect.void),
              Test.test({ label: "beta", tags: ["skip"] })(Effect.void)
            ]
          })
        ])

        const run = yield* runSpec(spec, { select })
        assert.strictEqual(made, expectedMade)
        assert.strictEqual(released, expectedMade)
        assert.deepStrictEqual(run.tests.map((test) => test.id), expectedIds)
      })
    }
  })

  yield* Test.suite("nested dynamic suites")(function*() {
    yield* Test.test("a dynamic suite can make dynamic suites, sharing layers and releasing inside out")(function*() {
      const { note, notes } = makeNotes()
      const shared = Layer.succeed(OuterShared, { id: 7 })

      const spec = Test.suite("root")([
        Test.dynamic({ label: "outer", shared })(function*() {
          yield* Effect.log("outer:make")
          yield* Effect.addFinalizer(() => note("outer:release"))
          yield* note("outer:make")
          return Test.dynamic("inner")(function*() {
            const { id } = yield* OuterShared
            yield* Effect.log(`inner:make:${id}`)
            yield* Effect.addFinalizer(() => note("inner:release"))
            yield* note("inner:make")
            return Test.test("leaf")(note("leaf"))
          })
        })
      ])

      const run = yield* runSpec(spec)
      assert.strictEqual(run.summary.passed, 1)
      assert.strictEqual(run.events.filter((event) => event._tag === "Discovered").length, 3)
      assert.deepStrictEqual(testOf(run, "0/0/0").labels, ["root", "outer", "inner", "leaf"])
      assert.deepStrictEqual(outputOf(suiteOf(run, "SuiteEnded", "0")), ["Info outer:make"])
      assert.deepStrictEqual(outputOf(suiteOf(run, "SuiteEnded", "0/0")), ["Info inner:make:7"])
      assert.deepStrictEqual(notes, ["outer:make", "inner:make", "leaf", "inner:release", "outer:release"])
    })
  })
})
