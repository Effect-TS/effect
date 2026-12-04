import { assert } from "@effect/vitest"
import { Cause, Clock, Context, Deferred, Duration, Effect, Layer, Option } from "effect"
import { Test, TestClock, TestReport, TestServices, TestSettings } from "effect/testing"
import { failureOf, makeNotes, outcomes } from "./support.ts"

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

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), { "s › t": "Succeeded" })
      assert.isDefined(observedTimeout)
      assert.isFalse(Duration.isFinite(observedTimeout!))
    })
  })

  yield* Test.suite("test runs")(function*() {
    const hangLayer = Layer.effect(Resource, Effect.never)

    const rows: ReadonlyArray<readonly [string, ReadonlyArray<string>, Test.Spec<never>]> = [
      [
        "beforeEach",
        ["s", "t"],
        Test.suite({ label: "s", timeout: "25 millis" })([
          Test.beforeEach(Effect.never),
          Test.test("t")(Effect.void)
        ])
      ],
      [
        "a suite's layer",
        ["s", "t"],
        Test.suite({ label: "s", timeout: "25 millis", layer: hangLayer })([
          Test.test("t")(Effect.void)
        ])
      ],
      [
        "the test's layer",
        ["t"],
        Test.test({ label: "t", timeout: "25 millis", layer: hangLayer })(Effect.void)
      ],
      [
        "the body",
        ["t"],
        Test.test({ label: "t", timeout: "25 millis" })(Effect.never)
      ]
    ]

    for (const [where, labels, spec] of rows) {
      yield* Test.test(`a run's timeout fails with Timeout of … exceeded when time goes in ${where}`)(function*() {
        const report = yield* Test.run(spec)
        const error = Option.getOrUndefined(
          Cause.findErrorOption(failureOf(TestReport.test(report, labels)?.result).cause)
        )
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

      const report = yield* Test.run(spec)
      const error = Option.getOrUndefined(
        Cause.findErrorOption(failureOf(TestReport.test(report, ["s", "t"])?.result).cause)
      )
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

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), { "s › passes": "Succeeded" })
      assert.deepStrictEqual(notes, ["body", "after"])
    })

    yield* Test.test("afterEach still gets a full timeout after a timed-out body")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite({ label: "s", timeout: "25 millis" })([
        Test.afterEach(Effect.andThen(Effect.sleep("10 millis"), note("after"))),
        Test.test("times out")(Effect.never)
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), { "s › times out": "Failed" })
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
        const report = yield* Test.run(makeSpec(gate))
        const error = Option.getOrUndefined(
          Cause.findErrorOption(failureOf(TestReport.test(report, ["s", "t"])?.result).cause)
        )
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

        const report = yield* Test.run(
          Test.test({ label: "t", timeout: "25 millis" })(function*() {
            clockInside = yield* Clock.currentTimeMillis
            yield* Effect.sleep("1 hour")
          })
        )

        const elapsed = (yield* Clock.currentTimeMillis) - start
        const error = Option.getOrUndefined(
          Cause.findErrorOption(failureOf(TestReport.test(report, ["t"])?.result).cause)
        )
        assert.strictEqual(clockInside, 0)
        assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 25ms exceeded")
        assert.isAtLeast(elapsed, 15)
        assert.isBelow(elapsed, 500)
      }
    )
  })

  yield* Test.suite("suite setup and cleanup")(function*() {
    // what makes a dynamic spec times out as Dynamic.etest.ts shows
    const setupRows: ReadonlyArray<
      readonly [string, (note: (text: string) => Effect.Effect<void>) => Test.Spec<never>]
    > = [
      [
        "a shared layer",
        (note) =>
          Test.suite({ label: "s", timeout: "25 millis", shared: Layer.effect(Resource, Effect.never) })([
            Test.test("a")(note("a")),
            Test.test("b")(note("b"))
          ])
      ],
      [
        "a beforeAll hook",
        (note) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.beforeAll(Effect.never),
            Test.test("a")(note("a")),
            Test.test("b")(note("b"))
          ])
      ]
    ]

    for (const [where, makeSpec] of setupRows) {
      yield* Test.test(`setup timeout fails with … exceeded while setting up when ${where} hangs`)(function*() {
        const { note, notes } = makeNotes()
        const report = yield* Test.run(makeSpec(note))
        assert.deepStrictEqual(notes, [])

        assert.deepStrictEqual(outcomes(report), { "s › a": "Failed", "s › b": "Failed" })
        for (const label of ["a", "b"]) {
          const error = Option.getOrUndefined(
            Cause.findErrorOption(failureOf(TestReport.test(report, ["s", label])?.result).cause)
          )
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
      ]
    ]

    for (const [where, makeSpec] of teardownRows) {
      yield* Test.test(`cleanup timeout fails the suite with … exceeded while cleaning up when ${where} hangs`)(
        function*() {
          const gate = yield* Deferred.make<void>()
          const report = yield* Test.run(makeSpec(gate))
          yield* Deferred.succeed(gate, undefined)

          assert.strictEqual(TestReport.test(report, ["s", "t"])?.result?._tag, "Succeeded")
          assert.strictEqual(report.summary.failed, 1)
          const failure = TestReport.suite(report, ["s"])?.failure
          assert.isDefined(failure)
          const error = Option.getOrUndefined(Cause.findErrorOption(failure))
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

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), {
        "outer › inherits": "Succeeded",
        "outer › fast › short": "Failed"
      })
      const error = Option.getOrUndefined(
        Cause.findErrorOption(failureOf(TestReport.test(report, ["outer", "fast", "short"])?.result).cause)
      )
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
          const report = yield* Test.run(makeSpec(gate))
          const elapsed = (yield* Clock.currentTimeMillis) - start
          const gateDoneBeforeFinish = yield* Deferred.isDone(gate)
          yield* Deferred.succeed(gate, undefined)

          assert.isFalse(gateDoneBeforeFinish)
          assert.isBelow(elapsed, 500)
          // the test after the stuck one: `s › after` or `root › after`
          assert.strictEqual(TestReport.test(report, "1")?.result?._tag, "Succeeded")
        }
      )
    }

    yield* Test.test("a nearer shorter timeout wins over the suite's and the run's")(function*() {
      const spec = Test.suite({ label: "outer", timeout: "200 millis" })([
        Test.suite({ label: "inner", timeout: "100 millis" })([
          Test.test({ label: "t", timeout: "25 millis" })(Effect.never)
        ])
      ])

      const report = yield* Test.run(spec, { settings: { timeout: Duration.millis(500) } })
      const error = Option.getOrUndefined(
        Cause.findErrorOption(failureOf(TestReport.test(report, ["outer", "inner", "t"])?.result).cause)
      )
      assert.strictEqual(Cause.isTimeoutError(error) ? error.message : undefined, "Timeout of 25ms exceeded")
    })

    yield* Test.test("a nearer longer timeout wins over a shorter suite and run timeout")(function*() {
      const spec = Test.suite({ label: "outer", timeout: "20 millis" })([
        Test.test({ label: "t", timeout: "200 millis", layer: TestServices.live })(Effect.sleep("40 millis"))
      ])

      const report = yield* Test.run(spec, { settings: { timeout: Duration.millis(15) } })
      assert.deepStrictEqual(outcomes(report), { "outer › t": "Succeeded" })
    })
  })
})
