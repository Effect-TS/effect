import { assert, describe, it } from "@effect/vitest"
import { Cause, Context, Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect"
import { SchemaBinary } from "effect/encoding"
import type { RpcSerialization } from "effect/rpc"
import { Test, TestAnnotation, TestClock, TestExecutor } from "effect/testing"

const boom = new Error("boom")

class Counter extends Context.Service<Counter, { readonly id: number }>()("Counter") {}

describe("TestExecutor", () => {
  describe("run", () => {
    const describeEvent = (event: TestExecutor.Event) =>
      event._tag === "TestEnded" ? `${event._tag} ${event.id} ${event.result._tag}` : `${event._tag} ${event.id}`

    const runWithEvents = Effect.fnUntraced(function*(
      spec: Test.Spec<never> | { readonly [name: string]: Test.Spec<never> },
      options?: TestExecutor.RunOptions
    ) {
      const events: Array<TestExecutor.Event> = []
      const summary = yield* TestExecutor.run(spec, {
        ...options,
        onEvent: (event) => Effect.sync(() => events.push(event))
      })
      return { summary, events, trace: events.map(describeEvent) }
    })

    const endedResult = (events: ReadonlyArray<TestExecutor.Event>, id: string): Test.Success | Test.Failure => {
      const ended = events.find((event) => event._tag === "TestEnded" && event.id === id)
      assert.isDefined(ended)
      return (ended as TestExecutor.TestEnded).result
    }

    it.effect("walks a spec in order, one child at a time by default, and sums up the results", () =>
      Effect.gen(function*() {
        const spec = Test.suite("s", [
          Test.test("a", () => {}),
          Test.suite("inner", [Test.test("b", Effect.fail("nope"))]),
          Test.test("c", () => {}).pipe(Test.ignore)
        ])
        const { events, summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace, [
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Succeeded",
          "SuiteStarted 1",
          "TestStarted 1/0",
          "TestEnded 1/0 Failed",
          "SuiteEnded 1",
          "TestStarted 2",
          "TestEnded 2 Ignored",
          "SuiteEnded "
        ])
        assert.deepStrictEqual(events.find((event) => event.id === "1/0")?.labels, ["s", "inner", "b"])
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual(summary.ignored, 1)
        assert.deepStrictEqual(summary.failures.map((failure) => failure.id), ["1/0"])
      }))

    it.effect("runs the children of a group at once under concurrent", () =>
      Effect.gen(function*() {
        // Run one at a time, "waits" would never see "signals" finish
        const signal = yield* Deferred.make<void>()
        const spec = Test.suite("s", [
          Test.test("waits", Deferred.await(signal)),
          Test.test("signals", Deferred.succeed(signal, undefined))
        ]).pipe(Test.concurrent())
        const { summary } = yield* runWithEvents(spec)
        assert.strictEqual(summary.passed, 2)
      }))

    it.effect("the concurrency nearest to a group wins over the run's", () =>
      Effect.gen(function*() {
        const spec = Test.suite("s", [Test.test("a", Effect.yieldNow), Test.test("b", Effect.yieldNow)]).pipe(
          Test.sequential
        )
        const { trace } = yield* runWithEvents(spec, { concurrency: "unbounded" })
        assert.deepStrictEqual(trace.slice(1, 5), [
          "TestStarted 0",
          "TestEnded 0 Succeeded",
          "TestStarted 1",
          "TestEnded 1 Succeeded"
        ])
      }))

    it.effect("gives each test its own TestClock", () =>
      Effect.gen(function*() {
        const now = Effect.clockWith((clock) => Effect.succeed(clock.currentTimeMillisUnsafe()))
        const spec = Test.suite("s", [
          Test.test("adjusts", TestClock.adjust("1 hour")),
          Test.test("starts at zero", Effect.flatMap(now, (millis) => millis === 0 ? Effect.void : Effect.fail(millis)))
        ])
        const { summary } = yield* runWithEvents(spec)
        assert.strictEqual(summary.passed, 2)
      }))

    it.effect("runs setup once when the run reaches it and releases it once everything beneath has run", () =>
      Effect.gen(function*() {
        const log: Array<string> = []
        const note = (entry: string) => Effect.sync(() => log.push(entry))
        const spec = Test.suite("s", [Test.test("a", () => {}), Test.test("b", () => {})]).pipe(
          Test.aroundAll(note("before"), note("after"))
        )
        yield* TestExecutor.run(spec, {
          onEvent: (event) => event._tag === "TestStarted" ? Effect.void : note(describeEvent(event))
        })
        // aroundAll wraps the whole suite, group events included
        assert.deepStrictEqual(log, [
          "before",
          "SuiteStarted ",
          "TestEnded 0 Succeeded",
          "TestEnded 1 Succeeded",
          "SuiteEnded ",
          "after"
        ])
      }))

    it.effect("provideShared gives every test beneath the same instance", () =>
      Effect.gen(function*() {
        let built = 0
        const layer = Layer.effect(Counter, Effect.sync(() => ({ id: ++built })))
        const seen: Array<number> = []
        const record = Effect.map(Effect.service(Counter), (counter) => seen.push(counter.id))
        const spec = Test.suite("s", [Test.test("a", record), Test.test("b", record)]).pipe(Test.provideShared(layer))
        yield* TestExecutor.run(spec)
        assert.deepStrictEqual(seen, [1, 1])
      }))

    it.effect("when setup fails, nothing beneath runs and every test beneath fails with its cause", () =>
      Effect.gen(function*() {
        let ran = false
        let produced = false
        const spec = Test.suite("s", [
          Test.test("a", () => {
            ran = true
          }),
          Test.suite("inner", [Test.test("b", () => {
            ran = true
          })]),
          Test.suite("dynamic", () => {
            produced = true
            return []
          })
        ]).pipe(Test.beforeAll(Effect.fail("setup")))
        const { events, summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace, [
          "SuiteStarted ",
          "TestEnded 0 Failed",
          "SuiteStarted 1",
          "TestEnded 1/0 Failed",
          "SuiteEnded 1",
          "SuiteFailed 2",
          "SuiteEnded "
        ])
        assert.isFalse(ran)
        assert.isFalse(produced)
        assert.strictEqual(Cause.squash((endedResult(events, "1/0") as Test.Failure).cause), "setup")
        assert.strictEqual(summary.failed, 2)
        assert.strictEqual(summary.failures.length, 3)
      }))

    it.effect("a dynamic suite produces its tests when the run reaches it, and fails when producing them fails", () =>
      Effect.gen(function*() {
        const spec = Test.suite("s", [
          Test.suite("produced", () => [Test.test("a", () => {}), Test.test("b", () => {})]),
          Test.suite("broken", Effect.fail("nope"))
        ])
        const { events, summary, trace } = yield* runWithEvents(spec)
        assert.deepStrictEqual(trace, [
          "SuiteStarted ",
          "SuiteStarted 0",
          "TestStarted 0/0",
          "TestEnded 0/0 Succeeded",
          "TestStarted 0/1",
          "TestEnded 0/1 Succeeded",
          "SuiteEnded 0",
          "SuiteFailed 1",
          "SuiteEnded "
        ])
        const suiteFailed = events.find((event) => event._tag === "SuiteFailed") as TestExecutor.SuiteFailed
        assert.strictEqual(Cause.squash(suiteFailed.cause), "nope")
        assert.strictEqual(summary.passed, 2)
        assert.strictEqual(summary.failures.length, 1)
      }))

    it.effect("interrupting a run still ends the running test and its group", () =>
      Effect.gen(function*() {
        const started = yield* Deferred.make<void>()
        const events: Array<TestExecutor.Event> = []
        const spec = Test.suite("s", [
          Test.test("hangs", Effect.andThen(Deferred.succeed(started, undefined), Effect.never))
        ])
        const fiber = yield* Effect.forkChild(
          TestExecutor.run(spec, { onEvent: (event) => Effect.sync(() => events.push(event)) })
        )
        yield* Deferred.await(started)
        yield* Fiber.interrupt(fiber)
        assert.deepStrictEqual(events.map(describeEvent), [
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Failed",
          "SuiteEnded "
        ])
        assert.isTrue(Cause.hasInterrupts((endedResult(events, "0") as Test.Failure).cause))
      }))

    it.effect("bail: after that many failures nothing new starts", () =>
      Effect.gen(function*() {
        const spec = Test.suite("s", [
          Test.test("a", Effect.fail("nope")),
          Test.test("b", Effect.fail("nope")),
          Test.test("c", () => {})
        ])
        const { summary, trace } = yield* runWithEvents(spec, { bail: 1 })
        assert.deepStrictEqual(trace, ["SuiteStarted ", "TestStarted 0", "TestEnded 0 Failed", "SuiteEnded "])
        assert.strictEqual(summary.failed, 1)
      }))

    describe("files", () => {
      it("fromModule keeps every exported spec, by export name", () => {
        const a = Test.test("a", () => {})
        const b = Test.suite("b", [])
        assert.deepStrictEqual(TestExecutor.fromModule({ a, helper: () => {}, value: 1, default: b }), {
          a,
          default: b
        })
      })

      it.effect("specs given by name form one group, with their names as ids", () =>
        Effect.gen(function*() {
          const { trace } = yield* runWithEvents({
            addition: Test.suite("addition", [Test.test("adds", () => {})]),
            division: Test.test("divides", () => {})
          })
          assert.deepStrictEqual(trace, [
            "SuiteStarted ",
            "SuiteStarted addition",
            "TestStarted addition/0",
            "TestEnded addition/0 Succeeded",
            "SuiteEnded addition",
            "TestStarted division",
            "TestEnded division Succeeded",
            "SuiteEnded "
          ])
        }))
    })

    describe("listing and selection", () => {
      const describeNode = (node: TestExecutor.Node) => `${node._tag} ${node.id}`

      it("list shows what a run would reach, with its ids, without running anything", () => {
        let produced = false
        const spec = Test.suite("s", [
          Test.test("a", () => {}).pipe(Test.tag("db")),
          Test.suite("inner", [Test.test("b", () => {})]).pipe(Test.beforeAll(Effect.die("must not run"))),
          Test.suite("dynamic", () => {
            produced = true
            return []
          })
        ])
        const nodes = TestExecutor.list(spec)
        assert.deepStrictEqual(nodes.map(describeNode), ["Suite ", "Test 0", "Suite 1", "Test 1/0", "Dynamic 2"])
        assert.deepStrictEqual(nodes[1].labels, ["s", "a"])
        assert.deepStrictEqual(
          TestAnnotation.get((nodes[1] as TestExecutor.TestNode).annotations, TestAnnotation.tagged),
          ["db"]
        )
        assert.isFalse(produced)
      })

      // ids: "0" db suite (with setup) > "0/0" a; "1" b; "2" dynamic > "2/0" c, "2/1" d
      const tagged = (log: Array<string>) =>
        Test.suite("s", [
          Test.suite("db", [Test.test("a", () => {})]).pipe(
            Test.tag("db"),
            Test.beforeAll(Effect.sync(() => log.push("db setup")))
          ),
          Test.test("b", () => {}).pipe(Test.tag("unit")),
          Test.suite("dynamic", () => {
            log.push("produced")
            return [Test.test("c", () => {}).pipe(Test.tag("unit")), Test.test("d", () => {})]
          })
        ])

      const selections: ReadonlyArray<
        readonly [string, TestExecutor.Selection, ReadonlyArray<string>, ReadonlyArray<string>]
      > = [
        ["ids", { ids: ["0"] }, ["TestEnded 0/0 Succeeded"], ["db setup"]],
        ["tags", { tags: ["unit"] }, ["TestEnded 1 Succeeded", "TestEnded 2/0 Succeeded"], ["produced"]],
        ["excludeTags", { excludeTags: ["db", "unit"] }, ["TestEnded 2/1 Succeeded"], ["produced"]],
        ["name", { name: "s db" }, ["TestEnded 0/0 Succeeded"], ["db setup", "produced"]]
      ]
      for (const [label, select, ended, log] of selections) {
        it.effect(`selects by ${label}, keeping ids, and skips setup with nothing selected beneath`, () =>
          Effect.gen(function*() {
            const entries: Array<string> = []
            const { trace } = yield* runWithEvents(tagged(entries), { select })
            assert.deepStrictEqual(trace.filter((entry) => entry.startsWith("TestEnded")), ended)
            assert.deepStrictEqual(entries, log)
          }))
      }

      it("list applies a selection the way a run does", () => {
        const nodes = TestExecutor.list(tagged([]), { select: { tags: ["unit"] } })
        assert.deepStrictEqual(nodes.map(describeNode), ["Suite ", "Test 1", "Dynamic 2"])
      })
    })
  })

  describe("stream", () => {
    it.effect("emits the events of the run", () =>
      Effect.gen(function*() {
        const spec = Test.suite("s", [Test.test("a", () => {}), Test.test("b", Effect.fail("nope"))])
        const events = yield* Stream.runCollect(TestExecutor.stream(spec))
        assert.deepStrictEqual(events.map((event) => event._tag), [
          "SuiteStarted",
          "TestStarted",
          "TestEnded",
          "TestStarted",
          "TestEnded",
          "SuiteEnded"
        ])
        const summary = events.reduce(TestExecutor.summarize, TestExecutor.emptySummary)
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
      }))

    it.effect("stopping the stream interrupts the run", () =>
      Effect.gen(function*() {
        // If the run went on, the second test would never end
        const spec = Test.suite("s", [Test.test("fails", Effect.fail("nope")), Test.test("hangs", Effect.never)])
        const events = yield* TestExecutor.stream(spec).pipe(
          Stream.takeUntil((event) => event._tag === "TestEnded" && event.result._tag === "Failed"),
          Stream.runCollect
        )
        assert.deepStrictEqual(events.map((event) => event._tag), ["SuiteStarted", "TestStarted", "TestEnded"])
      }))
  })

  describe("over the wire", () => {
    const spec = Test.suite("s", [
      Test.test("a", () => {}).pipe(Test.tag("unit")),
      Test.test("b", Effect.fail(boom)).pipe(Test.retries(1))
    ])

    // What a worker and a host do with each event, given the codec of their transport
    const roundTrip = Effect.fnUntraced(function*(codecFor: RpcSerialization.CodecFor) {
      const codec = codecFor(TestExecutor.Event)
      const events = yield* Stream.runCollect(TestExecutor.stream(spec))
      return yield* Effect.forEach(events, (event) =>
        TestExecutor.serializeEvent(event, codecFor).pipe(
          Effect.flatMap(Schema.encodeEffect(codec)),
          Effect.flatMap(Schema.decodeUnknownEffect(codec)),
          Effect.map((received) => TestExecutor.deserializeEvent(received, codecFor))
        ))
    })

    const assertResults = (received: ReadonlyArray<TestExecutor.Event>) => {
      const started = received.find((event) => event._tag === "TestStarted") as TestExecutor.TestStarted
      assert.deepStrictEqual(TestAnnotation.get(started.annotations, TestAnnotation.tagged), ["unit"])
      const summary = received.reduce(TestExecutor.summarize, TestExecutor.emptySummary)
      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 1)
      const failure = (summary.failures[0] as TestExecutor.TestEnded).result as Test.Failure
      assert.include(Cause.pretty(failure.cause), "boom")
      assert.strictEqual(TestAnnotation.get(failure.annotations, TestAnnotation.retried), 1)
    }

    it.effect("events survive a JSON round trip", () => Effect.map(roundTrip(Schema.toCodecJson), assertResults))

    it.effect("events survive a SchemaBinary round trip", () =>
      Effect.map(roundTrip(SchemaBinary.toCodec), assertResults))

    it.effect("events survive a round trip with any codec", () =>
      Effect.map(roundTrip(Schema.toCodecStringTree as RpcSerialization.CodecFor), assertResults))
  })
})
