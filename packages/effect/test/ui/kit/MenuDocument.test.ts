// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { DirectionProvider, Menu, MenuEvents, type MenuItem, MenuTrigger } from "effect/ui/kit"
import { byId, container, holdExits, inIframe, mouse, popovers, tick, traveller } from "./utils/document.ts"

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
  ChangedModal: { modal: Schema.Boolean },
  RemovedItem: { value: Schema.String }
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
    RemovedItem: ($, { value }) => ({ ...$.model, removed: [...$.model.removed, value] })
  },
  view: (h, model) =>
    DirectionProvider(h, {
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

const item = (value: string) => document.querySelector<HTMLElement>(`[data-testid="${value}"]`)!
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
      button: 0,
      buttons: 1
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

const Commands = Html.component({
  name: "Commands",
  props: Schema.Struct({
    items: Schema.Array(Schema.String),
    filter: Schema.optional(Schema.Boolean),
    autoHighlight: Schema.optional(Schema.Boolean),
    openOnHover: Schema.optional(Schema.Boolean),
    label: Schema.optional(Schema.String)
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    query: Schema.String,
    items: Schema.Array(Schema.String),
    log: Schema.Array(Schema.String)
  }),
  message: UiSchema.TaggedEnum({
    Toggled: { open: Schema.Boolean, reason: Schema.String },
    Picked: { value: Schema.String },
    Asked: { query: Schema.String },
    Changed: { items: Schema.Array(Schema.String) }
  })
}).make({
  init: ({ props }) => ({ open: false, query: "", items: props.items, log: [] }),
  update: {
    Toggled: ($, { open, reason }) => ({ ...$.model, open, log: [...$.model.log, reason] }),
    Picked: ($, { value }) => ({ ...$.model, log: [...$.model.log, `picked ${value}`] }),
    Asked: ($, { query }) => ({ ...$.model, query }),
    Changed: ($, { items }) => ({ ...$.model, items })
  },
  view: (h, { items, open, query }) =>
    Menu(h, {
      props: {
        open,
        items: items.map((value) => ({ value, label: value })),
        openOnHover: h.props.openOnHover,
        ...(h.props.filter ? { query, autoHighlight: h.props.autoHighlight } : {})
      },
      onEmit: {
        RequestedOpen: ({ reason }) => ({ _tag: "Toggled", open: true, reason }),
        RequestedClose: ({ reason }) => ({ _tag: "Toggled", open: false, reason }),
        Picked: ({ value }) => ({ _tag: "Picked", value }),
        RequestedQuery: ({ query }) => ({ _tag: "Asked", query }),
        Highlighted: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.div(
          h.input.attr("id", "field"),
          menu.trigger({ element: h.button.attr("id", "commands") }).children("Commands"),
          menu.positioner(h.div.attr("id", "commands-positioner")).children(
            menu.popup(h.div.attr("aria-label", h.props.label)).children(
              h.props.filter ? menu.input(h.input.attr("data-testid", "filter")) : null,
              items.map((value) =>
                value.startsWith("#")
                  ? menu.linkItem({ element: h.a.attrs({ href: value, "data-testid": value.slice(1) }), value })
                    .children(value)
                  : menu.item({ element: h.div.attr("data-testid", value), value }).children(value)
              )
            )
          )
        )
    })
})

const mountCommands = Effect.fnUntraced(function*(props: typeof Commands.props.Type) {
  yield* popovers
  yield* geometry
  rects.set("commands", { x: 100, y: 100, width: 80, height: 30 })
  const root = yield* BrowserHost.mountEffect(Commands, props, yield* container)
  yield* tick
  return {
    log: () => root.model()!.log,
    query: () => root.model()!.query,
    change: (items: ReadonlyArray<string>) => root.send({ _tag: "Changed", items })
  }
})

const mousePress = { pointerType: "mouse", width: 1, height: 1, pressure: 0.5, buttons: 1 }
const touchPress = { pointerType: "touch", width: 20, height: 20, pressure: 0.5, buttons: 1 }

/** A whole press, let go `dx` px from the right edge of the trigger. */
const pressed = Effect.fnUntraced(function*(target: Element, contact: PointerEventInit, detail: number, dx = 0) {
  const init = { bubbles: true, cancelable: true, composed: true, clientX: 180 + dx, clientY: 110 }
  target.dispatchEvent(new PointerEvent("pointerdown", { ...init, ...contact, isPrimary: true, button: 0 }))
  target.dispatchEvent(new MouseEvent("mousedown", { ...init, button: 0, buttons: 1, detail }))
  if (contact.buttons === 1) yield* tick
  target.dispatchEvent(new PointerEvent("pointerup", { ...init, ...contact, isPrimary: true, buttons: 0 }))
  ;(dx > 0 ? document.body : target).dispatchEvent(new MouseEvent("mouseup", { ...init, button: 0, detail }))
  if (dx === 0) {
    target.dispatchEvent(new PointerEvent("click", { ...init, detail, pointerType: contact.pointerType! }))
  }
  yield* tick
})

const focusedItem = () => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.id
const lit = () =>
  Array.from(
    document.querySelectorAll("[data-menu-item][data-highlighted]"),
    (item) => item.getAttribute("data-testid")
  )
const pause = (millis: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, millis)))

describe("Menu in a document", { concurrent: false }, () => {
  it.effect("each way to press the trigger opens the menu once, onto the first item when no pointer made it", () =>
    Effect.gen(function*() {
      const reader = { ...mousePress, pressure: 0, buttons: 0 }
      const ways = [
        { contact: mousePress, detail: 1, plain: "popup", filter: "filter" },
        { contact: { ...mousePress, pressure: 0 }, detail: 1, plain: "popup", filter: "filter" },
        { contact: touchPress, detail: 1, plain: "popup" },
        { contact: reader, detail: 0, plain: "one", filter: "filter" },
        { contact: reader, detail: 1, plain: "one", filter: "filter" },
        {
          contact: { ...touchPress, width: 0.333, height: 0.333, pressure: 0 },
          detail: 1,
          plain: "one",
          filter: "filter"
        }
      ] as const
      for (const filter of [false, true]) {
        for (const way of ways) {
          if (filter && !("filter" in way)) continue
          yield* Effect.scoped(Effect.gen(function*() {
            const { log } = yield* mountCommands({ items: ["one", "two"], filter })
            byId("field").focus()
            yield* pressed(byId("commands"), way.contact, way.detail)
            const popup = popupOf("commands-positioner")
            assert.deepStrictEqual(
              [log(), document.activeElement === popup ? "popup" : focusedItem()],
              [["trigger-press"], filter && "filter" in way ? way.filter : way.plain],
              JSON.stringify({ filter, way })
            )
          }))
        }
      }
    }))

  it.effect("a press that slips off the trigger's edge still opens the menu, and one dragged away from it cancels it", () =>
    Effect.forEach([[0, true], [3, true], [40, false]] as const, ([slip, open]) =>
      Effect.gen(function*() {
        const { log } = yield* mountCommands({ items: ["one"] })
        yield* pressed(byId("commands"), mousePress, 1, slip)
        assert.deepStrictEqual(log(), open ? ["trigger-press"] : ["trigger-press", "cancel-open"], `${slip} px`)
      }).pipe(Effect.scoped)))

  it.effect("Enter still held from opening the menu picks nothing, until it's pressed again", () =>
    Effect.forEach([false, true], (filter) =>
      Effect.gen(function*() {
        const { log } = yield* mountCommands({ items: ["one", "two"], filter })
        keydown(byId("commands"), "ArrowDown")
        yield* tick
        assert.isTrue(keydown(document.activeElement!, "Enter", { repeat: true }).defaultPrevented)
        yield* tick
        assert.deepStrictEqual(log(), ["list-navigation"])
        keydown(document.activeElement!, "Enter")
        yield* tick
        assert.deepStrictEqual(log(), ["list-navigation", "picked one", "item-press"])
      }).pipe(Effect.scoped)))

  it.effect("text an input method composes filters the items once it's written", () =>
    Effect.gen(function*() {
      const { query } = yield* mountCommands({ items: ["one", "two"], filter: true })
      yield* pressed(byId("commands"), mousePress, 1)
      const input = item("filter") as HTMLInputElement
      const seen = () => [query(), item("one").hidden, input.value]
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
      for (const value of ["t", "tw"]) {
        input.value = value
        input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }))
        yield* tick
        assert.deepStrictEqual(seen(), ["", false, value])
      }
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "tw" }))
      yield* tick
      assert.deepStrictEqual(seen(), ["tw", true, "tw"])
    }))

  it.effect("a link item is followed and picked once by Space, and by Enter in a filter, but not by a typed space", () =>
    Effect.gen(function*() {
      const space = (target: Element) => {
        keydown(target, " ")
        target.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }))
      }
      for (const filter of [false, true]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { log } = yield* mountCommands({ items: ["#go there", "#go"], filter })
          const followed: Array<string> = []
          item("go there").parentElement!.addEventListener("click", (event) => {
            event.preventDefault()
            followed.push((event.target as Element).getAttribute("href")!)
          })
          keydown(byId("commands"), "ArrowDown")
          yield* tick
          space(document.activeElement!)
          if (filter) keydown(document.activeElement!, "Enter")
          yield* tick
          assert.deepStrictEqual(followed, filter ? ["#go there", "#go there"] : ["#go there"])
          assert.deepStrictEqual(log().slice(1), followed.map(() => "picked #go there"))
          if (!filter) {
            keydown(document.activeElement!, "#")
            yield* tick
            space(document.activeElement!)
            yield* tick
            assert.strictEqual(followed.length, 1)
          }
        }))
      }
    }))

  it.effect("a filter's input is a stop of its arrow keys, unless filtering highlights on its own", () =>
    Effect.gen(function*() {
      for (const autoHighlight of [false, true]) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* mountCommands({ items: ["one", "two"], filter: true, autoHighlight })
          const seen: Array<unknown> = []
          keydown(byId("commands"), "ArrowDown")
          yield* tick
          for (const key of ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"]) {
            keydown(item("filter"), key)
            yield* tick
            seen.push(...lit(), "")
          }
          assert.strictEqual(seen.join(), autoHighlight ? "two,,one,,two,,one," : ",two,,,one,")
          assert.strictEqual(document.activeElement, item("filter"))
        }))
      }
    }))

  it.effect("Enter in a filter picks no item the pointer has left", () =>
    Effect.gen(function*() {
      const { log } = yield* mountCommands({ items: ["one", "two"], filter: true })
      yield* pressed(byId("commands"), mousePress, 1)
      hover(item("two"))
      yield* tick
      assert.deepStrictEqual(lit(), ["two"])
      mouse(item("two"), "mouseleave")
      yield* tick
      assert.deepStrictEqual(lit(), [])
      keydown(item("filter"), "Enter")
      yield* tick
      assert.deepStrictEqual(log(), ["trigger-press"])
    }))

  it.effect("a filter takes focus from a hover once the pointer reaches an item, and never from a touch", () =>
    Effect.gen(function*() {
      yield* mountCommands({ items: ["one"], filter: true, openOnHover: true })
      const open = () => shown("commands-positioner")
      byId("field").focus()
      mouse(byId("commands"), "mouseenter", 140, 110)
      yield* TestClock.adjust("100 millis")
      yield* tick
      assert.deepStrictEqual([open(), focusedItem()], [true, "field"])
      hover(item("one"))
      yield* tick
      assert.strictEqual(focusedItem(), "filter")
      keydown(item("filter"), "Escape")
      yield* tick
      byId("field").focus()
      yield* pressed(byId("commands"), touchPress, 1)
      assert.deepStrictEqual([open(), focusedItem()], [true, "field"])
    }))

  it.effect("the pointer coming back to a trigger reopens the menu at once while it still fades out", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const { log } = yield* mountCommands({ items: ["one"], openOnHover: true })
      const enter = Effect.fnUntraced(function*(millis: number) {
        mouse(byId("commands"), "mouseenter", 140, 110)
        yield* TestClock.adjust(millis)
        yield* tick
      })
      yield* enter(100)
      mouse(document.body, "mousemove", 900, 700)
      yield* TestClock.adjust(0)
      yield* tick
      yield* enter(0)
      assert.deepStrictEqual(log(), ["trigger-hover", "trigger-hover", "trigger-hover"])
      finish()
    }))

  it.effect("a popup is named after its trigger only without a name of its own", () =>
    Effect.gen(function*() {
      const names = ["aria-label", "aria-labelledby"]
      for (const label of ["Edit", undefined]) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* mountCommands({ items: ["one"], label })
          keydown(byId("commands"), "ArrowDown")
          yield* tick
          assert.deepStrictEqual(
            names.map((name) => popupOf("commands-positioner").getAttribute(name)),
            label === undefined ? [null, "commands"] : [label, null]
          )
        }))
      }
    }))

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
      mouse(document.body, "mousemove", 900, 700)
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

  it.effect("on the way to a submenu the items it crosses wait, and react as soon as the pointer rests, turns away or presses", () =>
    Effect.gen(function*() {
      const rows = ["share", "copy", "cut", "paste"]
      // The submenu lies beside the four rows. Each way starts on its trigger, the first row.
      const ways: ReadonlyArray<{
        readonly to: readonly [number, number]
        readonly end: "arrives" | "rests" | "presses"
        readonly during: Array<string> | null
        readonly after: Array<string>
        readonly stays: boolean
        readonly picks: Array<string>
      }> = [
        { to: [260, 200], end: "arrives", during: [], after: ["share", "link"], stays: true, picks: [] },
        { to: [125, 230], end: "arrives", during: null, after: ["paste"], stays: false, picks: [] },
        { to: [175, 175], end: "rests", during: [], after: ["copy"], stays: false, picks: [] },
        { to: [175, 175], end: "presses", during: [], after: [], stays: false, picks: ["root Picked copy"] }
      ]
      for (const { after, during, end, picks, stays, to } of ways) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { log } = yield* mountPage()
          rows.forEach((row, i) => rects.set(row, { x: 100, y: 130 + i * 28, width: 80, height: 28 }))
          rects.set("share-positioner", { x: 180, y: 130, width: 160, height: 112 })
          ;["email", "link"].forEach((row, i) => rects.set(row, { x: 180, y: 130 + i * 56, width: 160, height: 56 }))
          const move = traveller((x, y) =>
            [...(shown("share-positioner") ? ["email", "link"] : []), ...rows].map(item).find((element) => {
              const { bottom, left, right, top } = element.getBoundingClientRect()
              return x >= left && x < right && y >= top && y < bottom
            }) ?? document.body
          )
          mousedown(byId("trigger"))
          yield* tick
          move(118, 140)
          move(120, 142)
          yield* TestClock.adjust("100 millis")
          yield* tick
          assert.isTrue(shown("share-positioner"))
          const steps = 8
          const crossed = new Set<string | null>()
          for (let i = 1; i <= steps; i++) {
            move(120 + (to[0] - 120) * i / steps, 142 + (to[1] - 142) * i / steps)
            yield* Effect.promise(() => new Promise((resolve) => requestAnimationFrame(resolve)))
            lit().filter((row) => rows.indexOf(row!) > 0).forEach((row) => crossed.add(row))
          }
          if (during !== null) assert.deepStrictEqual(Array.from(crossed), during, JSON.stringify(to))
          if (end === "presses") {
            yield* pressed(item("copy"), mousePress, 1)
          } else yield* pause(end === "rests" ? 150 : 0)
          yield* TestClock.adjust(0)
          yield* tick
          assert.deepStrictEqual(
            [lit(), shown("share-positioner"), log().filter((line) => line.startsWith("root Picked"))],
            [after, stays, picks],
            JSON.stringify({ to, end })
          )
        }))
      }
    }))

  it.effect("a submenu with a close delay outlasts the pointer's move to another item by it, but not a key's", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ shareCloseDelay: 50 })
      mousedown(byId("trigger"))
      yield* tick
      for (const by of ["pointer", "key"]) {
        hover(item("share"))
        yield* TestClock.adjust("100 millis")
        yield* tick
        mouse(item("share"), "mouseleave", 900, 700)
        if (by === "pointer") hover(item("paste"))
        else keydown(item("share"), "ArrowUp")
        yield* TestClock.adjust("40 millis")
        yield* tick
        assert.deepStrictEqual([focusedItem(), shown("share-positioner")], ["paste", by === "pointer"])
        yield* TestClock.adjust("10 millis")
        yield* tick
        assert.isFalse(shown("share-positioner"))
      }
      assert.deepStrictEqual(log(), [
        "root RequestedOpen trigger-press",
        "share RequestedOpen trigger-hover",
        "share RequestedClose trigger-hover",
        "share RequestedOpen trigger-hover",
        "share RequestedClose sibling-open"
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
})
