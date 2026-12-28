import { Cause, Config, Context, Effect, Inspectable, Layer, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestFailure } from "effect/testing"
import { type TestEvent, type TestExecutor, TestReport } from "effect/testing/runner"
import { failureOf, failureText, makeNotes, outcomes } from "./support.ts"

// A discovered tree without where its specs are declared, which differs
// between two declarations of the same specs
const unlocated = (node: TestEvent.Node<unknown>): unknown => {
  const { location: _, ...rest } = node
  return rest._tag === "Suite" ? { ...rest, children: rest.children.map(unlocated) } : rest
}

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

      Assert.equals(notes, [])

      const report = yield* Test.run(spec)
      Assert.strictEquals(TestReport.summarize(report).passed, 4)
      Assert.strictEquals(TestReport.summarize(report).failed, 0)
      Assert.equals(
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
        Assert.hasTag(first, "Case")
        Assert.strictEquals(first.label, "first")
        Assert.strictEquals(first.config.settings.retries, 2)
        Assert.equals(first.config.tags, ["unit"])
        Assert.isTrue(first.config.failing)
      })

      yield* Test.test("Test.suite makes a Suite of its specs in order with its hooks and configuration")(function*() {
        Assert.hasTag(group, "Suite")
        Assert.strictEquals(group.label, "group")
        Assert.equals(group.children, [first, lazy])
        Assert.strictEquals(group.config.concurrency, 2)
        Assert.strictEquals(group.config.hooks.length, 2)
      })

      yield* Test.test("Test.dynamic makes a Dynamic with no label and no configuration of its own")(function*() {
        Assert.hasTag(lazy, "Dynamic")
        Assert.notHasProperty(lazy, "label")
        Assert.equals(Inspectable.toJson(lazy), Inspectable.toJson(Test.dynamic(Effect.succeed(first))))
      })

      yield* Test.test("inspection omits suite and test environment overrides")(function*() {
        const spec = Test.suite({ label: "s", env: { HIDDEN: "secret" } })([
          Test.test({ label: "t", env: { OTHER: "secret" } })(Effect.void)
        ])
        const serialized = JSON.stringify(spec)
        Assert.notIncludes(serialized, "secret")
        Assert.notIncludes(serialized, "HIDDEN")
        Assert.notIncludes(serialized, "OTHER")
      })

      yield* Test.test("specs render as data via toJSON without their bodies or makers")(function*() {
        Assert.equals(Inspectable.toJson(group), {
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
        Assert.notIncludes(serialized, "body")
        Assert.notIncludes(serialized, "make")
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
          Assert.equals(Inspectable.toJson(fromLabel), Inspectable.toJson(fromOptions))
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
          Assert.strictEquals(Test.isRoot(value), isRoot)
          Assert.strictEquals(Test.isSpec(value), isSpec)
          Assert.strictEquals(Test.isHook(value), isHook)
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
          Assert.equals(notes, ["ran"])
          Assert.equals(outcomes(report), { t: "Succeeded" })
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
          Assert.equals(outcomes(report), { t: "Failed" })
          Assert.includes(failureText(TestReport.test(report, ["t"])), "boom")
        })
      }
    })

    yield* Test.suite("a service class that is both an Effect and a function")(function*() {
      yield* Test.test("is taken as an Effect when given as a test body")(function*() {
        Assert.strictEquals(typeof Ping, "function")
        Assert.isTrue(Effect.isEffect(Ping))

        const report = yield* Test.run(Test.test({ label: "body", layer: Ping.layer })(Ping))
        Assert.equals(outcomes(report), { body: "Succeeded" })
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
        Assert.equals(outcomes(report), { "s › t": "Succeeded" })
        Assert.strictEquals(TestReport.summarize(report).failed, 0)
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
        Assert.isTrue(ran)
        Assert.equals(outcomes(report), { plain: "Succeeded" })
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
        Assert.equals(seen, ["start", "done"])
        Assert.equals(outcomes(report), { async: "Succeeded" })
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
          Assert.strictEquals(TestReport.summarize(report).failed, 1)
          Assert.includes(failureText(TestReport.tests(report)[0]), message)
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
        Assert.equals(outcomes(report), { "with layer": "Succeeded" })
        Assert.equals(notes, ["built", "body", "released"])
      })
    })

    yield* Test.suite("failing, dying and interrupting bodies fail with their cause")(function*() {
      const cases: ReadonlyArray<
        readonly [string, Effect.Effect<void, string>, (cause: Cause.Cause<unknown>) => void]
      > = [
        [
          "a typed failure",
          Effect.fail("expected error"),
          (cause) => {
            Assert.success(Cause.findError(cause), "expected error")
          }
        ],
        [
          "a defect",
          Effect.die(new Error("unexpected crash")),
          (cause) => {
            Assert.isTrue(Cause.hasDies(cause))
            Assert.includes(Cause.pretty(cause), "unexpected crash")
          }
        ],
        [
          "self-interruption",
          Effect.interrupt,
          (cause) => {
            Assert.isTrue(Cause.hasInterrupts(cause))
          }
        ]
      ]

      for (const [name, body, check] of cases) {
        yield* Test.test(`fails the test with ${name}`)(function*() {
          const report = yield* Test.run(Test.test("t")(body))
          Assert.equals(outcomes(report), { t: "Failed" })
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

        Assert.equals(Inspectable.toJson(asList), Inspectable.toJson(asBlock))

        const listReport = yield* Test.run(asList)
        const blockReport = yield* Test.run(asBlock)
        const listDiscovered = Assert.present(listReport.events.find((event) => event._tag === "Discovered"))
        const blockDiscovered = Assert.present(blockReport.events.find((event) => event._tag === "Discovered"))
        Assert.equals(unlocated(listDiscovered.root), unlocated(blockDiscovered.root))
        Assert.equals(outcomes(listReport), outcomes(blockReport))
      }
    )

    yield* Test.suite("blocks")(function*() {
      yield* Test.test("a block runs once when built, not when the suite runs")(function*() {
        let builds = 0
        const spec = Test.suite("s")(function*() {
          builds++
          yield* Test.test("t")(Effect.void)
        })

        Assert.strictEquals(builds, 1)
        yield* Test.run(spec)
        yield* Test.run(spec)
        Assert.strictEquals(builds, 1)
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
        Assert.equals(outcomes(report), {
          "items › item 1": "Succeeded",
          "items › item 2": "Succeeded",
          "items › item 3": "Succeeded"
        })
        Assert.equals(seen, ["shared:1", "shared:2", "shared:3"])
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
          const thrown = Assert.throws(build, TypeError)
          Assert.includes(thrown.message, expectedSuite)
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
          Assert.hasTag(root, "Suite")
          Assert.strictEquals(root.label, expectedLabel)
          const report = yield* Test.run(root)
          Assert.equals(TestReport.tests(report).map((test) => test.labels), expectedLabels)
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
        Assert.equals(
          TestReport.tests(report).map((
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
        Assert.strictEquals(TestReport.summarize(report).passed, 2)
        Assert.strictEquals(attempts, 2)
        Assert.equals(observed, ["yes", "yes"])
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
        Assert.strictEquals(TestReport.summarize(report).passed, 2)
        Assert.equals(observed, ["pong", "pong"])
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
        Assert.strictEquals(TestReport.summarize(report).passed, 2)
        Assert.equals(observed, ["pong", "pong"])
      })
    })
  })

  yield* Test.suite("ids, labels and named specs")(function*() {
    // the ids of the tests of a report, by their labels
    const idsOf = (report: TestReport.Report): Record<string, string> =>
      Object.fromEntries(TestReport.tests(report).map((test) => [test.labels.join(" › "), test.id]))

    // the error building specs throws, which must be a DuplicateLabel
    const duplicate = (build: () => unknown): string => {
      const error = Assert.throws(build, TestFailure.InvalidSpecError)
      Assert.strictEquals(error.rule, "DuplicateLabel")
      return error.message
    }

    yield* Test.test("a test keeps its id when specs are inserted, removed or reordered around it")(function*() {
      const before = yield* Test.run(
        Test.suite("root")([
          Test.test("first")(Effect.void),
          Test.suite("group")([Test.test("a")(Effect.void), Test.test("b")(Effect.void)])
        ])
      )
      const after = yield* Test.run(
        Test.suite("root")([
          Test.test("inserted")(Effect.void),
          Test.beforeEach(Effect.void),
          Test.suite("group")([Test.test("b")(Effect.void), Test.suite("new")([]), Test.test("a")(Effect.void)])
        ])
      )
      const [was, is] = [idsOf(before), idsOf(after)]
      Assert.equals(
        ["root › group › a", "root › group › b"].map((labels) => is[labels]),
        ["root › group › a", "root › group › b"].map((labels) => was[labels])
      )
      Assert.strictEquals(new Set(Object.values(is)).size, Object.keys(is).length)
    })

    yield* Test.test("relabelling a suite gives the tests beneath new ids")(function*() {
      const before = yield* Test.run(Test.suite("root")([Test.suite("old")([Test.test("t")(Effect.void)])]))
      const after = yield* Test.run(Test.suite("root")([Test.suite("new")([Test.test("t")(Effect.void)])]))
      Assert.notEquals(idsOf(after)["root › new › t"], idsOf(before)["root › old › t"])
    })

    yield* Test.suite("a test keeps its id however it is selected")(function*() {
      const spec = Test.suite("root")([
        Test.test({ label: "first", tags: ["other"] })(Effect.void),
        Test.suite("group")([
          Test.test({ label: "other", tags: ["other"] })(Effect.void),
          Test.test({ label: "target", tags: ["pick"] })(Effect.void)
        ])
      ])
      type IdOf = (labels: ReadonlyArray<string>) => string
      const selections: ReadonlyArray<readonly [string, (idOf: IdOf) => TestExecutor.Selection]> = [
        ["by id", (idOf) => ({ ids: [idOf(["root", "group", "target"])] })],
        ["by suite id", (idOf) => ({ ids: [idOf(["root", "group"])] })],
        ["by tag", () => ({ tags: ["pick"] })],
        ["by excludeTags", () => ({ excludeTags: ["other"] })],
        ["by name", () => ({ name: "target" })]
      ]

      for (const [name, select] of selections) {
        yield* Test.test(`selected ${name}`)(function*() {
          const all = yield* Test.run(spec)
          const idOf: IdOf = (labels) =>
            Assert.present(TestReport.test(all, labels) ?? TestReport.suite(all, labels)).id
          const report = yield* Test.run(spec, { select: select(idOf) })
          const target = Assert.present(TestReport.test(report, ["root", "group", "target"]))
          Assert.strictEquals(target.id, idOf(["root", "group", "target"]))
          Assert.strictEquals(target.status, "passed")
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
      Assert.equals(TestReport.tests(report).map((test) => test.labels), [["top"], ["outer", "inner", "leaf"]])
    })

    yield* Test.test("a suite without a label leaves the ids of its tests as they are, and has an id of its own")(
      function*() {
        const wrapped = yield* Test.run(Test.suite("root")([Test.suite([Test.test("a")(Effect.void)])]))
        const plain = yield* Test.run(Test.suite("root")([Test.test("a")(Effect.void)]))
        Assert.equals(idsOf(wrapped), idsOf(plain))
        const started = wrapped.events.flatMap((event) => event._tag === "SuiteStarted" ? [event.id] : [])
        Assert.strictEquals(new Set(started).size, 2)
      }
    )

    yield* Test.test("a lone test has the id of its label, as the only test of a root without a label has")(
      function*() {
        const lone = yield* Test.run(Test.test("t")(Effect.void))
        const rooted = yield* Test.run(Test.root([Test.test("t")(Effect.void)]))
        Assert.equals(idsOf(lone), idsOf(rooted))
        Assert.notEquals(idsOf(lone).t, "")
      }
    )

    yield* Test.suite("sibling labels are unique, whatever the kind")(function*() {
      const rows: ReadonlyArray<readonly [string, () => unknown]> = [
        ["two tests", () => Test.suite("s")([Test.test("x")(Effect.void), Test.test("x")(Effect.void)])],
        ["a test and a suite", () => Test.suite("s")([Test.test("x")(Effect.void), Test.suite("x")([])])],
        ["in a block", () =>
          Test.root(function*() {
            yield* Test.test("x")(Effect.void)
            yield* Test.fn("x")(() => {})
          })],
        ["through a suite without a label", () =>
          Test.suite("s")([
            Test.test("x")(Effect.void),
            Test.suite([Test.suite([Test.test("x")(Effect.void)])])
          ])],
        [
          "in two suites without a label",
          () => Test.suite("s")([Test.suite([Test.test("x")(Effect.void)]), Test.suite([Test.test("x")(Effect.void)])])
        ]
      ]
      for (const [name, build] of rows) {
        yield* Test.test(`${name} with the same label are an InvalidSpecError DuplicateLabel`)(function*() {
          Assert.includes(duplicate(build), `"x"`)
        })
      }

      yield* Test.test("the same label in two suites is not a duplicate")(function*() {
        const report = yield* Test.run(
          Test.suite("s")([
            Test.suite("a")([Test.test("x")(Effect.void)]),
            Test.suite("b")([Test.test("x")(Effect.void)])
          ])
        )
        Assert.strictEquals(TestReport.summarize(report).passed, 2)
      })

      const made: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
        ["a test", Test.dynamic(Effect.succeed(Test.test("x")(Effect.void)))],
        ["a suite without a label", Test.dynamic(Effect.succeed(Test.suite([Test.test("x")(Effect.void)])))]
      ]
      for (const [name, dynamic] of made) {
        yield* Test.test(
          `a dynamic spec that makes ${name} repeating a label fails its suite and runs nothing it made`
        )(
          function*() {
            const { note, notes } = makeNotes()
            const report = yield* Test.run(Test.suite("s")([Test.test("x")(note("declared")), dynamic]))
            Assert.equals(notes, ["declared"])
            const failure = Assert.present(TestReport.suite(report, ["s"])?.failure)
            const error = Cause.squash(failure)
            Assert.instanceOf(error, TestFailure.InvalidSpecError)
            Assert.strictEquals(error.rule, "DuplicateLabel")
          }
        )
      }

      yield* Test.test("two dynamic specs that make the same label fail their suite")(function*() {
        const report = yield* Test.run(
          Test.suite("s")([
            Test.dynamic(Effect.succeed(Test.test("x")(Effect.void))),
            Test.dynamic(Effect.succeed(Test.test("x")(Effect.void)))
          ])
        )
        const error = Cause.squash(Assert.present(TestReport.suite(report, ["s"])?.failure))
        Assert.instanceOf(error, TestFailure.InvalidSpecError)
        Assert.strictEquals(TestReport.summarize(report).passed, 1)
      })
    })

    yield* Test.suite("named specs")(function*() {
      const alpha = Test.suite("a")([Test.test("first")(Effect.void), Test.test("second")(Effect.void)])
      const beta = Test.test("solo")(Effect.void)

      yield* Test.test("specs given by name form one group, as a suite without a label, whatever the names")(
        function*() {
          const named = yield* Test.run({ alpha, beta })
          const grouped = yield* Test.run(Test.suite([alpha, beta]))
          Assert.equals(TestReport.tests(named).map((test) => test.labels), [["a", "first"], ["a", "second"], [
            "solo"
          ]])
          Assert.equals(idsOf(named), idsOf(grouped))
          Assert.equals(idsOf(yield* Test.run({ beta, renamed: alpha })), idsOf(named))
        }
      )

      yield* Test.test("specs given by name with the same label fail the run with an InvalidSpecError")(function*() {
        const report = yield* Test.run({ one: beta, two: beta })
        Assert.equals(TestReport.tests(report), [])
        const error = Cause.squash(Assert.present(report.root._tag === "Suite" ? report.root.failure : undefined))
        Assert.instanceOf(error, TestFailure.InvalidSpecError)
        Assert.strictEquals(error.rule, "DuplicateLabel")
      })
    })
  })
})
