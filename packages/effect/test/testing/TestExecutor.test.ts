import { assert } from "@effect/vitest"

import { Cause, Console, Context, Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect"

import { SchemaBinary } from "effect/encoding"

import type { RpcSerialization } from "effect/rpc"

import { Test, TestAnnotation, TestClock, TestConsole, TestExecutor } from "effect/testing"

const boom = new Error("boom")

class Counter extends Context.Service<Counter, {
  readonly id: number
}>()("Counter") {
}

export const testExecutor = Test.suite("TestExecutor", [
  Test.suite("run", function*() {
    const describeEvent = (event: TestExecutor.Event) =>
      event._tag === "TestEnded" ? `${event._tag} ${event.id} ${event.result._tag}` : `${event._tag} ${event.id}`
    const runWithEvents = Effect.fnUntraced(function*(
      spec: Test.Spec<never> | {
        readonly [name: string]: Test.Spec<never>
      },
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
    return [
      Test.test("walks a spec in order, one child at a time by default, and sums up the results", () =>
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
        })),
      Test.test("runs the children of a group at once under concurrent", () =>
        Effect.gen(function*() {
          // Run one at a time, "waits" would never see "signals" finish
          const signal = yield* Deferred.make<void>()
          const spec = Test.suite("s", [
            Test.test("waits", Deferred.await(signal)),
            Test.test("signals", Deferred.succeed(signal, undefined))
          ]).pipe(Test.concurrent())
          const { summary } = yield* runWithEvents(spec)
          assert.strictEqual(summary.passed, 2)
        })),
      Test.test("the concurrency nearest to a group wins over the run's", () =>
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
        })),
      Test.test("gives each test its own TestClock and TestConsole", () =>
        Effect.gen(function*() {
          const now = Effect.clockWith((clock) => Effect.succeed(clock.currentTimeMillisUnsafe()))
          const spec = Test.suite("s", [
            Test.test("adjusts", Effect.andThen(TestClock.adjust("1 hour"), Console.log("logged"))),
            Test.test(
              "starts at zero",
              Effect.flatMap(now, (millis) => millis === 0 ? Effect.void : Effect.fail(millis))
            ),
            Test.test(
              "logs nothing yet",
              Effect.flatMap(TestConsole.logLines, (lines) => lines.length === 0 ? Effect.void : Effect.fail(lines))
            )
          ])
          const { summary } = yield* runWithEvents(spec)
          assert.strictEqual(summary.passed, 3)
        })),
      Test.test("tests do not inherit the layer memo map of whatever runs them", () =>
        Effect.gen(function*() {
          let built = 0
          const counted = Layer.effectDiscard(Effect.sync(() => built++))
          // a host that already built `counted` in its memo map
          const host = yield* Layer.makeMemoMap
          yield* Layer.buildWithMemoMap(counted, host, yield* Effect.scope)
          const spec = Test.test("builds", Effect.asVoid(Layer.build(counted)))
          const summary = yield* TestExecutor.run(spec).pipe(Effect.provideService(Layer.CurrentMemoMap, host))
          assert.strictEqual(summary.passed, 1)
          assert.strictEqual(built, 2)
        })),
      Test.test("Test.live runs tests with the live clock instead", () =>
        Effect.gen(function*() {
          const now = Test.test(
            "is not at zero",
            Effect.flatMap(
              Effect.clockWith((clock) => Effect.succeed(clock.currentTimeMillisUnsafe())),
              (millis) => millis > 0 ? Effect.void : Effect.fail(millis)
            )
          )
          const summary = yield* TestExecutor.run(
            Test.suite("s", [Test.test("sleeps", Effect.sleep("10 millis")), now]).pipe(Test.live)
          )
          assert.strictEqual(summary.passed, 2)
        })),
      Test.test("runs setup once when the run reaches it and releases it once everything beneath has run", () =>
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
        })),
      Test.test("provideShared gives every test beneath the same instance", () =>
        Effect.gen(function*() {
          let built = 0
          const layer = Layer.effect(Counter, Effect.sync(() => ({ id: ++built })))
          const seen: Array<number> = []
          const record = Effect.map(Effect.service(Counter), (counter) => seen.push(counter.id))
          const spec = Test.suite("s", [Test.test("a", record), Test.test("b", record)]).pipe(Test.provideShared(layer))
          yield* TestExecutor.run(spec)
          assert.deepStrictEqual(seen, [1, 1])
        })),
      Test.test("when setup fails, nothing beneath runs and every test beneath fails with its cause", () =>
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
          // two tests and the dynamic suite
          assert.strictEqual(summary.failed, 3)
          assert.strictEqual(summary.failures.length, 3)
        })),
      Test.test("a dynamic suite produces its tests when the run reaches it, and fails when producing them fails", () =>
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
        })),
      Test.test("interrupting a run still ends the running test and its group", () =>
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
        })),
      Test.test("bail: after that many failures nothing new starts", () =>
        Effect.gen(function*() {
          const spec = Test.suite("s", [
            Test.test("a", Effect.fail("nope")),
            Test.test("b", Effect.fail("nope")),
            Test.test("c", () => {})
          ])
          const { summary, trace } = yield* runWithEvents(spec, { bail: 1 })
          assert.deepStrictEqual(trace, ["SuiteStarted ", "TestStarted 0", "TestEnded 0 Failed", "SuiteEnded "])
          assert.strictEqual(summary.failed, 1)
        })),
      Test.suite("files", [
        Test.test("fromModule keeps every exported spec, by export name", () => {
          const a = Test.test("a", () => {})
          const b = Test.suite("b", [])
          assert.deepStrictEqual(TestExecutor.fromModule({ a, helper: () => {}, value: 1, default: b }), {
            a,
            default: b
          })
        }),
        Test.test("specs given by name form one group, with their names as ids", () =>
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
      ]),
      Test.suite("selection", function*() {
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
          readonly [
            string,
            TestExecutor.Selection,
            ReadonlyArray<string>,
            ReadonlyArray<string>
          ]
        > = [
          ["ids", { ids: ["0"] }, ["TestEnded 0/0 Succeeded"], ["db setup"]],
          ["tags", { tags: ["unit"] }, ["TestEnded 1 Succeeded", "TestEnded 2/0 Succeeded"], ["produced"]],
          ["excludeTags", { excludeTags: ["db", "unit"] }, ["TestEnded 2/1 Succeeded"], ["produced"]],
          ["name", { name: "s db" }, ["TestEnded 0/0 Succeeded"], ["db setup", "produced"]]
        ]
        return selections.map(([label, select, ended, log]) =>
          Test.test(`selects by ${label}, keeping ids, and skips setup with nothing selected beneath`, () =>
            Effect.gen(function*() {
              const entries: Array<string> = []
              const { trace } = yield* runWithEvents(tagged(entries), { select })
              assert.deepStrictEqual(trace.filter((entry) => entry.startsWith("TestEnded")), ended)
              assert.deepStrictEqual(entries, log)
            }))
        )
      })
    ]
  }),
  Test.suite("stream", [
    Test.test("emits the events of the run", () =>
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
      })),
    Test.test("stopping the stream interrupts the run", () =>
      Effect.gen(function*() {
        // If the run went on, the second test would never end
        const spec = Test.suite("s", [Test.test("fails", Effect.fail("nope")), Test.test("hangs", Effect.never)])
        const events = yield* TestExecutor.stream(spec).pipe(
          Stream.takeUntil((event) => event._tag === "TestEnded" && event.result._tag === "Failed"),
          Stream.runCollect
        )
        assert.deepStrictEqual(events.map((event) => event._tag), ["SuiteStarted", "TestStarted", "TestEnded"])
      }))
  ]),
  Test.suite("failOnNoTests", [
    Test.test("specs that define no tests fail with NoTestsError", () =>
      Effect.gen(function*() {
        for (
          const specs of [{}, Test.suite("empty", []), { helper: Test.suite("nested", [Test.suite("empty", [])]) }]
        ) {
          const summary = yield* TestExecutor.run(specs)
          assert.strictEqual(summary.failed, 1)
          const failure = summary.failures[0] as TestExecutor.SuiteFailed
          assert.instanceOf(Cause.squash(failure.cause), TestExecutor.NoTestsError)
        }
      })),
    Test.test("is on by default, and can be turned off", () =>
      Effect.gen(function*() {
        const summary = yield* TestExecutor.run({}, { failOnNoTests: false })
        assert.deepStrictEqual([summary.passed, summary.failed], [0, 0])
      })),
    Test.test("specs whose tests are all left out by a selection do not fail", () =>
      Effect.gen(function*() {
        const summary = yield* TestExecutor.run(Test.test("a", () => {}), { select: { tags: ["none"] } })
        assert.deepStrictEqual([summary.passed, summary.failed], [0, 0])
      }))
  ]),
  Test.suite("output", function*() {
    const endedOf = (events: ReadonlyArray<TestExecutor.Event>, id: string) =>
      events.find((event) => event._tag === "TestEnded" && event.id === id) as TestExecutor.TestEnded
    const outputOf = (event: TestExecutor.TestEnded) =>
      TestAnnotation.get(event.result.annotations, TestAnnotation.output).map((entry) =>
        `${entry.source} ${entry.level} ${entry.message}`
      )
    return [
      Test.test("captures each test's logs and console calls in order, instead of printing them", () =>
        Effect.gen(function*() {
          const spec = Test.test("a", function*() {
            yield* Effect.log("one")
            yield* Console.error("two", { n: 2 })
            yield* Effect.logWarning("three").pipe(Effect.annotateLogs("key", "value"))
            // the test's TestConsole still has its lines
            const lines = yield* TestConsole.errorLines
            if (lines.length !== 2) {
              return yield* Effect.fail(lines)
            }
          })
          const events = yield* Stream.runCollect(TestExecutor.stream(spec))
          const ended = endedOf(events, "")
          assert.strictEqual(ended.result._tag, "Succeeded")
          assert.deepStrictEqual(outputOf(ended), ["log Info one", "console error two {\"n\":2}", "log Warn three"])
          assert.deepStrictEqual(TestAnnotation.get(ended.result.annotations, TestAnnotation.output)[2].annotations, {
            key: "value"
          })
        })),
      Test.test("attributes the output of tests that run at once to the test that wrote it", () =>
        Effect.gen(function*() {
          const writes = (name: string) =>
            Test.test(name, function*() {
              for (let i = 0; i < 3; i++) {
                yield* Effect.log(`${name} ${i}`)
                yield* Effect.yieldNow
              }
            })
          const events = yield* Stream.runCollect(
            TestExecutor.stream(Test.suite("s", [writes("a"), writes("b")]).pipe(Test.concurrent()))
          )
          assert.deepStrictEqual(outputOf(endedOf(events, "0")), ["log Info a 0", "log Info a 1", "log Info a 2"])
          assert.deepStrictEqual(outputOf(endedOf(events, "1")), ["log Info b 0", "log Info b 1", "log Info b 2"])
        })),
      Test.test("captures logs with Test.live too", () =>
        Effect.gen(function*() {
          const events = yield* Stream.runCollect(
            TestExecutor.stream(Test.test("a", Effect.log("captured")).pipe(Test.live))
          )
          assert.deepStrictEqual(outputOf(endedOf(events, "")), ["log Info captured"])
        })),
      Test.test("the output of failing setup goes with the tests it fails", () =>
        Effect.gen(function*() {
          const spec = Test.suite("s", [Test.test("a", () => {})]).pipe(
            Test.beforeAll(Effect.andThen(Effect.log("connecting"), Effect.fail("no database")))
          )
          const events = yield* Stream.runCollect(TestExecutor.stream(spec))
          const ended = endedOf(events, "0")
          assert.strictEqual(ended.result._tag, "Failed")
          assert.deepStrictEqual(outputOf(ended), ["log Info connecting"])
        }))
    ]
  }),
  Test.suite("over the wire", function*() {
    const spec = Test.suite("s", [
      Test.test("a", () => {}).pipe(Test.tag("unit")),
      Test.test("b", Effect.andThen(Effect.log("before failing"), Effect.fail(boom))).pipe(Test.retries(1))
    ])
    // What a worker and a host do with each event, given the codec of their transport
    const roundTrip = Effect.fnUntraced(function*(codecFor: RpcSerialization.CodecFor) {
      const codec = codecFor(TestExecutor.Event)
      const events = yield* Stream.runCollect(TestExecutor.stream(spec))
      return yield* Effect.forEach(
        events,
        (event) =>
          TestExecutor.serializeEvent(event, codecFor).pipe(
            Effect.flatMap(Schema.encodeEffect(codec)),
            Effect.flatMap(Schema.decodeUnknownEffect(codec)),
            Effect.map((received) => TestExecutor.deserializeEvent(received, codecFor))
          )
      )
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
      // both runs logged
      assert.deepStrictEqual(
        TestAnnotation.get(failure.annotations, TestAnnotation.output).map((entry) => entry.message),
        [
          "before failing",
          "before failing"
        ]
      )
    }
    return [
      Test.test("events survive a JSON round trip", () => Effect.map(roundTrip(Schema.toCodecJson), assertResults)),
      Test.test("events survive a SchemaBinary round trip", () =>
        Effect.map(roundTrip(SchemaBinary.toCodec), assertResults)),
      Test.test("events survive a round trip with any codec", () =>
        Effect.map(roundTrip(Schema.toCodecStringTree as RpcSerialization.CodecFor), assertResults))
    ]
  })
])
