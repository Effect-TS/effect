// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlCommand } from "effect/ui/html"
import { Drawer, DrawerProvider } from "effect/ui/kit"
import {
  byId,
  container,
  holdExits,
  inIframe,
  popovers,
  resizeObservers,
  retarget,
  tick,
  visualViewport
} from "./utils/document.ts"

const Config = Schema.Struct({
  open: Schema.Boolean,
  modal: Schema.Boolean,
  direction: Schema.Literals(["up", "down", "left", "right"]),
  snapPoints: Schema.optional(Schema.Array(Schema.Number)),
  disableSwipeDismissal: Schema.optional(Schema.Boolean),
  refuse: Schema.Boolean,
  area: Schema.Boolean,
  provider: Schema.Boolean,
  scroll: Schema.Boolean,
  keyboard: Schema.Boolean,
  measure: Schema.Boolean
})
type Config = typeof Config.Type

const config = (overrides: Partial<Config>): Config => ({
  open: true,
  modal: true,
  direction: "down",
  refuse: false,
  area: false,
  provider: false,
  scroll: false,
  keyboard: false,
  measure: false,
  ...overrides
})

const Handle = Html.ref("Handle", "p")

const Message = UiSchema.TaggedEnum({
  RequestedOpen: { reason: Schema.String },
  RequestedClose: { reason: Schema.String },
  Snapped: { snapPoint: Schema.Union([Schema.Number, Schema.String]) },
  Settled: { open: Schema.Boolean }
})

const Page = Html.component({
  name: "Page",
  props: Config,
  model: Schema.Struct({
    open: Schema.Boolean,
    snapPoint: Schema.NullOr(Schema.Union([Schema.Number, Schema.String])),
    events: Schema.Array(Schema.String),
    config: Config
  }),
  message: Message
}).make({
  init: ({ props }) => ({
    open: props.open,
    snapPoint: null,
    events: [],
    config: props
  }),
  update: {
    RequestedOpen: ($, { reason }) => ({
      ...$.model,
      open: !$.model.config.refuse,
      events: [...$.model.events, "RequestedOpen:" + reason]
    }),
    RequestedClose: ($, { reason }) => {
      const next = $.evolve({
        open: $.model.config.refuse,
        events: [...$.model.events, "RequestedClose:" + reason]
      })
      return $.model.config.measure
        ? next.run(HtmlCommand.measure(Handle, () => Component.noop))
        : next
    },
    Snapped: ($, { snapPoint }) => {
      const next = $.evolve({
        snapPoint,
        events: [...$.model.events, "Snapped:" + snapPoint]
      })
      return $.model.config.measure
        ? next.run(HtmlCommand.measure(Handle, () => Component.noop))
        : next
    },
    Settled: ($, { open }) => ({
      ...$.model,
      events: [...$.model.events, "Settled:" + open]
    })
  },
  view: (h, model) => {
    const props = model.config
    const drawer = Drawer(h, {
      props: {
        open: model.open,
        modal: props.modal,
        swipeDirection: props.direction,
        snapPoints: props.snapPoints,
        snapPoint: model.snapPoint,
        disableSwipeDismissal: props.disableSwipeDismissal,
        virtualKeyboard: props.keyboard
      },
      onEmit: {
        RequestedOpen: ({ reason }) => Message.RequestedOpen({ reason }),
        RequestedClose: ({ reason }) => Message.RequestedClose({ reason }),
        Snapped: ({ snapPoint }) => Message.Snapped({ snapPoint }),
        Settled: ({ open }) => Message.Settled({ open })
      },
      view: (drawer) =>
        h.div(
          props.area
            ? drawer.swipeArea({ element: h.div.attr("id", "area") })
            : undefined,
          drawer.portal(h.div)?.children(
            drawer.backdrop(h.div.attr("id", "backdrop")),
            drawer.viewport(h.div.attr("id", "viewport")).children(
              drawer.popup(h.div.attr("id", "popup")).children(
                h.p.attr("id", "handle").ref(Handle).children("Handle"),
                drawer.content(h.div.attr("id", "content")).children("Text"),
                h.button.attr("id", "button").children("Go"),
                h.div.attr("role", "menuitem").children(
                  h.span.attr("id", "menuitem").children("Action")
                ),
                h.div.attrs({
                  id: "menuitemcheckbox",
                  role: "menuitemcheckbox"
                }).children("Toggle"),
                h.div.attrs({
                  id: "menuitemradio",
                  role: "menuitemradio"
                }).children("Choice"),
                h.div.attrs({ id: "option", role: "option" }).children(
                  "Option"
                ),
                h.input.attr("id", "field"),
                props.scroll
                  ? h.div.attrs({ id: "scroller", style: "overflow-y:auto" })
                    .children("Long")
                  : undefined
              )
            )
          )
        )
    })
    return props.provider
      ? DrawerProvider(h, {
        view: (provider) =>
          h.div(
            provider.indentBackground(h.div),
            provider.indent(h.div.attr("id", "indent")),
            drawer
          )
      })
      : drawer
  }
})

// Three drawers, each in the one before, that stay open whatever is asked.
const Stack = Html.component({
  name: "Stack",
  model: Schema.Null,
  message: UiSchema.TaggedEnum({})
}).make({
  init: () => null,
  update: {},
  view: (h) => {
    const nest = (level: number): Html.Element<never, never, Html.EventsOf<"div">, HTMLDivElement, "div"> =>
      h.div(Drawer(h, {
        key: "drawer",
        props: { open: true },
        onEmit: () => undefined,
        view: (drawer) =>
          h.div(
            drawer.portal(h.div)?.children(
              drawer.popup(h.div).children(
                h.p.attr("id", `handle-${level}`).children("Handle"),
                level < 3 ? nest(level + 1) : null
              )
            )
          )
      }))
    return nest(1)
  }
})

const stacked = () => Array.from(document.querySelectorAll<HTMLElement>("[data-drawer-popup]"))

let time = 100
const pointer = (
  target: EventTarget,
  type: string,
  x: number,
  y: number,
  buttons = 1
) => {
  time += 16
  const event = new PointerEvent(type, {
    clientX: x,
    clientY: y,
    pointerId: 1,
    button: 0,
    buttons,
    pointerType: "mouse",
    isPrimary: true,
    bubbles: true,
    cancelable: true,
    composed: true
  })
  Object.defineProperty(event, "timeStamp", { value: time })
  retarget(event, target as Node)
  target.dispatchEvent(event)
}

const drag = (
  target: Element,
  from: [number, number],
  to: [number, number],
  steps = 4
) => {
  pointer(target, "pointerdown", from[0], from[1])
  for (let i = 1; i <= steps; i++) {
    pointer(
      target.ownerDocument,
      "pointermove",
      from[0] + (to[0] - from[0]) * i / steps,
      from[1] + (to[1] - from[1]) * i / steps
    )
  }
}

const sized = (element: Element, width: number, height: number) => {
  Object.defineProperty(element, "offsetWidth", {
    configurable: true,
    value: width
  })
  Object.defineProperty(element, "offsetHeight", {
    configurable: true,
    value: height
  })
}

const touch = (target: Element, type: string, x: number, y: number) => {
  time += 16
  const event = new Event(type, {
    bubbles: true,
    cancelable: true,
    composed: true
  })
  const points = type === "touchend" || type === "touchcancel"
    ? []
    : [{ clientX: x, clientY: y, identifier: 1, target }]
  Object.defineProperty(event, "touches", { value: points })
  Object.defineProperty(event, "timeStamp", { value: time })
  retarget(event, target)
  target.dispatchEvent(event)
  return event
}

const swipeTouch = (
  target: Element,
  from: [number, number],
  to: [number, number],
  steps = 4
) => {
  touch(target, "touchstart", from[0], from[1])
  const moves: Array<Event> = []
  for (let i = 1; i <= steps; i++) {
    moves.push(
      touch(
        target,
        "touchmove",
        from[0] + (to[0] - from[0]) * i / steps,
        from[1] + (to[1] - from[1]) * i / steps
      )
    )
  }
  return moves
}

const movement = (doc = document) => popup(doc).style.getPropertyValue("--drawer-swipe-movement-y")

const mount = Effect.fnUntraced(function*(
  overrides: Partial<Config>,
  into?: Element
) {
  yield* popovers
  const app = into ?? (yield* container)
  const root = yield* BrowserHost.mountEffect(Page, config(overrides), app)
  yield* tick
  return root
})

const popup = (doc = document) => doc.querySelector<HTMLElement>("[data-drawer-popup]")!

describe("Drawer in a document", { concurrent: false }, () => {
  it.effect("writes movement during a drag, settles on a short or reversed release, and dismisses on a long release", () =>
    Effect.gen(function*() {
      const root = yield* mount({})
      sized(popup(), 300, 200)
      const handle = document.getElementById("handle")!

      drag(handle, [10, 10], [10, 30], 20)
      pointer(document, "pointerup", 10, 30, 0)
      yield* tick
      assert.notInclude(root.model()!.events, "RequestedClose:swipe")
      assert.strictEqual(movement(), "0px")
      assert.strictEqual(popup().style.getPropertyValue("transition"), "")
      assert.isUndefined(popup().getAttributeNode("data-swiping") ?? undefined)

      drag(handle, [10, 10], [10, 90], 2)
      pointer(document, "pointermove", 10, 60)
      pointer(document, "pointerup", 10, 60, 0)
      yield* tick
      assert.notInclude(root.model()!.events, "RequestedClose:swipe")
      assert.isTrue(root.model()!.open)

      drag(handle, [10, 10], [10, 150])
      assert.strictEqual(
        popup().style.getPropertyValue("--drawer-swipe-movement-y"),
        "140px"
      )
      assert.strictEqual(popup().style.getPropertyValue("transition"), "none")
      yield* tick
      assert.strictEqual(popup().getAttribute("data-swiping"), "")
      pointer(document, "pointerup", 10, 150, 0)
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:swipe")
      assert.strictEqual(popup()?.getAttribute("data-swipe-dismiss") ?? "", "")
      assert.isFalse(root.model()!.open)
    }))

  it.effect("disableSwipeDismissal resists a swipe toward the edge and past the lowest snap point", () =>
    Effect.gen(function*() {
      for (const overrides of [{}, { snapPoints: [100] }]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { resize } = yield* resizeObservers
          const root = yield* mount({ ...overrides, disableSwipeDismissal: true })
          sized(popup(), 300, 400)
          sized(document.getElementById("viewport")!, 300, 800)
          resize()
          yield* tick
          drag(document.getElementById("handle")!, [10, 300], [10, 400])
          assert.strictEqual(movement(), "10px")
          assert.strictEqual(
            document.getElementById("backdrop")!.style.getPropertyValue("--drawer-swipe-progress"),
            "0.025"
          )
          pointer(document, "pointerup", 10, 400, 0)
          yield* tick
          assert.notInclude(root.model()!.events, "RequestedClose:swipe")
          assert.strictEqual(movement(), "0px")
        }))
      }
    }))

  it.effect("resists past the tallest snap point without turning a drag back into a dismiss", () =>
    Effect.gen(function*() {
      const { resize } = yield* resizeObservers
      const root = yield* mount({ snapPoints: [100, 200], direction: "up" })
      sized(popup(), 300, 400)
      sized(document.getElementById("viewport")!, 300, 800)
      resize()
      yield* tick
      const handle = document.getElementById("handle")!
      drag(handle, [10, 300], [10, 500])
      assert.strictEqual(movement(), "110px")
      pointer(document, "pointerup", 10, 500, 0)
      yield* tick
      assert.strictEqual(root.model()!.snapPoint, 200)
      drag(handle, [10, 100], [10, 500])
      pointer(document, "pointermove", 10, 112)
      pointer(document, "pointerup", 10, 112, 0)
      yield* tick
      assert.isTrue(root.model()!.open)
      assert.strictEqual(root.model()!.snapPoint, 200)
      assert.strictEqual(movement(), "0px")
    }))

  it.effect("a swipe that grabs the drawer on its way in or back goes on from where it is", () =>
    Effect.gen(function*() {
      yield* mount({})
      sized(popup(), 300, 200)
      // Its transition has it 80px below its place.
      popup().getBoundingClientRect = () => new DOMRect(0, popup().style.transition === "none" ? 0 : 80, 300, 200)
      drag(document.getElementById("handle")!, [10, 10], [10, 30])
      assert.strictEqual(movement(), "100px")
      pointer(document, "pointerup", 10, 30, 0)
      yield* tick
      assert.strictEqual(movement(), "0px")
    }))

  it.effect("a lost pointer capture or window blur ends a swipe, and a later release does nothing", () =>
    Effect.gen(function*() {
      const root = yield* mount({})
      sized(popup(), 300, 200)
      const handle = document.getElementById("handle")!
      const interruptions = [
        () => {
          popup().releasePointerCapture(1)
          popup().dispatchEvent(
            new PointerEvent("lostpointercapture", { pointerId: 1 })
          )
        },
        () => window.dispatchEvent(new Event("blur"))
      ]
      for (const interrupt of interruptions) {
        drag(handle, [10, 10], [10, 30], 20)
        yield* tick
        assert.strictEqual(popup().getAttribute("data-swiping"), "")
        interrupt()
        yield* tick
        assert.isNull(popup().getAttribute("data-swiping"))
        assert.strictEqual(movement(), "0px")
        pointer(document, "pointermove", 10, 150)
        pointer(document, "pointerup", 10, 150, 0)
        yield* tick
        assert.strictEqual(movement(), "0px")
        assert.isNull(popup().getAttribute("data-swiping"))
      }
      assert.notInclude(root.model()!.events, "RequestedClose:swipe")
      assert.isTrue(root.model()!.open)
    }))

  it.effect("a close during a swipe ends the swipe, and the popup is inert through its exit", () =>
    Effect.gen(function*() {
      yield* holdExits
      const root = yield* mount({})
      sized(popup(), 300, 200)
      assert.strictEqual(document.activeElement?.id, "button")
      drag(document.getElementById("handle")!, [10, 10], [10, 40])
      yield* tick
      assert.strictEqual(popup().getAttribute("data-swiping"), "")
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true
        })
      )
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:escape-key")
      assert.notInclude(root.model()!.events, "Settled:false")
      assert.isNull(popup().getAttribute("data-swiping"))
      assert.strictEqual(movement(), "0px")
      assert.strictEqual(popup().getAttribute("inert"), "")
      assert.notStrictEqual(document.activeElement?.id, "button")
    }))

  const places = { "": container, ", in an iframe": inIframe }
  for (const [where, into] of Object.entries(places)) {
    it.effect(
      "starts nothing from the content, interactive controls or an ignored element" +
        where,
      () =>
        Effect.gen(function*() {
          const app = yield* into
          const root = yield* mount({}, app)
          const doc = app.ownerDocument
          sized(popup(doc), 300, 200)
          for (
            const id of [
              "content",
              "button",
              "menuitem",
              "menuitemcheckbox",
              "menuitemradio",
              "option"
            ]
          ) {
            drag(doc.getElementById(id)!, [10, 10], [10, 150])
            pointer(doc, "pointerup", 10, 150, 0)
          }
          doc.getElementById("handle")!.setAttribute("data-swipe-ignore", "")
          drag(doc.getElementById("handle")!, [10, 10], [10, 150])
          pointer(doc, "pointerup", 10, 150, 0)
          const shadow = popup(doc).appendChild(doc.createElement("div"))
            .attachShadow({ mode: "open" })
          const shadowed = shadow.appendChild(doc.createElement("button"))
          drag(shadowed, [10, 10], [10, 150])
          pointer(doc, "pointerup", 10, 150, 0)
          const ignored = shadow.appendChild(doc.createElement("span"))
          ignored.setAttribute("data-swipe-ignore", "")
          swipeTouch(ignored, [10, 10], [10, 150])
          touch(ignored, "touchend", 10, 150)
          yield* tick
          assert.isTrue(root.model()!.open)
          assert.notInclude(root.model()!.events, "RequestedClose:swipe")
          assert.strictEqual(movement(doc), "0px")
        })
    )
  }

  it.effect("a touch doesn't swipe while text is selected in a field in an open shadow root", () =>
    Effect.gen(function*() {
      const root = yield* mount({})
      sized(popup(), 300, 200)
      const field = popup().appendChild(document.createElement("div"))
        .attachShadow({ mode: "open" })
        .appendChild(document.createElement("input"))
      field.value = "Hello"
      field.focus()
      field.setSelectionRange(1, 3)
      const handle = document.getElementById("handle")!
      swipeTouch(handle, [10, 10], [10, 150])
      touch(handle, "touchend", 10, 150)
      yield* tick
      assert.isTrue(root.model()!.open)

      field.setSelectionRange(3, 3)
      swipeTouch(handle, [10, 10], [10, 150])
      touch(handle, "touchend", 10, 150)
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:swipe")
    }))

  it.effect("takes the swipe back when the consumer keeps the drawer open", () =>
    Effect.gen(function*() {
      const root = yield* mount({ refuse: true })
      sized(popup(), 300, 200)
      drag(document.getElementById("handle")!, [10, 10], [10, 150])
      pointer(document, "pointerup", 10, 150, 0)
      yield* tick
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:swipe")
      assert.isTrue(root.model()!.open)
      assert.strictEqual(movement(), "0px")
      assert.isNull(popup().getAttribute("data-swipe-dismiss"))
    }))

  it.effect("claims a touch with nothing to scroll, lets a scrolled list scroll, and hands off at its top edge", () =>
    Effect.gen(function*() {
      const root = yield* mount({ scroll: true })
      sized(popup(), 300, 400)
      const scroller = document.getElementById("scroller")!
      Object.defineProperty(scroller, "scrollHeight", {
        configurable: true,
        value: 1000
      })
      Object.defineProperty(scroller, "clientHeight", {
        configurable: true,
        value: 200
      })
      scroller.scrollTop = 100
      const scrolling = swipeTouch(scroller, [10, 10], [10, 150])
      assert.isFalse(scrolling.some((event) => event.defaultPrevented))
      touch(scroller, "touchend", 10, 150)
      assert.strictEqual(movement(), "0px")

      const handle = document.getElementById("handle")!
      const claimed = swipeTouch(handle, [10, 10], [10, 50], 10)
      assert.isTrue(claimed.every((event) => event.defaultPrevented))
      assert.strictEqual(movement(), "40px")
      touch(handle, "touchend", 10, 50)
      yield* tick
      scroller.scrollTop = 0
      // The finger scrolls away from the edge, back to it and on: the drawer
      // moves by what is left once the content is back at its edge.
      swipeTouch(scroller, [10, 60], [10, 10], 1)
      touch(scroller, "touchmove", 10, 60)
      touch(scroller, "touchmove", 10, 70)
      assert.strictEqual(movement(), "10px")
      touch(scroller, "touchend", 10, 70)
      yield* tick
      // At the edge from the start, nothing scrolled, so all of the way counts.
      const swiping = swipeTouch(scroller, [10, 10], [10, 250])
      assert.isTrue(swiping.every((event) => event.defaultPrevented))
      assert.strictEqual(movement(), "240px")
      touch(scroller, "touchend", 10, 250)
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:swipe")
    }))

  it.effect("a touch on the popup scrolls a viewport taller than the screen, and swipes once that is at its top", () =>
    Effect.gen(function*() {
      yield* mount({})
      sized(popup(), 300, 1000)
      const viewport = document.getElementById("viewport")!
      viewport.style.overflowY = "auto"
      Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 1000 } })
      const handle = document.getElementById("handle")!
      for (const [scrolled, moved] of [[100, "0px"], [0, "40px"]] as const) {
        viewport.scrollTop = scrolled
        const moves = swipeTouch(handle, [10, 10], [10, 50])
        assert.strictEqual(moves.some((event) => event.defaultPrevented), scrolled === 0)
        assert.strictEqual(movement(), moved)
        touch(handle, "touchend", 10, 50)
        yield* tick
      }
    }))

  it.effect("hands a touch off at the edge a box is scrolled to, whichever end it scrolls from", () =>
    Effect.gen(function*() {
      const horizontal = ["scrollLeft", "scrollWidth", "clientWidth"] as const
      const vertical = ["scrollTop", "scrollHeight", "clientHeight"] as const
      for (
        const [style, direction, edge, away] of [
          ["overflow-x:auto", "right", 0, 40],
          ["overflow-x:auto", "left", 800, 760],
          // The browser stops short of a far edge the rounded sizes put later.
          ["overflow-x:auto", "left", 799.25, 760],
          ["overflow-x:auto;direction:rtl", "right", -800, -760],
          ["overflow-x:auto;direction:rtl", "left", 0, -40],
          ["overflow-x:auto;display:flex;flex-direction:row-reverse", "right", -799.25, 0],
          ["overflow-x:auto;display:flex;flex-direction:row-reverse;direction:rtl", "right", 0, 40],
          ["overflow-y:auto;display:flex;flex-direction:column-reverse", "down", -800, 0],
          ["overflow-y:auto;display:flex;flex-direction:column-reverse", "up", 0, -40]
        ] as const
      ) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* mount({ scroll: true, direction })
          sized(popup(), 400, 400)
          const across = direction === "left" || direction === "right"
          const scroller = document.getElementById("scroller")!
          scroller.setAttribute("style", style)
          const [position, full, shown] = across ? horizontal : vertical
          const swipes = (at: number) => {
            Object.defineProperties(scroller, {
              [position]: { configurable: true, value: at },
              [full]: { configurable: true, value: 1000 },
              [shown]: { configurable: true, value: 200 }
            })
            const by = direction === "right" || direction === "down" ? 40 : -40
            const moves = swipeTouch(scroller, [200, 200], across ? [200 + by, 200] : [200, 200 + by])
            touch(scroller, "touchend", 200, 200)
            return moves.some((event) => event.defaultPrevented)
          }
          assert.deepStrictEqual([swipes(away), swipes(edge)], [false, true], `${style} ${direction}`)
        }))
      }
    }))

  it.effect("opens from a swipe area, closes if released short, and stays open on a long swipe without its click dismissing", () =>
    Effect.gen(function*() {
      const root = yield* mount({ open: false, area: true, modal: false })
      const area = document.getElementById("area")!
      assert.strictEqual(area.getAttribute("data-swipe-direction"), "up")
      assert.strictEqual(area.style.touchAction, "pan-x")
      pointer(area, "pointerdown", 10, 500)
      pointer(document, "pointermove", 10, 495)
      yield* tick
      sized(popup(), 300, 200)
      time += 200
      pointer(document, "pointermove", 10, 480)
      time += 200
      pointer(document, "pointerup", 10, 480, 0)
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:swipe")
      assert.isFalse(root.model()!.open)

      pointer(area, "pointerdown", 10, 500)
      pointer(document, "pointermove", 10, 495)
      yield* tick
      assert.isTrue(area.hasAttribute("data-swiping"))
      assert.deepStrictEqual(root.model()!.events.slice(0, 1), [
        "RequestedOpen:swipe"
      ])
      sized(popup(), 300, 200)
      pointer(document, "pointermove", 10, 400)
      assert.strictEqual(movement(), "100px")
      assert.strictEqual(popup().style.getPropertyValue("transition"), "none")
      pointer(document, "pointerup", 10, 380, 0)
      area.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
      yield* tick
      assert.isTrue(root.model()!.open)
      assert.notInclude(root.model()!.events, "RequestedClose:outside-press")
      assert.strictEqual(movement(), "0px")
      assert.strictEqual(popup().style.getPropertyValue("transition"), "")
      pointer(area, "pointerdown", 10, 500)
      pointer(area, "pointerup", 10, 500, 0)
      area.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }))
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:outside-press")
      assert.isFalse(root.model()!.open)
    }))

  it.effect("scales the indent while a swipe runs and puts it back to 0", () =>
    Effect.gen(function*() {
      yield* mount({ provider: true })
      const indent = document.getElementById("indent")!
      assert.strictEqual(indent.getAttribute("data-active"), "")
      assert.strictEqual(
        indent.style.getPropertyValue("--drawer-swipe-progress"),
        "0"
      )
      sized(popup(), 300, 200)
      drag(document.getElementById("handle")!, [10, 10], [10, 60])
      assert.strictEqual(
        indent.style.getPropertyValue("--drawer-swipe-progress"),
        "0.25"
      )
      assert.strictEqual(
        indent.style.getPropertyValue("--drawer-height"),
        "200px"
      )
      const backdrop = document.querySelector<HTMLElement>(
        "[data-drawer-backdrop]"
      )!
      assert.strictEqual(
        backdrop.style.getPropertyValue("--drawer-swipe-progress"),
        "0.25"
      )
      pointer(document, "pointerup", 10, 60, 0)
      yield* tick
      assert.strictEqual(
        indent.style.getPropertyValue("--drawer-swipe-progress"),
        "0"
      )
      assert.strictEqual(indent.style.getPropertyValue("--drawer-height"), "")
      assert.strictEqual(
        backdrop.style.getPropertyValue("--drawer-swipe-progress"),
        "0"
      )
    }))

  it.effect("the popups below the topmost drawer follow its swipe", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* BrowserHost.mountEffect(Stack, {}, yield* container)
      yield* tick
      const popups = stacked()
      const progress = () => popups.map((popup) => popup.style.getPropertyValue("--drawer-swipe-progress"))
      popups.forEach((popup) => sized(popup, 300, 200))
      drag(byId("handle-3"), [10, 10], [10, 60])
      assert.deepStrictEqual(progress(), ["0.25", "0.25", "0"])
      pointer(document, "pointerup", 10, 60, 0)
      yield* tick
      assert.deepStrictEqual(progress(), ["0", "0", "0"])
    }))

  it.effect("a popup keeps its own height under another drawer and until it is back at it", () =>
    Effect.gen(function*() {
      const { resize } = yield* resizeObservers
      yield* popovers
      yield* BrowserHost.mountEffect(Stack, {}, yield* container)
      yield* tick
      const heights = Effect.fnUntraced(function*(measured: ReadonlyArray<number>) {
        measured.forEach((height, index) => sized(stacked()[index]!, 300, height))
        resize()
        yield* tick
        return stacked().map((popup) => popup.style.getPropertyValue("--drawer-height"))
      })
      assert.deepStrictEqual(yield* heights([400, 300, 200]), ["400px", "300px", "200px"])
      // The two below take the topmost one's height, which changes its own.
      assert.deepStrictEqual(yield* heights([250, 250, 250]), ["400px", "300px", "250px"])
      stacked()[2]!.getAnimations = () => [{ transitionProperty: "height" } as CSSTransition]
      assert.deepStrictEqual(yield* heights([400, 300, 170]), ["400px", "300px", "250px"])
    }))

  it.effect("rests the indent at the backdrop's progress at a lower snap point, and at 0 once closed", () =>
    Effect.gen(function*() {
      const root = yield* mount({ provider: true, snapPoints: [0.5, 1] })
      const indent = document.getElementById("indent")!
      const backdrop = document.querySelector<HTMLElement>(
        "[data-drawer-backdrop]"
      )!
      sized(popup(), 300, 800)
      document.querySelectorAll("[role=presentation]").forEach((element) => sized(element, 300, 800))
      drag(document.getElementById("handle")!, [10, 10], [10, 12])
      pointer(document, "pointerup", 10, 12, 0)
      yield* tick
      assert.strictEqual(
        backdrop.style.getPropertyValue("--drawer-swipe-progress"),
        "1"
      )
      assert.strictEqual(
        indent.style.getPropertyValue("--drawer-swipe-progress"),
        "1"
      )
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )
      yield* tick
      assert.isFalse(root.model()!.open)
      assert.strictEqual(
        indent.style.getPropertyValue("--drawer-swipe-progress"),
        "0"
      )
    }))

  it.effect("a drawer from the top rests at its snap points and resists past the tallest, as one from the bottom does", () =>
    Effect.gen(function*() {
      for (
        const [direction, offset, to, moved] of [
          ["down", "400px", -500, "-410px"],
          ["up", "-400px", 500, "410px"]
        ] as const
      ) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* mount({ direction, snapPoints: [0.5, 1] })
          sized(popup(), 300, 800)
          document.querySelectorAll("[role=presentation]").forEach((element) => sized(element, 300, 800))
          const handle = document.getElementById("handle")!
          drag(handle, [10, 500], [10, 502])
          pointer(document, "pointerup", 10, 502, 0)
          yield* tick
          assert.strictEqual(popup().style.getPropertyValue("--drawer-snap-point-offset"), offset)
          drag(handle, [10, 500], [10, 500 + to])
          assert.strictEqual(movement(), moved)
          pointer(document, "pointerup", 10, 500 + to, 0)
        }))
      }
    }))

  it.effect("registers the per-frame swipe variables as non-inheriting, before a drawer enters or once it has", () =>
    Effect.gen(function*() {
      // Registering restyles the document, which a drawer coming in would show.
      for (const provider of [true, false]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const app = yield* inIframe
          const doc = app.ownerDocument
          const registered: Array<string> = []
          Object.defineProperty(doc.defaultView!, "CSS", {
            configurable: true,
            value: {
              registerProperty: ({ name, inherits }: PropertyDefinition) => {
                const entering = doc.querySelector("[data-drawer-popup][data-starting-style]") !== null
                registered.push(name + (inherits ? " inherits" : "") + (entering && !provider ? " entering" : ""))
              }
            }
          })
          yield* mount({ provider }, app)
          yield* tick
          assert.deepStrictEqual(registered.sort(), [
            "--drawer-swipe-movement-x",
            "--drawer-swipe-movement-y",
            "--drawer-swipe-progress"
          ], String(provider))
        }))
      }
    }))

  it.effect("writes the keyboard inset on the viewport while a field has the keyboard up", () =>
    Effect.gen(function*() {
      const { visual } = yield* visualViewport
      yield* mount({ keyboard: true })
      const viewport = document.getElementById("viewport")!
      const inset = () => viewport.style.getPropertyValue("--drawer-keyboard-inset")
      assert.strictEqual(inset(), "")
      document.getElementById("field")!.focus()
      visual.move({ height: 500 })
      yield* tick
      assert.strictEqual(inset(), "300px")
      document.getElementById("button")!.focus()
      yield* tick
      assert.strictEqual(inset(), "")
    }))

  it.effect("restores transitions and resets movement before a layout read after snapping", () =>
    Effect.gen(function*() {
      const { resize } = yield* resizeObservers
      const root = yield* mount({ snapPoints: [300, 600], measure: true })
      sized(popup(), 300, 600)
      document.querySelectorAll("[role=presentation]").forEach((element) => sized(element, 300, 800))
      resize()
      yield* tick
      const handle = document.getElementById("handle")!
      const observed: Array<{
        readonly transition: string
        readonly movement: string
        readonly offset: string
      }> = []
      const rect = handle.getBoundingClientRect.bind(handle)
      handle.getBoundingClientRect = () => {
        const element = popup()
        observed.push({
          transition: element.style.getPropertyValue("transition"),
          movement: element.style.getPropertyValue("--drawer-swipe-movement-y"),
          offset: element.style.getPropertyValue("--drawer-snap-point-offset")
        })
        return rect()
      }
      drag(handle, [10, 300], [10, 100])
      yield* tick
      time += 200
      pointer(document, "pointerup", 10, 100, 0)
      yield* tick
      assert.include(root.model()!.events, "Snapped:600")
      assert.deepStrictEqual(observed, [
        { transition: "", movement: "0px", offset: "0px" }
      ])
    }))

  it.effect("restores transitions before a layout read after a swipe closes the drawer", () =>
    Effect.gen(function*() {
      yield* holdExits
      const root = yield* mount({ measure: true })
      sized(popup(), 300, 200)
      const handle = document.getElementById("handle")!
      const observed: Array<{
        readonly transition: string
        readonly ending: boolean
      }> = []
      const rect = handle.getBoundingClientRect.bind(handle)
      handle.getBoundingClientRect = () => {
        const element = popup()
        observed.push({
          transition: element.style.getPropertyValue("transition"),
          ending: element.hasAttribute("data-ending-style")
        })
        return rect()
      }
      drag(handle, [10, 10], [10, 150])
      yield* tick
      time += 200
      pointer(document, "pointerup", 10, 150, 0)
      yield* tick
      assert.include(root.model()!.events, "RequestedClose:swipe")
      assert.isFalse(root.model()!.open)
      assert.deepStrictEqual(observed, [
        { transition: "", ending: true }
      ])
    }))
})
