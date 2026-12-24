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
  it.effect("reports each threshold crossing once, observing again with changed args until it ends", () =>
    Effect.gen(function*() {
      const changes = yield* Queue.unbounded<HtmlMount.OnScreenArgs>()
      const { fiber, observers, sent } = yield* run({
        args: { rootMargin: "200px", threshold: 0.5 },
        changes: Stream.fromQueue(changes)
      })
      const first = yield* Queue.take(observers)
      assert.deepStrictEqual(first.options, { rootMargin: "200px", threshold: 0.5 })
      first.report([false, 0])
      first.report([true, 0.25], [true, 0.5], [true, 1], [false, 0])
      assert.deepStrictEqual(yield* Queue.takeN(sent, 3), [false, true, false])

      yield* Queue.offer(changes, {})
      const second = yield* Queue.take(observers)
      assert.deepStrictEqual(second.options, { rootMargin: "0px", threshold: 0 })
      second.report([false, 0])
      second.report([true, 0.1])
      assert.isTrue(yield* Queue.take(sent))
      assert.isFalse(first.connected)

      yield* Fiber.interrupt(fiber)
      assert.isFalse(second.connected)
    }))

  it.effect("reports true without an IntersectionObserver", () =>
    Effect.gen(function*() {
      const { sent } = yield* run({ args: {}, observer: false })
      assert.isTrue(yield* Queue.take(sent))
    }))
})

// Runs `Size` on a node of a window with the given `ResizeObserver`.
const runSize = Effect.fnUntraced(function*(ResizeObserver: unknown) {
  const sent = yield* Queue.unbounded<{ readonly width: number; readonly height: number }>()
  const node = { ownerDocument: { defaultView: { ResizeObserver } } } as unknown as Element
  const fiber = yield* Effect.forkScoped(
    Mount.run(HtmlMount.Size, { node, args: {}, send: (size) => Queue.offer(sent, size) }).pipe(Effect.scoped)
  )
  return { node, sent, fiber }
})

describe("HtmlMount.Size", () => {
  it.effect("reports the content box's size and each change once until it ends", () =>
    Effect.gen(function*() {
      const observed = yield* Queue.unbounded<Element>()
      let report!: (width: number, height: number) => void
      let connected = false
      const { fiber, node, sent } = yield* runSize(
        class {
          constructor(callback: ResizeObserverCallback) {
            report = (width, height) =>
              callback([{ contentRect: { width, height } } as ResizeObserverEntry], this as never)
          }
          observe(target: Element) {
            connected = true
            Queue.offerUnsafe(observed, target)
          }
          disconnect() {
            connected = false
          }
        }
      )
      assert.strictEqual(yield* Queue.take(observed), node)
      report(784, 78.25)
      // As when only the writing mode changes.
      report(784, 78.25)
      report(300, 78.25)
      assert.deepStrictEqual(yield* Queue.takeN(sent, 2), [
        { width: 784, height: 78.25 },
        { width: 300, height: 78.25 }
      ])
      assert.isTrue(connected)

      yield* Fiber.interrupt(fiber)
      assert.isFalse(connected)
    }))

  it.effect("reports nothing without a ResizeObserver", () =>
    Effect.gen(function*() {
      const { fiber, sent } = yield* runSize(undefined)
      yield* Effect.yieldNow
      assert.isUndefined(fiber.pollUnsafe())
      assert.strictEqual(yield* Queue.size(sent), 0)
    }))
})
