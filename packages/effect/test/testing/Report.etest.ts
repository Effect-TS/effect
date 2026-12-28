import { Cause, Effect, Stream } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation } from "effect/testing"
import { type TestEvent, TestExecutor, TestReport, TestTelemetry } from "effect/testing/runner"
import { failed } from "./support.ts"

// A suite with a passing, a failing and an ignored test, a nested suite whose
// cleanup fails, and a hook that logs
const spec = Test.suite("math")([
  Test.beforeAll(Effect.log("setting up")),
  Test.test("adds")(Effect.void),
  Test.test("divides")(Effect.fail("not a number")),
  Test.test({ label: "later", ignore: true })(Effect.void),
  Test.suite("nested")([
    Test.afterAll(Effect.fail("cleanup boom")),
    Test.test({ label: "tagged", tags: ["slow"] })(Effect.void)
  ])
])

const labelsOf = (nodes: ReadonlyArray<TestReport.Node>) => nodes.map((node) => node.labels.join(" › "))

export default Test.root("TestReport")(function*() {
  yield* Test.suite("Test.run")(function*() {
    yield* Test.test("reports every test in the order of the tree, with how it ended")(function*() {
      const report = yield* Test.run(spec)
      Assert.equals(
        TestReport.tests(report).map((test) => [test.labels.join(" › "), test.status, test.result?._tag]),
        [
          ["math › adds", "passed", "Succeeded"],
          ["math › divides", "failed", "Failed"],
          ["math › later", "ignored", "Ignored"],
          ["math › nested › tagged", "passed", "Succeeded"]
        ]
      )
    })

    yield* Test.test("a test that ran has when it started and ended, and how long it took")(function*() {
      const report = yield* Test.run(spec)
      const adds = Assert.present(TestReport.test(report, ["math", "adds"]))
      Assert.defined(adds.startedAt)
      Assert.defined(adds.endedAt)
      Assert.defined(adds.duration)
    })

    yield* Test.test("reports the tree, with each suite's failure and what it recorded")(function*() {
      const report = yield* Test.run(spec)
      const math = report.root
      Assert.hasTag(math, "Suite")
      Assert.equals(labelsOf(math.children), [
        "math › adds",
        "math › divides",
        "math › later",
        "math › nested"
      ])
      Assert.strictEquals(math.status, "ended")
      Assert.isUndefined(math.failure)
      Assert.equals(
        TestTelemetry.queryLogs(TestTelemetry.of(math)).rows.map((entry) => entry.text),
        ["setting up"]
      )
      const nested = Assert.present(TestReport.suite(report, ["math", "nested"]))
      Assert.strictEquals(nested.status, "failed")
      Assert.strictEquals(Cause.squash(Assert.present(nested.failure)), "cleanup boom")
    })

    yield* Test.test(
      "a test the run did not select is excluded, without a result, with the annotations it was declared with"
    )(function*() {
      const report = yield* Test.run(
        Test.suite("math")([
          Test.suite("left out")([Test.test({ label: "adds", tags: ["fast"] })(Effect.void)]),
          Test.test({ label: "tagged", tags: ["slow"] })(Effect.void)
        ]),
        { select: { tags: ["slow"] } }
      )
      const adds = Assert.present(TestReport.test(report, ["math", "left out", "adds"]))
      Assert.strictEquals(adds.status, "excluded")
      Assert.isUndefined(adds.result)
      Assert.isUndefined(adds.duration)
      Assert.equals(TestAnnotation.get(adds.annotations, TestAnnotation.tagged), ["fast"])
      // a suite with nothing selected beneath is excluded with its tests
      Assert.strictEquals(TestReport.suite(report, ["math", "left out"])?.status, "excluded")
      Assert.strictEquals(TestReport.test(report, ["math", "tagged"])?.status, "passed")
    })

    yield* Test.test("what the run bailed before is skipped")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.test("fails")(Effect.fail("boom")),
          Test.suite("after")([Test.test("never")(Effect.void)])
        ]),
        { bail: 1 }
      )
      Assert.strictEquals(TestReport.test(report, ["s", "after", "never"])?.status, "skipped")
      Assert.strictEquals(TestReport.suite(report, ["s", "after"])?.status, "skipped")
      Assert.strictEquals(TestReport.summarize(report).skipped, 1)
    })

    yield* Test.test("a dynamic spec is reported as what it made, and stays a placeholder when it made nothing")(
      function*() {
        const report = yield* Test.run(
          Test.suite("s")([
            Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("t")(Effect.void)]))),
            Test.suite({ label: "ignored", ignore: true })([
              Test.dynamic(Effect.succeed(Test.test("never")(Effect.void)))
            ])
          ])
        )
        Assert.equals(TestReport.tests(report).map((test) => test.labels.join(" › ")), ["s › made › t"])
        Assert.equals(
          TestReport.suite(report, ["s", "ignored"])?.children.map(({ _tag, labels }) => ({ _tag, labels })),
          [{ _tag: "Dynamic", labels: ["s", "ignored"] }]
        )
      }
    )

    yield* Test.test("a dynamic spec at the root that fails to be made is reported as a failed suite in its place")(
      function*() {
        const report = yield* Test.run(Test.dynamic(Effect.fail("maker boom")))
        Assert.hasTag(report.root, "Suite")
        Assert.equals(failed(TestReport.summarize(report)), ["Suite "])
        Assert.includes(
          Cause.pretty(Assert.present(Assert.present(TestReport.suite(report, [])).failure)),
          "maker boom"
        )
      }
    )

    yield* Test.test("a suite that fails more than once holds every failure")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.afterAll(Effect.fail("cleanup boom")),
          Test.dynamic(Effect.fail("maker boom")),
          Test.test("t")(Effect.void)
        ])
      )
      Assert.equals(
        Assert.present(Assert.present(TestReport.suite(report, ["s"])).failure).reasons.map((reason) =>
          Cause.isFailReason(reason) ? reason.error : reason
        ),
        ["maker boom", "cleanup boom"]
      )
      // one suite failed, however often
      Assert.equals(failed(TestReport.summarize(report)), ["Suite s"])
    })

    yield* Test.test("onEvent sees every event the report holds, as it happens")(function*() {
      const seen: Array<TestEvent.Event> = []
      const report = yield* Test.run(spec, { onEvent: (event) => Effect.sync(() => void seen.push(event)) })
      Assert.equals(seen, report.events)
    })
  })

  yield* Test.suite("lookups")(function*() {
    const cases = [
      ["a test by its labels", ["file", "math", "divides"], "math › divides"],
      ["nothing by labels that are not all of a test's", ["math", "divides"], undefined],
      ["nothing by an unknown id", "0/9", undefined]
    ] as const
    for (const [name, idOrLabels, expected] of cases) {
      yield* Test.test(`TestReport.test finds ${name}`)(function*() {
        const report = yield* Test.run(Test.root("file")([spec]))
        Assert.strictEquals(TestReport.test(report, idOrLabels)?.labels.slice(1).join(" › "), expected)
      })
    }

    yield* Test.test("TestReport.test finds a test by its id in another run")(function*() {
      const id = Assert.present(TestReport.test(yield* Test.run(spec), ["math", "divides"])).id
      Assert.strictEquals(TestReport.test(yield* Test.run(spec), id)?.labels.join(" › "), "math › divides")
    })

    yield* Test.test("TestReport.suite finds a suite by its id or labels")(function*() {
      const report = yield* Test.run(spec)
      const nested = Assert.present(TestReport.suite(report, ["math", "nested"]))
      Assert.strictEquals(TestReport.suite(report, nested.id), nested)
      Assert.isUndefined(TestReport.suite(report, ["math", "adds"]))
    })
  })

  yield* Test.test("TestReport.walk yields every node, each suite before its children, in the order of the tree")(
    function*() {
      const report = yield* Test.run(spec)
      Assert.equals(Array.from(TestReport.walk(report), (node) => `${node._tag} ${node.labels.join(" › ")}`), [
        "Suite math",
        "Test math › adds",
        "Test math › divides",
        "Test math › later",
        "Suite math › nested",
        "Test math › nested › tagged"
      ])
      // walked again from the start
      Assert.strictEquals(Array.from(TestReport.walk(report)).length, 6)
    }
  )

  yield* Test.test("TestReport.fromEvents builds the report Test.run returns from the events of a run")(function*() {
    const events = yield* Stream.runCollect(TestExecutor.stream(spec))
    const report = yield* Test.run(spec)
    const strip = (r: TestReport.Report) =>
      Array.from(TestReport.walk(r), (node) => [
        node._tag,
        node.id,
        node.labels,
        node._tag === "Dynamic" ? undefined : node.status,
        node._tag === "Test" ? TestAnnotation.get(node.annotations, TestAnnotation.tagged) : undefined
      ])
    Assert.equals(strip(TestReport.fromEvents(events)), strip(report))
  })

  yield* Test.suite("TestReport.summarize")(function*() {
    yield* Test.test("counts tests by status, and holds what failed: beneath a suite before the suite")(function*() {
      const report = yield* Test.run(spec, { select: { excludeTags: ["slow"] } })
      const summary = TestReport.summarize(report)
      Assert.equals(
        [summary.passed, summary.failed, summary.ignored, summary.skipped, summary.excluded],
        [1, 1, 1, 0, 1]
      )
      Assert.equals(failed(TestReport.summarize(yield* Test.run(spec))), ["Test math › divides", "Suite math › nested"])
    })

    yield* Test.test("summarizes any part of the tree, with the failed nodes themselves")(function*() {
      const report = yield* Test.run(spec)
      const nested = Assert.present(TestReport.suite(report, ["math", "nested"]))
      const summary = TestReport.summarize(nested)
      Assert.equals([summary.passed, summary.failed], [1, 1])
      const failure = summary.failures[0]
      Assert.strictEquals(failure._tag === "Suite" ? failure.suite : undefined, nested)
      Assert.isUndefined(failure.file)
    })
  })

  yield* Test.test(
    "TestReport.serialize encodes the annotations of a tree, which read the same with the codec they were encoded with"
  )(function*() {
    const codecFor = RpcSerialization.json.codecFor
    const report = yield* Test.run(spec)
    const root = yield* TestReport.serialize(report.root, codecFor)
    Assert.equals(
      Array.from(TestReport.walk(root), (node) => [node._tag, node.id]),
      Array.from(TestReport.walk(report), (node) => [node._tag, node.id])
    )
    Assert.equals(
      yield* TestAnnotation.decode(
        Assert.present(TestReport.test(root, ["math", "nested", "tagged"])).annotations,
        TestAnnotation.tagged,
        codecFor
      ),
      ["slow"]
    )
    Assert.equals(
      TestTelemetry.queryLogs(
        yield* TestTelemetry.of(Assert.present(TestReport.suite(root, ["math"])), codecFor)
      ).rows.map((entry) => entry.text),
      ["setting up"]
    )
  })
}) satisfies Test.Root
