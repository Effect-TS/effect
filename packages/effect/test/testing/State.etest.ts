import { assert } from "@effect/vitest"
import { Cause, Duration, Effect } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Test, TestAnnotation, TestEvent, type TestExecutor, TestFailure, TestResult, TestState } from "effect/testing"

const codecFor = RpcSerialization.json.codecFor

const fileEvent = (event: TestEvent.PartialEvent, job = 0, id = "file.etest.ts"): TestEvent.FileEvent => ({
  _tag: "FileEvent",
  job,
  id,
  event,
  codecFor
})

const foldEvents = (events: ReadonlyArray<TestEvent.RunEvent>, initial = TestState.empty): TestState.State =>
  events.reduce(TestState.update, initial)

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
      jobs: [{ id: "spec.etest.ts", file: "/spec.etest.ts", project: "unit" }],
      timestamp: firstTimestamp
    },
    {
      _tag: "FileStarted",
      job: 0,
      id: "spec.etest.ts",
      file: "/spec.etest.ts",
      project: "unit",
      timestamp: firstTimestamp
    },
    ...serialized.map((event) => fileEvent(event, 0, "spec.etest.ts")),
    { _tag: "FileEnded", job: 0, id: "spec.etest.ts", timestamp: lastTimestamp },
    { _tag: "RunEnded", timestamp: lastTimestamp }
  ]
  return { state: foldEvents(runEvents), runEvents }
})

const sampleRoot: TestEvent.Node<TestAnnotation.Encoded> = {
  _tag: "Suite",
  id: "",
  labels: ["math"],
  selected: true,
  children: [
    { _tag: "Test", id: "0", labels: ["math", "adds"], selected: true, annotations: {}, settings: {} },
    { _tag: "Test", id: "1", labels: ["math", "excluded"], selected: false, annotations: {}, settings: {} }
  ]
}

export default Test.root("State")(function*() {
  yield* Test.suite("lifecycle transitions")(function*() {
    const discoveredState = foldEvents([
      { _tag: "RunStarted", jobs: [{ id: "a.etest.ts", file: "/a.etest.ts", project: "p" }], timestamp: 100 },
      { _tag: "FileStarted", job: 0, id: "a.etest.ts", file: "/a.etest.ts", project: "p", timestamp: 110 },
      fileEvent({ _tag: "Discovered", root: sampleRoot, timestamp: 120 }, 0, "a.etest.ts")
    ])

    const runningSuiteState = TestState.update(
      discoveredState,
      fileEvent({ _tag: "SuiteStarted", id: "", labels: ["math"], timestamp: 130 }, 0, "a.etest.ts")
    )

    const runningTestState = TestState.update(
      runningSuiteState,
      fileEvent(
        { _tag: "TestStarted", id: "0", labels: ["math", "adds"], annotations: {}, timestamp: 140 },
        0,
        "a.etest.ts"
      )
    )

    const transitions: ReadonlyArray<{
      readonly name: string
      readonly before: TestState.State
      readonly event: TestEvent.RunEvent
      readonly check: (after: TestState.State) => void
    }> = [
      {
        name: "RunStarted sets startedAt and queues jobs",
        before: TestState.empty,
        event: { _tag: "RunStarted", jobs: [{ id: "a.etest.ts", project: "p" }], timestamp: 100 },
        check: (after) => {
          assert.strictEqual(after.startedAt, 100)
          assert.isUndefined(after.endedAt)
          assert.strictEqual(after.files.get(0)?.status, "queued")
          assert.strictEqual(after.files.get(0)?.project, "p")
        }
      },
      {
        name: "FileStarted marks the file running with startedAt",
        before: TestState.update(TestState.empty, {
          _tag: "RunStarted",
          jobs: [{ id: "a.etest.ts", file: "/a.etest.ts", project: "p" }],
          timestamp: 100
        }),
        event: { _tag: "FileStarted", job: 0, id: "a.etest.ts", file: "/a.etest.ts", project: "p", timestamp: 110 },
        check: (after) => {
          const file = after.files.get(0)!
          assert.strictEqual(file.status, "running")
          assert.strictEqual(file.startedAt, 110)
          assert.isUndefined(file.endedAt)
        }
      },
      {
        name: "SuiteStarted marks the suite running with startedAt",
        before: discoveredState,
        event: fileEvent({ _tag: "SuiteStarted", id: "", labels: ["math"], timestamp: 130 }, 0, "a.etest.ts"),
        check: (after) => {
          const suite = after.files.get(0)!.suites.get("")!
          assert.strictEqual(suite.status, "running")
          assert.strictEqual(suite.startedAt, 130)
          assert.isUndefined(suite.endedAt)
        }
      },
      {
        name: "TestStarted marks the test running with startedAt",
        before: runningSuiteState,
        event: fileEvent(
          { _tag: "TestStarted", id: "0", labels: ["math", "adds"], annotations: {}, timestamp: 140 },
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const test = after.files.get(0)!.tests.get("0")!
          assert.strictEqual(test.status, "running")
          assert.strictEqual(test.startedAt, 140)
          assert.isUndefined(test.endedAt)
        }
      },
      {
        name: "TestEnded with Succeeded marks the test passed with endedAt and duration",
        before: runningTestState,
        event: fileEvent(
          {
            _tag: "TestEnded",
            id: "0",
            labels: ["math", "adds"],
            result: TestResult.succeeded,
            duration: Duration.millis(15),
            annotations: {},
            timestamp: 155
          },
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const test = after.files.get(0)!.tests.get("0")!
          assert.strictEqual(test.status, "passed")
          assert.strictEqual(test.startedAt, 140)
          assert.strictEqual(test.endedAt, 155)
          assert.isTrue(test.duration !== undefined && Duration.equals(test.duration, Duration.millis(15)))
          assert.deepStrictEqual(test.result, TestResult.succeeded)
        }
      },
      {
        name: "TestEnded with Ignored marks the test ignored",
        before: runningTestState,
        event: fileEvent(
          {
            _tag: "TestEnded",
            id: "0",
            labels: ["math", "adds"],
            result: TestResult.ignored,
            duration: Duration.zero,
            annotations: {},
            timestamp: 145
          },
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const test = after.files.get(0)!.tests.get("0")!
          assert.strictEqual(test.status, "ignored")
          assert.strictEqual(test.endedAt, 145)
        }
      },
      {
        name: "SuiteEnded marks a running suite ended with endedAt",
        before: runningSuiteState,
        event: fileEvent(
          { _tag: "SuiteEnded", id: "", labels: ["math"], annotations: {}, timestamp: 160 },
          0,
          "a.etest.ts"
        ),
        check: (after) => {
          const suite = after.files.get(0)!.suites.get("")!
          assert.strictEqual(suite.status, "ended")
          assert.strictEqual(suite.startedAt, 130)
          assert.strictEqual(suite.endedAt, 160)
        }
      },
      {
        name: "FileEnded marks a non-failed file passed with endedAt",
        before: runningSuiteState,
        event: { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 170 },
        check: (after) => {
          const file = after.files.get(0)!
          assert.strictEqual(file.status, "passed")
          assert.strictEqual(file.startedAt, 110)
          assert.strictEqual(file.endedAt, 170)
        }
      },
      {
        name: "RunEnded sets endedAt on the run",
        before: discoveredState,
        event: { _tag: "RunEnded", timestamp: 200 },
        check: (after) => {
          assert.strictEqual(after.startedAt, 100)
          assert.strictEqual(after.endedAt, 200)
        }
      }
    ]

    for (const row of transitions) {
      yield* Test.test(row.name)(function*() {
        row.check(TestState.update(row.before, row.event))
      })
    }

    yield* Test.test("folding a real run records file, suite and test statuses and timestamps")(function*() {
      const { state } = yield* foldSpec(
        Test.suite("math")([
          Test.test("adds")(Effect.void),
          Test.test({ label: "skipped", ignore: true })(Effect.void)
        ])
      )

      const file = state.files.get(0)!
      assert.strictEqual(file.status, "passed")
      assert.isNumber(file.startedAt)
      assert.isNumber(file.endedAt)
      assert.strictEqual(file.suites.get("")?.status, "ended")
      assert.isNumber(file.suites.get("")?.startedAt)
      assert.isNumber(file.suites.get("")?.endedAt)
      assert.strictEqual(file.tests.get("0")?.status, "passed")
      assert.isNumber(file.tests.get("0")?.startedAt)
      assert.isNumber(file.tests.get("0")?.endedAt)
      assert.isDefined(file.tests.get("0")?.duration)
      assert.strictEqual(file.tests.get("1")?.status, "ignored")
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
      const state = foldEvents([
        { _tag: "FileStarted", job: 0, id: "spec.etest.ts", timestamp: 1 },
        fileEvent(discovered, 0, "spec.etest.ts")
      ])

      const file = state.files.get(0)!
      assert.deepStrictEqual(
        Array.from(file.tests.values()).map((test) => [test.id, test.status]),
        [
          ["0/0", "pending"],
          ["0/1", "excluded"],
          ["1/0", "excluded"]
        ]
      )
      assert.deepStrictEqual(
        Array.from(file.suites.values()).map((suite) => [suite.id, suite.status]),
        [
          ["", "pending"],
          ["0", "pending"],
          ["1", "excluded"]
        ]
      )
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
            { _tag: "Test", id: "0", labels: ["s", "ran"], selected: true, annotations: {}, settings: {} },
            { _tag: "Test", id: "1", labels: ["s", "never-ran"], selected: true, annotations: {}, settings: {} },
            { _tag: "Test", id: "2", labels: ["s", "excluded"], selected: false, annotations: {}, settings: {} }
          ]
        }

        const state = foldEvents([
          { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 1 },
          fileEvent({ _tag: "Discovered", root, timestamp: 2 }, 0, "a.etest.ts"),
          fileEvent({ _tag: "SuiteStarted", id: "", labels: ["s"], timestamp: 3 }, 0, "a.etest.ts"),
          fileEvent(
            { _tag: "TestStarted", id: "0", labels: ["s", "ran"], annotations: {}, timestamp: 4 },
            0,
            "a.etest.ts"
          ),
          fileEvent(
            {
              _tag: "TestEnded",
              id: "0",
              labels: ["s", "ran"],
              result: TestResult.succeeded,
              duration: Duration.millis(1),
              annotations: {},
              timestamp: 5
            },
            0,
            "a.etest.ts"
          ),
          fileEvent({ _tag: "SuiteEnded", id: "", labels: ["s"], annotations: {}, timestamp: 6 }, 0, "a.etest.ts"),
          { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 7 }
        ])

        const file = state.files.get(0)!
        assert.deepStrictEqual(
          Array.from(file.tests.values()).map((test) => [test.id, test.status]),
          [
            ["0", "passed"],
            ["1", "skipped"],
            ["2", "excluded"]
          ]
        )
      }
    )

    yield* Test.test("a run lists its files queued in order, and those never started end skipped")(function*() {
      const started = TestState.update(TestState.empty, {
        _tag: "RunStarted",
        jobs: [
          { id: "first.etest.ts", file: "/first.etest.ts" },
          { id: "second.etest.ts", file: "/second.etest.ts" },
          { id: "third.etest.ts", file: "/third.etest.ts" }
        ],
        timestamp: 10
      })

      assert.deepStrictEqual(
        Array.from(started.files.entries()).map(([job, file]) => [job, file.id, file.status]),
        [
          [0, "first.etest.ts", "queued"],
          [1, "second.etest.ts", "queued"],
          [2, "third.etest.ts", "queued"]
        ]
      )

      const ended = foldEvents([
        { _tag: "FileStarted", job: 0, id: "first.etest.ts", file: "/first.etest.ts", timestamp: 11 },
        { _tag: "FileEnded", job: 0, id: "first.etest.ts", timestamp: 12 },
        { _tag: "RunEnded", timestamp: 13 }
      ], started)

      assert.deepStrictEqual(
        Array.from(ended.files.entries()).map(([job, file]) => [job, file.id, file.status]),
        [
          [0, "first.etest.ts", "passed"],
          [1, "second.etest.ts", "skipped"],
          [2, "third.etest.ts", "skipped"]
        ]
      )
    })
  })

  yield* Test.suite("failures and summary")(function*() {
    const failureCases: ReadonlyArray<{
      readonly name: string
      readonly events: ReadonlyArray<TestEvent.RunEvent>
      readonly expectedTag: TestState.Failure["_tag"]
    }> = [
      {
        name: "a failed test fails the file and is listed as a Test failure",
        events: [
          { _tag: "FileStarted", job: 0, id: "f.etest.ts", timestamp: 1 },
          fileEvent(
            {
              _tag: "TestEnded",
              id: "0",
              labels: ["fails"],
              result: TestResult.failed(Cause.fail(TestFailure.UnexpectedError.make({ message: "bad" }))),
              duration: Duration.zero,
              annotations: {},
              timestamp: 2
            },
            0,
            "f.etest.ts"
          ),
          { _tag: "FileEnded", job: 0, id: "f.etest.ts", timestamp: 3 }
        ],
        expectedTag: "Test"
      },
      {
        name: "a failed suite fails the suite and the file and is listed as a Suite failure",
        events: [
          { _tag: "FileStarted", job: 0, id: "f.etest.ts", timestamp: 1 },
          fileEvent({ _tag: "SuiteStarted", id: "", labels: ["s"], timestamp: 2 }, 0, "f.etest.ts"),
          fileEvent(
            {
              _tag: "SuiteFailed",
              id: "",
              labels: ["s"],
              cause: Cause.fail(TestFailure.UnexpectedError.make({ message: "afterAll" })),
              timestamp: 3
            },
            0,
            "f.etest.ts"
          ),
          fileEvent({ _tag: "SuiteEnded", id: "", labels: ["s"], annotations: {}, timestamp: 4 }, 0, "f.etest.ts"),
          { _tag: "FileEnded", job: 0, id: "f.etest.ts", timestamp: 5 }
        ],
        expectedTag: "Suite"
      },
      {
        name: "a failed file fails the file and is listed as a File failure",
        events: [
          { _tag: "FileStarted", job: 0, id: "f.etest.ts", timestamp: 1 },
          {
            _tag: "FileFailed",
            job: 0,
            id: "f.etest.ts",
            cause: Cause.fail(TestFailure.UnexpectedError.make({ message: "load failed" })),
            timestamp: 2
          },
          { _tag: "FileEnded", job: 0, id: "f.etest.ts", timestamp: 3 }
        ],
        expectedTag: "File"
      }
    ]

    for (const row of failureCases) {
      yield* Test.test(row.name)(function*() {
        const state = foldEvents(row.events)
        assert.strictEqual(state.files.get(0)?.status, "failed")
        const summary = TestState.summarize(state)
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual(summary.failures.length, 1)
        assert.strictEqual(summary.failures[0]._tag, row.expectedTag)
      })
    }

    yield* Test.test("summarize counts passed, ignored, skipped, excluded and all failure kinds")(function*() {
      const root: TestEvent.Node<TestAnnotation.Encoded> = {
        _tag: "Suite",
        id: "",
        labels: ["s"],
        selected: true,
        children: [
          { _tag: "Test", id: "0", labels: ["s", "p"], selected: true, annotations: {}, settings: {} },
          { _tag: "Test", id: "1", labels: ["s", "i"], selected: true, annotations: {}, settings: {} },
          { _tag: "Test", id: "2", labels: ["s", "f"], selected: true, annotations: {}, settings: {} },
          { _tag: "Test", id: "3", labels: ["s", "sk"], selected: true, annotations: {}, settings: {} },
          { _tag: "Test", id: "4", labels: ["s", "ex"], selected: false, annotations: {}, settings: {} }
        ]
      }

      const state = foldEvents([
        { _tag: "RunStarted", jobs: [{ id: "a.etest.ts" }, { id: "b.etest.ts" }], timestamp: 1 },
        { _tag: "FileStarted", job: 0, id: "a.etest.ts", timestamp: 2 },
        fileEvent({ _tag: "Discovered", root, timestamp: 3 }, 0, "a.etest.ts"),
        fileEvent(
          {
            _tag: "TestEnded",
            id: "0",
            labels: ["s", "p"],
            result: TestResult.succeeded,
            duration: Duration.zero,
            annotations: {},
            timestamp: 4
          },
          0,
          "a.etest.ts"
        ),
        fileEvent(
          {
            _tag: "TestEnded",
            id: "1",
            labels: ["s", "i"],
            result: TestResult.ignored,
            duration: Duration.zero,
            annotations: {},
            timestamp: 5
          },
          0,
          "a.etest.ts"
        ),
        fileEvent(
          {
            _tag: "TestEnded",
            id: "2",
            labels: ["s", "f"],
            result: TestResult.failed(Cause.fail(TestFailure.UnexpectedError.make({ message: "t" }))),
            duration: Duration.zero,
            annotations: {},
            timestamp: 6
          },
          0,
          "a.etest.ts"
        ),
        fileEvent(
          {
            _tag: "SuiteFailed",
            id: "",
            labels: ["s"],
            cause: Cause.fail(TestFailure.UnexpectedError.make({ message: "suite" })),
            timestamp: 7
          },
          0,
          "a.etest.ts"
        ),
        { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 8 },
        { _tag: "FileStarted", job: 1, id: "b.etest.ts", timestamp: 9 },
        {
          _tag: "FileFailed",
          job: 1,
          id: "b.etest.ts",
          cause: Cause.fail(TestFailure.UnexpectedError.make({ message: "file" })),
          timestamp: 10
        },
        { _tag: "FileEnded", job: 1, id: "b.etest.ts", timestamp: 11 },
        { _tag: "RunEnded", timestamp: 12 }
      ])

      const summary = TestState.summarize(state)
      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.ignored, 1)
      assert.strictEqual(summary.skipped, 1)
      assert.strictEqual(summary.excluded, 1)
      assert.strictEqual(summary.failed, 3)
      assert.deepStrictEqual(
        summary.failures.map((failure) => failure._tag),
        ["Test", "Suite", "File"]
      )
    })
  })

  yield* Test.suite("failed setup, dynamic specs and suite output")(function*() {
    yield* Test.test("a test whose beforeAll failed ends failed without having started")(function*() {
      const { state } = yield* foldSpec(
        Test.suite("db")(function*() {
          yield* Test.beforeAll(Effect.fail("db down"))
          yield* Test.test("first")(Effect.void)
          yield* Test.test("second")(Effect.void)
        })
      )

      const file = state.files.get(0)!
      assert.strictEqual(file.status, "failed")
      for (const id of ["0", "1"]) {
        const test = file.tests.get(id)!
        assert.strictEqual(test.status, "failed")
        assert.isUndefined(test.startedAt)
        assert.isNumber(test.endedAt)
        assert.strictEqual(test.result?._tag, "Failed")
        if (test.result?._tag === "Failed") {
          assert.include(TestFailure.failures(test.result.cause).map(TestFailure.message).join("\n"), "db down")
        }
      }
    })

    yield* Test.test("a state keeps what a dynamic spec made in the order of the tree once discovered")(function*() {
      const { state } = yield* foldSpec(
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

      const file = state.files.get(0)!
      assert.deepStrictEqual(
        Array.from(file.tests.values()).map((test) => [test.id, test.labels.join(" › "), test.status]),
        [
          ["0", "root › before", "passed"],
          ["1/0", "root › generated › first", "passed"],
          ["1/1", "root › generated › second", "passed"],
          ["2", "root › after", "passed"]
        ]
      )
    })

    yield* Test.test("a spec still to be made has no state of its own")(function*() {
      const { state } = yield* foldSpec(
        Test.suite("root")(function*() {
          yield* Test.test("before")(Effect.void)
          yield* Test.suite({ label: "later", ignore: true })([
            Test.dynamic(Effect.succeed(Test.test("made")(Effect.void)))
          ])
        })
      )

      const file = state.files.get(0)!
      assert.deepStrictEqual(Array.from(file.suites.keys()), ["", "1"])
      assert.deepStrictEqual(Array.from(file.tests.keys()), ["0"])
    })

    yield* Test.test("a suite's state holds its recorded annotations and its failure")(function*() {
      const { state } = yield* foldSpec(
        Test.suite("s")(function*() {
          yield* Test.beforeAll(Effect.log("setup log"))
          yield* Test.afterAll(Effect.andThen(Effect.log("cleanup log"), Effect.fail("cleanup broke")))
          yield* Test.test("ok")(Effect.void)
        })
      )

      const suite = state.files.get(0)!.suites.get("")!
      assert.strictEqual(suite.status, "failed")
      assert.isDefined(suite.failure)
      assert.include(TestFailure.failures(suite.failure!).map(TestFailure.message).join("\n"), "cleanup broke")

      const output = yield* TestAnnotation.decode(suite.annotations, TestAnnotation.output, suite.codecFor)
      assert.deepStrictEqual(
        output.map((entry) => entry.message),
        ["setup log", "cleanup log"]
      )
    })
  })

  yield* Test.suite("immutability")(function*() {
    yield* Test.test("an update leaves the state it starts from unchanged")(function*() {
      const s0 = TestState.empty
      const s1 = TestState.update(s0, {
        _tag: "RunStarted",
        jobs: [{ id: "a.etest.ts" }],
        timestamp: 1
      })
      const s2 = TestState.update(s1, {
        _tag: "FileStarted",
        job: 0,
        id: "a.etest.ts",
        timestamp: 2
      })
      const s3 = TestState.update(
        s2,
        fileEvent({ _tag: "Discovered", root: sampleRoot, timestamp: 3 }, 0, "a.etest.ts")
      )
      const s4 = TestState.update(
        s3,
        fileEvent(
          { _tag: "TestStarted", id: "0", labels: ["math", "adds"], annotations: {}, timestamp: 4 },
          0,
          "a.etest.ts"
        )
      )
      const s5 = TestState.update(
        s4,
        fileEvent(
          {
            _tag: "TestEnded",
            id: "0",
            labels: ["math", "adds"],
            result: TestResult.failed(Cause.fail(TestFailure.UnexpectedError.make({ message: "boom" }))),
            duration: Duration.millis(5),
            annotations: {},
            timestamp: 9
          },
          0,
          "a.etest.ts"
        )
      )
      const s6 = TestState.update(s5, { _tag: "FileEnded", job: 0, id: "a.etest.ts", timestamp: 10 })

      assert.strictEqual(s0.files.size, 0)
      assert.strictEqual(s1.files.get(0)?.status, "queued")
      assert.strictEqual(s2.files.get(0)?.status, "running")
      assert.strictEqual(s2.files.get(0)?.tests.size, 0)
      assert.strictEqual(s3.files.get(0)?.tests.get("0")?.status, "pending")
      assert.strictEqual(s4.files.get(0)?.tests.get("0")?.status, "running")
      assert.isUndefined(s4.files.get(0)?.tests.get("0")?.endedAt)
      assert.strictEqual(s5.files.get(0)?.tests.get("0")?.status, "failed")
      assert.isUndefined(s5.files.get(0)?.endedAt)
      assert.strictEqual(s6.files.get(0)?.endedAt, 10)
    })
  })
})
