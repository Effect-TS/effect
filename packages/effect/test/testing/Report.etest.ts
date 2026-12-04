import { assert } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { Test, TestAnnotation, type TestEvent, TestExecutor, TestFailure, TestReport } from "effect/testing"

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
      assert.deepStrictEqual(report.tests.map((test) => [test.labels.join(" › "), test.result?._tag]), [
        ["math › adds", "Succeeded"],
        ["math › divides", "Failed"],
        ["math › later", "Ignored"],
        ["math › nested › tagged", "Succeeded"]
      ])
      assert.deepStrictEqual(
        [report.summary.passed, report.summary.failed, report.summary.ignored],
        [2, 2, 1]
      )
    })

    yield* Test.test("reports the tree, with each suite's failure and what it recorded")(function*() {
      const report = yield* Test.run(spec)
      const math = report.root
      assert.strictEqual(math._tag, "Suite")
      if (math._tag !== "Suite") return
      assert.deepStrictEqual(labelsOf(math.children), [
        "math › adds",
        "math › divides",
        "math › later",
        "math › nested"
      ])
      assert.isUndefined(math.failure)
      assert.deepStrictEqual(
        TestAnnotation.get(math.annotations, TestAnnotation.output).map((entry) => entry.message),
        ["setting up"]
      )
      const nested = TestReport.suite(report, ["math", "nested"])!
      const failure = TestFailure.failures(nested.failure!)[0]
      assert.strictEqual(failure?._tag, "UnexpectedError")
      if (failure?._tag === "UnexpectedError") {
        assert.strictEqual(failure.message, "cleanup boom")
      }
    })

    yield* Test.test("a test that did not run has no result, and the annotations it was declared with")(
      function*() {
        const report = yield* Test.run(spec, { select: { tags: ["slow"] } })
        const adds = TestReport.test(report, ["math", "adds"])!
        assert.isUndefined(adds.result)
        assert.isUndefined(adds.duration)
        const tagged = TestReport.test(report, ["math", "nested", "tagged"])!
        assert.strictEqual(tagged.result?._tag, "Succeeded")
        assert.deepStrictEqual(TestAnnotation.get(tagged.annotations, TestAnnotation.tagged), ["slow"])
      }
    )

    yield* Test.test("a dynamic spec is reported as what it made, and not at all when it made nothing")(function*() {
      const report = yield* Test.run(
        Test.suite("s")([
          Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("t")(Effect.void)]))),
          Test.suite({ label: "ignored", ignore: true })([
            Test.dynamic(Effect.succeed(Test.test("never")(Effect.void)))
          ])
        ])
      )
      assert.deepStrictEqual(report.tests.map((test) => test.labels.join(" › ")), ["s › made › t"])
      assert.deepStrictEqual(TestReport.suite(report, ["s", "ignored"])?.children, [])
    })

    yield* Test.test("onEvent sees every event the report holds, as it happens")(function*() {
      const seen: Array<TestEvent.Event> = []
      const report = yield* Test.run(spec, { onEvent: (event) => Effect.sync(() => void seen.push(event)) })
      assert.deepStrictEqual(seen, report.events)
    })
  })

  yield* Test.suite("lookups")(function*() {
    const cases = [
      ["a test by its id", "0/1", "math › divides"],
      ["a test by its labels", ["file", "math", "divides"], "math › divides"],
      ["nothing by labels that are not all of a test's", ["math", "divides"], undefined],
      ["nothing by an unknown id", "0/9", undefined]
    ] as const
    for (const [name, idOrLabels, expected] of cases) {
      yield* Test.test(`TestReport.test finds ${name}`)(function*() {
        const report = yield* Test.run(Test.root("file")([spec]))
        assert.strictEqual(TestReport.test(report, idOrLabels)?.labels.slice(1).join(" › "), expected)
      })
    }

    yield* Test.test("TestReport.suite finds a suite by its id or labels, the root's id being empty")(function*() {
      const report = yield* Test.run(spec)
      assert.strictEqual(TestReport.suite(report, "")?.labels.join(" › "), "math")
      assert.strictEqual(TestReport.suite(report, "3")?.labels.join(" › "), "math › nested")
      assert.strictEqual(TestReport.suite(report, ["math", "nested"])?.id, "3")
      assert.isUndefined(TestReport.suite(report, ["math", "adds"]))
    })
  })

  yield* Test.test("TestReport.walk yields every node, each suite before its children, in the order of the tree")(
    function*() {
      const report = yield* Test.run(spec)
      assert.deepStrictEqual(Array.from(TestReport.walk(report), (node) => `${node._tag} ${node.labels.join(" › ")}`), [
        "Suite math",
        "Test math › adds",
        "Test math › divides",
        "Test math › later",
        "Suite math › nested",
        "Test math › nested › tagged"
      ])
      // walked again from the start
      assert.strictEqual(Array.from(TestReport.walk(report)).length, 6)
    }
  )

  yield* Test.test("TestReport.fromEvents builds the report Test.run returns from the events of a run")(function*() {
    const events = yield* Stream.runCollect(TestExecutor.stream(spec))
    const report = yield* Test.run(spec)
    const strip = (r: TestReport.Report) =>
      r.tests.map((
        test
      ) => [test.id, test.labels, test.result?._tag, TestAnnotation.get(test.annotations, TestAnnotation.tagged)])
    assert.deepStrictEqual(strip(TestReport.fromEvents(events)), strip(report))
    assert.deepStrictEqual(TestReport.fromEvents(events).summary.failed, report.summary.failed)
  })
}) satisfies Test.Root
