// The entry point of a `NodeTestRunner` worker: serves `TestRpc` from inside a
// worker thread or a child process.
import * as Layer from "effect/Layer"
import * as TestRpc from "effect/testing/TestRpc"
import * as NodeRuntime from "../NodeRuntime.ts"
import * as NodeWorkerRunner from "../NodeWorkerRunner.ts"

// Stack traces of the modules a worker evaluates point into their sources,
// through the source maps their loader inlines, such as Vite's
process.setSourceMapsEnabled(true)

TestRpc.layerWorker.pipe(
  Layer.provide(NodeWorkerRunner.layer),
  Layer.launch,
  NodeRuntime.runMain
)
