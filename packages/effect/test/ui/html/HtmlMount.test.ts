import { describe, it } from "@effect/vitest"
import { Effect, Fiber, Queue, Stream } from "effect"
import { Assert } from "effect/testing"
import { Mount } from "effect/ui"
import { HtmlMount } from "effect/ui/html"

interface Observer {
  readonly options: IntersectionObserverInit
  /** Delivers one callback with an entry per `[isIntersecting, intersectionRatio]`, in order. */
  readonly report: (...entries: ReadonlyArray<readonly [boolean, number]>) => void
  connected: boolean
}

// Runs `OnScreen` on a node whose window has an `IntersectionObserver` that
// the test reports through, or none.
const run = Effect.fnUntraced(function*(options: {
  readonly args: HtmlMount.OnScreenArgs
  readonly changes?: Stream.Stream<HtmlMount.OnScreenArgs>
  readonly observer?: false
}) {
  const observers = yield* Queue.unbounded<Observer>()
  const sent = yield* Queue.unbounded<boolean>()
  const IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback, init: IntersectionObserverInit) {
      const observer: Observer = {
        options: init,
        connected: true,
        report: (...entries) =>
          callback(
            entries.map(([isIntersecting, intersectionRatio]) =>
              ({ isIntersecting, intersectionRatio }) as IntersectionObserverEntry
            ),
            this as never
          )
      }
      this.disconnect = () => (observer.connected = false)
      Queue.offerUnsafe(observers, observer)
    }
    observe() {}
    disconnect() {}
  }
  const node = {
    ownerDocument: {
      defaultView: { IntersectionObserver: options.observer === false ? undefined : IntersectionObserver }
    }
  } as unknown as Element
  const fiber = yield* Effect.forkScoped(
    Mount.run(HtmlMount.OnScreen, {
      node,
      args: options.args,
      changes: options.changes,
      send: (onScreen) => Queue.offer(sent, onScreen)
    }).pipe(Effect.scoped)
  )
  return { observers, sent, fiber }
})

describe("HtmlMount.OnScreen", () => {
  it.effect("reports each threshold crossing once, observing again with changed args until it ends", () =>
    Effect.gen(function*() {
      const changes = yield* Queue.unbounded<HtmlMount.OnScreenArgs>()
      const { fiber, observers, sent } = yield* run({
        args: { rootMargin: "200px", threshold: 0.5 },
        changes: Stream.fromQueue(changes)
      })
      const first = yield* Queue.take(observers)
      Assert.equals(first.options, { rootMargin: "200px", threshold: 0.5 })
      first.report([false, 0])
      first.report([true, 0.25], [true, 0.5], [true, 1], [false, 0])
      Assert.equals(yield* Queue.takeN(sent, 3), [false, true, false])

      yield* Queue.offer(changes, {})
      const second = yield* Queue.take(observers)
      Assert.equals(second.options, { rootMargin: "0px", threshold: 0 })
      second.report([false, 0])
      second.report([true, 0.1])
      Assert.isTrue(yield* Queue.take(sent))
      Assert.isFalse(first.connected)

      yield* Fiber.interrupt(fiber)
      Assert.isFalse(second.connected)
    }))

  it.effect("reports true without an IntersectionObserver", () =>
    Effect.gen(function*() {
      const { sent } = yield* run({ args: {}, observer: false })
      Assert.isTrue(yield* Queue.take(sent))
    }))
})
