import { assert } from "@effect/vitest"

import { Cause, Duration, Effect, Layer, Schema, Stream } from "effect"

import {
  Test,
  TestAnnotation,
  TestEvent,
  TestExecutor,
  type TestResult,
  TestServices,
  TestSettings
} from "effect/testing"

// Runs specs with the given settings, and returns how each test ended
const endedOf = (spec: Test.Spec<never>, settings: TestSettings.Overrides) =>
  Effect.map(
    Stream.runCollect(TestExecutor.stream(spec, { settings })),
    (events) => events.filter((event): event is TestEvent.TestEnded => event._tag === "TestEnded")
  )

// A body that fails its first `failures` runs, then passes
const failingTimes = (failures: number) => {
  let runs = 0
  return Effect.suspend(() => ++runs <= failures ? Effect.fail(runs) : Effect.void)
}

export default Test.root("TestSettings")(function*() {
  yield* Test.test("a run's settings give every test its timeout, retries and repeats")(function*() {
    let repeated = 0
    const [hangs, flaky, repeats] = yield* endedOf(
      Test.suite("s")([
        Test.test("hangs")(Effect.never),
        Test.test("flaky")(failingTimes(2)),
        Test.test("repeats")(Effect.sync(() => repeated++))
      ]),
      { timeout: Duration.millis(10), retries: 2, repeats: 3 }
    )
    assert.instanceOf(Cause.squash((hangs.result as TestResult.Failure).cause), Cause.TimeoutError)
    assert.strictEqual(flaky.result._tag, "Succeeded")
    assert.strictEqual(TestAnnotation.get(flaky.annotations, TestAnnotation.retried), 2)
    assert.strictEqual(repeats.result._tag, "Succeeded")
    assert.strictEqual(repeated, 3)
  })

  yield* Test.test(
    "the timeout covers a run's beforeEach hooks, layers and body, and its afterEach hooks and releases again"
  )(
    function*() {
      const never = Layer.effectDiscard(Effect.never)
      const hangs = Effect.acquireRelease(Effect.void, () => Effect.never)
      const ran: Array<string> = []
      const note = (entry: string) => Effect.sync(() => void ran.push(entry))
      const ended = yield* endedOf(
        Test.suite({ label: "s", timeout: 20 })([
          Test.suite("a hook before")([Test.beforeEach(Effect.never), Test.test("t")(note("body after a hook"))]),
          Test.suite({ label: "a suite's layer", layer: never })([Test.test("t")(note("body after a layer"))]),
          Test.test({ label: "a test's layer", layer: never })(note("body after its layer")),
          Test.suite("a hook after")([
            Test.afterEach(Effect.never),
            Test.afterEach(note("the other afterEach")),
            Test.test("t")(note("body"))
          ]),
          Test.suite("what a hook acquired")([Test.beforeEach(hangs), Test.test("t")(note("body before a release"))]),
          Test.test("the next test")(note("next"))
        ]),
        {}
      )
      const timeouts = ended.map((event) =>
        event.result._tag === "Failed" && Cause.squash(event.result.cause) instanceof Cause.TimeoutError
      )
      assert.deepStrictEqual(timeouts, [true, true, true, true, true, false])
      assert.strictEqual(ended[5].result._tag, "Succeeded")
      assert.deepStrictEqual(ran, ["body", "the other afterEach", "body before a release", "next"])
    }
  )

  yield* Test.test("the timeout covers the setup and the cleanup of a suite, each on its own")(function*() {
    const never = Layer.effectDiscard(Effect.never)
    const hangs = Effect.acquireRelease(Effect.void, () => Effect.never)
    const ran: Array<string> = []
    const note = (entry: string) => Effect.sync(() => void ran.push(entry))
    const events = yield* Stream.runCollect(TestExecutor.stream(
      Test.suite({ label: "s", timeout: 20 })([
        Test.suite({ label: "a shared layer", shared: never })([Test.test("a")(Effect.void)]),
        Test.suite("a beforeAll")([Test.beforeAll(Effect.never), Test.test("b")(Effect.void)]),
        Test.suite("an afterAll")([
          Test.afterAll(note("the other afterAll")),
          Test.afterAll(Effect.never),
          Test.test("c")(Effect.void)
        ]),
        Test.suite({ label: "a release", shared: Layer.effectDiscard(hangs) })([
          Test.afterAll(note("afterAll before the release")),
          Test.test("d")(Effect.void)
        ]),
        Test.dynamic("a dynamic suite")(Effect.never),
        Test.dynamic("a dynamic release")(Effect.as(hangs, [Test.test("made")(Effect.void)])),
        // a nearer timeout is the suite's own too, and the one of its tests
        Test.suite({ label: "raised", timeout: "1 minute", shared: Layer.effectDiscard(Effect.sleep(30)) })([
          Test.test("e")(Effect.void)
        ])
      ])
    ))
    const outcomes = events.flatMap((event) =>
      event._tag === "TestEnded"
        ? [`test ${event.labels.at(-1)}: ${event.result._tag}`]
        : event._tag === "SuiteFailed"
        ? [`suite ${event.labels.at(-1)}: ${(Cause.squash(event.cause) as Error).message}`]
        : []
    )
    assert.deepStrictEqual(outcomes, [
      "test a: Failed",
      "test b: Failed",
      "test c: Succeeded",
      "suite an afterAll: Timeout of 20ms exceeded while cleaning up",
      "test d: Succeeded",
      "suite a release: Timeout of 20ms exceeded while cleaning up",
      "suite a dynamic suite: Timeout of 20ms exceeded while setting up",
      "test made: Succeeded",
      "suite a dynamic release: Timeout of 20ms exceeded while cleaning up",
      "test e: Succeeded"
    ])
    assert.deepStrictEqual(ran, ["afterAll before the release"])
    const [a] = events.flatMap((event) => event._tag === "TestEnded" ? [event] : [])
    assert.strictEqual(
      (Cause.squash((a.result as TestResult.Failure).cause) as Error).message,
      "Timeout of 20ms exceeded while setting up"
    )
  })

  yield* Test.test("the aspect nearest to a test wins over its suite's and its run's")(function*() {
    const [raised, lowered, retried] = yield* endedOf(
      Test.suite({ label: "s", timeout: 20, retries: 0 })([
        // sleeps on the live clock, as timeouts run on it
        Test.test({ label: "raised", timeout: "1 second", layer: TestServices.live })(Effect.sleep(30)),
        Test.test({ label: "lowered", timeout: 5 })(Effect.never),
        Test.test({ label: "retried", retries: 1 })(failingTimes(1))
      ]),
      { timeout: Duration.millis(10), retries: 3 }
    )
    assert.strictEqual(raised.result._tag, "Succeeded")
    assert.strictEqual(lowered.result._tag, "Failed")
    assert.strictEqual(TestAnnotation.get(lowered.annotations, TestAnnotation.retried), 0)
    assert.strictEqual(retried.result._tag, "Succeeded")
  })

  yield* Test.test("a test without overrides runs with the defaults")(function*() {
    let read: TestSettings.Settings | undefined
    yield* endedOf(
      Test.test("reads")(Effect.map(Effect.service(TestSettings.CurrentSettings), (settings) => {
        read = settings
      })),
      {}
    )
    assert.deepStrictEqual(read, TestSettings.defaults)
  })

  yield* Test.test("a test reads its settings as it runs")(function*() {
    let read: TestSettings.Settings | undefined
    yield* endedOf(
      Test.test({ label: "reads", timeout: "1 second" })(
        Effect.map(Effect.service(TestSettings.CurrentSettings), (settings) => {
          read = settings
        })
      ),
      { runs: 50, shrinks: 5 }
    )
    assert.deepStrictEqual(read, { ...TestSettings.defaults, runs: 50, shrinks: 5, timeout: Duration.seconds(1) })
  })

  yield* Test.test("a test's settings are on the tree it is discovered in, and cross a process boundary")(
    function*() {
      const events = yield* Stream.runCollect(TestExecutor.stream(
        Test.suite({ label: "s", retries: 5, env: { A: "outer", B: "outer" } })([
          Test.test({ label: "t", timeout: "1 second", retries: 2, env: { A: "inner" } })(Effect.void)
        ])
      ))
      const root = (events[0] as TestEvent.Discovered).root as TestEvent.SuiteNode
      const node = root.children[0] as TestEvent.TestNode
      const expected = { timeout: Duration.seconds(1), retries: 2, env: { A: "inner", B: "outer" } }
      assert.deepStrictEqual(node.settings, expected)
      const codec = Schema.toCodecJson(TestEvent.Node)
      const crossed = Schema.decodeUnknownSync(codec)(
        JSON.parse(JSON.stringify(Schema.encodeSync(codec)({ ...node, annotations: {} })))
      )
      assert.deepStrictEqual((crossed as TestEvent.TestNode<unknown>).settings, expected)
    }
  )

  yield* Test.test("settings cross to workers as data")(function*() {
    const codec = Schema.toCodecJson(TestExecutor.RunOptions)
    const options = Schema.decodeUnknownSync(codec)({ settings: { timeout: "5 seconds", runs: 200 } })
    assert.deepStrictEqual(options.settings, { timeout: Duration.seconds(5), runs: 200 })
    assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(options)), options)
  })
})
