// The Vite loader: on the host, a Vite dev server of the fixture project
// (`fixtures/project`, whose `vite.config.ts` has a `define` and a plugin)
// answers how a worker gets each module; on workers whose entry provides
// `ViteTestLoader.layerEvaluator` (`fixtures/entry.ts`), Vite's module runner
// evaluates what it fetched.
import * as NodeTestWorker from "@effect/platform-node/NodeTestWorker"
import { WorkerEntry } from "@effect/testing"
import * as ViteServer from "@effect/testing/ViteServer"
import * as ViteTestLoader from "@effect/testing/ViteTestLoader"
import { Cause, Effect, Fiber, Layer } from "effect"
import { Assert, Test, TestServices } from "effect/testing"
import { TestLoader, TestReport, TestRunner } from "effect/testing/runner"
import { fileURLToPath } from "node:url"

const fixture = (path: string) => new URL(`./fixtures/${path}`, import.meta.url)
const root = fileURLToPath(fixture("project"))
const file = (name: string) => fileURLToPath(fixture(`project/${name}`))

// These fixtures exercise SSR transforms. Client dependency scans outlive the
// server and compete for the same cache when several suites run together.
const config = { root, optimizeDeps: { noDiscovery: true }, css: { postcss: { plugins: [] } } }
const loader = ViteTestLoader.layerConfig({ config })

const statuses = (file: TestReport.File<unknown>) =>
  Object.fromEntries(TestReport.tests(file).map((test) => [test.labels.at(-1)!, test.status]))

const fileFailure = (file: TestReport.File<unknown>): string =>
  file.failure === undefined ? "" : Cause.pretty(file.failure)

export default Test.root({ label: "ViteTestLoader", layer: TestServices.live })(function*() {
  yield* Test.suite({ label: "layer", shared: loader })(function*() {
    yield* Test.test("answers a test file with Fetch: the code Vite transformed for its module runner")(function*() {
      const loader = yield* TestLoader.Loader
      Assert.strictEquals(loader.loadDuringSpawn, true)
      const answer = yield* loader.load(file("render-specs.tsx"))
      Assert.hasTag(answer, "Fetch")
      Assert.strictEquals(answer.url, file("render-specs.tsx"))
      Assert.includes(answer.code, "__vite_ssr_import__")
      Assert.strictEquals(answer.format, "vite/module-runner")
      const info = Assert.present(answer.metadata)
      Assert.hasProperty(info, "file")
      Assert.strictEquals(info.file, file("render-specs.tsx"))
      Assert.hasProperty(info, "url")
      Assert.strictEquals(info.url, file("render-specs.tsx"))
    })

    yield* Test.test("takes a test file as a file URL")(function*() {
      const loader = yield* TestLoader.Loader
      const answer = yield* loader.load(fixture("project/render-specs.tsx").href)
      Assert.hasTag(answer, "Fetch")
      Assert.strictEquals(answer.url, file("render-specs.tsx"))
    })

    yield* Test.test("never treats literal pathname delimiters as a Vite query or fragment")(function*() {
      const loader = yield* TestLoader.Loader
      const existing = file("render-specs.tsx")
      for (const delimiter of ["?", "#"]) {
        const url = fixture("project/render-specs.tsx")
        url.pathname += delimiter + "another.ts"
        for (const name of [existing + delimiter + "another.ts", url.href]) {
          const error = yield* Effect.flip(loader.load(name))
          Assert.instanceOf(error, TestLoader.LoadError)
          Assert.strictEquals(error.specifier, name)
          Assert.includes(String(error.cause), "filename")
        }
      }
      const query = fixture("project/render-specs.tsx")
      query.search = "?raw"
      const answer = yield* loader.load(query.href)
      Assert.hasTag(answer, "Fetch")
      Assert.includes(answer.url, "?raw")
    })

    yield* Test.test("answers a module of the project with Fetch, by its id")(function*() {
      const loader = yield* TestLoader.Loader
      const answer = yield* loader.load("./Greeting.tsx", file("render-specs.tsx"))
      Assert.hasTag(answer, "Fetch")
      Assert.strictEquals(answer.url, file("Greeting.tsx"))
    })

    yield* Test.test("answers a dependency Vite externalizes with Native, by its file URL")(function*() {
      const loader = yield* TestLoader.Loader
      const answer = yield* loader.load("react", file("render-specs.tsx"))
      Assert.hasTag(answer, "Native")
      Assert.strictEquals(answer.metadata, "commonjs")
      Assert.match(answer.url, /^file:\/\/.*\/react\/index\.js$/)
    })

    yield* Test.test("answers effect with Native: the module the worker imports itself")(function*() {
      const loader = yield* TestLoader.Loader
      Assert.equals(
        yield* loader.load("effect/testing", file("render-specs.tsx")),
        TestLoader.Native.make({ url: import.meta.resolve("effect/testing"), metadata: "module" })
      )
      Assert.equals(
        yield* loader.load("effect", file("render-specs.tsx")),
        TestLoader.Native.make({ url: import.meta.resolve("effect"), metadata: "module" })
      )
    })

    yield* Test.test("answers a builtin with Native")(function*() {
      const loader = yield* TestLoader.Loader
      Assert.equals(
        yield* loader.load("node:path", file("render-specs.tsx")),
        TestLoader.Native.make({ url: "node:path", metadata: "builtin" })
      )
    })

    yield* Test.test("fails with a LoadError naming a module that does not exist")(function*() {
      const loader = yield* TestLoader.Loader
      const error = yield* Effect.flip(loader.load("./missing.ts", file("render-specs.tsx")))
      Assert.instanceOf(error, TestLoader.LoadError)
      Assert.strictEquals(error.specifier, "./missing.ts")
    })

    yield* Test.test("fails with a LoadError naming a file Vite cannot parse")(function*() {
      const loader = yield* TestLoader.Loader
      const error = yield* Effect.flip(loader.load(file("syntax-error.ts")))
      Assert.instanceOf(error, TestLoader.LoadError)
      Assert.strictEquals(error.specifier, file("syntax-error.ts"))
    })
  })

  yield* Test.test("a private SSR server skips client discovery unless explicitly configured")(function*() {
    for (const noDiscovery of [undefined, false] as const) {
      let resolved: boolean | undefined
      const project = ViteTestLoader.layerConfig({
        config: {
          root,
          configFile: false,
          css: config.css,
          plugins: [{
            name: "observe-client-discovery",
            config: () => noDiscovery === undefined ? {} : { optimizeDeps: { noDiscovery } },
            configResolved(config) {
              resolved = config.environments.client.optimizeDeps.noDiscovery
            }
          }]
        }
      })
      yield* Layer.build(project).pipe(Effect.scoped)
      Assert.strictEquals(resolved, noDiscovery ?? true)
    }
  })

  yield* Test.test("shares only pending cold imports and lets each caller stop waiting")(function*() {
    const importer = file("shared-1-specs.ts")
    const dep = "/shared.ts"
    const calls: Array<string | undefined> = []
    const gate = Promise.withResolvers<void>()
    let invalidate: () => void = () => Assert.fail("Vite has not started")
    const project = ViteTestLoader.layerConfig({
      config: {
        ...config,
        plugins: [{
          name: "observe-pending-imports",
          configureServer(server) {
            const env = server.environments.ssr
            const fetch = env.fetchModule.bind(env)
            invalidate = () => {
              const node = Assert.present(env.moduleGraph.urlToModuleMap.get(dep))
              env.moduleGraph.invalidateModule(node)
            }
            env.fetchModule = async (id, from, options) => {
              if (id === dep) {
                calls.push(from)
                await gate.promise
              }
              return fetch(id, from, options)
            }
          }
        }]
      }
    })
    yield* Effect.gen(function*() {
      const service = yield* TestLoader.Loader
      yield* service.load(importer)
      const load = service.load(dep, importer)
      const first = yield* Effect.forkChild(load, { startImmediately: true })
      const second = yield* Effect.forkChild(load, { startImmediately: true })
      yield* Fiber.interrupt(first)
      const other = file("shared-2-specs.ts")
      const third = yield* Effect.forkChild(service.load(dep, other), { startImmediately: true })
      invalidate()
      const fresh = yield* Effect.forkChild(load, { startImmediately: true })
      gate.resolve()
      Assert.hasTag(yield* Fiber.join(second), "Fetch")
      Assert.hasTag(yield* Fiber.join(third), "Fetch")
      Assert.hasTag(yield* Fiber.join(fresh), "Fetch")
      Assert.equals(calls, [importer, other, importer])
      yield* load
      Assert.strictEquals(calls.length, 4)
    }).pipe(Effect.provide(project), Effect.ensuring(Effect.sync(() => gate.resolve())))
  })

  yield* Test.test("a failed dependency fetch is forgotten before the next request")(function*() {
    let requests = 0
    const project = ViteTestLoader.layerConfig({
      config: {
        ...config,
        plugins: [{
          name: "fail-first-fetch",
          configureServer(server) {
            const env = server.environments.ssr
            const fetch = env.fetchModule.bind(env)
            env.fetchModule = (id, from, options) =>
              id === "/shared.ts" && ++requests === 1
                ? Promise.reject(new Error("failed once"))
                : fetch(id, from, options)
          }
        }]
      }
    })
    yield* Effect.gen(function*() {
      const service = yield* TestLoader.Loader
      const importer = file("shared-1-specs.ts")
      yield* service.load(importer)
      const load = service.load("/shared.ts", importer)
      const failure = yield* Effect.flip(load)
      Assert.strictEquals(failure.specifier, "/shared.ts")
      Assert.hasTag(yield* load, "Fetch")
      Assert.strictEquals(requests, 2)
    }).pipe(Effect.provide(project))
  })

  yield* Test.test("drops a private batch if Vite invalidates a dependency during preparation")(function*() {
    let invalidated = false
    const project = ViteTestLoader.layerConfig({
      config: {
        ...config,
        plugins: [{
          name: "invalidate-prefetch",
          configureServer(server) {
            const env = server.environments.ssr
            const fetch = env.fetchModule.bind(env)
            env.fetchModule = async (id, from, options) => {
              const result = await fetch(id, from, options)
              if (id === "/shared.ts") {
                env.moduleGraph.invalidateModule(Assert.present(env.moduleGraph.urlToModuleMap.get(id)))
                invalidated = true
              }
              return result
            }
          }
        }]
      }
    })
    yield* Effect.gen(function*() {
      const service = yield* TestLoader.Loader
      const entry = yield* service.load(file("shared-1-specs.ts"))
      Assert.hasTag(entry, "Fetch")
      const prepared = yield* Assert.present(service.prefetch)(entry, { reused: false })
      Assert.strictEquals(invalidated, true)
      Assert.strictEquals(prepared, entry)
    }).pipe(Effect.provide(project))
  })

  yield* Test.test("does not send an oversized transform with the entry")(function*() {
    const project = ViteTestLoader.layerConfig({
      config: {
        ...config,
        plugins: [{
          name: "large-dependency",
          load: (id) => id === file("shared.ts") ? `export const evaluations = "${"x".repeat(600_000)}"` : undefined
        }]
      }
    })
    yield* Effect.gen(function*() {
      const service = yield* TestLoader.Loader
      const entry = yield* service.load(file("shared-1-specs.ts"))
      Assert.hasTag(entry, "Fetch")
      const prepared = yield* Assert.present(service.prefetch)(entry, { reused: false })
      Assert.lessThan(JSON.stringify(prepared.metadata).length, 10_000)
      const fallback = yield* service.load("/shared.ts", entry.url)
      Assert.hasTag(fallback, "Fetch")
      Assert.greaterThanOrEqualTo(fallback.code.length, 600_000)
    }).pipe(Effect.provide(project))
  })

  yield* Test.test("composes layer() over a shared ViteServer.layer with plugin()")(function*() {
    const serverLayer = ViteServer.layer({
      ...config,
      logLevel: "silent",
      clearScreen: false,
      appType: "custom",
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      resolve: { alias: { "effect/Effect": file("shared.ts") } },
      plugins: [ViteTestLoader.plugin()]
    })
    const composedLoader = ViteTestLoader.layer().pipe(Layer.provideMerge(serverLayer))
    const answer = yield* Effect.gen(function*() {
      const loader = yield* TestLoader.Loader
      Assert.strictEquals(loader.prefetch, undefined)
      Assert.strictEquals(loader.loadDuringSpawn, undefined)
      const entry = yield* loader.load(file("identity-specs.ts"))
      Assert.hasTag(entry, "Fetch")
      Assert.includes(entry.code, "/shared.ts")
      Assert.hasTag(yield* loader.load("/shared.ts", file("identity-specs.ts")), "Fetch")
      // A second consumer must still be able to load through Vite directly.
      const { server } = yield* ViteServer.ViteServer
      const exports = yield* Effect.promise(() => server.ssrLoadModule("/other-consumer.ts"))
      Assert.strictEquals(exports.default, "shared")
      return yield* loader.load("effect", file("render-specs.tsx"))
    }).pipe(Effect.provide(composedLoader))
    Assert.equals(answer, TestLoader.Native.make({ url: import.meta.resolve("effect"), metadata: "module" }))
  })

  // Vite copies them to its client environment only
  for (const source of ["config", "plugin"]) {
    yield* Test.test(`resolves with the top-level resolve.conditions of the ${source}`)(function*() {
      const resolve = { conditions: ["etest-fixture"] }
      const answer = yield* Effect.gen(function*() {
        const loader = yield* TestLoader.Loader
        return yield* loader.load(fileURLToPath(fixture("conditions/which-specs.ts")))
      }).pipe(
        Effect.provide(ViteTestLoader.layerConfig({
          config: {
            ...config,
            root: fileURLToPath(fixture("conditions")),
            ...(source === "config" ? { resolve } : { plugins: [{ name: "conditions", config: () => ({ resolve }) }] })
          }
        }))
      )
      Assert.hasTag(answer, "Fetch")
      Assert.includes(answer.code, "/chosen.ts")
    })
  }

  yield* Test.test("fails with a ViteError for an environment Vite does not have")(function*() {
    const exit = yield* Effect.exit(
      Layer.build(ViteTestLoader.layerConfig({ config, environment: "nowhere" })).pipe(Effect.scoped)
    )
    Assert.isExitFailure(exit)
    const error = Cause.squash(exit.cause)
    Assert.instanceOf(error, ViteServer.ViteError)
    Assert.includes(error.message, "\"nowhere\"")
  })

  yield* Test.test("fails with a ViteError for an environment that does not transform for the module runner")(
    function*() {
      const exit = yield* Effect.exit(
        Layer.build(ViteTestLoader.layerConfig({ config, environment: "client" })).pipe(Effect.scoped)
      )
      Assert.isExitFailure(exit)
      const error = Cause.squash(exit.cause)
      Assert.instanceOf(error, ViteServer.ViteError)
      Assert.includes(error.message, "moduleRunnerTransform")
    }
  )

  yield* Test.suite({ label: "on workers", concurrency: "unbounded", shared: loader })(function*() {
    const variants = [
      { name: "child processes", workers: NodeTestWorker.layerProcesses(fixture("entry.ts"), { capacity: 1 }) },
      { name: "worker threads", workers: NodeTestWorker.layerThreads(fixture("entry.ts"), { capacity: 1 }) }
    ]
    for (const variant of variants) {
      yield* Test.test(`runs a TSX file with the project's Vite config, on ${variant.name}`)(function*() {
        const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
        const run = yield* TestRunner.run([{ id: file("render-specs.tsx"), loader: currentLoader }]).pipe(
          Effect.provide(variant.workers)
        )
        Assert.equals(statuses(run.files[0]), {
          "renders JSX": "passed",
          "sees the define of the config": "passed",
          "imports a virtual module of a plugin": "passed",
          "fails where the source says": "failed"
        })
      })
    }

    yield* Test.test("static Effect imports share the worker's native modules, including linked TypeScript subpaths")(
      function*() {
        const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
        const run = yield* TestRunner.run([{ id: file("identity-specs.ts"), loader: currentLoader }]).pipe(
          Effect.provide(variants[0].workers)
        )
        Assert.equals(statuses(run.files[0]), { "shares the worker's Effect and Test functions": "passed" })
      }
    )

    // the position V8 gives a call, `test` of `Test.test`, as for a native file
    yield* Test.test("reports where a test of a fetched file is, in its source")(function*() {
      const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
      const run = yield* TestRunner.run([{ id: file("render-specs.tsx"), loader: currentLoader }]).pipe(
        Effect.provide(variants[0].workers)
      )
      const test = TestReport.tests(run.files[0]).find((test) => test.labels.at(-1) === "fails where the source says")
      Assert.equals(test?.location, { file: file("render-specs.tsx"), line: 19, column: 8 })
    })

    yield* Test.test("maps generated declarations through helpers, including a later dynamic test")(function*() {
      const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
      const path = file("location-specs.ts")
      const run = yield* TestRunner.run([{ id: path, loader: currentLoader }]).pipe(
        Effect.provide(variants[0].workers)
      )
      const tests = TestReport.tests(run.files[0])
      Assert.equals(tests.map((test) => test.location), [
        ...[1, 2, 3].map(() => ({ file: path, line: 8, column: 18 })),
        ...[1, 2, 3].flatMap(() => [
          { file: path, line: 12, column: 5 },
          { file: path, line: 13, column: 5 }
        ]),
        { file: path, line: 15, column: 3 },
        { file: path, line: 17, column: 18 }
      ])
    })

    yield* Test.test("a worker asks the host once for a module that the files it runs import")(function*() {
      const host = yield* TestLoader.Loader
      const asked: Array<string> = []
      const counting = Layer.succeed(TestLoader.Loader, {
        load: (specifier, importer) =>
          Effect.suspend(() => {
            asked.push(specifier)
            return host.load(specifier, importer)
          })
      })
      yield* TestRunner.run([
        { id: file("shared-1-specs.ts"), loader: counting, isolate: false },
        { id: file("shared-2-specs.ts"), loader: counting, isolate: false }
      ]).pipe(Effect.provide(variants[0].workers))
      Assert.strictEquals(asked.filter((specifier) => specifier.endsWith("/shared.ts")).length, 1)
      Assert.strictEquals(asked.filter((specifier) => specifier === "node:path").length, 1)
    })

    yield* Test.test("delivers transitive static imports with a cold entry and leaves dynamic imports lazy")(
      function*() {
        const host = yield* TestLoader.Loader
        const asked: Array<string> = []
        const counting = Layer.succeed(TestLoader.Loader, {
          prefetch: host.prefetch,
          load: (specifier, importer) => {
            if (importer !== undefined) asked.push(specifier)
            return host.load(specifier, importer)
          }
        })
        const run = yield* TestRunner.run([
          { id: file("prefetch-specs.ts"), loader: counting, isolate: false },
          { id: file("shared-2-specs.ts"), loader: counting, isolate: false }
        ], { maxWorkers: 1 }).pipe(Effect.provide(variants[0].workers))
        Assert.equals(run.files.map(statuses), [{ "lazy": "passed" }, { "evaluations: 1": "passed" }])
        Assert.strictEquals(asked.includes("/prefetch-parent.ts"), false)
        Assert.strictEquals(asked.includes("/shared.ts"), false)
        Assert.strictEquals(asked.includes("effect"), false)
        Assert.strictEquals(asked.includes("/other-consumer.ts"), true)
      }
    )

    yield* Test.test("does not retry a failed static import when a worker reaches it")(function*() {
      let calls = 0
      const project = ViteTestLoader.layerConfig({
        config: {
          ...config,
          plugins: [{
            name: "fail-once",
            configureServer(server) {
              const env = server.environments.ssr
              const fetch = env.fetchModule.bind(env)
              env.fetchModule = (id, from, options) =>
                id === "/shared.ts" && ++calls === 1
                  ? Promise.reject(new Error("first fetch failed"))
                  : fetch(id, from, options)
            }
          }]
        }
      })
      const run = yield* TestRunner.run([{ id: file("shared-1-specs.ts"), loader: project }]).pipe(
        Effect.provide(variants[0].workers)
      )
      Assert.includes(fileFailure(run.files[0]), "shared.ts")
      Assert.strictEquals(calls, 1)
    })

    yield* Test.test("files on a shared worker share the modules it evaluated")(function*() {
      const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
      const run = yield* TestRunner.run([
        { id: file("shared-1-specs.ts"), loader: currentLoader, isolate: false },
        { id: file("shared-2-specs.ts"), loader: currentLoader, isolate: false }
      ]).pipe(Effect.provide(variants[0].workers))
      Assert.equals(run.files.map(statuses), [{ "evaluations: 1": "passed" }, { "evaluations: 1": "passed" }])
    })

    // On Deno, jsdom does not load under the module hooks of
    // `scripts/etest-resolve.ts`: requiring the ES modules of its dependencies
    // from CommonJS fails to resolve their relative imports (Deno 2.8)
    yield* Test.test({
      label: "renders into the document of a worker whose entry also provides a DOM environment",
      ignore: "Deno" in globalThis
    })(
      function*() {
        const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
        const run = yield* TestRunner.run([{ id: file("dom-specs.tsx"), loader: currentLoader }]).pipe(
          Effect.provide(WorkerEntry.layer({ environment: "@effect/testing/environments/jsdom", capacity: 1 }))
        )
        Assert.equals(statuses(run.files[0]), { "renders into the document": "passed" })
      }
    )

    yield* Test.test("a file fails to load on workers without the evaluator, naming TestLoader.Evaluator")(
      function*() {
        const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
        const plain = new URL("../../effect/test/testing/fixtures/workers/entry.ts", import.meta.url)
        const run = yield* TestRunner.run([{ id: file("render-specs.tsx"), loader: currentLoader }]).pipe(
          Effect.provide(NodeTestWorker.layerProcesses(plain, { capacity: 1 }))
        )
        Assert.includes(fileFailure(run.files[0]), "TestLoader.Evaluator")
      }
    )

    yield* Test.test("a file Vite cannot parse fails to load, naming it")(function*() {
      const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
      const run = yield* TestRunner.run([{ id: file("syntax-error.ts"), loader: currentLoader }]).pipe(
        Effect.provide(variants[0].workers)
      )
      Assert.includes(fileFailure(run.files[0]), "syntax-error.ts")
    })

    yield* Test.test("a file fails to load, naming the module, when a module it imports cannot be parsed")(
      function*() {
        const currentLoader = Layer.succeed(TestLoader.Loader, yield* TestLoader.Loader)
        const run = yield* TestRunner.run([{ id: file("imports-broken-specs.ts"), loader: currentLoader }]).pipe(
          Effect.provide(variants[0].workers)
        )
        Assert.includes(fileFailure(run.files[0]), "syntax-error.ts")
      }
    )
  })
})
