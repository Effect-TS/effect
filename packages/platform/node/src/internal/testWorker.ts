// The entry point of a `NodeTestRunner` worker: serves `TestRpc` from inside a
// worker thread or a child process, importing test files with `import()`.
import * as Layer from "effect/Layer"
import * as TestRpc from "effect/testing/TestRpc"
import * as NodeRuntime from "../NodeRuntime.ts"
import * as NodeWorkerRunner from "../NodeWorkerRunner.ts"

TestRpc.layerWorker.pipe(
  Layer.provide([NodeWorkerRunner.layer, TestRpc.layerImport]),
  Layer.launch,
  NodeRuntime.runMain
)
