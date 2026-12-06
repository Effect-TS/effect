import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Queue, Stream } from "effect"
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
  it.effect("reports when the threshold of the element enters and leaves, without repeats", () =>
    Effect.gen(function*() {
      const { fiber, observers, sent } = yield* run({ args: { rootMargin: "200px", threshold: 0.5 } })
      const observer = yield* Queue.take(observers)
      assert.deepStrictEqual(observer.options, { rootMargin: "200px", threshold: 0.5 })
      observer.report([false, 0])
      observer.report([true, 0.25])
      // One callback can carry several crossings: each is reported in order.
      observer.report([true, 0.5], [true, 1], [true, 0.25])
      assert.deepStrictEqual(yield* Queue.takeN(sent, 3), [false, true, false])
      yield* Fiber.interrupt(fiber)
      assert.isFalse(observer.connected)
    }))

  it.effect("observes again with changed args, without repeating the last report", () =>
    Effect.gen(function*() {
      const changes = yield* Queue.unbounded<HtmlMount.OnScreenArgs>()
      const { observers, sent } = yield* run({ args: {}, changes: Stream.fromQueue(changes) })
      const first = yield* Queue.take(observers)
      first.report([true, 0.1])
      assert.isTrue(yield* Queue.take(sent))
      yield* Queue.offer(changes, { rootMargin: "50%" })
      const second = yield* Queue.take(observers)
      assert.deepStrictEqual(second.options, { rootMargin: "50%", threshold: 0 })
      second.report([true, 0.1])
      second.report([false, 0])
      assert.isFalse(yield* Queue.take(sent))
      assert.isFalse(first.connected)
    }))

  it.effect("reports true without an IntersectionObserver", () =>
    Effect.gen(function*() {
      const { sent } = yield* run({ args: {}, observer: false })
      assert.isTrue(yield* Queue.take(sent))
    }))
})
