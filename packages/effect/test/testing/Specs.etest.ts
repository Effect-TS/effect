import { assert } from "@effect/vitest"
import { Cause, Config, Context, Effect, Inspectable, Layer, Option, Schema } from "effect"
import { Test, TestAnnotation, TestFailure, TestReport } from "effect/testing"
import { failureOf, failureText, makeNotes, nodesOf, outcomes, renderTree } from "./support.ts"

class Ping extends Context.Service<Ping, string>()("Ping") {
  static readonly layer = Layer.succeed(Ping, "pong")
}

export default Test.root("Specs")(function*() {
  yield* Test.suite("declaring specs as data")(function*() {
    yield* Test.test("declaring a spec runs no bodies, hooks, layers or dynamic makers")(function*() {
      const { note, notes } = makeNotes()
      const sharedLayer = Layer.effect(Ping, Effect.as(note("shared"), "shared"))
      const runLayer = Layer.effect(Ping, Effect.as(note("layer"), "layer"))

      const spec = Test.suite({ label: "s", shared: sharedLayer, layer: runLayer })([
        Test.beforeAll(note("beforeAll")),
        Test.afterAll(note("afterAll")),
        Test.beforeEach(note("beforeEach")),
        Test.afterEach(note("afterEach")),
        Test.test("effect")(note("effect")),
        Test.test("gen")(function*() {
          yield* note("gen")
        }),
        Test.fn("fn")(() => {
          notes.push("fn")
        }),
        Test.dynamic(Effect.as(note("dynamic"), Test.test("made")(note("made"))))
      ])

      assert.deepStrictEqual(notes, [])

      const report = yield* Test.run(spec)
      assert.strictEqual(report.summary.passed, 4)
      assert.strictEqual(report.summary.failed, 0)
      assert.deepStrictEqual(
        new Set(notes),
        new Set([
          "shared",
          "layer",
          "beforeAll",
          "afterAll",
          "beforeEach",
          "afterEach",
          "effect",
          "gen",
          "fn",
          "dynamic",
          "made"
        ])
      )
    })

    yield* Test.suite("spec nodes and data")(function*() {
      const first = Test.test({ label: "first", retries: 2, tags: ["unit"], failing: true })(Effect.void)
      const second = Test.test("second")(Effect.void)
      const lazy = Test.dynamic(Effect.succeed(second))
      const group = Test.suite({
        label: "group",
        concurrency: 2,
        shared: Ping.layer,
        layer: Ping.layer
      })([
        Test.beforeEach(Effect.void),
        Test.afterAll(Effect.void),
        first,
        lazy
      ])

      yield* Test.test("Test.test makes a Case with its label and configuration")(function*() {
        if (first._tag !== "Case") return assert.fail(`expected Case, got ${first._tag}`)
        assert.strictEqual(first.label, "first")
        assert.strictEqual(first.config.settings.retries, 2)
        assert.deepStrictEqual(first.config.tags, ["unit"])
        assert.strictEqual(first.config.failing, true)
      })

      yield* Test.test("Test.suite makes a Suite of its specs in order with its hooks and configuration")(function*() {
        if (group._tag !== "Suite") return assert.fail(`expected Suite, got ${group._tag}`)
        assert.strictEqual(group.label, "group")
        assert.deepStrictEqual(group.children, [first, lazy])
        assert.strictEqual(group.config.concurrency, 2)
        assert.strictEqual(group.config.hooks.length, 2)
      })

      yield* Test.test("Test.dynamic makes a Dynamic with no label and no configuration of its own")(function*() {
        if (lazy._tag !== "Dynamic") return assert.fail(`expected Dynamic, got ${lazy._tag}`)
        assert.isFalse("label" in lazy)
        assert.deepStrictEqual(Inspectable.toJson(lazy), Inspectable.toJson(Test.dynamic(Effect.succeed(first))))
      })

      yield* Test.test("specs render as data via toJSON without their bodies or makers")(function*() {
        assert.deepStrictEqual(Inspectable.toJson(group), {
          _id: "Spec",
          _tag: "Suite",
          label: "group",
          config: {
            settings: {},
            concurrency: 2,
            tags: [],
            layer: true,
            shared: true,
            hooks: ["Each", "All"]
          },
          children: [
            {
              _id: "Spec",
              _tag: "Case",
              label: "first",
              config: {
                settings: { retries: 2 },
                failing: true,
                tags: ["unit"],
                layer: false,
                shared: false,
                hooks: []
              }
            },
            { _id: "Spec", _tag: "Dynamic" }
          ]
        })
        const serialized = JSON.stringify(group)
        assert.isFalse(serialized.includes("body"))
        assert.isFalse(serialized.includes("make"))
      })
    })

    yield* Test.suite("a label and options with that label declare the same spec")(function*() {
      const cases: ReadonlyArray<readonly [string, Test.Spec.Any, Test.Spec.Any]> = [
        ["Test.test", Test.test("t")(Effect.void), Test.test({ label: "t" })(Effect.void)],
        ["Test.fn", Test.fn("t")(() => {}), Test.fn({ label: "t" })(() => {})],
        [
          "Test.prop",
          Test.prop("p")([Schema.Int], () => true),
          Test.prop({ label: "p" })([Schema.Int], () => true)
        ],
        [
          "Test.suite",
          Test.suite("s")([Test.test("t")(Effect.void)]),
          Test.suite({ label: "s" })([Test.test("t")(Effect.void)])
        ],
        [
          "Test.root",
          Test.root("r")([Test.test("t")(Effect.void)]),
          Test.root({ label: "r" })([Test.test("t")(Effect.void)])
        ]
      ]

      for (const [name, fromLabel, fromOptions] of cases) {
        yield* Test.test(`${name} declares the same spec from a label or options`)(function*() {
          assert.deepStrictEqual(Inspectable.toJson(fromLabel), Inspectable.toJson(fromOptions))
        })
      }
    })

    yield* Test.suite("guards tell roots, specs and hooks apart")(function*() {
      const cases: ReadonlyArray<readonly [string, unknown, boolean, boolean, boolean]> = [
        ["an unlabeled Test.root", Test.root([]), true, true, false],
        ["a labeled Test.root", Test.root("r")([]), true, true, false],
        ["Test.suite", Test.suite([]), false, true, false],
        ["Test.test", Test.test("t")(Effect.void), false, true, false],
        ["Test.fn", Test.fn("t")(() => {}), false, true, false],
        ["Test.dynamic", Test.dynamic(Effect.succeed(Test.suite([]))), false, true, false],
        ["Test.beforeEach", Test.beforeEach(Effect.void), false, false, true],
        ["Test.aroundAll", Test.aroundAll(Effect.void, Effect.void), false, false, true],
        ["an Effect", Effect.void, false, false, false],
        ["a plain object", { _tag: "Suite" }, false, false, false],
        ["null", null, false, false, false]
      ]

      for (const [name, value, isRoot, isSpec, isHook] of cases) {
        yield* Test.test(`guards classify ${name}`)(function*() {
          assert.strictEqual(Test.isRoot(value), isRoot)
          assert.strictEqual(Test.isSpec(value), isSpec)
          assert.strictEqual(Test.isHook(value), isHook)
        })
      }
    })
  })

  yield* Test.suite("test bodies")(function*() {
    yield* Test.suite("a test body is an Effect or a generator function")(function*() {
      const passing: ReadonlyArray<readonly [string, (eff: Effect.Effect<void>) => Test.Spec<never>]> = [
        ["an Effect", (eff) => Test.test("t")(eff)],
        [
          "a generator function",
          (eff) =>
            Test.test("t")(function*() {
              yield* eff
            })
        ]
      ]

      for (const [name, build] of passing) {
        yield* Test.test(`runs ${name} body when it succeeds`)(function*() {
          const { note, notes } = makeNotes()
          const report = yield* Test.run(build(note("ran")))
          assert.deepStrictEqual(notes, ["ran"])
          assert.deepStrictEqual(outcomes(report), { t: "Succeeded" })
        })
      }

      const failing: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
        ["an Effect", Test.test("t")(Effect.fail("boom"))],
        [
          "a generator function",
          Test.test("t")(function*() {
            return yield* Effect.fail("boom")
          })
        ]
      ]

      for (const [name, spec] of failing) {
        yield* Test.test(`fails the test when ${name} body fails`)(function*() {
          const report = yield* Test.run(spec)
          assert.deepStrictEqual(outcomes(report), { t: "Failed" })
          assert.include(failureText(TestReport.test(report, ["t"])), "boom")
        })
      }
    })

    yield* Test.suite("a service class that is both an Effect and a function")(function*() {
      yield* Test.test("is taken as an Effect when given as a test body")(function*() {
        assert.strictEqual(typeof Ping, "function")
        assert.isTrue(Effect.isEffect(Ping))

        const report = yield* Test.run(Test.test({ label: "body", layer: Ping.layer })(Ping))
        assert.deepStrictEqual(outcomes(report), { body: "Succeeded" })
      })

      yield* Test.test("is taken as an Effect when given as a hook")(function*() {
        const report = yield* Test.run(
          Test.suite({ label: "s", shared: Ping.layer })([
            Test.beforeAll(Ping),
            Test.beforeEach(Ping),
            Test.aroundEach(Ping, Ping),
            Test.afterEach(Ping),
            Test.aroundAll(Ping, Ping),
            Test.afterAll(Ping),
            Test.test("t")(Effect.void)
          ])
        )
        assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded" })
        assert.strictEqual(report.summary.failed, 0)
      })
    })

    yield* Test.suite("Test.fn runs plain and async functions")(function*() {
      yield* Test.test("a plain function succeeds when it returns")(function*() {
        let ran = false
        const report = yield* Test.run(
          Test.fn("plain")(() => {
            ran = true
          })
        )
        assert.isTrue(ran)
        assert.deepStrictEqual(outcomes(report), { plain: "Succeeded" })
      })

      yield* Test.test("an async function waits for its promise before succeeding")(function*() {
        const seen: Array<string> = []
        const report = yield* Test.run(
          Test.fn("async")(async () => {
            seen.push("start")
            await new Promise<void>((resolve) => setImmediate(resolve))
            seen.push("done")
          })
        )
        assert.deepStrictEqual(seen, ["start", "done"])
        assert.deepStrictEqual(outcomes(report), { async: "Succeeded" })
      })

      const failures: ReadonlyArray<readonly [string, Test.Spec<never>, string]> = [
        [
          "throwing synchronously",
          Test.fn("throws")(() => {
            throw new Error("sync boom")
          }),
          "sync boom"
        ],
        [
          "rejecting asynchronously",
          Test.fn("rejects")(async () => {
            await Promise.resolve()
            throw new Error("async boom")
          }),
          "async boom"
        ]
      ]

      for (const [name, spec, message] of failures) {
        yield* Test.test(`fails the test when ${name}`)(function*() {
          const report = yield* Test.run(spec)
          assert.strictEqual(report.summary.failed, 1)
          assert.include(failureText(report.tests[0]), message)
        })
      }

      yield* Test.test("the layer of its options is built around the function")(function*() {
        const { note, notes } = makeNotes()
        const fixture = Layer.effectDiscard(Effect.acquireRelease(note("built"), () => note("released")))
        const report = yield* Test.run(
          Test.fn({ label: "with layer", layer: fixture })(() => {
            notes.push("body")
          })
        )
        assert.deepStrictEqual(outcomes(report), { "with layer": "Succeeded" })
        assert.deepStrictEqual(notes, ["built", "body", "released"])
      })
    })

    yield* Test.suite("failing, dying and interrupting bodies fail with their cause")(function*() {
      const cases: ReadonlyArray<
        readonly [string, Effect.Effect<void, string>, (cause: Cause.Cause<TestFailure.TestFailure>) => void]
      > = [
        [
          "a typed failure",
          Effect.fail("expected error"),
          (cause) => {
            assert.isTrue(Cause.hasFails(cause))
            const failure = Option.getOrUndefined(Cause.findErrorOption(cause))
            assert.strictEqual(failure?._tag, "UnexpectedError")
            if (failure?._tag === "UnexpectedError") {
              assert.strictEqual(failure.message, "expected error")
              assert.deepStrictEqual(failure.value, TestFailure.toValue("expected error"))
            }
          }
        ],
        [
          "a defect",
          Effect.die(new Error("unexpected crash")),
          (cause) => {
            assert.isTrue(Cause.hasDies(cause))
            const failure = TestFailure.failures(cause)[0]
            assert.strictEqual(failure?._tag, "UnexpectedError")
            if (failure?._tag === "UnexpectedError") {
              assert.strictEqual(failure.message, "unexpected crash")
              assert.strictEqual(failure.name, "Error")
            }
          }
        ],
        [
          "self-interruption",
          Effect.interrupt,
          (cause) => {
            assert.isTrue(Cause.hasInterrupts(cause))
            assert.deepStrictEqual(TestFailure.failures(cause), [])
          }
        ]
      ]

      for (const [name, body, check] of cases) {
        yield* Test.test(`fails the test with ${name}`)(function*() {
          const report = yield* Test.run(Test.test("t")(body))
          assert.deepStrictEqual(outcomes(report), { t: "Failed" })
          check(failureOf(TestReport.test(report, ["t"])?.result).cause)
        })
      }
    })
  })

  yield* Test.suite("lists, blocks and roots")(function*() {
    yield* Test.test("a list and a block of the same specs give the same tree, ids, labels and annotations")(
      function*() {
        const asList = Test.suite({ label: "math", tags: ["core"], retries: 1 })([
          Test.beforeEach(Effect.void),
          Test.test({ label: "adds", tags: ["fast"] })(Effect.void),
          Test.suite("nested")([
            Test.test("multiplies")(Effect.void),
            Test.test({ label: "divides", repeats: 2 })(Effect.void)
          ]),
          Test.afterAll(Effect.void)
        ])

        const asBlock = Test.suite({ label: "math", tags: ["core"], retries: 1 })(function*() {
          yield* Test.beforeEach(Effect.void)
          yield* Test.test({ label: "adds", tags: ["fast"] })(Effect.void)
          yield* Test.suite("nested")(function*() {
            yield* Test.test("multiplies")(Effect.void)
            yield* Test.test({ label: "divides", repeats: 2 })(Effect.void)
          })
          yield* Test.afterAll(Effect.void)
        })

        assert.deepStrictEqual(Inspectable.toJson(asList), Inspectable.toJson(asBlock))

        const listReport = yield* Test.run(asList)
        const blockReport = yield* Test.run(asBlock)
        const listDiscovered = listReport.events.find((event) => event._tag === "Discovered")
        const blockDiscovered = blockReport.events.find((event) => event._tag === "Discovered")
        assert.isDefined(listDiscovered)
        assert.isDefined(blockDiscovered)
        assert.deepStrictEqual(listDiscovered.root, blockDiscovered.root)
        assert.deepStrictEqual(outcomes(listReport), outcomes(blockReport))
      }
    )

    yield* Test.suite("blocks")(function*() {
      yield* Test.test("a block runs once when built, not when the suite runs")(function*() {
        let builds = 0
        const spec = Test.suite("s")(function*() {
          builds++
          yield* Test.test("t")(Effect.void)
        })

        assert.strictEqual(builds, 1)
        yield* Test.run(spec)
        yield* Test.run(spec)
        assert.strictEqual(builds, 1)
      })

      yield* Test.test("a block's locals are shared by its tests and a loop makes one test per input")(function*() {
        const seen: Array<string> = []
        const spec = Test.suite("items")(function*() {
          const prefix = "shared"
          for (const input of [1, 2, 3]) {
            yield* Test.test(`item ${input}`)(function*() {
              seen.push(`${prefix}:${input}`)
            })
          }
        })

        const report = yield* Test.run(spec)
        assert.deepStrictEqual(outcomes(report), {
          "items › item 1": "Succeeded",
          "items › item 2": "Succeeded",
          "items › item 3": "Succeeded"
        })
        assert.deepStrictEqual(seen, ["shared:1", "shared:2", "shared:3"])
      })
    })

    yield* Test.suite("invalid children throw a TypeError naming the suite")(function*() {
      const invalidCases: ReadonlyArray<readonly [string, () => unknown, string]> = [
        [
          "Test.suite list with an Effect",
          () => Test.suite("math")([Effect.void as any]),
          "Test.suite(\"math\")"
        ],
        [
          "Test.suite block yielding an Effect",
          () =>
            Test.suite("math")(function*() {
              yield* Effect.void as any
            }),
          "Test.suite(\"math\")"
        ],
        [
          "unlabeled Test.suite block yielding a value",
          () =>
            Test.suite(function*() {
              yield* "not a spec" as any
            }),
          "Test.suite:"
        ],
        [
          "Test.root list with an Effect",
          () => Test.root("file")([Effect.void as any]),
          "Test.root(\"file\")"
        ],
        [
          "Test.root block yielding an Effect",
          () =>
            Test.root("file")(function*() {
              yield* Effect.void as any
            }),
          "Test.root(\"file\")"
        ],
        [
          "unlabeled Test.root list with a plain value",
          () => Test.root([42 as any]),
          "Test.root:"
        ]
      ]

      for (const [name, build, expectedSuite] of invalidCases) {
        yield* Test.test(`${name} throws a TypeError naming the suite`)(function*() {
          let thrown: unknown
          try {
            build()
          } catch (error) {
            thrown = error
          }
          assert.instanceOf(thrown, TypeError)
          assert.include((thrown as TypeError).message, expectedSuite)
        })
      }
    })

    yield* Test.suite("Test.root builds a suite from a list or block with optional label or options")(function*() {
      const forms: ReadonlyArray<
        readonly [string, Test.Root, string | undefined, ReadonlyArray<ReadonlyArray<string>>]
      > = [
        [
          "an unlabeled list",
          Test.root([Test.test("a")(Effect.void), Test.test("b")(Effect.void)]),
          undefined,
          [["a"], ["b"]]
        ],
        [
          "an unlabeled block",
          Test.root(function*() {
            yield* Test.test("a")(Effect.void)
            yield* Test.test("b")(Effect.void)
          }),
          undefined,
          [["a"], ["b"]]
        ],
        [
          "an unlabeled options list",
          Test.root({ tags: ["root"] })([Test.test("a")(Effect.void), Test.test("b")(Effect.void)]),
          undefined,
          [["a"], ["b"]]
        ],
        [
          "a labeled list",
          Test.root("file")([Test.test("a")(Effect.void), Test.test("b")(Effect.void)]),
          "file",
          [["file", "a"], ["file", "b"]]
        ],
        [
          "a labeled block",
          Test.root("file")(function*() {
            yield* Test.test("a")(Effect.void)
            yield* Test.test("b")(Effect.void)
          }),
          "file",
          [["file", "a"], ["file", "b"]]
        ],
        [
          "an options block",
          Test.root({ label: "file", tags: ["root"] })(function*() {
            yield* Test.test("a")(Effect.void)
            yield* Test.test("b")(Effect.void)
          }),
          "file",
          [["file", "a"], ["file", "b"]]
        ]
      ]

      for (const [name, root, expectedLabel, expectedLabels] of forms) {
        yield* Test.test(`Test.root from ${name}`)(function*() {
          assert.strictEqual(root._tag, "Suite")
          assert.strictEqual(root.label, expectedLabel)
          const report = yield* Test.run(root)
          assert.deepStrictEqual(report.tests.map((test) => test.id), ["0", "1"])
          assert.deepStrictEqual(report.tests.map((test) => test.labels), expectedLabels)
        })
      }
    })

    yield* Test.suite("root options apply to every spec of the file")(function*() {
      yield* Test.test("root tags apply to direct and nested tests")(function*() {
        const root = Test.root({ label: "file", tags: ["from-root"] })(function*() {
          yield* Test.test("direct")(Effect.void)
          yield* Test.suite("nested")([Test.test("deep")(Effect.void)])
        })
        const report = yield* Test.run(root)
        assert.deepStrictEqual(
          report.tests.map((
            test
          ) => [test.labels.join(" › "), TestAnnotation.get(test.annotations, TestAnnotation.tagged)]),
          [["file › direct", ["from-root"]], ["file › nested › deep", ["from-root"]]]
        )
      })

      yield* Test.test("root retries and env apply to direct and nested tests")(function*() {
        let attempts = 0
        const observed: Array<string> = []
        const root = Test.root({ retries: 1, env: { ROOT_ENV: "yes" } })(function*() {
          yield* Test.test("direct")(function*() {
            observed.push(yield* Config.String("ROOT_ENV"))
          })
          yield* Test.suite("nested")([
            Test.test("flaky")(function*() {
              attempts++
              if (attempts === 1) return yield* Effect.fail("first try")
              observed.push(yield* Config.String("ROOT_ENV"))
            })
          ])
        })
        const report = yield* Test.run(root)
        assert.strictEqual(report.summary.passed, 2)
        assert.strictEqual(attempts, 2)
        assert.deepStrictEqual(observed, ["yes", "yes"])
      })

      yield* Test.test("root layer provides to direct and nested tests")(function*() {
        const observed: Array<string> = []
        const root = Test.root({ layer: Ping.layer })(function*() {
          yield* Test.test("direct")(function*() {
            observed.push(yield* Ping)
          })
          yield* Test.suite("nested")([
            Test.test("deep")(function*() {
              observed.push(yield* Ping)
            })
          ])
        })
        const report = yield* Test.run(root)
        assert.strictEqual(report.summary.passed, 2)
        assert.deepStrictEqual(observed, ["pong", "pong"])
      })

      yield* Test.test("root shared layer provides to direct and nested tests")(function*() {
        const observed: Array<string> = []
        const root = Test.root({ shared: Ping.layer })(function*() {
          yield* Test.test("direct")(function*() {
            observed.push(yield* Ping)
          })
          yield* Test.suite("nested")([
            Test.test("deep")(function*() {
              observed.push(yield* Ping)
            })
          ])
        })
        const report = yield* Test.run(root)
        assert.strictEqual(report.summary.passed, 2)
        assert.deepStrictEqual(observed, ["pong", "pong"])
      })
    })
  })

  yield* Test.suite("ids, labels and named specs")(function*() {
    yield* Test.test("ids are positions among specs and hooks take no position")(function*() {
      const spec = Test.suite("root")([
        Test.beforeAll(Effect.void),
        Test.beforeEach(Effect.void),
        Test.test("zero")(Effect.void),
        Test.afterEach(Effect.void),
        Test.suite("one")([
          Test.beforeEach(Effect.void),
          Test.test("a")(Effect.void),
          Test.afterAll(Effect.void),
          Test.test("b")(Effect.void),
          Test.test("c")(Effect.void)
        ]),
        Test.afterAll(Effect.void)
      ])

      const report = yield* Test.run(spec)
      const discovered = report.events.find((event) => event._tag === "Discovered")
      assert.isDefined(discovered)
      assert.strictEqual(renderTree(discovered.root), "{ 0 {1 1/0 1/1 1/2}}")
      assert.deepStrictEqual(report.tests.map((test) => [test.labels.join(" › "), test.id]), [
        ["root › zero", "0"],
        ["root › one › a", "1/0"],
        ["root › one › b", "1/1"],
        ["root › one › c", "1/2"]
      ])
    })

    yield* Test.suite("a test keeps its id however it is selected")(function*() {
      const spec = Test.suite("root")([
        Test.test({ label: "first", tags: ["other"] })(Effect.void),
        Test.suite("group")([
          Test.test({ label: "other", tags: ["other"] })(Effect.void),
          Test.test({ label: "target", tags: ["pick"] })(Effect.void)
        ])
      ])

      const selections = [
        ["no selection", undefined],
        ["by id", { ids: ["1/1"] }],
        ["by suite id", { ids: ["1"] }],
        ["by tag", { tags: ["pick"] }],
        ["by excludeTags", { excludeTags: ["other"] }],
        ["by name", { name: "target" }]
      ] as const

      for (const [name, select] of selections) {
        yield* Test.test(`keeps id 1/1 when selected with ${name}`)(function*() {
          const report = yield* Test.run(spec, select === undefined ? undefined : { select })
          assert.strictEqual(TestReport.test(report, ["root", "group", "target"])?.id, "1/1")
          const discovered = report.events.find((event) => event._tag === "Discovered")
          assert.isDefined(discovered)
          const targetNode = nodesOf(discovered.root).find(
            (node) => node._tag === "Test" && node.labels[node.labels.length - 1] === "target"
          )
          assert.strictEqual(targetNode?.id, "1/1")
          assert.strictEqual(targetNode?.selected, true)
        })
      }
    })

    yield* Test.test("labels accumulate from enclosing suites and unlabeled suites add none")(function*() {
      const spec = Test.suite([
        Test.test("top")(Effect.void),
        Test.suite("outer")([
          Test.suite([
            Test.suite("inner")([
              Test.test("leaf")(Effect.void)
            ])
          ])
        ])
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(report.tests.map((test) => test.labels), [["top"], ["outer", "inner", "leaf"]])
    })

    yield* Test.suite("named specs")(function*() {
      const alpha = Test.suite("a")([Test.test("first")(Effect.void), Test.test("second")(Effect.void)])
      const beta = Test.test("solo")(Effect.void)

      yield* Test.test("specs given by name form one group with their names as ids")(function*() {
        const report = yield* Test.run({ alpha, beta })
        const discovered = report.events.find((event) => event._tag === "Discovered")
        assert.isDefined(discovered)
        assert.strictEqual(renderTree(discovered.root), "{ {alpha alpha/0 alpha/1} beta}")
        assert.deepStrictEqual(report.tests.map((test) => [test.id, test.labels]), [
          ["alpha/0", ["a", "first"]],
          ["alpha/1", ["a", "second"]],
          ["beta", ["solo"]]
        ])
      })

      yield* Test.test("reordering named specs keeps their ids")(function*() {
        const report = yield* Test.run({ beta, alpha })
        assert.strictEqual(TestReport.test(report, ["a", "first"])?.id, "alpha/0")
        assert.strictEqual(TestReport.test(report, ["solo"])?.id, "beta")
      })
    })
  })
})
