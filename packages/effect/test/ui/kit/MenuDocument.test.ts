// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Dialog, DirectionProvider, Menu, MenuEvents, type MenuItem, MenuTrigger, Tooltip } from "effect/ui/kit"
import { byId, click, container, holdExits, inIframe, mouse, popovers, press, tick } from "./utils/document.ts"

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
  separateShareMenu: Schema.optional(Schema.Boolean),
  linkSubmenu: Schema.optional(Schema.Literals(["default", "close-share-on-pick"])),
  filter: Schema.Boolean,
  viewport: Schema.Boolean,
  closeParentOnEsc: Schema.Boolean,
  refuseClose: Schema.Boolean,
  refuseShare: Schema.optional(Schema.Boolean),
  highlightItemOnHover: Schema.optional(Schema.Boolean),
  shareDisabled: Schema.Boolean,
  rtlRoot: Schema.Boolean,
  rtlShare: Schema.Boolean,
  topLayer: Schema.optional(Schema.Boolean),
  shareCloseDelay: Schema.optional(Schema.Number),
  dialog: Schema.optional(Schema.Boolean)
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
  ChangedModal: { modal: Schema.Boolean },
  RemovedItem: { value: Schema.String },
  RequestedCloseDialog: { reason: Schema.String }
})

const Submenu = Html.component({
  name: "Submenu",
  props: Schema.Struct({ parentItem: Schema.String, value: Schema.String }),
  model: Schema.Boolean,
  message: MenuEvents,
  events: Schema.String
}).make({
  init: () => false,
  update: {
    RequestedOpen: () => true,
    RequestedClose: () => false,
    Highlighted: ($) => $.model,
    RequestedQuery: ($) => $.model,
    Settled: ($) => $.model,
    Picked: ($, { value }) => $.emit(value)
  },
  view: (h, open) => {
    const { parentItem, value } = h.props
    return Menu(h, {
      props: { open, items: [{ value, label: value }], parentItem },
      onEmit: (event) => event,
      view: (menu) =>
        h.div(
          menu.submenuTrigger(h.div.attr("data-testid", parentItem)).children(parentItem),
          menu.positioner(h.div.attr("id", parentItem + "-positioner")).children(
            menu.popup(h.div).children(
              menu.item({ element: h.div.attr("data-testid", value), value }).children(value)
            )
          )
        )
    })
  }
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
    removed: Schema.Array(Schema.String),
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
    removed: [],
    log: []
  }),
  update: {
    RequestedOpen: ($, { menu, reason, triggerId }) => ({
      ...$.model,
      [menu === "root" ? "open" : "share"]: menu === "root" || $.props.refuseShare !== true,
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
      share: menu === "link" && $.props.linkSubmenu === "close-share-on-pick" ? false : $.model.share,
      log: [...$.model.log, menu + " Picked " + value]
    }),
    RequestedQuery: ($, { query }) => ({ ...$.model, query }),
    ChangedModal: ($, { modal }) => ({ ...$.model, modal }),
    RemovedItem: ($, { value }) => ({ ...$.model, removed: [...$.model.removed, value] }),
    RequestedCloseDialog: ($, { reason }) => ({
      ...$.model,
      log: [...$.model.log, "RequestedCloseDialog " + reason]
    })
  },
  view: (h, model) => {
    const content = DirectionProvider(h, {
      props: { direction: h.props.rtlRoot ? "rtl" : "ltr" },
      view: () =>
        Menu(h, {
          props: {
            open: model.open,
            items: (h.props.shareDisabled
              ? items.map((item) => item.value === "share" ? { ...item, disabled: true } : item)
              : items).filter((item) => !model.removed.includes(item.value)),
            id: "menu",
            modal: model.modal,
            topLayer: h.props.topLayer,
            highlightItemOnHover: h.props.highlightItemOnHover,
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
                  !model.removed.includes("copy")
                    ? menu.item({
                      element: h.div.attr("data-testid", "copy"),
                      value: "copy"
                    }).children("Copy")
                    : null,
                  !model.removed.includes("cut")
                    ? menu.item({
                      element: h.div.attr("data-testid", "cut"),
                      value: "cut"
                    }).children("Cut")
                    : null,
                  !model.removed.includes("paste")
                    ? menu.item({
                      element: h.div.attr("data-testid", "paste"),
                      value: "paste"
                    }).children("Paste")
                    : null,
                  h.props.separateShareMenu && model.open && Submenu(h, {
                    props: { parentItem: "share", value: "email" },
                    onEmit: (value) => Message.Picked({ menu: "share", value })
                  }),
                  !h.props.separateShareMenu && DirectionProvider(h, {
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
                                  h.props.linkSubmenu
                                    ? model.share && Submenu(h, {
                                      props: { parentItem: "link", value: "copy-link" },
                                      onEmit: (value) => Message.Picked({ menu: "link", value })
                                    })
                                    : share.item({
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
    return h.props.dialog
      ? Dialog(h, {
        props: { open: true },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: ({ reason }) => Message.RequestedCloseDialog({ reason }),
          Settled: () => undefined
        },
        view: (dialog) =>
          h.div(
            dialog.portal(h.div)?.children(
              dialog.backdrop(h.div.attr("id", "backdrop")),
              dialog.popup(h.div).children(content)
            )
          )
      })
      : content
  }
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
/** Puts a still mouse over `target`, as when `target` renders under it. */
const rest = (target: Element, y = 0) => {
  mouse(target, "mouseover", 0, y)
  mouse(target, "mouseenter", 0, y)
  mouse(target, "mousemove", 0, y)
}
/** Moves the mouse onto `target` and then within it, since entering alone doesn't count as hovering. */
const hover = (target: Element) => {
  rest(target)
  mouse(target, "mousemove", 0, 4)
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
      assert.isTrue(shown("positioner"))
      assert.strictEqual(document.activeElement, item("copy"))
      keydown(item("copy"), "ArrowDown")
      yield* microtask
      assert.strictEqual(document.activeElement, item("cut"))
      assert.strictEqual(item("cut").getAttribute("aria-disabled"), "true")
      keydown(item("cut"), "Enter")
      yield* tick
      assert.isTrue(shown("positioner"))
      keydown(item("cut"), "ArrowDown")
      yield* tick
      keydown(item("paste"), "Enter")
      yield* tick
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "root Picked paste",
        "root RequestedClose item-press"
      ])
      assert.strictEqual(document.activeElement, trigger)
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
      assert.strictEqual(document.activeElement, item("cut"))
      assert.strictEqual(item("cut").getAttribute("aria-disabled"), "true")
      keydown(item("cut"), "Enter")
      yield* tick
      assert.isTrue(shown("positioner"))
      assert.deepStrictEqual(log(), ["root RequestedOpen list-navigation"])
    }))

  it.effect("Escape gives focus back to the trigger as the close starts, and the popup is inert through its exit", () =>
    Effect.gen(function*() {
      yield* holdExits
      yield* mountPage()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      assert.isNull(popupOf("positioner").closest("[inert]"))
      keydown(item("copy"), "Escape")
      yield* tick
      assert.isTrue(shown("positioner"))
      assert.isNotNull(popupOf("positioner").closest("[inert]"))
      assert.strictEqual(document.activeElement, byId("trigger"))
    }))

  it.effect("Escape, outside press and Tab close it, and mouse open focuses the popup", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "Escape")
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.strictEqual(document.activeElement, byId("trigger"))
      mousedown(byId("trigger"))
      yield* tick
      assert.strictEqual(document.activeElement, popupOf("positioner"))
      assert.isNull(document.querySelector("[data-highlighted]"))
      mousedown(byId("after"))
      yield* tick
      assert.isFalse(shown("positioner"))
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "Tab")
      yield* tick
      assert.deepStrictEqual(log(), [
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
      assert.isTrue(keydown(item("input"), "Escape").defaultPrevented)
      yield* tick
      keydown(item("input"), "Tab")
      yield* tick
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "root RequestedClose escape-key",
        "root RequestedClose focus-out"
      ])
      assert.isTrue(shown("positioner"))
      assert.isNull(popupOf("positioner").closest("[inert]"))
      item("copy").focus()
      keydown(item("copy"), "Enter")
      yield* tick
      assert.isTrue(shown("positioner"))
      assert.deepStrictEqual(log().slice(-2), [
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
      assert.isTrue(shown("positioner"))
      assert.strictEqual(document.activeElement, document.body)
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
      assert.isTrue(shown("positioner"))
      assert.isTrue(keydown(document.body, "Escape").defaultPrevented)
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.deepStrictEqual(log(), [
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
      assert.strictEqual(document.activeElement, share)
      assert.strictEqual(share.getAttribute("aria-haspopup"), "menu")
      assert.strictEqual(share.getAttribute("aria-expanded"), "false")
      keydown(share, "ArrowRight")
      yield* tick
      assert.isTrue(shown("share-positioner"))
      assert.strictEqual(share.getAttribute("aria-expanded"), "true")
      assert.strictEqual(document.activeElement, item("email"))
      assert.strictEqual(
        popupOf("share-positioner").getAttribute("aria-labelledby"),
        share.id
      )
      keydown(item("email"), "ArrowLeft")
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.isTrue(shown("positioner"))
      assert.strictEqual(document.activeElement, share)
      keydown(share, "ArrowRight")
      yield* tick
      hover(item("paste"))
      yield* tick
      assert.isFalse(shown("share-positioner"))
      keydown(share, "Enter")
      yield* tick
      assert.strictEqual(document.activeElement, item("email"))
      assert.isFalse(
        keydown(item("email"), "Escape", { ctrlKey: true }).defaultPrevented
      )
      yield* tick
      assert.isTrue(shown("share-positioner"))
      assert.isTrue(shown("positioner"))
      assert.strictEqual(document.activeElement, item("email"))
      keydown(item("email"), "Escape")
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.isTrue(shown("positioner"))
      keydown(share, "Enter")
      yield* tick
      keydown(item("email"), "Enter")
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.isFalse(shown("positioner"))
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "share RequestedOpen list-navigation",
        "share RequestedClose list-navigation",
        "share RequestedOpen list-navigation",
        "share RequestedClose sibling-open",
        "share RequestedOpen trigger-press",
        "share RequestedClose escape-key",
        "share RequestedOpen trigger-press",
        "share Picked email",
        "share RequestedClose item-press",
        "root RequestedClose item-press"
      ])
    }))

  it.effect("delivers a submenu pick once when closing the root unmounts the submenu", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ separateShareMenu: true })
      byId("trigger").click()
      yield* tick
      item("share").click()
      yield* tick
      assert.isTrue(shown("share-positioner"))
      item("email").click()
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.isNull(document.getElementById("share-positioner"))
      assert.deepStrictEqual(log(), [
        "root RequestedOpen trigger-press",
        "share Picked email",
        "root RequestedClose item-press"
      ])
    }))

  for (const linkSubmenu of ["default", "close-share-on-pick"] as const) {
    it.effect(
      "a nested pick closes the root when the middle menu " +
        (linkSubmenu === "default" ? "waits for dismissal" : "closes on Picked"),
      () =>
        Effect.gen(function*() {
          const { log } = yield* mountPage({ linkSubmenu })
          byId("trigger").click()
          yield* tick
          item("share").click()
          yield* tick
          item("link").click()
          yield* tick
          assert.isTrue(shown("link-positioner"))
          item("copy-link").click()
          yield* tick
          assert.isFalse(shown("positioner"))
          assert.isFalse(shown("share-positioner"))
          assert.isNull(document.getElementById("link-positioner"))
          assert.deepStrictEqual(log(), [
            "root RequestedOpen trigger-press",
            "share RequestedOpen trigger-press",
            "link Picked copy-link",
            ...(linkSubmenu === "default" ? ["share RequestedClose item-press"] : []),
            "root RequestedClose item-press"
          ])
        })
    )
  }

  it.effect("a disabled submenu trigger opens its submenu with no key, press or hover", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ shareDisabled: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "End")
      yield* tick
      const share = item("share")
      assert.strictEqual(document.activeElement, share)
      for (const key of ["ArrowRight", "Enter", " "]) keydown(share, key)
      mousedown(share)
      share.click()
      hover(share)
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 150)))
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.deepStrictEqual(log(), ["root RequestedOpen list-navigation"])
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
      assert.isFalse(shown("share-positioner"))
      assert.isFalse(shown("positioner"))
      assert.strictEqual(document.activeElement, byId("trigger"))
      assert.deepStrictEqual(log().slice(-2), [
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
      assert.strictEqual(document.activeElement, input)
      assert.strictEqual(
        popupOf("positioner").getAttribute("role"),
        "presentation"
      )
      input.value = "pa"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      assert.isTrue(item("copy").hidden)
      assert.isFalse(item("paste").hidden)
      assert.isTrue(keydown(input, "ArrowDown").defaultPrevented)
      yield* tick
      assert.strictEqual(document.activeElement, input)
      assert.strictEqual(
        input.getAttribute("aria-activedescendant"),
        item("paste").id
      )
      input.value = "zz"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      assert.isNotNull(document.querySelector("[data-testid=empty]"))
      input.value = "pas"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      keydown(input, "ArrowDown")
      yield* tick
      assert.isFalse(keydown(input, "Enter", { ctrlKey: true }).defaultPrevented)
      assert.isFalse(keydown(input, "Escape", { ctrlKey: true }).defaultPrevented)
      yield* tick
      keydown(input, "Enter")
      yield* tick
      assert.deepStrictEqual(log(), [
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
        assert.strictEqual(
          input.getAttribute("aria-activedescendant"),
          item("share").id
        )
        input.setSelectionRange(2, 2)
        // The parent's direction opens it.
        assert.isTrue(keydown(input, key).defaultPrevented)
        yield* tick
        assert.isTrue(shown("share-positioner"))
        assert.strictEqual(document.activeElement, item("email"))
        // The submenu's direction closes it.
        keydown(item("email"), key)
        yield* tick
        assert.isFalse(shown("share-positioner"))
        assert.deepStrictEqual(log(), [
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
      assert.isFalse(shown("positioner"))
      mousedown(byId("trigger"))
      yield* tick
      item("copy").dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, button: 0 })
      )
      yield* tick
      assert.isTrue(shown("positioner"))
      mousedown(byId("trigger"))
      yield* tick
      mousedown(byId("trigger"))
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 250)))
      item("paste").dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, button: 0 })
      )
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.deepStrictEqual(log(), [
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
      assert.isNotNull(blocker)
      assert.include(blocker.style.getPropertyValue("clip-path"), "100px 100px")
      assert.isFalse(blocker.inert)
      assert.strictEqual(document.body.style.overflowY, "hidden")
      assert.strictEqual(byId("before").getAttribute("aria-hidden"), "true")
      assert.isNull(byId("trigger").closest("[aria-hidden]"))
      assert.isNull(byId("positioner").closest("[aria-hidden]"))
      keydown(item("copy"), "Escape")
      yield* tick
      assert.strictEqual(document.body.style.overflowY, "")
      assert.isTrue(blocker.inert)
      assert.isNull(byId("before").getAttribute("aria-hidden"))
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
      assert.isFalse(blocker.inert)
      assert.isFalse(mousedown(blocker))
      yield* tick
      assert.deepStrictEqual(log(), [
        "root RequestedOpen trigger-press",
        "root RequestedClose outside-press"
      ])
    }))

  it.effect("drawn in place, the menu isn't modal, and its submenu is drawn in place too", () =>
    Effect.gen(function*() {
      yield* mountPage({ topLayer: false })
      const positioner = byId("positioner")
      assert.isTrue(positioner.hidden)
      mousedown(byId("trigger"))
      yield* tick
      assert.isFalse(positioner.hidden)
      assert.isFalse(positioner.hasAttribute("popover"))
      assert.strictEqual(document.body.style.overflowY, "")
      assert.isFalse(byId("share-positioner").hasAttribute("popover"))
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
      assert.include(styles, "none")
      assert.strictEqual(byId("positioner").style.pointerEvents, "")
    }))

  it.effect("a menu that becomes modal while open keeps its popup and blocks the page but for the trigger", () =>
    Effect.gen(function*() {
      const { root } = yield* mountPage()
      root.send(Message.ChangedModal({ modal: false }))
      mousedown(byId("trigger"))
      yield* tick
      assert.isNull(byId("positioner").querySelector("[data-menu-blocker]"))
      const popup = popupOf("positioner")
      root.send(Message.ChangedModal({ modal: true }))
      yield* tick
      assert.strictEqual(popupOf("positioner"), popup)
      const blocker = byId("positioner").querySelector<HTMLElement>(
        "[data-menu-blocker]"
      )!
      assert.isFalse(blocker.inert)
      assert.include(blocker.style.getPropertyValue("clip-path"), "100px 100px")
    }))

  it.effect("the viewport keeps the previous content while the popup moves to another trigger", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ viewport: true })
      rects.set("trigger-2", { x: 300, y: 100, width: 80, height: 30 })
      mousedown(byId("trigger"))
      yield* tick
      const viewport = byId("viewport")
      assert.strictEqual(viewport.children.length, 1)
      assert.isTrue(viewport.children[0]!.hasAttribute("data-current"))
      mousedown(byId("trigger-2"))
      yield* tick
      assert.deepStrictEqual(log(), [
        "root RequestedOpen trigger-press",
        "root RequestedOpen trigger-press from trigger-2"
      ])
      assert.strictEqual(
        byId("trigger-2").getAttribute("aria-expanded"),
        "true"
      )
      assert.strictEqual(byId("trigger").getAttribute("aria-expanded"), "false")
      assert.strictEqual(
        viewport.getAttribute("data-activation-direction"),
        "right "
      )
      assert.strictEqual(
        byId("positioner").getAttribute("data-instant"),
        "trigger-change"
      )
      assert.isNull(viewport.querySelector("[data-previous]"))
      assert.isFalse(viewport.hasAttribute("data-transitioning"))
      assert.strictEqual(viewport.querySelectorAll("[data-current]").length, 1)
      assert.strictEqual(viewport.textContent, "Content")
      keydown(popupOf("positioner"), "ArrowDown")
      yield* tick
      assert.strictEqual(viewport.textContent, "Content")
    }))

  it.effect("each trigger has its own hover settings, and hovering another trigger moves an open menu to it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ viewport: true })
      mouse(byId("trigger"), "mouseenter")
      yield* TestClock.adjust("200 millis")
      yield* tick
      mousedown(byId("trigger-3"))
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.isTrue(byId("trigger-3").hasAttribute("disabled"))
      mousedown(byId("trigger"))
      yield* tick
      mouse(byId("trigger-2"), "mouseenter")
      yield* tick
      assert.strictEqual(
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
      assert.isTrue(shown("positioner"))
      yield* TestClock.adjust("100 millis")
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.deepStrictEqual(log(), [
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
      hover(share)
      yield* TestClock.adjust("100 millis")
      yield* tick
      assert.isTrue(shown("share-positioner"))
      assert.strictEqual(document.activeElement, share)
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
      assert.isTrue(shown("share-positioner"))
      assert.strictEqual(popupOf("positioner").style.pointerEvents, "none")
      mouse(item("paste"), "mouseenter", 250, 120)
      yield* tick
      assert.isFalse(item("paste").hasAttribute("data-highlighted"))
      assert.isTrue(shown("share-positioner"))
      item("email").dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 320,
          clientY: 100
        })
      )
      yield* tick
      assert.strictEqual(popupOf("positioner").style.pointerEvents, "")
      document.body.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: 900,
          clientY: 700
        })
      )
      yield* TestClock.adjust("10 millis")
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.isTrue(shown("positioner"))
      assert.deepStrictEqual(log(), [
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
        hover(share)
        yield* TestClock.adjust("100 millis")
        yield* tick
        assert.strictEqual(document.activeElement, share)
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
        assert.isTrue(shown("share-positioner"))
        assert.strictEqual(document.activeElement, item("email"))
        share.focus()
        keydown(share, key)
        yield* tick
        assert.isTrue(shown("share-positioner"))
        assert.strictEqual(document.activeElement, item("email"))
        keydown(item("email"), "ArrowLeft")
        yield* tick
      }
      assert.deepStrictEqual(log(), [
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
      assert.strictEqual(root.model(), 1)
    }).pipe(Effect.scoped))

  it.effect("a still pointer leaves the keyboard highlight alone until it moves", () =>
    Effect.gen(function*() {
      yield* mountPage()
      const trigger = byId("trigger")
      trigger.focus()
      keydown(trigger, "ArrowDown")
      yield* tick
      assert.strictEqual(document.activeElement, item("copy"))
      rest(item("paste"), 20)
      yield* tick
      assert.strictEqual(document.activeElement, item("copy"))
      keydown(item("copy"), "ArrowDown")
      yield* tick
      assert.strictEqual(document.activeElement, item("cut"))
      mouse(item("paste"), "mousemove", 0, 24)
      yield* tick
      assert.strictEqual(document.activeElement, item("paste"))
    }))

  it.effect("a still pointer over a submenu trigger doesn't open it until pressed, even without hover highlighting", () =>
    Effect.gen(function*() {
      yield* mountPage({ highlightItemOnHover: false })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      const share = item("share")
      rest(share, 20)
      yield* tick
      yield* TestClock.adjust("200 millis")
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.strictEqual(document.activeElement, item("copy"))
      mousedown(share)
      yield* tick
      assert.strictEqual(document.activeElement, share)
      yield* TestClock.adjust("100 millis")
      yield* tick
      assert.isTrue(shown("share-positioner"))
    }))

  it.effect("a declined hover open isn't requested again when the parent menu closes", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ refuseShare: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      hover(item("share"))
      yield* tick
      yield* TestClock.adjust("100 millis")
      yield* tick
      keydown(item("share"), "Escape")
      yield* tick
      yield* TestClock.adjust("100 millis")
      yield* tick
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "share RequestedOpen trigger-hover",
        "root RequestedClose escape-key"
      ])
    }))

  it.effect("keeps focus in the popup when the focused item is removed while open", () =>
    Effect.gen(function*() {
      const { log, root } = yield* mountPage()
      const trigger = byId("trigger")
      trigger.focus()
      keydown(trigger, "ArrowDown")
      yield* tick
      keydown(item("copy"), "ArrowDown")
      yield* tick
      keydown(item("cut"), "ArrowDown")
      yield* tick
      assert.strictEqual(document.activeElement, item("paste"))
      root.send(Message.RemovedItem({ value: "paste" }))
      yield* tick
      assert.isTrue(shown("positioner"))
      assert.strictEqual(document.activeElement, popupOf("positioner"))
      keydown(document.activeElement!, "ArrowDown")
      yield* tick
      assert.strictEqual(document.activeElement, item("copy"))
      keydown(document.activeElement!, "Enter")
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "root Picked copy",
        "root RequestedClose item-press"
      ])
    }))

  it.effect("in a modal dialog, a press outside closes only a non-modal menu", () =>
    Effect.gen(function*() {
      const { log, root } = yield* mountPage({ dialog: true })
      root.send(Message.ChangedModal({ modal: false }))
      yield* tick
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      assert.isTrue(shown("positioner"))
      const backdrop = byId("backdrop")
      press(backdrop, "mouse")
      yield* tick
      backdrop.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          composed: true,
          detail: 1,
          pointerType: "mouse"
        })
      )
      yield* tick
      assert.isFalse(shown("positioner"))
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "root RequestedClose outside-press"
      ])
      click(backdrop, "mouse")
      yield* tick
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "root RequestedClose outside-press",
        "RequestedCloseDialog outside-press"
      ])
    }))

  it.effect("focus follows the pointer out of a submenu, so Enter doesn't pick the item it left", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      mousedown(byId("trigger"))
      yield* tick
      const share = item("share")
      const email = item("email")
      hover(share)
      yield* TestClock.adjust("100 millis")
      yield* tick
      mouse(share, "mouseleave")
      hover(email)
      yield* tick
      assert.strictEqual(document.activeElement, email)
      mouse(email, "mouseleave")
      yield* tick
      assert.strictEqual(document.activeElement, popupOf("share-positioner"))
      hover(share)
      yield* tick
      assert.isTrue(share.hasAttribute("data-highlighted"))
      assert.isFalse(email.hasAttribute("data-highlighted"))
      assert.strictEqual(document.activeElement, share)
      keydown(share, "Enter")
      yield* tick
      assert.isTrue(shown("share-positioner"))
      assert.strictEqual(document.activeElement, email)
      mouse(share, "mouseleave", 0, 4)
      rest(share, 4)
      yield* tick
      assert.strictEqual(document.activeElement, email)
      assert.isTrue(email.hasAttribute("data-highlighted"))
      assert.deepStrictEqual(log(), [
        "root RequestedOpen trigger-press",
        "share RequestedOpen trigger-hover"
      ])
    }))

  it.effect("returns focus to a filtered parent menu when the pointer moves onto a submenu trigger, and closes the submenu when filtered out", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ filter: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      keydown(document.activeElement!, "End")
      yield* tick
      keydown(document.activeElement!, "ArrowRight")
      yield* tick
      const share = item("share")
      const email = item("email")
      const input = item("input") as HTMLInputElement
      hover(share)
      yield* tick
      assert.isTrue(shown("share-positioner"))
      assert.isTrue(share.hasAttribute("data-highlighted"))
      assert.isFalse(email.hasAttribute("data-highlighted"))
      assert.strictEqual(document.activeElement, input)
      input.value = "pa"
      input.dispatchEvent(new Event("input", { bubbles: true }))
      yield* tick
      assert.isFalse(shown("share-positioner"))
      assert.strictEqual(document.activeElement, input)
      assert.deepStrictEqual(log(), [
        "root RequestedOpen list-navigation",
        "share RequestedOpen list-navigation",
        "share RequestedClose none"
      ])
    }))

  it.effect("a trigger without an id keeps its generated id when composed with a tooltip", () =>
    Effect.gen(function*() {
      const TooltipMenuMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {},
        TipOpened: { which: Schema.String },
        TipClosed: { which: Schema.String }
      })
      const TooltipMenuPage = Html.component({
        name: "TooltipMenuPage",
        model: Schema.Struct({
          menu: Schema.Boolean,
          firstTip: Schema.Boolean,
          secondTip: Schema.Boolean
        }),
        message: TooltipMenuMessage
      }).make({
        init: () => ({ menu: false, firstTip: false, secondTip: false }),
        update: {
          MenuOpened: ($) => $.evolve({ menu: true }),
          MenuClosed: ($) => $.evolve({ menu: false }),
          TipOpened: ($, { which }) => which === "first" ? $.evolve({ firstTip: true }) : $.evolve({ secondTip: true }),
          TipClosed: ($, { which }) =>
            which === "first" ? $.evolve({ firstTip: false }) : $.evolve({ secondTip: false })
        },
        view: (h, model) =>
          Menu(h, {
            props: { open: model.menu, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => TooltipMenuMessage.MenuOpened(),
              RequestedClose: () => TooltipMenuMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                Tooltip(h, {
                  key: "first",
                  props: { open: model.firstTip, delay: 0 },
                  onEmit: {
                    RequestedOpen: () => TooltipMenuMessage.TipOpened({ which: "first" }),
                    RequestedClose: () => TooltipMenuMessage.TipClosed({ which: "first" })
                  },
                  view: (tooltip) =>
                    h.div(
                      menu.trigger({ element: tooltip.trigger(h.button.attr("data-testid", "edit")) }).children("Edit"),
                      tooltip.positioner(h.div).children(tooltip.popup(h.div).children("Edit this file"))
                    )
                }),
                Tooltip(h, {
                  key: "second",
                  props: { open: model.secondTip, delay: 0 },
                  onEmit: {
                    RequestedOpen: () => TooltipMenuMessage.TipOpened({ which: "second" }),
                    RequestedClose: () => TooltipMenuMessage.TipClosed({ which: "second" })
                  },
                  view: (tooltip) =>
                    h.div(
                      tooltip.trigger(menu.trigger({ element: h.button.attr("data-testid", "more") })).children("More"),
                      tooltip.positioner(h.div).children(tooltip.popup(h.div).children("More actions"))
                    )
                }),
                menu.positioner(h.div.attr("data-testid", "positioner")).children(
                  menu.popup(h.div.attr("data-testid", "popup")).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(TooltipMenuPage, {}, host)
      yield* tick

      const edit = host.querySelector("[data-testid=\"edit\"]")!
      const more = host.querySelector("[data-testid=\"more\"]")!
      const initialEditId = edit.id
      const initialMoreId = more.id
      assert.isTrue(initialEditId.length > 0)
      assert.isTrue(initialMoreId.length > 0)
      assert.notStrictEqual(initialEditId, initialMoreId)

      rects.set(initialEditId, { x: 100, y: 120, width: 64, height: 32 })
      rects.set(initialMoreId, { x: 240, y: 120, width: 72, height: 32 })
      rects.set("positioner", { x: 0, y: 0, width: 120, height: 40 })

      hover(edit)
      yield* tick
      yield* tick
      assert.strictEqual(edit.id, initialEditId)
      assert.strictEqual(more.id, initialMoreId)

      mousedown(edit)
      yield* tick
      yield* tick
      const positioner = host.querySelector<HTMLElement>("[data-testid=\"positioner\"]")!
      const popup = host.querySelector<HTMLElement>("[data-testid=\"popup\"]")!
      assert.strictEqual(edit.id, initialEditId)
      assert.strictEqual(edit.getAttribute("aria-expanded"), "true")
      assert.isTrue(edit.hasAttribute("data-menu-active"))
      assert.strictEqual(edit.getAttribute("aria-controls"), popup.id)
      assert.strictEqual(popup.getAttribute("aria-labelledby"), initialEditId)
      assert.strictEqual(positioner.style.getPropertyValue("--anchor-width"), "64px")
      assert.strictEqual(positioner.style.getPropertyValue("--anchor-height"), "32px")

      // Close and test the second trigger (composed in the opposite order).
      keydown(document.activeElement!, "Escape")
      yield* tick
      yield* tick

      hover(more)
      yield* tick
      yield* tick
      assert.strictEqual(more.id, initialMoreId)

      mousedown(more)
      yield* tick
      yield* tick
      assert.strictEqual(more.id, initialMoreId)
      assert.strictEqual(more.getAttribute("aria-expanded"), "true")
      assert.isTrue(more.hasAttribute("data-menu-active"))
      assert.strictEqual(more.getAttribute("aria-controls"), popup.id)
      assert.strictEqual(popup.getAttribute("aria-labelledby"), initialMoreId)
      assert.strictEqual(positioner.style.getPropertyValue("--anchor-width"), "72px")
      assert.strictEqual(positioner.style.getPropertyValue("--anchor-height"), "32px")
      assert.strictEqual(edit.getAttribute("aria-expanded"), "false")
    }))

  it.effect("triggers cached with h.lazy inside a nested component stay unique and stable across append, prepend, and scroll", () =>
    Effect.gen(function*() {
      const ListMessage = UiSchema.TaggedEnum({
        Append: {},
        Prepend: {},
        Scroll: {}
      })
      const LazyList = Html.component({
        name: "LazyList",
        model: Schema.Array(Schema.Number),
        message: ListMessage
      }).make({
        init: () => [1, 2],
        update: {
          Append: ($) => [...$.model, 3],
          Prepend: ($) => [0, ...$.model],
          Scroll: () => [2, 3, 4]
        },
        parts: (p, rows) => ({
          rows,
          append: p.part("button", (b) => b.on("click", ListMessage.Append())),
          prepend: p.part("button", (b) => b.on("click", ListMessage.Prepend())),
          scroll: p.part("button", (b) => b.on("click", ListMessage.Scroll()))
        })
      })

      const LazyMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {}
      })
      let renders = 0
      const renderRow = (
        h: Html.H<typeof LazyMessage.Type>,
        menu: {
          readonly trigger: (options: {
            readonly element: ReturnType<Html.H<typeof LazyMessage.Type>["button"]["attr"]>
          }) => ReturnType<Html.H<typeof LazyMessage.Type>["button"]["attr"]>
        },
        index: number
      ) => {
        renders++
        return menu.trigger({ element: h.button.attr("data-testid", `row-${index}`) }).children(`Row ${index}`)
      }

      const LazyPage = Html.component({
        name: "LazyMenuPage",
        model: Schema.Boolean,
        message: LazyMessage
      }).make({
        init: () => false,
        update: {
          MenuOpened: () => true,
          MenuClosed: () => false
        },
        view: (h, open) =>
          Menu(h, {
            props: { open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => LazyMessage.MenuOpened(),
              RequestedClose: () => LazyMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                LazyList(h, {
                  view: (list) =>
                    h.div(
                      list.append(h.button.attr("data-testid", "append")).children("Append"),
                      list.prepend(h.button.attr("data-testid", "prepend")).children("Prepend"),
                      list.scroll(h.button.attr("data-testid", "scroll")).children("Scroll"),
                      ...list.rows.map((i) => h.lazy(renderRow, menu, i))
                    )
                }),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(LazyPage, {}, host)
      yield* tick
      assert.strictEqual(renders, 2)

      // Append inside LazyList (Menu does not re-render; rows 1 and 2 hit h.lazy cache).
      host.querySelector<HTMLElement>("[data-testid=\"append\"]")!.click()
      yield* tick
      assert.strictEqual(renders, 3)
      const row1 = host.querySelector("[data-testid=\"row-1\"]")!
      const row2 = host.querySelector("[data-testid=\"row-2\"]")!
      const row3 = host.querySelector("[data-testid=\"row-3\"]")!
      assert.strictEqual(new Set([row1.id, row2.id, row3.id]).size, 3)

      // Prepend inside LazyList (shifted rows must not duplicate row-0's id).
      host.querySelector<HTMLElement>("[data-testid=\"prepend\"]")!.click()
      yield* tick
      const row0 = host.querySelector("[data-testid=\"row-0\"]")!
      assert.strictEqual(
        new Set([
          row0.id,
          host.querySelector("[data-testid=\"row-1\"]")!.id,
          host.querySelector("[data-testid=\"row-2\"]")!.id,
          host.querySelector("[data-testid=\"row-3\"]")!.id
        ]).size,
        4
      )

      // Scroll inside LazyList to [2, 3, 4], then press row-2 and verify row-2 opens (not row-3 or row-4).
      host.querySelector<HTMLElement>("[data-testid=\"scroll\"]")!.click()
      yield* tick
      const scrolled2 = host.querySelector("[data-testid=\"row-2\"]")!
      const scrolled3 = host.querySelector("[data-testid=\"row-3\"]")!
      const scrolled4 = host.querySelector("[data-testid=\"row-4\"]")!
      assert.strictEqual(new Set([scrolled2.id, scrolled3.id, scrolled4.id]).size, 3)

      mousedown(scrolled2)
      yield* tick
      yield* tick
      assert.strictEqual(scrolled2.getAttribute("aria-expanded"), "true")
      assert.strictEqual(scrolled3.getAttribute("aria-expanded"), "false")
      assert.strictEqual(scrolled4.getAttribute("aria-expanded"), "false")
    }))

  it.effect("adding an explicit id to a trigger does not shift sibling generated ids", () =>
    Effect.gen(function*() {
      const ShiftMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {}
      })
      const ShiftPage = Html.component({
        name: "ShiftMenuPage",
        model: Schema.Struct({ open: Schema.Boolean }),
        message: ShiftMessage
      }).make({
        init: () => ({ open: false }),
        update: {
          MenuOpened: ($) => $.evolve({ open: true }),
          MenuClosed: ($) => $.evolve({ open: false })
        },
        view: (h, model) =>
          Menu(h, {
            props: { open: model.open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => ShiftMessage.MenuOpened(),
              RequestedClose: () => ShiftMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                menu.trigger({
                  element: model.open
                    ? h.button.attr("id", "first").attr("data-testid", "first")
                    : h.button.attr("data-testid", "first")
                }).children("First"),
                menu.trigger({ element: h.button.attr("data-testid", "second") }).children("Second"),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(ShiftPage, {}, host)
      yield* tick

      const second = host.querySelector("[data-testid=\"second\"]")!
      const initialSecondId = second.id

      mousedown(second)
      yield* tick
      yield* tick
      assert.strictEqual(second.id, initialSecondId)
      assert.strictEqual(second.getAttribute("aria-expanded"), "true")
    }))

  it.effect("a trigger inside a Component.lazy fallback gets a distinct, stable generated id", () =>
    Effect.gen(function*() {
      const PendingChild = Component.lazy("PendingChild", () => new Promise<never>(() => {}))
      const FallbackMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {}
      })
      const FallbackPage = Html.component({
        name: "FallbackMenuPage",
        model: Schema.Boolean,
        message: FallbackMessage
      }).make({
        init: () => false,
        update: {
          MenuOpened: () => true,
          MenuClosed: () => false
        },
        view: (h, open) =>
          Menu(h, {
            props: { open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => FallbackMessage.MenuOpened(),
              RequestedClose: () => FallbackMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                menu.trigger({ element: h.button.attr("data-testid", "direct") }).children("Direct"),
                PendingChild(h, {
                  props: {},
                  fallback: () =>
                    menu.trigger({ element: h.button.attr("data-testid", "fallback") }).children("Fallback")
                }),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(FallbackPage, {}, host)
      yield* tick

      const direct = host.querySelector("[data-testid=\"direct\"]")!
      const fallback = host.querySelector("[data-testid=\"fallback\"]")!
      assert.isTrue(direct.id.length > 0)
      assert.isTrue(fallback.id.length > 0)
      assert.notStrictEqual(direct.id, fallback.id)

      const initialFallbackId = fallback.id
      mousedown(fallback)
      yield* tick
      yield* tick
      assert.strictEqual(fallback.id, initialFallbackId)
      assert.strictEqual(fallback.getAttribute("aria-expanded"), "true")
      assert.strictEqual(direct.getAttribute("aria-expanded"), "false")
    }))

  it.effect("triggers inside identical unkeyed Component.lazy fallbacks in sibling tooltips and shared h.lazy fallbacks get distinct ids", () =>
    Effect.gen(function*() {
      const PendingChild = Component.lazy("PendingChild", () => new Promise<never>(() => {}))
      const FallbackMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {}
      })
      const lazyTrigger = (
        h: Html.H<typeof FallbackMessage.Type>,
        menu: {
          readonly trigger: (options: {
            readonly element: ReturnType<Html.H<typeof FallbackMessage.Type>["button"]["attr"]>
          }) => ReturnType<Html.H<typeof FallbackMessage.Type>["button"]["attr"]>
        }
      ) => menu.trigger({ element: h.button.attr("data-testid", "shared-lazy") }).children("Lazy")

      const SiblingFallbackPage = Html.component({
        name: "SiblingFallbackMenuPage",
        model: Schema.Boolean,
        message: FallbackMessage
      }).make({
        init: () => false,
        update: {
          MenuOpened: () => true,
          MenuClosed: () => false
        },
        view: (h, open) =>
          Menu(h, {
            props: { open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => FallbackMessage.MenuOpened(),
              RequestedClose: () => FallbackMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                Tooltip(h, {
                  key: "a",
                  props: { open: false, delay: 0 },
                  onEmit: { RequestedOpen: () => undefined, RequestedClose: () => undefined },
                  view: () =>
                    PendingChild(h, {
                      props: {},
                      fallback: () => menu.trigger({ element: h.button.attr("data-testid", "tip-a") }).children("Tip A")
                    })
                }),
                Tooltip(h, {
                  key: "b",
                  props: { open: false, delay: 0 },
                  onEmit: { RequestedOpen: () => undefined, RequestedClose: () => undefined },
                  view: () =>
                    PendingChild(h, {
                      props: {},
                      fallback: () => menu.trigger({ element: h.button.attr("data-testid", "tip-b") }).children("Tip B")
                    })
                }),
                PendingChild(h, {
                  key: "lazy-a",
                  props: {},
                  fallback: () => h.lazy(lazyTrigger, menu)
                }),
                PendingChild(h, {
                  key: "lazy-b",
                  props: {},
                  fallback: () => h.lazy(lazyTrigger, menu)
                }),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(SiblingFallbackPage, {}, host)
      yield* tick

      const tipA = host.querySelector("[data-testid=\"tip-a\"]")!
      const tipB = host.querySelector("[data-testid=\"tip-b\"]")!
      const [lazyA, lazyB] = Array.from(host.querySelectorAll("[data-testid=\"shared-lazy\"]"))
      const initialLazyAId = lazyA!.id
      const initialLazyBId = lazyB!.id
      assert.strictEqual(new Set([tipA.id, tipB.id, initialLazyAId, initialLazyBId]).size, 4)

      mousedown(tipB)
      yield* tick
      yield* tick
      assert.strictEqual(tipB.getAttribute("aria-expanded"), "true")
      assert.strictEqual(tipA.getAttribute("aria-expanded"), "false")
      const [lazyAAfter, lazyBAfter] = Array.from(host.querySelectorAll("[data-testid=\"shared-lazy\"]"))
      assert.strictEqual(lazyAAfter!.id, initialLazyAId)
      assert.strictEqual(lazyBAfter!.id, initialLazyBId)
    }))

  it.effect("triggers inside nested same-key fallbacks get distinct, stable ids", () =>
    Effect.gen(function*() {
      const Broken = Html.component({
        name: "Broken",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: {},
        view: () => {
          throw new Error("broken")
        }
      })
      const NestedFallbackMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {}
      })
      const NestedFallbackPage = Html.component({
        name: "NestedFallbackMenuPage",
        model: Schema.Boolean,
        message: NestedFallbackMessage
      }).make({
        init: () => false,
        update: {
          MenuOpened: () => true,
          MenuClosed: () => false
        },
        view: (h, open) =>
          Menu(h, {
            props: { open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => NestedFallbackMessage.MenuOpened(),
              RequestedClose: () => NestedFallbackMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                Broken(h, {
                  fallback: () =>
                    h.div(
                      menu.trigger({ element: h.button.attr("data-testid", "outer") }).children("Outer"),
                      Broken(h, {
                        fallback: () =>
                          menu.trigger({ element: h.button.attr("data-testid", "inner") }).children("Inner")
                      }),
                      Tooltip(h, {
                        key: "nested-a",
                        props: { open: false, delay: 0 },
                        onEmit: { RequestedOpen: () => undefined, RequestedClose: () => undefined },
                        view: () =>
                          Broken(h, {
                            fallback: () =>
                              menu.trigger({ element: h.button.attr("data-testid", "nested-tip-a") }).children("Tip A")
                          })
                      }),
                      Tooltip(h, {
                        key: "nested-b",
                        props: { open: false, delay: 0 },
                        onEmit: { RequestedOpen: () => undefined, RequestedClose: () => undefined },
                        view: () =>
                          Broken(h, {
                            fallback: () =>
                              menu.trigger({ element: h.button.attr("data-testid", "nested-tip-b") }).children("Tip B")
                          })
                      })
                    )
                }),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(NestedFallbackPage, {}, host)
      yield* tick

      const outer = host.querySelector("[data-testid=\"outer\"]")!
      const inner = host.querySelector("[data-testid=\"inner\"]")!
      const nestedTipA = host.querySelector("[data-testid=\"nested-tip-a\"]")!
      const nestedTipB = host.querySelector("[data-testid=\"nested-tip-b\"]")!
      assert.strictEqual(new Set([outer.id, inner.id, nestedTipA.id, nestedTipB.id]).size, 4)

      const initialInnerId = inner.id
      mousedown(inner)
      yield* tick
      yield* tick
      assert.strictEqual(inner.id, initialInnerId)
      assert.strictEqual(inner.getAttribute("aria-expanded"), "true")
      assert.strictEqual(outer.getAttribute("aria-expanded"), "false")
      assert.strictEqual(nestedTipA.getAttribute("aria-expanded"), "false")
      assert.strictEqual(nestedTipB.getAttribute("aria-expanded"), "false")

      keydown(document.activeElement!, "Escape")
      yield* tick
      yield* tick

      const initialNestedTipBId = nestedTipB.id
      mousedown(nestedTipB)
      yield* tick
      yield* tick
      assert.strictEqual(nestedTipB.id, initialNestedTipBId)
      assert.strictEqual(nestedTipB.getAttribute("aria-expanded"), "true")
      assert.strictEqual(nestedTipA.getAttribute("aria-expanded"), "false")
      assert.strictEqual(inner.getAttribute("aria-expanded"), "false")
      assert.strictEqual(outer.getAttribute("aria-expanded"), "false")
    }))

  it.effect("triggers in a fallback that reuses the replaced component or places slots get distinct ids", () =>
    Effect.gen(function*() {
      const Broken = Html.component({
        name: "Broken",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: {},
        view: () => {
          throw new Error("broken")
        }
      })
      const FlakyHeadless = Html.component({
        name: "FlakyHeadless",
        props: Schema.Struct({ fail: Schema.Boolean }),
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: {},
        parts: (p) => {
          if (p.props.fail) throw new Error("flaky")
          return {}
        }
      })
      const SlotHost = Html.component({
        name: "SlotHost",
        model: Schema.Null,
        message: Schema.Never,
        slots: ["header", "footer"]
      }).make({
        init: () => null,
        update: {},
        view: (h) =>
          Broken(h, {
            fallback: () => h.div(h.slots.header, h.slots.footer)
          })
      })
      const ReuseMessage = UiSchema.TaggedEnum({
        MenuOpened: {},
        MenuClosed: {}
      })
      const ReusePage = Html.component({
        name: "ReuseFallbackMenuPage",
        model: Schema.Boolean,
        message: ReuseMessage
      }).make({
        init: () => false,
        update: {
          MenuOpened: () => true,
          MenuClosed: () => false
        },
        view: (h, open) =>
          Menu(h, {
            props: { open, items: [{ value: "copy", label: "Copy" }] },
            onEmit: {
              RequestedOpen: () => ReuseMessage.MenuOpened(),
              RequestedClose: () => ReuseMessage.MenuClosed(),
              Picked: () => undefined,
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined
            },
            view: (menu) =>
              h.div(
                FlakyHeadless(h, {
                  props: { fail: true },
                  view: () => h.div(),
                  fallback: () =>
                    h.div(
                      Broken(h, {
                        fallback: () =>
                          menu.trigger({ element: h.button.attr("data-testid", "direct-broken") }).children("Direct")
                      }),
                      FlakyHeadless(h, {
                        props: { fail: false },
                        view: () =>
                          Broken(h, {
                            fallback: () =>
                              menu.trigger({ element: h.button.attr("data-testid", "reused-broken") }).children(
                                "Reused"
                              )
                          })
                      })
                    )
                }),
                SlotHost(h, {
                  slots: {
                    header: Broken(h, {
                      fallback: () =>
                        menu.trigger({ element: h.button.attr("data-testid", "slot-header") }).children("Header")
                    }),
                    footer: Broken(h, {
                      fallback: () =>
                        menu.trigger({ element: h.button.attr("data-testid", "slot-footer") }).children("Footer")
                    })
                  }
                }),
                menu.positioner(h.div).children(
                  menu.popup(h.div).children(
                    menu.item({ element: h.div, value: "copy" }).children("Copy")
                  )
                )
              )
          })
      })

      yield* geometry
      yield* popovers
      const host = yield* container
      yield* BrowserHost.mountEffect(ReusePage, {}, host)
      yield* tick

      const direct = host.querySelector("[data-testid=\"direct-broken\"]")!
      const reused = host.querySelector("[data-testid=\"reused-broken\"]")!
      const slotHeader = host.querySelector("[data-testid=\"slot-header\"]")!
      const slotFooter = host.querySelector("[data-testid=\"slot-footer\"]")!
      assert.strictEqual(new Set([direct.id, reused.id, slotHeader.id, slotFooter.id]).size, 4)

      const initialReusedId = reused.id
      mousedown(reused)
      yield* tick
      yield* tick
      assert.strictEqual(reused.id, initialReusedId)
      assert.strictEqual(reused.getAttribute("aria-expanded"), "true")
      assert.strictEqual(direct.getAttribute("aria-expanded"), "false")
      assert.strictEqual(slotHeader.getAttribute("aria-expanded"), "false")
      assert.strictEqual(slotFooter.getAttribute("aria-expanded"), "false")

      keydown(document.activeElement!, "Escape")
      yield* tick
      yield* tick

      const initialFooterId = slotFooter.id
      mousedown(slotFooter)
      yield* tick
      yield* tick
      assert.strictEqual(slotFooter.id, initialFooterId)
      assert.strictEqual(slotFooter.getAttribute("aria-expanded"), "true")
      assert.strictEqual(slotHeader.getAttribute("aria-expanded"), "false")
      assert.strictEqual(reused.getAttribute("aria-expanded"), "false")
      assert.strictEqual(direct.getAttribute("aria-expanded"), "false")
    }))
})
