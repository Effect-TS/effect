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

// ids: "0" a; "1" the dynamic suite, which makes a suite of "1/0" x and "1/1" y in its place
const withDynamic = (log: Array<string>, options: Test.Options = {}) =>
  Test.suite({ ...options, label: "s" })([
    Test.test("a")(Effect.void),
    Test.dynamic("fixtures")(function*() {
      log.push("made")
      yield* Effect.addFinalizer(() => Effect.sync(() => log.push("closed")))
      return Test.suite(function*() {
        yield* Test.test("x")(Effect.sync(() => log.push("x")))

        yield* Test.test({ label: "y", tags: ["slow"] })(Effect.sync(() => log.push("y")))
      })
    })
  ])

// The events of a run of specs, as `describeEvent` gives them
const traceOf = (spec: Test.Spec<never>) => Effect.map(eventsOf(spec), (events) => events.map(describeEvent))

export default Test.root("Test.dynamic")(function*() {
  yield* Test.test("makes its specs when the run reaches it, and discovers them then")(function*() {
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
  })

  yield* Test.test("its node crosses a process boundary as it is")(function*() {
    const discovered = (yield* eventsOf(withDynamic([])))[0]
    const serialized = yield* TestEvent.serializeEvent(discovered, RpcSerialization.json.codecFor)
    const codec = Schema.toCodecJson(TestEvent.Discovered)
    const crossed = Schema.decodeUnknownSync(codec)(
      JSON.parse(JSON.stringify(Schema.encodeSync(codec)(serialized as TestEvent.Discovered<TestAnnotation.Encoded>)))
    )
    assert.strictEqual(renderNode(crossed.root), "{ 0 {1 …}}")
  })

  yield* Test.test("a run's state has its tests in the order of the tree once discovered")(function*() {
    const events = yield* eventsOf(Test.suite("s")([withDynamic([]), Test.test("b")(Effect.void)]))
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
  })

  yield* Test.test("a dynamic suite that fails to make its specs fails")(function*() {
    const spec = Test.suite("s")([Test.dynamic("broken")(Effect.fail("no fixtures"))])
    const summary = yield* TestExecutor.run(spec)
    assert.strictEqual(summary.failed, 1)
    const [failure] = summary.failures
    assert.strictEqual(failure._tag, "SuiteFailed")
    assert.strictEqual(Cause.squash((failure as TestEvent.SuiteFailed).cause), "no fixtures")
  })

  yield* Test.test("selections pick the tests it makes, and leave it unmade when they cannot")(function*() {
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
  })

  yield* Test.test("the options above it apply to the specs it makes")(function*() {
    const events = yield* eventsOf(withDynamic([], { tags: ["fixture"] }))
    const made = events.filter((event): event is TestEvent.TestEnded =>
      event._tag === "TestEnded" && event.id.startsWith("1/")
    )
    assert.deepStrictEqual(made.map((event) => TestAnnotation.get(event.annotations, TestAnnotation.tagged)), [
      ["fixture"],
      ["fixture", "slow"]
    ])
  })

  yield* Test.test("an ignored dynamic suite makes nothing")(function*() {
    const log: Array<string> = []
    const events = yield* eventsOf(withDynamic(log, { ignore: true }))
    assert.deepStrictEqual(log, [])
    assert.strictEqual(renderNode((events[0] as TestEvent.Discovered).root), "{ 0 {1}}")
  })

  yield* Test.test("the shared layer of its options gives it the services it makes its spec with")(function*() {
    const spec = Test.dynamic({ label: "fixtures", shared: Layer.succeed(Fixtures, { names: ["one", "two"] }) })(
      function*() {
        const { names } = yield* Fixtures
        return Test.suite(names.map((name) => Test.test(name)(Effect.void)))
      }
    )
    const summary = yield* TestExecutor.run(spec)
    assert.strictEqual(summary.passed, 2)
  })

  yield* Test.test("the layer of its options is built for every run of the tests it makes, not for it")(function*() {
    let built = 0
    const seen: Array<string> = []
    const layer = Layer.sync(Fixtures, () => ({ names: [`built ${++built}`] }))
    const read = Effect.map(Effect.service(Fixtures), ({ names }) => seen.push(names.join()))
    const spec = Test.dynamic({ label: "fixtures", layer })(function*() {
      seen.push(`maker sees it: ${(yield* Effect.serviceOption(Fixtures))._tag === "Some"}`)
      return [Test.test("a")(read), Test.test("b")(read)]
    })
    const summary = yield* TestExecutor.run(spec)
    assert.strictEqual(summary.passed, 2)
    assert.deepStrictEqual(seen, ["maker sees it: false", "built 1", "built 2"])
  })

  yield* Test.test("what it makes takes its place, under both labels")(function*() {
    const trace = yield* traceOf(
      Test.suite("s")([
        Test.dynamic("fixtures")(Effect.succeed(Test.suite("files")([Test.test("x")(Effect.void)])))
      ])
    )
    assert.deepStrictEqual(trace, [
      "Discovered { {0 …}}",
      "SuiteStarted ",
      "Discovered {0 0/0}",
      "SuiteStarted 0",
      "TestStarted 0/0",
      "TestEnded 0/0 Succeeded",
      "SuiteEnded 0",
      "SuiteEnded "
    ])
    const top = Test.dynamic("fixtures")(Effect.succeed(Test.suite("files")([Test.test("x")(Effect.void)])))
    const ended = (yield* eventsOf(top)).find((event) => event._tag === "TestEnded")
    assert.deepStrictEqual((ended as TestEvent.TestEnded).labels, ["fixtures", "files", "x"])
  })

  yield* Test.test("a test it makes is the only test of the suite it is")(function*() {
    const events = yield* eventsOf(
      Test.suite("s")([
        Test.dynamic("once")(Effect.succeed(Test.test("only")(Effect.void)))
      ])
    )
    assert.deepStrictEqual(events.map(describeEvent), [
      "Discovered { {0 …}}",
      "SuiteStarted ",
      "Discovered {0 0/0}",
      "SuiteStarted 0",
      "TestStarted 0/0",
      "TestEnded 0/0 Succeeded",
      "SuiteEnded 0",
      "SuiteEnded "
    ])
    const run = events.map((event): TestEvent.RunEvent => ({
      _tag: "FileEvent",
      job: 0,
      id: "a.ts",
      event,
      codecFor: RpcSerialization.json.codecFor
    }))
    const file = run.reduce(TestState.update, TestState.empty).files.get(0)!
    assert.deepStrictEqual([...file.suites.keys()], ["", "0"])
    assert.deepStrictEqual([...file.tests.values()].map((test) => [test.labels, test.status]), [
      [["s", "once", "only"], "passed"]
    ])
  })

  yield* Test.test("what it logs, and what its shared layer logs, is recorded on it, not on the suite it is in")(
    function*() {
      const outputOf = (events: ReadonlyArray<TestEvent.Event>, id: string) =>
        events.flatMap((event) =>
          event._tag === "SuiteEnded" && event.id === id
            ? TestAnnotation.get(event.annotations, TestAnnotation.output).map((entry) => entry.message)
            : []
        )
      const shared = Layer.effectDiscard(Effect.log("shared built"))
      const made = Test.dynamic({ label: "fixtures", shared })(function*() {
        yield* Effect.log("making")
        return Test.suite("files")([
          Test.beforeAll(Effect.log("before all")),
          Test.test("x")(Effect.log("in the test"))
        ])
      })
      const within = yield* eventsOf(Test.suite("s")([made]))
      assert.deepStrictEqual(outputOf(within, "0"), ["shared built", "making", "before all"])
      assert.deepStrictEqual(outputOf(within, ""), [])
      // with no suite around it
      assert.deepStrictEqual(outputOf(yield* eventsOf(made), ""), ["shared built", "making", "before all"])
      const one = Test.dynamic("one")(Effect.as(Effect.log("making one"), Test.test("x")(Effect.void)))
      assert.deepStrictEqual(outputOf(yield* eventsOf(one), ""), ["making one"])
      // one that fails has what it logged next to its failure
      const broken = Test.dynamic("broken")(Effect.andThen(Effect.log("about to fail"), Effect.fail("no fixtures")))
      const failed = yield* eventsOf(Test.suite("s")([broken]))
      assert.deepStrictEqual(failed.map(describeEvent), [
        "Discovered { {0 …}}",
        "SuiteStarted ",
        "Discovered {0}",
        "SuiteStarted 0",
        "SuiteFailed 0",
        "SuiteEnded 0",
        "SuiteEnded "
      ])
      assert.deepStrictEqual(outputOf(failed, "0"), ["about to fail"])
    }
  )

  yield* Test.test("without a label, adds none")(function*() {
    const events = yield* eventsOf(
      Test.suite("s")([
        Test.dynamic(Effect.succeed(Test.suite("files")([Test.test("x")(Effect.void)]))),
        Test.dynamic(function*() {
          return Test.suite([Test.test("y")(Effect.void)])
        })
      ])
    )
    const ended = events.filter((event): event is TestEvent.TestEnded => event._tag === "TestEnded")
    assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels]), [
      ["0/0", ["s", "files", "x"]],
      ["1/0", ["s", "y"]]
    ])
  })

  yield* Test.test("specs it makes as an iterable form a group in its place")(function*() {
    const lazily = function*() {
      yield Test.test("x")(Effect.void)
      yield Test.test("y")(Effect.void)
    }
    const events = yield* eventsOf(
      Test.suite("s")([
        Test.dynamic("array")(Effect.succeed([Test.test("a")(Effect.void), Test.test("b")(Effect.void)])),
        Test.dynamic("generator")(Effect.sync(lazily))
      ])
    )
    assert.deepStrictEqual(events.filter((event) => event._tag === "Discovered").map(describeEvent), [
      "Discovered { {0 …} {1 …}}",
      "Discovered {0 0/0 0/1}",
      "Discovered {1 1/0 1/1}"
    ])
    const ended = events.filter((event): event is TestEvent.TestEnded => event._tag === "TestEnded")
    assert.deepStrictEqual(ended.map(({ id, labels }) => [id, labels.join(" › ")]), [
      ["0/0", "s › array › a"],
      ["0/1", "s › array › b"],
      ["1/0", "s › generator › x"],
      ["1/1", "s › generator › y"]
    ])
  })
})
