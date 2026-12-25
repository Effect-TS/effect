// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { UiSchema, type View } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Tooltip } from "effect/ui/kit"
import { byId, click, container, holdExits, mouse, popovers, press, retarget, tick } from "./utils/document.ts"

const rects = new Map<
  string,
  { x: number; y: number; width: number; height: number }
>()
const layouts = new Map<string, { width: number; height: number }>()
const content = { width: 200, height: 100 }
let heightFor: ((node: Element) => number) | null = null

const resizeObservers = new Set<FakeResizeObserver>()
let deliveries = 0

class FakeResizeObserver {
  readonly observed = new Set<Element>()
  readonly bordered = new Set<Element>()
  readonly pending = new Set<Element>()
  timer: ReturnType<typeof setTimeout> | undefined
  constructor(
    readonly callback: (
      entries: Array<{ target: Element }>,
      observer: FakeResizeObserver
    ) => void
  ) {
    resizeObservers.add(this)
  }
  observe(target: Element, options?: { readonly box?: string }) {
    this.observed.add(target)
    if (options?.box === "border-box") this.bordered.add(target)
    this.queue(target)
  }
  unobserve(target: Element) {
    this.observed.delete(target)
    this.pending.delete(target)
  }
  disconnect() {
    this.observed.clear()
    this.pending.clear()
    clearTimeout(this.timer)
    resizeObservers.delete(this)
  }
  queue(target: Element) {
    if (!this.observed.has(target)) return
    this.pending.add(target)
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      const targets = [...this.observed].filter((element) => this.pending.has(element))
      this.pending.clear()
      if (targets.length === 0) return
      deliveries++
      this.callback(targets.map((target) => ({ target })), this)
    }, 0)
  }
}

const resize = (target: Element, borderOnly = false) => {
  for (const observer of resizeObservers) {
    if (!borderOnly || observer.bordered.has(target)) observer.queue(target)
  }
}

const geometry = Effect.acquireRelease(
  Effect.sync(() => {
    const element = window.Element.prototype as any
    const html = window.HTMLElement.prototype as any
    const root = document.documentElement as any
    const saved = {
      rect: element.getBoundingClientRect,
      offsetWidth: Object.getOwnPropertyDescriptor(html, "offsetWidth"),
      offsetHeight: Object.getOwnPropertyDescriptor(html, "offsetHeight"),
      clientWidth: Object.getOwnPropertyDescriptor(html, "clientWidth"),
      clientHeight: Object.getOwnPropertyDescriptor(html, "clientHeight"),
      ResizeObserver: (window as any).ResizeObserver
    }
    ;(window as any).ResizeObserver = FakeResizeObserver
    element.getBoundingClientRect = function(this: Element) {
      const { height, width, x, y } = rects.get(this.id) ??
        { x: 0, y: 0, ...size(this) }
      return {
        x,
        y,
        width,
        height,
        left: x,
        top: y,
        right: x + width,
        bottom: y + height
      }
    }
    const size = (node: Element) => {
      const style = (node as HTMLElement).style
      const padding = (side: string) => parseFloat(style.getPropertyValue("padding-" + side)) || 0
      if (node.id === "positioner") {
        return {
          width: content.width + padding("left") + padding("right"),
          height: (heightFor?.(node) ?? content.height) + padding("top") +
            padding("bottom")
        }
      }
      if (node.id.endsWith("arrow")) return { width: 10, height: 10 }
      return layouts.get(node.id) ?? { width: 0, height: 0 }
    }
    Object.defineProperty(html, "offsetWidth", {
      configurable: true,
      get: function(this: Element) {
        return size(this).width
      }
    })
    Object.defineProperty(html, "offsetHeight", {
      configurable: true,
      get: function(this: Element) {
        return size(this).height
      }
    })
    Object.defineProperty(html, "clientWidth", {
      configurable: true,
      get: function(this: Element) {
        return layouts.get(this.id)?.width ?? 0
      }
    })
    Object.defineProperty(html, "clientHeight", {
      configurable: true,
      get: function(this: Element) {
        return layouts.get(this.id)?.height ?? 0
      }
    })
    Object.defineProperty(root, "clientWidth", {
      configurable: true,
      value: 1000
    })
    Object.defineProperty(root, "clientHeight", {
      configurable: true,
      value: 800
    })
    return () => {
      element.getBoundingClientRect = saved.rect
      Object.defineProperty(html, "offsetWidth", saved.offsetWidth!)
      Object.defineProperty(html, "offsetHeight", saved.offsetHeight!)
      if (saved.clientWidth === undefined) delete html.clientWidth
      else Object.defineProperty(html, "clientWidth", saved.clientWidth)
      if (saved.clientHeight === undefined) delete html.clientHeight
      else Object.defineProperty(html, "clientHeight", saved.clientHeight)
      ;(window as any).ResizeObserver = saved.ResizeObserver
      for (const observer of resizeObservers) observer.disconnect()
      deliveries = 0
      content.width = 200
      content.height = 100
      heightFor = null
      layouts.clear()
      delete root.clientWidth
      delete root.clientHeight
      rects.clear()
    }
  }),
  (restore) => Effect.sync(restore)
)

const Message = UiSchema.TaggedEnum({
  Closed: {},
  RequestedOpen: {},
  Restyled: {},
  ClickedRow: {}
})

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({
    sideOffset: Schema.Number,
    disableAnchorTracking: Schema.Boolean,
    anchor: Schema.optional(Schema.String),
    closeOnClick: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    tinted: Schema.Boolean,
    rowClicks: Schema.Number
  }),
  message: Message
}).make({
  init: () => ({ open: true, tinted: false, rowClicks: 0 }),
  update: {
    Closed: ($) => ({ ...$.model, open: false }),
    RequestedOpen: ($) => ({ ...$.model, open: true }),
    Restyled: ($) => ({ ...$.model, tinted: !$.model.tinted }),
    ClickedRow: ($) => ({ ...$.model, rowClicks: $.model.rowClicks + 1 })
  },
  view: (h, model) =>
    Tooltip(h, {
      props: {
        open: model.open,
        side: "bottom",
        sideOffset: h.props.sideOffset,
        disableAnchorTracking: h.props.disableAnchorTracking,
        anchor: h.props.anchor,
        closeOnClick: h.props.closeOnClick
      },
      onEmit: (event) =>
        event._tag === "RequestedOpen"
          ? Message.RequestedOpen()
          : Message.Closed(),
      view: (tooltip) =>
        h.div.attr("id", "clip").children(
          h.div.attr("id", "layer").on("click", Message.ClickedRow()).children(
            tooltip.trigger(h.button.attr("id", "trigger")).children("B")
          ),
          tooltip.positioner(
            h.div.attr("id", "positioner").style(
              model.tinted ? { zIndex: "10" } : {}
            )
          ).children(
            tooltip.popup(h.div.attr("id", "popup")).children(
              tooltip.arrow(h.div),
              "Bold"
            )
          )
        )
    })
})

const mountPage = Effect.fnUntraced(
  function*(
    sideOffset = 8,
    disableAnchorTracking = false,
    anchor?: string,
    shadow?: ShadowRoot
  ) {
    yield* popovers
    yield* geometry
    rects.set(
      "trigger",
      rects.get("trigger") ?? { x: 400, y: 700, width: 100, height: 40 }
    )
    const app = shadow?.appendChild(document.createElement("div")) ?? (yield* container)
    const root = yield* BrowserHost.mountEffect(Page, {
      sideOffset,
      disableAnchorTracking,
      anchor
    }, app)
    yield* tick
    return root
  }
)

const SharedMessage = UiSchema.TaggedEnum({
  RequestedOpenFor: { id: Schema.NullOr(Schema.String) },
  RequestedClose: {}
})

// One tooltip for two triggers, open for the first.
const Shared = Html.component({
  name: "Shared",
  model: Schema.Struct({ open: Schema.Boolean, trigger: Schema.NullOr(Schema.String) }),
  message: SharedMessage
}).make({
  init: () => ({ open: true, trigger: "s1" }),
  update: {
    RequestedOpenFor: (_, { id }) => ({ open: true, trigger: id }),
    RequestedClose: ($) => ({ ...$.model, open: false })
  },
  view: (h, model) =>
    Tooltip(h, {
      // The delay is a minute, so a move can't be the hover waiting.
      props: { open: model.open, triggerId: model.trigger, side: "top", sideOffset: 8, delay: 60000 },
      onEmit: (event) =>
        event._tag === "RequestedOpen"
          ? SharedMessage.RequestedOpenFor({ id: event.triggerId })
          : SharedMessage.RequestedClose(),
      view: (tooltip) =>
        h.div(
          ...["s1", "s2"].map((id) => tooltip.trigger(h.button.attr("id", id)).children(id)),
          tooltip.positioner(h.div.attr("id", "positioner")).children(
            tooltip.popup(h.div.attr("id", "popup")).children(model.trigger ?? "")
          )
        )
    })
})

const style = (name: string) => byId("positioner").style.getPropertyValue(name)

const NestedMessage = UiSchema.TaggedEnum({ Changed: { tip: Schema.String, open: Schema.Boolean } })

// A row with a tooltip that holds a button with its own.
const Nested = Html.component({
  name: "Nested",
  model: Schema.Struct({ row: Schema.Boolean, action: Schema.Boolean }),
  message: NestedMessage
}).make({
  init: () => ({ row: false, action: false }),
  update: { Changed: ($, { open, tip }) => ({ ...$.model, [tip]: open }) },
  view: (h, model) => {
    const tip = (name: "row" | "action", inner: () => View.Content<typeof NestedMessage.Type>) =>
      Tooltip(h, {
        key: name,
        props: { open: model[name], delay: 100 },
        onEmit: (event) => NestedMessage.Changed({ tip: name, open: event._tag === "RequestedOpen" }),
        view: (tooltip) =>
          h.span(
            tooltip.trigger(h.a.attrs({ id: name, href: "#" })).children(name, inner()),
            tooltip.positioner(h.div).children(tooltip.popup(h.div).children(`About ${name}`))
          )
      })
    return h.div(tip("row", () => tip("action", () => h.span())))
  }
})

describe("Tooltip in a document", { concurrent: false }, () => {
  it.effect("a diagonal move from a narrow trigger to a wider popup keeps it open, while leaving away closes it", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 40, height: 20 })
      const root = yield* mountPage()
      const open = () => root.model()!.open
      rects.set("positioner", { x: 320, y: 320, width: 200, height: 108 })
      const trigger = byId("trigger")
      mouse(trigger, "mouseenter", 430, 310)
      // Out of the trigger's side, above the positioner, toward the popup.
      mouse(trigger, "mouseleave", 440.5, 315)
      mouse(document.body, "mousemove", 450, 318)
      yield* tick
      assert.isTrue(open())
      mouse(byId("popup"), "mousemove", 480, 360)
      yield* tick
      assert.isTrue(open())
      mouse(document.body, "mousemove", 800, 100)
      yield* tick
      assert.isFalse(open())

      // A fast move reports the leave where the pointer already is: the
      // triangle still starts on the trigger.
      root.send(Message.RequestedOpen())
      yield* tick
      mouse(trigger, "mouseenter", 430, 310)
      mouse(trigger, "mouseleave", 430, 100)
      mouse(document.body, "mousemove", 430, 100)
      yield* tick
      assert.isFalse(open())
    }).pipe(Effect.scoped))

  it.effect("entering an iframe closes the tooltip only when the iframe is outside the hover area", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 40, height: 20 })
      const root = yield* mountPage()
      const open = () => root.model()!.open
      rects.set("positioner", { x: 320, y: 320, width: 200, height: 108 })
      const trigger = byId("trigger")
      const popup = byId("popup")
      const iframeIn = (parent: ParentNode) =>
        parent.appendChild(Object.assign(document.createElement("iframe"), { srcdoc: "" }))
      const inside = iframeIn(popup)
      const outside = iframeIn(yield* container)
      const shadowed = iframeIn((yield* container).attachShadow({ mode: "open" }))
      const hostOf = (node: Element) => (node.getRootNode() as Partial<ShadowRoot>).host ?? node
      const enter = (frame: Element, from: Element, leave?: () => void) => {
        const out = new PointerEvent("pointerout", {
          bubbles: true,
          composed: true,
          pointerType: "mouse",
          relatedTarget: hostOf(frame)
        })
        retarget(out, from)
        from.dispatchEvent(out)
        leave?.()
        const over = new PointerEvent("pointerover", {
          bubbles: true,
          composed: true,
          pointerType: "mouse",
          relatedTarget: hostOf(from)
        })
        retarget(over, frame)
        frame.dispatchEvent(over)
      }

      enter(outside, document.body)
      yield* tick
      assert.isTrue(open())
      enter(outside, popup)
      yield* tick
      assert.isFalse(open())

      root.send(Message.RequestedOpen())
      yield* tick
      mouse(popup, "mousemove", 480, 360)
      enter(inside, popup)
      yield* tick
      assert.isTrue(open())
      enter(shadowed, inside)
      yield* tick
      assert.isFalse(open())

      root.send(Message.RequestedOpen())
      yield* tick
      mouse(trigger, "mouseenter", 430, 310)
      mouse(trigger, "mouseleave", 440.5, 315)
      mouse(document.body, "mousemove", 450, 318)
      yield* tick
      assert.isTrue(open())
      enter(outside, document.body)
      yield* tick
      assert.isFalse(open())

      root.send(Message.RequestedOpen())
      yield* tick
      mouse(trigger, "mouseenter", 430, 310)
      enter(outside, trigger, () => mouse(trigger, "mouseleave", 430, 310))
      yield* tick
      assert.isFalse(open())

      const shadow = (yield* container).attachShadow({ mode: "open" })
      const shadowRoot = yield* mountPage(8, false, undefined, shadow)
      enter(outside, shadow.getElementById("popup")!)
      yield* tick
      assert.isFalse(shadowRoot.model()!.open)
    }).pipe(Effect.scoped))

  it.effect("a tooltip the consumer opened stays open as the pointer moves elsewhere, until a press, whatever an earlier visit's pointer did", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 40, height: 20 })
      const root = yield* mountPage()
      const open = () => root.model()!.open
      rects.set("positioner", { x: 320, y: 320, width: 200, height: 108 })
      mouse(document.body, "mousemove", 10, 10)
      yield* tick
      assert.isTrue(open())

      // Escape with the pointer in the triangle, which no leave follows.
      const trigger = byId("trigger")
      mouse(trigger, "mouseenter", 430, 310)
      mouse(trigger, "mouseleave", 440.5, 315)
      mouse(document.body, "mousemove", 450, 318)
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )
      yield* tick
      assert.isFalse(open())
      mouse(document.body, "mousemove", 10, 10)
      root.send(Message.RequestedOpen())
      yield* tick
      mouse(document.body, "mousemove", 11, 10)
      yield* tick
      assert.isTrue(open())
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { clientX: 10, clientY: 10, bubbles: true })
      )
      yield* tick
      assert.isFalse(open())
    }).pipe(Effect.scoped))

  it.effect("in an open shadow root, the triangle keeps it open, and a move away after one over the trigger closes it", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 40, height: 20 })
      const shadow = (yield* container).attachShadow({ mode: "open" })
      const root = yield* mountPage(8, false, undefined, shadow)
      rects.set("positioner", { x: 320, y: 320, width: 200, height: 108 })
      const open = () => root.model()!.open
      const trigger = shadow.getElementById("trigger")!
      // Match browser behavior: document listeners see the shadow host as
      // the pointermove target; pointerleave stays inside the shadow root.
      const send = (type: "pointerleave" | "pointermove", x: number, y: number) => {
        const moved = type === "pointermove"
        const event = new PointerEvent(type, {
          clientX: x,
          clientY: y,
          bubbles: moved,
          composed: moved,
          pointerType: "mouse"
        })
        retarget(event, trigger)
        trigger.dispatchEvent(event)
      }

      send("pointermove", 430, 310)
      send("pointerleave", 440.5, 315)
      mouse(document.body, "mousemove", 450, 318)
      yield* tick
      assert.isTrue(open())
      mouse(document.body, "mousemove", 800, 100)
      yield* tick
      assert.isFalse(open())

      root.send(Message.RequestedOpen())
      yield* tick
      send("pointermove", 430, 310)
      mouse(document.body, "mousemove", 800, 100)
      yield* tick
      assert.isFalse(open())
    }).pipe(Effect.scoped))

  it.effect("a press in the triangle closes it", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 40, height: 20 })
      const root = yield* mountPage()
      rects.set("positioner", { x: 320, y: 320, width: 200, height: 108 })
      const trigger = byId("trigger")
      mouse(trigger, "mouseenter", 430, 310)
      mouse(trigger, "mouseleave", 440.5, 315)
      mouse(document.body, "mousemove", 450, 318)
      document.body.dispatchEvent(
        new MouseEvent("mousedown", {
          clientX: 450,
          clientY: 318,
          bubbles: true
        })
      )
      yield* tick
      assert.isFalse(root.model()!.open)
    }).pipe(Effect.scoped))

  it.effect("a tap is no hover: it closes it outside the trigger and popup, and never holds it open, whatever the mouse does", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      const open = () => root.model()!.open
      // A tap's compatibility mouse events follow its touch pointer events.
      const tap = (target: Element) => {
        press(target, "touch")
        target.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            pointerType: "touch"
          })
        )
        target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }))
        target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
      }
      const trigger = byId("trigger")
      trigger.focus()
      tap(byId("popup"))
      tap(trigger)
      yield* tick
      assert.isTrue(open())
      trigger.blur()
      yield* tick
      assert.isFalse(open())
      root.send(Message.RequestedOpen())
      yield* tick
      mouse(trigger, "mouseenter", 410, 710)
      tap(document.body)
      yield* tick
      assert.isFalse(open())
    }).pipe(Effect.scoped))

  it.effect("places the positioner itself, flipped above a trigger near the bottom, and reports the side", () =>
    Effect.gen(function*() {
      yield* mountPage()
      assert.strictEqual(style("left"), "350px")
      assert.strictEqual(style("top"), "592px")
      assert.strictEqual(style("padding-bottom"), "8px")
      assert.strictEqual(style("--anchor-width"), "100px")
      assert.strictEqual(style("--anchor-height"), "40px")
      assert.strictEqual(style("--transform-origin"), "100px calc(100% + 8px)")
      assert.strictEqual(style("--available-height"), "687px")
      assert.strictEqual(byId("positioner").getAttribute("data-side"), "top")
      assert.strictEqual(byId("popup").getAttribute("data-side"), "top")
      assert.isNull(byId("positioner").getAttribute("data-anchor-hidden"))
    }).pipe(Effect.scoped))

  it.effect("keeps the position when a render changes the positioner's style", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      root.send(Message.Restyled())
      yield* tick
      assert.strictEqual(style("z-index"), "10")
      assert.strictEqual(style("left"), "350px")
      assert.strictEqual(style("top"), "592px")
    }).pipe(Effect.scoped))

  it.effect("measures once a size settles, and again when the positioner resizes", () =>
    Effect.gen(function*() {
      yield* mountPage()
      const settled = deliveries
      yield* tick
      yield* tick
      assert.strictEqual(deliveries, settled)

      content.height = 150
      resize(byId("positioner"))
      yield* tick
      assert.strictEqual(style("top"), "542px")
    }).pipe(Effect.scoped))

  it.effect("reports the trigger hidden only when a containing ancestor clips it", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 240, y: 300, width: 20, height: 20 })
      yield* mountPage()
      const clip = byId("clip")
      const trigger = byId("trigger")
      clip.style.overflow = "hidden"
      rects.set("clip", { x: 100, y: 250, width: 200, height: 200 })
      layouts.set("clip", { width: 100, height: 100 })
      const hidden = Effect.gen(function*() {
        document.dispatchEvent(new Event("scroll"))
        yield* tick
        return byId("positioner").getAttribute("data-anchor-hidden") === ""
      })

      assert.isFalse(yield* hidden)
      rects.set("trigger", { x: 320, y: 300, width: 20, height: 20 })
      assert.isTrue(yield* hidden)

      trigger.style.position = "fixed"
      assert.isFalse(yield* hidden)
      clip.style.transform = "translateX(0)"
      assert.isTrue(yield* hidden)
      clip.style.transform = ""
      clip.style.willChange = "transform-origin"
      assert.isFalse(yield* hidden)
      clip.style.willChange = "left, Offset-Path"
      assert.isTrue(yield* hidden)
      clip.style.willChange = ""

      trigger.style.position = "absolute"
      assert.isFalse(yield* hidden)
      clip.style.position = "relative"
      assert.isTrue(yield* hidden)

      clip.style.position = ""
      trigger.style.position = "fixed"
      clip.style.transform = "translateX(0)"
      byId("layer").showPopover()
      assert.isFalse(yield* hidden)
    }).pipe(Effect.scoped))

  it.effect("overlaps the trigger by a negative side offset, with no gap to bridge", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 100, height: 40 })
      yield* mountPage(-8)
      assert.strictEqual(style("top"), "332px")
      assert.strictEqual(style("padding-top"), "")
    }).pipe(Effect.scoped))

  it.effect("re-measures when a flip changes the popup's size, with anchor tracking disabled", () =>
    Effect.gen(function*() {
      rects.set("trigger", { x: 400, y: 300, width: 100, height: 40 })
      heightFor = (node) => node.getAttribute("data-side") === "top" ? 100 : 40
      yield* mountPage(8, true)
      assert.strictEqual(style("top"), "340px")
      assert.deepStrictEqual(
        [...resizeObservers].flatMap((observer) => [...observer.observed]),
        [byId("positioner")]
      )

      rects.set("trigger", { x: 400, y: 760, width: 100, height: 40 })
      window.dispatchEvent(new Event("resize"))
      yield* tick
      assert.strictEqual(byId("positioner").getAttribute("data-side"), "top")
      resize(byId("positioner"), true)
      yield* tick
      assert.strictEqual(style("top"), "652px")
    }).pipe(Effect.scoped))

  it.effect("places against the element that matches the anchor now, and reports it hidden once none does", () =>
    Effect.gen(function*() {
      const first = yield* container
      const second = yield* container
      const left = { x: 100, y: 300, width: 100, height: 40 }
      const right = { x: 500, y: 300, width: 100, height: 40 }
      first.id = "spot"
      rects.set("spot", left)
      yield* mountPage(8, false, "spot")
      assert.strictEqual(style("left"), "50px")

      first.id = "first"
      rects.set("first", left)
      second.id = "spot"
      rects.set("spot", right)
      window.dispatchEvent(new Event("resize"))
      assert.strictEqual(style("left"), "450px")

      second.id = "second"
      rects.set("second", right)
      window.dispatchEvent(new Event("resize"))
      yield* tick
      assert.strictEqual(
        byId("positioner").getAttribute("data-anchor-hidden"),
        ""
      )
    }).pipe(Effect.scoped))

  it.effect("follows the trigger on a scroll until the tooltip closes, and reopens on another side", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      rects.set("trigger", { x: 400, y: 300, width: 100, height: 40 })
      document.dispatchEvent(new Event("scroll"))
      yield* tick
      assert.strictEqual(style("top"), "340px")
      assert.strictEqual(style("padding-top"), "8px")
      assert.strictEqual(style("padding-bottom"), "")
      assert.strictEqual(byId("positioner").getAttribute("data-side"), "bottom")

      root.send(Message.Closed())
      yield* tick
      rects.set("trigger", { x: 0, y: 0, width: 100, height: 40 })
      document.dispatchEvent(new Event("scroll"))
      yield* tick
      assert.strictEqual(style("top"), "340px")

      rects.set("trigger", { x: 400, y: 700, width: 100, height: 40 })
      root.send(Message.RequestedOpen())
      yield* tick
      assert.strictEqual(style("padding-top"), "")
      assert.strictEqual(style("padding-bottom"), "8px")
      assert.strictEqual(style("top"), "592px")
    }).pipe(Effect.scoped))

  it.effect("focus that comes back with the window doesn't open a tooltip that Escape closed", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      const trigger = byId("trigger")
      trigger.focus()
      yield* tick
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      yield* tick
      assert.isFalse(root.model()!.open)
      // The browser sends both to the element that keeps the focus of its document.
      trigger.dispatchEvent(new FocusEvent("blur"))
      trigger.dispatchEvent(new FocusEvent("focus"))
      yield* tick
      assert.isFalse(root.model()!.open)
      trigger.blur()
      trigger.focus()
      yield* tick
      assert.isTrue(root.model()!.open)
    }).pipe(Effect.scoped))

  it.effect("a pointer that crosses the trigger opens nothing, and one that rests on it opens after the delay", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      const open = () => root.model()!.open
      root.send(Message.Closed())
      yield* tick
      const trigger = byId("trigger")
      mouse(trigger, "mouseenter", 400, 710)
      yield* tick
      for (const x of [420, 440, 460, 480]) {
        yield* TestClock.adjust(300)
        mouse(trigger, "mousemove", x, 710)
        yield* tick
      }
      assert.isFalse(open())
      // A hand at rest still trembles.
      yield* TestClock.adjust(300)
      mouse(trigger, "mousemove", 483, 712)
      yield* tick
      yield* TestClock.adjust(300)
      yield* tick
      assert.isTrue(open())
    }).pipe(Effect.scoped))

  it.effect("closes once the trigger it is open for has left the page, and not for another", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* geometry
      const root = yield* BrowserHost.mountEffect(Shared, {}, yield* container)
      yield* tick
      byId("s2").remove()
      yield* tick
      assert.isTrue(root.model()!.open)
      byId("s1").remove()
      yield* tick
      assert.isFalse(root.model()!.open)
    }).pipe(Effect.scoped))

  it.effect("stays shown until its popup's exit has ended", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const root = yield* mountPage()
      const shown = () => [
        byId("popup").hasAttribute("data-ending-style"),
        byId("positioner").matches(":popover-open")
      ]
      root.send(Message.Closed())
      yield* tick
      assert.deepStrictEqual(shown(), [true, true])
      finish()
      yield* tick
      assert.deepStrictEqual(shown(), [false, false])
    }).pipe(Effect.scoped))

  it.effect("a pointer that comes back while the tooltip still closes opens it at once", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const root = yield* mountPage()
      const open = () => root.model()!.open
      const enter = (x: number) => {
        mouse(byId("trigger"), "mouseenter", x, 710)
        return tick
      }
      const leave = Effect.suspend(() => {
        mouse(byId("trigger"), "mouseleave", 410, 710)
        mouse(document.body, "mousemove", 900, 790)
        return tick
      })
      yield* enter(410)
      yield* leave
      assert.isFalse(open())
      yield* enter(430)
      assert.isTrue(open())
      yield* leave
      finish()
      yield* tick
      yield* enter(430)
      assert.isFalse(open())
    }).pipe(Effect.scoped))

  it.effect("a trigger that a layer covered and gave back under a pointer at rest is no hover, and the next move is", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      const open = () => root.model()!.open
      root.send(Message.Closed())
      yield* tick
      const trigger = byId("trigger")
      for (const type of ["mouseenter", "mouseleave", "mouseenter"] as const) {
        mouse(trigger, type, 410, 710)
        yield* tick
      }
      yield* TestClock.adjust(600)
      yield* tick
      assert.isFalse(open())
      mouse(trigger, "mousemove", 440, 710)
      yield* tick
      yield* TestClock.adjust(600)
      yield* tick
      assert.isTrue(open())
    }).pipe(Effect.scoped))

  it.effect("the trigger of a tooltip inside another's has the pointer to itself, and gives it back", () =>
    Effect.gen(function*() {
      yield* popovers
      const root = yield* BrowserHost.mountEffect(Nested, {}, yield* container)
      const after = Effect.fnUntraced(function*(target: string, type: "mouseenter" | "mouseleave") {
        mouse(byId(target), type, 10, 10)
        yield* tick
        yield* TestClock.adjust(100)
        yield* tick
        return root.model()
      })
      assert.deepStrictEqual(yield* after("row", "mouseenter"), { row: true, action: false })
      assert.deepStrictEqual(yield* after("action", "mouseenter"), { row: false, action: true })
      assert.deepStrictEqual(yield* after("action", "mouseleave"), { row: true, action: false })
    }).pipe(Effect.scoped))

  it.effect("a popup that flips starts on the side it flipped to, with no transition there from the requested one", () =>
    Effect.gen(function*() {
      const seen: Array<ReadonlyArray<unknown>> = []
      const observer = new MutationObserver(() => {
        const popup = byId("popup")
        seen.push([popup.dataset.side, "startingStyle" in popup.dataset, popup.style.getPropertyValue("transition")])
      })
      observer.observe(document.body, { attributes: true, childList: true, subtree: true })
      yield* mountPage()
      observer.disconnect()
      assert.deepInclude(seen, ["top", true, "none"])
      assert.deepStrictEqual(seen.filter(([, starting, transition]) => starting !== (transition === "none")), [])
      assert.deepStrictEqual(seen.at(-1), ["top", false, ""])
    }).pipe(Effect.scoped))

  it.effect("a click on the trigger reaches a clickable ancestor only when closeOnClick is false", () =>
    Effect.gen(function*() {
      const root = yield* mountPage()
      // Before the render flush, the old handler still dispatches, but update must use the new props.
      root.setProps({ sideOffset: 8, disableAnchorTracking: false, closeOnClick: false })
      click(byId("trigger"))
      yield* tick
      assert.isTrue(root.model()!.open)

      click(byId("trigger"))
      yield* tick
      assert.isTrue(root.model()!.open)
      assert.strictEqual(root.model()!.rowClicks, 1)

      root.setProps({ sideOffset: 8, disableAnchorTracking: false })
      yield* tick
      click(byId("trigger"))
      yield* tick
      assert.isFalse(root.model()!.open)
      assert.strictEqual(root.model()!.rowClicks, 1)
    }).pipe(Effect.scoped))

  it.effect("re-anchors the same popup to another trigger as soon as the pointer moves to it", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* geometry
      rects.set("s1", { x: 100, y: 400, width: 40, height: 20 })
      rects.set("s2", { x: 300, y: 400, width: 40, height: 20 })
      yield* BrowserHost.mountEffect(Shared, {}, yield* container)
      yield* tick
      const popup = byId("popup")
      assert.strictEqual(style("left"), "20px")

      mouse(byId("s1"), "mouseenter", 120, 410)
      mouse(byId("s1"), "mouseleave", 140, 410)
      mouse(byId("s2"), "mouseenter", 320, 410)
      yield* tick
      assert.strictEqual(byId("popup"), popup)
      assert.strictEqual(style("left"), "220px")
    }).pipe(Effect.scoped))
})
