// Runs in a real Chromium page via chromium-verify.mjs. Checks the browser
// scheduler path: postTask yields, priority order, interruption, partial
// scheduler globals, cancelled runs, order across dispatchers, and how a
// throwing task is reported.
import { Effect, Fiber, Scheduler } from "effect"

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export const run = async () => {
  const g = globalThis as any
  const hasPostTask = typeof g.scheduler?.postTask === "function"

  const yields = 100
  let start = performance.now()
  await Effect.runPromise(Effect.forEach(Array.from({ length: yields }), () => Effect.yieldNow))
  const yieldMs = performance.now() - start

  const order: Array<string> = []
  const dispatcher = new Scheduler.MixedScheduler().makeDispatcher()
  dispatcher.scheduleTask(() => order.push("p5-1"), 5)
  dispatcher.scheduleTask(() => order.push("p0-1"), 0)
  dispatcher.scheduleTask(() => order.push("p-1"), -1)
  dispatcher.scheduleTask(() => order.push("p0-2"), 0)
  while (order.length < 4) await macrotask()

  // A flush cancels the pending postTask run: its tasks run once, and the
  // dispatcher still schedules later ones
  const flushed: Array<string> = []
  dispatcher.scheduleTask(() => flushed.push("a"), 0)
  dispatcher.flush()
  await macrotask()
  await macrotask()
  dispatcher.scheduleTask(() => flushed.push("b"), 0)
  while (flushed.length < 2) await macrotask()

  // Each dispatcher runs its own batch, in the order the batches were scheduled
  const acrossDispatchers: Array<string> = []
  const other = new Scheduler.MixedScheduler().makeDispatcher()
  dispatcher.scheduleTask(() => acrossDispatchers.push("d1-1"), 0)
  other.scheduleTask(() => acrossDispatchers.push("d2-1"), 0)
  dispatcher.scheduleTask(() => acrossDispatchers.push("d1-2"), 0)
  while (acrossDispatchers.length < 3) await macrotask()

  // A fiber interrupted while its yield is pending does not resume from it
  let resumedAfterYield = false
  const yielding = Effect.runFork(Effect.andThen(Effect.yieldNow, Effect.sync(() => { resumedAfterYield = true })))
  await Promise.resolve()
  yielding.interruptUnsafe()
  await macrotask()
  await macrotask()

  let finalized = false
  const fiber = Effect.runFork(Effect.scoped(Effect.gen(function*() {
    yield* Effect.acquireRelease(Effect.void, () => Effect.sync(() => { finalized = true }))
    while (true) yield* Effect.yieldNow
  })))
  await macrotask()
  const exit = await Effect.runPromise(Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber))))
  const interrupted = exit._tag === "Failure" && exit.cause.reasons.every((r) => r._tag === "Interrupt")

  // A scheduler global without postTask falls back to setTimeout
  Object.defineProperty(g.scheduler, "postTask", { value: undefined, configurable: true })
  start = performance.now()
  const fallback = await Effect.runPromise(Effect.as(Effect.yieldNow, "ok"))
  const fallbackMs = performance.now() - start
  delete g.scheduler.postTask
  const restored = typeof g.scheduler?.postTask === "function"

  dispatcher.scheduleTask(() => { throw new Error("chromium-task-boom") }, 0)
  await macrotask()
  await macrotask()

  return {
    hasPostTask, yields, yieldMs, order, flushed, acrossDispatchers, resumedAfterYield,
    finalized, interrupted, fallback, fallbackMs, restored
  }
}
