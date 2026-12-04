import { assert } from "@effect/vitest"
import { Cause, Clock, Console, Context, Deferred, Duration, Effect, Fiber, Layer, Schema, Stream } from "effect"
import {
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  TestExecutor,
  TestFailure,
  TestLogger,
  TestReport,
  TestServices
} from "effect/testing"
import { failureOf, failureText, makeNotes, outcomes, outputOf, renderTree, trace } from "./support.ts"

class LayerTag extends Context.Service<LayerTag, { readonly name: string }>()("LayerTag") {}

const attemptNote = TestAnnotation.make<ReadonlyArray<string>>("test/AttemptNote", {
  schema: Schema.Array(Schema.String),
  initial: [],
  combine: (a, b) => [...a, ...b]
})

export default Test.root("Running")(function*() {
  yield* Test.suite("lifecycle")(function*() {
    yield* Test.test(
      "a run goes beforeEach, fresh test services, layers outermost first, body, layers released, afterEach in reverse, then hook resources"
    )(function*() {
      const { note, notes } = makeNotes()
      const layerOf = (name: string) =>
        Layer.effect(
          LayerTag,
          Effect.acquireRelease(
            Effect.gen(function*() {
              // test services are already in place before the outermost layer builds
              if (name === "outer") {
                assert.strictEqual(yield* Clock.currentTimeMillis, 0)
              }
              yield* note(`${name}:layer:acquire`)
              return { name }
            }),
            () => note(`${name}:layer:release`)
          )
        )

      const spec = Test.suite({ label: "outer", layer: layerOf("outer") })([
        Test.aroundEach(
          Effect.gen(function*() {
            // beforeEach runs on the live clock, before fresh test services are built
            assert.isAbove(yield* Clock.currentTimeMillis, 0)
            yield* Effect.addFinalizer(() => note("outer:hook:release"))
            yield* note("outer:beforeEach")
          }),
          note("outer:afterEach")
        ),
        Test.suite({ label: "inner", layer: layerOf("inner") })([
          Test.aroundEach(
            Effect.gen(function*() {
              yield* Effect.addFinalizer(() => note("inner:hook:release"))
              yield* note("inner:beforeEach")
            }),
            note("inner:afterEach")
          ),
          Test.test({ label: "t", layer: layerOf("test") })(function*() {
            assert.strictEqual((yield* LayerTag).name, "test")
            yield* TestClock.adjust("1 second")
            yield* note("body")
          })
        ])
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), { "outer › inner › t": "Succeeded" })
      assert.deepStrictEqual(notes, [
        "outer:beforeEach",
        "inner:beforeEach",
        "outer:layer:acquire",
        "inner:layer:acquire",
        "test:layer:acquire",
        "body",
        "test:layer:release",
        "inner:layer:release",
        "outer:layer:release",
        "inner:afterEach",
        "outer:afterEach",
        "inner:hook:release",
        "outer:hook:release"
      ])
    })

    yield* Test.test("fibers the body forked are interrupted when the run ends")(function*() {
      const started = yield* Deferred.make<void>()
      let interrupted = false

      const report = yield* Test.run(
        Test.test("forks")(function*() {
          yield* Effect.forkChild(
            Effect.onInterrupt(
              Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
              () => Effect.sync(() => void (interrupted = true))
            )
          )
          yield* Deferred.await(started)
        })
      )

      assert.deepStrictEqual(outcomes(report), { forks: "Succeeded" })
      assert.isTrue(interrupted)
    })

    yield* Test.test("a suite starts, runs its children in order, one at a time by default, and ends with a summary")(
      function*() {
        const { note, notes } = makeNotes()
        let active = 0
        let maxActive = 0

        const step = Effect.fnUntraced(function*(name: string, fail = false) {
          active++
          maxActive = Math.max(maxActive, active)
          yield* note(`${name}:start`)
          yield* Effect.yieldNow
          yield* note(`${name}:end`)
          active--
          if (fail) return yield* Effect.fail("boom")
        })

        const spec = Test.suite("s")([
          Test.test("a")(step("a")),
          Test.test("b")(step("b", true)),
          Test.test({ label: "c", ignore: true })(step("c")),
          Test.test("d")(step("d"))
        ])

        const report = yield* Test.run(spec)
        assert.strictEqual(maxActive, 1)
        assert.deepStrictEqual(notes, ["a:start", "a:end", "b:start", "b:end", "d:start", "d:end"])
        assert.deepStrictEqual(trace(report.events), [
          "Discovered",
          "SuiteStarted ",
          "TestStarted 0",
          "TestEnded 0 Succeeded",
          "TestStarted 1",
          "TestEnded 1 Failed",
          "TestStarted 2",
          "TestEnded 2 Ignored",
          "TestStarted 3",
          "TestEnded 3 Succeeded",
          "SuiteEnded "
        ])
        assert.deepStrictEqual([report.summary.passed, report.summary.failed, report.summary.ignored], [2, 1, 1])
        assert.deepStrictEqual(
          report.summary.failures.map((failure) => [failure._tag, failure.id]),
          [["TestEnded", "1"]]
        )
      }
    )

    yield* Test.test("a suite ends after its cleanup")(function*() {
      const { note, notes } = makeNotes()
      const shared = Layer.effect(
        LayerTag,
        Effect.acquireRelease(
          Effect.succeed({ name: "shared" }),
          () => note("shared:release")
        )
      )
      const spec = Test.suite({ label: "s", shared })([
        Test.afterAll(note("afterAll")),
        Test.test("t")(note("body"))
      ])

      yield* TestExecutor.run(spec, {
        onEvent: (event) =>
          event._tag === "SuiteStarted" || event._tag === "SuiteEnded" || event._tag === "SuiteFailed"
            ? note(event._tag)
            : Effect.void
      })

      assert.deepStrictEqual(notes, ["SuiteStarted", "body", "afterAll", "shared:release", "SuiteEnded"])
    })

    yield* Test.test("a failed suite fails before it ends, after its cleanup")(function*() {
      const { note, notes } = makeNotes()
      const shared = Layer.effect(
        LayerTag,
        Effect.acquireRelease(
          Effect.succeed({ name: "shared" }),
          () => note("shared:release")
        )
      )
      const spec = Test.suite({ label: "s", shared })([
        Test.afterAll(Effect.andThen(note("afterAll"), Effect.fail("cleanup boom"))),
        Test.test("t")(note("body"))
      ])

      const summary = yield* TestExecutor.run(spec, {
        onEvent: (event) =>
          event._tag === "SuiteStarted" || event._tag === "SuiteEnded" || event._tag === "SuiteFailed"
            ? note(event._tag)
            : Effect.void
      })

      assert.strictEqual(summary.failed, 1)
      assert.deepStrictEqual(notes, ["SuiteStarted", "body", "afterAll", "shared:release", "SuiteFailed", "SuiteEnded"])
    })
  })

  yield* Test.suite("retries and repeats")(function*() {
    yield* Test.test(
      "a failing test is retried up to retries times, passes when an attempt passes, and counts retries"
    )(
      function*() {
        let attempts = 0
        const report = yield* Test.run(
          Test.test({ label: "flaky", retries: 3 })(function*() {
            attempts++
            if (attempts < 3) return yield* Effect.fail(`attempt ${attempts}`)
          })
        )

        const test = TestReport.test(report, ["flaky"])
        assert.isDefined(test)
        assert.strictEqual(attempts, 3)
        assert.strictEqual(test.result?._tag, "Succeeded")
        assert.strictEqual(TestAnnotation.get(test.annotations, TestAnnotation.retried), 2)
      }
    )

    yield* Test.test("a test fails once its retries are used up")(function*() {
      let attempts = 0
      const report = yield* Test.run(
        Test.test({ label: "always fails", retries: 2 })(function*() {
          attempts++
          return yield* Effect.fail(`attempt ${attempts}`)
        })
      )

      const test = TestReport.test(report, ["always fails"])
      assert.isDefined(test)
      assert.strictEqual(attempts, 3)
      assert.strictEqual(test.result?._tag, "Failed")
      assert.strictEqual(TestAnnotation.get(test.annotations, TestAnnotation.retried), 2)
      assert.include(failureText(TestReport.test(report, ["always fails"])), "attempt 3")
    })

    yield* Test.test("a passing test runs repeats times and counts the extra runs")(function*() {
      let runs = 0
      const report = yield* Test.run(
        Test.test({ label: "steady", repeats: 3 })(function*() {
          runs++
        })
      )

      const test = TestReport.test(report, ["steady"])
      assert.isDefined(test)
      assert.strictEqual(runs, 3)
      assert.strictEqual(test.result?._tag, "Succeeded")
      assert.strictEqual(TestAnnotation.get(test.annotations, TestAnnotation.repeated), 2)
    })

    yield* Test.test("a repeated test stops at the first repeat that fails")(function*() {
      let runs = 0
      const report = yield* Test.run(
        Test.test({ label: "breaks", repeats: 4 })(function*() {
          runs++
          if (runs === 3) return yield* Effect.fail("third failed")
        })
      )

      const test = TestReport.test(report, ["breaks"])
      assert.isDefined(test)
      assert.strictEqual(runs, 3)
      assert.strictEqual(test.result?._tag, "Failed")
      assert.strictEqual(TestAnnotation.get(test.annotations, TestAnnotation.repeated), 2)
    })

    yield* Test.test("every attempt starts afresh with its own scope, hooks, services, layers and recorder")(
      function*() {
        const { note, notes } = makeNotes()
        let layerBuilds = 0
        let attempts = 0

        const layer = Layer.effect(
          LayerTag,
          Effect.acquireRelease(
            Effect.sync(() => {
              const id = ++layerBuilds
              notes.push(`layer:acquire:${id}`)
              return { name: `layer-${id}` }
            }),
            (service) => note(`${service.name}:release`)
          )
        )

        const spec = Test.suite({ label: "s", layer })([
          Test.aroundEach(note("before"), note("after")),
          Test.test({ label: "t", retries: 1 })(function*() {
            const attempt = ++attempts
            assert.strictEqual(yield* Clock.currentTimeMillis, 0)
            assert.deepStrictEqual(yield* TestConsole.logLines, [])
            assert.deepStrictEqual(yield* TestLogger.entries, [])
            assert.strictEqual((yield* LayerTag).name, `layer-${attempt}`)

            yield* Effect.addFinalizer(() => note(`scope:release:${attempt}`))
            yield* TestClock.adjust("1 minute")
            yield* Console.log(`console-${attempt}`)
            yield* Effect.log(`log-${attempt}`)
            yield* TestAnnotation.record(attemptNote, [`attempt-${attempt}`])
            yield* note(`body:${attempt}`)

            if (attempt === 1) return yield* Effect.fail("first fails")
          })
        ])

        const report = yield* Test.run(spec)
        const test = TestReport.test(report, ["s", "t"])
        assert.isDefined(test)
        assert.strictEqual(test.result?._tag, "Succeeded")
        assert.deepStrictEqual(notes, [
          "before",
          "layer:acquire:1",
          "body:1",
          "scope:release:1",
          "layer-1:release",
          "after",
          "before",
          "layer:acquire:2",
          "body:2",
          "scope:release:2",
          "layer-2:release",
          "after"
        ])
        assert.deepStrictEqual(TestAnnotation.get(test.annotations, attemptNote), ["attempt-2"])
        assert.deepStrictEqual(outputOf(test), ["Info log-2"])
      }
    )

    yield* Test.test("TestEnded carries the result, the annotations of the deciding attempt, and how long it took")(
      function*() {
        let attempts = 0
        const report = yield* Test.run(
          Test.test({ label: "timed", retries: 1, tags: ["unit"], layer: TestServices.live })(function*() {
            attempts++
            yield* TestAnnotation.record(attemptNote, [`try-${attempts}`])
            if (attempts === 1) return yield* Effect.fail("first")
            yield* Effect.sleep("25 millis")
          })
        )

        const ended = report.events.find((event) => event._tag === "TestEnded")
        assert.isDefined(ended)
        assert.strictEqual(ended.result._tag, "Succeeded")
        assert.deepStrictEqual(TestAnnotation.get(ended.annotations, attemptNote), ["try-2"])
        assert.strictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.retried), 1)
        assert.deepStrictEqual(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["unit"])
        assert.isAtLeast(Duration.toMillis(ended.duration), 15)
      }
    )
  })

  yield* Test.suite("failing")(function*() {
    const rows = [
      ["a failing body passes", Test.test({ label: "t", failing: true })(Effect.fail("boom")), "Succeeded"],
      ["a dying body passes", Test.test({ label: "t", failing: true })(Effect.die("crash")), "Succeeded"],
      [
        "a timing-out body passes",
        Test.test({ label: "t", failing: true, timeout: "20 millis" })(Effect.never),
        "Succeeded"
      ],
      ["a passing body fails", Test.test({ label: "t", failing: true })(Effect.void), "Failed"],
      ["an ignored test stays ignored", Test.test({ label: "t", failing: true, ignore: true })(Effect.void), "Ignored"],
      [
        "a test ignored by Effect stays ignored",
        Test.test({ label: "t", failing: true, ignore: Effect.succeed(true) })(Effect.void),
        "Ignored"
      ]
    ] as const

    for (const [label, spec, expected] of rows) {
      yield* Test.test(`failing: true — ${label}`)(function*() {
        const report = yield* Test.run(spec)
        assert.deepStrictEqual(outcomes(report), { t: expected })
        if (expected === "Failed") {
          const item = TestFailure.failures(failureOf(TestReport.test(report, ["t"])?.result).cause)[0]
          assert.deepStrictEqual(item, TestFailure.FailingTestPassed.make({}))
          assert.include(failureText(TestReport.test(report, ["t"])), "Expected the test to fail")
        }
      })
    }
  })

  yield* Test.suite("ignore")(function*() {
    yield* Test.test("ignore: true reports Ignored without running the test, its hooks or its layers")(function*() {
      const { note, notes } = makeNotes()
      const suiteLayer = Layer.effect(
        LayerTag,
        Effect.as(note("suite:layer"), { name: "suite" })
      )
      const testLayer = Layer.effect(
        LayerTag,
        Effect.as(note("test:layer"), { name: "test" })
      )

      const spec = Test.suite({ label: "s", layer: suiteLayer })([
        Test.aroundEach(note("beforeEach"), note("afterEach")),
        Test.test({ label: "t", ignore: true, layer: testLayer })(note("body"))
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), { "s › t": "Ignored" })
      assert.strictEqual(report.summary.ignored, 1)
      assert.deepStrictEqual(notes, [])
    })

    yield* Test.test("ignore: Effect decides before the test runs")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite("s")([
        Test.test({ label: "skip", ignore: Effect.succeed(true) })(note("skip")),
        Test.test({ label: "keep", ignore: Effect.succeed(false) })(note("keep"))
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual(outcomes(report), { "s › skip": "Ignored", "s › keep": "Succeeded" })
      assert.deepStrictEqual(notes, ["keep"])
    })

    yield* Test.test("ignore: Effect decides once per test, not again for its retries")(function*() {
      let checks = 0
      let attempts = 0
      const report = yield* Test.run(
        Test.test({
          label: "retried",
          retries: 2,
          ignore: Effect.sync(() => {
            checks++
            return false
          })
        })(function*() {
          attempts++
          if (attempts < 3) return yield* Effect.fail("again")
        })
      )

      assert.strictEqual(checks, 1)
      assert.strictEqual(attempts, 3)
      assert.deepStrictEqual(outcomes(report), { retried: "Succeeded" })
    })

    yield* Test.test("a failing ignore Effect fails the test without running it")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.test({ label: "broken", ignore: Effect.fail("cannot decide") })(note("body"))
      )

      assert.deepStrictEqual(outcomes(report), { broken: "Failed" })
      assert.include(failureText(TestReport.test(report, ["broken"])), "cannot decide")
      assert.deepStrictEqual(notes, [])
    })
  })

  yield* Test.suite("selection")(function*() {
    const spec = Test.suite("app")([
      Test.suite("api")([
        Test.test({ label: "creates", tags: ["fast"] })(Effect.void),
        Test.test({ label: "deletes", tags: ["slow"] })(Effect.void)
      ]),
      Test.suite({ label: "db", tags: ["db"] })([
        Test.test({ label: "creates", tags: ["fast"] })(Effect.void),
        Test.test({ label: "migrates", tags: ["slow"] })(Effect.void)
      ])
    ])

    const rows: ReadonlyArray<readonly [string, TestExecutor.Selection, ReadonlyArray<string>]> = [
      ["ids picking a single test", { ids: ["0/1"] }, ["0/1"]],
      ["ids picking a suite and everything beneath", { ids: ["1"] }, ["1/0", "1/1"]],
      ["tags matching tests", { tags: ["fast"] }, ["0/0", "1/0"]],
      ["tags matching a suite's inherited tag", { tags: ["db"] }, ["1/0", "1/1"]],
      ["excludeTags leaving out matching tests", { excludeTags: ["slow"] }, ["0/0", "1/0"]],
      ["name matching full label path", { name: "api creates" }, ["0/0"]],
      ["name matching across suites", { name: "creates" }, ["0/0", "1/0"]],
      ["tags and excludeTags combined", { tags: ["fast"], excludeTags: ["db"] }, ["0/0"]],
      [
        "every field combined: a test runs only when all match",
        { ids: ["1"], tags: ["fast", "slow"], excludeTags: ["slow"], name: "creates" },
        ["1/0"]
      ]
    ]

    for (const [label, select, expectedIds] of rows) {
      yield* Test.test(`selects by ${label}`)(function*() {
        const report = yield* Test.run(spec, { select })
        const ran = report.tests.filter((test) => test.result !== undefined)
        assert.deepStrictEqual(ran.map((test) => test.id), expectedIds)
      })
    }

    yield* Test.test(
      "unselected tests are discovered without running, and a suite with nothing selected beneath skips its setup"
    )(function*() {
      const { note, notes } = makeNotes()
      const shared = Layer.effect(
        LayerTag,
        Effect.as(note("b:shared"), { name: "b" })
      )

      const tree = Test.suite("root")([
        Test.suite("a")([Test.test("one")(note("a:one"))]),
        Test.suite({ label: "b", shared })([
          Test.aroundAll(note("b:beforeAll"), note("b:afterAll")),
          Test.test("two")(note("b:two"))
        ])
      ])

      const report = yield* Test.run(tree, { select: { ids: ["0"] } })
      const discovered = report.events.find((event) => event._tag === "Discovered")
      assert.isDefined(discovered)
      assert.strictEqual(renderTree(discovered.root), "{ {0 0/0} ({1 (1/0)})}")
      assert.deepStrictEqual(notes, ["a:one"])
      assert.isUndefined(report.events.find((event) => event._tag === "SuiteStarted" && event.id === "1"))
    })
  })

  yield* Test.suite("bail")(function*() {
    yield* Test.test("after bail failures, nothing more starts")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite("root")([
        Test.suite("first")([
          Test.test("t0")(Effect.andThen(note("t0"), Effect.fail("f1"))),
          Test.test("t1")(note("t1")),
          Test.test("t2")(Effect.andThen(note("t2"), Effect.fail("f2"))),
          Test.test("t3")(note("t3"))
        ]),
        Test.suite("second")([
          Test.beforeAll(note("second:beforeAll")),
          Test.test("t4")(note("t4"))
        ])
      ])

      const report = yield* Test.run(spec, { bail: 2 })
      assert.deepStrictEqual(notes, ["t0", "t1", "t2"])
      assert.deepStrictEqual([report.summary.passed, report.summary.failed], [1, 2])
      assert.isUndefined(report.events.find((event) => event._tag === "SuiteStarted" && event.id === "1"))
    })
  })

  yield* Test.suite("concurrency")(function*() {
    yield* Test.test("concurrency runs that many children of a suite at once")(function*() {
      const firstIn = yield* Deferred.make<void>()
      const secondIn = yield* Deferred.make<void>()
      let active = 0
      let maxActive = 0

      const track = Effect.fnUntraced(function*(body: Effect.Effect<void>) {
        active++
        maxActive = Math.max(maxActive, active)
        yield* body
        active--
      })

      const spec = Test.suite({ label: "par", concurrency: 2 })([
        Test.test("a")(track(Effect.andThen(Deferred.succeed(firstIn, undefined), Deferred.await(secondIn)))),
        Test.test("b")(track(Effect.andThen(Deferred.succeed(secondIn, undefined), Deferred.await(firstIn)))),
        Test.test("c")(track(Effect.yieldNow))
      ])

      const report = yield* Test.run(spec)
      assert.strictEqual(report.summary.passed, 3)
      assert.strictEqual(maxActive, 2)
    })

    yield* Test.test("a suite's concurrency: 1 overrides an unbounded run")(function*() {
      const { note, notes } = makeNotes()
      let active = 0
      let maxActive = 0

      const step = Effect.fnUntraced(function*(name: string) {
        active++
        maxActive = Math.max(maxActive, active)
        yield* note(`${name}:start`)
        yield* Effect.yieldNow
        yield* note(`${name}:end`)
        active--
      })

      const spec = Test.suite({ label: "seq", concurrency: 1 })([
        Test.test("a")(step("a")),
        Test.test("b")(step("b"))
      ])

      const report = yield* Test.run(spec, { concurrency: "unbounded" })
      assert.strictEqual(report.summary.passed, 2)
      assert.strictEqual(maxActive, 1)
      assert.deepStrictEqual(notes, ["a:start", "a:end", "b:start", "b:end"])
    })

    yield* Test.test("a nearer suite's concurrency overrides an outer sequential run")(function*() {
      const firstIn = yield* Deferred.make<void>()
      const secondIn = yield* Deferred.make<void>()

      const spec = Test.suite("outer")([
        Test.suite({ label: "inner", concurrency: 2 })([
          Test.test("a")(Effect.andThen(Deferred.succeed(firstIn, undefined), Deferred.await(secondIn))),
          Test.test("b")(Effect.andThen(Deferred.succeed(secondIn, undefined), Deferred.await(firstIn)))
        ])
      ])

      const report = yield* Test.run(spec, { concurrency: 1 })
      assert.strictEqual(report.summary.passed, 2)
    })
  })

  yield* Test.suite("failOnNoTests")(function*() {
    yield* Test.test("specs that define no tests fail with NoTestsFound")(function*() {
      const report = yield* Test.run(Test.suite("empty")([]))
      assert.strictEqual(report.summary.failed, 1)
      const failure = TestReport.suite(report, "")?.failure
      assert.isDefined(failure)
      assert.deepStrictEqual(TestFailure.failures(failure!), [TestFailure.NoTestsFound.make({})])
    })

    yield* Test.test("failOnNoTests: false allows specs with no tests")(function*() {
      const report = yield* Test.run(Test.suite("empty")([]), { failOnNoTests: false })
      assert.deepStrictEqual([report.summary.passed, report.summary.failed, report.summary.ignored], [0, 0, 0])
      assert.isUndefined(report.events.find((event) => event._tag === "SuiteFailed"))
    })

    yield* Test.test("tests left out by a selection do not count as no tests")(function*() {
      const spec = Test.suite("s")([Test.test({ label: "t", tags: ["a"] })(Effect.void)])
      const report = yield* Test.run(spec, { select: { tags: ["b"] } })
      assert.deepStrictEqual([report.summary.passed, report.summary.failed, report.summary.ignored], [0, 0, 0])
      assert.isUndefined(report.events.find((event) => event._tag === "SuiteFailed"))
    })
  })

  yield* Test.suite("interruption, streams, summaries and timestamps")(function*() {
    yield* Test.test("interrupting a run still ends the running test and its suite")(function*() {
      const started = yield* Deferred.make<void>()
      const events: Array<string> = []
      let endedCause: Cause.Cause<unknown> | undefined

      const spec = Test.suite("s")([
        Test.test("hangs")(Effect.andThen(Deferred.succeed(started, undefined), Effect.never))
      ])

      const fiber = yield* Effect.forkChild(
        TestExecutor.run(spec, {
          onEvent: (event) =>
            Effect.sync(() => {
              events.push(event._tag)
              if (event._tag === "TestEnded" && event.result._tag === "Failed") {
                endedCause = event.result.cause
              }
            })
        })
      )

      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)

      assert.deepStrictEqual(events, ["Discovered", "SuiteStarted", "TestStarted", "TestEnded", "SuiteEnded"])
      assert.isDefined(endedCause)
      assert.isTrue(Cause.hasInterrupts(endedCause!))
    })

    yield* Test.test("TestExecutor.stream emits the events of the run")(function*() {
      const spec = Test.suite("s")([
        Test.test("ok")(Effect.void),
        Test.test("bad")(Effect.fail("nope"))
      ])

      const events = yield* Stream.runCollect(TestExecutor.stream(spec))
      assert.deepStrictEqual(
        events.map((event) => event._tag),
        ["Discovered", "SuiteStarted", "TestStarted", "TestEnded", "TestStarted", "TestEnded", "SuiteEnded"]
      )
    })

    yield* Test.test("stopping TestExecutor.stream interrupts the run")(function*() {
      const interrupted = yield* Deferred.make<void>()
      let secondRan = false

      const spec = Test.suite("s")([
        Test.test("first")(
          Effect.onInterrupt(Effect.never, () => Effect.asVoid(Deferred.succeed(interrupted, undefined)))
        ),
        Test.test("second")(Effect.sync(() => void (secondRan = true)))
      ])

      const taken = yield* Stream.runCollect(
        Stream.takeUntil(TestExecutor.stream(spec), (event) => event._tag === "TestStarted")
      )

      yield* Deferred.await(interrupted)
      assert.deepStrictEqual(taken.map((event) => event._tag), ["Discovered", "SuiteStarted", "TestStarted"])
      assert.isFalse(secondRan)
    })

    yield* Test.test("TestExecutor.summarizeAll folds events into a summary, counting a failed suite as a failure")(
      function*() {
        const spec = Test.suite("s")([
          Test.afterAll(Effect.fail("afterAll boom")),
          Test.test("pass")(Effect.void),
          Test.test("fail")(Effect.fail("test boom")),
          Test.test({ label: "skip", ignore: true })(Effect.void)
        ])

        const report = yield* Test.run(spec)
        const folded = TestExecutor.summarizeAll(report.events)

        assert.deepStrictEqual(folded, report.summary)
        assert.deepStrictEqual([folded.passed, folded.failed, folded.ignored], [1, 2, 1])
      }
    )

    yield* Test.test("a failed suite is in the summary's failures next to failed tests")(function*() {
      const spec = Test.suite("root")([
        Test.test("bad")(Effect.fail("test fail")),
        Test.suite("cleanup")([
          Test.afterAll(Effect.fail("suite fail")),
          Test.test("ok")(Effect.void)
        ])
      ])

      const report = yield* Test.run(spec)
      assert.deepStrictEqual([report.summary.passed, report.summary.failed], [1, 2])
      assert.deepStrictEqual(
        report.summary.failures.map((failure) => [failure._tag, failure.id]),
        [["TestEnded", "0"], ["SuiteFailed", "1"]]
      )
      assert.strictEqual(failureOf(TestReport.test(report, "0")?.result)._tag, "Failed")
    })

    yield* Test.test("events are stamped with the live clock, whatever clock the tests run with")(function*() {
      const before = Date.now()
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("moves test clock")(function*() {
            assert.strictEqual(yield* Clock.currentTimeMillis, 0)
            yield* TestClock.adjust("365 days")
          })
        ])
      )
      const after = Date.now()

      assert.isAbove(report.events.length, 0)
      for (const event of report.events) {
        assert.isAtLeast(event.timestamp, before)
        assert.isAtMost(event.timestamp, after)
      }
    })
  })
})
