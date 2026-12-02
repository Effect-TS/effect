import { assert } from "@effect/vitest"

import { Cause, Context, Effect, Layer, Schema, Stream } from "effect"

import { RpcSerialization } from "effect/rpc"

import { Test, TestAnnotation, TestEvent, TestExecutor, TestState } from "effect/testing"

class Fixtures extends Context.Service<Fixtures, {
  readonly names: ReadonlyArray<string>
}>()("Fixtures") {}

// A tree of suites and tests, as `{suite children…}`, a dynamic suite as `{suite …}`, with what
// is not selected in parentheses
const renderNode = (node: TestEvent.Node<unknown>): string => {
  const text = node._tag === "Test"
    ? node.id
    : `{${[node.id, ...node.children.map(renderNode), ...(node.dynamic ? ["…"] : [])].join(" ")}}`
  return node.selected ? text : `(${text})`
}
const describeEvent = (event: TestEvent.Event) =>
  event._tag === "Discovered"
    ? `Discovered ${renderNode(event.root)}`
    : event._tag === "TestEnded"
    ? `TestEnded ${event.id} ${event.result._tag}`
    : `${event._tag} ${event.id}`

const eventsOf = (spec: Test.Spec<never>, options?: TestExecutor.RunOptions) =>
  Stream.runCollect(TestExecutor.stream(spec, options))

// ids: "0" a; "1" the dynamic suite, which makes "1/0" x and "1/1" y
const withDynamic = (log: Array<string>) =>
  Test.suite("s", [
    Test.test("a", Effect.void),
    Test.dynamic("fixtures", function*() {
      log.push("made")
      yield* Effect.addFinalizer(() => Effect.sync(() => log.push("closed")))
      return [
        Test.test("x", Effect.sync(() => log.push("x"))),
        Test.test("y", Effect.sync(() => log.push("y"))).pipe(Test.tag("slow"))
      ]
    })
  ])

export const testDynamic = Test.suite("Test.dynamic", [
  Test.test("makes its specs when the run reaches it, and discovers them then", function*() {
    const log: Array<string> = []
    const events = yield* eventsOf(withDynamic(log))
    assert.deepStrictEqual(events.map(describeEvent), [
      "Discovered { 0 {1 …}}",
      "SuiteStarted ",
      "TestStarted 0",
      "TestEnded 0 Succeeded",
      "Discovered {1 1/0 1/1}",
      "SuiteStarted 1",
      "TestStarted 1/0",
      "TestEnded 1/0 Succeeded",
      "TestStarted 1/1",
      "TestEnded 1/1 Succeeded",
      "SuiteEnded 1",
      "SuiteEnded "
    ])
    // its scope stays open until what it made has run
    assert.deepStrictEqual(log, ["made", "x", "y", "closed"])
    const ended = events.find((event) => event._tag === "TestEnded" && event.id === "1/1") as TestEvent.TestEnded
    assert.deepStrictEqual(ended.labels, ["s", "fixtures", "y"])
  }),
  Test.test("its node crosses a process boundary as it is", function*() {
    const discovered = (yield* eventsOf(withDynamic([])))[0]
    const serialized = yield* TestEvent.serializeEvent(discovered, RpcSerialization.json.codecFor)
    const codec = Schema.toCodecJson(TestEvent.Discovered)
    const crossed = Schema.decodeUnknownSync(codec)(
      JSON.parse(JSON.stringify(Schema.encodeSync(codec)(serialized as TestEvent.Discovered<TestAnnotation.Encoded>)))
    )
    assert.strictEqual(renderNode(crossed.root), "{ 0 {1 …}}")
  }),
  Test.test("a run's state has its tests in the order of the tree once discovered", function*() {
    const events = yield* eventsOf(Test.suite("s", [withDynamic([]), Test.test("b", Effect.void)]))
    const run = [
      { _tag: "FileStarted", job: 0, id: "a.ts", timestamp: 0 } as const,
      ...events.map((event): TestEvent.RunEvent => ({
        _tag: "FileEvent",
        job: 0,
        id: "a.ts",
        event,
        codecFor: RpcSerialization.json.codecFor
      }))
    ]
    const file = run.reduce(TestState.update, TestState.empty).files.get(0)!
    assert.deepStrictEqual([...file.tests.values()].map((test) => [test.id, test.status]), [
      ["0/0", "passed"],
      ["0/1/0", "passed"],
      ["0/1/1", "passed"],
      ["1", "passed"]
    ])
    assert.strictEqual(renderNode(file.root!), "{ {0 0/0 {0/1 0/1/0 0/1/1}} 1}")
  }),
  Test.test("a dynamic suite that fails to make its specs fails", function*() {
    const spec = Test.suite("s", [Test.dynamic("broken", Effect.fail("no fixtures"))])
    const summary = yield* TestExecutor.run(spec)
    assert.strictEqual(summary.failed, 1)
    const [failure] = summary.failures
    assert.strictEqual(failure._tag, "SuiteFailed")
    assert.strictEqual(Cause.squash((failure as TestEvent.SuiteFailed).cause), "no fixtures")
  }),
  Test.test("selections pick the tests it makes, and leave it unmade when they cannot", function*() {
    const cases: ReadonlyArray<readonly [TestExecutor.Selection, ReadonlyArray<string>]> = [
      [{ ids: ["1/1"] }, ["made", "y", "closed"]],
      [{ tags: ["slow"] }, ["made", "y", "closed"]],
      [{ name: "fixtures x" }, ["made", "x", "closed"]],
      [{ ids: ["0"] }, []]
    ]
    for (const [select, expected] of cases) {
      const log: Array<string> = []
      yield* eventsOf(withDynamic(log), { select })
      assert.deepStrictEqual(log, expected, JSON.stringify(select))
    }
    const discovered = (yield* eventsOf(withDynamic([]), { select: { ids: ["0"] } }))[0] as TestEvent.Discovered
    assert.strictEqual(renderNode(discovered.root), "{ 0 ({1 …})}")
  }),
  Test.test("aspects apply to the specs it makes", function*() {
    const events = yield* eventsOf(withDynamic([]).pipe(Test.tag("fixture")))
    const made = events.filter((event): event is TestEvent.TestEnded =>
      event._tag === "TestEnded" && event.id.startsWith("1/")
    )
    assert.deepStrictEqual(made.map((event) => TestAnnotation.get(event.annotations, TestAnnotation.tagged)), [
      ["fixture"],
      ["slow", "fixture"]
    ])
  }),
  Test.test("an ignored dynamic suite makes nothing", function*() {
    const log: Array<string> = []
    const events = yield* eventsOf(withDynamic(log).pipe(Test.ignore))
    assert.deepStrictEqual(log, [])
    assert.strictEqual(renderNode((events[0] as TestEvent.Discovered).root), "{ 0 {1}}")
  }),
  Test.test("provide gives it the services it makes its specs with", function*() {
    const spec = Test.dynamic("fixtures", function*() {
      const { names } = yield* Fixtures
      return names.map((name) => Test.test(name, Effect.void))
    }).pipe(Test.provide(Layer.succeed(Fixtures, { names: ["one", "two"] })))
    const summary = yield* TestExecutor.run(spec)
    assert.strictEqual(summary.passed, 2)
  })
]) satisfies Test.Spec<never>
