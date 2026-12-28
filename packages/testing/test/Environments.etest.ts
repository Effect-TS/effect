// Both packaged environments and project environments install globals before a file's first import.
import * as NodeTestWorker from "@effect/platform-node/NodeTestWorker"
import { WorkerEntry } from "@effect/testing"
import { Cause, Effect, Layer } from "effect"
import { Assert, Test, TestFailure, TestServices } from "effect/testing"
import { TestLoader, TestReport, TestRunner } from "effect/testing/runner"

const fixture = (path: string) => new URL(`./fixtures/${path}`, import.meta.url)
const globals = fixture("environments/globals-specs.ts").href

const statuses = (file: TestReport.File<unknown>) =>
  Object.fromEntries(TestReport.tests(file).map((test) => [test.labels.at(-1)!, test.status]))

const failureText = (file: TestReport.File<unknown>, label: string): string => {
  const test = TestReport.tests(file).find((test) => test.labels.at(-1) === label)
  return test?.result?._tag === "Failed" ? Cause.pretty(test.result.cause) : ""
}

const seen = (window: string) =>
  `seen: ${
    JSON.stringify(
      window === "object"
        ? { window: "object", document: "object", url: "http://example.test/page" }
        : { window: "undefined", document: "undefined" }
    )
  }`

const environments = [
  { name: "happy-dom", url: fixture("environments/happy-dom.ts") },
  { name: "jsdom", url: fixture("environments/jsdom.ts") }
] as const

export default Test.root({ label: "environments", layer: TestServices.live, concurrency: "unbounded" })(function*() {
  for (const environment of environments) {
    const variants = [
      { name: "child processes", workers: WorkerEntry.layer({ environment: environment.url, capacity: 1 }) },
      {
        name: "worker threads",
        workers: WorkerEntry.layer({ platform: "threads", environment: environment.url, capacity: 1 })
      }
    ]
    for (const variant of variants) {
      yield* Test.test(`${environment.name} on ${variant.name}: a file sees window and document when imported`)(
        function*() {
          const run = yield* TestRunner.run([{ id: globals }]).pipe(Effect.provide(variant.workers))
          Assert.equals(statuses(run.files[0]), {
            [seen("object")]: "passed",
            "mark: 1": "passed",
            "times out": "failed",
            "a sleep ends": "passed",
            "the DOM works": "passed",
            "storage works": "passed"
          })
          // the executor's timeouts still run on the runtime's timers
          Assert.includes(failureText(run.files[0], "times out"), "Timeout of 50ms exceeded")
        }
      )
    }

    yield* Test.test(`${environment.name}: each file gets a fresh window`)(
      function*() {
        const run = yield* TestRunner.run([{ id: `${globals}?1` }, { id: `${globals}?2` }]).pipe(
          Effect.provide(WorkerEntry.layer({ environment: environment.url, capacity: 1 }))
        )
        for (const file of run.files) Assert.strictEquals(statuses(file)["mark: 1"], "passed")
      }
    )
  }

  for (const platform of ["threads", "processes"] as const) {
    yield* Test.test(`jsdom reports errors after listener cleanup on ${platform}`)(function*() {
      const workers = WorkerEntry.layer({ platform, environment: "@effect/testing/environments/jsdom" })
      // A failed environment must also be retired before a reusable worker's next file.
      const id = fixture("environments/window-errors.ts").href
      const jobs = ["once", "abort", "duplicate", "handled"].map((name) => ({
        id,
        isolate: false,
        run: { select: { name } }
      }))
      const run = yield* TestRunner.run(jobs, { maxWorkers: 1 }).pipe(Effect.provide(workers))
      Assert.equals(run.files.map((file) => file.status), ["failed", "failed", "failed", "passed"])
      for (const file of run.files.slice(0, 3)) {
        Assert.includes(Cause.pretty(Assert.present(file.failure)), "window failure")
      }
    })

    for (const phase of ["environment", "setup"] as const) {
      yield* Test.test(`invalid ${phase} reaches the host on ${platform}`)(function*() {
        const url = fixture("environments/not-a-layer.ts")
        const run = yield* TestRunner.run([{ id: globals }]).pipe(
          Effect.provide(WorkerEntry.layer({
            platform,
            ...(
              phase === "environment" ? { environment: url } : { setup: [url] }
            )
          }))
        )
        const failure = Cause.findError(Assert.present(run.files[0].failure))
        Assert.isSuccess(failure)
        Assert.instanceOf(failure.success, TestFailure.WorkerStartupError)
        Assert.strictEquals(failure.success.phase, phase)
        Assert.strictEquals(failure.success.specifier, url.href)
        Assert.includes(failure.success.detail, "must default export a Layer")
        Assert.strictEquals(TestReport.tests(run).length, 0)
      })
    }

    yield* Test.test(`ordered setup and project isolation on ${platform}`)(function*() {
      const layer = WorkerEntry.layer({
        platform,
        environment: fixture("environments/happy-dom.ts"),
        setup: [fixture("environments/setup.ts"), fixture("environments/after-setup.ts")],
        capacity: 1
      })
      const state = (id: string) => fixture(`environments/state-${id}.ts`).href
      const run = yield* TestRunner.run([
        { id: state("a"), project: "one", isolate: false },
        { id: state("b"), project: "one", isolate: false },
        { id: state("c"), project: "two", isolate: false }
      ], { maxWorkers: 1 }).pipe(Effect.provide(layer))
      Assert.equals(run.files.map(statuses), [{ "yes 1 1": "passed" }, { "yes 2 2": "passed" }, {
        "yes 1 1": "passed"
      }])
    })
  }

  yield* Test.test("jsdom preserves cancellation, file uploads and resource interception")(function*() {
    const run = yield* TestRunner.run([{ id: fixture("environments/jsdom-compat.ts").href }]).pipe(
      Effect.provide(WorkerEntry.layer())
    )
    Assert.equals(statuses(run.files[0]), { signals: "passed", multipart: "passed", resources: "passed" })
  })

  yield* Test.test("scoped DOM layers restore the worker's original global descriptors")(function*() {
    const run = yield* TestRunner.run([{ id: fixture("environments/release-specs.ts").href }]).pipe(
      Effect.provide(WorkerEntry.layer())
    )
    Assert.equals(statuses(run.files[0]), { "restores the runtime after each environment": "passed" })
  })

  yield* Test.test("setup can install an evaluator without replacing the worker entry")(function*() {
    const loader = Layer.succeed(TestLoader.Loader, {
      load: (url) => Effect.succeed(TestLoader.Fetch.make({ url, code: "custom transform", format: "fixture" }))
    })
    const run = yield* TestRunner.run([{ id: "virtual:test", loader }]).pipe(
      Effect.provide(WorkerEntry.layer({ setup: [fixture("environments/evaluator.ts")] }))
    )
    Assert.equals(statuses(run.files[0]), { "custom transform": "passed" })
  })

  for (const environment of ["happy-dom", "jsdom"] as const) {
    yield* Test.test(`a file on the ${environment} entrypoint sees the default window`)(function*() {
      const run = yield* TestRunner.run([{ id: globals }]).pipe(
        Effect.provide(WorkerEntry.layer({ environment: `@effect/testing/environments/${environment}`, capacity: 1 }))
      )
      const seen = JSON.stringify({ window: "object", document: "object", url: "http://localhost:3000/" })
      Assert.strictEquals(statuses(run.files[0])[`seen: ${seen}`], "passed")
    })
  }

  yield* Test.test("a file on a plain worker sees no window or document")(function*() {
    const run = yield* TestRunner.run([{ id: globals }]).pipe(
      Effect.provide(
        NodeTestWorker.layerProcesses(WorkerEntry.node, {
          capacity: 1,
          stdio: ["ignore", "ignore", "ignore", "ipc"]
        })
      )
    )
    const status = statuses(run.files[0])
    Assert.strictEquals(status[seen("undefined")], "passed")
    Assert.strictEquals(status["the DOM works"], "failed")
  })
})
