/**
 * Shared Node.js support for the workers of `effect/testing`.
 *
 * {@link layerActiveResources} says what the process has open, for a worker
 * to report what a test file left open when it ended
 * (`TestRpc.ActiveResources`), and {@link layerResourceUsage} what it has
 * used, for the trace of a run (`TestRpc.ResourceUsage`).
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as TestRpc from "effect/testing/runner/TestRpc"
import { isMainThread } from "node:worker_threads"

/**
 * Provides `TestRpc.ActiveResources` from `process.getActiveResourcesInfo()`:
 * the type of each timer, socket, handle and request the process has open.
 *
 * **Details**
 *
 * Node opens the handles of `process.stdin`, `process.stdout` and
 * `process.stderr` when they are first used, and importing `node:process`
 * uses all three. Building the layer opens them, so a test file that uses
 * them first does not seem to leave them open.
 *
 * A handle closed in the current turn of the event loop stays listed until
 * its close callback runs, in the phase after the callbacks of
 * `setImmediate`, such as the pipes and process of a child that just exited.
 * Each sample waits for the turn after that.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerActiveResources: Layer.Layer<never> = Layer.effect(
  TestRpc.ActiveResources,
  Effect.sync(() => {
    void process.stdin
    void process.stdout
    void process.stderr
    return { current: Effect.andThen(closeCallbacks, Effect.sync(() => process.getActiveResourcesInfo())) }
  })
)

const closeCallbacks = Effect.callback<void>((resume) => {
  setImmediate(() => setImmediate(() => resume(Effect.void)))
})

/**
 * Provides `TestRpc.ResourceUsage`: the CPU time and memory of a worker,
 * which it reports for each file in the trace of a run.
 *
 * **Details**
 *
 * A child process reports the CPU time of the process (`process.cpuUsage()`),
 * its memory (`process.memoryUsage.rss()`) and the most memory it used
 * (`process.resourceUsage().maxRSS`, where the runtime has it: Deno does
 * not). A worker thread shares its process with the host and the other
 * threads, so it reports only the CPU time of its own thread
 * (`process.threadCpuUsage()`), and nothing where the runtime cannot say it
 * (Bun and Deno).
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerResourceUsage: Layer.Layer<never> = Layer.succeed(TestRpc.ResourceUsage, {
  current: Effect.sync(() => {
    if (!isMainThread) {
      const cpu = typeof process.threadCpuUsage === "function" ? process.threadCpuUsage() : undefined
      return cpu === undefined ? undefined : { cpuMs: (cpu.user + cpu.system) / 1000 }
    }
    const cpu = process.cpuUsage()
    return {
      cpuMs: (cpu.user + cpu.system) / 1000,
      rss: process.memoryUsage.rss(),
      ...(typeof process.resourceUsage === "function" ? { maxRss: process.resourceUsage().maxRSS * 1024 } : {})
    }
  })
})
