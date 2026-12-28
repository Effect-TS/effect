import { Cause, Effect } from "effect"
import { Assert, Test, type TestAnnotation } from "effect/testing"
import { TestReport, TestRpc, TestRunner } from "effect/testing/runner"

const specsUrl = new URL("./fixtures/reporter/specs.ts", import.meta.url).href
const mathUrl = new URL("./fixtures/math-specs.ts", import.meta.url).href
const missingUrl = new URL("./fixtures/reporter/missing.ts", import.meta.url).href

const runJobs = (jobs: ReadonlyArray<TestRunner.Job>) =>
  TestRunner.run(jobs).pipe(Effect.provide(TestRpc.layerWorkersInProcess()))

const failedTest = (id: string, labels: ReadonlyArray<string>): TestReport.Test<TestAnnotation.Encoded> => ({
  _tag: "Test",
  id,
  labels,
  settings: {},
  status: "failed",
  result: { _tag: "Failed", cause: Cause.fail("boom") },
  annotations: {},
  attempts: []
})

export default Test.root("Reruns")(function*() {
  yield* Test.test("failed tests and suites of one file rerun in a single job with per-test seeds")(
    function*() {
      const run = yield* runJobs([{ id: specsUrl, file: "reporter/specs.ts", project: "unit" }])
      const file = run.files[0]
      const id = (labels: ReadonlyArray<string>) =>
        Assert.present(TestReport.test(file, labels) ?? TestReport.suite(file, labels)).id
      const drawn = Assert.present(TestReport.test(file, ["reporter", "draws and fails"]))
      const seed = Assert.present(TestReport.seedOf(drawn))

      Assert.equals(TestReport.reruns(run), [
        {
          id: specsUrl,
          file: "reporter/specs.ts",
          project: "unit",
          ids: [id(["reporter", "broken cleanup"]), drawn.id, id(["reporter", "fails every attempt"])],
          seeds: { [drawn.id]: seed }
        }
      ])
      Assert.equals(TestReport.seedsOf(file), { [drawn.id]: seed })
      Assert.equals(TestReport.reruns(run, { failedOnly: false }), [
        {
          id: specsUrl,
          file: "reporter/specs.ts",
          project: "unit",
          seeds: { [drawn.id]: seed }
        }
      ])
    }
  )

  yield* Test.test("a file that could not run reruns whole, and a file where nothing failed does not rerun")(
    function*() {
      const run = yield* runJobs([
        { id: mathUrl, run: { select: { name: "adds" } } },
        { id: missingUrl }
      ])
      Assert.equals(TestReport.reruns(run), [{ id: missingUrl }])
    }
  )

  yield* Test.test("a failed suite reruns whole, with the failed tests beneath it")(function*() {
    const run: TestReport.Run<TestAnnotation.Encoded> = {
      _tag: "Run",
      version: 1,
      status: "ended",
      files: [{
        _tag: "File",
        job: 0,
        id: "/repo/a.test.ts",
        status: "failed",
        root: {
          _tag: "Suite",
          id: "suite",
          labels: ["a"],
          status: "failed",
          failure: Cause.fail("cleanup"),
          annotations: {},
          children: [failedTest("inside", ["a", "inside"])]
        }
      }]
    }
    Assert.equals(TestReport.reruns(run), [{ id: "/repo/a.test.ts", ids: ["suite"] }])
  })

  yield* Test.test("rerun jobs are the jobs of the same project and file, selecting the ids with per-test seeds")(
    function*() {
      const jobs: ReadonlyArray<TestRunner.Job> = [
        { id: "/here/a.test.ts", file: "a.test.ts", project: "unit", run: { select: { tags: ["fast"] } } },
        { id: "/here/a.test.ts", file: "a.test.ts", project: "e2e" },
        { id: "/here/b.test.ts", file: "b.test.ts", project: "unit" }
      ]
      Assert.equals(
        TestRunner.rerunJobs(jobs, [
          { id: "/there/a.test.ts", file: "a.test.ts", project: "unit", ids: ["x", "y"], seeds: { x: 7, y: 9 } },
          { id: "/there/b.test.ts", file: "b.test.ts" }
        ]),
        [
          {
            id: "/here/a.test.ts",
            file: "a.test.ts",
            project: "unit",
            run: { select: { tags: ["fast"], ids: ["x", "y"] }, seeds: { x: 7, y: 9 } }
          },
          { id: "/here/b.test.ts", file: "b.test.ts", project: "unit" }
        ]
      )
    }
  )
})
