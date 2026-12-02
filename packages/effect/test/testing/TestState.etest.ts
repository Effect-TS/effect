import { assert } from "@effect/vitest"

import { Cause, Duration } from "effect"

import { RpcSerialization } from "effect/rpc"

import { Test, type TestAnnotation, type TestEvent, TestResult, TestState } from "effect/testing"

const codecFor = RpcSerialization.json.codecFor

// The events of a run of "a.ts", stamped 1, 2, 3, …
const run = (...events: ReadonlyArray<TestEvent.PartialEvent>): ReadonlyArray<TestEvent.RunEvent> => [
  { _tag: "FileStarted", job: 0, id: "a.ts", project: "unit", timestamp: 0 },
  ...events.map((event): TestEvent.RunEvent => ({ _tag: "FileEvent", job: 0, id: "a.ts", event, codecFor }))
]

const fold = (events: ReadonlyArray<TestEvent.RunEvent>) => events.reduce(TestState.update, TestState.empty)

const started = (id: string, timestamp: number): TestEvent.PartialEvent => ({
  _tag: "TestStarted",
  id,
  labels: [id],
  annotations: {},
  timestamp
})

const ended = (id: string, result: TestResult.Result, timestamp: number): TestEvent.PartialEvent => ({
  _tag: "TestEnded",
  id,
  labels: [id],
  result,
  duration: Duration.millis(timestamp),
  annotations: { "effect/testing/Retried": 1 },
  timestamp
})

export default Test.register(function*() {
  yield* Test.suite("TestState")(function*() {
    yield* Test.test("follows a file, its suites and its tests as they start and end, with when they did")(function*() {
      const events = run(
        { _tag: "SuiteStarted", id: "", labels: [], timestamp: 1 },
        started("0", 2),
        started("1", 3),
        ended("0", TestResult.succeeded, 4)
      )
      const running = fold(events).files.get(0)!
      assert.strictEqual(running.status, "running")
      assert.strictEqual(running.project, "unit")
      assert.deepStrictEqual([...running.tests.values()].map((test) => [test.id, test.status, test.startedAt]), [
        ["0", "passed", 2],
        ["1", "running", 3]
      ])
      const test = running.tests.get("0")!
      assert.strictEqual(test.endedAt, 4)
      assert.deepStrictEqual(test.annotations, { "effect/testing/Retried": 1 })
      assert.strictEqual(test.codecFor, codecFor)
      const done = fold([
        ...events,
        { _tag: "FileEvent", job: 0, id: "a.ts", event: ended("1", TestResult.ignored, 5), codecFor },
        {
          _tag: "FileEvent",
          job: 0,
          id: "a.ts",
          event: { _tag: "SuiteEnded", id: "", labels: [], timestamp: 6 },
          codecFor
        },
        { _tag: "FileEnded", job: 0, id: "a.ts", timestamp: 7 }
      ]).files.get(0)!
      assert.strictEqual(done.status, "passed")
      assert.strictEqual(done.endedAt, 7)
      assert.strictEqual(done.suites.get("")!.status, "ended")
      assert.strictEqual(done.tests.get("1")!.status, "ignored")
    })

    yield* Test.test("knows every test of a file once discovered, and skips the selected ones that never ran")(
      function*() {
        const root: TestEvent.Node<TestAnnotation.Encoded> = {
          _tag: "Suite",
          id: "",
          labels: [],
          selected: true,
          children: [
            {
              _tag: "Test",
              id: "0",
              labels: ["a"],
              selected: true,
              annotations: { "effect/testing/Tagged": ["unit"] },
              settings: {}
            },
            {
              _tag: "Suite",
              id: "1",
              labels: ["s"],
              selected: true,
              children: [{ _tag: "Test", id: "1/0", labels: ["s", "b"], selected: true, annotations: {}, settings: {} }]
            },
            {
              _tag: "Suite",
              id: "2",
              labels: ["t"],
              selected: false,
              children: [{
                _tag: "Test",
                id: "2/0",
                labels: ["t", "c"],
                selected: false,
                annotations: {},
                settings: {}
              }]
            }
          ]
        }
        const discovered = run(
          { _tag: "Discovered", root, timestamp: 1 },
          { _tag: "SuiteStarted", id: "", labels: [], timestamp: 2 },
          started("1/0", 3)
        )
        const running = fold(discovered).files.get(0)!
        assert.strictEqual(running.root, root)
        // a test is known with its annotations before it starts
        assert.deepStrictEqual(running.tests.get("0")!.annotations, { "effect/testing/Tagged": ["unit"] })
        // in the order of the file, whatever order they start in
        assert.deepStrictEqual([...running.tests.values()].map((test) => [test.id, test.status]), [
          ["0", "pending"],
          ["1/0", "running"],
          ["2/0", "excluded"]
        ])
        assert.deepStrictEqual([...running.suites.values()].map((suite) => [suite.id, suite.status]), [
          ["", "running"],
          ["1", "pending"],
          ["2", "excluded"]
        ])
        const done = fold([
          ...discovered,
          { _tag: "FileEvent", job: 0, id: "a.ts", event: ended("1/0", TestResult.succeeded, 4), codecFor },
          { _tag: "FileEnded", job: 0, id: "a.ts", timestamp: 5 }
        ]).files.get(0)!
        assert.deepStrictEqual([...done.tests.values()].map((test) => test.status), ["skipped", "passed", "excluded"])
        assert.deepStrictEqual([...done.suites.values()].map((suite) => suite.status), [
          "running",
          "skipped",
          "excluded"
        ])
        assert.strictEqual(done.status, "passed")
      }
    )

    yield* Test.test("queues the files a run lists, in its order, and skips those it never started")(function*() {
      const queued = [
        { _tag: "RunStarted", jobs: [{ id: "a.ts", project: "unit" }, { id: "b.ts" }], timestamp: 1 },
        { _tag: "FileStarted", job: 1, id: "b.ts", timestamp: 2 }
      ] as const
      const running = fold(queued)
      assert.strictEqual(running.startedAt, 1)
      assert.deepStrictEqual([...running.files.values()].map((file) => [file.id, file.status, file.startedAt]), [
        ["a.ts", "queued", undefined],
        ["b.ts", "running", 2]
      ])
      const done = fold([
        ...queued,
        { _tag: "FileEnded", job: 1, id: "b.ts", timestamp: 3 },
        { _tag: "RunEnded", timestamp: 4 }
      ])
      assert.strictEqual(done.endedAt, 4)
      assert.deepStrictEqual([...done.files.values()].map((file) => [file.id, file.status]), [
        ["a.ts", "skipped"],
        ["b.ts", "passed"]
      ])
    })

    yield* Test.test("fails a file when a test, a suite or the file itself fails")(function*() {
      const failure = Cause.fail("nope")
      const cases: ReadonlyArray<readonly [string, ReadonlyArray<TestEvent.RunEvent>]> = [
        ["a test", run(started("0", 1), ended("0", TestResult.failed(failure), 2))],
        ["a suite", run({ _tag: "SuiteFailed", id: "0", labels: ["s"], cause: failure, timestamp: 1 })],
        ["the file", [...run(), { _tag: "FileFailed", job: 0, id: "a.ts", cause: failure, timestamp: 1 }]]
      ]
      for (const [label, events] of cases) {
        const file = fold([...events, { _tag: "FileEnded", job: 0, id: "a.ts", timestamp: 9 }]).files.get(0)!
        assert.strictEqual(file.status, "failed", label)
      }
    })

    yield* Test.test("a test whose beforeAll hook failed ends without having started")(function*() {
      const file = fold(run(ended("0", TestResult.failed(Cause.fail("setup")), 1))).files.get(0)!
      const test = file.tests.get("0")!
      assert.strictEqual(test.status, "failed")
      assert.isUndefined(test.startedAt)
    })

    yield* Test.test("updates leave the state they start from as it was")(function*() {
      const before = fold(run(started("0", 1)))
      const after = TestState.update(before, {
        _tag: "FileEvent",
        job: 0,
        id: "a.ts",
        event: ended("0", TestResult.succeeded, 2),
        codecFor
      })
      assert.strictEqual(before.files.get(0)!.tests.get("0")!.status, "running")
      assert.strictEqual(after.files.get(0)!.tests.get("0")!.status, "passed")
    })
  })
})
