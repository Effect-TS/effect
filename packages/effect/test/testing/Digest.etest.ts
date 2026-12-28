import { Cause, Context, Duration, Effect, Exit, Layer, Schema } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation, TestFailure, TestModel } from "effect/testing"
import {
  TestCiReport,
  TestEvent,
  TestReport,
  TestReporter,
  TestRpc,
  TestRunner,
  TestTelemetry
} from "effect/testing/runner"

const codecFor = RpcSerialization.json.codecFor
const specsUrl = new URL("./fixtures/reporter/specs.ts", import.meta.url).href

const foldSpec = Effect.fnUntraced(function*(spec: Test.Spec<never>, file = "test/spec.test.ts") {
  const report = yield* Test.run(spec)
  const serialized = yield* Effect.forEach(report.events, (event) => TestEvent.serializeEvent(event, codecFor))
  const first = serialized[0]?.timestamp ?? 0
  const last = serialized.at(-1)?.timestamp ?? first
  const events: Array<TestEvent.RunEvent> = [
    { _tag: "RunStarted", jobs: [{ id: file, file, project: "unit" }], timestamp: first },
    { _tag: "FileStarted", job: 0, id: file, file, project: "unit", timestamp: first },
    ...serialized.map((event): TestEvent.RunEvent => ({ _tag: "FileEvent", job: 0, id: file, event })),
    { _tag: "FileEnded", job: 0, id: file, timestamp: last },
    { _tag: "RunEnded", timestamp: last }
  ]
  return events.reduce(TestReport.update, TestReport.empty)
})

const customNote = TestAnnotation.make<string>("test/CustomNote", {
  schema: Schema.String,
  initial: "",
  combine: (_, b) => b
})

export default Test.root("TestReport bounded views")(function*() {
  yield* Test.suite("digest")(function*() {
    yield* Test.test("captures structured AssertionError, user frames, trailing logs, and flaky tests")(function*() {
      const run = yield* foldSpec(
        Test.suite("math")(function*() {
          yield* Test.test("adds")(function*() {
            yield* Effect.log("line 1")
            yield* Effect.log("line 2")
            yield* Effect.log("line 3")
            Assert.strictEquals(2 + 2, 5)
          })
          yield* Test.test("passes")(Effect.void)
        })
      )

      const d = TestReport.digest(run, { maxLogs: 2 })
      Assert.strictEquals(d.state, "ended")
      Assert.equals([d.counts.files, d.counts.passed, d.counts.failed], [1, 1, 1])
      Assert.strictEquals(d.failures.length, 1)
      const fail = d.failures[0]
      Assert.strictEquals(fail.kind, "test")
      Assert.equals(fail.labels, ["math", "adds"])
      Assert.strictEquals(fail.error.name, "AssertionError")
      Assert.strictEquals(fail.error.actual, 4)
      Assert.strictEquals(fail.error.expected, 5)
      Assert.defined(fail.frames)
      Assert.isTrue(
        fail.frames.every((frame) => !frame.includes("node_modules") && !frame.includes("packages/effect/src"))
      )
      Assert.equals(fail.logs, { total: 3, last: ["INFO line 2", "INFO line 3"] })

      // Digest round-trips through JSON Schema
      const codec = Schema.toCodecJson(TestReport.Digest)
      const encoded = yield* Schema.encodeEffect(codec)(d)
      const decoded = yield* Schema.decodeUnknownEffect(codec)(encoded)
      Assert.equals(decoded, d)
    })

    yield* Test.test("round-trips a counterexample without advertising an unavailable replay")(function*() {
      const run = yield* foldSpec(Test.prop("oversized")([Schema.Literal(1)], () => false, { size: 100_001, runs: 1 }))
      const codec = Schema.toCodecJson(TestReport.Run)
      const wire = yield* Schema.encodeEffect(codec)(run)
      const restored = yield* Schema.decodeUnknownEffect(codec)(JSON.parse(JSON.stringify(wire)))
      const { error } = TestReport.digest(restored).failures[0]
      Assert.equals(error.input, [1])
      Assert.includes(error.message, "Replay unavailable")
      Assert.isUndefined(error.replay)
      Assert.isUndefined(error.check)
    })

    yield* Test.test("replays a minimal stateful failure from a serialized report")(function*() {
      class Counter extends Context.Service<Counter, { value: number }>()("Digest/Counter") {}
      const fixture = Layer.sync(Counter, () => ({ value: 0 }))
      const sequences = TestModel.commands({
        initial: 0,
        commands: [
          TestModel.command({
            name: "increment",
            next: (n: number) => n + 1,
            // The system loses the third increment.
            run: () => Counter.useSync((counter) => Math.min(2, ++counter.value)),
            postcondition: (n, _, exit) => Exit.isSuccess(exit) && exit.value === n + 1
          })
        ]
      })
      const run = yield* foldSpec(Test.model("counter")(sequences, { fixture, seed: 0, size: 20, runs: 1 }))
      const codec = Schema.toCodecJson(TestReport.Run)
      const wire = yield* Schema.encodeEffect(codec)(run)
      const restored = yield* Schema.decodeUnknownEffect(codec)(JSON.parse(JSON.stringify(wire)))
      const { error } = TestReport.digest(restored).failures[0]
      Assert.strictEquals(error.name, "CheckError")
      const diagnostic = Assert.present(error.diagnostic)
      Assert.equals(diagnostic.model?.exit, { _tag: "Success", value: 2 })
      Assert.equals([diagnostic.model?.step, diagnostic.model?.before, diagnostic.model?.after], [3, 2, 3])
      const detail = Assert.present(TestReport.show(restored, { labels: ["counter"] }))
      Assert.hasTag(detail, "Test")
      Assert.equals(detail.error?.diagnostic, diagnostic)
      for (const style of [TestReporter.plain, TestReporter.ansi]) {
        const rendered = TestReporter.failure(TestReport.digest(restored).failures[0], { style })
        Assert.includes(rendered, "Model falsified at step 3 \"increment\" (Postcondition)")
        Assert.includes(rendered, "Model: 2 → 3")
      }
      for (const text of [TestCiReport.githubSummary(restored), TestCiReport.junit(restored)]) {
        Assert.includes(text, "Model falsified at step 3")
        Assert.notIncludes(text, "Shrunk input")
        Assert.notIncludes(text, "Replay:")
      }
      const replay = Assert.present(error.replay)
      const repeated = yield* foldSpec(Test.model("counter")(sequences, { fixture, replay }))
      const again = TestReport.digest(repeated).failures[0].error
      Assert.strictEquals(again.replay, replay)
      Assert.equals(again.input, error.input)
      const expected = Array.from({ length: 3 }, () => "increment")
      Assert.hasProperty(error.input, "sequence")
      Assert.hasProperty(error.input.sequence, "steps")
      const steps = error.input.sequence.steps
      Assert.isArray(steps)
      Assert.equals(
        steps.map((step) => {
          Assert.hasProperty(step, "command")
          return step.command
        }),
        expected
      )
    })

    yield* Test.test("leaves the runtime's frames out, with or without a function name")(function*() {
      const error = new Error("boom")
      error.stack = [
        "Error: boom",
        "    at check (/repo/test/spec.test.ts:3:9)",
        "    at async /repo/test/spec.test.ts:7:5",
        "    at async node:internal/modules/esm/loader:650:26",
        "    at ModuleLoader.import (node:internal/modules/esm/loader:540:24)",
        "    at /repo/node_modules/some-lib/index.js:1:1"
      ].join("\n")
      const run = yield* foldSpec(Test.test("throws")(Effect.die(error)))

      Assert.equals(TestReport.digest(run, { root: "/repo" }).failures[0].frames, [
        "test/spec.test.ts:3:9",
        "test/spec.test.ts:7:5"
      ])
    })

    yield* Test.test("keeps startup identity and unsettled timeouts in encoded failure summaries")(function*() {
      const errors = [
        new TestFailure.WorkerStartupError({
          phase: "environment",
          specifier: "consumer/dom",
          detail: "missing Layer"
        }),
        new TestFailure.TimeoutError({ phase: "test", timeout: Duration.millis(30), unsettled: true })
      ]
      const run = {
        ...TestReport.empty,
        status: "ended" as const,
        files: errors.map((error, job) => ({
          _tag: "File" as const,
          job,
          id: String(job),
          status: "failed" as const,
          failure: Cause.fail(error)
        }))
      }
      const codec = Schema.toCodecJson(TestReport.Run)
      const restored = Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(run))
      const failures = TestReport.digest(restored).failures
      const encode = Schema.encodeSync(TestReport.ErrorSummary)
      Assert.equals(encode(failures[0].error).startup, { phase: "environment", specifier: "consumer/dom" })
      Assert.isTrue(encode(failures[1].error).unsettled === true)
    })

    yield* Test.test("collapses a failed beforeAll into one suite failure with sameCause and suite logs")(function*() {
      const run = yield* foldSpec(
        Test.suite("orders")(function*() {
          yield* Test.beforeAll(
            Effect.andThen(
              Effect.log("connecting to db"),
              Effect.fail(new TestFailure.TimeoutError({ timeout: Duration.seconds(30), phase: "setup" }))
            )
          )
          yield* Test.test("create")(Effect.void)
          yield* Test.test("update")(Effect.void)
          yield* Test.test("delete")(Effect.void)
          yield* Test.test("list")(Effect.void)
        }),
        "test/db.test.ts"
      )

      const d = TestReport.digest(run, { maxSameCause: 2 })
      Assert.strictEquals(d.counts.failed, 4)
      Assert.strictEquals(d.failures.length, 1)
      const fail = d.failures[0]
      Assert.strictEquals(fail.kind, "suite")
      Assert.equals(fail.labels, ["orders"])
      Assert.strictEquals(fail.error.name, "TimeoutError")
      Assert.strictEquals(fail.error.phase, "setup")
      Assert.equals(fail.sameCause, {
        total: 4,
        first: [["orders", "create"], ["orders", "update"]]
      })
      Assert.equals(fail.logs, { total: 1, last: ["INFO connecting to db"] })

      const rendered = TestReporter.failure(fail)
      Assert.includes(rendered, "same cause across 4 tests: orders > create, orders > update, … (+2 more)")
    })

    yield* Test.test("bounds failure entries with omittedFailures and reports running tests with forMs")(function*() {
      const run: TestReport.Run<TestAnnotation.Encoded> = {
        _tag: "Run",
        version: 1,
        status: "running",
        startedAt: 1000,
        files: [{
          _tag: "File",
          job: 0,
          id: "slow.test.ts",
          file: "slow.test.ts",
          status: "running",
          startedAt: 1000,
          root: {
            _tag: "Suite",
            id: "s",
            labels: ["s"],
            status: "running",
            annotations: {},
            children: [
              {
                _tag: "Test",
                id: "f1",
                labels: ["s", "f1"],
                settings: {},
                status: "failed",
                result: { _tag: "Failed", cause: Cause.fail(new Error("err 1")) },
                annotations: {},
                attempts: []
              },
              {
                _tag: "Test",
                id: "f2",
                labels: ["s", "f2"],
                settings: {},
                status: "failed",
                result: { _tag: "Failed", cause: Cause.fail(new Error("err 2")) },
                annotations: {},
                attempts: []
              },
              {
                _tag: "Test",
                id: "r1",
                labels: ["s", "syncs"],
                settings: {},
                status: "running",
                annotations: {},
                attempts: [],
                startedAt: 2000
              }
            ]
          }
        }]
      }

      const d = TestReport.digest(run, { now: 5000, maxFailures: 1 })
      Assert.strictEquals(d.state, "running")
      Assert.strictEquals(d.durationMs, 4000)
      Assert.strictEquals(d.failures.length, 1)
      Assert.strictEquals(d.omittedFailures, 1)
      Assert.equals(d.running, [{ file: "slow.test.ts", job: 0, labels: ["s", "syncs"], forMs: 3000 }])
    })
  })

  yield* Test.suite("search")(function*() {
    yield* Test.test("filters by status (including flaky), file, labels, and paginates with a cursor")(function*() {
      const run = yield* TestRunner.run([
        { id: specsUrl, file: "fixtures/reporter/specs.ts", project: "unit" }
      ]).pipe(Effect.provide(TestRpc.layerWorkersInProcess()))

      const flakyPage = TestReport.search(run, { status: ["flaky"] })
      Assert.strictEquals(flakyPage.total, 1)
      Assert.strictEquals(flakyPage.items[0].flaky, true)
      Assert.equals(flakyPage.items[0].labels, ["reporter", "passes on its retry"])

      const labelPage = TestReport.search(run, { labels: "DRAWS" })
      Assert.strictEquals(labelPage.total, 1)
      Assert.strictEquals(labelPage.items[0].status, "failed")
      Assert.defined(labelPage.items[0].error)

      // Paginate through all tests, 2 per page
      const page1 = TestReport.search(run, { limit: 2 })
      Assert.strictEquals(page1.items.length, 2)
      Assert.greaterThan(page1.remaining, 0)
      const cursor = Assert.present(page1.nextCursor)
      const page2 = TestReport.search(run, { limit: 2, cursor })
      Assert.strictEquals(page2.items.length, 2)
      Assert.notStrictEquals(page2.items[0].id, page1.items[0].id)

      const codec = Schema.toCodecJson(TestReport.SearchPage)
      const roundTripped = yield* Schema.decodeUnknownEffect(codec)(yield* Schema.encodeEffect(codec)(page1))
      Assert.equals(roundTripped, page1)
    })
  })

  yield* Test.suite("show")(function*() {
    yield* Test.test("shows a test with every earlier attempt, logs, tags, settings and custom annotations")(
      function*() {
        let count = 0
        const run = yield* foldSpec(
          Test.suite("s")(function*() {
            yield* Test.test({ label: "retries", retries: 1, tags: ["db"], telemetry: "always" })(function*() {
              count++
              yield* Effect.log(`attempt ${count}`)
              yield* TestAnnotation.record(customNote, `note-${count}`)
              if (count === 1) return yield* Effect.fail(new Error("first failed"))
            })
          })
        )

        const detail = Assert.present(
          TestReport.show(run, { file: "test/spec.test.ts", labels: ["s", "retries"] })
        )
        Assert.hasTag(detail, "Test")
        Assert.strictEquals(detail.flaky, true)
        Assert.equals(detail.tags, ["db"])
        Assert.strictEquals(detail.settings.retries, 1)
        Assert.strictEquals(detail.settings.telemetry, "always")
        Assert.equals(detail.logs.map((row) => row.text), ["attempt 2"])
        Assert.strictEquals(detail.annotations[customNote.id], "note-2")
        Assert.strictEquals(detail.attempts.length, 1)
        Assert.strictEquals(detail.attempts[0].status, "failed")
        Assert.strictEquals(detail.attempts[0].error?.message, "first failed")
        Assert.equals(detail.attempts[0].logs.map((row) => row.text), ["attempt 1"])

        // Suite and file details
        const suiteDetail = Assert.present(TestReport.show(run, { file: "test/spec.test.ts", labels: ["s"] }))
        Assert.hasTag(suiteDetail, "Suite")
        Assert.strictEquals(suiteDetail.counts.passed, 1)

        const fileDetail = Assert.present(TestReport.show(run, { job: 0 }))
        Assert.hasTag(fileDetail, "File")
        Assert.strictEquals(fileDetail.counts.passed, 1)

        Assert.isUndefined(TestReport.show(run, { file: "missing.ts" }))
        Assert.isUndefined(TestReport.show(run, {}))

        const codec = Schema.toCodecJson(TestReport.Detail)
        const roundTripped = yield* Schema.decodeUnknownEffect(codec)(yield* Schema.encodeEffect(codec)(detail))
        Assert.equals(roundTripped, detail)
      }
    )

    yield* Test.test("reads logs from the captured telemetry and leaves its raw payloads out")(function*() {
      const run = yield* foldSpec(
        Test.suite("s")(function*() {
          yield* Test.beforeAll(Effect.log("suite setup"))
          yield* Test.test({ label: "fails", retries: 1 })(function*() {
            yield* Effect.withSpan(Effect.log("inside a span"), "work")
            yield* Effect.logWarning("last words")
            return yield* Effect.fail(new Error("boom"))
          })
        })
      )
      const telemetryIds = [TestTelemetry.traces.id, TestTelemetry.logs.id, TestTelemetry.metrics.id]

      const detail = Assert.present(TestReport.show(run, { labels: ["s", "fails"] }, { maxLogs: 1 }))
      Assert.hasTag(detail, "Test")
      Assert.equals(detail.logs.map((row) => [row.severity, row.text]), [["Warn", "last words"]])
      Assert.strictEquals(detail.omittedLogs, 1)
      Assert.strictEquals(detail.attempts.length, 1)
      Assert.equals(detail.attempts[0].logs.map((row) => row.text), ["last words"])
      for (const annotations of [detail.annotations, detail.attempts[0].annotations]) {
        Assert.isTrue(telemetryIds.every((id) => !Object.hasOwn(annotations, id)))
      }

      const suiteDetail = Assert.present(TestReport.show(run, { labels: ["s"] }))
      Assert.hasTag(suiteDetail, "Suite")
      Assert.equals(suiteDetail.logs.map((row) => row.text), ["suite setup"])
      Assert.isTrue(telemetryIds.every((id) => !Object.hasOwn(suiteDetail.annotations, id)))

      // The raw OTLP payloads are in the run, but in neither view
      const raw = JSON.stringify(run.files[0].root)
      Assert.includes(raw, "resourceSpans")
      for (const view of [detail, suiteDetail]) {
        const json = JSON.stringify(Schema.encodeSync(Schema.toCodecJson(TestReport.Detail))(view))
        Assert.isFalse(json.includes("resourceSpans") || json.includes("resourceLogs"))
      }
    })
  })
})
