import { Cause, Duration, Effect, Schema } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation } from "effect/testing"
import { makeAccumulator } from "effect/testing/internal/reportFold"
import { TestEvent, type TestExecutor, TestReport, TestResult, TestTelemetry } from "effect/testing/runner"
import { failed } from "./support.ts"

const codecFor = RpcSerialization.json.codecFor

type Run = TestReport.Run<TestAnnotation.Encoded>

const fileEvent = (event: TestEvent.PartialEvent, job = 0, id = "file.etest.ts"): TestEvent.FileEvent => ({
  _tag: "FileEvent",
  job,
  id,
  event
})

const foldEvents = (events: ReadonlyArray<TestEvent.RunEvent>, initial: Run = TestReport.empty): Run => {
  const accumulator = makeAccumulator(initial)
  let expected = initial
  const saved: Array<readonly [Run, Run]> = []
  for (const [index, event] of events.entries()) {
    expected = TestReport.update(expected, event)
    accumulator.push(event)
    Assert.equals(accumulator.current, expected)
    if (index % 3 === 1) saved.push([accumulator.snapshot(), expected])
  }
  for (const [snapshot, prefix] of saved) Assert.equals(snapshot, prefix)
  return expected
}

// The run of one file, folded from the events of a spec that ran in this
// process, serialized as a worker serializes them
const foldSpec = Effect.fnUntraced(function*(
  spec: Test.Spec<never>,
  options?: TestExecutor.RunOptions
) {
  const report = yield* Test.run(spec, options)
  const serialized = yield* Effect.forEach(report.events, (event) => TestEvent.serializeEvent(event, codecFor))
  const firstTimestamp = serialized[0]?.timestamp ?? 0
  const lastTimestamp = serialized[serialized.length - 1]?.timestamp ?? firstTimestamp
  const runEvents: Array<TestEvent.RunEvent> = [
    {
      _tag: "RunStarted",
      jobs: [{ id: "spec.etest.ts", file: "spec.etest.ts", project: "unit" }],
      timestamp: firstTimestamp
    },
    {
      _tag: "FileStarted",
      job: 0,
      id: "spec.etest.ts",
      file: "spec.etest.ts",
      project: "unit",
      timestamp: firstTimestamp
    },
    ...serialized.map((event) => fileEvent(event, 0, "spec.etest.ts")),
    { _tag: "FileEnded", job: 0, id: "spec.etest.ts", timestamp: lastTimestamp },
    { _tag: "RunEnded", timestamp: lastTimestamp }
  ]
  return foldEvents(runEvents)
})

const testNode = (
  id: string,
  labels: ReadonlyArray<string>,
  selected = true
): TestEvent.Node<TestAnnotation.Encoded> => ({
  _tag: "Test",
  id,
  labels,
  selected,
  annotations: {},
  settings: {}
})

const sampleRoot: TestEvent.Node<TestAnnotation.Encoded> = {
  _tag: "Suite",
  id: "",
  labels: ["math"],
  selected: true,
  children: [testNode("0", ["math", "adds"]), testNode("1", ["math", "excluded"], false)]
}

const testEnded = (
  id: string,
  labels: ReadonlyArray<string>,
  result: TestResult.Result,
  timestamp: number,
  duration = Duration.zero
): TestEvent.PartialEvent => ({
  _tag: "TestEnded",
  id,
  labels,
  result,
  duration,
  annotations: {},
  attempts: [],
  timestamp
})

const failure = (message: string) => Cause.fail(new Error(message))

// What each reason of a cause says: an error's message, or the value itself
const messagesOf = (cause: Cause.Cause<unknown>): ReadonlyArray<string> =>
  cause.reasons.map((reason) => {
    const value = Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : reason
    return value instanceof Error ? value.message : String(value)
  })

// Every suite and test of a file as `labels status`, in the order of the tree,
// a spec still to be made as `<labels>`
const statuses = (file: TestReport.File<TestAnnotation.Encoded> | undefined): ReadonlyArray<string> =>
  file === undefined ? [] : Array.from(
    TestReport.walk(file),
    (node) =>
      node._tag === "Dynamic"
        ? `<${node.labels.join(" › ")}>`
        : `${node._tag} ${node.labels.join(" › ")} ${node.status}`
  )

export default Test.root("TestReport.Run")(function*() {
  yield* Test.test("folding a completed pair preserves snapshots and matches individual updates")(function*() {
    const labels = ["math", "adds"]
    const start = fileEvent({ _tag: "TestStarted", id: "0", labels, annotations: { start: true }, timestamp: 2 })
    const end = testEnded("0", labels, { _tag: "Succeeded" }, 3, Duration.millis(1))
    const finished = fileEvent(end)
    const initial = foldEvents([fileEvent({ _tag: "Discovered", root: sampleRoot, timestamp: 1 })])
    const accumulator = makeAccumulator(initial)
    const before = accumulator.snapshot()
    for (
      const other of [
        undefined,
        start,
        fileEvent(end, 1),
        fileEvent(end, 0, "other.ts"),
        fileEvent(testEnded("1", labels, { _tag: "Succeeded" }, 3)),
        fileEvent(testEnded("0", [...labels], { _tag: "Succeeded" }, 3)),
        fileEvent(testEnded("0", labels, { _tag: "Failed", cause: failure("boom") }, 3))
      ]
    ) {
      Assert.strictEquals(accumulator.tryPushPair(start, other), false)
      Assert.strictEquals(accumulator.current, before)
    }
    const expected = foldEvents([start, finished], initial)
    Assert.strictEquals(accumulator.tryPushPair(start, finished), true)
    Assert.equals(accumulator.snapshot(), expected)
    Assert.strictEquals(TestReport.test(before.files[0], "0")?.status, "pending")
  })

  yield* Test.suite("lifecycle transitions")(function*() {
    const discovered = foldEvents([
      { _tag: "RunStarted", jobs: [{ id: "a.etest.ts", file: "a.etest.ts", project: "p" }], timestamp: 100 },
      { _tag: "FileStarted", job: 0, id: "a.etest.ts", file: "a.etest.ts", project: "p", timestamp: 110 },
      fileEvent({ _tag: "Discovered", root: sampleRoot, timestamp: 120 }, 0, "a.etest.ts")
    ])

    const runningSuite = TestReport.update(
      discovered,
      fileEvent({ _tag: "SuiteStarted", id: "", labels: ["math"], timestamp: 130 }, 0, "a.etest.ts")
    )

    const runningTest = TestReport.update(
      runningSuite,
      fileEvent(
        { _tag: "TestStarted", id: "0", labels: ["math", "adds"], annotations: {}, timestamp: 140 },
        0,
        "a.etest.ts"
      )
    )

    const transitions: ReadonlyArray<{
      readonly name: string
      readonly before: Run
      readonly event: TestEvent.RunEvent
      readonly check: (after: Run) => void
    }> = [
      {
        name: "RunStarted sets startedAt and queues jobs",
        before: TestReport.empty,
        event: { _tag: "RunStarted", jobs: [{ id: "a.etest.ts", project: "p" }], timestamp: 100 },
        check: (after) => {
          Assert.strictEquals(after.startedAt, 100)
          Assert.isUndefined(after.endedAt)
          Assert.strictEquals(after.files[0]?.status, "queued")
          Assert.strictEquals(after.files[0]?.project, "p")
        }
      },
      {
        name: "FileStarted marks the file running with startedAt",
        before: TestReport.update(TestReport.empty, {
          _tag: "RunStarted",
          jobs: [{ id: "a.etest.ts", file: "a.etest.ts", project: "p" }],
          timestamp: 100
        }),
        event: { _tag: "FileStarted", job: 0, id: "a.etest.ts", file: "a.etest.ts", project: "p", timestamp: 110 },
        check: (after) => {
          const file = after.files[0]
          Assert.strictEquals(file.status, "running")
          Assert.strictEquals(file.startedAt, 110)
          Assert.isUndefined(file.endedAt)
        }
      },
      {
        name: "SuiteStarted marks the suite running with startedAt",
        before: discovered,
        event: fileEvent({ _tag: "SuiteStarted", id: "", labels: ["math"], timestamp: 130 }, 0, "a.etest.ts"),
        check: (after) => {
          const suite = Assert.present(TestReport.suite(after.files[0], ""))
          Assert.strictEquals(suite.status, "running")
          Assert.strictEquals(suite.startedAt, 130)
          Assert.isUndefined(suite.endedAt)
        }
      },
      {
        name: "TestStarted marks the test running with startedAt",
        before: runningSuite,
        event: fileEvent(
          { _tag: "TestStarted", id: "0", labels: ["math", "adds"], annotations: {}, timestamp: 140 },
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const test = Assert.present(TestReport.test(after.files[0], "0"))
          Assert.strictEquals(test.status, "running")
          Assert.strictEquals(test.startedAt, 140)
          Assert.isUndefined(test.endedAt)
        }
      },
      {
        name: "TestEnded with Succeeded marks the test passed with endedAt and duration",
        before: runningTest,
        event: fileEvent(
          testEnded("0", ["math", "adds"], TestResult.succeeded, 155, Duration.millis(15)),
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const test = Assert.present(TestReport.test(after.files[0], "0"))
          Assert.strictEquals(test.status, "passed")
          Assert.strictEquals(test.startedAt, 140)
          Assert.strictEquals(test.endedAt, 155)
          Assert.equals(test.duration, Duration.millis(15))
          Assert.equals(test.result, TestResult.succeeded)
        }
      },
      {
        name: "TestEnded with Ignored marks the test ignored",
        before: runningTest,
        event: fileEvent(testEnded("0", ["math", "adds"], TestResult.ignored, 145), 0, "a.etest.ts"),
        check: (after) => {
          const test = Assert.present(TestReport.test(after.files[0], "0"))
          Assert.strictEquals(test.status, "ignored")
          Assert.strictEquals(test.endedAt, 145)
        }
      },
      {
        name: "SuiteEnded marks a running suite ended with endedAt",
        before: runningSuite,
        event: fileEvent(
          { _tag: "SuiteEnded", id: "", labels: ["math"], annotations: {}, timestamp: 160 },
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const suite = Assert.present(TestReport.suite(after.files[0], ""))
          Assert.strictEquals(suite.status, "ended")
          Assert.strictEquals(suite.startedAt, 130)
          Assert.strictEquals(suite.endedAt, 160)
        }
      },
      {
        name: "FileEnded marks a non-failed file passed with endedAt",
        before: runningSuite,
        event: { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 170 },
        check: (after) => {
          const file = after.files[0]
          Assert.strictEquals(file.status, "passed")
          Assert.strictEquals(file.startedAt, 110)
          Assert.strictEquals(file.endedAt, 170)
        }
      },
      {
        name: "RunEnded sets endedAt on the run",
        before: discovered,
        event: { _tag: "RunEnded", timestamp: 200 },
        check: (after) => {
          Assert.strictEquals(after.startedAt, 100)
          Assert.strictEquals(after.endedAt, 200)
        }
      }
    ]

    for (const row of transitions) {
      yield* Test.test(row.name)(function*() {
        row.check(TestReport.update(row.before, row.event))
      })
    }

    yield* Test.test("folding a real run records file, suite and test statuses and timestamps")(function*() {
      const run = yield* foldSpec(
        Test.suite("math")([
          Test.test("adds")(Effect.void),
          Test.test({ label: "skipped", ignore: true })(Effect.void)
        ])
      )

      const file = run.files[0]
      Assert.strictEquals(file.status, "passed")
      Assert.strictEquals(file.file, "spec.etest.ts")
      Assert.strictEquals(file.project, "unit")
      Assert.defined(file.startedAt)
      Assert.defined(file.endedAt)
      const suite = TestReport.suite(file, ["math"])
      Assert.strictEquals(suite?.status, "ended")
      Assert.defined(suite?.startedAt)
      Assert.defined(suite?.endedAt)
      const adds = TestReport.test(file, ["math", "adds"])
      Assert.strictEquals(adds?.status, "passed")
      Assert.defined(adds?.startedAt)
      Assert.defined(adds?.endedAt)
      Assert.defined(adds?.duration)
      Assert.strictEquals(TestReport.test(file, ["math", "skipped"])?.status, "ignored")
    })
  })

  yield* Test.suite("discovery and selection")(function*() {
    yield* Test.test("once discovered, selected tests are pending and unselected tests are excluded")(function*() {
      const report = yield* Test.run(
        Test.suite("root")(function*() {
          yield* Test.suite("kept")(function*() {
            yield* Test.test({ label: "pick me", tags: ["yes"] })(Effect.void)
            yield* Test.test("leave out")(Effect.void)
          })
          yield* Test.suite("dropped")([Test.test("also out")(Effect.void)])
        }),
        { select: { tags: ["yes"] } }
      )

      const discovered = yield* TestEvent.serializeEvent(report.events[0], codecFor)
      const run = foldEvents([
        { _tag: "FileStarted", job: 0, id: "spec.etest.ts", timestamp: 1 },
        fileEvent(discovered, 0, "spec.etest.ts")
      ])

      Assert.equals(statuses(run.files[0]), [
        "Suite root pending",
        "Suite root › kept pending",
        "Test root › kept › pick me pending",
        "Test root › kept › leave out excluded",
        "Suite root › dropped excluded",
        "Test root › dropped › also out excluded"
      ])
    })

    yield* Test.test("a discovered test holds its declared annotations and the settings it overrides")(function*() {
      const run = yield* foldSpec(
        Test.suite({ label: "s", timeout: "5 seconds" })([
          Test.test({ label: "t", tags: ["db"], retries: 2 })(Effect.void)
        ]),
        { select: { tags: ["none"] } }
      )
      const test = Assert.present(TestReport.test(run.files[0], ["s", "t"]))
      Assert.strictEquals(test.status, "excluded")
      Assert.equals(yield* TestAnnotation.decode(test.annotations, TestAnnotation.tagged, codecFor), ["db"])
      Assert.strictEquals(test.settings.retries, 2)
      Assert.equals(test.settings.timeout!, Duration.seconds(5))
    })
  })

  yield* Test.suite("unfinished tests and files")(function*() {
    yield* Test.test(
      "when a file ends, selected tests that never ran become skipped while excluded ones stay excluded"
    )(
      function*() {
        const root: TestEvent.Node<TestAnnotation.Encoded> = {
          _tag: "Suite",
          id: "",
          labels: ["s"],
          selected: true,
          children: [
            testNode("0", ["s", "ran"]),
            {
              _tag: "Suite",
              id: "1",
              labels: ["s", "late"],
              selected: true,
              children: [testNode("1/0", ["s", "late", "never-ran"])]
            },
            testNode("2", ["s", "excluded"], false)
          ]
        }

        const run = foldEvents([
          { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 1 },
          fileEvent({ _tag: "Discovered", root, timestamp: 2 }, 0, "a.etest.ts"),
          fileEvent({ _tag: "SuiteStarted", id: "", labels: ["s"], timestamp: 3 }, 0, "a.etest.ts"),
          fileEvent(
            { _tag: "TestStarted", id: "0", labels: ["s", "ran"], annotations: {}, timestamp: 4 },
            0,
            "a.etest.ts"
          ),
          fileEvent(testEnded("0", ["s", "ran"], TestResult.succeeded, 5, Duration.millis(1)), 0, "a.etest.ts"),
          fileEvent({ _tag: "SuiteEnded", id: "", labels: ["s"], annotations: {}, timestamp: 6 }, 0, "a.etest.ts"),
          { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 7 }
        ])

        Assert.equals(statuses(run.files[0]), [
          "Suite s ended",
          "Test s › ran passed",
          "Suite s › late skipped",
          "Test s › late › never-ran skipped",
          "Test s › excluded excluded"
        ])
      }
    )

    yield* Test.test("a run lists its files queued in order, and those never started end skipped")(function*() {
      const started = TestReport.update(TestReport.empty, {
        _tag: "RunStarted",
        jobs: [
          { id: "first.etest.ts", file: "first.etest.ts" },
          { id: "second.etest.ts", file: "second.etest.ts" },
          { id: "third.etest.ts", file: "third.etest.ts" }
        ],
        timestamp: 10
      })

      Assert.equals(
        started.files.map((file) => [file.job, file.id, file.status]),
        [
          [0, "first.etest.ts", "queued"],
          [1, "second.etest.ts", "queued"],
          [2, "third.etest.ts", "queued"]
        ]
      )

      const ended = foldEvents([
        { _tag: "FileStarted", job: 0, id: "first.etest.ts", file: "first.etest.ts", timestamp: 11 },
        { _tag: "FileEnded", job: 0, id: "first.etest.ts", timestamp: 12 },
        { _tag: "RunEnded", timestamp: 13 }
      ], started)

      Assert.equals(
        ended.files.map((file) => [file.job, file.id, file.status]),
        [
          [0, "first.etest.ts", "passed"],
          [1, "second.etest.ts", "skipped"],
          [2, "third.etest.ts", "skipped"]
        ]
      )
    })

    yield* Test.test("files of a run that did not list them are kept in the order they started")(function*() {
      const run = foldEvents([
        { _tag: "FileStarted", job: 1, id: "b.etest.ts", timestamp: 1 },
        { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 2 },
        { _tag: "FileEnded", job: 1, id: "b.etest.ts", timestamp: 3 }
      ])
      Assert.equals(run.files.map((file) => [file.job, file.id, file.status]), [
        [1, "b.etest.ts", "passed"],
        [0, "a.etest.ts", "running"]
      ])
    })
  })

  yield* Test.suite("failures and summary")(function*() {
    const root: TestEvent.Node<TestAnnotation.Encoded> = {
      _tag: "Suite",
      id: "",
      labels: ["s"],
      selected: true,
      children: [testNode("0", ["s", "fails"])]
    }
    const failureCases: ReadonlyArray<{
      readonly name: string
      readonly events: ReadonlyArray<TestEvent.RunEvent>
      readonly expected: string
    }> = [
      {
        name: "a failed test fails the file and is listed as a Test failure",
        events: [
          { _tag: "FileStarted", job: 0, id: "f.etest.ts", timestamp: 1 },
          fileEvent({ _tag: "Discovered", root, timestamp: 2 }, 0, "f.etest.ts"),
          fileEvent(testEnded("0", ["s", "fails"], TestResult.failed(failure("bad")), 3), 0, "f.etest.ts"),
          { _tag: "FileEnded", job: 0, id: "f.etest.ts", timestamp: 4 }
        ],
        expected: "Test s › fails"
      },
      {
        name: "a failed suite fails the suite and the file and is listed as a Suite failure",
        events: [
          { _tag: "FileStarted", job: 0, id: "f.etest.ts", timestamp: 1 },
          fileEvent({ _tag: "Discovered", root, timestamp: 2 }, 0, "f.etest.ts"),
          fileEvent({ _tag: "SuiteStarted", id: "", labels: ["s"], timestamp: 3 }, 0, "f.etest.ts"),
          fileEvent(testEnded("0", ["s", "fails"], TestResult.succeeded, 4), 0, "f.etest.ts"),
          fileEvent(
            { _tag: "SuiteFailed", id: "", labels: ["s"], cause: failure("afterAll"), timestamp: 5 },
            0,
            "f.etest.ts"
          ),
          fileEvent({ _tag: "SuiteEnded", id: "", labels: ["s"], annotations: {}, timestamp: 6 }, 0, "f.etest.ts"),
          { _tag: "FileEnded", job: 0, id: "f.etest.ts", timestamp: 7 }
        ],
        expected: "Suite s"
      },
      {
        name: "a failed file fails the file and is listed as a File failure",
        events: [
          { _tag: "FileStarted", job: 0, id: "f.etest.ts", timestamp: 1 },
          { _tag: "FileFailed", job: 0, id: "f.etest.ts", cause: failure("load failed"), timestamp: 2 },
          { _tag: "FileEnded", job: 0, id: "f.etest.ts", timestamp: 3 }
        ],
        expected: "File f.etest.ts"
      }
    ]

    for (const row of failureCases) {
      yield* Test.test(row.name)(function*() {
        const run = foldEvents(row.events)
        Assert.strictEquals(run.files[0]?.status, "failed")
        const summary = TestReport.summarize(run)
        Assert.strictEquals(summary.failed, 1)
        Assert.equals(failed(summary), [row.expected])
        // the failure is in its file
        Assert.strictEquals(summary.failures[0].file, run.files[0])
      })
    }

    yield* Test.test("a suite that failed stays failed once it ends")(function*() {
      const run = foldEvents(failureCases[1].events)
      const suite = Assert.present(TestReport.suite(run.files[0], ""))
      Assert.strictEquals(suite.status, "failed")
      Assert.strictEquals(suite.endedAt, 6)
      Assert.equals(messagesOf(Assert.present(suite.failure)), ["afterAll"])
    })

    yield* Test.test("summarize counts passed, ignored, skipped, excluded and all failure kinds")(function*() {
      const root: TestEvent.Node<TestAnnotation.Encoded> = {
        _tag: "Suite",
        id: "",
        labels: ["s"],
        selected: true,
        children: [
          testNode("0", ["s", "p"]),
          testNode("1", ["s", "i"]),
          testNode("2", ["s", "f"]),
          testNode("3", ["s", "sk"]),
          testNode("4", ["s", "ex"], false)
        ]
      }

      const run = foldEvents([
        { _tag: "RunStarted", jobs: [{ id: "a.etest.ts" }, { id: "b.etest.ts" }], timestamp: 1 },
        { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 2 },
        fileEvent({ _tag: "Discovered", root, timestamp: 3 }, 0, "a.etest.ts"),
        fileEvent(testEnded("0", ["s", "p"], TestResult.succeeded, 4), 0, "a.etest.ts"),
        fileEvent(testEnded("1", ["s", "i"], TestResult.ignored, 5), 0, "a.etest.ts"),
        fileEvent(testEnded("2", ["s", "f"], TestResult.failed(failure("t")), 6), 0, "a.etest.ts"),
        fileEvent(
          { _tag: "SuiteFailed", id: "", labels: ["s"], cause: failure("suite"), timestamp: 7 },
          0,
          "a.etest.ts"
        ),
        { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 8 },
        { _tag: "FileStarted", job: 1, id: "b.etest.ts", timestamp: 9 },
        { _tag: "FileFailed", job: 1, id: "b.etest.ts", cause: failure("file"), timestamp: 10 },
        { _tag: "FileEnded", job: 1, id: "b.etest.ts", timestamp: 11 },
        { _tag: "RunEnded", timestamp: 12 }
      ])

      const summary = TestReport.summarize(run)
      Assert.strictEquals(summary.passed, 1)
      Assert.strictEquals(summary.ignored, 1)
      Assert.strictEquals(summary.skipped, 1)
      Assert.strictEquals(summary.excluded, 1)
      Assert.strictEquals(summary.failed, 3)
      Assert.equals(failed(summary), ["Test s › f", "Suite s", "File b.etest.ts"])
      // a file of the run has a summary of its own
      Assert.equals(failed(TestReport.summarize(run.files[1])), ["File b.etest.ts"])
    })

    yield* Test.test("an event of a node the tree does not hold changes nothing")(function*() {
      const before = foldEvents([
        { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 1 },
        fileEvent({ _tag: "Discovered", root: sampleRoot, timestamp: 2 }, 0, "a.etest.ts")
      ])
      const after = TestReport.update(
        before,
        fileEvent(testEnded("9", ["math", "unknown"], TestResult.failed(failure("lost")), 3), 0, "a.etest.ts")
      )
      Assert.equals(after, before)
    })
  })

  yield* Test.suite("failed setup, dynamic specs and suite output")(function*() {
    yield* Test.test("a test whose beforeAll failed ends failed without having started")(function*() {
      const run = yield* foldSpec(
        Test.suite("db")(function*() {
          yield* Test.beforeAll(Effect.fail("db down"))
          yield* Test.test("first")(Effect.void)
          yield* Test.test("second")(Effect.void)
        })
      )

      const file = run.files[0]
      Assert.strictEquals(file.status, "failed")
      for (const label of ["first", "second"]) {
        const test = Assert.present(TestReport.test(file, ["db", label]))
        Assert.strictEquals(test.status, "failed")
        Assert.isUndefined(test.startedAt)
        Assert.defined(test.endedAt)
        Assert.hasTag(test.result, "Failed")
        Assert.contains(messagesOf(test.result.cause), "db down")
      }
    })

    yield* Test.test("a run keeps what a dynamic spec made in the order of the tree once discovered")(function*() {
      const run = yield* foldSpec(
        Test.suite("root")(function*() {
          yield* Test.test("before")(Effect.void)
          yield* Test.dynamic(
            Effect.succeed(
              Test.suite("generated")([
                Test.test("first")(Effect.void),
                Test.test("second")(Effect.void)
              ])
            )
          )
          yield* Test.test("after")(Effect.void)
        })
      )

      Assert.equals(
        TestReport.tests(run).map((test) => [test.labels.join(" › "), test.status]),
        [
          ["root › before", "passed"],
          ["root › generated › first", "passed"],
          ["root › generated › second", "passed"],
          ["root › after", "passed"]
        ]
      )
    })

    yield* Test.test(
      "what a dynamic spec made takes the place of the placeholder it names, and what is outside it keeps how it is going"
    )(function*() {
      const root: TestEvent.Node<TestAnnotation.Encoded> = {
        _tag: "Suite",
        id: "",
        labels: ["root"],
        selected: true,
        children: [
          testNode("0", ["root", "before"]),
          { _tag: "Dynamic", id: "1", labels: ["root"], selected: true },
          testNode("2", ["root", "after"])
        ]
      }
      const before = foldEvents([
        { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 1 },
        fileEvent({ _tag: "Discovered", root, timestamp: 2 }, 0, "a.etest.ts"),
        fileEvent({ _tag: "SuiteStarted", id: "", labels: ["root"], timestamp: 3 }, 0, "a.etest.ts"),
        fileEvent(testEnded("0", ["root", "before"], TestResult.succeeded, 4), 0, "a.etest.ts")
      ])
      Assert.equals(statuses(before.files[0]), [
        "Suite root running",
        "Test root › before passed",
        "<root>",
        "Test root › after pending"
      ])

      const made: TestEvent.Node<TestAnnotation.Encoded> = {
        _tag: "Suite",
        id: "g",
        labels: ["root", "generated"],
        selected: true,
        children: [testNode("g1", ["root", "generated", "first"])]
      }
      const after = TestReport.update(
        before,
        fileEvent({ _tag: "Discovered", root: made, replaces: "1", timestamp: 5 }, 0, "a.etest.ts")
      )
      Assert.equals(statuses(after.files[0]), [
        "Suite root running",
        "Test root › before passed",
        "Suite root › generated pending",
        "Test root › generated › first pending",
        "Test root › after pending"
      ])
      // the nodes outside what was made are the ones that were there
      Assert.strictEquals(TestReport.test(after.files[0], "0"), TestReport.test(before.files[0], "0"))
    })

    yield* Test.test("an unlabelled suite replacing a placeholder with the same id can receive child events")(
      function*() {
        const labels = ["root"]
        const root: TestEvent.Node<TestAnnotation.Encoded> = {
          _tag: "Suite",
          id: "",
          labels,
          selected: true,
          children: [
            ...Array.from({ length: 16 }, (_, i) => testNode(String(i), ["root", String(i)])),
            { _tag: "Dynamic", id: "d", labels, selected: true }
          ]
        }
        const made: TestEvent.Node<TestAnnotation.Encoded> = {
          _tag: "Suite",
          id: "d",
          labels,
          selected: true,
          children: [testNode("child", ["root", "inner"])]
        }
        const run = foldEvents([
          fileEvent({ _tag: "Discovered", root, timestamp: 1 }),
          fileEvent({ _tag: "Discovered", root: made, replaces: "d", timestamp: 2 }),
          fileEvent(testEnded("child", ["root", "inner"], TestResult.succeeded, 3))
        ])
        Assert.strictEquals(TestReport.test(run.files[0], "child")?.status, "passed")
      }
    )

    yield* Test.test(
      "in a suite of many children each event finds its node, by id among tests of the same label, and in what a dynamic spec made"
    )(function*() {
      const children: Array<TestEvent.Node<TestAnnotation.Encoded>> = []
      for (let index = 0; index < 40; index++) children.push(testNode(`t${index}`, ["root", `test ${index}`]))
      children.push(
        testNode("same-a", ["root", "same"]),
        testNode("same-b", ["root", "same"]),
        { _tag: "Dynamic", id: "d", labels: ["root"], selected: true }
      )
      const root: TestEvent.Node<TestAnnotation.Encoded> = {
        _tag: "Suite",
        id: "",
        labels: ["root"],
        selected: true,
        children
      }
      const made: TestEvent.Node<TestAnnotation.Encoded> = {
        _tag: "Suite",
        id: "g",
        labels: ["root", "generated"],
        selected: true,
        children: [testNode("g1", ["root", "generated", "first"])]
      }
      const discovered = foldEvents([
        { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 1 },
        fileEvent({ _tag: "Discovered", root, timestamp: 2 }, 0, "a.etest.ts")
      ])
      const ended = foldEvents([
        // the last test first
        ...Array.from({ length: 40 }, (_, index) =>
          fileEvent(
            testEnded(`t${39 - index}`, ["root", `test ${39 - index}`], TestResult.succeeded, 3),
            0,
            "a.etest.ts"
          )),
        fileEvent(testEnded("same-b", ["root", "same"], TestResult.succeeded, 4), 0, "a.etest.ts"),
        fileEvent({ _tag: "Discovered", root: made, replaces: "d", timestamp: 5 }, 0, "a.etest.ts"),
        fileEvent(testEnded("g1", ["root", "generated", "first"], TestResult.succeeded, 6), 0, "a.etest.ts")
      ], discovered)

      Assert.equals(statuses(ended.files[0]), [
        "Suite root pending",
        ...Array.from({ length: 40 }, (_, index) => `Test root › test ${index} passed`),
        "Test root › same pending",
        "Test root › same passed",
        "Suite root › generated pending",
        "Test root › generated › first passed"
      ])
      // the run the events started from is as it was
      Assert.equals(statuses(discovered.files[0]), [
        "Suite root pending",
        ...Array.from({ length: 40 }, (_, index) => `Test root › test ${index} pending`),
        "Test root › same pending",
        "Test root › same pending",
        "<root>"
      ])
    })

    yield* Test.test("a spec still to be made stays a placeholder, with no status and no part in the summary")(
      function*() {
        const run = yield* foldSpec(
          Test.suite("root")(function*() {
            yield* Test.test("before")(Effect.void)
            yield* Test.suite({ label: "later", ignore: true })([
              Test.dynamic(Effect.succeed(Test.test("made")(Effect.void)))
            ])
          })
        )

        Assert.equals(statuses(run.files[0]), [
          "Suite root ended",
          "Test root › before passed",
          "Suite root › later ended",
          "<root › later>"
        ])
        const summary = TestReport.summarize(run)
        Assert.equals(
          [summary.passed, summary.failed, summary.ignored, summary.skipped, summary.excluded],
          [1, 0, 0, 0, 0]
        )
      }
    )

    yield* Test.test("a suite holds its recorded annotations and its failure")(function*() {
      const run = yield* foldSpec(
        Test.suite("s")(function*() {
          yield* Test.beforeAll(Effect.log("setup log"))
          yield* Test.afterAll(Effect.andThen(Effect.log("cleanup log"), Effect.fail("cleanup broke")))
          yield* Test.test("ok")(Effect.void)
        })
      )

      const suite = Assert.present(TestReport.suite(run.files[0], ["s"]))
      Assert.strictEquals(suite.status, "failed")
      Assert.contains(messagesOf(Assert.present(suite.failure)), "cleanup broke")

      const tel = yield* TestTelemetry.of(suite, codecFor)
      Assert.equals(
        TestTelemetry.queryLogs(tel).rows.map((entry) => entry.text),
        ["setup log", "cleanup log"]
      )
    })
  })

  yield* Test.suite("immutability")(function*() {
    yield* Test.test("an update leaves the run it starts from unchanged")(function*() {
      const s0: Run = TestReport.empty
      const s1 = TestReport.update(s0, {
        _tag: "RunStarted",
        jobs: [{ id: "a.etest.ts" }],
        timestamp: 1
      })
      const s2 = TestReport.update(s1, {
        _tag: "FileStarted",
        job: 0,
        id: "a.etest.ts",
        timestamp: 2
      })
      const s3 = TestReport.update(
        s2,
        fileEvent({ _tag: "Discovered", root: sampleRoot, timestamp: 3 }, 0, "a.etest.ts")
      )
      const s4 = TestReport.update(
        s3,
        fileEvent(
          { _tag: "TestStarted", id: "0", labels: ["math", "adds"], annotations: {}, timestamp: 4 },
          0,
          "a.etest.ts"
        )
      )
      const s5 = TestReport.update(
        s4,
        fileEvent(
          testEnded("0", ["math", "adds"], TestResult.failed(failure("boom")), 9, Duration.millis(5)),
          0,
          "a.etest.ts"
        )
      )
      const s6 = TestReport.update(s5, { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 10 })

      Assert.strictEquals(s0.files.length, 0)
      Assert.strictEquals(s1.files[0]?.status, "queued")
      Assert.strictEquals(s2.files[0]?.status, "running")
      Assert.isUndefined(s2.files[0]?.root)
      Assert.strictEquals(TestReport.test(s3.files[0], "0")?.status, "pending")
      Assert.strictEquals(TestReport.test(s4.files[0], "0")?.status, "running")
      Assert.isUndefined(TestReport.test(s4.files[0], "0")?.endedAt)
      Assert.strictEquals(TestReport.test(s5.files[0], "0")?.status, "failed")
      Assert.isUndefined(s5.files[0]?.endedAt)
      Assert.strictEquals(s6.files[0]?.endedAt, 10)
    })
  })

  yield* Test.suite("queued and stopped runs")(function*() {
    yield* Test.test("status tracks queued, running, ended and stopped")(function*() {
      const q = TestReport.queued([{ id: "a.etest.ts", file: "a.etest.ts", project: "p" }, { id: "b.etest.ts" }])
      Assert.strictEquals(q.status, "queued")
      Assert.equals(q.files.map((file) => [file.job, file.id, file.status]), [
        [0, "a.etest.ts", "queued"],
        [1, "b.etest.ts", "queued"]
      ])

      const running = TestReport.update(q, {
        _tag: "RunStarted",
        jobs: [{ id: "a.etest.ts", file: "a.etest.ts", project: "p" }, { id: "b.etest.ts" }],
        timestamp: 10
      })
      Assert.strictEquals(running.status, "running")

      const ended = TestReport.update(running, { _tag: "RunEnded", timestamp: 20 })
      Assert.strictEquals(ended.status, "ended")
      Assert.strictEquals(TestReport.stop(ended, 30), ended)
    })

    yield* Test.test("stop closes running and pending work without marking it failed, and keeps prior failures")(
      function*() {
        const root: TestEvent.Node<TestAnnotation.Encoded> = {
          _tag: "Suite",
          id: "s",
          labels: ["s"],
          selected: true,
          children: [
            testNode("0", ["s", "passed"]),
            testNode("1", ["s", "failed"]),
            testNode("2", ["s", "running"]),
            testNode("3", ["s", "pending"]),
            testNode("4", ["s", "excluded"], false)
          ]
        }

        const inProgress = foldEvents([
          {
            _tag: "RunStarted",
            jobs: [{ id: "a.etest.ts" }, { id: "b.etest.ts" }, { id: "c.etest.ts" }],
            timestamp: 10
          },
          { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 11 },
          fileEvent({ _tag: "Discovered", root, timestamp: 12 }, 0, "a.etest.ts"),
          fileEvent({ _tag: "SuiteStarted", id: "s", labels: ["s"], timestamp: 13 }, 0, "a.etest.ts"),
          fileEvent(testEnded("0", ["s", "passed"], TestResult.succeeded, 14), 0, "a.etest.ts"),
          fileEvent(testEnded("1", ["s", "failed"], TestResult.failed(failure("boom")), 15), 0, "a.etest.ts"),
          fileEvent(
            { _tag: "TestStarted", id: "2", labels: ["s", "running"], annotations: {}, timestamp: 16 },
            0,
            "a.etest.ts"
          ),
          { _tag: "FileStarted", job: 1, id: "b.etest.ts", timestamp: 17 }
        ])

        const stopped = TestReport.stop(inProgress, 50)
        Assert.strictEquals(stopped.status, "stopped")
        Assert.strictEquals(stopped.endedAt, 50)
        Assert.equals(
          stopped.files.map((file) => [file.id, file.status, file.endedAt]),
          [
            ["a.etest.ts", "failed", 50],
            ["b.etest.ts", "skipped", 50],
            ["c.etest.ts", "skipped", undefined]
          ]
        )
        Assert.equals(statuses(stopped.files[0]), [
          "Suite s ended",
          "Test s › passed passed",
          "Test s › failed failed",
          "Test s › running skipped",
          "Test s › pending skipped",
          "Test s › excluded excluded"
        ])
        Assert.strictEquals(TestReport.test(stopped.files[0], "2")?.endedAt, 50)
        Assert.strictEquals(TestReport.test(stopped.files[0], "3")?.endedAt, undefined)
        Assert.strictEquals(TestReport.summarize(stopped).failed, 1)
        Assert.strictEquals(TestReport.stop(stopped, 60), stopped)
      }
    )

    yield* Test.test("stop on a queued run marks the run stopped and every file skipped")(function*() {
      const q = TestReport.queued([{ id: "a.etest.ts" }])
      const stopped = TestReport.stop(q, 99)
      Assert.strictEquals(stopped.status, "stopped")
      Assert.strictEquals(stopped.endedAt, 99)
      Assert.equals(stopped.files.map((file) => [file.id, file.status, file.endedAt]), [
        ["a.etest.ts", "skipped", undefined]
      ])
    })
  })

  yield* Test.suite("merge")(function*() {
    const file = (
      job: number,
      name: string,
      status: TestReport.File["status"],
      extra: Partial<TestReport.File<TestAnnotation.Encoded>> = {}
    ): TestReport.File<TestAnnotation.Encoded> => ({
      _tag: "File",
      job,
      id: `/machine${job}/${name}`,
      file: name,
      status,
      ...extra
    })
    const run = (
      status: TestReport.RunStatus,
      files: ReadonlyArray<TestReport.File<TestAnnotation.Encoded>>,
      startedAt?: number,
      endedAt?: number
    ): Run => ({
      _tag: "Run",
      version: 1,
      status,
      files,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt })
    })
    const summaryOf = (merged: Run) => ({
      status: merged.status,
      files: merged.files.map((each) => [each.job, each.file ?? each.id, each.status]),
      startedAt: merged.startedAt,
      endedAt: merged.endedAt
    })

    const rows: ReadonlyArray<{
      readonly name: string
      readonly runs: ReadonlyArray<Run>
      readonly expected: ReturnType<typeof summaryOf>
    }> = [
      {
        name: "disjoint runs keep every file, run after run, numbered anew",
        runs: [
          run("ended", [file(0, "a.ts", "passed"), file(1, "b.ts", "failed")], 100, 200),
          run("ended", [file(0, "c.ts", "passed")], 90, 250)
        ],
        expected: {
          status: "ended",
          files: [[0, "a.ts", "passed"], [1, "b.ts", "failed"], [2, "c.ts", "passed"]],
          startedAt: 90,
          endedAt: 250
        }
      },
      {
        name: "a file in two runs is the one of the last, where it first came",
        runs: [
          run("ended", [file(0, "a.ts", "failed"), file(1, "b.ts", "passed")], 100, 200),
          run("ended", [file(0, "a.ts", "passed")], 300, 400)
        ],
        expected: {
          status: "ended",
          files: [[0, "a.ts", "passed"], [1, "b.ts", "passed"]],
          startedAt: 100,
          endedAt: 400
        }
      },
      {
        name: "the same file of two projects is two files",
        runs: [
          run("ended", [file(0, "a.ts", "passed", { project: "unit" })]),
          run("ended", [file(0, "a.ts", "failed", { project: "e2e" })])
        ],
        expected: {
          status: "ended",
          files: [[0, "a.ts", "passed"], [1, "a.ts", "failed"]],
          startedAt: undefined,
          endedAt: undefined
        }
      },
      {
        name: "files without a path match by id",
        runs: [
          run("ended", [{ _tag: "File", job: 0, id: "x", status: "failed" }]),
          run("ended", [{ _tag: "File", job: 0, id: "x", status: "passed" }])
        ],
        expected: { status: "ended", files: [[0, "x", "passed"]], startedAt: undefined, endedAt: undefined }
      },
      {
        name: "a stopped run makes the merge stopped",
        runs: [
          run("ended", [file(0, "a.ts", "passed")], 100, 200),
          run("stopped", [file(0, "b.ts", "skipped")], 110, 150)
        ],
        expected: {
          status: "stopped",
          files: [[0, "a.ts", "passed"], [1, "b.ts", "skipped"]],
          startedAt: 100,
          endedAt: 200
        }
      },
      {
        name: "a run still going makes the merge running, with no end",
        runs: [
          run("ended", [file(0, "a.ts", "passed")], 100, 200),
          run("running", [file(0, "b.ts", "running")], 110)
        ],
        expected: {
          status: "running",
          files: [[0, "a.ts", "passed"], [1, "b.ts", "running"]],
          startedAt: 100,
          endedAt: undefined
        }
      },
      {
        name: "no runs merge to an empty run",
        runs: [],
        expected: { status: "queued", files: [], startedAt: undefined, endedAt: undefined }
      }
    ]
    for (const row of rows) {
      yield* Test.test(row.name)(function*() {
        Assert.equals(summaryOf(TestReport.merge(row.runs)), row.expected)
      })
    }

    yield* Test.test("merged runs of real specs keep their trees and annotations, and round trip as JSON")(
      function*() {
        const first = yield* foldSpec(Test.suite("math")([Test.test("adds")(Effect.void)]))
        const second = yield* foldSpec(Test.suite("strings")([Test.test("fails")(Effect.die("boom"))]))
        const renamed: Run = { ...second, files: second.files.map((each) => ({ ...each, file: "other.etest.ts" })) }
        const merged = TestReport.merge([first, renamed])
        Assert.equals(merged.files.map((each) => each.root), [first.files[0].root, renamed.files[0].root])
        const summary = TestReport.summarize(merged)
        Assert.equals([summary.passed, summary.failed], [1, 1])

        const codec = Schema.toCodecJson(TestReport.Run)
        const json = JSON.parse(JSON.stringify(yield* Schema.encodeEffect(codec)(merged)))
        const decoded = yield* Schema.decodeUnknownEffect(codec)(json)
        Assert.equals(TestReport.merge([decoded]), decoded)
        Assert.equals(TestReport.summarize(decoded).failed, 1)
        Assert.equals(decoded.files.map((each) => each.file), ["spec.etest.ts", "other.etest.ts"])
      }
    )
  })
}) satisfies Test.Root
