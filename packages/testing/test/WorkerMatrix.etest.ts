import { WorkerEntry } from "@effect/testing"
import * as ViteTestLoader from "@effect/testing/ViteTestLoader"
import { Cause, Effect, Layer } from "effect"
import { Assert, Test, TestServices } from "effect/testing"
import { TestLoader, TestReport, TestRunner } from "effect/testing/runner"
import { fileURLToPath } from "node:url"
import { threadId } from "node:worker_threads"

const root = new URL("./fixtures/project/", import.meta.url)
const id = new URL("matrix-specs.ts", root).href
const vite = ViteTestLoader.layerConfig({
  config: { root: fileURLToPath(root), optimizeDeps: { noDiscovery: true } }
})

export default Test.root({ label: "worker compatibility", layer: TestServices.live })(function*() {
  yield* Test.test("only plain Node workers offer to start during entry transformation")(function*() {
    const canOverlap = (options: Parameters<typeof WorkerEntry.layer>[0]) =>
      Effect.provide(
        Effect.map(TestRunner.Workers, (workers) => workers.loadDuringSpawn === true),
        WorkerEntry.layer(options)
      )
    const plain =
      !("Bun" in globalThis || "Deno" in globalThis || process.env.NODE_OPTIONS || process.execArgv.length > 0)
    Assert.strictEquals(yield* canOverlap(undefined), plain)
    Assert.strictEquals(yield* canOverlap({ platform: "threads", environment: "node" }), plain)
    Assert.strictEquals(yield* canOverlap({ platform: "in-process" }), false)
    Assert.strictEquals(yield* canOverlap({ environment: "@effect/testing/environments/jsdom" }), false)
    Assert.strictEquals(yield* canOverlap({ setup: [new URL("./setup.ts", root)] }), false)
  })

  yield* Test.test("invalid JavaScript settings cannot fall back to a default worker")(function*() {
    for (
      const options of [
        { platform: "unsupported" },
        { environment: "" },
        { environment: "invalid\npackage", setup: [new URL("./setup.ts", root)] },
        { environment: "invalid\rpackage" },
        { environment: "invalid\u2028package" },
        { environment: "./environment.ts" },
        { environment: {} },
        { platform: "in-process", environment: new URL("./environment.ts", root) },
        { platform: "in-process", environment: "@effect/testing/environments/jsdom" },
        { platform: "in-process", environment: "@effect/testing/environments/happy-dom" },
        { platform: "in-process", setup: [] },
        { platform: "in-process", startTimeout: 25 }
      ]
    ) {
      Assert.throws(() => Reflect.apply(WorkerEntry.layer, undefined, [options]), TypeError)
    }
  })

  for (const platform of ["processes", "threads"] as const) {
    yield* Test.test(`explicit Node ${platform} reuse a worker only within the same project`)(function*() {
      const workers = WorkerEntry.layer({ platform })
      const jobs = ["a", "a", "b"].map((project) => ({ id, project, workers, isolate: false }))
      const run = yield* TestRunner.run(jobs, { maxWorkers: 1 }).pipe(Effect.provide(workers))
      const identities = run.files.map((file) => {
        Assert.strictEquals(file.status, "passed", file.failure ? Cause.pretty(file.failure) : "")
        const observed = JSON.parse(Assert.present(TestReport.tests(file)[0].labels.at(-1)))
        return platform === "processes" ? observed.pid : observed.threadId
      })
      Assert.strictEquals(identities.length, 3)
      Assert.strictEquals(identities[0], identities[1])
      Assert.isFalse(identities[1] === identities[2])
    })
  }

  yield* Test.test("prewarm preserves the underlying loader's readiness failure")(function*() {
    const failure = new Error("configuration failed")
    const loader = Layer.succeed(TestLoader.Loader, { ...TestLoader.native, ready: Effect.fail(failure) })
    const result = yield* Effect.gen(function*() {
      const service = yield* TestLoader.Loader
      return yield* Effect.flip(Assert.present(service.ready))
    }).pipe(Effect.provide(ViteTestLoader.prewarm(loader).loader))
    Assert.strictEquals(result, failure)
  })

  yield* Test.test("a keyed Vite pair reuses one process within a project and separates projects")(function*() {
    const project = ViteTestLoader.prewarm(vite)
    const jobs = ["a", "a", "b"].map((name) => ({ ...project, id, project: name }))
    const run = yield* TestRunner.run(jobs, { maxWorkers: 1 }).pipe(Effect.provide(WorkerEntry.layer()))
    const pids = run.files.map((file) => {
      Assert.strictEquals(file.status, "passed", file.failure ? Cause.pretty(file.failure) : "")
      const observed = JSON.parse(Assert.present(TestReport.tests(file)[0].labels.at(-1)))
      Assert.strictEquals(observed.loader, "from the config")
      Assert.strictEquals(observed.pid === process.pid, false)
      return observed.pid
    })
    Assert.strictEquals(pids.length, 3)
    Assert.strictEquals(pids[0], pids[1])
    Assert.strictEquals(pids[1] === pids[2], false)
  })

  yield* Test.test({
    label: "each supported platform, environment and loader evaluates the file as configured",
    timeout: "1 minute"
  })(function*() {
    const platforms = (["threads", "processes"] as const).flatMap((platform) =>
      (["node", "jsdom", "happy-dom"] as const).map((environment) => ({ platform, environment }))
    )
    const cases = [...platforms, { platform: "in-process", environment: "node" } as const].flatMap((options) =>
      (["native", "vite"] as const).map((loader) => ({ options, loader }))
    )
    const run = yield* TestRunner.run(
      cases.map(({ options, loader }) => ({
        id,
        project: `${options.platform}/${options.environment}/${loader}`,
        workers: WorkerEntry.layer(
          options.environment === "node" ? options : {
            platform: options.platform,
            environment: `@effect/testing/environments/${options.environment}`
          }
        ),
        loader: loader === "vite" ? vite : undefined
      })),
      { maxWorkers: 3 }
    ).pipe(Effect.provide(WorkerEntry.layer()))
    Assert.strictEquals(run.files.length, 14)
    for (const [i, file] of run.files.entries()) {
      const { options, loader } = cases[i]
      Assert.strictEquals(file.status, "passed", file.failure ? Cause.pretty(file.failure) : file.project)
      const observed = JSON.parse(Assert.present(TestReport.tests(file)[0].labels.at(-1)))
      const platform = observed.pid !== process.pid
        ? "processes"
        : observed.threadId === threadId
        ? "in-process"
        : "threads"
      Assert.equals({ platform, environment: observed.environment, loader: observed.loader }, {
        ...options,
        loader: loader === "vite" ? "from the config" : "native"
      })
    }
  })
})
