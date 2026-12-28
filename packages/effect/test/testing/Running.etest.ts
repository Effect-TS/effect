import {
  Cause,
  Clock,
  Console,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Random,
  Schema,
  Stream
} from "effect"
import {
  Assert,
  Test,
  TestAnnotation,
  TestClock,
  TestConsole,
  TestFailure,
  TestLogger,
  TestServices
} from "effect/testing"
import { TestExecutor, TestReport } from "effect/testing/runner"
import { failed, failureOf, failureText, makeNotes, nameOf, outcomes, outputOf, renderTree, trace } from "./support.ts"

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
                Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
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
            Assert.greaterThan(yield* Clock.currentTimeMillis, 0)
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
            Assert.strictEquals((yield* LayerTag).name, "test")
            yield* TestClock.adjust("1 second")
            yield* note("body")
          })
        ])
      ])

      const report = yield* Test.run(spec)
      Assert.equals(outcomes(report), { "outer › inner › t": "Succeeded" })
      Assert.equals(notes, [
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

      Assert.equals(outcomes(report), { forks: "Succeeded" })
      Assert.isTrue(interrupted)
    })

    yield* Test.test("a plain body closes its own scope before the attempt ends")(function*() {
      let released = false
      const report = yield* Test.run(
        Test.test("scoped")(Effect.scoped(
          Effect.acquireRelease(Effect.succeed("resource"), () => Effect.sync(() => void (released = true)))
        ))
      )
      Assert.equals(outcomes(report), { scoped: "Succeeded" })
      Assert.isTrue(released)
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
        Assert.strictEquals(maxActive, 1)
        Assert.equals(notes, ["a:start", "a:end", "b:start", "b:end", "d:start", "d:end"])
        Assert.equals(trace(report.events), [
          "Discovered",
          "SuiteStarted s",
          "TestStarted s › a",
          "TestEnded s › a Succeeded",
          "TestStarted s › b",
          "TestEnded s › b Failed",
          "TestStarted s › c",
          "TestEnded s › c Ignored",
          "TestStarted s › d",
          "TestEnded s › d Succeeded",
          "SuiteEnded s"
        ])
        const summary = TestReport.summarize(report)
        Assert.equals([summary.passed, summary.failed, summary.ignored], [2, 1, 1])
        Assert.equals(failed(summary), ["Test s › b"])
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

      Assert.equals(notes, ["SuiteStarted", "body", "afterAll", "shared:release", "SuiteEnded"])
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

      const report = yield* Test.run(spec, {
        onEvent: (event) =>
          event._tag === "SuiteStarted" || event._tag === "SuiteEnded" || event._tag === "SuiteFailed"
            ? note(event._tag)
            : Effect.void
      })

      Assert.strictEquals(TestReport.summarize(report).failed, 1)
      Assert.equals(notes, ["SuiteStarted", "body", "afterAll", "shared:release", "SuiteFailed", "SuiteEnded"])
    })
  })

  yield* Test.suite("retries and repeats")(function*() {
    yield* Test.test(
      "a failing test is retried up to retries times, passes when an attempt passes, keeps the attempts before, and is flaky"
    )(
      function*() {
        let attempts = 0
        const report = yield* Test.run(
          Test.test({ label: "flaky", retries: 3 })(function*() {
            attempts++
            if (attempts < 3) return yield* Effect.fail(`attempt ${attempts}`)
          })
        )

        const test = Assert.present(TestReport.test(report, ["flaky"]))
        Assert.strictEquals(attempts, 3)
        Assert.hasTag(test.result, "Succeeded")
        Assert.equals(test.attempts.map((attempt) => Cause.pretty(failureOf(attempt.result).cause)), [
          "Error: attempt 1",
          "Error: attempt 2"
        ])
        Assert.isTrue(TestReport.isFlaky(test))
        Assert.strictEquals(TestReport.summarize(report).flaky, 1)
      }
    )

    yield* Test.test("a test that passes on its first attempt has no attempts before and is not flaky")(function*() {
      const report = yield* Test.run(Test.test({ label: "steady", retries: 2 })(Effect.void))
      const test = Assert.present(TestReport.test(report, ["steady"]))
      Assert.equals(test.attempts, [])
      Assert.isFalse(TestReport.isFlaky(test))
      Assert.strictEquals(TestReport.summarize(report).flaky, 0)
    })

    yield* Test.test("a test fails once its retries are used up, with them as its attempts before, and is not flaky")(
      function*() {
        let attempts = 0
        const report = yield* Test.run(
          Test.test({ label: "always fails", retries: 2 })(function*() {
            attempts++
            return yield* Effect.fail(`attempt ${attempts}`)
          })
        )

        const test = Assert.present(TestReport.test(report, ["always fails"]))
        Assert.strictEquals(attempts, 3)
        Assert.hasTag(test.result, "Failed")
        Assert.equals(test.attempts.map((attempt) => attempt.result._tag), ["Failed", "Failed"])
        Assert.includes(failureText(test), "attempt 3")
        Assert.isFalse(TestReport.isFlaky(test))
        Assert.strictEquals(TestReport.summarize(report).flaky, 0)
      }
    )

    yield* Test.test("a passing test runs repeats times, with the passed runs before the last as its attempts")(
      function*() {
        let runs = 0
        const report = yield* Test.run(
          Test.test({ label: "steady", repeats: 3 })(function*() {
            runs++
          })
        )

        const test = Assert.present(TestReport.test(report, ["steady"]))
        Assert.strictEquals(runs, 3)
        Assert.hasTag(test.result, "Succeeded")
        Assert.equals(test.attempts.map((attempt) => attempt.result._tag), ["Succeeded", "Succeeded"])
        Assert.isFalse(TestReport.isFlaky(test))
      }
    )

    yield* Test.test("a repeated test stops at the first repeat that fails")(function*() {
      let runs = 0
      const report = yield* Test.run(
        Test.test({ label: "breaks", repeats: 4 })(function*() {
          runs++
          if (runs === 3) return yield* Effect.fail("third failed")
        })
      )

      const test = Assert.present(TestReport.test(report, ["breaks"]))
      Assert.strictEquals(runs, 3)
      Assert.hasTag(test.result, "Failed")
      Assert.equals(test.attempts.map((attempt) => attempt.result._tag), ["Succeeded", "Succeeded"])
    })

    yield* Test.test("a repeat that passes on its retry keeps the attempts of every repeat, and makes the test flaky")(
      function*() {
        let runs = 0
        const report = yield* Test.run(
          Test.test({ label: "wobbles", repeats: 2, retries: 1 })(function*() {
            runs++
            if (runs === 2) return yield* Effect.fail("second run failed")
          })
        )

        const test = Assert.present(TestReport.test(report, ["wobbles"]))
        Assert.strictEquals(runs, 3)
        Assert.hasTag(test.result, "Succeeded")
        Assert.equals(test.attempts.map((attempt) => attempt.result._tag), ["Succeeded", "Failed"])
        Assert.isTrue(TestReport.isFlaky(test))
      }
    )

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
            Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
            Assert.equals(yield* TestConsole.logLines, [])
            Assert.equals(yield* TestLogger.entries, [])
            Assert.strictEquals((yield* LayerTag).name, `layer-${attempt}`)

            yield* Effect.addFinalizer(() => note(`scope:release:${attempt}`))
            yield* TestClock.adjust("1 minute")
            yield* Console.log(`console-${attempt}`)
            yield* Effect.log(`log-${attempt}`)
            yield* TestAnnotation.record(attemptNote, [`attempt-${attempt}`])
            yield* note(`body:${attempt}`)

            if (attempt === 1) return yield* Effect.fail("first fails")
          })
        ])

        const report = yield* Test.run(spec, { settings: { telemetry: "always" } })
        const test = Assert.present(TestReport.test(report, ["s", "t"]))
        Assert.hasTag(test.result, "Succeeded")
        Assert.equals(notes, [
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
        Assert.equals(TestAnnotation.get(test.annotations, attemptNote), ["attempt-2"])
        Assert.equals(outputOf(test), ["Info log-2"])
        // the attempt before keeps what it recorded
        Assert.strictEquals(test.attempts.length, 1)
        Assert.equals(TestAnnotation.get(test.attempts[0].annotations, attemptNote), ["attempt-1"])
        Assert.equals(outputOf(test.attempts[0]), ["Info log-1"])
      }
    )

    yield* Test.test(
      "TestEnded carries the result, annotations and duration of the deciding attempt, and the attempts before"
    )(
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

        const ended = Assert.present(report.events.find((event) => event._tag === "TestEnded"))
        Assert.hasTag(ended.result, "Succeeded")
        Assert.equals(TestAnnotation.get(ended.annotations, attemptNote), ["try-2"])
        Assert.equals(TestAnnotation.get(ended.annotations, TestAnnotation.tagged), ["unit"])
        Assert.greaterThanOrEqualTo(Duration.toMillis(ended.duration), 15)
        // an attempt before holds what it recorded, not what the test was declared with
        Assert.strictEquals(ended.attempts.length, 1)
        const [first] = ended.attempts
        Assert.hasTag(first.result, "Failed")
        Assert.equals(TestAnnotation.get(first.annotations, attemptNote), ["try-1"])
        Assert.equals(TestAnnotation.get(first.annotations, TestAnnotation.tagged), [])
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

    yield* Test.test("failing: true — an attempt's result is read as the test's: one that passed failed")(function*() {
      let attempts = 0
      const report = yield* Test.run(
        Test.test({ label: "t", failing: true, retries: 1 })(function*() {
          attempts++
          if (attempts === 2) return yield* Effect.fail("fails as expected")
        })
      )

      const test = Assert.present(TestReport.test(report, ["t"]))
      Assert.hasTag(test.result, "Succeeded")
      Assert.strictEquals(test.attempts.length, 1)
      const found = Cause.findError(failureOf(test.attempts[0].result).cause)
      Assert.isSuccess(found)
      Assert.instanceOf(found.success, TestFailure.UnexpectedPassError)
      Assert.isTrue(TestReport.isFlaky(test))
    })

    for (const [label, spec, expected] of rows) {
      yield* Test.test(`failing: true — ${label}`)(function*() {
        const report = yield* Test.run(spec)
        Assert.equals(outcomes(report), { t: expected })
        if (expected === "Failed") {
          const cause = failureOf(TestReport.test(report, ["t"])?.result).cause
          const found = Cause.findError(cause)
          Assert.isSuccess(found)
          Assert.instanceOf(found.success, TestFailure.UnexpectedPassError)
          Assert.includes(Cause.pretty(cause), "Expected the test to fail, but it passed")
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
      Assert.equals(outcomes(report), { "s › t": "Ignored" })
      Assert.strictEquals(TestReport.summarize(report).ignored, 1)
      Assert.equals(notes, [])
    })

    yield* Test.test("ignore: Effect decides before the test runs")(function*() {
      const { note, notes } = makeNotes()
      const spec = Test.suite("s")([
        Test.test({ label: "skip", ignore: Effect.succeed(true) })(note("skip")),
        Test.test({ label: "keep", ignore: Effect.succeed(false) })(note("keep"))
      ])

      const report = yield* Test.run(spec)
      Assert.equals(outcomes(report), { "s › skip": "Ignored", "s › keep": "Succeeded" })
      Assert.equals(notes, ["keep"])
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

      Assert.strictEquals(checks, 1)
      Assert.strictEquals(attempts, 3)
      Assert.equals(outcomes(report), { retried: "Succeeded" })
    })

    yield* Test.test("a failing ignore Effect fails the test without running it")(function*() {
      const { note, notes } = makeNotes()
      const report = yield* Test.run(
        Test.test({ label: "broken", ignore: Effect.fail("cannot decide") })(note("body"))
      )

      Assert.equals(outcomes(report), { broken: "Failed" })
      Assert.includes(failureText(TestReport.test(report, ["broken"])), "cannot decide")
      Assert.equals(notes, [])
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

    // `idOf`: the id of a node by its labels, from a run without a selection
    type IdOf = (labels: ReadonlyArray<string>) => string
    const rows: ReadonlyArray<readonly [string, (idOf: IdOf) => TestExecutor.Selection, ReadonlyArray<string>]> = [
      ["ids picking a single test", (idOf) => ({ ids: [idOf(["app", "api", "deletes"])] }), ["api › deletes"]],
      ["ids picking a suite and everything beneath", (idOf) => ({ ids: [idOf(["app", "db"])] }), [
        "db › creates",
        "db › migrates"
      ]],
      ["tags matching tests", () => ({ tags: ["fast"] }), ["api › creates", "db › creates"]],
      ["tags matching a suite's inherited tag", () => ({ tags: ["db"] }), ["db › creates", "db › migrates"]],
      ["excludeTags leaving out matching tests", () => ({ excludeTags: ["slow"] }), ["api › creates", "db › creates"]],
      ["name matching full label path", () => ({ name: "api creates" }), ["api › creates"]],
      ["name matching across suites", () => ({ name: "creates" }), ["api › creates", "db › creates"]],
      ["tags and excludeTags combined", () => ({ tags: ["fast"], excludeTags: ["db"] }), ["api › creates"]],
      [
        "every field combined: a test runs only when all match",
        (idOf) => ({ ids: [idOf(["app", "db"])], tags: ["fast", "slow"], excludeTags: ["slow"], name: "creates" }),
        ["db › creates"]
      ]
    ]

    for (const [label, select, expected] of rows) {
      yield* Test.test(`selects by ${label}`)(function*() {
        const all = yield* Test.run(spec)
        const idOf: IdOf = (labels) => Assert.present(TestReport.test(all, labels) ?? TestReport.suite(all, labels)).id
        const report = yield* Test.run(spec, { select: select(idOf) })
        const ran = TestReport.tests(report).filter((test) => test.result !== undefined)
        Assert.equals(ran.map((test) => test.labels.slice(1).join(" › ")), expected)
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

      const report = yield* Test.run(tree, { select: { name: "root a" } })
      const discovered = Assert.present(report.events.find((event) => event._tag === "Discovered"))
      Assert.strictEquals(renderTree(discovered.root), "{root {a one} ({b (two)})}")
      Assert.equals(notes, ["a:one"])
      Assert.isUndefined(report.events.find((event) => event._tag === "SuiteStarted" && nameOf(event) === "root › b"))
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
      Assert.equals(notes, ["t0", "t1", "t2"])
      const summary = TestReport.summarize(report)
      Assert.equals([summary.passed, summary.failed], [1, 2])
      Assert.isUndefined(
        report.events.find((event) => event._tag === "SuiteStarted" && nameOf(event) === "root › second")
      )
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
      Assert.strictEquals(TestReport.summarize(report).passed, 3)
      Assert.strictEquals(maxActive, 2)
    })

    // vitest runs only tests at once, and suites one after another
    yield* Test.test("a run's concurrency runs suites at once as well as tests")(function*() {
      const firstIn = yield* Deferred.make<void>()
      const secondIn = yield* Deferred.make<void>()

      // each test ends only once the other has started
      const spec = Test.suite("root")([
        Test.suite("a")([
          Test.test("t")(Effect.andThen(Deferred.succeed(firstIn, undefined), Deferred.await(secondIn)))
        ]),
        Test.suite("b")([
          Test.test("t")(Effect.andThen(Deferred.succeed(secondIn, undefined), Deferred.await(firstIn)))
        ])
      ])

      const report = yield* Test.run(spec, { concurrency: 2 })
      Assert.strictEquals(TestReport.summarize(report).passed, 2)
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
      Assert.strictEquals(TestReport.summarize(report).passed, 2)
      Assert.strictEquals(maxActive, 1)
      Assert.equals(notes, ["a:start", "a:end", "b:start", "b:end"])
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
      Assert.strictEquals(TestReport.summarize(report).passed, 2)
    })
  })

  yield* Test.suite("sequential")(function*() {
    yield* Test.test("a sequential spec runs alone in a concurrent suite: those before it end first")(function*() {
      const { note, notes } = makeNotes()
      const firstIn = yield* Deferred.make<void>()
      const secondIn = yield* Deferred.make<void>()
      let active = 0
      let aloneActive = -1

      const track = Effect.fnUntraced(function*(name: string, body: Effect.Effect<void>) {
        active++
        yield* note(`${name}:start`)
        yield* body
        yield* note(`${name}:end`)
        active--
      })

      const spec = Test.suite({ label: "par", concurrency: "unbounded" })([
        // a and b only end once both have started: they run together
        Test.test("a")(track("a", Effect.andThen(Deferred.succeed(firstIn, undefined), Deferred.await(secondIn)))),
        Test.test("b")(track("b", Effect.andThen(Deferred.succeed(secondIn, undefined), Deferred.await(firstIn)))),
        Test.test({ label: "alone", sequential: true })(track(
          "alone",
          Effect.sync(() => {
            aloneActive = active
          })
        )),
        Test.test("c")(track("c", Effect.yieldNow)),
        Test.test("d")(track("d", Effect.yieldNow))
      ])

      const report = yield* Test.run(spec)
      Assert.strictEquals(TestReport.summarize(report).passed, 5)
      Assert.strictEquals(aloneActive, 1)
      Assert.sameMembers(notes.slice(0, 4), ["a:start", "b:start", "a:end", "b:end"])
      Assert.equals(notes.slice(4, 6), ["alone:start", "alone:end"])
      Assert.sameMembers(notes.slice(6), ["c:start", "c:end", "d:start", "d:end"])
    })

    yield* Test.test("sequential is the spec's own: a sequential suite's children follow its concurrency")(
      function*() {
        const firstIn = yield* Deferred.make<void>()
        const secondIn = yield* Deferred.make<void>()
        const { note, notes } = makeNotes()

        const spec = Test.suite({ label: "root", concurrency: "unbounded" })([
          Test.test("before")(note("before")),
          Test.suite({ label: "alone", sequential: true, concurrency: 2 })([
            Test.test("a")(Effect.andThen(Deferred.succeed(firstIn, undefined), Deferred.await(secondIn))),
            Test.test("b")(Effect.andThen(Deferred.succeed(secondIn, undefined), Deferred.await(firstIn)))
          ]),
          Test.test("after")(note("after"))
        ])

        const report = yield* Test.run(spec)
        Assert.strictEquals(TestReport.summarize(report).passed, 4)
        Assert.equals(notes, ["before", "after"])
      }
    )
  })

  yield* Test.suite("failOnNoTests")(function*() {
    yield* Test.test("specs that define no tests fail with NoTestsError")(function*() {
      const report = yield* Test.run(Test.suite("empty")([]))
      Assert.strictEquals(TestReport.summarize(report).failed, 1)
      const failure = Assert.present(TestReport.suite(report, [])?.failure)
      const found = Cause.findError(failure)
      Assert.isSuccess(found)
      const error = found.success
      Assert.instanceOf(error, TestFailure.NoTestsError)
    })

    yield* Test.test("failOnNoTests: false allows specs with no tests")(function*() {
      const report = yield* Test.run(Test.suite("empty")([]), { failOnNoTests: false })
      const summary = TestReport.summarize(report)
      Assert.equals([summary.passed, summary.failed, summary.ignored], [0, 0, 0])
      Assert.isUndefined(report.events.find((event) => event._tag === "SuiteFailed"))
    })

    yield* Test.test("tests left out by a selection do not count as no tests")(function*() {
      const spec = Test.suite("s")([Test.test({ label: "t", tags: ["a"] })(Effect.void)])
      const report = yield* Test.run(spec, { select: { tags: ["b"] } })
      const summary = TestReport.summarize(report)
      Assert.equals([summary.passed, summary.failed, summary.ignored], [0, 0, 0])
      Assert.isUndefined(report.events.find((event) => event._tag === "SuiteFailed"))
    })
  })

  yield* Test.suite("interruption, streams, summaries and timestamps")(function*() {
    for (const phase of ["afterEach", "afterAll", "dynamic", "beforeAll", "during release"] as const) {
      yield* Test.test(`interruption retains the ${phase} defect and releases once`)(function*() {
        const started = yield* Deferred.make<void>()
        const ready = Deferred.succeed(started, undefined)
        let releases = 0
        const release = Effect.suspend(() => {
          releases++
          return Effect.die("release")
        })
        const hanging = Effect.ensuring(Effect.andThen(ready, Effect.never), Effect.die("body"))
        const child = Test.test("body")(phase === "during release" ? Effect.void : hanging)
        const gate = yield* Deferred.make<void>()
        const makeSpec = () => {
          switch (phase) {
            case "dynamic":
              return Test.dynamic(function*() {
                yield* Effect.addFinalizer(() => release)
                return child
              })
            case "during release":
              return Test.root([
                Test.afterAll(Effect.andThen(ready, Effect.andThen(Deferred.await(gate), release))),
                child
              ])
            case "beforeAll":
              return Test.root([Test.beforeAll(Effect.ensuring(Effect.andThen(ready, Effect.never), release)), child])
            case "afterAll":
              return Test.root([Test.afterAll(release), child])
            case "afterEach":
              return Test.root([Test.afterEach(release), child])
          }
        }
        const spec = makeSpec()
        const fiber = yield* Effect.forkChild(TestExecutor.run(spec))
        yield* Deferred.await(started)
        fiber.interruptUnsafe()
        yield* Deferred.succeed(gate, undefined)
        const exit = yield* Fiber.await(fiber)
        Assert.isExitFailure(exit)
        Assert.isTrue(Cause.hasInterrupts(exit.cause))
        Assert.strictEquals(releases, 1)
        const defects = exit.cause.reasons.filter(Cause.isDieReason).map((r) => r.defect)
        Assert.equals(defects, phase === "beforeAll" || phase === "during release" ? ["release"] : ["body", "release"])
      })
    }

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

      Assert.equals(events, ["Discovered", "SuiteStarted", "TestStarted", "TestEnded", "SuiteEnded"])
      Assert.isTrue(Cause.hasInterrupts(Assert.present(endedCause)))
    })

    yield* Test.test("interrupting a run still runs the afterAll hooks of the suites that were set up")(function*() {
      const started = yield* Deferred.make<void>()
      const notes: Array<string> = []
      const note = (text: string) => Effect.sync(() => void notes.push(text))

      const spec = Test.suite("s")([
        Test.aroundAll(note("before"), note("after")),
        Test.test("hangs")(Effect.andThen(Deferred.succeed(started, undefined), Effect.never))
      ])

      const fiber = yield* Effect.forkChild(TestExecutor.run(spec))
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)

      Assert.equals(notes, ["before", "after"])
    })

    yield* Test.test("TestExecutor.stream emits the events of the run")(function*() {
      const spec = Test.suite("s")([
        Test.test("ok")(Effect.void),
        Test.test("bad")(Effect.fail("nope"))
      ])

      for (const bufferSize of [undefined, 0, 1]) {
        const events = yield* Stream.runCollect(TestExecutor.stream(spec, { bufferSize }))
        Assert.equals(
          events.map((event) => event._tag),
          ["Discovered", "SuiteStarted", "TestStarted", "TestEnded", "TestStarted", "TestEnded", "SuiteEnded"]
        )
      }
    })

    yield* Test.test("stopping a full event stream releases the suite without another pull")(function*() {
      const ran = yield* Deferred.make<void>()
      let released = false
      let secondRan = false
      const spec = Test.suite("s")([
        Test.afterAll(Effect.sync(() => void (released = true))),
        Test.test("first")(Effect.asVoid(Deferred.succeed(ran, undefined))),
        Test.test("second")(Effect.sync(() => void (secondRan = true)))
      ])
      const consumer = yield* Effect.forkChild(
        Stream.runForEach(
          TestExecutor.stream(spec, { bufferSize: 0 }),
          (event) => event._tag === "TestStarted" ? Effect.never : Effect.void
        )
      )
      // The consumer has taken TestStarted but will never take TestEnded.
      yield* Deferred.await(ran)
      yield* Fiber.interrupt(consumer)
      Assert.isTrue(released)
      Assert.isFalse(secondRan)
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
      Assert.equals(taken.map((event) => event._tag), ["Discovered", "SuiteStarted", "TestStarted"])
      Assert.isFalse(secondRan)
    })

    yield* Test.test("a failed suite is in the summary's failures next to failed tests")(function*() {
      const spec = Test.suite("root")([
        Test.test("bad")(Effect.fail("test fail")),
        Test.suite("cleanup")([
          Test.afterAll(Effect.fail("suite fail")),
          Test.test("ok")(Effect.void)
        ])
      ])

      const report = yield* Test.run(spec)
      const summary = TestReport.summarize(report)
      Assert.equals([summary.passed, summary.failed], [1, 2])
      Assert.equals(failed(summary), ["Test root › bad", "Suite root › cleanup"])
      Assert.strictEquals(failureOf(TestReport.test(report, ["root", "bad"])?.result)._tag, "Failed")
    })

    yield* Test.test("events are stamped with the live clock, whatever clock the tests run with")(function*() {
      const before = Date.now()
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("moves test clock")(function*() {
            Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
            yield* TestClock.adjust("365 days")
          })
        ])
      )
      const after = Date.now()

      Assert.greaterThan(report.events.length, 0)
      for (const event of report.events) {
        Assert.greaterThanOrEqualTo(event.timestamp, before)
        Assert.lessThanOrEqualTo(event.timestamp, after)
      }
    })
  })

  yield* Test.suite("idOf and per-test seeds")(function*() {
    yield* Test.test("TestExecutor.idOf computes the same id as the executor assigns and selects tests by label path")(
      function*() {
        const spec = Test.suite("math")([
          Test.test("adds")(Effect.void),
          Test.suite("ops")([Test.test("subtracts")(Effect.void)])
        ])
        const all = yield* Test.run(spec)
        Assert.strictEquals(TestExecutor.idOf(["math"]), Assert.present(TestReport.suite(all, ["math"])).id)
        Assert.strictEquals(
          TestExecutor.idOf(["math", "adds"]),
          Assert.present(TestReport.test(all, ["math", "adds"])).id
        )
        Assert.strictEquals(
          TestExecutor.idOf(["math", "ops", "subtracts"]),
          Assert.present(TestReport.test(all, ["math", "ops", "subtracts"])).id
        )

        const selected = yield* Test.run(spec, {
          select: { ids: [TestExecutor.idOf(["math", "ops", "subtracts"])] }
        })
        Assert.equals(
          TestReport.tests(selected).filter((test) => test.status === "passed").map((test) => test.labels),
          [["math", "ops", "subtracts"]]
        )
      }
    )

    yield* Test.test(
      "RunOptions.seeds gives each named test its own seed over settings.seed while a spec seed still wins"
    )(function*() {
      const drawn = new Map<string, number>()
      const draw = Effect.fnUntraced(function*(name: string) {
        drawn.set(name, yield* Random.nextInt)
      })
      const spec = Test.suite("seeds")([
        Test.test("first")(draw("first")),
        Test.test("second")(draw("second")),
        Test.test({ label: "fixed", seed: 77 })(draw("fixed")),
        Test.dynamic(Effect.succeed(Test.test("made")(draw("made"))))
      ])

      const report = yield* Test.run(spec, {
        settings: { seed: 1 },
        seeds: {
          [TestExecutor.idOf(["seeds", "first"])]: 11,
          [TestExecutor.idOf(["seeds", "second"])]: 22,
          [TestExecutor.idOf(["seeds", "fixed"])]: 99,
          [TestExecutor.idOf(["seeds", "made"])]: 33
        }
      })

      const seedOf = (label: string) =>
        TestAnnotation.get(Assert.present(TestReport.test(report, ["seeds", label])).annotations, TestAnnotation.seed)
      Assert.strictEquals(seedOf("first"), 11)
      Assert.strictEquals(seedOf("second"), 22)
      Assert.strictEquals(seedOf("fixed"), 77)
      Assert.strictEquals(seedOf("made"), 33)
      Assert.notStrictEquals(drawn.get("first"), drawn.get("second"))
    })
  })
})
