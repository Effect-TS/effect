import * as Module from "node:module"
import { isMainThread } from "node:worker_threads"
import { importRuntime } from "../internal/runtimeImports.ts"
import type { Environment } from "../WorkerEntry.ts"

// Enable the compile cache before importing the platform or test runtime.
Module.enableCompileCache?.()

const modules: Array<{ kind: "environment" | "setup"; specifier: string }> = []
for (const arg of process.argv.slice(2)) {
  const match = /^--etest-(environment|setup)=(.+)$/.exec(arg)
  if (match === null) {
    if (/^--etest-(environment|setup)(?:=|$)/.test(arg)) throw new TypeError("Malformed worker bootstrap argument")
    break
  }
  modules.push({ kind: match[1] === "environment" ? "environment" : "setup", specifier: match[2] })
}
process.argv.splice(2, modules.length)

const launch = async () => {
  const { NodeRuntime, NodeTestWorker, Cause, TestFailure, TestRpc, Effect, Layer, ViteEvaluator } =
    await importRuntime(async () => {
      const [NodeRuntime, NodeTestWorker, Cause, TestFailure, TestRpc, Effect, Layer, ViteEvaluator] = await Promise
        .all([
          import("@effect/platform-node/NodeRuntime"),
          import("@effect/platform-node/NodeTestWorker"),
          import("effect/Cause"),
          import("effect/testing/TestFailure"),
          import("effect/testing/runner/TestRpc"),
          import("effect/Effect"),
          import("effect/Layer"),
          import("../internal/viteEvaluator.ts")
        ])
      return { NodeRuntime, NodeTestWorker, Cause, TestFailure, TestRpc, Effect, Layer, ViteEvaluator }
    })

  let layers: Environment = ViteEvaluator.layer
  let current: typeof modules[number] | undefined
  for (const entry of modules) {
    const { kind, specifier } = entry
    // Delay even the import until the preceding layers have been acquired.
    const next = Layer.unwrap(Effect.promise(async () => {
      current = entry
      const module = await import(/* @vite-ignore */ specifier)
      if (!Layer.isLayer(module.default)) throw new TypeError(`Worker ${kind} ${specifier} must default export a Layer`)
      return module.default as Environment
    }))
    layers = next.pipe(Layer.provideMerge(layers))
  }
  const bootstrap = Layer.catchCause(layers, (cause) => {
    if (current === undefined || Cause.hasInterruptsOnly(cause)) return Layer.effectDiscard(Effect.failCause(cause))
    return Layer.succeed(
      TestRpc.StartupFailure,
      new TestFailure.WorkerStartupError({
        phase: current.kind,
        specifier: current.specifier,
        detail: Cause.pretty(cause).slice(0, 8192)
      })
    )
  })
  const run = Layer.launch(NodeTestWorker.layerRunner.pipe(Layer.provide(bootstrap)))
  if (modules.length === 0) return NodeRuntime.runMain(run)
  const Deferred = await import("effect/Deferred")
  NodeRuntime.runMain(Effect.provideService(run, TestRpc.EnvironmentFailure, Deferred.makeUnsafe<never>()))
}

// A user layer may replace dispatchEvent. Let Deno dispatch its native load first.
if (modules.length > 0 && "Deno" in globalThis && isMainThread) {
  globalThis.addEventListener("load", () => void launch(), { once: true })
} else {
  await launch()
}
