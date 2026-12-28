// The entry of a real worker that evaluates fetched modules with Vite's module
// runner. It imports the repository's resolver first, which resolves the
// imports after it.
// oxlint-disable-next-line no-unassigned-import
import "../../../effect/scripts/etest-resolve.ts"

const NodeRuntime = await import("@effect/platform-node/NodeRuntime")
const NodeTestWorker = await import("@effect/platform-node/NodeTestWorker")
const ViteTestLoader = await import("@effect/testing/ViteTestLoader")
const Layer = await import("effect/Layer")

Object.assign(globalThis, {
  nativeImports: {
    gen: (await import("effect/Effect")).gen,
    test: (await import("effect/testing/Test")).test
  }
})

Layer.launch(NodeTestWorker.layerRunner.pipe(Layer.provide(ViteTestLoader.layerEvaluator))).pipe(NodeRuntime.runMain)
