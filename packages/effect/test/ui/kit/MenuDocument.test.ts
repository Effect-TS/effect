// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert, TestClock } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { DirectionProvider, Menu, type MenuItem, MenuTrigger } from "effect/ui/kit"
import { byId, container, holdExits, inIframe, mouse, popovers, tick } from "./utils/document.ts"

type Rect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const rects = new Map<string, Rect>()

const geometry = Effect.acquireRelease(
  Effect.sync(() => {
    const element = window.Element.prototype as any
    const root = document.documentElement as any
    const saved = {
      rect: element.getBoundingClientRect,
      ResizeObserver: (window as any).ResizeObserver
    }
    ;(window as any).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    element.getBoundingClientRect = function(this: Element) {
      const { height, width, x, y } = rects.get(this.id) ??
        rects.get(this.getAttribute("data-testid") ?? "") ??
        { x: 0, y: 0, width: 0, height: 0 }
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
      ;(window as any).ResizeObserver = saved.ResizeObserver
      delete root.clientWidth
      delete root.clientHeight
      rects.clear()
    }
  }),
  (restore) => Effect.sync(restore)
)

const items: ReadonlyArray<MenuItem> = [
  { value: "copy", label: "Copy" },
  { value: "cut", label: "Cut", disabled: true },
  { value: "paste", label: "Paste" },
  { value: "share", label: "Share" }
]

const shareItems: ReadonlyArray<MenuItem> = [
  { value: "email", label: "Email" },
  { value: "link", label: "Copy link" }
]

const Config = Schema.Struct({
  filter: Schema.Boolean,
  viewport: Schema.Boolean,
  closeParentOnEsc: Schema.Boolean,
  refuseClose: Schema.Boolean,
  shareDisabled: Schema.Boolean,
  rtlRoot: Schema.Boolean,
  rtlShare: Schema.Boolean,
  topLayer: Schema.optional(Schema.Boolean),
  shareCloseDelay: Schema.optional(Schema.Number)
})
type Config = typeof Config.Type

const Message = UiSchema.TaggedEnum({
  RequestedOpen: {
    menu: Schema.String,
    reason: Schema.String,
    triggerId: Schema.NullOr(Schema.String)
  },
  RequestedClose: { menu: Schema.String, reason: Schema.String },
  Picked: { menu: Schema.String, value: Schema.String },
  RequestedQuery: { query: Schema.String },
  ChangedModal: { modal: Schema.Boolean }
})

const Page = Html.component({
  name: "Page",
  props: Config,
  model: Schema.Struct({
    open: Schema.Boolean,
    modal: Schema.Boolean,
    triggerId: Schema.NullOr(Schema.String),
    share: Schema.Boolean,
    query: Schema.String,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({
    open: false,
    modal: true,
    triggerId: null,
    share: false,
    query: "",
    log: []
  }),
  update: {
    RequestedOpen: ($, { menu, reason, triggerId }) => ({
      ...$.model,
      [menu === "root" ? "open" : "share"]: true,
      triggerId: menu === "root" ? triggerId : $.model.triggerId,
      log: [
        ...$.model.log,
        menu + " RequestedOpen " + reason +
        (triggerId !== null && triggerId !== "trigger"
          ? " from " + triggerId
          : "")
      ]
    }),
    RequestedClose: ($, { menu, reason }) => ({
      ...$.model,
      [menu === "root" ? "open" : "share"]: menu === "root" &&
        $.props.refuseClose && $.model.open,
      log: [...$.model.log, menu + " RequestedClose " + reason]
    }),
    Picked: ($, { menu, value }) => ({
      ...$.model,
      log: [...$.model.log, menu + " Picked " + value]
    }),
    RequestedQuery: ($, { query }) => ({ ...$.model, query }),
    ChangedModal: ($, { modal }) => ({ ...$.model, modal })
  },
  view: (h, model) =>
    DirectionProvider(h, {
      props: { direction: h.props.rtlRoot ? "rtl" : "ltr" },
      view: () =>
        Menu(h, {
          props: {
            open: model.open,
            items: h.props.shareDisabled
              ? items.map((item) => item.value === "share" ? { ...item, disabled: true } : item)
              : items,
            id: "menu",
            modal: model.modal,
            topLayer: h.props.topLayer,
            triggerId: h.props.viewport ? model.triggerId : undefined,
            ...(h.props.filter ? { query: model.query } : {})
          },
          onEmit: {
            RequestedOpen: ({ reason, triggerId }) => Message.RequestedOpen({ menu: "root", reason, triggerId }),
            RequestedClose: ({ reason }) => Message.RequestedClose({ menu: "root", reason }),
            Picked: ({ value }) => Message.Picked({ menu: "root", value }),
            Highlighted: () => undefined,
            RequestedQuery: ({ query }) => Message.RequestedQuery({ query }),
            Settled: () => undefined
          },
          view: (menu) =>
            h.div(
              h.button.attrs({ id: "before", type: "button" }).children(
                "Before"
              ),
              menu.trigger({ element: h.button.attr("id", "trigger") })
                .children(
                  "Edit"
                ),
              h.props.viewport
                ? menu.trigger({
                  element: h.button.attr("id", "trigger-2"),
                  openOnHover: true,
                  delay: 0,
                  closeDelay: 300
                })
                  .children("View")
                : null,
              h.props.viewport
                ? menu.trigger({
                  element: h.button.attr("id", "trigger-3"),
                  disabled: true
                }).children("Off")
                : null,
              menu.positioner(h.div.attr("id", "positioner")).children(
                menu.popup(h.div).children(
                  h.props.viewport
                    ? menu.viewport(h.div.attr("id", "viewport")).children(
                      h.span.children("Content")
                    )
                    : null,
                  h.props.filter
                    ? menu.input(h.input.attr("data-testid", "input"))
                    : null,
                  menu.item({
                    element: h.div.attr("data-testid", "copy"),
                    value: "copy"
                  }).children("Copy"),
                  menu.item({
                    element: h.div.attr("data-testid", "cut"),
                    value: "cut"
                  }).children("Cut"),
                  menu.item({
                    element: h.div.attr("data-testid", "paste"),
                    value: "paste"
                  }).children("Paste"),
                  DirectionProvider(h, {
                    props: { direction: h.props.rtlShare ? "rtl" : "ltr" },
                    view: () =>
                      Menu(h, {
                        props: {
                          open: model.share,
                          items: shareItems,
                          parentItem: "share",
                          id: "share-menu",
                          closeParentOnEsc: h.props.closeParentOnEsc,
                          closeDelay: h.props.shareCloseDelay
                        },
                        onEmit: {
                          RequestedOpen: ({ reason }) =>
                            Message.RequestedOpen({
                              menu: "share",
                              reason,
                              triggerId: null
                            }),
                          RequestedClose: ({ reason }) => Message.RequestedClose({ menu: "share", reason }),
                          Picked: ({ value }) => Message.Picked({ menu: "share", value }),
                          Highlighted: () => undefined,
                          RequestedQuery: () => undefined,
                          Settled: () => undefined
                        },
                        view: (share) =>
                          h.div(
                            menu.item({
                              element: share.submenuTrigger(
                                h.div.attr("data-testid", "share")
                              ),
                              value: "share"
                            })
                              .children("Share"),
                            share.positioner(
                              h.div.attr("id", "share-positioner")
                            )
                              .children(
                                share.popup(h.div).children(
                                  share.item({
                                    element: h.div.attr("data-testid", "email"),
                                    value: "email"
                                  }).children("Email"),
                                  share.item({
                                    element: h.div.attr("data-testid", "link"),
                                    value: "link"
                                  }).children("Copy link")
                                )
                              )
                          )
                      })
                  }),
                  h.props.filter
                    ? menu.empty(h.div.attr("data-testid", "empty"))?.children(
                      "No matches"
                    )
                    : null
                )
              ),
              h.button.attrs({ id: "after", type: "button" }).children("After")
            )
        })
    })
})

const mountPage = Effect.fnUntraced(function*(
  config: Partial<Config> = {},
  into: typeof container = container
) {
  yield* popovers
  yield* geometry
  rects.set("trigger", { x: 100, y: 100, width: 80, height: 30 })
  const app = yield* into
  const root = yield* BrowserHost.mountEffect(Page, {
    filter: false,
    viewport: false,
    closeParentOnEsc: false,
    refuseClose: false,
    shareDisabled: false,
    rtlRoot: false,
    rtlShare: false,
    ...config
  }, app)
  yield* tick
  return { app, root, log: () => root.model()?.log ?? [] }
})

const item = (value: string) => document.querySelector<HTMLElement>("[data-testid=" + value + "]")!
const keydown = (
  target: Element,
  key: string,
  init: KeyboardEventInit = {}
) => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init
  })
  target.dispatchEvent(event)
  return event
}
const mousedown = (target: Element) => {
  target.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      isPrimary: true,
      pointerType: "mouse",
      button: 0
    })
  )
  return target.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })
  )
}
const shown = (id: string) => byId(id).matches(":popover-open")
const popupOf = (positioner: string) => byId(positioner).querySelector<HTMLElement>("[data-menu-popup]")!

describe("Menu in a document", { concurrent: false }, () => {
  it.effect("opens from the keyboard onto the first enabled item, moves focus across disabled items right away, and returns focus on Enter", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const trigger = byId("trigger")
      trigger.focus()
      // Send input before the next task to expose delayed focus updates.
      const microtask = Effect.promise(() => Promise.resolve())
      keydown(trigger, "ArrowDown")
      yield* microtask
      Assert.isTrue(shown("positioner"))
      Assert.strictEquals(document.activeElement, item("copy"))
      keydown(item("copy"), "ArrowDown")
      yield* microtask
      Assert.strictEquals(document.activeElement, item("cut"))
      Assert.strictEquals(item("cut").getAttribute("aria-disabled"), "true")
      keydown(item("cut"), "Enter")
      yield* tick
      Assert.isTrue(shown("positioner"))
      keydown(item("cut"), "ArrowDown")
      yield* tick
      keydown(item("paste"), "Enter")
      yield* tick
      Assert.equals(log(), [
        "root RequestedOpen list-navigation",
        "root Picked paste",
        "root RequestedClose item-press"
      ])
      Assert.strictEquals(document.activeElement, trigger)
    }))

  it.effect("typing focuses a disabled item without letting Enter pick it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const trigger = byId("trigger")
      trigger.focus()
      keydown(trigger, "ArrowDown")
      yield* tick
      keydown(item("copy"), "c")
      yield* tick
      Assert.strictEquals(document.activeElement, item("cut"))
      Assert.strictEquals(item("cut").getAttribute("aria-disabled"), "true")
      keydown(item("cut"), "Enter")
      yield* tick
      Assert.isTrue(shown("positioner"))
      Assert.equals(log(), ["root RequestedOpen list-navigation"])
    }))

  it.effect("Escape gives focus back to the trigger as the close starts, and the popup is inert through its exit", () =>
    Effect.gen(function*() {
      yield* holdExits
      yield* mountPage()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      Assert.isNull(popupOf("positioner").closest("[inert]"))
      keydown(item("copy"), "Escape")
      yield* tick
      Assert.isTrue(shown("positioner"))
      Assert.notNull(popupOf("positioner").closest("[inert]"))
      Assert.strictEquals(document.activeElement, byId("trigger"))
    }))

  it.effect("Escape, outside press and Tab close it, and mouse open focuses the popup", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "Escape")
      yield* tick
      Assert.isFalse(shown("positioner"))
      Assert.strictEquals(document.activeElement, byId("trigger"))
      mousedown(byId("trigger"))
      yield* tick
      Assert.strictEquals(document.activeElement, popupOf("positioner"))
      Assert.isNull(document.querySelector("[data-highlighted]"))
      mousedown(byId("after"))
      yield* tick
      Assert.isFalse(shown("positioner"))
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "Tab")
      yield* tick
      Assert.equals(log(), [
        "root RequestedOpen list-navigation",
        "root RequestedClose escape-key",
        "root RequestedOpen trigger-press",
        "root RequestedClose outside-press",
        "root RequestedOpen list-navigation",
        "root RequestedClose focus-out"
      ])
    }))

  it.effect("Escape and Tab ask once to close, and a refused close leaves the popup open and interactive", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ refuseClose: true, filter: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      Assert.isTrue(keydown(item("input"), "Escape").defaultPrevented)
      yield* tick
      keydown(item("input"), "Tab")
      yield* tick
      Assert.equals(log(), [
        "root RequestedOpen list-navigation",
        "root RequestedClose escape-key",
        "root RequestedClose focus-out"
      ])
      Assert.isTrue(shown("positioner"))
      Assert.isNull(popupOf("positioner").closest("[inert]"))
      item("copy").focus()
      keydown(item("copy"), "Enter")
      yield* tick
      Assert.isTrue(shown("positioner"))
      Assert.equals(log().slice(-2), [
        "root Picked copy",
        "root RequestedClose item-press"
      ])
    }))

  it.effect("Escape on the page closes a menu that hovering opened, unless something already handled it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ viewport: true })
      mouse(byId("trigger-2"), "mouseenter")
      yield* TestClock.adjust("1 millis")
      yield* tick
      Assert.isTrue(shown("positioner"))
      Assert.strictEquals(document.activeElement, document.body)
      const handled = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true
      })
      document.body.addEventListener(
        "keydown",
        (event) => event.preventDefault(),
        { once: true }
      )
      document.body.dispatchEvent(handled)
      yield* tick
      Assert.isTrue(shown("positioner"))
      Assert.isTrue(keydown(document.body, "Escape").defaultPrevented)
      yield* tick
      Assert.isFalse(shown("positioner"))
      Assert.equals(log(), [
        "root RequestedOpen trigger-hover from trigger-2",
        "root RequestedClose escape-key"
      ])
    }))

  it.effect("a submenu opens with ArrowRight, closes with ArrowLeft or sibling hover, and a pick closes both", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "End")
      yield* tick
      const share = item("share")
      Assert.strictEquals(document.activeElement, share)
      Assert.strictEquals(share.getAttribute("aria-haspopup"), "menu")
      Assert.strictEquals(share.getAttribute("aria-expanded"), "false")
      keydown(share, "ArrowRight")
      yield* tick
      Assert.isTrue(shown("share-positioner"))
      Assert.strictEquals(share.getAttribute("aria-expanded"), "true")
      Assert.strictEquals(document.activeElement, item("email"))
      Assert.strictEquals(
        popupOf("share-positioner").getAttribute("aria-labelledby"),
        share.id
      )
      keydown(item("email"), "ArrowLeft")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.isTrue(shown("positioner"))
      Assert.strictEquals(document.activeElement, share)
      keydown(share, "ArrowRight")
      yield* tick
      mouse(item("paste"), "mouseenter")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      keydown(share, "Enter")
      yield* tick
      Assert.strictEquals(document.activeElement, item("email"))
      Assert.isFalse(
        keydown(item("email"), "Escape", { ctrlKey: true }).defaultPrevented
      )
      yield* tick
      Assert.isTrue(shown("share-positioner"))
      Assert.isTrue(shown("positioner"))
      Assert.strictEquals(document.activeElement, item("email"))
      keydown(item("email"), "Escape")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.isTrue(shown("positioner"))
      keydown(share, "Enter")
      yield* tick
      keydown(item("email"), "Enter")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.isFalse(shown("positioner"))
      Assert.equals(log(), [
        "root RequestedOpen list-navigation",
        "share RequestedOpen list-navigation",
        "share RequestedClose list-navigation",
        "share RequestedOpen list-navigation",
        "share RequestedClose sibling-open",
        "share RequestedOpen trigger-press",
        "share RequestedClose escape-key",
        "share RequestedOpen trigger-press",
        "root RequestedClose item-press",
        "share Picked email",
        "share RequestedClose item-press"
      ])
    }))

  it.effect("a disabled submenu trigger opens its submenu with no key, press or hover", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ shareDisabled: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "End")
      yield* tick
      const share = item("share")
      Assert.strictEquals(document.activeElement, share)
      for (const key of ["ArrowRight", "Enter", " "]) keydown(share, key)
      mousedown(share)
      share.click()
      mouse(share, "mouseenter")
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 150)))
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.equals(log(), ["root RequestedOpen list-navigation"])
    }))

  it.effect("Escape in a submenu with closeParentOnEsc closes the whole menu and returns focus to the trigger", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ closeParentOnEsc: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "End")
      yield* tick
      keydown(item("share"), "ArrowRight")
      yield* tick
      keydown(item("email"), "Escape")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.isFalse(shown("positioner"))
      Assert.strictEquals(document.activeElement, byId("trigger"))
      Assert.equals(log().slice(-2), [
        "root RequestedClose escape-key",
        "share RequestedClose escape-key"
      ])
    }))

  it.effect("filtering keeps focus in the input, hides what doesn't match, and Enter picks the highlighted item", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ filter: true })
      mousedown(byId("trigger"))
      yield* tick
      const input = item("input") as HTMLInputElement
      Assert.strictEquals(document.activeElement, input)
      Assert.strictEquals(
        popupOf("positioner").getAttribute("role"),
        "presentation"
      )
      input.value = "pa"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      Assert.isTrue(item("copy").hidden)
      Assert.isFalse(item("paste").hidden)
      Assert.isTrue(keydown(input, "ArrowDown").defaultPrevented)
      yield* tick
      Assert.strictEquals(document.activeElement, input)
      Assert.strictEquals(
        input.getAttribute("aria-activedescendant"),
        item("paste").id
      )
      input.value = "zz"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      Assert.notNull(document.querySelector("[data-testid=empty]"))
      input.value = "pas"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      keydown(input, "ArrowDown")
      yield* tick
      Assert.isFalse(keydown(input, "Enter", { ctrlKey: true }).defaultPrevented)
      Assert.isFalse(keydown(input, "Escape", { ctrlKey: true }).defaultPrevented)
      yield* tick
      keydown(input, "Enter")
      yield* tick
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "root Picked paste",
        "root RequestedClose item-press"
      ])
    }))

  it.effect("a filtered menu opens a submenu under another direction with its own key, and the submenu's keys follow the submenu", () =>
    Effect.forEach([false, true], (rtlRoot) =>
      Effect.gen(function*() {
        // Share's direction is the parent's reversed, so one key both opens
        // and closes it.
        const key = rtlRoot ? "ArrowLeft" : "ArrowRight"
        const { log } = yield* mountPage({
          filter: true,
          rtlRoot,
          rtlShare: !rtlRoot
        })
        mousedown(byId("trigger"))
        yield* tick
        const input = item("input") as HTMLInputElement
        input.value = "sh"
        input.dispatchEvent(new Event("input", { bubbles: true }))
        yield* tick
        keydown(input, "ArrowDown")
        yield* tick
        Assert.strictEquals(
          input.getAttribute("aria-activedescendant"),
          item("share").id
        )
        input.setSelectionRange(2, 2)
        // The parent's direction opens it.
        Assert.isTrue(keydown(input, key).defaultPrevented)
        yield* tick
        Assert.isTrue(shown("share-positioner"))
        Assert.strictEquals(document.activeElement, item("email"))
        // The submenu's direction closes it.
        keydown(item("email"), key)
        yield* tick
        Assert.isFalse(shown("share-positioner"))
        Assert.equals(log(), [
          "root RequestedOpen trigger-press",
          "share RequestedOpen list-navigation",
          "share RequestedClose list-navigation"
        ])
      }).pipe(Effect.scoped)))

  it.effect("releasing an opening press outside cancels it, and releasing over an item picks it after 200ms", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      mousedown(byId("trigger"))
      yield* tick
      byId("after").dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          button: 0,
          clientX: 900,
          clientY: 700
        })
      )
      yield* tick
      Assert.isFalse(shown("positioner"))
      mousedown(byId("trigger"))
      yield* tick
      item("copy").dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, button: 0 })
      )
      yield* tick
      Assert.isTrue(shown("positioner"))
      mousedown(byId("trigger"))
      yield* tick
      mousedown(byId("trigger"))
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 250)))
      item("paste").dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, button: 0 })
      )
      yield* tick
      Assert.isFalse(shown("positioner"))
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "root RequestedClose cancel-open",
        "root RequestedOpen trigger-press",
        "root RequestedClose trigger-press",
        "root RequestedOpen trigger-press",
        "root Picked paste",
        "root RequestedClose item-press"
      ])
    }))

  it.effect("a modal menu blocks and hides the page behind it but for the trigger, once it is cut", () =>
    Effect.gen(function*() {
      yield* mountPage()
      mousedown(byId("trigger"))
      yield* tick
      const blocker = byId("positioner").querySelector<HTMLElement>(
        "[data-menu-blocker]"
      )!
      Assert.notNull(blocker)
      Assert.includes(blocker.style.getPropertyValue("clip-path"), "100px 100px")
      Assert.isFalse(blocker.inert)
      Assert.strictEquals(document.body.style.overflowY, "hidden")
      Assert.strictEquals(byId("before").getAttribute("aria-hidden"), "true")
      Assert.isNull(byId("trigger").closest("[aria-hidden]"))
      Assert.isNull(byId("positioner").closest("[aria-hidden]"))
      keydown(item("copy"), "Escape")
      yield* tick
      Assert.strictEquals(document.body.style.overflowY, "")
      Assert.isTrue(blocker.inert)
      Assert.isNull(byId("before").getAttribute("aria-hidden"))
    }))

  it.effect("driven from the parent window in an iframe, a modal menu stays open as its trigger takes focus, and a backdrop press closes it", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({}, inIframe)
      const doc = app.ownerDocument
      mousedown(byId("trigger", doc))
      yield* tick
      byId("trigger", doc).focus()
      yield* tick
      const blocker = byId("positioner", doc).querySelector<HTMLElement>(
        "[data-menu-blocker]"
      )!
      Assert.isFalse(blocker.inert)
      Assert.isFalse(mousedown(blocker))
      yield* tick
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "root RequestedClose outside-press"
      ])
    }))

  it.effect("drawn in place, the menu isn't modal, and its submenu is drawn in place too", () =>
    Effect.gen(function*() {
      yield* mountPage({ topLayer: false })
      const positioner = byId("positioner")
      Assert.isTrue(positioner.hidden)
      mousedown(byId("trigger"))
      yield* tick
      Assert.isFalse(positioner.hidden)
      Assert.isFalse(positioner.hasAttribute("popover"))
      Assert.strictEquals(document.body.style.overflowY, "")
      Assert.isFalse(byId("share-positioner").hasAttribute("popover"))
    }))

  it.effect("the positioner lets the pointer through until its first frames, before it may be placed", () =>
    Effect.gen(function*() {
      yield* mountPage()
      const styles: Array<string> = []
      const observer = new MutationObserver(() => styles.push(byId("positioner").style.pointerEvents))
      observer.observe(byId("positioner"), {
        attributes: true,
        attributeFilter: ["style"]
      })
      mousedown(byId("trigger"))
      yield* tick
      observer.disconnect()
      Assert.contains(styles, "none")
      Assert.strictEquals(byId("positioner").style.pointerEvents, "")
    }))

  it.effect("a menu that becomes modal while open keeps its popup and blocks the page but for the trigger", () =>
    Effect.gen(function*() {
      const { root } = yield* mountPage()
      root.send(Message.ChangedModal({ modal: false }))
      mousedown(byId("trigger"))
      yield* tick
      Assert.isNull(byId("positioner").querySelector("[data-menu-blocker]"))
      const popup = popupOf("positioner")
      root.send(Message.ChangedModal({ modal: true }))
      yield* tick
      Assert.strictEquals(popupOf("positioner"), popup)
      const blocker = byId("positioner").querySelector<HTMLElement>(
        "[data-menu-blocker]"
      )!
      Assert.isFalse(blocker.inert)
      Assert.includes(blocker.style.getPropertyValue("clip-path"), "100px 100px")
    }))

  it.effect("the viewport keeps the previous content while the popup moves to another trigger", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ viewport: true })
      rects.set("trigger-2", { x: 300, y: 100, width: 80, height: 30 })
      mousedown(byId("trigger"))
      yield* tick
      const viewport = byId("viewport")
      Assert.strictEquals(viewport.children.length, 1)
      Assert.isTrue(viewport.children[0]!.hasAttribute("data-current"))
      mousedown(byId("trigger-2"))
      yield* tick
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "root RequestedOpen trigger-press from trigger-2"
      ])
      Assert.strictEquals(
        byId("trigger-2").getAttribute("aria-expanded"),
        "true"
      )
      Assert.strictEquals(byId("trigger").getAttribute("aria-expanded"), "false")
      Assert.strictEquals(
        viewport.getAttribute("data-activation-direction"),
        "right "
      )
      Assert.strictEquals(
        byId("positioner").getAttribute("data-instant"),
        "trigger-change"
      )
      Assert.isNull(viewport.querySelector("[data-previous]"))
      Assert.isFalse(viewport.hasAttribute("data-transitioning"))
      Assert.strictEquals(viewport.querySelectorAll("[data-current]").length, 1)
      Assert.strictEquals(viewport.textContent, "Content")
      keydown(popupOf("positioner"), "ArrowDown")
      yield* tick
      Assert.strictEquals(viewport.textContent, "Content")
    }))

  it.effect("each trigger has its own hover settings, and hovering another trigger moves an open menu to it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ viewport: true })
      mouse(byId("trigger"), "mouseenter")
      yield* TestClock.adjust("200 millis")
      yield* tick
      mousedown(byId("trigger-3"))
      yield* tick
      Assert.isFalse(shown("positioner"))
      Assert.isTrue(byId("trigger-3").hasAttribute("disabled"))
      mousedown(byId("trigger"))
      yield* tick
      mouse(byId("trigger-2"), "mouseenter")
      yield* tick
      Assert.strictEquals(
        byId("trigger-2").getAttribute("aria-expanded"),
        "true"
      )
      document.body.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 900,
          clientY: 700
        })
      )
      yield* TestClock.adjust("200 millis")
      yield* tick
      Assert.isTrue(shown("positioner"))
      yield* TestClock.adjust("100 millis")
      yield* tick
      Assert.isFalse(shown("positioner"))
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "root RequestedOpen trigger-hover from trigger-2",
        "root RequestedClose trigger-hover"
      ])
    }))

  it.effect("hovering a submenu trigger opens it, and the pointer can cross to it through the safe triangle", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      rects.set("share", { x: 100, y: 100, width: 80, height: 30 })
      rects.set("share-positioner", { x: 300, y: 80, width: 150, height: 100 })
      mousedown(byId("trigger"))
      yield* tick
      const share = item("share")
      mouse(share, "mouseenter")
      yield* TestClock.adjust("100 millis")
      yield* tick
      Assert.isTrue(shown("share-positioner"))
      Assert.strictEquals(document.activeElement, share)
      share.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          clientX: 180,
          clientY: 115
        })
      )
      document.body.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 250,
          clientY: 120
        })
      )
      yield* TestClock.adjust("10 millis")
      yield* tick
      Assert.isTrue(shown("share-positioner"))
      Assert.strictEquals(popupOf("positioner").style.pointerEvents, "none")
      mouse(item("paste"), "mouseenter", 250, 120)
      yield* tick
      Assert.isFalse(item("paste").hasAttribute("data-highlighted"))
      Assert.isTrue(shown("share-positioner"))
      item("email").dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 320,
          clientY: 100
        })
      )
      yield* tick
      Assert.strictEquals(popupOf("positioner").style.pointerEvents, "")
      document.body.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 900,
          clientY: 700
        })
      )
      yield* TestClock.adjust("10 millis")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.isTrue(shown("positioner"))
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "share RequestedOpen trigger-hover",
        "share RequestedClose trigger-hover"
      ])
    }))

  it.effect("a key on a hover-opened submenu's trigger focuses its first enabled item and keeps it open when the pointer leaves", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ shareCloseDelay: 50 })
      mousedown(byId("trigger"))
      yield* tick
      const share = item("share")
      for (const [index, key] of (["ArrowRight", "Enter", " "] as const).entries()) {
        mouse(share, "mouseenter")
        yield* TestClock.adjust("100 millis")
        yield* tick
        Assert.strictEquals(document.activeElement, share)
        if (index > 0) {
          mouse(document.body, "mousemove", 900, 700)
          yield* tick
        }
        keydown(share, key)
        yield* TestClock.adjust("50 millis")
        yield* tick
        if (key === " ") {
          item("email").dispatchEvent(
            new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true })
          )
        }
        mouse(document.body, "mousemove", 910, 710)
        yield* TestClock.adjust("50 millis")
        yield* tick
        Assert.isTrue(shown("share-positioner"))
        Assert.strictEquals(document.activeElement, item("email"))
        share.focus()
        keydown(share, key)
        yield* tick
        Assert.isTrue(shown("share-positioner"))
        Assert.strictEquals(document.activeElement, item("email"))
        keydown(item("email"), "ArrowLeft")
        yield* tick
      }
      Assert.equals(log(), [
        "root RequestedOpen trigger-press",
        "share RequestedOpen trigger-hover",
        "share RequestedClose list-navigation",
        "share RequestedOpen trigger-hover",
        "share RequestedClose list-navigation",
        "share RequestedOpen trigger-hover",
        "share RequestedClose list-navigation"
      ])
    }))

  it.effect("a tap on a MenuTrigger leaves the resting mouse's hover to finish", () =>
    Effect.gen(function*() {
      const Rested = UiSchema.TaggedEnum({ Rested: {} })
      const Detached = Html.component({
        name: "Detached",
        model: Schema.Number,
        message: Rested
      }).make({
        init: () => 0,
        update: { Rested: ($) => $.model + 1 },
        view: (h) =>
          MenuTrigger(h, {
            element: h.button.attr("id", "detached"),
            props: { open: false, popupId: "menu", delay: 0 },
            onHover: Rested.Rested()
          })
      })
      const root = yield* BrowserHost.mountEffect(
        Detached,
        {},
        yield* container
      )
      yield* tick
      const trigger = byId("detached")
      mouse(trigger, "mouseenter")
      for (const type of ["pointerenter", "pointerleave"]) {
        trigger.dispatchEvent(new PointerEvent(type, { pointerType: "touch" }))
      }
      yield* tick
      Assert.strictEquals(root.model(), 1)
    }).pipe(Effect.scoped))
})
