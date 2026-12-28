import { Effect } from "effect"
import { Test } from "effect/testing"
import { threadId } from "node:worker_threads"

// Observe the actual runtime at module evaluation, before any tests run.
const loader = typeof __FROM_CONFIG__ === "undefined" ? "native" : __FROM_CONFIG__
const environment = typeof document === "undefined" ? "node" : "jsdom" in globalThis ? "jsdom" : "happy-dom"

export default Test.root("matrix")([
  Test.test(JSON.stringify({ pid: process.pid, threadId, environment, loader }))(Effect.void)
])
