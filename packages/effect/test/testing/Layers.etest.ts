import { assert } from "@effect/vitest"
import { Clock, Config, Console, Context, Deferred, Effect, Exit, Latch, Layer, Option, Schema } from "effect"
import { Test, TestClock, TestConsole, TestLogger, TestRandom, TestReport } from "effect/testing"
import { failureText, makeNotes, outcomes } from "./support.ts"

class Instance extends Context.Service<Instance, { readonly id: number }>()("Instance") {
  static counting() {
    let builds = 0
    const layer = Layer.sync(Instance, () => ({ id: ++builds }))
    return { layer, builds: () => builds }
  }
}

class Secondary extends Context.Service<Secondary, { readonly id: number }>()("Secondary") {
  static counting() {
    let builds = 0
    const layer = Layer.sync(Secondary, () => ({ id: ++builds }))
    return { layer, builds: () => builds }
  }
}

class Label extends Context.Service<Label, string>()("Label") {
  static layer(value: string) {
    return Layer.succeed(Label, value)
  }
}

class Database extends Context.Service<Database, { readonly id: number; readonly driver: string }>()("Database") {
  static counting(driver = "sqlite") {
    let builds = 0
    const layer = Layer.sync(Database, () => ({ id: ++builds, driver }))
    return { layer, builds: () => builds }
  }
}

class Repo extends Context.Service<Repo, { readonly id: number; readonly dbId: number; readonly driver: string }>()(
  "Repo"
) {
  static counting() {
    let builds = 0
    const layer = Layer.effect(
      Repo,
      Effect.map(Database, (db) => ({ id: ++builds, dbId: db.id, driver: db.driver }))
    )
    return { layer, builds: () => builds }
  }
}

class Orders extends Context.Service<Orders, { readonly dbId: number; readonly id: number }>()("Orders") {
  static counting() {
    let builds = 0
    const layer = Layer.effect(Orders, Effect.map(Database, (db) => ({ dbId: db.id, id: ++builds })))
    return { layer, builds: () => builds }
  }
}

class Summary extends Context.Service<
  Summary,
  {
    readonly sharedId: number
    readonly outerId: number
    readonly clockAtBuild: number
    readonly seedAtBuild: number
    readonly envAtBuild: string
  }
>()("Summary") {}

class Composite extends Context.Service<Composite, { readonly sharedId: number; readonly midId: number }>()(
  "Composite"
) {}

class BackgroundTicker extends Context.Service<BackgroundTicker, { readonly ticked: Deferred.Deferred<boolean> }>()(
  "BackgroundTicker"
) {}

export default Test.root("Layers")(function*() {
  yield* Test.suite("lifetime")(function*() {
    const placements = [
      {
        name: "a root",
        build: (layer: Layer.Layer<Instance>, read: Effect.Effect<void, never, Instance>) =>
          Test.root({ label: "r", layer })([Test.test("a")(read), Test.test("b")(read)])
      },
      {
        name: "a suite",
        build: (layer: Layer.Layer<Instance>, read: Effect.Effect<void, never, Instance>) =>
          Test.suite({ label: "s", layer })([Test.test("a")(read), Test.test("b")(read)])
      },
      {
        name: "a suite around a dynamic spec",
        build: (layer: Layer.Layer<Instance>, read: Effect.Effect<void, never, Instance>) =>
          Test.suite({ label: "s", layer })([
            Test.dynamic(Effect.succeed(Test.suite("d")([Test.test("a")(read), Test.test("b")(read)])))
          ])
      },
      {
        name: "the test itself",
        build: (layer: Layer.Layer<Instance>, read: Effect.Effect<void, never, Instance>) =>
          Test.suite("s")([
            Test.test({ label: "a", layer })(read),
            Test.test({ label: "b", layer })(read)
          ])
      }
    ] as const

    for (const row of placements) {
      yield* Test.test(`a layer on ${row.name} is built for every run of every test beneath it`)(function*() {
        const counter = Instance.counting()
        const seen: Array<number> = []
        const read = Effect.map(Instance, (instance) => void seen.push(instance.id))

        const report = yield* Test.run(row.build(counter.layer, read))

        assert.strictEqual(report.summary.passed, 2)
        assert.strictEqual(report.summary.failed, 0)
        assert.strictEqual(counter.builds(), 2)
        assert.deepStrictEqual(seen, [1, 2])
      })
    }

    const attemptKinds = [
      {
        name: "every retry",
        build: (layer: Layer.Layer<Instance>, seen: Array<number>) => {
          let attempts = 0
          return Test.suite({ label: "s", layer })([
            Test.test({ label: "t", retries: 2 })(function*() {
              seen.push((yield* Instance).id)
              attempts++
              if (attempts < 3) return yield* Effect.fail("not yet")
            })
          ])
        }
      },
      {
        name: "every repeat",
        build: (layer: Layer.Layer<Instance>, seen: Array<number>) =>
          Test.suite({ label: "s", layer })([
            Test.test({ label: "t", repeats: 3 })(function*() {
              seen.push((yield* Instance).id)
            })
          ])
      }
    ] as const

    for (const row of attemptKinds) {
      yield* Test.test(`a layer is built afresh for ${row.name}`)(function*() {
        const counter = Instance.counting()
        const seen: Array<number> = []

        const report = yield* Test.run(row.build(counter.layer, seen))

        assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded" })
        assert.strictEqual(counter.builds(), 3)
        assert.deepStrictEqual(seen, [1, 2, 3])
      })
    }

    yield* Test.test("a shared layer is built once for every test beneath and every run of each")(function*() {
      const counter = Instance.counting()
      const seen: Array<number> = []
      let retried = false

      const report = yield* Test.run(
        Test.suite({ label: "s", shared: counter.layer })([
          Test.test({ label: "retried", retries: 1 })(function*() {
            seen.push((yield* Instance).id)
            if (!retried) {
              retried = true
              return yield* Effect.fail("once")
            }
          }),
          Test.test({ label: "repeated", repeats: 2 })(function*() {
            seen.push((yield* Instance).id)
          }),
          Test.suite("nested")([
            Test.test("leaf")(function*() {
              seen.push((yield* Instance).id)
            })
          ])
        ])
      )

      assert.deepStrictEqual(outcomes(report), {
        "s › retried": "Succeeded",
        "s › repeated": "Succeeded",
        "s › nested › leaf": "Succeeded"
      })
      assert.strictEqual(counter.builds(), 1)
      assert.deepStrictEqual(seen, [1, 1, 1, 1, 1])
    })

    const skippedSharedCases = [
      {
        name: "no test beneath is selected",
        run: (shared: Layer.Layer<Instance>) =>
          Test.run(
            Test.suite("root")([
              Test.suite({ label: "s", shared })([Test.test("unselected")(Effect.void)]),
              Test.test({ label: "picked", tags: ["pick"] })(Effect.void)
            ]),
            { select: { tags: ["pick"] } }
          )
      },
      {
        name: "its suite is ignored",
        run: (shared: Layer.Layer<Instance>) =>
          Test.run(
            Test.suite({ label: "s", shared, ignore: true })([Test.test("t")(Effect.void)])
          )
      }
    ] as const

    for (const row of skippedSharedCases) {
      yield* Test.test(`a shared layer is not built when ${row.name}`)(function*() {
        const counter = Instance.counting()

        const report = yield* row.run(counter.layer)

        assert.strictEqual(report.summary.failed, 0)
        assert.strictEqual(counter.builds(), 0)
      })
    }

    yield* Test.test("a layer is released when the run's body ends, before its afterEach hooks")(function*() {
      const { note, notes } = makeNotes()
      const suiteLayer = Layer.effect(
        Instance,
        Effect.acquireRelease(
          note("suite-layer-build").pipe(Effect.as({ id: 1 })),
          () => note("suite-layer-release")
        )
      )
      const testLayer = Layer.effect(
        Secondary,
        Effect.acquireRelease(
          note("test-layer-build").pipe(Effect.as({ id: 2 })),
          () => note("test-layer-release")
        )
      )

      const report = yield* Test.run(
        Test.suite({ label: "s", layer: suiteLayer })([
          Test.beforeEach(note("beforeEach")),
          Test.afterEach(note("afterEach")),
          Test.test({ label: "t", layer: testLayer })(note("body"))
        ])
      )

      assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded" })
      assert.deepStrictEqual(notes, [
        "beforeEach",
        "suite-layer-build",
        "test-layer-build",
        "body",
        "test-layer-release",
        "suite-layer-release",
        "afterEach"
      ])
    })

    yield* Test.test("a shared layer is released once everything beneath has run, after the afterAll hooks")(
      function*() {
        const { note, notes } = makeNotes()
        const sharedLayer = Layer.effect(
          Instance,
          Effect.acquireRelease(
            note("shared-build").pipe(Effect.as({ id: 1 })),
            () => note("shared-release")
          )
        )

        const report = yield* Test.run(
          Test.suite({ label: "s", shared: sharedLayer })([
            Test.beforeAll(note("beforeAll")),
            Test.afterAll(note("afterAll")),
            Test.test("first")(note("first")),
            Test.test("second")(note("second"))
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "s › first": "Succeeded", "s › second": "Succeeded" })
        assert.deepStrictEqual(notes, [
          "shared-build",
          "beforeAll",
          "first",
          "second",
          "afterAll",
          "shared-release"
        ])
      }
    )
  })

  yield* Test.suite("environment and visibility")(function*() {
    yield* Test.test("a layer is built with the run's test services, the shared layers above and the layers above")(
      function*() {
        const sharedCounter = Instance.counting()
        const outerCounter = Secondary.counting()
        const summaryLayer = Layer.effect(
          Summary,
          Effect.gen(function*() {
            const shared = yield* Instance
            const outer = yield* Secondary
            const clockAtBuild = yield* Clock.currentTimeMillis
            const seedAtBuild = yield* TestRandom.seed
            const envAtBuild = yield* Config.String("LAYER_ENV")
            yield* Console.log("layer-console")
            yield* Effect.log("layer-log")
            return {
              sharedId: shared.id,
              outerId: outer.id,
              clockAtBuild,
              seedAtBuild,
              envAtBuild
            }
          })
        )

        let observed: Summary["Service"] | undefined
        let consoleLines: ReadonlyArray<unknown> = []
        let logMessages: ReadonlyArray<string> = []

        const report = yield* Test.run(
          Test.suite({
            label: "outer",
            shared: sharedCounter.layer,
            layer: outerCounter.layer,
            env: { LAYER_ENV: "from-outer" },
            seed: 42
          })([
            Test.suite({ label: "inner", layer: summaryLayer })([
              Test.test("t")(function*() {
                observed = yield* Summary
                consoleLines = yield* TestConsole.logLines
                logMessages = (yield* TestLogger.entries).map((entry) => entry.message)
              })
            ])
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "outer › inner › t": "Succeeded" })
        assert.deepStrictEqual(observed, {
          sharedId: 1,
          outerId: 1,
          clockAtBuild: 0,
          seedAtBuild: 42,
          envAtBuild: "from-outer"
        })
        assert.deepStrictEqual(consoleLines, ["layer-console"])
        assert.deepStrictEqual(logMessages, ["layer-log"])
      }
    )

    yield* Test.test(
      "a shared layer is built with the live clock and random generator and its suite's env, never with a layer"
    )(
      function*() {
        let clockAtBuild = -1
        let hasTestRandom = true
        let envAtBuild = ""
        let sawOuterLayer = true

        const sharedLayer = Layer.effect(
          Instance,
          Effect.gen(function*() {
            clockAtBuild = yield* Clock.currentTimeMillis
            hasTestRandom = Exit.isSuccess(yield* Effect.exit(TestRandom.seed))
            envAtBuild = yield* Config.String("SUITE_ENV")
            sawOuterLayer = Option.isSome(yield* Effect.serviceOption(Secondary))
            return { id: 1 }
          })
        )

        const report = yield* Test.run(
          Test.suite({ label: "outer", layer: Secondary.counting().layer, env: { SUITE_ENV: "outer" }, seed: 7 })([
            Test.suite({ label: "inner", shared: sharedLayer, env: { SUITE_ENV: "inner" } })([
              Test.test({ label: "t", env: { SUITE_ENV: "test" } })(Effect.asVoid(Instance))
            ])
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "outer › inner › t": "Succeeded" })
        assert.isAbove(clockAtBuild, 0)
        assert.isFalse(hasTestRandom)
        assert.strictEqual(envAtBuild, "inner")
        assert.isFalse(sawOuterLayer)
      }
    )

    yield* Test.test("on one suite, layer is built with what shared provides")(function*() {
      const db = Database.counting()
      const orders = Orders.counting()
      const pairs: Array<readonly [number, number]> = []

      const report = yield* Test.run(
        Test.suite({ label: "s", shared: db.layer, layer: orders.layer })([
          Test.test("first")(function*() {
            const currentOrders = yield* Orders
            pairs.push([currentOrders.dbId, currentOrders.id])
          }),
          Test.test("second")(function*() {
            const currentOrders = yield* Orders
            pairs.push([currentOrders.dbId, currentOrders.id])
          })
        ])
      )

      assert.deepStrictEqual(outcomes(report), { "s › first": "Succeeded", "s › second": "Succeeded" })
      assert.strictEqual(db.builds(), 1)
      assert.strictEqual(orders.builds(), 2)
      assert.deepStrictEqual(pairs, [[1, 1], [1, 2]])
    })

    yield* Test.test("a shared layer of a suite beneath is built with the shared layers above, once")(function*() {
      const db = Database.counting()
      const orders = Orders.counting()
      const seen: Array<readonly [number, number]> = []

      const report = yield* Test.run(
        Test.suite({ label: "outer", shared: db.layer })([
          Test.suite({ label: "inner", shared: orders.layer })([
            Test.test("first")(function*() {
              const current = yield* Orders
              seen.push([current.dbId, current.id])
            }),
            Test.test("second")(function*() {
              const current = yield* Orders
              seen.push([current.dbId, current.id])
            })
          ])
        ])
      )

      assert.deepStrictEqual(outcomes(report), {
        "outer › inner › first": "Succeeded",
        "outer › inner › second": "Succeeded"
      })
      assert.strictEqual(db.builds(), 1)
      assert.strictEqual(orders.builds(), 1)
      assert.deepStrictEqual(seen, [[1, 1], [1, 1]])
    })

    yield* Test.test(
      "tests, each of their runs, hooks, dynamic makers and layers beneath all see the one instance of a shared layer"
    )(
      function*() {
        const db = Database.counting()
        const observed: Record<string, Array<number>> = {
          beforeAll: [],
          beforeEach: [],
          afterEach: [],
          afterAll: [],
          test: [],
          nestedLayer: [],
          nestedShared: [],
          dynamicMaker: [],
          dynamicTest: []
        }

        const nestedLayer = Layer.effect(
          Secondary,
          Effect.map(Database, (current) => {
            observed.nestedLayer.push(current.id)
            return { id: current.id }
          })
        )
        const nestedShared = Layer.effect(
          Label,
          Effect.map(Database, (current) => {
            observed.nestedShared.push(current.id)
            return `db-${current.id}`
          })
        )

        const report = yield* Test.run(
          Test.suite({ label: "s", shared: db.layer })([
            Test.beforeAll(Effect.map(Database, (current) => void observed.beforeAll.push(current.id))),
            Test.beforeEach(Effect.map(Database, (current) => void observed.beforeEach.push(current.id))),
            Test.afterEach(Effect.map(Database, (current) => void observed.afterEach.push(current.id))),
            Test.afterAll(Effect.map(Database, (current) => void observed.afterAll.push(current.id))),
            Test.test({ label: "direct", repeats: 2 })(
              Effect.map(Database, (current) => void observed.test.push(current.id))
            ),
            Test.suite({ label: "with-layer", layer: nestedLayer })([
              Test.test("t")(Effect.asVoid(Secondary))
            ]),
            Test.suite({ label: "with-shared", shared: nestedShared })([
              Test.test("t")(Effect.asVoid(Label))
            ]),
            Test.dynamic(function*() {
              observed.dynamicMaker.push((yield* Database).id)
              return Test.test("made")(
                Effect.map(Database, (current) => void observed.dynamicTest.push(current.id))
              )
            })
          ])
        )

        assert.strictEqual(report.summary.failed, 0)
        assert.strictEqual(db.builds(), 1)
        assert.deepStrictEqual(observed, {
          beforeAll: [1],
          beforeEach: [1, 1, 1, 1, 1],
          afterEach: [1, 1, 1, 1, 1],
          afterAll: [1],
          test: [1, 1],
          nestedLayer: [1],
          nestedShared: [1],
          dynamicMaker: [1],
          dynamicTest: [1]
        })
      }
    )

    yield* Test.test("a layer is seen by tests only")(function*() {
      const seen: Record<string, boolean> = {}
      const check = (name: string) =>
        Effect.map(Effect.serviceOption(Instance), (option) => {
          seen[name] = Option.isSome(option)
        })

      const nestedShared = Layer.effect(
        Secondary,
        Effect.map(Effect.serviceOption(Instance), (option) => {
          seen.nestedShared = Option.isSome(option)
          return { id: 1 }
        })
      )

      const report = yield* Test.run(
        Test.suite({ label: "s", layer: Instance.counting().layer })([
          Test.beforeAll(check("beforeAll")),
          Test.beforeEach(check("beforeEach")),
          Test.afterEach(check("afterEach")),
          Test.afterAll(check("afterAll")),
          Test.test("t")(check("test")),
          Test.suite({ label: "nested", shared: nestedShared })([
            Test.test("t")(Effect.asVoid(Secondary))
          ]),
          Test.dynamic(function*() {
            yield* check("dynamicMaker")
            return Test.test("made")(check("dynamicTest"))
          })
        ])
      )

      assert.strictEqual(report.summary.failed, 0)
      assert.deepStrictEqual(seen, {
        beforeAll: false,
        beforeEach: false,
        afterEach: false,
        afterAll: false,
        nestedShared: false,
        dynamicMaker: false,
        test: true,
        dynamicTest: true
      })
    })

    yield* Test.test("a layer is built with the layers of the suites above it, never with one further down")(
      function*() {
        let sawLowerService = true
        let labelSeenByMiddle = ""
        let labelSeenByTest = ""

        const middleLayer = Layer.effect(
          Secondary,
          Effect.gen(function*() {
            sawLowerService = Option.isSome(yield* Effect.serviceOption(Instance))
            labelSeenByMiddle = yield* Label
            return { id: 1 }
          })
        )

        const report = yield* Test.run(
          Test.suite({ label: "outer", layer: Label.layer("outer") })([
            Test.suite({ label: "middle", layer: middleLayer })([
              Test.suite({ label: "inner", layer: Layer.merge(Instance.counting().layer, Label.layer("inner")) })([
                Test.test("t")(function*() {
                  yield* Secondary
                  labelSeenByTest = yield* Label
                })
              ])
            ])
          ])
        )

        assert.deepStrictEqual(outcomes(report), { "outer › middle › inner › t": "Succeeded" })
        assert.isFalse(sawLowerService)
        assert.strictEqual(labelSeenByMiddle, "outer")
        assert.strictEqual(labelSeenByTest, "inner")
      }
    )

    yield* Test.test("a test's layer can use what the layers above it provide")(function*() {
      const sharedCounter = Instance.counting()
      const midCounter = Secondary.counting()
      const testLayer = Layer.effect(
        Composite,
        Effect.gen(function*() {
          const shared = yield* Instance
          const mid = yield* Secondary
          return { sharedId: shared.id, midId: mid.id }
        })
      )

      let observed: Composite["Service"] | undefined

      const report = yield* Test.run(
        Test.suite({ label: "outer", shared: sharedCounter.layer })([
          Test.suite({ label: "inner", layer: midCounter.layer })([
            Test.test({ label: "t", layer: testLayer })(function*() {
              observed = yield* Composite
            })
          ])
        ])
      )

      assert.deepStrictEqual(outcomes(report), { "outer › inner › t": "Succeeded" })
      assert.deepStrictEqual(observed, { sharedId: 1, midId: 1 })
    })

    yield* Test.test("a fiber a layer forks follows the test's TestClock")(function*() {
      const tickerLayer = Layer.effect(
        BackgroundTicker,
        Effect.gen(function*() {
          const ticked = yield* Deferred.make<boolean>()
          yield* Effect.sleep("1 hour").pipe(
            Effect.andThen(Deferred.succeed(ticked, true)),
            Effect.forkScoped
          )
          return { ticked }
        })
      )

      let beforeAdjust = true
      let afterAdjust = false

      const report = yield* Test.run(
        Test.suite({ label: "s", layer: tickerLayer })([
          Test.test("t")(function*() {
            const { ticked } = yield* BackgroundTicker
            beforeAdjust = yield* Deferred.isDone(ticked)
            yield* TestClock.adjust("1 hour")
            afterAdjust = yield* Deferred.await(ticked)
          })
        ])
      )

      assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded" })
      assert.isFalse(beforeAdjust)
      assert.isTrue(afterAdjust)
    })
  })

  yield* Test.suite("failures")(function*() {
    const layerFailureCases = [
      {
        name: "a suite layer",
        build: (layer: Layer.Layer<Instance, string>, notes: ReturnType<typeof makeNotes>, retries: number) =>
          Test.suite({ label: "s", layer })([
            Test.beforeEach(notes.note("beforeEach")),
            Test.afterEach(notes.note("afterEach")),
            Test.test({ label: "t", retries })(notes.note("body"))
          ])
      },
      {
        name: "a test layer",
        build: (layer: Layer.Layer<Instance, string>, notes: ReturnType<typeof makeNotes>, retries: number) =>
          Test.suite("s")([
            Test.beforeEach(notes.note("beforeEach")),
            Test.afterEach(notes.note("afterEach")),
            Test.test({ label: "t", layer, retries })(notes.note("body"))
          ])
      }
    ] as const

    for (const row of layerFailureCases) {
      yield* Test.test(
        `${row.name} that fails to build fails that run after beforeEach, runs afterEach, and retries rebuild it`
      )(
        function*() {
          const failedNotes = makeNotes()
          const failingLayer = Layer.effect(
            Instance,
            failedNotes.note("build").pipe(Effect.andThen(Effect.fail("layer boom")))
          )

          const failedReport = yield* Test.run(row.build(failingLayer, failedNotes, 0))
          assert.deepStrictEqual(outcomes(failedReport), { "s › t": "Failed" })
          assert.include(failureText(TestReport.test(failedReport, ["s", "t"])), "layer boom")
          assert.deepStrictEqual(failedNotes.notes, ["beforeEach", "build", "afterEach"])

          const retryNotes = makeNotes()
          let attempt = 0
          const flakyLayer = Layer.effect(
            Instance,
            Effect.suspend(() => {
              attempt++
              return retryNotes.note(`build-${attempt}`).pipe(
                Effect.andThen(attempt === 1 ? Effect.fail("first failed") : Effect.succeed({ id: attempt }))
              )
            })
          )

          const retryReport = yield* Test.run(row.build(flakyLayer, retryNotes, 1))
          assert.deepStrictEqual(outcomes(retryReport), { "s › t": "Succeeded" })
          assert.deepStrictEqual(retryNotes.notes, [
            "beforeEach",
            "build-1",
            "afterEach",
            "beforeEach",
            "build-2",
            "body",
            "afterEach"
          ])
        }
      )
    }

    yield* Test.test(
      "a shared layer that fails to build fails every test beneath with its cause, without running them"
    )(
      function*() {
        const { note, notes } = makeNotes()
        const failingShared: Layer.Layer<Instance, string> = Layer.effect(Instance, Effect.fail("shared boom"))

        const report = yield* Test.run(
          Test.suite({ label: "s", shared: failingShared })([
            Test.beforeAll(note("beforeAll")),
            Test.beforeEach(note("beforeEach")),
            Test.test("first")(note("first")),
            Test.test("second")(note("second")),
            Test.suite("nested")([
              Test.test("third")(note("third"))
            ])
          ])
        )

        assert.deepStrictEqual(notes, [])
        assert.deepStrictEqual(outcomes(report), {
          "s › first": "Failed",
          "s › second": "Failed",
          "s › nested › third": "Failed"
        })
        assert.include(failureText(TestReport.test(report, ["s", "first"])), "shared boom")
        assert.include(failureText(TestReport.test(report, ["s", "second"])), "shared boom")
        assert.include(failureText(TestReport.test(report, ["s", "nested", "third"])), "shared boom")
      }
    )
  })

  yield* Test.suite("precedence")(function*() {
    const nearestLayerRows = [
      {
        name: "outer suite layer when nothing nearer overrides it",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "outer", layer: Label.layer("outer") })([
            Test.suite("inner")([Test.test("t")(read)])
          ]),
        expected: "outer"
      },
      {
        name: "inner suite layer over outer suite layer",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "outer", layer: Label.layer("outer") })([
            Test.suite({ label: "inner", layer: Label.layer("inner") })([Test.test("t")(read)])
          ]),
        expected: "inner"
      },
      {
        name: "test layer over inner and outer suite layers",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "outer", layer: Label.layer("outer") })([
            Test.suite({ label: "inner", layer: Label.layer("inner") })([
              Test.test({ label: "t", layer: Label.layer("test") })(read)
            ])
          ]),
        expected: "test"
      },
      {
        name: "test layer over outer suite layer directly",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "outer", layer: Label.layer("outer") })([
            Test.test({ label: "t", layer: Label.layer("test") })(read)
          ]),
        expected: "test"
      }
    ] as const

    for (const row of nearestLayerRows) {
      yield* Test.test(`the nearest layer wins: ${row.name}`)(function*() {
        let observed = ""
        const report = yield* Test.run(row.spec(Effect.map(Label, (value) => void (observed = value))))

        assert.strictEqual(report.summary.passed, 1)
        assert.strictEqual(observed, row.expected)
      })
    }

    const sharedVsLayerRows = [
      {
        name: "a suite's layer is over its own shared",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "s", shared: Label.layer("shared"), layer: Label.layer("layer") })([
            Test.test("t")(read)
          ]),
        expected: "layer"
      },
      {
        name: "a shared beneath is over a layer above",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "outer", layer: Label.layer("outer-layer") })([
            Test.suite({ label: "inner", shared: Label.layer("inner-shared") })([
              Test.test("t")(read)
            ])
          ]),
        expected: "inner-shared"
      },
      {
        name: "an inner suite's layer is over its own shared and both outer layers",
        spec: (read: Effect.Effect<void, never, Label>) =>
          Test.suite({ label: "outer", shared: Label.layer("outer-shared"), layer: Label.layer("outer-layer") })([
            Test.suite({ label: "inner", shared: Label.layer("inner-shared"), layer: Label.layer("inner-layer") })([
              Test.test("t")(read)
            ])
          ]),
        expected: "inner-layer"
      }
    ] as const

    for (const row of sharedVsLayerRows) {
      yield* Test.test(`shared vs layer precedence: ${row.name}`)(function*() {
        let observed = ""
        const report = yield* Test.run(row.spec(Effect.map(Label, (value) => void (observed = value))))

        assert.strictEqual(report.summary.passed, 1)
        assert.strictEqual(observed, row.expected)
      })
    }
  })

  yield* Test.suite("memoization")(function*() {
    const sharedMemoRows = [
      {
        name: "as a layer on the same suite (app holding Database.layer)",
        build: (db: Layer.Layer<Database>, app: Layer.Layer<Orders | Database>, seen: Array<number>) =>
          Test.root({ label: "shop", shared: db, layer: app })([
            Test.test("first")(Effect.map(Orders, (orders) => void seen.push(orders.dbId))),
            Test.test("second")(Effect.map(Orders, (orders) => void seen.push(orders.dbId)))
          ]),
        expected: [1, 1]
      },
      {
        name: "as a layer on a nested suite",
        build: (db: Layer.Layer<Database>, app: Layer.Layer<Orders | Database>, seen: Array<number>) =>
          Test.suite({ label: "outer", shared: db })([
            Test.suite({ label: "inner", layer: app })([
              Test.test("first")(Effect.map(Orders, (orders) => void seen.push(orders.dbId))),
              Test.test("second")(Effect.map(Orders, (orders) => void seen.push(orders.dbId)))
            ])
          ]),
        expected: [1, 1]
      },
      {
        name: "as a nested shared layer",
        build: (db: Layer.Layer<Database>, app: Layer.Layer<Orders | Database>, seen: Array<number>) =>
          Test.suite({ label: "outer", shared: db })([
            Test.suite({ label: "inner", shared: app })([
              Test.test("first")(Effect.map(Orders, (orders) => void seen.push(orders.dbId))),
              Test.test("second")(Effect.map(Orders, (orders) => void seen.push(orders.dbId)))
            ])
          ]),
        expected: [1, 1]
      },
      {
        name: "when a test body provides it itself",
        build: (db: Layer.Layer<Database>, app: Layer.Layer<Orders | Database>, seen: Array<number>) =>
          Test.suite({ label: "outer", shared: db })([
            Test.test("first")(
              Effect.map(Orders, (orders) => void seen.push(orders.dbId)).pipe(Effect.provide(app))
            ),
            Test.test("second")(
              Effect.map(Database, (database) => void seen.push(database.id)).pipe(Effect.provide(db))
            )
          ]),
        expected: [1, 1]
      },
      {
        name: "when a hook provides it itself",
        build: (db: Layer.Layer<Database>, app: Layer.Layer<Orders | Database>, seen: Array<number>) =>
          Test.suite({ label: "outer", shared: db })([
            Test.beforeAll(Effect.map(Orders, (orders) => void seen.push(orders.dbId)).pipe(Effect.provide(app))),
            Test.beforeEach(Effect.map(Database, (database) => void seen.push(database.id)).pipe(Effect.provide(db))),
            Test.test("t")(Effect.map(Database, (database) => void seen.push(database.id)))
          ]),
        expected: [1, 1, 1]
      },
      {
        name: "when a dynamic maker provides it itself",
        build: (db: Layer.Layer<Database>, app: Layer.Layer<Orders | Database>, seen: Array<number>) =>
          Test.suite({ label: "outer", shared: db })([
            Test.dynamic(function*() {
              const orders = yield* Effect.provide(Orders, app)
              seen.push(orders.dbId)
              return Test.test("t")(Effect.map(Database, (database) => void seen.push(database.id)))
            })
          ]),
        expected: [1, 1]
      }
    ] as const

    for (const row of sharedMemoRows) {
      yield* Test.test(`a layer holding a shared layer built above gets that instance: ${row.name}`)(function*() {
        const db = Database.counting()
        const orders = Orders.counting()
        const app = Layer.provideMerge(orders.layer, db.layer)
        const seen: Array<number> = []

        const report = yield* Test.run(row.build(db.layer, app, seen))

        assert.strictEqual(report.summary.failed, 0)
        assert.strictEqual(db.builds(), 1)
        assert.deepStrictEqual(seen, [...row.expected])
      })
    }

    const perRunMemoRows = [
      {
        name: "as a layer on an inner suite",
        build: (
          db: Layer.Layer<Database>,
          app: Layer.Layer<Orders | Database>,
          seen: Array<readonly [number, number]>
        ) =>
          Test.suite({ label: "outer", layer: db })([
            Test.suite({ label: "inner", layer: app })([
              Test.test("first")(function*() {
                seen.push([(yield* Database).id, (yield* Orders).dbId])
              }),
              Test.test("second")(function*() {
                seen.push([(yield* Database).id, (yield* Orders).dbId])
              })
            ])
          ])
      },
      {
        name: "as the test's own layer",
        build: (
          db: Layer.Layer<Database>,
          app: Layer.Layer<Orders | Database>,
          seen: Array<readonly [number, number]>
        ) =>
          Test.suite({ label: "outer", layer: db })([
            Test.test({ label: "first", layer: app })(function*() {
              seen.push([(yield* Database).id, (yield* Orders).dbId])
            }),
            Test.test({ label: "second", layer: app })(function*() {
              seen.push([(yield* Database).id, (yield* Orders).dbId])
            })
          ])
      },
      {
        name: "when the body provides it itself",
        build: (
          db: Layer.Layer<Database>,
          app: Layer.Layer<Orders | Database>,
          seen: Array<readonly [number, number]>
        ) =>
          Test.suite({ label: "outer", layer: db })([
            Test.test("first")(function*() {
              const outerDb = yield* Database
              const providedOrders = yield* Effect.provide(Orders, app)
              seen.push([outerDb.id, providedOrders.dbId])
            }),
            Test.test("second")(function*() {
              const outerDb = yield* Database
              const providedOrders = yield* Effect.provide(Orders, app)
              seen.push([outerDb.id, providedOrders.dbId])
            })
          ])
      },
      {
        name: "when the same layer is given directly beneath",
        build: (
          db: Layer.Layer<Database>,
          _app: Layer.Layer<Orders | Database>,
          seen: Array<readonly [number, number]>
        ) =>
          Test.suite({ label: "outer", layer: db })([
            Test.suite({ label: "inner", layer: db })([
              Test.test("first")(function*() {
                const current = yield* Database
                seen.push([current.id, current.id])
              }),
              Test.test("second")(function*() {
                const current = yield* Database
                seen.push([current.id, current.id])
              })
            ])
          ])
      }
    ] as const

    for (const row of perRunMemoRows) {
      yield* Test.test(`a layer holding a layer built above in the same run gets that instance: ${row.name}`)(
        function*() {
          const db = Database.counting()
          const orders = Orders.counting()
          const app = Layer.provideMerge(orders.layer, db.layer)
          const seen: Array<readonly [number, number]> = []

          const report = yield* Test.run(row.build(db.layer, app, seen))

          assert.strictEqual(report.summary.passed, 2)
          assert.strictEqual(report.summary.failed, 0)
          assert.strictEqual(db.builds(), 2)
          assert.deepStrictEqual(seen, [[1, 1], [2, 2]])
        }
      )
    }

    yield* Test.test("nothing a run built is reused by another run")(function*() {
      const shared = Secondary.counting()
      const perRun = Instance.counting()
      const seen: Array<number> = []

      const report = yield* Test.run(
        Test.suite({ label: "s", shared: shared.layer })([
          Test.test({ label: "first", repeats: 2 })(function*() {
            const instance = yield* Effect.provide(Instance, perRun.layer)
            seen.push(instance.id)
          }),
          Test.test("second")(function*() {
            const instance = yield* Effect.provide(Instance, perRun.layer)
            seen.push(instance.id)
          })
        ])
      )

      assert.strictEqual(report.summary.passed, 2)
      assert.strictEqual(shared.builds(), 1)
      assert.strictEqual(perRun.builds(), 3)
      assert.deepStrictEqual(seen, [1, 2, 3])
    })

    const freshRows = [
      {
        name: "Layer.fresh",
        build: (db: Layer.Layer<Database>, seen: Array<readonly [number, number]>) =>
          Test.suite({ label: "s", shared: db })([
            Test.test({ label: "t", layer: Layer.fresh(db) })(function*() {
              const own = yield* Database
              seen.push([1, own.id])
            })
          ])
      },
      {
        name: "Effect.provide with local: true",
        build: (db: Layer.Layer<Database>, seen: Array<readonly [number, number]>) =>
          Test.suite({ label: "s", shared: db })([
            Test.test("t")(function*() {
              const sharedDb = yield* Database
              const localDb = yield* Effect.provide(Database, db, { local: true })
              seen.push([sharedDb.id, localDb.id])
            })
          ])
      }
    ] as const

    for (const row of freshRows) {
      yield* Test.test(`${row.name} builds an instance of its own`)(function*() {
        const db = Database.counting()
        const seen: Array<readonly [number, number]> = []

        const report = yield* Test.run(row.build(db.layer, seen))

        assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded" })
        assert.strictEqual(db.builds(), 2)
        assert.deepStrictEqual(seen, [[1, 2]])
      })
    }

    yield* Test.test(
      "the same layer value given again beneath is the instance above even when its dependency differs; Layer.fresh builds it on the nearer one"
    )(
      function*() {
        const repo = Repo.counting()
        const db = (driver: string) => Database.counting(driver).layer
        let againObserved:
          | { readonly repoDriver: string; readonly dbDriver: string; readonly repoId: number }
          | undefined
        let freshObserved:
          | { readonly repoDriver: string; readonly dbDriver: string; readonly repoId: number }
          | undefined

        const report = yield* Test.run(
          Test.suite({ label: "sqlite", layer: Layer.provideMerge(repo.layer, db("sqlite")) })([
            Test.suite({ label: "again", layer: Layer.provideMerge(repo.layer, db("postgres")) })([
              Test.test("t")(function*() {
                const currentRepo = yield* Repo
                const currentDb = yield* Database
                againObserved = { repoDriver: currentRepo.driver, dbDriver: currentDb.driver, repoId: currentRepo.id }
              })
            ]),
            Test.suite({ label: "fresh", layer: Layer.provideMerge(Layer.fresh(repo.layer), db("postgres")) })([
              Test.test("t")(function*() {
                const currentRepo = yield* Repo
                const currentDb = yield* Database
                freshObserved = { repoDriver: currentRepo.driver, dbDriver: currentDb.driver, repoId: currentRepo.id }
              })
            ])
          ])
        )

        assert.deepStrictEqual(outcomes(report), {
          "sqlite › again › t": "Succeeded",
          "sqlite › fresh › t": "Succeeded"
        })
        assert.deepStrictEqual(againObserved, { repoDriver: "sqlite", dbDriver: "postgres", repoId: 1 })
        assert.deepStrictEqual(freshObserved, { repoDriver: "postgres", dbDriver: "postgres", repoId: 3 })
      }
    )

    yield* Test.test("tests do not inherit the layer memo map of whatever runs the executor")(function*() {
      const counter = Instance.counting()
      let hostId = 0
      const testIds: Array<number> = []

      const report = yield* Effect.gen(function*() {
        hostId = (yield* Instance).id
        return yield* Test.run(
          Test.suite({ label: "s", shared: counter.layer })([
            Test.test("shared")(Effect.map(Instance, (instance) => void testIds.push(instance.id))),
            Test.test({ label: "own", layer: counter.layer })(
              Effect.map(Instance, (instance) => void testIds.push(instance.id))
            )
          ])
        )
      }).pipe(Effect.provide(counter.layer))

      assert.deepStrictEqual(outcomes(report), { "s › shared": "Succeeded", "s › own": "Succeeded" })
      assert.strictEqual(hostId, 1)
      assert.strictEqual(counter.builds(), 2)
      assert.deepStrictEqual(testIds, [2, 2])
    })
  })

  yield* Test.suite("concurrency and properties")(function*() {
    yield* Test.test("tests that run at once share a shared instance as it is")(function*() {
      const counter = Instance.counting()
      const arrived = yield* Latch.make(false)
      const proceed = yield* Latch.make(false)
      const ids: Array<number> = []

      const report = yield* Test.run(
        Test.suite({ label: "concurrent", shared: counter.layer, concurrency: 2 })([
          Test.test("first")(function*() {
            ids.push((yield* Instance).id)
            yield* arrived.open
            yield* proceed.await
          }),
          Test.test("second")(function*() {
            yield* arrived.await
            ids.push((yield* Instance).id)
            yield* proceed.open
          })
        ])
      )

      assert.deepStrictEqual(outcomes(report), {
        "concurrent › first": "Succeeded",
        "concurrent › second": "Succeeded"
      })
      assert.strictEqual(counter.builds(), 1)
      assert.deepStrictEqual(ids, [1, 1])
    })

    yield* Test.test("the samples of a property test run in one run, so they share that run's instances")(
      function*() {
        const counter = Instance.counting()
        const sampleIds: Array<number> = []

        const report = yield* Test.run(
          Test.suite({ label: "prop", layer: counter.layer })([
            Test.prop({ label: "samples share one instance", runs: 5 })(
              [Schema.Int],
              function*() {
                sampleIds.push((yield* Instance).id)
              }
            ),
            Test.prop({ label: "next test gets a fresh instance", runs: 3 })(
              [Schema.Int],
              function*() {
                sampleIds.push((yield* Instance).id)
              }
            )
          ])
        )

        assert.deepStrictEqual(outcomes(report), {
          "prop › samples share one instance": "Succeeded",
          "prop › next test gets a fresh instance": "Succeeded"
        })
        assert.strictEqual(counter.builds(), 2)
        assert.deepStrictEqual(sampleIds, [1, 1, 1, 1, 1, 2, 2, 2])
      }
    )
  })
})
