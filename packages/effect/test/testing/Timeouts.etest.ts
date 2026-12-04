import { assert } from "@effect/vitest"
import { Cause, Clock, Context, Deferred, Duration, Effect, Layer, Option } from "effect"
import { Test, TestClock, TestServices, TestSettings } from "effect/testing"
import { failureOf, makeNotes, outcomes, runSpec, suiteOf, testOf } from "./support.ts"

class Resource extends Context.Service<Resource, { readonly name: string }>()("Resource") {}

export default Test.root("Timeouts")(function*() {
  yield* Test.suite("default")(function*() {
    yield* Test.test({ label: "without a timeout nothing is bounded", layer: TestServices.live })(function*() {
      assert.isFalse(Duration.isFinite(TestSettings.defaults.timeout))
      let observedTimeout: Duration.Duration | undefined

      const shared = Layer.effect(
        Resource,
        Effect.as(Effect.sleep("25 millis"), { name: "ok" })
      )

      const spec = Test.suite({ label: "s", shared })([
        Test.afterAll(Effect.sleep("25 millis")),
        Test.test({ label: "t", layer: TestServices.live })(function*() {
          observedTimeout = (yield* TestSettings.CurrentSettings).timeout
          yield* Effect.sleep("25 millis")
        })
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(outcomes(run), { "s › t": "Succeeded" })
      assert.isDefined(observedTimeout)
      assert.isFalse(Duration.isFinite(observedTimeout!))
    })
  })

  yield* Test.suite("test runs")(function*() {
    const hangLayer = Layer.effect(Resource, Effect.never)

    const rows: ReadonlyArray<readonly [string, Test.Spec<never>]> = [
      [
        "beforeEach",
        Test.suite({ label: "s", timeout: "25 millis" })([
          Test.beforeEach(Effect.never),
          Test.test("t")(Effect.void)
        ])
      ],
      [
        "a suite's layer",
        Test.suite({ label: "s", timeout: "25 millis", layer: hangLayer })([
          Test.test("t")(Effect.void)
        ])
      ],
      [
        "the test's layer",
        Test.test({ label: "t", timeout: "25 millis", layer: hangLayer })(Effect.void)
      ],
      [
        "the body",
        Test.test({ label: "t", timeout: "25 millis" })(Effect.never)
      ]
    ]

    for (const [where, spec] of rows) {
      yield* Test.test(`a run's timeout fails with Timeout of … exceeded when time goes in ${where}`)(function*() {
        const run = yield* runSpec(spec)
        const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, "t").result).cause))
        assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 25ms exceeded")
      })
    }

    yield* Test.test("beforeEach, layers and body share one timeout budget together")(function*() {
      const slowLayer = Layer.effect(
        Resource,
        Effect.as(TestClock.withLive(Effect.sleep("20 millis")), { name: "slow" })
      )
      const spec = Test.suite({ label: "s", timeout: "45 millis", layer: slowLayer })([
        Test.beforeEach(Effect.sleep("20 millis")),
        Test.test({ label: "t", layer: TestServices.live })(Effect.sleep("20 millis"))
      ])

      const run = yield* runSpec(spec)
      const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, "t").result).cause))
      assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 45ms exceeded")
    })

    yield* Test.test("afterEach gets as long again as the run")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite({ label: "s", timeout: "40 millis" })([
        Test.afterEach(Effect.andThen(Effect.sleep("25 millis"), note("after"))),
        Test.test({ label: "passes", layer: TestServices.live })(
          Effect.andThen(Effect.sleep("25 millis"), note("body"))
        )
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(outcomes(run), { "s › passes": "Succeeded" })
      assert.deepStrictEqual(notes, ["body", "after"])
    })

    yield* Test.test("afterEach still gets a full timeout after a timed-out body")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite({ label: "s", timeout: "25 millis" })([
        Test.afterEach(Effect.andThen(Effect.sleep("10 millis"), note("after"))),
        Test.test("times out")(Effect.never)
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(outcomes(run), { "s › times out": "Failed" })
      assert.deepStrictEqual(notes, ["after"])
    })

    const cleanupRows: ReadonlyArray<readonly [string, (gate: Deferred.Deferred<void>) => Test.Spec<never>]> = [
      [
        "afterEach",
        (gate) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.afterEach(Deferred.await(gate)),
            Test.test("t")(Effect.void)
          ])
      ],
      [
        "the release of what a hook acquired",
        (gate) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.beforeEach(Effect.addFinalizer(() => Deferred.await(gate))),
            Test.test("t")(Effect.void)
          ])
      ]
    ]

    for (const [where, makeSpec] of cleanupRows) {
      yield* Test.test(`a run fails with Timeout of … exceeded when ${where} hangs`)(function*() {
        const gate = yield* Deferred.make<void>()
        const run = yield* runSpec(makeSpec(gate))
        const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, "t").result).cause))
        yield* Deferred.succeed(gate, undefined)
        assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 25ms exceeded")
      })
    }

    yield* Test.test({
      label: "timeouts are measured on the live clock under a TestClock too",
      layer: TestServices.live
    })(
      function*() {
        let clockInside = -1
        const start = yield* Clock.currentTimeMillis

        const run = yield* runSpec(
          Test.test({ label: "t", timeout: "25 millis" })(function*() {
            clockInside = yield* Clock.currentTimeMillis
            yield* Effect.sleep("1 hour")
          })
        )

        const elapsed = (yield* Clock.currentTimeMillis) - start
        const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, "t").result).cause))
        assert.strictEqual(clockInside, 0)
        assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 25ms exceeded")
        assert.isAtLeast(elapsed, 15)
        assert.isBelow(elapsed, 500)
      }
    )
  })

  yield* Test.suite("suite setup and cleanup")(function*() {
    const setupRows: ReadonlyArray<
      readonly [string, (note: (text: string) => Effect.Effect<void>) => Test.Spec<never>, "tests" | "suite"]
    > = [
      [
        "a shared layer",
        (note) =>
          Test.suite({ label: "s", timeout: "25 millis", shared: Layer.effect(Resource, Effect.never) })([
            Test.test("a")(note("a")),
            Test.test("b")(note("b"))
          ]),
        "tests"
      ],
      [
        "a beforeAll hook",
        (note) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.beforeAll(Effect.never),
            Test.test("a")(note("a")),
            Test.test("b")(note("b"))
          ]),
        "tests"
      ],
      [
        "a dynamic maker",
        () => Test.dynamic({ label: "d", timeout: "25 millis" })(Effect.never),
        "suite"
      ]
    ]

    for (const [where, makeSpec, mode] of setupRows) {
      yield* Test.test(`setup timeout fails with … exceeded while setting up when ${where} hangs`)(function*() {
        const { note, notes } = makeNotes()
        const run = yield* runSpec(makeSpec(note))
        assert.deepStrictEqual(notes, [])

        if (mode === "tests") {
          assert.deepStrictEqual(outcomes(run), { "s › a": "Failed", "s › b": "Failed" })
          for (const label of ["a", "b"]) {
            const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, label).result).cause))
            assert.strictEqual(
              Cause.isTimeoutError(error) ? error.message : undefined,
              "Timeout of 25ms exceeded while setting up"
            )
          }
        } else {
          const error = Option.getOrUndefined(Cause.findErrorOption(suiteOf(run, "SuiteFailed", "").cause))
          assert.strictEqual(
            Cause.isTimeoutError(error) ? error.message : undefined,
            "Timeout of 25ms exceeded while setting up"
          )
        }
      })
    }

    const teardownRows: ReadonlyArray<readonly [string, (gate: Deferred.Deferred<void>) => Test.Spec<never>]> = [
      [
        "an afterAll hook",
        (gate) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.afterAll(Deferred.await(gate)),
            Test.test("t")(Effect.void)
          ])
      ],
      [
        "the release of a shared layer",
        (gate) =>
          Test.suite({
            label: "s",
            timeout: "25 millis",
            shared: Layer.effect(
              Resource,
              Effect.acquireRelease(Effect.succeed({ name: "s" }), () => Deferred.await(gate))
            )
          })([Test.test("t")(Effect.void)])
      ],
      [
        "the release of what beforeAll acquired",
        (gate) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.beforeAll(Effect.addFinalizer(() => Deferred.await(gate))),
            Test.test("t")(Effect.void)
          ])
      ],
      [
        "a dynamic suite's release",
        (gate) =>
          Test.dynamic({ label: "d", timeout: "25 millis" })(function*() {
            yield* Effect.addFinalizer(() => Deferred.await(gate))
            return Test.test("t")(Effect.void)
          })
      ]
    ]

    for (const [where, makeSpec] of teardownRows) {
      yield* Test.test(`cleanup timeout fails the suite with … exceeded while cleaning up when ${where} hangs`)(
        function*() {
          const gate = yield* Deferred.make<void>()
          const run = yield* runSpec(makeSpec(gate))
          yield* Deferred.succeed(gate, undefined)

          assert.strictEqual(testOf(run, "t").result._tag, "Succeeded")
          assert.strictEqual(run.summary.failed, 1)
          const error = Option.getOrUndefined(Cause.findErrorOption(suiteOf(run, "SuiteFailed", "").cause))
          assert.strictEqual(
            Cause.isTimeoutError(error) ? error.message : undefined,
            "Timeout of 25ms exceeded while cleaning up"
          )
        }
      )
    }
  })

  yield* Test.suite("inheritance and non-blocking")(function*() {
    yield* Test.test("a suite's timeout is its tests' unless something nearer sets one")(function*() {
      const slowShared = Layer.effect(
        Resource,
        Effect.as(Effect.sleep("40 millis"), { name: "shared" })
      )

      const spec = Test.suite({ label: "outer", timeout: "200 millis", shared: slowShared })([
        Test.test({ label: "inherits", layer: TestServices.live })(Effect.sleep("40 millis")),
        Test.suite({ label: "fast", timeout: "20 millis" })([
          Test.test("short")(Effect.never)
        ])
      ])

      const run = yield* runSpec(spec)
      assert.deepStrictEqual(outcomes(run), {
        "outer › inherits": "Succeeded",
        "outer › fast › short": "Failed"
      })
      const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, "short").result).cause))
      assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 20ms exceeded")
    })

    const nonBlockingRows: ReadonlyArray<readonly [string, (gate: Deferred.Deferred<void>) => Test.Spec<never>]> = [
      [
        "a body that cannot be interrupted",
        (gate) =>
          Test.suite("s")([
            Test.test({ label: "stuck", timeout: "25 millis" })(Effect.uninterruptible(Deferred.await(gate))),
            Test.test("after")(Effect.void)
          ])
      ],
      [
        "a test layer release that hangs",
        (gate) =>
          Test.suite("s")([
            Test.test({
              label: "stuck",
              timeout: "25 millis",
              layer: Layer.effect(
                Resource,
                Effect.acquireRelease(Effect.succeed({ name: "r" }), () => Deferred.await(gate))
              )
            })(Effect.void),
            Test.test("after")(Effect.void)
          ])
      ],
      [
        "a suite cleanup release that hangs",
        (gate) =>
          Test.suite("root")([
            Test.suite({
              label: "stuck",
              timeout: "25 millis",
              shared: Layer.effect(
                Resource,
                Effect.acquireRelease(Effect.succeed({ name: "r" }), () => Deferred.await(gate))
              )
            })([Test.test("first")(Effect.void)]),
            Test.test("after")(Effect.void)
          ])
      ]
    ]

    for (const [what, makeSpec] of nonBlockingRows) {
      yield* Test.test({ label: `a timeout moves on without waiting for ${what}`, layer: TestServices.live })(
        function*() {
          const gate = yield* Deferred.make<void>()
          const start = yield* Clock.currentTimeMillis
          const run = yield* runSpec(makeSpec(gate))
          const elapsed = (yield* Clock.currentTimeMillis) - start
          const gateDoneBeforeFinish = yield* Deferred.isDone(gate)
          yield* Deferred.succeed(gate, undefined)

          assert.isFalse(gateDoneBeforeFinish)
          assert.isBelow(elapsed, 500)
          assert.strictEqual(testOf(run, "after").result._tag, "Succeeded")
        }
      )
    }

    yield* Test.test("a nearer shorter timeout wins over the suite's and the run's")(function*() {
      const spec = Test.suite({ label: "outer", timeout: "200 millis" })([
        Test.suite({ label: "inner", timeout: "100 millis" })([
          Test.test({ label: "t", timeout: "25 millis" })(Effect.never)
        ])
      ])

      const run = yield* runSpec(spec, { settings: { timeout: Duration.millis(500) } })
      const error = Option.getOrUndefined(Cause.findErrorOption(failureOf(testOf(run, "t").result).cause))
      assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 25ms exceeded")
    })

    yield* Test.test("a nearer longer timeout wins over a shorter suite and run timeout")(function*() {
      const spec = Test.suite({ label: "outer", timeout: "20 millis" })([
        Test.test({ label: "t", timeout: "200 millis", layer: TestServices.live })(Effect.sleep("40 millis"))
      ])

      const run = yield* runSpec(spec, { settings: { timeout: Duration.millis(15) } })
      assert.deepStrictEqual(outcomes(run), { "outer › t": "Succeeded" })
    })
  })
})
