import { Cause, Data, Duration, Effect, Fiber, Layer, Metric, Option, Queue, Schema, Tracer } from "effect"
import type { OtlpResource, OtlpTracer } from "effect/observability"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation, TestClock, TestLogger, TestServices } from "effect/testing"
import { TestEvent, TestReport, TestTelemetry } from "effect/testing/runner"
import { failureOf, withMicrotaskScheduler } from "./support.ts"

const attrMap = (attributes: ReadonlyArray<OtlpResource.KeyValue> | undefined): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  if (attributes === undefined) return out
  for (const kv of attributes) {
    out[kv.key] = kv.value.stringValue ?? kv.value.boolValue ?? kv.value.intValue ?? kv.value.doubleValue
  }
  return out
}

const makeSpan = (
  name: string,
  startMs: number,
  endMs: number,
  options?: {
    readonly traceId?: string
    readonly spanId?: string
    readonly parentSpanId?: string
    readonly statusCode?: 0 | 1 | 2
    readonly timedOut?: boolean
    readonly interrupted?: boolean
  }
): OtlpTracer.OtlpSpan => ({
  traceId: options?.traceId ?? "00000000000000000000000000000001",
  spanId: options?.spanId ?? name,
  parentSpanId: options?.parentSpanId,
  name,
  kind: 1,
  startTimeUnixNano: String(BigInt(startMs) * 1_000_000n),
  endTimeUnixNano: String(BigInt(endMs) * 1_000_000n),
  attributes: [
    ...(options?.timedOut ? [{ key: "effect.test.timed_out", value: { boolValue: true } }] : []),
    ...(options?.interrupted ? [{ key: "effect.fiber.interrupted", value: { boolValue: true } }] : [])
  ],
  droppedAttributesCount: 0,
  events: [],
  droppedEventsCount: 0,
  status: { code: options?.statusCode ?? 0 },
  links: [],
  droppedLinksCount: 0
})

export default Test.root("Telemetry")(function*() {
  yield* Test.suite("policy")(function*() {
    yield* Test.test("foreign assertion getters cannot replace a test failure during span export")(function*() {
      for (const telemetry of ["off", "on", "always"] as const) {
        let reads = 0
        const error = Object.assign(new Error("original"), { name: "AssertionError", expected: 2 })
        for (const key of ["actual", "cause"]) {
          Object.defineProperty(error, key, {
            enumerable: true,
            get() {
              reads++
              throw new Error("getter")
            }
          })
        }
        const report = yield* Test.run(Test.test({ label: "law", telemetry })(Effect.die(error)))
        const test = TestReport.tests(report)[0]
        const result = Assert.present(test.result)
        Assert.hasTag(result, "Failed")
        Assert.strictEquals(Cause.squash(result.cause), error)
        const broken = Effect.die(error)
        for (const child of [Test.beforeAll(broken), Test.afterAll(broken), Test.dynamic(broken)]) {
          const suite = yield* Test.run(Test.root({ telemetry })([child, Test.test("child")(Effect.void)]))
          Assert.hasTag(suite.root, "Suite")
          const cause = suite.root.failure ?? failureOf(TestReport.tests(suite)[0].result).cause
          Assert.strictEquals(Cause.squash(cause), error)
          if (telemetry !== "off") {
            Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(suite.root)).failedSpans, 0)
          }
        }
        Assert.strictEquals(reads, 0)
        if (telemetry !== "off") Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(test)).failedSpans, 0)
      }
    })

    const makeSpec = (failing: boolean) =>
      Test.suite("s")([
        Test.beforeAll(Effect.logInfo("setup-log")),
        Test.test("t")(function*() {
          yield* Effect.logInfo("body-log").pipe(Effect.withSpan("work"))
          if (failing) return yield* Effect.fail("boom")
        })
      ])

    yield* Test.test("on (default) drops telemetry for passing tests and suites, keeps it for failures")(function*() {
      const passed = yield* Test.run(makeSpec(false))
      const passedTest = Assert.present(TestReport.test(passed, ["s", "t"]))
      const passedSuite = Assert.present(TestReport.suite(passed, ["s"]))
      const jsonCodec = RpcSerialization.json.codecFor
      const serializedTest = yield* TestAnnotation.serialize(passedTest.annotations, jsonCodec)
      const serializedSuite = yield* TestAnnotation.serialize(passedSuite.annotations, jsonCodec)
      Assert.notHasProperty(serializedTest, TestTelemetry.traces.id)
      Assert.notHasProperty(serializedTest, TestTelemetry.logs.id)
      Assert.notHasProperty(serializedSuite, TestTelemetry.traces.id)
      Assert.notHasProperty(serializedSuite, TestTelemetry.logs.id)
      Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(passedTest)).spans, 0)

      const failed = yield* Test.run(makeSpec(true))
      const failedTest = Assert.present(TestReport.test(failed, ["s", "t"]))
      const failedSuite = Assert.present(TestReport.suite(failed, ["s"]))
      Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(failedTest)).spans, 0)
      Assert.equals(TestTelemetry.queryLogs(TestTelemetry.of(failedTest)).rows.map((r) => r.text), ["body-log"])
      Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(failedSuite)).spans, 0)
      Assert.equals(TestTelemetry.queryLogs(TestTelemetry.of(failedSuite)).rows.map((r) => r.text), ["setup-log"])
    })

    yield* Test.test("off leaves an enclosing run's tracer and logger in place")(function*() {
      const inner = Test.test({ label: "inner", telemetry: "off" })(
        Effect.logInfo("inner message").pipe(Effect.withSpan("inner work"))
      )
      const outer = yield* Test.run(Test.test({ label: "outer", telemetry: "always" })(Test.run(inner)))
      const telemetry = TestTelemetry.of(TestReport.tests(outer)[0])
      Assert.isTrue(TestTelemetry.topology(telemetry).rows.some((row) => row.name === "inner work"))
      Assert.isTrue(TestTelemetry.queryLogs(telemetry).rows.some((row) => row.text === "inner message"))
    })

    yield* Test.test("off captures and keeps nothing, while TestLogger.entries still works")(function*() {
      let seenEntries: ReadonlyArray<TestLogger.Entry> = []
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("fails")(function*() {
            yield* Effect.logInfo("visible-to-test-logger").pipe(Effect.withSpan("work"))
            seenEntries = yield* TestLogger.entries
            return yield* Effect.fail("boom")
          })
        ]),
        { settings: { telemetry: "off" } }
      )
      Assert.equals(seenEntries.map((e) => e.message), ["visible-to-test-logger"])
      const test = Assert.present(TestReport.test(report, ["s", "fails"]))
      const suite = Assert.present(TestReport.suite(report, ["s"]))
      Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(test)).spans, 0)
      Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(test)).logs, 0)
      Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(suite)).spans, 0)
    })

    // off on this test too, whose own body span the run below would see
    yield* Test.test({
      label: "off runs a test under no span of the runner, on under its body span",
      telemetry: "off"
    })(
      function*() {
        const hasSpan: Record<string, boolean> = {}
        for (const telemetry of ["off", "on"] as const) {
          yield* Test.run(
            Test.test("t")(function*() {
              hasSpan[telemetry] = Option.isSome(yield* Effect.option(Effect.currentSpan))
            }),
            { settings: { telemetry } }
          )
        }
        Assert.equals(hasSpan, { off: false, on: true })
      }
    )

    yield* Test.test("a discarded success still ends both spans and a release defect retains the body")(function*() {
      const seen: Array<Tracer.Span> = []
      const body = Effect.gen(function*() {
        const span = yield* Effect.currentSpan
        const parent = Option.getOrThrow(span.parent)
        Assert.hasTag(parent, "Span")
        if (parent._tag === "Span") seen.push(span, parent)
        span.attribute("body-value", 42)
      })
      const layer = Layer.effectDiscard(Effect.acquireRelease(Effect.void, () => Effect.die("release")))
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("pass")(body),
          Test.test({ label: "defect", layer })(body)
        ]),
        { settings: { telemetry: "on" } }
      )
      Assert.equals(seen.map((span) => span.status._tag), ["Ended", "Ended", "Ended", "Ended"])
      Assert.strictEquals(seen[1].attributes.get("test.case.result.status"), "pass")
      Assert.strictEquals(seen[3].attributes.get("test.case.result.status"), "fail")
      for (const span of seen) {
        span.attribute("late", true)
        Assert.isFalse(span.attributes.has("late"))
      }
      const pass = Assert.present(TestReport.test(report, ["s", "pass"]))
      const defect = Assert.present(TestReport.test(report, ["s", "defect"]))
      Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(pass)).spans, 0)
      const trace = TestTelemetry.of(defect)
      Assert.equals(TestTelemetry.topology(trace).rows.map((row) => row.name), ["defect", "body"])
      Assert.strictEquals(TestTelemetry.span(trace, 1)?.attributes["body-value"], 42)
    })

    yield* Test.test("always keeps telemetry for passing tests and suites")(function*() {
      const report = yield* Test.run(makeSpec(false), { settings: { telemetry: "always" } })
      const test = Assert.present(TestReport.test(report, ["s", "t"]))
      const suite = Assert.present(TestReport.suite(report, ["s"]))
      Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(test)).spans, 0)
      Assert.equals(TestTelemetry.queryLogs(TestTelemetry.of(test)).rows.map((r) => r.text), ["body-log"])
      Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(suite)).spans, 0)
      Assert.equals(TestTelemetry.queryLogs(TestTelemetry.of(suite)).rows.map((r) => r.text), ["setup-log"])
    })

    yield* Test.test("failing: true follows the inverted result under on")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test({ label: "expected-fail", failing: true })(Effect.fail("expected")),
          Test.test({ label: "unexpected-pass", failing: true })(Effect.logInfo("oops"))
        ])
      )
      const expectedFail = Assert.present(TestReport.test(report, ["s", "expected-fail"]))
      const unexpectedPass = Assert.present(TestReport.test(report, ["s", "unexpected-pass"]))
      Assert.strictEquals(expectedFail.status, "passed")
      Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(expectedFail)).spans, 0)
      Assert.strictEquals(unexpectedPass.status, "failed")
      Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(unexpectedPass)).spans, 0)
      Assert.strictEquals(
        TestTelemetry.span(TestTelemetry.of(unexpectedPass), 0)?.attributes["test.case.result.status"],
        "fail"
      )
    })

    yield* Test.test("flaky tests keep failed attempts and drop passing ones under on, keeping attempts separate")(
      function*() {
        let count = 0
        const report = yield* Test.run(
          Test.suite("s")([
            Test.test({ label: "flaky", retries: 2 })(function*() {
              count++
              yield* Effect.logInfo(`attempt-${count}`).pipe(Effect.withSpan(`span-${count}`))
              if (count < 3) return yield* Effect.fail(`fail-${count}`)
            })
          ])
        )
        const test = Assert.present(TestReport.test(report, ["s", "flaky"]))
        Assert.strictEquals(test.status, "passed")
        Assert.strictEquals(test.attempts.length, 2)
        // Deciding (3rd) attempt passed -> dropped under "on"
        Assert.strictEquals(TestTelemetry.summary(TestTelemetry.of(test)).spans, 0)
        // Earlier failed attempts kept separately, each with its own trace and attempt index
        const a0 = TestTelemetry.of(test.attempts[0])
        const a1 = TestTelemetry.of(test.attempts[1])
        Assert.equals(TestTelemetry.queryLogs(a0).rows.map((r) => r.text), ["attempt-1"])
        Assert.equals(TestTelemetry.queryLogs(a1).rows.map((r) => r.text), ["attempt-2"])
        const r0 = attrMap(a0.traces.resourceSpans[0].resource.attributes)
        const r1 = attrMap(a1.traces.resourceSpans[0].resource.attributes)
        Assert.strictEquals(r0["effect.test.attempt"], 0)
        Assert.strictEquals(r1["effect.test.attempt"], 1)
        Assert.notStrictEquals(TestTelemetry.span(a0, 0)?.traceId, TestTelemetry.span(a1, 0)?.traceId)
        // Suite is kept because a failed attempt links to its root
        const suite = Assert.present(TestReport.suite(report, ["s"]))
        Assert.greaterThan(TestTelemetry.summary(TestTelemetry.of(suite)).spans, 0)
      }
    )
  })

  yield* Test.suite("spans, hooks, links and resources")(function*() {
    yield* Test.test("suite setup, cleanup, beforeEach, afterEach spans, links and resource attributes")(function*() {
      const shared = Layer.effectDiscard(
        Effect.acquireRelease(
          Effect.void.pipe(Effect.withSpan("db.connect")),
          () => Effect.void.pipe(Effect.withSpan("db.close"))
        )
      )
      const perTest = Layer.effectDiscard(
        Effect.acquireRelease(
          Effect.void.pipe(Effect.withSpan("app.init")),
          () => Effect.void.pipe(Effect.withSpan("app.release"))
        )
      )
      const report = yield* Test.run(
        Test.suite({ label: "outer", shared })([
          Test.beforeAll(Effect.void.pipe(Effect.withSpan("seed.db"))),
          Test.afterAll(Effect.void.pipe(Effect.withSpan("drop.db"))),
          Test.beforeEach(Effect.void.pipe(Effect.withSpan("reset.db"))),
          Test.afterEach(Effect.void.pipe(Effect.withSpan("check.db"))),
          Test.suite("inner")([
            Test.test({ label: "adds", layer: perTest })(
              Effect.void.pipe(Effect.withSpan("orders.create"))
            )
          ])
        ]),
        { settings: { telemetry: "always" } }
      )

      const outer = Assert.present(TestReport.suite(report, ["outer"]))
      const inner = Assert.present(TestReport.suite(report, ["outer", "inner"]))
      const test = Assert.present(TestReport.test(report, ["outer", "inner", "adds"]))

      const outerTel = TestTelemetry.of(outer)
      const innerTel = TestTelemetry.of(inner)
      const testTel = TestTelemetry.of(test)

      // Attempt topology: root -> layer build, body -> code, layer release
      const testNames = TestTelemetry.topology(testTel).rows.map((r) => [r.depth, r.name])
      Assert.equals(testNames, [
        [0, "adds"],
        [1, "app.init"],
        [1, "body"],
        [2, "orders.create"],
        [1, "app.release"]
      ])

      // Suite topology: root -> setup (db.connect, seed.db), beforeEach (reset.db), afterEach (check.db), cleanup (drop.db, db.close)
      const outerRows = TestTelemetry.topology(outerTel).rows
      Assert.equals(outerRows.map((r) => [r.depth, r.name]), [
        [0, "outer"],
        [1, "setup"],
        [2, "db.connect"],
        [2, "seed.db"],
        [1, "beforeEach"],
        [2, "reset.db"],
        [1, "afterEach"],
        [2, "check.db"],
        [1, "cleanup"],
        [2, "drop.db"],
        [2, "db.close"]
      ])

      // Links: inner suite -> outer suite; attempt -> inner suite; beforeEach/afterEach -> attempt
      const outerRoot = Assert.present(TestTelemetry.span(outerTel, 0))
      const innerRoot = Assert.present(TestTelemetry.span(innerTel, 0))
      const testRoot = Assert.present(TestTelemetry.span(testTel, 0))
      Assert.equals(innerRoot.links.map((l) => [l.traceId, l.spanId]), [[outerRoot.traceId, outerRoot.spanId]])
      Assert.equals(testRoot.links.map((l) => [l.traceId, l.spanId]), [[innerRoot.traceId, innerRoot.spanId]])

      const beforeEachPos = Assert.present(outerRows.find((r) => r.name === "beforeEach")).position
      const afterEachPos = Assert.present(outerRows.find((r) => r.name === "afterEach")).position
      const beforeEachSpan = Assert.present(TestTelemetry.span(outerTel, beforeEachPos))
      const afterEachSpan = Assert.present(TestTelemetry.span(outerTel, afterEachPos))
      Assert.strictEquals(beforeEachSpan.attributes["test.case.name"], "outer › inner › adds")
      Assert.strictEquals(afterEachSpan.attributes["test.case.name"], "outer › inner › adds")
      Assert.equals(beforeEachSpan.links.map((l) => [l.traceId, l.spanId]), [[testRoot.traceId, testRoot.spanId]])
      Assert.equals(afterEachSpan.links.map((l) => [l.traceId, l.spanId]), [[testRoot.traceId, testRoot.spanId]])

      // Resource attributes
      const testRes = attrMap(testTel.traces.resourceSpans[0].resource.attributes)
      Assert.strictEquals(testRes["test.case.name"], "outer › inner › adds")
      Assert.strictEquals(testRes["test.suite.name"], "outer › inner")
      Assert.strictEquals(testRes["effect.test.id"], test.id)
      Assert.strictEquals(testRes["effect.test.attempt"], 0)
      Assert.isUndefined(testRes["service.name"])

      const outerRes = attrMap(outerTel.traces.resourceSpans[0].resource.attributes)
      Assert.isUndefined(outerRes["test.case.name"])
      Assert.strictEquals(outerRes["test.suite.name"], "outer")
      Assert.strictEquals(outerRes["effect.test.id"], outer.id)
      Assert.isUndefined(outerRes["service.name"])

      // Root span carries result status and declaration location
      Assert.strictEquals(testRoot.attributes["test.case.result.status"], "pass")
      Assert.defined(testRoot.attributes["code.file.path"])
      Assert.defined(testRoot.attributes["code.line.number"])
    })

    yield* Test.test("under on, beforeEach and afterEach spans and logs are kept or dropped with their attempt")(
      function*() {
        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeEach(Effect.logInfo("hook-before").pipe(Effect.withSpan("prep"))),
            Test.afterEach(Effect.logInfo("hook-after").pipe(Effect.withSpan("teardown"))),
            Test.test("passes")(Effect.void),
            Test.test("fails")(Effect.fail("nope"))
          ])
        )
        const suiteTel = TestTelemetry.of(Assert.present(TestReport.suite(report, ["s"])))
        const hookRows = TestTelemetry.topology(suiteTel).rows.filter(
          (r) => r.name === "beforeEach" || r.name === "afterEach"
        )
        Assert.equals(hookRows.map((r) => r.name), ["beforeEach", "afterEach"])
        for (const row of hookRows) {
          Assert.strictEquals(TestTelemetry.span(suiteTel, row.position)?.attributes["test.case.name"], "s › fails")
        }
        Assert.equals(TestTelemetry.queryLogs(suiteTel).rows.map((r) => r.text), ["hook-before", "hook-after"])
      }
    )

    yield* Test.test("keeps the first 128 events of a span and counts the others")(function*() {
      const report = yield* Test.run(
        Test.test("t")(
          Effect.gen(function*() {
            for (let i = 0; i < 200; i++) yield* Effect.logInfo(`log ${i}`)
          }).pipe(Effect.withSpan("chatty"))
        ),
        { settings: { telemetry: "always" } }
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["t"])))
      const chatty = Assert.present(
        tel.traces.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)).find((s) => s.name === "chatty")
      )
      Assert.equals(
        [chatty.events.length, chatty.events[0].name, chatty.events[127].name, chatty.droppedEventsCount],
        [128, "log 0", "log 127", 72]
      )
    })
  })

  // off, so that the runs below do not run under the `body` span of these tests
  yield* Test.suite({ label: "a tracer of the user's", telemetry: "off" })(function*() {
    // a tracer that records each span it makes with the name of its parent
    const recording = () => {
      const seen: Array<readonly [name: string, parent: string | undefined]> = []
      const tracer = Tracer.make({
        span(options) {
          const parent = Option.getOrUndefined(options.parent)
          seen.push([options.name, parent?._tag === "Span" ? parent.name : parent?.spanId])
          return new Tracer.NativeSpan(options)
        }
      })
      return { seen, layer: Layer.succeed(Tracer.Tracer, tracer) }
    }
    const work = (name: string) => Effect.logInfo(`${name}-log`).pipe(Effect.withSpan(name))
    const testTelemetry = (report: TestReport.Report, labels: ReadonlyArray<string>) =>
      TestTelemetry.of(Assert.present(TestReport.test(report, labels)))

    yield* Test.test("provided by a test's layer, is used as it is and gets no parent; logs are still captured")(
      function*() {
        const { layer, seen } = recording()
        const report = yield* Test.run(
          Test.test({ label: "t", layer })(work("orders.create")),
          { settings: { telemetry: "always" } }
        )
        Assert.equals(seen, [["orders.create", undefined]])
        const tel = testTelemetry(report, ["t"])
        Assert.equals(TestTelemetry.topology(tel).rows.map((r) => r.name), ["t"])
        Assert.equals(TestTelemetry.queryLogs(tel).rows.map((r) => r.text), ["orders.create-log"])
      }
    )

    yield* Test.test("provided by a suite's layer, is used as it is and gets no parent")(function*() {
      const { layer, seen } = recording()
      const report = yield* Test.run(
        Test.suite({ label: "s", layer })([Test.test("t")(work("orders.create"))]),
        { settings: { telemetry: "always" } }
      )
      Assert.equals(seen, [["orders.create", undefined]])
      const tel = testTelemetry(report, ["s", "t"])
      Assert.equals(TestTelemetry.topology(tel).rows.map((r) => r.name), ["t"])
      Assert.equals(TestTelemetry.queryLogs(tel).rows.map((r) => r.text), ["orders.create-log"])
    })

    yield* Test.test("provided by a suite's shared layer, is used in the body and the hooks and gets no parent")(
      function*() {
        const { layer, seen } = recording()
        const report = yield* Test.run(
          Test.suite({ label: "s", shared: layer })([
            Test.beforeAll(work("seed")),
            Test.afterAll(work("drop")),
            Test.beforeEach(work("reset")),
            Test.afterEach(work("check")),
            Test.test("t")(work("orders.create"))
          ]),
          { settings: { telemetry: "always" } }
        )
        Assert.equals(seen, [
          ["seed", undefined],
          ["reset", undefined],
          ["orders.create", undefined],
          ["check", undefined],
          ["drop", undefined]
        ])
        const tel = testTelemetry(report, ["s", "t"])
        Assert.equals(TestTelemetry.topology(tel).rows.map((r) => r.name), ["t"])
        Assert.equals(TestTelemetry.queryLogs(tel).rows.map((r) => r.text), ["orders.create-log"])
        const suiteTel = TestTelemetry.of(Assert.present(TestReport.suite(report, ["s"])))
        Assert.equals(TestTelemetry.topology(suiteTel).rows.map((r) => r.name), ["s", "setup", "cleanup"])
        Assert.equals(
          TestTelemetry.queryLogs(suiteTel).rows.map((r) => r.text),
          ["seed-log", "reset-log", "check-log", "drop-log"]
        )
      }
    )
  })

  yield* Test.suite("clocks")(function*() {
    yield* Test.test("snapshots virtual time when each child span ends")(function*() {
      const report = yield* Test.run(
        Test.test({ label: "timing", telemetry: "always" })(function*() {
          yield* TestClock.adjust(7).pipe(Effect.withSpan("first"))
          yield* TestClock.adjust(13).pipe(Effect.withSpan("second"))
        })
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["timing"])))
      const spans = tel.traces.resourceSpans[0].scopeSpans[0].spans
      const end = (name: string) =>
        attrMap(
          Assert.present(spans.find((span) => span.name === name)).attributes
        )["effect.test_clock.end_time_unix_nano"]
      Assert.equals([end("first"), end("second")], ["7000000", "20000000"])
    })

    yield* Test.test("live times are primary and TestClock times are in attributes when on TestClock")(function*() {
      const beforeLiveNanos = BigInt(Date.now() - 60_000) * 1_000_000n
      const report = yield* Test.run(
        Test.test("virtual")(function*() {
          yield* Effect.gen(function*() {
            yield* TestClock.adjust("1 hour")
            yield* Effect.logInfo("after-hour")
          }).pipe(Effect.withSpan("virtual-op"))
        }),
        { settings: { telemetry: "always" } }
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["virtual"])))
      const opRow = Assert.present(TestTelemetry.topology(tel).rows.find((r) => r.name === "virtual-op"))
      const opRaw = tel.traces.resourceSpans[0].scopeSpans[0].spans[opRow.position]
      Assert.isTrue(BigInt(opRaw.startTimeUnixNano) > beforeLiveNanos)
      Assert.isTrue(BigInt(opRaw.endTimeUnixNano) >= BigInt(opRaw.startTimeUnixNano))
      Assert.lessThan(Duration.toMillis(opRow.duration), 5_000)

      const opAttrs = attrMap(opRaw.attributes)
      Assert.strictEquals(opAttrs["effect.test_clock.start_time_unix_nano"], "0")
      Assert.strictEquals(opAttrs["effect.test_clock.end_time_unix_nano"], String(3_600_000_000_000n))

      const logRec = tel.logs.resourceLogs[0].scopeLogs[0].logRecords![0]
      Assert.isTrue(BigInt(String(logRec.timeUnixNano)) > beforeLiveNanos)
      Assert.isTrue(BigInt(String(logRec.observedTimeUnixNano)) > beforeLiveNanos)
      Assert.strictEquals(attrMap(logRec.attributes)["effect.test_clock.time_unix_nano"], String(3_600_000_000_000n))
    })

    yield* Test.test("live tests carry no TestClock attributes")(function*() {
      const report = yield* Test.run(
        Test.test({ label: "live", layer: TestServices.live })(function*() {
          yield* Effect.logInfo("live-log").pipe(Effect.withSpan("live-op"))
        }),
        { settings: { telemetry: "always" } }
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["live"])))
      const opRow = Assert.present(TestTelemetry.topology(tel).rows.find((r) => r.name === "live-op"))
      const opSpan = Assert.present(TestTelemetry.span(tel, opRow.position))
      Assert.isUndefined(opSpan.attributes["effect.test_clock.start_time_unix_nano"])
      Assert.isUndefined(opSpan.attributes["effect.test_clock.end_time_unix_nano"])
      const logRec = tel.logs.resourceLogs[0].scopeLogs[0].logRecords![0]
      Assert.isUndefined(attrMap(logRec.attributes)["effect.test_clock.time_unix_nano"])
    })
  })

  yield* Test.suite("timeouts")(function*() {
    yield* Test.test("a test that times out inside nested spans keeps them ended and marked, distinct from interrupt")(
      function*() {
        const report = yield* Test.run(
          Test.test({ label: "hangs", timeout: Duration.millis(40) })(function*() {
            // A normal interruption before hanging: must be "interrupted", not "timedOut"
            const fiber = yield* Effect.never.pipe(
              Effect.withSpan("cancelled"),
              Effect.forkChild({ startImmediately: true })
            )
            yield* Fiber.interrupt(fiber)
            // Now hang inside nested spans
            yield* Effect.never.pipe(
              Effect.withSpan("Pool.acquire"),
              Effect.withSpan("Database.query"),
              Effect.withSpan("Orders.create")
            )
          })
        )
        const test = Assert.present(TestReport.test(report, ["hangs"]))
        Assert.strictEquals(test.status, "failed")
        const tel = TestTelemetry.of(test)
        const timedOutPath = TestTelemetry.path(tel, "timedOut")
        Assert.equals(
          timedOutPath.map((r) => [r.depth, r.name, r.status]),
          [
            [0, "hangs", "timedOut"],
            [1, "body", "timedOut"],
            [2, "Orders.create", "timedOut"],
            [3, "Database.query", "timedOut"],
            [4, "Pool.acquire", "timedOut"]
          ]
        )
        const cancelled = Assert.present(TestTelemetry.topology(tel).rows.find((r) => r.name === "cancelled"))
        Assert.strictEquals(cancelled.status, "interrupted")
        const poolSpan = Assert.present(TestTelemetry.span(tel, timedOutPath[timedOutPath.length - 1].position))
        Assert.strictEquals(poolSpan.attributes["effect.test.timed_out"], true)
        Assert.strictEquals(poolSpan.attributes["effect.fiber.interrupted"], true)
      }
    )

    yield* Test.test("the path to a hang in a span started as a root holds that span's tree next to the test's")(
      function*() {
        const report = yield* Test.run(
          Test.test({ label: "hangs", timeout: Duration.millis(40) })(
            Effect.never.pipe(Effect.withSpan("inner"), Effect.withSpan("job"), Effect.withSpan("run", { root: true }))
          )
        )
        const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["hangs"])))
        Assert.equals(
          TestTelemetry.path(tel, "timedOut").map((r) => [r.depth, r.name, r.status]),
          [
            [0, "hangs", "timedOut"],
            [1, "body", "timedOut"],
            [0, "run", "timedOut"],
            [1, "job", "timedOut"],
            [2, "inner", "timedOut"]
          ]
        )
      }
    )

    yield* Test.test("a suite setup timeout keeps and marks the hung setup spans on the suite")(function*() {
      const report = yield* Test.run(
        Test.suite({ label: "slow-suite", timeout: Duration.millis(40) })([
          Test.beforeAll(Effect.never.pipe(Effect.withSpan("connect-db"))),
          Test.test("t")(Effect.void)
        ])
      )
      const suite = Assert.present(TestReport.suite(report, ["slow-suite"]))
      const tel = TestTelemetry.of(suite)
      Assert.equals(
        TestTelemetry.path(tel, "timedOut").map((r) => [r.depth, r.name, r.status]),
        [
          [0, "slow-suite", "timedOut"],
          [1, "setup", "timedOut"],
          [2, "connect-db", "timedOut"]
        ]
      )
    })

    yield* Test.test("a beforeEach timing out on its own timeout marks the attempt and the hung hook spans")(
      function*() {
        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeEach(Effect.never.pipe(Effect.withSpan("prep")), { timeout: "40 millis" }),
            Test.test("t")(Effect.void)
          ])
        )
        const test = Assert.present(TestReport.test(report, ["s", "t"]))
        Assert.strictEquals(test.status, "failed")
        Assert.equals(
          TestTelemetry.path(TestTelemetry.of(test), "timedOut").map((r) => [r.depth, r.name, r.status]),
          [[0, "t", "timedOut"]]
        )
        const suiteTel = TestTelemetry.of(Assert.present(TestReport.suite(report, ["s"])))
        Assert.equals(
          TestTelemetry.path(suiteTel, "timedOut").map((r) => [r.depth, r.name, r.status]),
          [
            [0, "s", "ok"],
            [1, "beforeEach", "timedOut"],
            [2, "prep", "timedOut"]
          ]
        )
      }
    )

    yield* Test.test("a suite hook timing out on its own timeout keeps and marks the hung setup spans")(function*() {
      const report = yield* Test.run(
        Test.suite("slow-suite")([
          Test.beforeAll(Effect.never.pipe(Effect.withSpan("connect-db")), { timeout: "40 millis" }),
          Test.test("t")(Effect.void)
        ])
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.suite(report, ["slow-suite"])))
      Assert.equals(
        TestTelemetry.path(tel, "timedOut").map((r) => [r.depth, r.name, r.status]),
        [
          [0, "slow-suite", "timedOut"],
          [1, "setup", "timedOut"],
          [2, "connect-db", "timedOut"]
        ]
      )
    })
  })

  yield* Test.suite("fibers")(function*() {
    const hasFibers = Effect.fnUntraced(function*(node: { readonly annotations: TestAnnotation.AnnotationMap }) {
      const encoded = yield* TestAnnotation.serialize(node.annotations, RpcSerialization.json.codecFor)
      return TestTelemetry.fibers.id in encoded
    })

    yield* Test.test("tracking a plain attempt preserves the outer supervisor without an extra fiber")(function*() {
      const count = Effect.fnUntraced(function*(trackFibers: boolean) {
        const started = new Set<number>()
        let body: number | undefined
        // A scheduler yield may otherwise start a deadline race in just one run.
        const spec = Test.test({ label: "plain", timeout: Duration.infinity })(function*() {
          body = yield* Effect.fiberId
        })
        yield* Test.run(spec, { trackFibers }).pipe(Effect.withSupervisor({
          onStart: (fiber) => started.add(fiber.id),
          onEnd: () => {},
          onBlock: () => {},
          onUnblock: () => {}
        }))
        Assert.isTrue(started.has(Assert.present(body)))
        return started.size
      })
      Assert.strictEquals(yield* count(true), yield* count(false))
    })

    yield* Test.test("a test that times out records its fibers, what each waits on, and the span each is in")(
      function*() {
        const report = yield* Test.run(
          Test.test({ label: "hangs", timeout: Duration.millis(40) })(function*() {
            const queue = yield* Queue.make<number>()
            const next = Effect.fn("Jobs.next")(function*() {
              return yield* Queue.take(queue)
            })
            const taker = yield* Effect.forkChild(next(), { startImmediately: true })
            yield* Fiber.join(taker).pipe(Effect.withSpan("Jobs.wait"), Effect.forkChild({ startImmediately: true }))
            yield* Effect.never.pipe(Effect.withSpan("Pool.acquire"), Effect.withSpan("Orders.create"))
          })
        )
        const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["hangs"])))
        const { omitted, rows, total } = TestTelemetry.queryFibers(tel)
        Assert.strictEquals(total, 4)
        Assert.strictEquals(omitted, 0)
        Assert.strictEquals(TestTelemetry.summary(tel).fibers, 4)
        // the fiber the attempt runs on waits on the body's fiber
        const [attempt, body, taker, waiter] = rows
        Assert.equals([attempt.state, attempt.blockedOn, attempt.spanName], ["Blocked", `fiber #${body.id}`, "body"])
        Assert.equals(
          [body.parent, body.state, body.blockedOn, body.spanName],
          [attempt.id, "Blocked", "Effect.never", "Pool.acquire"]
        )
        Assert.equals(
          [taker.parent, taker.state, taker.name, taker.blockedOn, taker.spanName],
          [body.id, "Blocked", "Jobs.next", "a Queue", "Jobs.next"]
        )
        Assert.equals([waiter.parent, waiter.blockedOn, waiter.spanName], [body.id, `fiber #${taker.id}`, "Jobs.wait"])
        // a row's span is a position `span` takes
        Assert.strictEquals(TestTelemetry.span(tel, Assert.present(body.span))?.name, "Pool.acquire")
        Assert.equals(
          TestTelemetry.queryFibers(tel, { limit: 1 }),
          { rows: [attempt], total: 4, omitted: 3 }
        )
      }
    )

    yield* Test.test("a fiber that sleeps on the TestClock waits on the sleep's latch")(function*() {
      const report = yield* Test.run(
        Test.test({ label: "sleeps", timeout: Duration.millis(40) })(Effect.sleep("1 hour"))
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["sleeps"])))
      const body = TestTelemetry.queryFibers(tel).rows[1]
      Assert.equals([body.state, body.blockedOn], ["Blocked", "a Latch"])
    })

    yield* Test.test("a fiber that waits outside Effect is pending, and a hook's fibers are the attempt's")(
      function*() {
        const report = yield* Test.run(
          Test.suite({ label: "s", timeout: Duration.millis(40) })([
            Test.beforeEach(Effect.promise(() => new Promise<void>(() => {}))),
            Test.test("t")(Effect.void)
          ])
        )
        const test = Assert.present(TestReport.test(report, ["s", "t"]))
        Assert.equals(
          TestTelemetry.queryFibers(TestTelemetry.of(test)).rows.map((r) => [r.state, r.blockedOn]),
          [["Pending", undefined]]
        )
        Assert.isFalse(yield* hasFibers(Assert.present(TestReport.suite(report, ["s"]))))
      }
    )

    yield* Test.test("nothing is recorded without a timeout, nor with telemetry off")(function*() {
      const spec = Test.suite("s")([
        Test.test("passes")(Effect.asVoid(Effect.forkChild(Effect.never))),
        Test.test("fails")(Effect.andThen(Effect.forkChild(Effect.never), Effect.fail("boom"))),
        Test.test({ label: "hangs", timeout: Duration.millis(40) })(Effect.never)
      ])
      const always = yield* Test.run(spec, { settings: { telemetry: "always" } })
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.test(always, ["s", "passes"]))))
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.test(always, ["s", "fails"]))))
      Assert.isTrue(yield* hasFibers(Assert.present(TestReport.test(always, ["s", "hangs"]))))
      const off = yield* Test.run(spec, { settings: { telemetry: "off" } })
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.test(off, ["s", "hangs"]))))
    })

    yield* Test.test("keeps the first 2,000 fibers in start order and counts the others")(function*() {
      const report = yield* Test.run(
        Test.test({ label: "many", timeout: Duration.seconds(1) })(function*() {
          for (let i = 0; i < 2050; i++) {
            yield* Effect.forkChild(Effect.never, { startImmediately: true })
          }
          return yield* Effect.never
        })
      ).pipe(withMicrotaskScheduler)
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["many"])))
      // 2,050 forked, the body's fiber and the attempt's
      Assert.strictEquals(Assert.present(tel.fibers).fibers.length, 2000)
      Assert.strictEquals(Assert.present(tel.fibers).dropped, 52)
      const all = TestTelemetry.queryFibers(tel, { limit: 5000 })
      Assert.equals([all.rows.length, all.total, all.omitted], [2000, 2052, 52])
      Assert.isUndefined(all.rows[0].parent)
      Assert.strictEquals(all.rows[2].parent, all.rows[1].id)
    })

    yield* Test.test("a suite records the fibers of the setup, cleanup or dynamic maker that timed out")(function*() {
      const report = yield* Test.run(
        Test.suite("root")([
          Test.suite({ label: "setup", timeout: Duration.millis(40) })([
            Test.beforeAll(Effect.never.pipe(Effect.withSpan("connect"))),
            Test.test("t")(Effect.void)
          ]),
          Test.suite({ label: "cleanup", timeout: Duration.millis(40) })([
            Test.afterAll(Effect.never.pipe(Effect.withSpan("disconnect"))),
            Test.test("t")(Effect.void)
          ]),
          Test.suite({ label: "dynamic", timeout: Duration.millis(40) })([
            Test.dynamic(Effect.never.pipe(Effect.withSpan("discover")))
          ])
        ])
      )
      for (const [label, spanName] of [["setup", "connect"], ["cleanup", "disconnect"], ["dynamic", "discover"]]) {
        const suite = Assert.present(TestReport.suite(report, ["root", label]))
        const rows = TestTelemetry.queryFibers(TestTelemetry.of(suite)).rows
        Assert.equals(rows.map((r) => [r.state, r.spanName]), [["Blocked", spanName]])
      }
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.test(report, ["root", "cleanup", "t"]))))
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.suite(report, ["root"]))))
    })

    yield* Test.test("a beforeEach that times out on its own timeout records its fibers on the attempt")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.beforeEach(Effect.never.pipe(Effect.withSpan("prep")), { timeout: "40 millis" }),
          Test.test("t")(Effect.void)
        ])
      )
      const test = Assert.present(TestReport.test(report, ["s", "t"]))
      const rows = TestTelemetry.queryFibers(TestTelemetry.of(test)).rows
      // the hook's own timeout fires on the fiber that waits on the hook
      Assert.equals(rows.map((r) => [r.state, r.name, r.blockedOn]), [
        ["Running", undefined, undefined],
        ["Blocked", "prep", "Effect.never"]
      ])
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.suite(report, ["s"]))))
    })

    yield* Test.test("a suite hook that times out on its own timeout records its fibers on the suite")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.beforeAll(Effect.never.pipe(Effect.withSpan("connect")), { timeout: "40 millis" }),
          Test.test("t")(Effect.void)
        ])
      )
      const suite = Assert.present(TestReport.suite(report, ["s"]))
      const rows = TestTelemetry.queryFibers(TestTelemetry.of(suite)).rows
      // the hook's own timeout fires on the fiber that waits on the hook
      Assert.equals(rows.map((r) => [r.state, r.name, r.blockedOn, r.spanName]), [
        ["Running", undefined, undefined, "setup"],
        ["Blocked", "connect", "Effect.never", "connect"]
      ])
      Assert.isFalse(yield* hasFibers(Assert.present(TestReport.test(report, ["s", "t"]))))
    })

    yield* Test.test("nothing is recorded when the run tracks no fibers, while spans still are")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.beforeAll(Effect.never.pipe(Effect.withSpan("connect")), { timeout: "40 millis" }),
          Test.test({ label: "hangs", timeout: Duration.millis(40) })(Effect.never.pipe(Effect.withSpan("wait")))
        ]),
        { trackFibers: false }
      )
      const suite = Assert.present(TestReport.suite(report, ["s"]))
      Assert.isFalse(yield* hasFibers(suite))
      Assert.equals(TestTelemetry.path(TestTelemetry.of(suite), "timedOut").map((r) => r.name), [
        "s",
        "setup",
        "connect"
      ])
      const hangs = yield* Test.run(
        Test.test({ label: "hangs", timeout: Duration.millis(40) })(Effect.never.pipe(Effect.withSpan("wait"))),
        { trackFibers: false }
      )
      const test = Assert.present(TestReport.test(hangs, ["hangs"]))
      Assert.isFalse(yield* hasFibers(test))
      Assert.equals(TestTelemetry.path(TestTelemetry.of(test), "timedOut").map((r) => r.name), [
        "hangs",
        "body",
        "wait"
      ])
    })

    for (
      const [name, layer] of [
        ["JSON", RpcSerialization.layerJson],
        ["SchemaBinary", RpcSerialization.layerSchemaBinary()]
      ] as const
    ) {
      yield* Test.test({ label: `the fibers round-trip through ${name}`, layer })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        const report = yield* Test.run(
          Test.test({ label: "hangs", timeout: Duration.millis(40) })(Effect.never.pipe(Effect.withSpan("wait")))
        )
        const test = Assert.present(TestReport.test(report, ["hangs"]))
        const encoded = yield* TestAnnotation.serialize(test.annotations, codecFor)
        const wire = name === "JSON" ? JSON.parse(JSON.stringify(encoded)) : encoded
        const decoded = yield* TestTelemetry.of({ annotations: wire }, codecFor)
        Assert.equals(decoded.fibers, TestTelemetry.of(test).fibers)
        Assert.equals(TestTelemetry.queryFibers(decoded).rows.map((r) => r.spanName), ["body", "wait"])
      })
    }
  })

  yield* Test.suite("limits")(function*() {
    yield* Test.test("keeps the last 2,000 ended spans and last 2,000 logs with dropped counts")(function*() {
      const report = yield* Test.run(
        Test.test("many")(function*() {
          for (let i = 0; i < 2050; i++) {
            yield* Effect.void.pipe(Effect.withSpan(`s-${i}`))
          }
          for (let i = 0; i < 2030; i++) {
            yield* Effect.logInfo(`l-${i}`)
          }
          return yield* Effect.fail("check-limits")
        })
      )
      const tel = TestTelemetry.of(Assert.present(TestReport.test(report, ["many"])))
      const sum = TestTelemetry.summary(tel)
      Assert.strictEquals(sum.spans, 2000)
      // 2050 child spans + body + root = 2052 total -> 52 dropped
      Assert.strictEquals(sum.droppedSpans, 52)
      // Root span is always kept at position 0
      Assert.strictEquals(TestTelemetry.span(tel, 0)?.name, "many")

      Assert.strictEquals(sum.logs, 2000)
      Assert.strictEquals(sum.droppedLogs, 30)
      const allLogs = TestTelemetry.queryLogs(tel, { last: 2000 }).rows
      Assert.strictEquals(allLogs[0].text, "l-30")
      Assert.strictEquals(allLogs[allLogs.length - 1].text, "l-2029")
    })

    yield* Test.test("a suite's hook spans cap does not push out its setup or cleanup spans")(function*() {
      const report = yield* Test.run(
        Test.suite("bounded-suite")([
          Test.beforeAll(Effect.void.pipe(Effect.withSpan("kept-setup"))),
          Test.afterAll(Effect.void.pipe(Effect.withSpan("kept-cleanup"))),
          Test.beforeEach(Effect.gen(function*() {
            for (let i = 0; i < 2010; i++) {
              yield* Effect.void.pipe(Effect.withSpan(`hook-span-${i}`))
            }
          })),
          Test.test("fails")(Effect.fail("keep-suite"))
        ])
      )
      const suiteTel = TestTelemetry.of(Assert.present(TestReport.suite(report, ["bounded-suite"])))
      const sum = TestTelemetry.summary(suiteTel)
      Assert.greaterThan(sum.droppedSpans, 0)
      const names = new Set(TestTelemetry.topology(suiteTel, { limit: 5000 }).rows.map((r) => r.name))
      Assert.contains(names, "kept-setup")
      Assert.contains(names, "kept-cleanup")
    })
  })

  yield* Test.suite("queries")(function*() {
    const traceData: OtlpTracer.TraceData = {
      resourceSpans: [{
        resource: {
          attributes: [{ key: "effect.test.dropped_spans", value: { intValue: 3 } }],
          droppedAttributesCount: 0
        },
        scopeSpans: [{
          scope: { name: "effect" },
          spans: [
            makeSpan("root", 0, 100, { spanId: "r" }),
            makeSpan("body", 5, 95, { spanId: "b", parentSpanId: "r" }),
            makeSpan("load", 10, 15, { spanId: "l1", parentSpanId: "b" }),
            makeSpan("load", 16, 26, { spanId: "l2", parentSpanId: "b" }),
            makeSpan("load", 27, 30, { spanId: "l3", parentSpanId: "b" }),
            makeSpan("query", 35, 90, { spanId: "q", parentSpanId: "b", statusCode: 2 }),
            makeSpan("pool", 40, 80, { spanId: "p", parentSpanId: "q", statusCode: 2 })
          ]
        }]
      }]
    }
    const tel: TestTelemetry.Telemetry = {
      traces: traceData,
      logs: {
        resourceLogs: [{
          resource: {
            attributes: [{ key: "effect.test.dropped_logs", value: { intValue: 1 } }],
            droppedAttributesCount: 0
          },
          scopeLogs: [{
            scope: { name: "effect" },
            logRecords: [
              {
                timeUnixNano: String(12n * 1_000_000n),
                observedTimeUnixNano: String(12n * 1_000_000n),
                severityNumber: 9,
                severityText: "Info",
                body: { stringValue: "loading" },
                attributes: [],
                droppedAttributesCount: 0,
                traceId: "00000000000000000000000000000001",
                spanId: "l1"
              },
              {
                timeUnixNano: String(50n * 1_000_000n),
                observedTimeUnixNano: String(50n * 1_000_000n),
                severityNumber: 13,
                severityText: "Warn",
                body: { stringValue: "slow pool" },
                attributes: [],
                droppedAttributesCount: 0,
                traceId: "00000000000000000000000000000001",
                spanId: "p"
              },
              {
                timeUnixNano: String(75n * 1_000_000n),
                observedTimeUnixNano: String(75n * 1_000_000n),
                severityNumber: 17,
                severityText: "Error",
                body: { stringValue: "pool exhausted" },
                attributes: [],
                droppedAttributesCount: 0,
                traceId: "00000000000000000000000000000001",
                spanId: "p"
              }
            ]
          }]
        }]
      }
    }

    yield* Test.test("topology collapses consecutive identical siblings and reports omitted counts")(function*() {
      const full = TestTelemetry.topology(tel)
      Assert.strictEquals(full.total, 7)
      Assert.strictEquals(full.omitted, 0)
      Assert.equals(
        full.rows.map((r) => [r.position, r.depth, r.name, r.count, Duration.toMillis(r.duration), r.status]),
        [
          [0, 0, "root", 1, 100, "ok"],
          [1, 1, "body", 1, 90, "ok"],
          [2, 2, "load", 3, 18, "ok"],
          [5, 2, "query", 1, 55, "failed"],
          [6, 3, "pool", 1, 40, "failed"]
        ]
      )
      const collapsed = full.rows[2]
      Assert.equals(collapsed.minDuration, Duration.millis(3))
      Assert.equals(collapsed.maxDuration, Duration.millis(10))

      const bounded = TestTelemetry.topology(tel, { depth: 2, limit: 3 })
      Assert.strictEquals(bounded.rows.length, 3)
      // root (1) + body (1) + load x3 (3) = 5 represented, 2 omitted (query, pool)
      Assert.strictEquals(bounded.omitted, 2)
    })

    yield* Test.test("summary, path, slowest, span and queryLogs return consistent bounded views")(function*() {
      const sum = TestTelemetry.summary(tel)
      Assert.strictEquals(sum.spans, 7)
      Assert.strictEquals(sum.failedSpans, 2)
      Assert.strictEquals(sum.timedOutSpans, 0)
      Assert.strictEquals(sum.droppedSpans, 3)
      Assert.strictEquals(sum.logs, 3)
      Assert.strictEquals(sum.droppedLogs, 1)
      Assert.equals(sum.logsBySeverity, { Info: 1, Warn: 1, Error: 1 })
      Assert.equals(sum.failedPath.map((r) => r.name), ["root", "body", "query", "pool"])
      Assert.equals(TestTelemetry.path(tel, "failed").map((r) => r.name), ["root", "body", "query", "pool"])

      // Self times: pool=40ms, body=90-(5+10+3+55)=17ms, query=55-40=15ms, root=100-90=10ms, l2=10ms, l1=5ms, l3=3ms
      const slow = TestTelemetry.slowest(tel, { limit: 3 })
      Assert.strictEquals(slow.total, 7)
      Assert.strictEquals(slow.omitted, 4)
      Assert.equals(
        slow.rows.map((r) => [r.name, Duration.toMillis(r.selfDuration)]),
        [
          ["pool", 40],
          ["body", 17],
          ["query", 15]
        ]
      )

      const poolDetail = Assert.present(TestTelemetry.span(tel, 6))
      Assert.strictEquals(poolDetail.name, "pool")
      Assert.strictEquals(poolDetail.parent, 5)
      Assert.equals(poolDetail.logs.map((l) => [l.severity, l.text]), [
        ["Warn", "slow pool"],
        ["Error", "pool exhausted"]
      ])
      Assert.isUndefined(TestTelemetry.span(tel, 99))

      const warnUp = TestTelemetry.queryLogs(tel, { severity: "Warn", last: 1 })
      Assert.strictEquals(warnUp.total, 2)
      Assert.strictEquals(warnUp.omitted, 1)
      Assert.equals(warnUp.rows.map((r) => [r.severity, r.text, r.span]), [["Error", "pool exhausted", 6]])

      const forSpan2 = TestTelemetry.queryLogs(tel, { span: 2 })
      Assert.equals(forSpan2.rows.map((r) => r.text), ["loading"])
    })
  })

  yield* Test.suite("serialization")(function*() {
    const codecs = [
      ["JSON", RpcSerialization.layerJson],
      ["SchemaBinary", RpcSerialization.layerSchemaBinary()]
    ] as const

    for (const [name, layer] of codecs) {
      yield* Test.test({ label: `root spans keep the JSON annotation format through ${name}`, layer })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        class RequestError extends Data.TaggedError("RequestError")<{ readonly reason: { readonly _tag: string } }> {}
        const report = yield* Test.run(
          Test.test("fails")(Effect.fail(new RequestError({ reason: { _tag: "Unavailable" } })))
        )
        const test = Assert.present(TestReport.test(report, ["fails"]))
        const data = TestTelemetry.of(test).traces
        const [root, child] = data.resourceSpans[0].scopeSpans[0].spans
        Assert.hasProperty(root, "parentSpanId")
        Assert.isUndefined(root.parentSpanId)
        Assert.strictEquals(child.parentSpanId, root.spanId)
        const exception = Assert.present(root.events.find((event) => event.name === "exception"))
        Assert.strictEquals(attrMap(exception.attributes)["effect.error.reason"], "Unavailable")

        // Older reports store the JSON tree directly, including over SchemaBinary.
        const original = codecFor(Schema.Json)
        const current = codecFor(TestTelemetry.traces.schema)
        const wire = JSON.parse(JSON.stringify(data))
        const encoded = yield* Schema.encodeEffect(current)(data)
        Assert.equals(yield* Schema.decodeUnknownEffect(original)(encoded), wire)
        const legacy = yield* Schema.encodeEffect(original)(wire)
        Assert.equals(yield* Schema.decodeUnknownEffect(current)(legacy), data)
      })

      yield* Test.test({
        label: `a recorded TestReport.Run with telemetry round-trips through ${name}`,
        layer
      })(function*() {
        const { codecFor } = yield* RpcSerialization.RpcSerialization
        const report = yield* Test.run(
          Test.suite("math")([
            Test.beforeAll(Effect.logInfo("init")),
            Test.test("fails")(function*() {
              yield* Effect.logError("bad sum").pipe(Effect.withSpan("add"))
              return yield* Effect.fail("boom")
            })
          ])
        )
        const serializedEvents = yield* Effect.forEach(report.events, (e) => TestEvent.serializeEvent(e, codecFor))
        let run = TestReport.update(TestReport.empty, {
          _tag: "RunStarted",
          jobs: [{ id: "math.etest.ts", file: "test/math.etest.ts", project: "unit" }],
          timestamp: 1
        })
        run = TestReport.update(run, { _tag: "FileStarted", job: 0, id: "math.etest.ts", timestamp: 2 })
        for (const event of serializedEvents) {
          run = TestReport.update(run, { _tag: "FileEvent", job: 0, id: "math.etest.ts", event })
        }
        run = TestReport.update(run, { _tag: "FileEnded", job: 0, id: "math.etest.ts", timestamp: 3 })
        run = TestReport.update(run, { _tag: "RunEnded", timestamp: 4 })

        const runCodec = codecFor(TestReport.Run)
        const encoded = yield* Schema.encodeEffect(runCodec)(run)
        const wire = name === "JSON" ? JSON.parse(JSON.stringify(encoded)) : encoded
        const decoded = yield* Schema.decodeUnknownEffect(runCodec)(wire)

        const decodedTest = Assert.present(TestReport.test(decoded.files[0], ["math", "fails"]))
        const tel = yield* TestTelemetry.of(decodedTest, codecFor)
        Assert.equals(
          TestTelemetry.topology(tel).rows.map((r) => r.name),
          ["fails", "body", "add"]
        )
        Assert.equals(TestTelemetry.queryLogs(tel).rows.map((r) => [r.severity, r.text]), [["Error", "bad sum"]])
      })
    }
  })

  yield* Test.suite("metrics")(function*() {
    const queries = Metric.counter("db.queries")

    for (const policy of ["off", "on", "always"] as const) {
      yield* Test.test(`metrics are isolated per attempt and per suite under telemetry: ${policy}`)(function*() {
        const observed: Record<string, number> = {}
        const report = yield* Test.run(
          Test.suite("s")([
            Test.beforeAll(function*() {
              yield* Metric.update(queries, 10)
              observed.beforeAll = (yield* Metric.value(queries)).count
            }),
            Test.afterAll(function*() {
              yield* Metric.update(queries, 1)
              observed.afterAll = (yield* Metric.value(queries)).count
            }),
            Test.test("a")(function*() {
              yield* Metric.update(queries, 3)
              observed.a = (yield* Metric.value(queries)).count
            }),
            Test.test("b")(function*() {
              yield* Metric.update(queries, 5)
              observed.b = (yield* Metric.value(queries)).count
              return yield* Effect.fail("check-metrics")
            })
          ]),
          { settings: { telemetry: policy } }
        )

        // Isolation holds regardless of policy
        Assert.equals(observed, { beforeAll: 10, a: 3, b: 5, afterAll: 11 })

        const testA = Assert.present(TestReport.test(report, ["s", "a"]))
        const testB = Assert.present(TestReport.test(report, ["s", "b"]))
        const suite = Assert.present(TestReport.suite(report, ["s"]))

        if (policy === "off") {
          Assert.equals(TestTelemetry.summary(TestTelemetry.of(testA)).metrics, [])
          Assert.equals(TestTelemetry.summary(TestTelemetry.of(testB)).metrics, [])
          Assert.equals(TestTelemetry.summary(TestTelemetry.of(suite)).metrics, [])
        } else {
          // Failed test B and suite keep metrics under both "on" and "always"
          Assert.equals(TestTelemetry.summary(TestTelemetry.of(testB)).metrics, [
            { name: "db.queries", type: "sum", value: 5 }
          ])
          Assert.equals(TestTelemetry.summary(TestTelemetry.of(suite)).metrics, [
            { name: "db.queries", type: "sum", value: 11 }
          ])
          // Passing test A keeps metrics only under "always"
          Assert.equals(
            TestTelemetry.summary(TestTelemetry.of(testA)).metrics,
            policy === "always" ? [{ name: "db.queries", type: "sum", value: 3 }] : []
          )
        }
      })
    }

    yield* Test.test("a test that takes TestServices.layer again keeps its spans, logs and metrics")(function*() {
      const report = yield* Test.run(
        Test.suite({ label: "live", layer: TestServices.live })([
          Test.test({ label: "t", layer: Layer.fresh(TestServices.layer) })(function*() {
            yield* Effect.logInfo("body-log").pipe(Effect.withSpan("work"))
            yield* Metric.update(queries, 2)
            return yield* Effect.fail("boom")
          })
        ])
      )
      const telemetry = TestTelemetry.of(Assert.present(TestReport.test(report, ["live", "t"])))
      Assert.equals(TestTelemetry.topology(telemetry).rows.map((row) => row.name), ["t", "body", "work"])
      Assert.equals(TestTelemetry.queryLogs(telemetry).rows.map((row) => row.text), ["body-log"])
      Assert.equals(TestTelemetry.summary(telemetry).metrics, [{ name: "db.queries", type: "sum", value: 2 }])
    })

    yield* Test.test("metrics round-trip through TestReport.Run JSON and SchemaBinary codecs")(function*() {
      for (const layer of [RpcSerialization.layerJson, RpcSerialization.layerSchemaBinary()]) {
        yield* Effect.gen(function*() {
          const { codecFor } = yield* RpcSerialization.RpcSerialization
          const report = yield* Test.run(
            Test.test("with-metrics")(function*() {
              yield* Metric.update(queries, 7)
              return yield* Effect.fail("boom")
            })
          )
          const serializedEvents = yield* Effect.forEach(report.events, (e) => TestEvent.serializeEvent(e, codecFor))
          let run = TestReport.update(TestReport.empty, {
            _tag: "RunStarted",
            jobs: [{ id: "m.etest.ts" }],
            timestamp: 1
          })
          run = TestReport.update(run, { _tag: "FileStarted", job: 0, id: "m.etest.ts", timestamp: 2 })
          for (const event of serializedEvents) {
            run = TestReport.update(run, { _tag: "FileEvent", job: 0, id: "m.etest.ts", event })
          }
          run = TestReport.update(run, { _tag: "FileEnded", job: 0, id: "m.etest.ts", timestamp: 3 })
          run = TestReport.update(run, { _tag: "RunEnded", timestamp: 4 })

          const runCodec = codecFor(TestReport.Run)
          const encoded = yield* Schema.encodeEffect(runCodec)(run)
          const decoded = yield* Schema.decodeUnknownEffect(runCodec)(encoded)
          const test = Assert.present(TestReport.test(decoded.files[0], ["with-metrics"]))
          const tel = yield* TestTelemetry.of(test, codecFor)
          const metric = tel.metrics.resourceMetrics[0].scopeMetrics[0].metrics[0]
          Assert.notHasProperty(metric, "description")
          const root = tel.traces.resourceSpans[0].scopeSpans[0].spans[0]
          Assert.strictEquals(Assert.present(metric.sum).dataPoints[0].timeUnixNano, root.endTimeUnixNano)
          Assert.equals(TestTelemetry.summary(tel).metrics, [{ name: "db.queries", type: "sum", value: 7 }])
        }).pipe(Effect.provide(layer))
      }
    })
  })

  yield* Test.suite("collect")(function*() {
    const reqs = Metric.counter("collect.reqs")

    yield* Test.test(
      "joins traces, logs, and metrics across files, suites, and attempts with file, project, and caller resource"
    )(function*() {
      const codecFor = RpcSerialization.json.codecFor
      let tries = 0
      const report1 = yield* Test.run(
        Test.suite("orders")([
          Test.beforeAll(Effect.logInfo("orders-setup")),
          Test.test({ label: "flaky", retries: 1 })(function*() {
            tries++
            yield* Metric.update(reqs, tries)
            yield* Effect.logInfo(`try-${tries}`).pipe(Effect.withSpan(`op-${tries}`))
            if (tries === 1) return yield* Effect.fail("first-fail")
          })
        ])
      )
      const report2 = yield* Test.run(
        Test.suite("billing")([
          Test.test("fails")(function*() {
            yield* Metric.update(reqs, 9)
            yield* Effect.logError("charge-failed").pipe(Effect.withSpan("charge"))
            return yield* Effect.fail("declined")
          })
        ])
      )

      const buildFileEvents = Effect.fnUntraced(function*(
        job: number,
        entry: { readonly id: string; readonly file: string; readonly project: string },
        report: TestReport.Report,
        runIn: TestReport.Run<TestAnnotation.Encoded>
      ) {
        let run = TestReport.update(runIn, {
          _tag: "FileStarted",
          job,
          id: entry.id,
          file: entry.file,
          project: entry.project,
          timestamp: 10
        })
        const events = yield* Effect.forEach(report.events, (e) => TestEvent.serializeEvent(e, codecFor))
        for (const event of events) {
          run = TestReport.update(run, { _tag: "FileEvent", job, id: entry.id, event })
        }
        return TestReport.update(run, { _tag: "FileEnded", job, id: entry.id, timestamp: 20 })
      })

      const job0 = { id: "orders.etest.ts", file: "test/orders.etest.ts", project: "unit" }
      const job1 = { id: "billing.etest.ts", file: "test/billing.etest.ts", project: "integration" }
      let run = TestReport.update(TestReport.empty, {
        _tag: "RunStarted",
        jobs: [job0, job1],
        timestamp: 1
      })
      run = yield* buildFileEvents(0, job0, report1, run)
      run = yield* buildFileEvents(1, job1, report2, run)
      run = TestReport.update(run, { _tag: "RunEnded", timestamp: 30 })

      const collected = yield* TestTelemetry.collect(run, codecFor, {
        serviceName: "shop-tests",
        serviceVersion: "1.2.3",
        attributes: { "deployment.environment": "ci" }
      })

      // 4 kept traces: orders suite + orders/flaky attempt 0 + billing suite + billing/fails attempt 0
      Assert.strictEquals(collected.traces.resourceSpans.length, 4)
      Assert.strictEquals(collected.logs.resourceLogs.length, 3)
      Assert.strictEquals(collected.metrics.resourceMetrics.length, 2)

      const ordersAttempt = Assert.present(
        collected.traces.resourceSpans.find((rs) =>
          attrMap(rs.resource.attributes)["test.case.name"] === "orders › flaky"
        )
      )
      const ordersRes = attrMap(ordersAttempt.resource.attributes)
      Assert.strictEquals(ordersRes["service.name"], "shop-tests")
      Assert.strictEquals(ordersRes["service.version"], "1.2.3")
      Assert.strictEquals(ordersRes["deployment.environment"], "ci")
      Assert.strictEquals(ordersRes["effect.test.file"], "test/orders.etest.ts")
      Assert.strictEquals(ordersRes["effect.test.project"], "unit")
      Assert.strictEquals(ordersRes["effect.test.attempt"], 0)

      const billingMetrics = Assert.present(
        collected.metrics.resourceMetrics.find((rm) =>
          attrMap(rm.resource.attributes)["test.case.name"] === "billing › fails"
        )
      )
      const billingRes = attrMap(billingMetrics.resource.attributes)
      Assert.strictEquals(billingRes["service.name"], "shop-tests")
      Assert.strictEquals(billingRes["effect.test.file"], "test/billing.etest.ts")
      Assert.strictEquals(billingRes["effect.test.project"], "integration")
      Assert.strictEquals(billingMetrics.scopeMetrics[0].metrics[0].sum?.dataPoints[0].asDouble, 9)
    })
  })

  yield* Test.suite("compare")(function*() {
    yield* Test.test(
      "aggregates counts and durations per span path, reports added/removed paths, and bounds by limit"
    )(function*() {
      const before: TestTelemetry.Telemetry = {
        traces: {
          resourceSpans: [{
            resource: { attributes: [], droppedAttributesCount: 0 },
            scopeSpans: [{
              scope: { name: "effect" },
              spans: [
                makeSpan("t", 0, 100, { spanId: "r" }),
                makeSpan("body", 0, 100, { spanId: "b", parentSpanId: "r" }),
                makeSpan("query", 10, 30, { spanId: "q1", parentSpanId: "b" }),
                makeSpan("query", 30, 50, { spanId: "q2", parentSpanId: "b" }),
                makeSpan("legacy", 50, 70, { spanId: "leg", parentSpanId: "b" })
              ]
            }]
          }]
        }
      }
      const after: TestTelemetry.Telemetry = {
        traces: {
          resourceSpans: [{
            resource: { attributes: [], droppedAttributesCount: 0 },
            scopeSpans: [{
              scope: { name: "effect" },
              spans: [
                makeSpan("t", 0, 200, { spanId: "r" }),
                makeSpan("body", 0, 200, { spanId: "b", parentSpanId: "r" }),
                makeSpan("query", 10, 110, { spanId: "q1", parentSpanId: "b" }),
                makeSpan("cache", 110, 125, { spanId: "c1", parentSpanId: "b" })
              ]
            }]
          }]
        }
      }

      const full = TestTelemetry.compare(before, after)
      Assert.strictEquals(full.total, 5)
      Assert.strictEquals(full.omitted, 0)
      Assert.equals(full.onlyBefore, [["t", "body", "legacy"]])
      Assert.equals(full.onlyAfter, [["t", "body", "cache"]])

      const queryRow = Assert.present(full.rows.find((r) => r.path.join("/") === "t/body/query"))
      Assert.strictEquals(queryRow.beforeCount, 2)
      Assert.strictEquals(queryRow.afterCount, 1)
      Assert.equals(queryRow.beforeDuration, Duration.millis(40))
      Assert.equals(queryRow.afterDuration, Duration.millis(100))

      const bounded = TestTelemetry.compare(before, after, { limit: 2 })
      Assert.strictEquals(bounded.rows.length, 2)
      Assert.strictEquals(bounded.total, 5)
      Assert.strictEquals(bounded.omitted, 3)
      // Largest delta is 100ms for ["t"] and ["t", "body"]
      Assert.equals(bounded.rows.map((r) => r.path), [["t"], ["t", "body"]])
    })
  })
})
