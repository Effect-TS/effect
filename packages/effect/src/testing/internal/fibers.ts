// A fiber `FiberDiagnostics` sees, as the runner records it: what a file
// left alive (`TestAnnotation.leaks`) and what was alive when a timeout fired
// (`TestTelemetry.fibers`) describe a fiber the same way.
import * as Context from "../../Context.ts"
import * as Deferred from "../../Deferred.ts"
import * as Effect from "../../Effect.ts"
import * as Fiber from "../../Fiber.ts"
import type * as FiberDiagnostics from "../../FiberDiagnostics.ts"
import * as Latch from "../../Latch.ts"
import * as PubSub from "../../PubSub.ts"
import * as Queue from "../../Queue.ts"
import * as References from "../../References.ts"
import * as Semaphore from "../../Semaphore.ts"
import type * as TestAnnotation from "../TestAnnotation.ts"

// What a blocked fiber waits on, by kind, as the `Supervisor` module lists them
const waitOf = (on: object): string | undefined => {
  if (on === Effect.never) return "Effect.never"
  if (Fiber.isFiber(on)) return `fiber #${on.id}`
  if (Array.isArray(on) || on instanceof Set) {
    const fibers = Array.from(on as Iterable<unknown>)
    return fibers.every(Fiber.isFiber) ? `fibers ${fibers.map((fiber) => `#${fiber.id}`).join(", ")}` : undefined
  }
  if (Deferred.isDeferred(on)) return "a Deferred"
  if (Queue.isQueue(on)) return "a Queue"
  if (PubSub.isPubSub(on)) return "a PubSub"
  if (PubSub.isSubscription(on)) return "a PubSub subscription"
  if (Latch.isLatch(on)) return "a Latch"
  if (Semaphore.isSemaphore(on)) return "a Semaphore"
  return undefined
}

/**
 * A fiber `FiberDiagnostics` sees: its id, its state, its innermost
 * `Effect.fn` frame and what it waits on when it is blocked.
 *
 * @internal
 */
export const describe = (entry: FiberDiagnostics.FiberState): TestAnnotation.LeakedFiber => {
  const name = Context.get(entry.fiber.context, References.CurrentStackFrame)?.name
  const blockedOn = entry._tag === "Blocked" ? waitOf(entry.blockedOn) : undefined
  return {
    id: entry.fiber.id,
    state: entry._tag,
    ...(name === undefined ? {} : { name }),
    ...(blockedOn === undefined ? {} : { blockedOn })
  }
}
