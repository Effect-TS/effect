import { Cause, Clock, Context, Deferred, Duration, Effect, Fiber, Layer, Option } from "effect"
import { Assert, Test, TestClock, TestFailure, TestServices, TestSettings } from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { failureOf, makeNotes, outcomes } from "./support.ts"

const assertTimeout = (error: unknown, phase: TestFailure.TimeoutPhase, message: string): void => {
  Assert.instanceOf(error, TestFailure.TimeoutError)
  Assert.strictEquals(error.phase, phase)
  Assert.strictEquals(error.message, error.unsettled ? message + " (work still running after interruption)" : message)
}

class Resource extends Context.Service<Resource, { readonly name: string }>()("Resource") {}

export default Test.root("Timeouts")(function*() {
  yield* Test.suite("default")(function*() {
    yield* Test.test("a test without a timeout of its own has 30 seconds")(function*() {
      let observedTimeout: Duration.Duration | undefined

      const report = yield* Test.run(
        Test.test("t")(function*() {
          observedTimeout = (yield* TestSettings.CurrentSettings).timeout
        })
      )
      Assert.equals(outcomes(report), { t: "Succeeded" })
      Assert.equals(observedTimeout, Duration.seconds(30))
    })

    yield* Test.test({ label: "an infinite timeout bounds nothing", layer: TestServices.live })(function*() {
      let observedTimeout: Duration.Duration | undefined

      const shared = Layer.effect(
        Resource,
        Effect.as(Effect.sleep("25 millis"), { name: "ok" })
      )

      const spec = Test.suite({ label: "s", shared, timeout: Duration.infinity })([
        Test.afterAll(Effect.sleep("25 millis")),
        Test.test({ label: "t", layer: TestServices.live })(function*() {
          observedTimeout = (yield* TestSettings.CurrentSettings).timeout
          yield* Effect.sleep("25 millis")
        })
      ])

      const report = yield* Test.run(spec)
      Assert.equals(outcomes(report), { "s › t": "Succeeded" })
      Assert.isFalse(Duration.isFinite(Assert.present(observedTimeout)))
    })

    yield* Test.test("a run can lift the default timeout for its tests with an infinite one")(function*() {
      let observedTimeout: Duration.Duration | undefined

      const report = yield* Test.run(
        Test.test("t")(function*() {
          observedTimeout = (yield* TestSettings.CurrentSettings).timeout
        }),
        { settings: { timeout: Duration.infinity } }
      )
      Assert.equals(outcomes(report), { t: "Succeeded" })
      Assert.isFalse(Duration.isFinite(Assert.present(observedTimeout)))
    })
  })

  yield* Test.suite("test runs")(function*() {
    yield* Test.test("a deadline preserves a yielding body's failure and waits for its scope")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.test("t")(function*() {
          yield* Effect.addFinalizer(() => Effect.andThen(Effect.yieldNow, note("released")))
          yield* Effect.yieldNow
          return yield* Effect.fail("body failed")
        })
      )
      Assert.equals(notes, ["released"])
      const error = Cause.findError(failureOf(TestReport.test(report, ["t"])?.result).cause)
      Assert.isSuccess(error)
      Assert.strictEquals(error.success, "body failed")
    })

    yield* Test.test("deadlines beyond the host timer limit do not expire after one millisecond")(function*() {
      const report = yield* Test.run(
        Test.test({ label: "long", timeout: Duration.millis(2 ** 31) })(TestClock.withLive(Effect.sleep("20 millis")))
      )
      Assert.equals(outcomes(report), { long: "Succeeded" })
    })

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
        const found = Cause.findError(failureOf(TestReport.test(report, labels)?.result).cause)
        Assert.isSuccess(found)
        const error = found.success
        assertTimeout(error, "test", "Timeout of 25ms exceeded")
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
      const found = Cause.findError(failureOf(TestReport.test(report, ["s", "t"])?.result).cause)
      Assert.isSuccess(found)
      const error = found.success
      assertTimeout(error, "test", "Timeout of 45ms exceeded")
    })

    yield* Test.test("afterEach gets as long again as the run")(function*() {
      const { note, notes } = makeNotes()
      // each within the timeout with room to spare, as other tests run at
      // once, and both together beyond it
      const spec = Test.suite({ label: "s", timeout: "150 millis" })([
        Test.afterEach(Effect.andThen(Effect.sleep("90 millis"), note("after"))),
        Test.test({ label: "passes", layer: TestServices.live })(
          Effect.andThen(Effect.sleep("90 millis"), note("body"))
        )
      ])

      const report = yield* Test.run(spec)
      Assert.equals(outcomes(report), { "s › passes": "Succeeded" })
      Assert.equals(notes, ["body", "after"])
    })

    yield* Test.test("afterEach still gets a full timeout after a timed-out body")(function*() {
      const { note, notes } = makeNotes()
      // the hook's 10 ms on the live clock, well within the timeout: it has to
      // be done in time with other tests running at once
      const spec = Test.suite({ label: "s", timeout: "100 millis" })([
        Test.afterEach(Effect.andThen(Effect.sleep("10 millis"), note("after"))),
        Test.test("times out")(Effect.never)
      ])

      const report = yield* Test.run(spec)
      Assert.equals(outcomes(report), { "s › times out": "Failed" })
      Assert.equals(notes, ["after"])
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
      yield* Test.test(`a run fails with … exceeded while cleaning up when ${where} hangs`)(function*() {
        const gate = yield* Deferred.make<void>()
        const report = yield* Test.run(makeSpec(gate))
        const found = Cause.findError(failureOf(TestReport.test(report, ["s", "t"])?.result).cause)
        Assert.isSuccess(found)
        const error = found.success
        yield* Deferred.succeed(gate, undefined)
        assertTimeout(error, "cleanup", "Timeout of 25ms exceeded while cleaning up")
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
        const found = Cause.findError(failureOf(TestReport.test(report, ["t"])?.result).cause)
        Assert.isSuccess(found)
        const error = found.success
        Assert.strictEquals(clockInside, 0)
        assertTimeout(error, "test", "Timeout of 25ms exceeded")
        Assert.greaterThanOrEqualTo(elapsed, 15)
        Assert.lessThan(elapsed, 500)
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
        Assert.equals(notes, [])

        Assert.equals(outcomes(report), { "s › a": "Failed", "s › b": "Failed" })
        for (const label of ["a", "b"]) {
          const found = Cause.findError(failureOf(TestReport.test(report, ["s", label])?.result).cause)
          Assert.isSuccess(found)
          const error = found.success
          assertTimeout(error, "setup", "Timeout of 25ms exceeded while setting up")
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

          Assert.strictEquals(TestReport.test(report, ["s", "t"])?.result?._tag, "Succeeded")
          Assert.strictEquals(TestReport.summarize(report).failed, 1)
          const failure = Assert.present(TestReport.suite(report, ["s"])?.failure)
          const found = Cause.findError(failure)
          Assert.isSuccess(found)
          const error = found.success
          assertTimeout(error, "cleanup", "Timeout of 25ms exceeded while cleaning up")
        }
      )
    }
  })

  yield* Test.suite("a hook's own timeout")(function*() {
    yield* Test.test("bounds the hook alone, and fails as the phase it runs in")(function*() {
      const rows = [
        [
          "beforeEach",
          ["s", "t"],
          "test",
          "Timeout of 20ms exceeded",
          Test.beforeEach(Effect.never, { timeout: "20 millis" })
        ],
        [
          "afterEach",
          ["s", "t"],
          "cleanup",
          "Timeout of 20ms exceeded while cleaning up",
          Test.afterEach(Effect.never, { timeout: "20 millis" })
        ],
        [
          "beforeAll",
          ["s", "t"],
          "setup",
          "Timeout of 20ms exceeded while setting up",
          Test.beforeAll(Effect.never, { timeout: "20 millis" })
        ]
      ] as const
      for (const [_, labels, phase, message, hook] of rows) {
        // the suite's own timeout is long: only the hook's ends the wait
        const report = yield* Test.run(
          Test.suite({ label: "s", timeout: "1 minute" })([hook, Test.test("t")(Effect.void)])
        )
        const found = Cause.findError(failureOf(TestReport.test(report, labels)?.result).cause)
        Assert.isSuccess(found)
        assertTimeout(found.success, phase, message)
      }

      const afterAll = yield* Test.run(
        Test.suite({ label: "s", timeout: "1 minute" })([
          Test.afterAll(Effect.never, { timeout: "20 millis" }),
          Test.test("t")(Effect.void)
        ])
      )
      const suiteFailed = afterAll.events.find((event) => event._tag === "SuiteFailed")
      Assert.hasTag(suiteFailed, "SuiteFailed")
      const error = Cause.findError(suiteFailed.cause)
      Assert.isSuccess(error)
      assertTimeout(error.success, "cleanup", "Timeout of 20ms exceeded while cleaning up")
    })

    yield* Test.test("is added to the timeout of the run or the suite, so the rest keeps its time")(function*() {
      const { note, notes } = makeNotes()
      // Each hook alone outlasts the base budget. Its own deadline gives it
      // room to finish even if another worker delays the live timer.
      const report = yield* Test.run(
        Test.suite({ label: "s", timeout: "50 millis" })([
          Test.beforeEach(Effect.andThen(Effect.sleep("100 millis"), note("hook")), { timeout: "5 seconds" }),
          Test.afterAll(Effect.andThen(Effect.sleep("100 millis"), note("afterAll")), { timeout: "5 seconds" }),
          Test.test("t")(note("body"))
        ])
      )
      Assert.equals(outcomes(report), { "s › t": "Succeeded" })
      Assert.equals(notes, ["hook", "body", "afterAll"])
      Assert.strictEquals(report.events.filter((event) => event._tag === "SuiteFailed").length, 0)
    })

    yield* Test.test("reports the base budget plus each explicit hook timeout when the body stalls")(function*() {
      const report = yield* Test.run(
        Test.suite({ label: "s", timeout: "50 millis" })([
          Test.beforeEach(Effect.void, { timeout: "30 millis" }),
          Test.beforeEach(Effect.void),
          Test.aroundEach(Effect.void, Effect.void, { timeout: "40 millis" }),
          Test.test("t")(Effect.never)
        ])
      )
      const found = Cause.findError(failureOf(TestReport.test(report, ["s", "t"])?.result).cause)
      Assert.isSuccess(found)
      assertTimeout(found.success, "test", "Timeout of 120ms exceeded")
    })

    for (
      const [phase, hook, stalled, message] of [
        ["test", Test.afterEach, undefined, "Timeout of 50ms exceeded"],
        ["setup", Test.afterAll, Test.beforeAll, "Timeout of 50ms exceeded while setting up"],
        ["cleanup", Test.beforeEach, Test.afterEach, "Timeout of 50ms exceeded while cleaning up"],
        ["cleanup", Test.beforeAll, Test.afterAll, "Timeout of 50ms exceeded while cleaning up"]
      ] as const
    ) {
      yield* Test.test(`a one-sided hook does not extend ${phase} (${hook.name})`)(function*() {
        const report = yield* Test.run(
          Test.suite({ label: "s", timeout: "50 millis" })([
            hook(Effect.void, { timeout: "100 millis" }),
            ...(stalled === undefined ? [] : [stalled(Effect.never)]),
            Test.test("t")(stalled === undefined ? Effect.never : Effect.void)
          ])
        )
        const cause = stalled === Test.afterAll
          ? Assert.present(report.events.find((event) => event._tag === "SuiteFailed")).cause
          : failureOf(TestReport.test(report, ["s", "t"])?.result).cause
        const found = Cause.findError(cause)
        Assert.isSuccess(found)
        assertTimeout(found.success, phase, message)
      })
    }

    yield* Test.test("takes a Duration.Input and keeps it on the hook")(function*() {
      Assert.equals(Test.afterAll(Effect.void, { timeout: "1 minute" }).timeout, Duration.minutes(1))
      Assert.isUndefined(Test.beforeEach(Effect.void).timeout)
      Assert.equals(Test.aroundEach(Effect.void, Effect.void, { timeout: 5 }).timeout, Duration.millis(5))
    })
  })

  yield* Test.suite("inheritance and non-blocking")(function*() {
    const interruptedRows: ReadonlyArray<
      readonly [string, (started: Deferred.Deferred<void>) => Test.Spec<never>]
    > = [
      [
        "a test",
        (started) =>
          Test.test({ label: "hangs", timeout: "30 seconds" })(
            Effect.andThen(Deferred.succeed(started, undefined), Effect.never)
          )
      ],
      [
        "a suite's setup",
        (started) =>
          Test.suite({ label: "s", timeout: "30 seconds" })([
            Test.beforeAll(Effect.andThen(Deferred.succeed(started, undefined), Effect.never)),
            Test.test("t")(Effect.void)
          ])
      ]
    ]

    for (const [name, makeSpec] of interruptedRows) {
      yield* Test.test(`interrupting a run stops ${name} waiting for its timeout at once`)(function*() {
        const started = yield* Deferred.make<void>()
        const fiber = yield* Effect.forkChild(TestExecutor.run(makeSpec(started)))
        yield* Deferred.await(started)
        const before = Date.now()
        yield* Fiber.interrupt(fiber)
        Assert.lessThan(Date.now() - before, 5_000)
      })
    }

    yield* Test.test({ label: "cancellation bounds a stuck body even without a deadline", layer: TestServices.live })(
      function*() {
        const started = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()
        const spec = Test.test({ label: "blocked", timeout: Duration.infinity })(
          Effect.uninterruptible(Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(gate)))
        )
        const fiber = yield* Effect.forkChild(TestExecutor.run(spec))
        yield* Deferred.await(started)
        fiber.interruptUnsafe()
        const result = yield* Fiber.await(fiber).pipe(
          Effect.timeoutOption("1 second"),
          Effect.ensuring(Deferred.succeed(gate, undefined))
        )
        Assert.isTrue(Option.isSome(result))
      }
    )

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
      Assert.equals(outcomes(report), {
        "outer › inherits": "Succeeded",
        "outer › fast › short": "Failed"
      })
      const found = Cause.findError(failureOf(TestReport.test(report, ["outer", "fast", "short"])?.result).cause)
      Assert.isSuccess(found)
      const error = found.success
      assertTimeout(error, "test", "Timeout of 20ms exceeded")
    })

    yield* Test.test("a cooperative timeout finishes interruption before retrying")(function*() {
      const events: Array<string> = []
      const spec = Test.test({ label: "t", retries: 1, timeout: "30 millis", layer: TestServices.live })(function*() {
        events.push("start")
        if (events.length === 1) {
          yield* Effect.never.pipe(Effect.ensuring(Effect.andThen(
            Effect.yieldNow,
            Effect.sync(() => {
              events.push("closed")
            })
          )))
        }
      })
      const report = yield* Test.run(spec)
      Assert.equals(events, ["start", "closed", "start"])
      Assert.equals(outcomes(report), { t: "Succeeded" })
    })

    yield* Test.test("expected failure only inverts the body")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test({ label: "setup", failing: true, layer: Layer.effectDiscard(Effect.fail("broken")) })(Effect.void),
          Test.test({ label: "cleanup", failing: true })(Effect.addFinalizer(() => Effect.die("broken"))),
          Test.test({ label: "both", failing: true })(Effect.andThen(
            Effect.addFinalizer(() => Effect.die("cleanup failed")),
            Effect.fail("body failed")
          )),
          Test.test({ label: "body", failing: true })(Effect.fail("expected"))
        ])
      )
      Assert.equals(outcomes(report), {
        "s › setup": "Failed",
        "s › cleanup": "Failed",
        "s › both": "Failed",
        "s › body": "Succeeded"
      })
      const both = Cause.pretty(failureOf(TestReport.tests(report)[2].result).cause)
      Assert.includes(both, "body failed")
      Assert.includes(both, "cleanup failed")
    })

    yield* Test.test("equal body and release defects remain separate for expected failures")(function*() {
      const same = Effect.die("same")
      const exits: Array<string> = []
      const release = Effect.addFinalizer((exit) => {
        exits.push(exit._tag)
        return same
      })
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test({ label: "scope", failing: true })(Effect.andThen(release, same)),
          Test.test({ label: "layer", failing: true, layer: Layer.effectDiscard(release) })(same),
          Test.suite("hooks")([
            Test.afterEach(same),
            Test.test({ label: "hook", failing: true })(same)
          ]),
          Test.test({ label: "alone", failing: true })(same)
        ])
      )
      Assert.equals(exits, ["Failure", "Failure"])
      Assert.equals(outcomes(report), {
        "s › scope": "Failed",
        "s › layer": "Failed",
        "s › hooks › hook": "Failed",
        "s › alone": "Succeeded"
      })
      for (const test of TestReport.tests(report).slice(0, 3)) {
        const { cause } = failureOf(test.result)
        Assert.strictEquals(cause.reasons.length, 2)
      }
    })

    for (const trackFibers of [true, false]) {
      yield* Test.test(`a timed-out expected failure keeps cleanup defects (trackFibers=${trackFibers})`)(function*() {
        const spec = Test.test({ label: "t", timeout: "25 millis", failing: true })(function*() {
          yield* Effect.addFinalizer(() => Effect.die("scope release"))
          yield* Effect.ensuring(Effect.never, Effect.die("body release"))
        })
        const report = yield* Test.run(spec, { trackFibers })
        const cause = failureOf(TestReport.test(report, ["t"])?.result).cause
        Assert.includes(Cause.pretty(cause), "Timeout of 25ms exceeded")
        Assert.includes(Cause.pretty(cause), "scope release")
        Assert.includes(Cause.pretty(cause), "body release")
      })
    }

    for (const failing of [true, false]) {
      yield* Test.test(`a pending Test.fn promise prevents retries and admission (failing=${failing})`)(function*() {
        const gate = Promise.withResolvers<void>()
        let calls = 0
        const report = yield* Test.run(Test.root([
          Test.fn({ label: "promise", timeout: 25, retries: 1, failing })(async () => {
            if (++calls === 1) await gate.promise
          }),
          Test.test("later")(Effect.void)
        ])).pipe(Effect.ensuring(Effect.sync(() => gate.resolve())))
        const [first, later] = TestReport.tests(report)
        const error = Cause.squash(failureOf(first.result).cause)
        Assert.instanceOf(error, TestFailure.TimeoutError)
        Assert.isTrue(error.unsettled === true)
        Assert.strictEquals(calls, 1)
        Assert.strictEquals(later.status, "skipped")
      })
    }

    yield* Test.test("a promise settling during grace allows a retry after settlement")(function*() {
      const notes: Array<string> = []
      const report = yield* Test.run(
        Test.fn({ label: "promise", timeout: 25, retries: 1 })(async () => {
          notes.push("start")
          if (notes.length === 1) await new Promise<void>((resolve) => setTimeout(resolve, 35))
          notes.push("end")
        })
      )
      Assert.equals(notes, ["start", "end", "start", "end"])
      Assert.strictEquals(TestReport.tests(report)[0].status, "passed")
    })

    const nonBlockingRows: ReadonlyArray<readonly [string, (gate: Deferred.Deferred<void>) => Test.Spec<never>]> = [
      [
        "a body that cannot be interrupted",
        (gate) =>
          Test.suite("s")([
            Test.test({ label: "stuck", timeout: "25 millis", retries: 1 })(
              Effect.uninterruptible(Deferred.await(gate))
            ),
            Test.test("after")(Effect.void)
          ])
      ],
      [
        "a hook finalizer still running after an afterEach timeout",
        (gate) =>
          Test.suite({ label: "s", timeout: "25 millis" })([
            Test.beforeEach(Effect.addFinalizer(() => Deferred.await(gate))),
            Test.afterEach(Effect.never),
            Test.test({ label: "stuck", retries: 1 })(Effect.void),
            Test.test("after")(Effect.void)
          ])
      ],
      [
        "a shared finalizer still running after an afterAll timeout",
        (gate) =>
          Test.suite("outer")([
            Test.suite({ label: "s", timeout: "25 millis" })([
              Test.beforeAll(Effect.addFinalizer(() => Deferred.await(gate))),
              Test.afterAll(Effect.never),
              Test.test("first")(Effect.void)
            ]),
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
          // A successful return with the gate still closed proves progress.
          // Release it even if the outer test is interrupted.
          const report = yield* Test.run(makeSpec(gate)).pipe(
            Effect.tap(() => Effect.map(Deferred.isDone(gate), Assert.isFalse)),
            Effect.ensuring(Deferred.succeed(gate, undefined))
          )
          const failures = TestReport.summarize(report).failures
          Assert.strictEquals(failures.length, 1)
          const failure = failures[0]
          if (failure._tag === "File") return Assert.fail("expected a test or suite timeout")
          const cause = failure._tag === "Suite"
            ? Assert.present(failure.suite.failure)
            : failureOf(failure.test.result).cause
          const found = Cause.findError(cause)
          Assert.isSuccess(found)
          Assert.instanceOf(found.success, TestFailure.TimeoutError)
          Assert.equals(found.success.timeout, Duration.millis(25))
          Assert.isTrue(found.success.unsettled === true)
          // the test after the stuck one: `s › after` or `root › after`
          const after = TestReport.tests(report).find((test) => test.labels[test.labels.length - 1] === "after")
          Assert.strictEquals(after?.status, "skipped")
          Assert.strictEquals(TestReport.tests(report)[0].attempts.length, 0)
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
      const found = Cause.findError(failureOf(TestReport.test(report, ["outer", "inner", "t"])?.result).cause)
      Assert.isSuccess(found)
      const error = found.success
      assertTimeout(error, "test", "Timeout of 25ms exceeded")
    })

    yield* Test.test("a nearer longer timeout wins over a shorter suite and run timeout")(function*() {
      const spec = Test.suite({ label: "outer", timeout: "20 millis" })([
        Test.test({ label: "t", timeout: "200 millis", layer: TestServices.live })(Effect.sleep("40 millis"))
      ])

      const report = yield* Test.run(spec, { settings: { timeout: Duration.millis(15) } })
      Assert.equals(outcomes(report), { "outer › t": "Succeeded" })
    })
  })
})
