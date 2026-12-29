// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import {
  VirtualList,
  type VirtualListEvents,
  type VirtualListProps,
  VirtualListScrollTarget,
  type VirtualListScrollTo
} from "effect/ui/kit"
import { click, container, tick } from "./utils/document.ts"

const itemSize = 20

const padding = (element: HTMLElement, side: "start" | "end") =>
  parseFloat(element.style.getPropertyValue("padding-block-" + side)) || 0

const rect = (top: number, height: number, width = 300) => DOMRect.fromRect({ x: 0, y: top, width, height })

/**
 * Places the list at `listTop` with `trailing` pixels after it in the
 * scroller. The item at `tall.index` is `tall.size` tall.
 */
const layout = (
  page = false,
  listTop = 0,
  trailing = 0,
  tall?: { readonly index: number; readonly size: number },
  roundScroll = false,
  gap = 0
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const original = Element.prototype.getBoundingClientRect
      const windowScrollTo = window.scrollTo
      let height = page ? window.innerHeight : 100
      let stored = 0
      let hidden = false
      let after = trailing
      const scroller = () =>
        page
          ? document.documentElement
          : document.querySelector<HTMLElement>(".viewport")!
      const target = () => page ? window : scroller()
      const list = () => document.querySelector<HTMLElement>(".list")!
      const rowHeight = itemSize - gap
      const extra = (index: number) =>
        tall !== undefined && tall.index < index &&
          list().querySelector(`.item[data-index="${tall.index}"]`) !== null
          ? tall.size - rowHeight
          : 0
      const listHeight = () =>
        padding(list(), "start") +
        Math.max(0, list().querySelectorAll(".item").length * itemSize - gap) + extra(Infinity) +
        padding(list(), "end")
      // Exclude virtualized rows to isolate the `contentAlignment: "end"` fill.
      const fill = () =>
        padding(list(), "start") -
        Number(list().querySelector(".item")?.getAttribute("data-index") ?? 0) * itemSize
      const top = () =>
        hidden ? 0 : (stored = Math.max(
          0,
          Math.min(stored, listTop + listHeight() + after - height)
        ))
      Element.prototype.getBoundingClientRect = function(this: Element) {
        if (hidden) return rect(0, 0, 0)
        if (this.classList.contains("viewport")) return rect(0, height)
        if (this.classList.contains("list")) {
          return rect(listTop - top(), listHeight())
        }
        if (this.classList.contains("item")) {
          const index = Number(this.getAttribute("data-index"))
          return rect(
            listTop - top() + fill() + index * itemSize + extra(index),
            index === tall?.index ? tall.size : rowHeight
          )
        }
        return original.call(this)
      }
      const relayout = () => target().dispatchEvent(new Event("scroll"))
      const install = () => {
        const element = scroller()
        Object.defineProperty(element, "clientHeight", {
          configurable: true,
          get: () => hidden ? 0 : height
        })
        // Browsers round scrollHeight to whole pixels.
        Object.defineProperty(element, "scrollHeight", {
          configurable: true,
          get: () => hidden ? 0 : Math.round(listTop + listHeight() + after)
        })
        Object.defineProperty(element, "scrollTop", {
          configurable: true,
          get: top,
          set: (value: number) => {
            if (hidden) return
            stored = roundScroll ? Math.round(value) : value
            top()
          }
        })
        target().scrollTo = ((options: ScrollToOptions) => {
          element.scrollTop = options.top ?? top()
          setTimeout(relayout, 0)
        }) as typeof window.scrollTo
      }
      const scrollTo = (top: number) => {
        scroller().scrollTop = top
        relayout()
      }
      return {
        install,
        scrollTo,
        relayout,
        hide: (value: boolean) => void (hidden = value),
        setTrailing: (value: number) => void (after = value),
        setHeight: (value: number) => void (height = value),
        scrollTop: top,
        original,
        windowScrollTo
      }
    }),
    ({ original, windowScrollTo }) =>
      Effect.sync(() => {
        Element.prototype.getBoundingClientRect = original
        window.scrollTo = windowScrollTo
        for (const key of ["clientHeight", "scrollHeight", "scrollTop"]) {
          Reflect.deleteProperty(document.documentElement, key)
        }
      })
  )

/**
 * Lays out a horizontal list in a 100px wide viewport, its items from the
 * inline start: the right edge in RTL, where `scrollLeft` runs negative.
 */
const sideways = (rtl: boolean) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const original = Element.prototype.getBoundingClientRect
      const windowScrollTo = window.scrollTo
      const width = 100
      let stored = 0
      let hidden = false
      const viewport = () => document.querySelector<HTMLElement>(".viewport")!
      const list = () => document.querySelector<HTMLElement>(".list")!
      const inlinePadding = (side: "start" | "end") =>
        parseFloat(list().style.getPropertyValue("padding-inline-" + side)) || 0
      const listWidth = () =>
        inlinePadding("start") +
        list().querySelectorAll(".item").length * itemSize +
        inlinePadding("end")
      const start = () => (stored = Math.max(
        0,
        Math.min(stored, listWidth() - width)
      ))
      const listLeft = () => rtl ? width + start() - listWidth() : -start()
      Element.prototype.getBoundingClientRect = function(this: Element) {
        const box = (x: number, w: number) => DOMRect.fromRect({ x, y: 0, width: w, height: itemSize })
        if (hidden) return DOMRect.fromRect()
        if (this.classList.contains("viewport")) return box(0, width)
        if (this.classList.contains("list")) return box(listLeft(), listWidth())
        if (this.classList.contains("item")) {
          const index = Number(this.getAttribute("data-index"))
          return box(
            rtl
              ? listLeft() + listWidth() - (index + 1) * itemSize
              : listLeft() + index * itemSize,
            itemSize
          )
        }
        return original.call(this)
      }
      const relayout = () => viewport().dispatchEvent(new Event("scroll"))
      const install = () => {
        const element = viewport()
        const define = (key: string, descriptor: PropertyDescriptor) =>
          Object.defineProperty(element, key, {
            configurable: true,
            ...descriptor
          })
        define("clientWidth", { value: width })
        define("clientHeight", { value: itemSize })
        define("scrollHeight", { value: itemSize })
        define("scrollWidth", { get: listWidth })
        // The list's content box ends where it does, in RTL its start.
        Object.defineProperty(list(), "clientWidth", {
          configurable: true,
          get: listWidth
        })
        define("scrollLeft", {
          get: () => rtl ? -start() : start(),
          set: (value: number) => {
            stored = rtl ? -value : value
            start()
          }
        })
        element.scrollTo = ((options: ScrollToOptions) => {
          if (options.left !== undefined) element.scrollLeft = options.left
          setTimeout(relayout, 0)
        }) as typeof element.scrollTo
      }
      /** Scrolls to `offset` from the inline start. */
      const scrollTo = (offset: number) => {
        stored = offset
        relayout()
      }
      return {
        install,
        scrollTo,
        relayout,
        hide: (value: boolean) => void (hidden = value),
        setTrailing: (_value: number) => {},
        setHeight: (_value: number) => {},
        scrollTop: start,
        original,
        windowScrollTo
      }
    }),
    ({ original }) =>
      Effect.sync(() => {
        Element.prototype.getBoundingClientRect = original
      })
  )

const Steps = Effect.fnUntraced(function*(
  steps: ReadonlyArray<Partial<VirtualListProps>>,
  { footer = false, gap, inline, listTop = 0, ownViewport = false, page = false, roundScroll, tall, trailing }: {
    readonly gap?: number
    readonly footer?: boolean
    readonly listTop?: number
    readonly trailing?: number
    /** An item taller than the others. */
    readonly tall?: { readonly index: number; readonly size: number }
    readonly ownViewport?: boolean
    readonly page?: boolean
    readonly roundScroll?: boolean
    /** Lays the list out sideways, in this direction. */
    readonly inline?: "ltr" | "rtl"
  } = {}
) {
  const geometry = yield* (inline === undefined
    ? layout(page, listTop, trailing, tall, roundScroll, gap)
    : sideways(inline === "rtl"))
  const events: Array<VirtualListEvents> = []
  const Message = UiSchema.TaggedEnum({ Advanced: {} })
  const Demo = Html.component({
    name: "Demo",
    model: Schema.Struct({ step: Schema.Number }),
    message: Message
  }).make({
    init: () => ({ step: 0 }),
    update: { Advanced: ($) => ({ step: $.model.step + 1 }) },
    view: (h, model) =>
      h.div.children(
        h.button.class("next").on("click", Message.Advanced()).children("Next"),
        VirtualList(h, {
          props: { count: 1000, itemSize, ...steps[model.step] },
          onEmit: (event) => {
            events.push(event)
            return undefined
          },
          view: (virtualList) =>
            (ownViewport || page
              ? h.div.class("viewport").attr("style", "overflow-y:visible")
              : virtualList.viewport(h.div.class("viewport"))).children(
                virtualList.list(h.ul.class("list")).children(
                  virtualList.items.map((index) =>
                    virtualList.item({
                      element: h.li.class("item").key(
                        steps[model.step]?.keys?.[index] ?? String(index)
                      ),
                      index
                    }).children(
                      h.button.children("Item " + index)
                    )
                  )
                ),
                ...(footer ? [h.div.class("footer").children("Footer")] : [])
              )
        })
      )
  })
  const app = yield* container
  if (inline === "rtl") {
    app.setAttribute("dir", "rtl")
    app.style.direction = "rtl"
  }
  yield* BrowserHost.mountEffect(Demo, {}, app)
  geometry.install()
  yield* tick
  yield* tick
  const next = Effect.gen(function*() {
    click(app.querySelector(".next")!)
    yield* tick
    yield* tick
  })
  const indices = () =>
    Array.from(
      app.querySelectorAll(".item"),
      (item) => Number(item.getAttribute("data-index"))
    )
  const item = (index: number) => app.querySelector<HTMLElement>(`.item[data-index="${index}"]`)!
  return { ...geometry, next, indices, item, events }
})

const keysWith = (count: number, index: number, key: string) =>
  Array.from({ length: count }, (_, i) => (i === index ? key : "k" + i))

const toKey = (key: string, id?: string): VirtualListScrollTo => ({
  target: VirtualListScrollTarget.Key({ key }),
  ...(id === undefined ? {} : { id })
})

const span = (start: number, end: number) => Array.from({ length: end - start + 1 }, (_, i) => start + i)

// Models resize delivery depth limits, recording a loop error for skipped targets.
const browserResizeObservers = Effect.acquireRelease(
  Effect.sync(() => {
    const original = Object.getOwnPropertyDescriptor(window, "ResizeObserver")
    const observed = new Map<Element, Set<ResizeObserverCallback>>()
    const pending = new Map<Element, Set<ResizeObserverCallback>>()
    const errors: Array<string> = []
    const depth = (node: Node | null): number => node === null ? 0 : 1 + depth(node.parentNode)
    let scheduled = false
    const deliver = () => {
      scheduled = false
      for (let shallowest = Infinity, deepest = -1;; deepest = shallowest, shallowest = Infinity) {
        const batch = Array.from(pending).filter(([target, callbacks]) => callbacks.size > 0 && depth(target) > deepest)
        if (batch.length === 0) break
        for (const [target, callbacks] of batch) {
          pending.delete(target)
          shallowest = Math.min(shallowest, depth(target))
          for (const callback of callbacks) callback([], undefined as never)
        }
      }
      if (Array.from(pending.values()).some((callbacks) => callbacks.size > 0)) {
        errors.push("ResizeObserver loop completed with undelivered notifications.")
      }
      pending.clear()
    }
    const queue = (target: Element, callback: ResizeObserverCallback) => {
      const callbacks = pending.get(target) ?? new Set()
      pending.set(target, callbacks.add(callback))
      if (!scheduled) {
        scheduled = true
        queueMicrotask(deliver)
      }
    }
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      value: class {
        constructor(readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          const all = observed.get(target) ?? new Set()
          observed.set(target, all.add(this.callback))
          queue(target, this.callback)
        }
        unobserve(target: Element) {
          observed.get(target)?.delete(this.callback)
          pending.get(target)?.delete(this.callback)
        }
        disconnect() {
          for (const callbacks of observed.values()) callbacks.delete(this.callback)
          for (const callbacks of pending.values()) callbacks.delete(this.callback)
        }
      }
    })
    return {
      original,
      errors,
      notify: (target: Element) => {
        for (const callback of observed.get(target) ?? []) queue(target, callback)
        deliver()
      }
    }
  }),
  ({ original }) =>
    Effect.sync(() => {
      if (original === undefined) delete (window as { ResizeObserver?: unknown }).ResizeObserver
      else Object.defineProperty(window, "ResizeObserver", original)
    })
)

/** Holds animation frames. `settle` runs them 16ms apart until none is requested. */
const frames = Effect.acquireRelease(
  Effect.sync(() => {
    const { cancelAnimationFrame, requestAnimationFrame } = window
    const queued = new Map<number, FrameRequestCallback>()
    let last = 0
    let time = performance.now()
    window.requestAnimationFrame = (callback) => {
      queued.set(++last, callback)
      return last
    }
    window.cancelAnimationFrame = (id) => void queued.delete(id)
    const settle = Effect.promise(async () => {
      for (let frame = 0; frame < 300 && queued.size > 0; frame++) {
        const run = Array.from(queued.values())
        queued.clear()
        time = Math.max(time + 16, performance.now())
        for (const callback of run) callback(time)
        // The scroll events of the frame.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    })
    return { settle, cancelAnimationFrame, requestAnimationFrame }
  }),
  ({ cancelAnimationFrame, requestAnimationFrame }) =>
    Effect.sync(() => {
      window.cancelAnimationFrame = cancelAnimationFrame
      window.requestAnimationFrame = requestAnimationFrame
    })
)

describe("VirtualList in a document", { concurrent: false }, () => {
  it.effect("mounts without a ResizeObserver loop error", () =>
    Effect.gen(function*() {
      const { errors } = yield* browserResizeObservers
      for (const page of [false, true]) {
        yield* Effect.scoped(Steps([{}], { page }))
      }
      assert.deepStrictEqual(errors, [])
    }))

  it.effect("rebinds scrollContainer during resize delivery without a ResizeObserver loop error", () =>
    Effect.gen(function*() {
      const { errors, notify } = yield* browserResizeObservers
      const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
      yield* Effect.acquireRelease(
        Effect.sync(() => Object.defineProperty(window, "innerHeight", { configurable: true, value: 100 })),
        () =>
          Effect.sync(() => {
            if (innerHeight === undefined) delete (window as { innerHeight?: unknown }).innerHeight
            else Object.defineProperty(window, "innerHeight", innerHeight)
          })
      )
      const { indices } = yield* Steps([{ scrollContainer: "nearest" }], { ownViewport: true })
      const viewport = document.querySelector(".viewport")!
      const style = document.createElement("style")
      style.textContent = ".viewport { overflow-y: auto !important; }"
      yield* Effect.acquireRelease(
        Effect.sync(() => document.head.append(style)),
        () => Effect.sync(() => style.remove())
      )
      notify(document.querySelector(".list")!)
      yield* tick
      assert.deepStrictEqual(indices(), span(0, 7))
      Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 200 })
      notify(viewport)
      yield* tick
      assert.deepStrictEqual(errors, [])
      assert.deepStrictEqual(indices(), span(0, 12))
    }))

  it.effect("keeps the focused item rendered while the list scrolls away from it", () =>
    Effect.gen(function*() {
      const { indices, item, scrollTo } = yield* Steps([{}])
      const button = item(2).querySelector("button")!
      button.focus()
      yield* tick

      scrollTo(1000)
      yield* tick
      assert.deepStrictEqual(indices(), [...span(1, 3), ...span(47, 57)])
      assert.strictEqual(document.activeElement, button)
      assert.strictEqual(item(47).style.marginBlockStart, "860px")

      button.blur()
      yield* tick
      assert.deepStrictEqual(indices(), span(47, 57))
    }))

  for (const inline of ["ltr", "rtl"] as const) {
    it.effect(`renders the items around the scroll position of a horizontal list (${inline})`, () =>
      Effect.gen(function*() {
        const { indices, scrollTo } = yield* Steps([{ horizontal: true }], {
          inline
        })
        scrollTo(1000)
        yield* tick
        assert.deepStrictEqual(indices(), span(47, 57))
        assert.strictEqual(
          document.querySelector<HTMLElement>(".list")!.style
            .paddingInlineStart,
          "940px"
        )
      }))
  }

  it.effect("lets the keyboard reach the viewport while its content overflows", () =>
    Effect.gen(function*() {
      const { next } = yield* Steps([{}, { count: 2 }])
      const viewport = document.querySelector(".viewport")!
      assert.strictEqual(viewport.getAttribute("tabindex"), "0")
      yield* next
      assert.strictEqual(viewport.getAttribute("tabindex"), "-1")
    }))

  it.effect("moves the focus from a removed item to the next one, the one before, then the viewport", () =>
    Effect.gen(function*() {
      const keys = Array.from({ length: 1000 }, (_, i) => "k" + i)
      const added = [...Array.from({ length: 100 }, (_, i) => "n" + i), ...keys]
      const { item, next, scrollTo } = yield* Steps([
        { keys },
        { keys: added },
        { keys: added.filter((key) => key !== "k1") },
        { keys: ["k0", "k2"] },
        { keys: ["k0"] },
        { keys: [] }
      ])
      const focusedKey = () => document.activeElement?.closest(".item")?.getAttribute("data-key")
      item(1).querySelector("button")!.focus()
      yield* tick
      yield* next
      scrollTo(10000)
      yield* tick
      yield* next
      assert.strictEqual(focusedKey(), "k2")
      yield* next
      yield* next
      assert.strictEqual(focusedKey(), "k0")
      yield* next
      assert.strictEqual(
        document.activeElement,
        document.querySelector(".viewport")
      )
    }))

  it.effect("moves the focus from the last item to the list without a viewport", () =>
    Effect.gen(function*() {
      const { item, next } = yield* Steps([{ count: 1 }, { count: 0 }], {
        ownViewport: true
      })
      item(0).querySelector("button")!.focus()
      yield* tick
      yield* next
      const list = document.querySelector<HTMLElement>(".list")!
      assert.strictEqual(document.activeElement, list)
      list.blur()
      assert.strictEqual(list.getAttribute("tabindex"), null)
    }))

  it.effect("scrolls with the nearest element that scrolls, once it starts to after the list mounts", () =>
    Effect.gen(function*() {
      const { indices, next, scrollTo, scrollTop } = yield* Steps([
        { scrollContainer: "nearest" },
        {
          scrollContainer: "nearest",
          scrollTo: { target: VirtualListScrollTarget.Index({ index: 500 }) }
        }
      ], { ownViewport: true })
      document.querySelector(".viewport")!.setAttribute(
        "style",
        "overflow-y:auto"
      )
      yield* tick
      scrollTo(1000)
      yield* tick
      assert.deepStrictEqual(indices(), span(47, 57))
      yield* next
      assert.strictEqual(scrollTop(), 500 * itemSize)
    }))

  it.effect("scrolls to a request once its items load, after the parent drops it", () =>
    Effect.gen(function*() {
      const { next, scrollTop } = yield* Steps([
        {
          count: 0,
          scrollTo: {
            target: VirtualListScrollTarget.Index({ index: 500 }),
            align: "end"
          }
        },
        {}
      ])
      yield* next
      assert.strictEqual(scrollTop(), 501 * itemSize - 100)
    }))

  it.effect("scrolls to a newer request that replaced the first while the list was empty", () =>
    Effect.gen(function*() {
      const { next, scrollTop } = yield* Steps([
        {
          count: 0,
          scrollTo: { target: VirtualListScrollTarget.Index({ index: 500 }) }
        },
        {
          count: 0,
          scrollTo: { target: VirtualListScrollTarget.Index({ index: 100 }) }
        },
        {}
      ])
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), 100 * itemSize)
    }))

  it.effect("keeps waiting for a key when shrinking the list clamps the scroll position", () =>
    Effect.gen(function*() {
      const { next, relayout, scrollTop } = yield* Steps([
        { scrollTo: { target: VirtualListScrollTarget.End() } },
        { scrollTo: toKey("wanted") },
        { count: 500 },
        { count: 500, keys: keysWith(500, 100, "wanted") }
      ])
      assert.strictEqual(scrollTop(), 1000 * itemSize - 100)
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), 500 * itemSize - 100)
      relayout()
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), 100 * itemSize)
    }))

  it.effect("drops a waiting key when the user scrolls 1px up from a clamped position", () =>
    Effect.gen(function*() {
      const { next, relayout, scrollTo, scrollTop } = yield* Steps([
        { scrollTo: { target: VirtualListScrollTarget.End() } },
        { scrollTo: toKey("wanted") },
        { count: 500 },
        { count: 500, keys: keysWith(500, 100, "wanted") }
      ])
      yield* next
      yield* next
      relayout()
      yield* tick
      assert.strictEqual(scrollTop(), 500 * itemSize - 100)
      scrollTo(500 * itemSize - 101)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), 500 * itemSize - 101)
    }))

  it.effect("scrolls to a key requested again after another request replaced it", () =>
    Effect.gen(function*() {
      const { next, scrollTop } = yield* Steps([
        {},
        { scrollTo: toKey("wanted") },
        { scrollTo: { target: VirtualListScrollTarget.Index({ index: 200 }) } },
        { scrollTo: toKey("wanted") },
        {},
        { keys: keysWith(1000, 100, "wanted") }
      ])
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), 200 * itemSize)
      yield* next
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), 100 * itemSize)
    }))

  it.effect("ignores a key passed again unchanged, and follows it again with a new id", () =>
    Effect.gen(function*() {
      const keys = keysWith(1000, 100, "wanted")
      const { next, scrollTo, scrollTop } = yield* Steps([
        { keys, scrollTo: toKey("wanted") },
        { keys },
        { keys, scrollTo: toKey("wanted") },
        { keys, scrollTo: toKey("wanted", "again") }
      ])
      assert.strictEqual(scrollTop(), 100 * itemSize)
      scrollTo(6000)
      yield* tick
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), 6000)
      yield* next
      assert.strictEqual(scrollTop(), 100 * itemSize)
    }))

  it.effect("comes back to the place inside an item that Scrolled reported, in a list mounted again", () =>
    Effect.gen(function*() {
      const keys = Array.from({ length: 1000 }, (_, i) => "k" + i)
      const tall = { index: 100, size: 300 }
      const place = ({ first, firstOffset }: VirtualListEvents) => [first, firstOffset]
      const left = yield* Effect.scoped(
        Effect.gen(function*() {
          const { events, scrollTo, scrollTop } = yield* Steps([{ keys }], { tall })
          scrollTo(100 * itemSize)
          yield* tick
          scrollTo(scrollTop() + 150)
          document.querySelector(".viewport")!.dispatchEvent(new Event("scrollend"))
          yield* tick
          yield* tick
          return events.at(-1)!
        })
      )
      assert.deepStrictEqual(place(left), [100, 150])

      const { events, item } = yield* Steps([{
        keys,
        scrollTo: {
          target: VirtualListScrollTarget.Key({ key: keys[left.first]!, offset: left.firstOffset })
        }
      }], { tall })
      assert.strictEqual(item(100).getBoundingClientRect().top, -150)
      assert.deepStrictEqual(place(events.at(-1)!), [100, 150])
    }))

  it.effect("keeps the item in view in place when keyed items are added before it", () =>
    Effect.gen(function*() {
      const keys = Array.from({ length: 1000 }, (_, i) => "k" + i)
      const added = (
        count: number
      ) => [...Array.from({ length: count }, (_, i) => "n" + i), ...keys]
      yield* Effect.scoped(
        Effect.gen(function*() {
          const { next, scrollTo, scrollTop } = yield* Steps([
            { keys, scrollTo: toKey("k100") },
            { count: 1010, keys: added(10), scrollTo: toKey("k100") },
            { count: 1020, keys: added(20), scrollTo: toKey("k100") }
          ])
          assert.strictEqual(scrollTop(), 100 * itemSize)
          yield* next
          assert.strictEqual(scrollTop(), 110 * itemSize)

          scrollTo(4000)
          yield* tick
          yield* next
          assert.strictEqual(scrollTop(), 4200)
        })
      )

      const withHeader = yield* Steps([
        { keys },
        { keys: added(10) }
      ], { listTop: 40 })
      yield* withHeader.next
      assert.strictEqual(withHeader.scrollTop(), 10 * itemSize)
    }))

  it.effect("preserves page position above the list and anchors by key within it", () =>
    Effect.gen(function*() {
      const keys = Array.from({ length: 200 }, (_, i) => "k" + i)
      const reversed = [...keys].reverse()
      const prepended = [
        ...Array.from({ length: 50 }, (_, i) => "n" + i),
        ...reversed
      ]
      const { indices, next, scrollTo, scrollTop } = yield* Steps([
        { keys },
        { keys: reversed },
        { keys: prepended },
        { keys: [...prepended].reverse() }
      ], { page: true, listTop: 2 })
      yield* next
      assert.strictEqual(scrollTop(), 0)
      assert.strictEqual(indices()[0], 0)

      scrollTo(2)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), 2 + 50 * itemSize)

      scrollTo(2)
      yield* tick
      scrollTo(0)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), 0)
      assert.strictEqual(indices()[0], 0)
    }))

  it.effect("reports a list that grows without a scroll once with trackScroll, and not without it", () =>
    Effect.gen(function*() {
      const tracked = yield* Steps([{ trackScroll: true }, {
        trackScroll: true,
        count: 1001
      }])
      tracked.events.length = 0
      yield* tracked.next
      assert.deepStrictEqual(tracked.events.map((event) => event.length), [
        1001 * itemSize
      ])

      const quiet = yield* Steps([{}, { count: 1001 }])
      quiet.events.length = 0
      yield* quiet.next
      assert.deepStrictEqual(quiet.events, [])
    }))

  it.effect("follows the end as the list grows until the user scrolls away from it", () =>
    Effect.gen(function*() {
      const { next, scrollTo, scrollTop } = yield* Steps([
        { followEnd: true },
        { followEnd: true, count: 1010 },
        { followEnd: true, count: 1020 }
      ])
      scrollTo(1000 * itemSize - 100)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), 1010 * itemSize - 100)

      scrollTo(4000)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), 4000)
    }))

  it.effect("stays a little above the end through other updates until the end moves", () =>
    Effect.gen(function*() {
      const followEnd = { threshold: 10 }
      const { next, scrollTo, scrollTop } = yield* Steps([{ followEnd }, { followEnd, count: 1010 }])
      const end = (count: number) => count * itemSize - 100
      scrollTo(end(1000))
      yield* tick
      scrollTo(end(1000) - 5)
      yield* tick
      // Simulate ScrollArea updating its shared viewport on scroll.
      document.querySelector<HTMLElement>(".viewport")!.style.setProperty("--overflow-end", "5px")
      yield* tick
      assert.strictEqual(scrollTop(), end(1000) - 5)
      yield* next
      assert.strictEqual(scrollTop(), end(1010))
    }))

  it.effect("follows an end that comes within the threshold and moves away in steps under a pixel", () =>
    Effect.gen(function*() {
      const { scrollTo, scrollTop, setTrailing } = yield* Steps([{ followEnd: { threshold: 10 } }], { page: true })
      const original = Element.prototype.getBoundingClientRect
      let extra = 0
      Element.prototype.getBoundingClientRect = function(this: Element) {
        const box = original.call(this)
        return this.classList.contains("list") ? rect(box.top, box.height + extra) : box
      }
      yield* Effect.addFinalizer(() => Effect.sync(() => void (Element.prototype.getBoundingClientRect = original)))
      const end = 1000 * itemSize - window.innerHeight
      scrollTo(end - 20)
      yield* tick
      for (const by of [-10, 0.25, 0.25, 0.25]) {
        extra += by
        setTrailing(extra)
        window.dispatchEvent(new Event("resize"))
        yield* tick
      }
      assert.strictEqual(scrollTop(), end - 9.25)
    }))

  it.effect("keeps the page offset when a list that follows its end is revealed after a scroll while hidden", () =>
    Effect.gen(function*() {
      const { hide, relayout, scrollTop } = yield* Steps([{ followEnd: true }], { page: true })
      hide(true)
      relayout()
      yield* tick
      hide(false)
      window.dispatchEvent(new Event("resize"))
      yield* tick
      assert.strictEqual(scrollTop(), 0)
    }))

  it.effect("uses the viewport scroll limit for atEnd, footer growth, followEnd and End()", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const limit = (trailing: number) => 1000 * itemSize + trailing - 100
      const { events, next, scrollTo, scrollTop, setTrailing } = yield* Steps([
        {},
        { followEnd: true },
        { scrollTo: { target: VirtualListScrollTarget.End() } }
      ], { trailing: 48, footer: true })
      const atEnd = () => events.at(-1)?.atEnd
      const growFooter = (trailing: number) => {
        setTrailing(trailing)
        notify(document.querySelector(".footer")!)
      }

      // Last row flush with the bottom, trailing footer out of view.
      scrollTo(limit(48) - 48)
      yield* tick
      assert.strictEqual(atEnd(), false)

      scrollTo(limit(48))
      yield* tick
      assert.strictEqual(atEnd(), true)
      growFooter(108)
      yield* tick
      assert.strictEqual(scrollTop(), limit(48))
      assert.strictEqual(atEnd(), false)

      yield* next
      scrollTo(limit(108))
      yield* tick
      growFooter(168)
      yield* tick
      assert.strictEqual(scrollTop(), limit(168))
      assert.strictEqual(atEnd(), true)

      scrollTo(0)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), limit(168))
      assert.strictEqual(atEnd(), true)
    }))

  it.effect("reports the item the viewport starts in while it follows the end past a footer", () =>
    Effect.gen(function*() {
      const { events, scrollTo } = yield* Steps([{ followEnd: true }], { trailing: 48, footer: true })
      scrollTo(1000 * itemSize + 48 - 100)
      yield* tick
      const { atEnd, first, firstOffset } = events.at(-1)!
      assert.deepStrictEqual([first, firstOffset, atEnd], [997, 8, true])
    }))

  it.effect("follows the end of a list that starts shorter than a viewport with space after it", () =>
    Effect.gen(function*() {
      const props = { contentAlignment: "end", followEnd: true } as const
      const { next, scrollTo, scrollTop } = yield* Steps([
        { ...props, count: 3 },
        { ...props, count: 4 },
        { ...props, count: 9 }
      ], { trailing: 48 })
      // The fill keeps the list as tall as the viewport until it overflows.
      scrollTo(48)
      yield* tick
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), 9 * itemSize + 48 - 100)
    }))

  it.effect("leaves the page scrolled past the end of a list that follows its end as it grows", () =>
    Effect.gen(function*() {
      const props = { followEnd: true } as const
      const { next, scrollTo, scrollTop } = yield* Steps([
        props,
        { ...props, count: 1001 }
      ], { page: true, trailing: 500 })
      const bottom = 1000 * itemSize + 500 - window.innerHeight
      scrollTo(bottom)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), bottom)
    }))

  it.effect("glides to the end of a list that keeps growing with a smooth followEnd until anything else moves it", () =>
    Effect.gen(function*() {
      const followEnd = { behavior: "smooth" } as const
      const end = (count: number) => count * itemSize - 100
      const viewport = () => document.querySelector<HTMLElement>(".viewport")!
      const { next, scrollTo, scrollTop } = yield* Steps([
        { followEnd },
        { followEnd, count: 1002 },
        { followEnd, count: 1004 },
        { followEnd, count: 1006 },
        { followEnd, count: 1008 },
        { followEnd, count: 1010 },
        { followEnd, count: 1012 },
        { followEnd, count: 1014 },
        { followEnd, count: 1016 },
        {
          followEnd,
          count: 1016,
          scrollTo: { target: VirtualListScrollTarget.Offset({ offset: 4000 }) }
        },
        { followEnd, count: 1018 },
        { count: 1018 }
      ])
      const { settle } = yield* frames
      scrollTo(end(1000))
      yield* tick

      yield* next
      assert.isBelow(scrollTop(), end(1002))
      yield* next
      assert.isBelow(scrollTop(), end(1004))
      yield* settle
      assert.strictEqual(scrollTop(), end(1004))

      // A script scroll in an earlier frame callback, before its scroll event.
      window.requestAnimationFrame(() => viewport().scrollTo({ top: 4000 }))
      yield* next
      yield* settle
      assert.strictEqual(scrollTop(), 4000)

      // A scroll mid-glide that a layout sync sees before its scroll event.
      scrollTo(end(1006))
      yield* tick
      yield* next
      document.querySelector(".list")!.append(document.createComment(""))
      viewport().scrollTo({ top: 4000 })
      yield* tick
      yield* next
      yield* settle
      assert.strictEqual(scrollTop(), 4000)

      // A wheel stops the glide where it is, and the next growth doesn't follow.
      scrollTo(end(1010))
      yield* tick
      yield* next
      const wheeled = scrollTop()
      viewport().dispatchEvent(new Event("wheel"))
      yield* next
      assert.strictEqual(scrollTop(), wheeled)

      // Back at the end it follows again, until a request or the props take over.
      scrollTo(end(1014))
      yield* tick
      yield* next
      yield* next
      yield* settle
      assert.strictEqual(scrollTop(), 4000)
      scrollTo(end(1016))
      yield* tick
      yield* next
      const unfollowed = scrollTop()
      yield* next
      yield* settle
      assert.isBelow(unfollowed, end(1018))
      assert.strictEqual(scrollTop(), unfollowed)
    }))

  it.effect("keeps a scroll that a layout sync sees before its scroll event, and a request made after it", () =>
    Effect.gen(function*() {
      const send = { target: VirtualListScrollTarget.End(), id: "send" }
      const again = { target: VirtualListScrollTarget.End(), id: "again" }
      const end = (count: number) => count * itemSize - 100
      const viewport = () => document.querySelector<HTMLElement>(".viewport")!
      const { next, scrollTop } = yield* Steps([
        { scrollTo: send },
        { scrollTo: send, count: 1002 },
        { scrollTo: again, count: 1002 },
        { scrollTo: again, count: 1004 }
      ])
      viewport().scrollTo({ top: 4000 })
      document.querySelector(".list")!.append(document.createComment(""))
      yield* next
      assert.strictEqual(scrollTop(), 4000)

      // The new request must survive the pending scroll event.
      viewport().scrollTo({ top: end(1002) })
      yield* next
      yield* next
      assert.strictEqual(scrollTop(), end(1004))
    }))

  it.effect("applies a request made while the viewport is hidden once it shows, and holds it through another hide and growth", () =>
    Effect.gen(function*() {
      const scrollTo = { target: VirtualListScrollTarget.End() }
      const { hide, next, scrollTop } = yield* Steps([
        {},
        { scrollTo },
        { scrollTo, count: 1002 }
      ])
      const end = (count: number) => count * itemSize - 100
      const sync = Effect.gen(function*() {
        document.querySelector(".list")!.append(document.createComment(""))
        yield* tick
      })
      // Hide before the scroll event fires.
      document.querySelector<HTMLElement>(".viewport")!.scrollTo({ top: 4000 })
      hide(true)
      yield* next
      hide(false)
      yield* sync
      assert.strictEqual(scrollTop(), end(1000))

      hide(true)
      yield* sync
      hide(false)
      yield* next
      assert.strictEqual(scrollTop(), end(1002))
    }))

  it.effect("holds a request at a fractional end through a clamping shrink, until a scroll of 0.5px", () =>
    Effect.gen(function*() {
      const scrollTo = { target: VirtualListScrollTarget.End() }
      // The end is 0.5px short of the whole-pixel scroll range.
      const listTop = 0.5
      const { next, relayout, scrollTop } = yield* Steps([
        { scrollTo },
        { scrollTo, count: 990 },
        { scrollTo, count: 995 },
        { scrollTo, count: 990 },
        { scrollTo, count: 995 }
      ], { listTop })
      const end = (count: number) => listTop + count * itemSize - 100
      const list = document.querySelector(".list")!

      // Deliver the scroll event caused by clamping.
      yield* next
      relayout()
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), end(995))

      // Scroll after sync records the clamp, before either scroll event.
      yield* next
      document.querySelector<HTMLElement>(".viewport")!.scrollTo({
        top: end(990) - 0.5
      })
      list.append(document.createComment(""))
      yield* next
      assert.strictEqual(scrollTop(), end(990) - 0.5)
    }))

  it.effect("jumps to the end when placed, after a dataset change, with reduced motion and on a plain request, and glides on a smooth one", () =>
    Effect.gen(function*() {
      const followEnd = { behavior: "smooth" } as const
      const smooth: VirtualListScrollTo = {
        target: VirtualListScrollTarget.End(),
        behavior: "smooth"
      }
      const dataset = "other"
      const end = (count: number) => count * itemSize - 100
      const reduced = { matches: false }
      const { matchMedia } = window
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          window.matchMedia = () => reduced as MediaQueryList
        }),
        () => Effect.sync(() => (window.matchMedia = matchMedia))
      )
      const { settle } = yield* frames
      const { next, scrollTo, scrollTop } = yield* Steps([
        // Render rows above the end so an unintended glide is observable.
        { followEnd, scrollTo: smooth, overscan: 10 },
        { followEnd, scrollTo: smooth, count: 1004, dataset },
        { followEnd, scrollTo: smooth, count: 1008, dataset },
        {
          followEnd,
          scrollTo: { target: VirtualListScrollTarget.End(), id: "plain" },
          count: 1008,
          dataset
        },
        { scrollTo: { ...smooth, id: "send" }, count: 1008, dataset }
      ])
      assert.strictEqual(scrollTop(), end(1000))
      yield* next
      assert.strictEqual(scrollTop(), end(1004))

      reduced.matches = true
      yield* next
      assert.strictEqual(scrollTop(), end(1008))

      reduced.matches = false
      scrollTo(0)
      yield* tick
      yield* next
      assert.strictEqual(scrollTop(), end(1008))

      scrollTo(0)
      yield* tick
      yield* next
      assert.isAbove(scrollTop(), 0)
      assert.isBelow(scrollTop(), end(1008))
      yield* settle
      assert.strictEqual(scrollTop(), end(1008))
    }))

  it.effect("keeps the first visible row in place as an offscreen row grows under whole-pixel scroll rounding", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      // +4px rounds each shift up to 1px; +2px stays under 0.5px and is skipped.
      for (const grow of [4, 2]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const tall = { index: 15, size: itemSize }
          const { events, item, scrollTo, scrollTop } = yield* Steps([
            {
              count: 16,
              followEnd: { threshold: 48 },
              scrollTo: { target: VirtualListScrollTarget.End() }
            }
          ], { roundScroll: true, tall })
          scrollTo(160)
          yield* tick
          const initialTop = item(8).getBoundingClientRect().top
          for (let frame = 0; frame < 5; frame++) {
            tall.size += grow
            notify(item(15))
            yield* tick
            assert.closeTo(item(8).getBoundingClientRect().top, initialTop, 1)
          }
          assert.strictEqual(events.at(-1)?.atEnd, false)
          if (grow === 2) return

          scrollTo(scrollTop() - 20)
          yield* tick
          const movedTop = item(7).getBoundingClientRect().top
          tall.size += 4
          notify(item(15))
          yield* tick
          assert.closeTo(item(7).getBoundingClientRect().top, movedTop, 1)

          const viewport = document.querySelector<HTMLElement>(".viewport")!
          scrollTo(viewport.scrollHeight - viewport.clientHeight - 20)
          yield* tick
          tall.size += 40
          notify(item(15))
          yield* tick
          assert.closeTo(scrollTop(), viewport.scrollHeight - viewport.clientHeight, 1)
          assert.strictEqual(events.at(-1)?.atEnd, true)
        }))
      }
    }))

  it.effect("keeps the first visible item when scrolling into a gap before a resize is measured", () =>
    Effect.gen(function*() {
      const tall = { index: 1, size: 12 }
      const props = { count: 40, itemSize: 12 }
      const steps: Array<Partial<VirtualListProps>> = [props]
      const { events, item, next, scrollTo } = yield* Steps(steps, { gap: 8, tall })
      tall.size = 212
      scrollTo(296)
      yield* tick
      const { first, firstOffset } = events.at(-1)!
      assert.deepStrictEqual([first, firstOffset], [5, -4])
      assert.strictEqual(item(5).getBoundingClientRect().top, 4)

      scrollTo(0)
      yield* tick
      steps.push({
        ...props,
        scrollTo: { target: VirtualListScrollTarget.Index({ index: first, offset: firstOffset }) }
      })
      yield* next
      assert.strictEqual(item(5).getBoundingClientRect().top, 4)
    }))

  it.effect("recaptures the anchor when the anchored row shrinks above the viewport", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const tall = { index: 5, size: 100 }
      const { item, scrollTo } = yield* Steps([{ count: 20, followEnd: { threshold: 48 } }], { tall })
      scrollTo(5 * itemSize + 40)
      yield* tick
      tall.size = 20
      notify(item(5))
      yield* tick
      const visibleTop = item(7).getBoundingClientRect().top
      tall.size = 30
      notify(item(5))
      yield* tick
      assert.closeTo(item(7).getBoundingClientRect().top, visibleTop, 1)
    }))

  it.effect("keeps repeated sub-0.5px scrolls when a layout sync runs before each scroll event", () =>
    Effect.gen(function*() {
      const { scrollTo, scrollTop } = yield* Steps([{}])
      scrollTo(100)
      yield* tick
      const viewport = document.querySelector<HTMLElement>(".viewport")!
      const list = document.querySelector(".list")!
      for (const offset of [100 + 1 / 3, 100 + 2 / 3]) {
        viewport.scrollTo({ top: offset })
        list.append(document.createComment(""))
        yield* tick
      }
      assert.closeTo(scrollTop(), 100 + 2 / 3, 0.01)
    }))

  it.effect("keeps following the end across delayed follow events and clamps in either callback order", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const limit = (trailing: number) => 1000 * itemSize + trailing - 100
      for (const order of ["resize", "scroll"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { events, next, relayout, scrollTo, scrollTop, setTrailing } = yield* Steps([
            { followEnd: { threshold: 48 } },
            {
              followEnd: { threshold: 48 },
              scrollTo: { target: VirtualListScrollTarget.Index({ index: 500 }) }
            }
          ], { trailing: 48, footer: true })
          const footer = document.querySelector(".footer")!
          const viewport = document.querySelector<HTMLElement>(".viewport")!
          scrollTo(limit(48))
          yield* tick
          events.length = 0

          if (order === "resize") {
            setTrailing(68)
            notify(footer)
            setTrailing(268)
            yield* tick
            notify(footer)
            yield* tick
            assert.strictEqual(scrollTop(), limit(268))
            assert.deepStrictEqual(events.filter((event) => !event.atEnd), [])
            setTrailing(48)
            scrollTo(limit(48))
            yield* tick
            events.length = 0
          }

          setTrailing(8)
          scrollTop()
          setTrailing(208)
          if (order === "scroll") {
            relayout()
            notify(footer)
          } else {
            notify(footer)
            relayout()
          }
          yield* tick
          assert.strictEqual(scrollTop(), limit(208))
          assert.deepStrictEqual(events.filter((event) => !event.atEnd), [])

          if (order === "scroll") return
          yield* next
          assert.strictEqual(scrollTop(), 500 * itemSize)
          viewport.dispatchEvent(new Event("pointerdown"))
          setTrailing(268)
          notify(footer)
          yield* tick
          assert.strictEqual(scrollTop(), 500 * itemSize)
        }))
      }
    }))

  it.effect("disengages on user scroll during growth and rechecks deferred growth when a gesture ends", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const limit = (trailing: number) => 1000 * itemSize + trailing - 100
      const waitIdle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 150)))
      for (const nativeScrollEnd of [true, false]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const descriptor = Object.getOwnPropertyDescriptor(window, "onscrollend")
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              if (nativeScrollEnd) {
                Object.defineProperty(window, "onscrollend", { configurable: true, value: null })
              } else {
                delete (window as { onscrollend?: unknown }).onscrollend
              }
            }),
            () =>
              Effect.sync(() => {
                if (descriptor === undefined) delete (window as { onscrollend?: unknown }).onscrollend
                else Object.defineProperty(window, "onscrollend", descriptor)
              })
          )
          const { events, relayout, scrollTo, scrollTop, setTrailing } = yield* Steps(
            [{ followEnd: { threshold: 48 } }],
            { trailing: 48, footer: true }
          )
          const footer = document.querySelector(".footer")!
          const viewport = document.querySelector<HTMLElement>(".viewport")!
          const finish = Effect.gen(function*() {
            if (nativeScrollEnd) viewport.dispatchEvent(new Event("scrollend"))
            else yield* waitIdle
            yield* tick
          })

          scrollTo(limit(48))
          yield* tick
          viewport.dispatchEvent(new Event("wheel"))
          scrollTo(limit(48) - 20)
          yield* finish
          assert.strictEqual(scrollTop(), limit(48) - 20)

          scrollTo(limit(48))
          yield* tick
          viewport.dispatchEvent(new Event("wheel"))
          scrollTo(limit(48) - 20)
          setTrailing(68)
          notify(footer)
          assert.strictEqual(scrollTop(), limit(48) - 20)
          yield* finish
          assert.strictEqual(scrollTop(), limit(68))

          viewport.dispatchEvent(new Event("wheel"))
          setTrailing(108)
          viewport.scrollTop = limit(68) - 20
          if (nativeScrollEnd) {
            relayout()
            notify(footer)
          } else {
            notify(footer)
            relayout()
          }
          yield* tick
          assert.strictEqual(scrollTop(), limit(68) - 20)
          assert.strictEqual(events.at(-1)?.atEnd, false)

          if (!nativeScrollEnd) return
          scrollTo(limit(108))
          yield* finish
          viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }))
          setTrailing(148)
          viewport.scrollTop = limit(108) - 20
          notify(footer)
          relayout()
          yield* tick
          assert.strictEqual(scrollTop(), limit(108) - 20)
          assert.strictEqual(events.at(-1)?.atEnd, false)
        }))
      }
    }))

  it.effect("moves the visible rows only by the scroll when a row above resizes in the same frame", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      for (const order of ["scroll", "resize"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const tall = { index: 18, size: 20 }
          const { item, relayout, scrollTo } = yield* Steps([{ count: 100 }], { tall })
          const viewport = document.querySelector<HTMLElement>(".viewport")!
          scrollTo(400)
          yield* tick
          yield* tick
          assert.strictEqual(item(20).getBoundingClientRect().top, 0)

          const deliver = () => {
            if (order === "scroll") {
              relayout()
              notify(item(18))
            } else {
              notify(item(18))
              relayout()
            }
          }

          tall.size = 220
          viewport.scrollTop -= 10
          deliver()
          yield* tick
          assert.closeTo(item(20).getBoundingClientRect().top, 10, 0.01)

          tall.size = 20
          viewport.scrollTop += 10
          deliver()
          yield* tick
          assert.closeTo(item(20).getBoundingClientRect().top, 0, 0.01)
        }))
      }
    }))

  it.effect("moves absolute rows only by the scroll when a row above grows in the same frame", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const tall = { index: 18, size: 20 }
      const { item, relayout, scrollTo, scrollTop } = yield* Steps([{ count: 100, layout: "absolute" }], { tall })
      const topOf = (index: number) =>
        Number(/translateY\((-?[\d.]+)px\)/.exec(item(index).style.transform)![1]) - scrollTop()
      scrollTo(400)
      yield* tick
      yield* tick
      assert.strictEqual(topOf(20), 0)

      tall.size = 220
      scrollTo(390)
      notify(item(18))
      yield* tick
      yield* tick
      relayout()
      yield* tick
      assert.closeTo(topOf(20), 10, 0.01)
    }))

  it.effect("doesn't correct growth twice when the browser anchors to content after the list", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      for (const order of ["scroll", "resize"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const tall = { index: 73, size: 20 }
          const { item, relayout, scrollTo, scrollTop } = yield* Steps([{ count: 100 }], {
            page: true,
            trailing: 300,
            tall
          })
          scrollTo(1500)
          yield* tick
          yield* tick
          const before = item(80).getBoundingClientRect().top

          tall.size = 220
          document.documentElement.scrollTop = scrollTop() + 200
          if (order === "scroll") relayout()
          notify(item(73))
          if (order === "resize") relayout()
          yield* tick
          assert.closeTo(item(80).getBoundingClientRect().top, before, 0.01)
        }))
      }
    }))

  it.effect("keeps the visible row in place when a row above shrinks and clamps the scroll", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      for (const order of ["resize", "scroll"] as const) {
        for (const followEnd of [{ threshold: 10 }, undefined] as const) {
          yield* Effect.scoped(Effect.gen(function*() {
            const tall = { index: 30, size: 220 }
            const { events, item, next, relayout, scrollTo } = yield* Steps([
              { count: 40, followEnd },
              { count: 45, followEnd }
            ], { tall })
            const viewport = document.querySelector<HTMLElement>(".viewport")!
            const limit = () => viewport.scrollHeight - viewport.clientHeight
            scrollTo(limit())
            yield* tick
            scrollTo(limit() - 40)
            yield* tick
            assert.strictEqual(item(34).getBoundingClientRect().top, 20)
            assert.strictEqual(events.at(-1)?.atEnd, false)
            events.length = 0

            tall.size = 20
            if (order === "scroll") {
              relayout()
              notify(item(30))
            } else {
              notify(item(30))
              relayout()
            }
            yield* tick

            assert.strictEqual(item(34).getBoundingClientRect().top, 20)
            assert.deepStrictEqual(events.filter((event) => event.atEnd), [])

            yield* next
            assert.strictEqual(item(34).getBoundingClientRect().top, 20)
            assert.deepStrictEqual(events.filter((event) => event.atEnd), [])
          }))
        }
      }
    }))

  it.effect("keeps a small scroll up that lands near the end of content shrinking below it", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const limit = (trailing: number) => 1000 * itemSize + trailing - 100
      for (const order of ["resize", "scroll"] as const) {
        for (const start of [limit(8), limit(48)]) {
          yield* Effect.scoped(Effect.gen(function*() {
            const { events, relayout, scrollTo, scrollTop, setTrailing } = yield* Steps(
              [{ followEnd: { threshold: 0 } }],
              { trailing: 48, footer: true }
            )
            const footer = document.querySelector(".footer")!
            const viewport = document.querySelector<HTMLElement>(".viewport")!
            scrollTo(limit(48))
            yield* tick
            scrollTo(start)
            yield* tick

            viewport.dispatchEvent(new Event("wheel"))
            setTrailing(8)
            viewport.scrollTop = limit(8) - 1.5
            if (order === "scroll") {
              relayout()
              notify(footer)
            } else {
              notify(footer)
              relayout()
            }
            yield* tick
            assert.strictEqual(scrollTop(), limit(8) - 1.5)
            assert.strictEqual(events.at(-1)?.atEnd, false)

            setTrailing(208)
            notify(footer)
            yield* tick
            assert.strictEqual(scrollTop(), limit(8) - 1.5)
          }))
        }
      }
    }))

  it.effect("keeps following the end when a clamp and growth below it land during scroll input", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      // Fractional ends fall short of the whole-pixel scroll range.
      for (const [before, after] of [[0, 40], [0, 40.5], [0.5, 40]] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const tall = { index: 33, size: 220 }
          const { events, item, scrollTo, scrollTop, setTrailing } = yield* Steps(
            [{ count: 40, followEnd: { threshold: 10 } }],
            { tall, trailing: before }
          )
          const viewport = document.querySelector<HTMLElement>(".viewport")!
          scrollTo(viewport.scrollHeight)
          yield* tick
          viewport.dispatchEvent(new Event("wheel"))
          tall.size = 20
          setTrailing(after)
          notify(item(33))
          yield* tick
          assert.strictEqual(scrollTop(), 40 * itemSize - 100 + after)
          assert.strictEqual(events.at(-1)?.atEnd, true)
        }))
      }
    }))

  /** A user 300px above the end of 40 items, item 37 of them 420px tall. */
  const scrolledAway = Effect.fnUntraced(function*(behavior: "instant" | "smooth" = "instant") {
    const { notify } = yield* browserResizeObservers
    const tall = { index: 37, size: 420 }
    const steps = yield* Steps([
      { count: 40, overscan: 40, followEnd: { threshold: 10, behavior } },
      {
        count: 40,
        overscan: 40,
        followEnd: { threshold: 10, behavior },
        scrollTo: { target: VirtualListScrollTarget.End() }
      }
    ], { tall })
    const viewport = document.querySelector<HTMLElement>(".viewport")!
    const limit = () => viewport.scrollHeight - viewport.clientHeight
    const resize = Effect.fnUntraced(function*(size: number) {
      tall.size = size
      steps.relayout()
      notify(steps.item(37))
      yield* tick
    })
    steps.scrollTo(limit())
    yield* tick
    const away = Effect.gen(function*() {
      steps.scrollTo(limit() - 300)
      yield* tick
    })
    return { ...steps, viewport, limit, resize, away, notify, tall, atEnd: () => steps.events.at(-1)?.atEnd }
  })

  it.effect("doesn't follow the end or report atEnd when shrinking content brings it to a user who scrolled away", () =>
    Effect.gen(function*() {
      const { atEnd, away, limit, next, resize, scrollTop } = yield* scrolledAway()
      yield* away
      yield* resize(20)
      assert.strictEqual(scrollTop(), limit())
      assert.strictEqual(atEnd(), false)
      const kept = scrollTop()
      yield* resize(420)
      assert.strictEqual(scrollTop(), kept)
      assert.strictEqual(atEnd(), false)

      yield* resize(20)
      yield* next
      assert.strictEqual(atEnd(), true)
      yield* resize(420)
      assert.strictEqual(scrollTop(), limit())
    }))

  it.effect("follows the end again once a user it was brought to scrolls to it", () =>
    Effect.gen(function*() {
      const { settle } = yield* frames
      const { atEnd, away, limit, resize, scrollTo, scrollTop } = yield* scrolledAway()
      yield* away
      yield* resize(20)
      yield* resize(220)
      yield* settle
      scrollTo(limit())
      yield* tick
      assert.strictEqual(atEnd(), true)
      yield* resize(420)
      assert.strictEqual(scrollTop(), limit())
    }))

  it.effect("follows the end a growing viewport reaches, also after rows shrank and regrew", () =>
    Effect.gen(function*() {
      for (const short of [false, true]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { atEnd, away, limit, notify, relayout, resize, scrollTop, setHeight, viewport } = yield* scrolledAway()
          yield* away
          if (short) {
            yield* resize(20)
            yield* resize(420)
          }
          setHeight(600)
          relayout()
          notify(viewport)
          yield* tick
          assert.strictEqual(scrollTop(), limit())
          assert.strictEqual(atEnd(), true)
          yield* resize(620)
          assert.strictEqual(scrollTop(), limit())
        }))
      }
    }))

  it.effect("follows the end a viewport reaches by growing in steps", () =>
    Effect.gen(function*() {
      const { atEnd, away, limit, notify, relayout, resize, scrollTop, setHeight, viewport } = yield* scrolledAway()
      yield* away
      yield* resize(20)
      yield* resize(120)
      for (const height of [195, 250]) {
        setHeight(height)
        relayout()
        notify(viewport)
        yield* tick
      }
      assert.strictEqual(atEnd(), true)
      yield* resize(420)
      assert.strictEqual(scrollTop(), limit())
    }))

  it.effect("doesn't follow the end when content shrinks far more than the viewport grows", () =>
    Effect.gen(function*() {
      const { atEnd, away, limit, relayout, resize, scrollTop, setHeight } = yield* scrolledAway()
      yield* away
      setHeight(150)
      yield* resize(140)
      relayout()
      yield* tick
      assert.strictEqual(scrollTop(), limit())
      assert.strictEqual(atEnd(), false)
      const kept = scrollTop()
      yield* resize(420)
      assert.strictEqual(scrollTop(), kept)
    }))

  it.effect("doesn't take hiding a scrolled list for shrinking content", () =>
    Effect.gen(function*() {
      const { atEnd, away, hide, limit, relayout, resize, scrollTop } = yield* scrolledAway()
      yield* away
      const kept = scrollTop()
      hide(true)
      relayout()
      yield* tick
      hide(false)
      relayout()
      yield* tick
      assert.strictEqual(scrollTop(), kept)
      // The end comes within the threshold without a clamp.
      yield* resize(125)
      assert.strictEqual(limit() - scrollTop(), 5)
      assert.strictEqual(atEnd(), true)
    }))

  it.effect("keeps following the end through a clamp in the middle of a glide", () =>
    Effect.gen(function*() {
      const { settle } = yield* frames
      // The glide's next step sees the clamp before the resize is reported, or after.
      for (const first of ["step", "resize"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { atEnd, limit, resize, scrollTop, tall } = yield* scrolledAway("smooth")
          yield* settle
          yield* resize(620)
          if (first === "step") {
            tall.size = 20
            yield* settle
          }
          yield* resize(20)
          yield* settle
          assert.strictEqual(scrollTop(), limit())
          yield* resize(420)
          yield* settle
          assert.strictEqual(scrollTop(), limit())
          assert.strictEqual(atEnd(), true)
        }))
      }
    }))

  it.effect("keeps the visible row in place when a clamp rounds the end away within the threshold", () =>
    Effect.gen(function*() {
      const { notify } = yield* browserResizeObservers
      const tall = { index: 30, size: 220 }
      const { item, relayout, scrollTo, setTrailing } = yield* Steps(
        [{ count: 40, overscan: 40, followEnd: { threshold: 48 } }],
        { tall }
      )
      const viewport = document.querySelector<HTMLElement>(".viewport")!
      scrollTo(viewport.scrollHeight)
      yield* tick
      scrollTo(viewport.scrollTop - 40)
      yield* tick
      assert.strictEqual(item(34).getBoundingClientRect().top, 20)

      tall.size = 20
      setTrailing(0.5)
      notify(item(30))
      yield* tick
      relayout()
      yield* tick
      assert.strictEqual(item(34).getBoundingClientRect().top, 20)
    }))
})
