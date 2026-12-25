// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Popover, PopoverTrigger } from "effect/ui/kit"
import {
  activate,
  byId,
  click,
  container,
  holdExits,
  mouse,
  pointer,
  popovers,
  tick,
  traveller
} from "./utils/document.ts"

const Third = Schema.Literals(["on", "off", "gone"])

const Message = UiSchema.TaggedEnum({
  Shown: {},
  Changed: { third: Third },
  RequestedOpen: {
    triggerId: Schema.NullOr(Schema.String),
    reason: Schema.String
  },
  RequestedClose: { reason: Schema.String },
  Settled: { open: Schema.Boolean }
})

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({
    modal: Schema.optional(Schema.Boolean),
    holdHoverExit: Schema.optional(Schema.Boolean),
    anchor: Schema.optional(Schema.String)
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    triggerId: Schema.NullOr(Schema.String),
    hovered: Schema.Boolean,
    third: Third,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({
    open: false,
    triggerId: null,
    hovered: false,
    third: "on" as const,
    log: []
  }),
  update: {
    Shown: ($) => ({ ...$.model, open: true, hovered: false }),
    Changed: ($, { third }) => ({ ...$.model, third }),
    RequestedOpen: ($, { reason, triggerId }) => ({
      ...$.model,
      open: true,
      triggerId,
      hovered: reason === "trigger-hover",
      log: [...$.model.log, `RequestedOpen ${triggerId} ${reason}`]
    }),
    RequestedClose: ($, { reason }) => ({
      ...$.model,
      open: false,
      log: [...$.model.log, `RequestedClose ${reason}`]
    }),
    Settled: ($) => $.model
  },
  view: (h, model) =>
    h.div(
      h.button.attr("id", "show").on("click", Message.Shown()).children("Show"),
      h.span.attr("id", "anchor"),
      Popover(h, {
        props: {
          modal: h.props.modal,
          anchor: h.props.anchor,
          holdExit: h.props.holdHoverExit === true && model.hovered,
          open: model.open,
          triggerId: model.triggerId,
          id: "popover"
        },
        onEmit: {
          RequestedOpen: ({ reason, triggerId }) => Message.RequestedOpen({ triggerId, reason }),
          RequestedClose: ({ reason }) => Message.RequestedClose({ reason }),
          Settled: ({ open }) => Message.Settled({ open })
        },
        view: (popover) =>
          h.div(
            popover.trigger({
              element: h.button.attr("id", "a"),
              openOnHover: true,
              delay: 0
            }).children("A"),
            popover.trigger({
              element: h.button.attr("id", "b"),
              openOnHover: true,
              delay: 0
            }).children("B"),
            model.third === "gone" ? null : popover.trigger({
              element: h.button.attr("id", "c"),
              openOnHover: true,
              delay: 30,
              disabled: model.third === "off"
            }).children("C"),
            popover.trigger({ element: h.button.attr("data-generated", "") })
              .children("D"),
            popover.finalFocus(h.button.attr("id", "final")).children("Final"),
            popover.portal(h.div)?.children(
              popover.positioner(h.div.attr("data-positioner", "")).children(
                popover.popup(h.div).children(
                  popover.viewport(h.div.attr("id", "viewport")).children(
                    popover.title(h.h2).children(`For ${popover.triggerId}`)
                  )
                )
              )
            )
          )
      }),
      PopoverTrigger(h, {
        element: h.button.attr("id", "detached"),
        props: {
          open: model.open && model.triggerId === "detached",
          popupId: "popover"
        }
      }).children("Detached"),
      model.third === "gone" ? null : PopoverTrigger(h, {
        element: h.button.attr(
          "id",
          model.third === "off" ? "replacement" : "detached-c"
        ),
        props: {
          open: model.open && model.triggerId === "detached-c",
          popupId: "popover",
          openOnHover: true,
          delay: 30,
          disabled: model.third === "off"
        }
      }).children("Detached C")
    )
})

const mountPage = Effect.fnUntraced(
  function*(props: typeof Page.props.Type = {}, into?: Element) {
    if (into === undefined) yield* popovers
    const app = into ?? (yield* container)
    const root = yield* BrowserHost.mountEffect(Page, props, app)
    yield* tick
    return { log: () => root.model()!.log, send: root.send }
  }
)

const touchOtherTrigger = Effect.gen(function*() {
  const { log } = yield* mountPage({ modal: false })
  const trigger = byId("detached-c")
  const parent = trigger.parentElement!
  parent.tabIndex = 0
  click(byId("detached"), "touch")
  yield* tick
  yield* tick
  pointer(trigger, "pointerdown", 10, 10)
  return { log, parent, trigger }
})

const elsewhere = Effect.acquireRelease(
  Effect.sync(() => {
    const other = document.implementation.createHTMLDocument()
    return other.body.appendChild(other.createElement("div"))
  }),
  (element) => Effect.sync(() => element.remove())
)

const hover = (target: Element) => mouse(target, "mouseenter", 10, 10)

const containers = () =>
  Array.from(
    byId("viewport").children,
    (child) => `${child.hasAttribute("data-previous") ? "previous" : "current"}: ${child.textContent}`
  )

describe("Popover in a document", { concurrent: false }, () => {
  it.effect("a trigger drawn elsewhere opens the popover it names, is its anchor, and closes it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const trigger = byId("detached")
      click(trigger)
      yield* tick
      yield* tick
      assert.deepStrictEqual(log(), ["RequestedOpen detached trigger-press"])
      assert.strictEqual(trigger.getAttribute("aria-controls"), "popover")
      assert.deepStrictEqual(containers(), ["current: For detached"])
      click(trigger)
      yield* tick
      assert.deepStrictEqual(log(), [
        "RequestedOpen detached trigger-press",
        "RequestedClose trigger-press"
      ])
    }))

  it.effect("switching detached triggers stays open when touch focuses their parent after pointerup", () =>
    Effect.gen(function*() {
      const { log, parent, trigger } = yield* touchOtherTrigger
      pointer(trigger, "pointerup", 10, 10)
      parent.focus()
      activate(trigger, "touch")
      yield* tick
      assert.deepStrictEqual(log(), [
        "RequestedOpen detached trigger-press",
        "RequestedOpen detached-c trigger-press"
      ])
      parent.blur()
      parent.focus()
      yield* tick
      assert.deepStrictEqual(log().slice(2), ["RequestedClose focus-out"])
    }))

  it.effect("a canceled touch on another trigger lets focus on its parent close the popover", () =>
    Effect.gen(function*() {
      const { log, parent, trigger } = yield* touchOtherTrigger
      trigger.dispatchEvent(
        new PointerEvent("pointercancel", { bubbles: true, pointerId: 1, pointerType: "touch" })
      )
      parent.focus()
      yield* tick
      assert.deepStrictEqual(log().slice(1), ["RequestedClose focus-out"])
    }))

  it.effect("the viewport sizes the positioner, and shows the last trigger's content while it moves to another", () =>
    Effect.gen(function*() {
      yield* mountPage({ anchor: "anchor" })
      byId("b").getBoundingClientRect = () => new DOMRect(100, 0, 10, 10)
      click(byId("a"))
      yield* tick
      yield* tick
      const positioner = document.querySelector<HTMLElement>(
        "[data-positioner]"
      )!
      assert.notStrictEqual(
        positioner.style.getPropertyValue("--positioner-width"),
        ""
      )
      const viewport = byId("viewport")
      const seen: Array<string> = []
      const observer = new MutationObserver(() => {
        seen.push(
          `${viewport.getAttribute("data-activation-direction")}: ${containers().join(", ")}`
        )
      })
      observer.observe(viewport, {
        attributes: true,
        childList: true,
        subtree: true
      })
      click(byId("b"))
      yield* tick
      yield* tick
      observer.disconnect()
      assert.include(seen, "right : previous: For a, current: For b")
      assert.deepStrictEqual(containers(), ["current: For b"])
      assert.isFalse(viewport.hasAttribute("data-transitioning"))
    }))

  it.effect("content that grows once it has loaded resizes the positioner, so the popover is placed again", () =>
    Effect.gen(function*() {
      const view = document.defaultView!
      const Real = view.ResizeObserver
      const watching = new Map<Element, () => void>()
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          view.ResizeObserver = class {
            constructor(readonly callback: ResizeObserverCallback) {}
            observe(target: Element) {
              watching.set(target, () => this.callback([{ target } as ResizeObserverEntry], this))
            }
            unobserve(target: Element) {
              watching.delete(target)
            }
            disconnect() {
              watching.clear()
            }
          }
        }),
        () => Effect.sync(() => (view.ResizeObserver = Real))
      )
      yield* mountPage()
      click(byId("a"))
      yield* tick
      const popup = document.querySelector<HTMLElement>("[role=dialog]")!
      const height = () =>
        document.querySelector<HTMLElement>("[data-positioner]")!.style.getPropertyValue("--positioner-height")
      assert.notStrictEqual(height(), "260px")
      popup.style.height = "260px"
      watching.get(popup)?.()
      yield* tick
      assert.strictEqual(height(), "260px")
    }))

  it.effect("the layer over the page of a modal popover leaves the trigger it is open for uncovered", () =>
    Effect.gen(function*() {
      yield* mountPage({ modal: true })
      byId("a").getBoundingClientRect = () => new DOMRect(300, 200, 80, 30)
      byId("b").getBoundingClientRect = () => new DOMRect(390, 200, 80, 30)
      const hole = () => document.querySelector<HTMLElement>("[data-dialog-blocker]")!.style.clipPath
      click(byId("a"))
      yield* tick
      assert.include(hole(), "300px 200px,300px 230px,380px 230px,380px 200px")
      click(byId("b"))
      yield* tick
      assert.include(hole(), "390px 200px,390px 230px,470px 230px,470px 200px")
    }))

  it.effect("a modal popover hides the page but not the trigger it is open for", () =>
    Effect.gen(function*() {
      yield* mountPage({ modal: true })
      const reachable = () => ["a", "b"].filter((id) => byId(id).closest("[aria-hidden=true],[inert]") === null)
      click(byId("a"))
      yield* tick
      assert.deepStrictEqual(reachable(), ["a"])
      click(byId("b"))
      yield* tick
      assert.deepStrictEqual(reachable(), ["b"])
    }))

  it.effect("a popover opened by hover stays while the pointer is on its way to it, also over another trigger, and closes once it turns away", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const boxes = new Map<Element, readonly [number, number, number, number]>([
        [byId("a"), [300, 200, 80, 30]],
        [byId("b"), [390, 200, 80, 30]]
      ])
      const at = (x: number, y: number) =>
        [...boxes].find(([, [left, top, width, height]]) =>
          x >= left && x < left + width && y >= top && y < top + height
        )?.[0] ?? document.body
      const place = (element: Element, box: readonly [number, number, number, number]) => {
        boxes.set(element, box)
        element.getBoundingClientRect = () => new DOMRect(...box)
      }
      for (const [element, box] of boxes) place(element, box)
      const move = traveller(at)
      const travel = (points: ReadonlyArray<readonly [number, number]>) => {
        points.forEach(([x, y]) => move(x, y))
        return tick
      }
      yield* travel([[340, 215]])
      place(document.querySelector("[data-positioner]")!, [90, 230, 500, 100])
      // Out of A's side, over B's corner, to the popup's right half.
      yield* travel([[375, 220], [385, 223], [395, 227], [405, 231], [440, 260]])
      assert.deepStrictEqual(log(), ["RequestedOpen a trigger-hover"])
      yield* travel([[340, 215], [340, 190], [340, 100]])
      assert.deepStrictEqual(log(), ["RequestedOpen a trigger-hover", "RequestedClose trigger-hover"])
    }))

  it.effect("a pointer that crosses a trigger opens nothing, and one that rests on it opens after the delay", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const send = (id: string, type: "mouseenter" | "mousemove" | "mouseleave", x: number) => {
        mouse(byId(id), type, x, 10)
        return tick
      }
      const ids = ["c", "detached-c"]
      for (const id of ids) {
        yield* send(id, "mouseenter", 10)
        for (const x of [30, 50, 70]) {
          yield* TestClock.adjust("20 millis")
          yield* send(id, "mousemove", x)
        }
        assert.deepStrictEqual(log(), [], id)
        yield* send(id, "mouseleave", 90)
      }
      for (const id of ids) {
        yield* send(id, "mouseenter", 10)
        yield* TestClock.adjust("20 millis")
        yield* send(id, "mousemove", 13)
        yield* TestClock.adjust("10 millis")
        yield* tick
        assert.strictEqual(log().at(-1), `RequestedOpen ${id} trigger-hover`)
        yield* send(id, "mouseleave", 90)
        mouse(document.body, "mousemove", 500, 500)
        yield* tick
      }
    }))

  it.effect("a pointer that comes back while the popover still closes opens it at once", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const { log } = yield* mountPage()
      const enter = (id: string, x: number) => {
        mouse(byId(id), "mouseenter", x, 10)
        return tick
      }
      const leave = (id: string) => {
        mouse(byId(id), "mouseleave", 10, 90)
        mouse(document.body, "mousemove", 500, 500)
        return tick
      }
      for (const id of ["c", "detached-c"]) {
        yield* enter(id, 10)
        yield* TestClock.adjust("30 millis")
        yield* tick
        yield* leave(id)
        assert.strictEqual(log().at(-1), "RequestedClose trigger-hover")
        yield* enter(id, 90)
        assert.strictEqual(log().at(-1), `RequestedOpen ${id} trigger-hover`)
        yield* leave(id)
      }
      finish()
      yield* tick
      yield* enter("c", 10)
      assert.strictEqual(log().at(-1), "RequestedClose trigger-hover")
      yield* leave("c")
    }).pipe(Effect.scoped))

  it.effect("hover opens without focus and closes once the pointer leaves, and a press or the consumer's open takes focus", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ modal: true, holdHoverExit: true })
      const show = byId("show")
      const focusedInside = () => byId("popover").contains(document.activeElement)
      const positioner = () => document.querySelector("[data-positioner]")!
      let under: Element = document.body
      const move = traveller(() => under)
      const over = (element: Element, x: number, y: number) => {
        under = element
        move(x, y)
      }
      show.focus()
      over(byId("a"), 10, 10)
      yield* tick
      assert.deepStrictEqual(log(), ["RequestedOpen a trigger-hover"])
      assert.strictEqual(document.activeElement, show)
      over(byId("b"), 20, 10)
      yield* tick
      assert.deepStrictEqual(log().slice(1), ["RequestedOpen b trigger-hover"])
      over(positioner(), 20, 30)
      yield* tick
      assert.deepStrictEqual(log().slice(2), [])
      click(byId("b"))
      yield* tick
      assert.deepStrictEqual(log().slice(2), ["RequestedOpen b trigger-press"])
      assert.isTrue(focusedInside())
      click(byId("b"))
      yield* tick
      yield* tick

      show.focus()
      over(byId("a"), 10, 10)
      yield* tick
      over(positioner(), 10, 30)
      over(document.body, 10, 60)
      yield* tick
      yield* tick
      assert.deepStrictEqual(log().slice(4), [
        "RequestedOpen a trigger-hover",
        "RequestedClose trigger-hover"
      ])
      assert.strictEqual(document.activeElement, show)
      click(show)
      yield* tick
      yield* tick
      assert.isTrue(focusedInside())
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement, byId("final"))
    }))

  it.effect("a trigger drawn elsewhere reaches the popover with its id in its own document", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const app = yield* elsewhere
      const second = yield* mountPage({}, app)
      click(byId("detached"))
      yield* tick
      assert.deepStrictEqual(log(), ["RequestedOpen detached trigger-press"])
      assert.deepStrictEqual(second.log(), [])
      click(app.ownerDocument.getElementById("detached")!)
      yield* tick
      assert.deepStrictEqual(second.log(), [
        "RequestedOpen detached trigger-press"
      ])
    }))

  it.effect("a disabled trigger asks for nothing, and one disabled or removed while the mouse rests on it opens nothing", () =>
    Effect.gen(function*() {
      const { log, send } = yield* mountPage()
      const change = (third: "on" | "off" | "gone") =>
        Effect.andThen(
          Effect.sync(() => send(Message.Changed({ third }))),
          tick
        )
      yield* change("off")
      for (const id of ["c", "replacement"]) {
        const icon = byId(id).appendChild(document.createElement("span"))
        icon.click()
        yield* tick
        assert.deepStrictEqual(log(), [], id)
      }
      for (const id of ["c", "detached-c"]) {
        for (const third of ["off", "gone"] as const) {
          yield* change("on")
          hover(byId(id))
          yield* tick
          yield* change(third)
          yield* TestClock.adjust("30 millis")
          yield* tick
          assert.deepStrictEqual(log(), [], `${id} ${third}`)
        }
      }
      yield* change("on")
      hover(byId("detached-c"))
      yield* tick
      yield* TestClock.adjust("30 millis")
      yield* tick
      assert.deepStrictEqual(log(), ["RequestedOpen detached-c trigger-hover"])
    }))

  it.effect("a trigger without an id stays expanded through the popover's own renders", () =>
    Effect.gen(function*() {
      yield* mountPage()
      const trigger = document.querySelector("[data-generated]")!
      click(trigger)
      yield* tick
      yield* tick
      assert.strictEqual(trigger.getAttribute("aria-expanded"), "true")
    }))
})
