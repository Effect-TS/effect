// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import { DirectionProvider, Menu, Menubar, type MenuItem } from "effect/ui/kit"
import { byId, container, mouse, popovers, tick } from "./utils/document.ts"

const geometry = Effect.acquireRelease(
  Effect.sync(() => {
    const saved = (window as any).ResizeObserver
    ;(window as any).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    return () => {
      ;(window as any).ResizeObserver = saved
    }
  }),
  (restore) => Effect.sync(restore)
)

const menus: ReadonlyArray<
  { readonly name: string; readonly items: ReadonlyArray<MenuItem> }
> = [
  {
    name: "file",
    items: [{ value: "new", label: "New" }, { value: "share", label: "Share" }]
  },
  {
    name: "edit",
    items: [{ value: "copy", label: "Copy" }, {
      value: "paste",
      label: "Paste"
    }]
  },
  { name: "view", items: [{ value: "zoom", label: "Zoom" }] }
]

const shareItems: ReadonlyArray<MenuItem> = [
  { value: "email", label: "Email" },
  { value: "print", label: "Print" }
]

const Config = Schema.Struct({
  orientation: Schema.Literals(["horizontal", "vertical"]),
  disabled: Schema.Boolean,
  fileDisabled: Schema.Boolean,
  independent: Schema.Boolean,
  rtl: Schema.Boolean,
  initial: Schema.Array(Schema.String),
  twin: Schema.Boolean
})
type Config = typeof Config.Type

const Message = UiSchema.TaggedEnum({
  RequestedOpen: { menu: Schema.String, reason: Schema.String },
  RequestedClose: { menu: Schema.String, reason: Schema.String },
  Picked: { menu: Schema.String, value: Schema.String },
  ChangedModal: { modal: Schema.Boolean }
})

const Page = Html.component({
  name: "Page",
  props: Config,
  model: Schema.Struct({
    open: Schema.Array(Schema.String),
    modal: Schema.Boolean,
    share: Schema.Boolean,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: ($) => ({ open: $.props.initial, modal: true, share: false, log: [] }),
  update: {
    RequestedOpen: ($, { menu, reason }) => ({
      ...$.model,
      ...(menu === "share"
        ? { share: true }
        : { open: $.props.independent ? [...$.model.open, menu] : [menu] }),
      log: [...$.model.log, menu + " RequestedOpen " + reason]
    }),
    RequestedClose: ($, { menu, reason }) => ({
      ...$.model,
      ...(menu === "share"
        ? { share: false }
        : { open: $.model.open.filter((name) => name !== menu) }),
      log: [...$.model.log, menu + " RequestedClose " + reason]
    }),
    Picked: ($, { menu, value }) => ({
      ...$.model,
      log: [...$.model.log, menu + " Picked " + value]
    }),
    ChangedModal: ($, { modal }) => ({ ...$.model, modal })
  },
  view: (h, model) => {
    const onEmit = (menu: string) => ({
      RequestedOpen: ({ reason }: { readonly reason: string }) => Message.RequestedOpen({ menu, reason }),
      RequestedClose: ({ reason }: { readonly reason: string }) => Message.RequestedClose({ menu, reason }),
      Picked: ({ value }: { readonly value: string }) => Message.Picked({ menu, value }),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined
    })
    return h.div(
      h.button.attrs({ id: "before", type: "button" }).children("Before"),
      Menubar(h, {
        props: {
          orientation: h.props.orientation,
          disabled: h.props.disabled,
          modal: model.modal
        },
        view: (menubar) =>
          menubar.root(
            h.div.attrs({
              id: "bar",
              "data-part-state":
                `${menubar.orientation}:${menubar.modal}:${menubar.disabled}:${menubar.hasSubmenuOpen}`,
              ...(h.props.rtl ? { style: "direction: rtl" } : {})
            })
          ).children(
            ...menus.map(({ items, name }) =>
              Menu(h, {
                key: name,
                props: {
                  open: model.open.includes(name),
                  items,
                  disabled: name === "file" && h.props.fileDisabled
                },
                onEmit: onEmit(name),
                view: (menu) =>
                  h.div(
                    menu.trigger({
                      element: h.button.attrs({
                        id: name,
                        role: "button",
                        tabindex: "5"
                      })
                    }).children(
                      name
                    ),
                    name === "view" && h.props.twin
                      ? menu.trigger({ element: h.button.attr("id", "view2") })
                        .children("view 2")
                      : null,
                    menu.positioner(h.div.attr("id", name + "-positioner"))
                      .children(
                        menu.popup(h.div).children(
                          ...items.map((item) =>
                            item.value === "share"
                              ? Menu(h, {
                                props: {
                                  open: model.share,
                                  items: shareItems,
                                  parentItem: "share"
                                },
                                onEmit: onEmit("share"),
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
                                    ).children(
                                      share.popup(h.div).children(
                                        ...shareItems.map((sub) =>
                                          share.item({
                                            element: h.div.attr(
                                              "data-testid",
                                              sub.value
                                            ),
                                            value: sub.value
                                          })
                                            .children(sub.label)
                                        )
                                      )
                                    )
                                  )
                              })
                              : menu.item({
                                element: h.div.attr("data-testid", item.value),
                                value: item.value
                              }).children(
                                item.label
                              )
                          )
                        )
                      )
                  )
              })
            )
          )
      }),
      h.button.attrs({ id: "after", type: "button" }).children("After")
    )
  }
})

const defaults: Config = {
  orientation: "horizontal",
  disabled: false,
  fileDisabled: false,
  independent: false,
  rtl: false,
  initial: [],
  twin: false
}

const mountPage = Effect.fnUntraced(function*(config: Partial<Config> = {}) {
  yield* popovers
  yield* geometry
  const app = yield* container
  const root = yield* BrowserHost.mountEffect(Page, {
    ...defaults,
    ...config
  }, app)
  yield* tick
  return { root, log: () => root.model()?.log ?? [] }
})

const RightToLeftPage = Html.component({
  name: "RightToLeftPage",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    DirectionProvider(h, {
      props: { direction: "rtl" },
      view: () => Page(h, { props: defaults })
    })
})

const item = (value: string) => document.querySelector<HTMLElement>("[data-testid=" + value + "]")!
const keydown = (target: Element, key: string) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  )
const mousedown = (target: Element) => {
  target.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      isPrimary: true,
      pointerType: "mouse",
      button: 0
    })
  )
  target.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })
  )
}
const shown = (id: string) => byId(id).matches(":popover-open")
const tabindexes = () => ["file", "edit", "view"].map((id) => byId(id).getAttribute("tabindex"))

describe("Menubar in a document", { concurrent: false }, () => {
  it.effect("the arrow keys, Home and End move focus between the triggers without opening a menu", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      Assert.strictEquals(byId("bar").getAttribute("role"), "menubar")
      Assert.strictEquals(
        byId("bar").getAttribute("aria-orientation"),
        "horizontal"
      )
      Assert.strictEquals(
        byId("bar").getAttribute("data-orientation"),
        "horizontal"
      )
      Assert.strictEquals(byId("bar").getAttribute("data-modal"), "")
      Assert.strictEquals(
        byId("bar").getAttribute("data-part-state"),
        "horizontal:true:false:false"
      )
      Assert.strictEquals(byId("file").getAttribute("role"), "menuitem")
      Assert.equals(tabindexes(), ["0", "-1", "-1"])
      byId("file").focus()
      keydown(byId("file"), "ArrowRight")
      yield* tick
      Assert.strictEquals(document.activeElement, byId("edit"))
      Assert.equals(tabindexes(), ["-1", "0", "-1"])
      keydown(byId("edit"), "End")
      yield* tick
      Assert.strictEquals(document.activeElement, byId("view"))
      keydown(byId("view"), "ArrowRight")
      yield* tick
      Assert.strictEquals(document.activeElement, byId("file"))
      keydown(byId("file"), "ArrowLeft")
      yield* tick
      keydown(byId("view"), "Home")
      yield* tick
      Assert.strictEquals(document.activeElement, byId("file"))
      Assert.equals(log(), [])
      keydown(byId("file"), "ArrowDown")
      yield* tick
      Assert.isTrue(shown("file-positioner"))
      Assert.strictEquals(
        byId("file-positioner").getAttribute("data-side"),
        "bottom"
      )
      Assert.strictEquals(
        byId("file-positioner").getAttribute("data-align"),
        "start"
      )
      Assert.strictEquals(document.activeElement, item("new"))
      Assert.equals(log(), ["file RequestedOpen list-navigation"])
    }))

  it.effect("an arrow key in an open menu opens the next menu, after a click or the keyboard", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      mousedown(byId("file"))
      yield* tick
      Assert.isTrue(shown("file-positioner"))
      Assert.strictEquals(byId("bar").getAttribute("data-has-submenu-open"), "")
      Assert.strictEquals(
        byId("bar").getAttribute("data-part-state"),
        "horizontal:true:false:true"
      )
      keydown(document.activeElement!, "ArrowRight")
      yield* tick
      Assert.isFalse(shown("file-positioner"))
      Assert.isTrue(shown("edit-positioner"))
      Assert.strictEquals(document.activeElement, item("copy"))
      Assert.strictEquals(
        byId("edit-positioner").getAttribute("data-instant"),
        "group"
      )
      keydown(item("copy"), "ArrowLeft")
      yield* tick
      Assert.isTrue(shown("file-positioner"))
      Assert.isFalse(shown("edit-positioner"))
      Assert.strictEquals(document.activeElement, item("new"))
      keydown(item("new"), "ArrowLeft")
      yield* tick
      Assert.isTrue(shown("view-positioner"))
      keydown(item("zoom"), "Escape")
      yield* tick
      Assert.isFalse(shown("view-positioner"))
      Assert.strictEquals(document.activeElement, byId("view"))
      Assert.isUndefined(byId("bar").dataset.hasSubmenuOpen)
      Assert.strictEquals(
        byId("bar").getAttribute("data-part-state"),
        "horizontal:true:false:false"
      )
      Assert.equals(log(), [
        "file RequestedOpen trigger-press",
        "edit RequestedOpen list-navigation",
        "file RequestedOpen list-navigation",
        "view RequestedOpen list-navigation",
        "view RequestedClose escape-key"
      ])
    }))

  it.effect("hovering a trigger opens its menu only while another menu is open", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ independent: true })
      mouse(byId("edit"), "mouseenter")
      yield* tick
      Assert.isFalse(shown("edit-positioner"))
      mousedown(byId("file"))
      yield* tick
      let refocused = false
      byId("file").addEventListener("focus", () => {
        refocused = true
      })
      mouse(byId("edit"), "mouseenter")
      yield* tick
      Assert.isTrue(shown("edit-positioner"))
      Assert.isFalse(shown("file-positioner"))
      Assert.isFalse(refocused)
      mouse(byId("edit"), "mouseleave")
      yield* tick
      Assert.isTrue(shown("edit-positioner"))
      mousedown(byId("edit"))
      yield* tick
      Assert.isFalse(shown("edit-positioner"))
      Assert.equals(log(), [
        "file RequestedOpen trigger-press",
        "edit RequestedOpen trigger-hover",
        "file RequestedClose sibling-open",
        "edit RequestedClose trigger-press"
      ])
    }))

  it.effect("ArrowRight opens a submenu from its trigger, and moves to the next menu from a submenu item", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      keydown(byId("file"), "ArrowDown")
      yield* tick
      keydown(item("new"), "ArrowDown")
      yield* tick
      Assert.strictEquals(document.activeElement, item("share"))
      keydown(item("share"), "ArrowRight")
      yield* tick
      Assert.isTrue(shown("share-positioner"))
      Assert.isTrue(shown("file-positioner"))
      Assert.strictEquals(document.activeElement, item("email"))
      keydown(item("email"), "ArrowRight")
      yield* tick
      Assert.isFalse(shown("share-positioner"))
      Assert.isFalse(shown("file-positioner"))
      Assert.isTrue(shown("edit-positioner"))
      Assert.strictEquals(document.activeElement, item("copy"))
      Assert.containsAll([...log()], [
        "share RequestedOpen list-navigation",
        "edit RequestedOpen list-navigation"
      ])
    }))

  it.effect("a vertical menubar moves with ArrowDown, opens with ArrowRight and closes with ArrowLeft", () =>
    Effect.gen(function*() {
      yield* Effect.scoped(Effect.gen(function*() {
        const { log } = yield* mountPage({ orientation: "vertical" })
        Assert.strictEquals(
          byId("bar").getAttribute("aria-orientation"),
          "vertical"
        )
        Assert.strictEquals(
          byId("bar").getAttribute("data-orientation"),
          "vertical"
        )
        byId("file").focus()
        keydown(byId("file"), "ArrowDown")
        yield* tick
        Assert.strictEquals(document.activeElement, byId("edit"))
        Assert.isFalse(shown("edit-positioner"))
        keydown(byId("edit"), "ArrowLeft")
        yield* tick
        Assert.isFalse(shown("edit-positioner"))
        keydown(byId("edit"), "ArrowRight")
        yield* tick
        Assert.isTrue(shown("edit-positioner"))
        Assert.strictEquals(
          byId("edit-positioner").getAttribute("data-side"),
          "inline-end"
        )
        Assert.strictEquals(
          byId("edit-positioner").getAttribute("data-align"),
          "start"
        )
        Assert.strictEquals(document.activeElement, item("copy"))
        keydown(item("copy"), "ArrowDown")
        yield* tick
        Assert.strictEquals(document.activeElement, item("paste"))
        keydown(item("paste"), "ArrowLeft")
        yield* tick
        Assert.isFalse(shown("edit-positioner"))
        Assert.strictEquals(document.activeElement, byId("edit"))
        Assert.equals(log(), [
          "edit RequestedOpen list-navigation",
          "edit RequestedClose list-navigation"
        ])
      }))
      yield* mountPage({ orientation: "vertical", rtl: true })
      byId("edit").focus()
      keydown(byId("edit"), "ArrowLeft")
      yield* tick
      Assert.isTrue(shown("edit-positioner"))
    }))

  it.effect("a right-to-left DirectionProvider swaps the arrow keys over the root's CSS direction", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* geometry
      yield* BrowserHost.mountEffect(RightToLeftPage, {}, yield* container)
      yield* tick
      byId("file").focus()
      keydown(byId("file"), "ArrowLeft")
      yield* tick
      Assert.strictEquals(document.activeElement, byId("edit"))
      keydown(byId("edit"), "ArrowDown")
      yield* tick
      keydown(item("copy"), "ArrowLeft")
      yield* tick
      Assert.isFalse(shown("edit-positioner"))
      Assert.isTrue(shown("view-positioner"))
    }))

  it.effect("a menu open from the start counts as open, so hovering another trigger switches to it", () =>
    Effect.gen(function*() {
      yield* mountPage({ initial: ["file"] })
      Assert.isTrue(shown("file-positioner"))
      Assert.isTrue(byId("bar").hasAttribute("data-has-submenu-open"))
      let refocused = false
      byId("file").addEventListener("focus", () => {
        refocused = true
      })
      mouse(byId("edit"), "mouseenter")
      yield* tick
      Assert.isTrue(shown("edit-positioner"))
      Assert.isFalse(shown("file-positioner"))
      Assert.isFalse(refocused)
    }))

  it.effect("focus on another trigger while a menu is open switches to its menu, and a tap after it keeps it open", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      byId("edit").focus()
      yield* tick
      Assert.isFalse(shown("edit-positioner"))
      mousedown(byId("file"))
      yield* tick
      byId("edit").focus()
      yield* tick
      Assert.isTrue(shown("edit-positioner"))
      Assert.isFalse(shown("file-positioner"))
      Assert.strictEquals(
        document.activeElement?.getAttribute("aria-labelledby"),
        "edit"
      )
      byId("edit").dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          isPrimary: true,
          pointerType: "touch"
        })
      )
      byId("edit").dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          detail: 1,
          pointerType: "touch"
        })
      )
      yield* tick
      Assert.isTrue(shown("edit-positioner"))
      Assert.equals(log(), [
        "file RequestedOpen trigger-press",
        "edit RequestedOpen trigger-focus"
      ])
    }))

  it.effect("two triggers of one menu hand its popup over with the arrow keys and the pointer", () =>
    Effect.gen(function*() {
      yield* Effect.scoped(Effect.gen(function*() {
        yield* mountPage({ twin: true })
        byId("view").focus()
        keydown(byId("view"), "ArrowDown")
        yield* tick
        Assert.strictEquals(byId("view").getAttribute("aria-expanded"), "true")
        keydown(document.activeElement!, "ArrowRight")
        yield* tick
        Assert.strictEquals(byId("view2").getAttribute("aria-expanded"), "true")
        Assert.strictEquals(byId("view").getAttribute("aria-expanded"), "false")
        Assert.isTrue(shown("view-positioner"))
        Assert.strictEquals(document.activeElement, item("zoom"))
        mouse(byId("view"), "mouseenter")
        yield* tick
        Assert.strictEquals(byId("view").getAttribute("aria-expanded"), "true")
        Assert.strictEquals(byId("view2").getAttribute("aria-expanded"), "false")
      }))
      yield* mountPage({ initial: ["view"], twin: true })
      Assert.strictEquals(byId("view").getAttribute("aria-expanded"), "true")
      keydown(
        byId("view-positioner").querySelector("[role=menu]")!,
        "ArrowRight"
      )
      yield* tick
      Assert.strictEquals(byId("view2").getAttribute("aria-expanded"), "true")
      Assert.strictEquals(byId("view").getAttribute("aria-expanded"), "false")
      Assert.strictEquals(document.activeElement, item("zoom"))
    }))

  it.effect("a menu that becomes modal while open blocks the page but for the menubar", () =>
    Effect.gen(function*() {
      const { root } = yield* mountPage()
      root.send(Message.ChangedModal({ modal: false }))
      mousedown(byId("file"))
      yield* tick
      Assert.isFalse(byId("bar").hasAttribute("data-modal"))
      Assert.isNull(
        byId("file-positioner").querySelector("[data-menu-blocker]")
      )
      root.send(Message.ChangedModal({ modal: true }))
      yield* tick
      Assert.strictEquals(byId("bar").getAttribute("data-modal"), "")
      const blocker = byId("file-positioner").querySelector<HTMLElement>(
        "[data-menu-blocker]"
      )!
      Assert.isFalse(blocker.inert)
      Assert.notStrictEquals(blocker.style.getPropertyValue("clip-path"), "")
    }))

  it.effect("server HTML has the root as its one Tab stop, which hands focus to the first enabled trigger once hydrated", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* geometry
      const props = {
        orientation: "horizontal",
        disabled: false,
        fileDisabled: true,
        independent: false,
        rtl: false,
        initial: [],
        twin: false
      } as const
      const rendered = yield* HtmlServer.renderToHtml(Page, props)
      const app = yield* container
      app.innerHTML = rendered.html
      Assert.strictEquals(byId("bar").getAttribute("tabindex"), "0")
      Assert.equals(tabindexes(), ["-1", "-1", "-1"])
      byId("bar").focus()
      const root = yield* HtmlHydrate.hydrateEffect(
        Page,
        props,
        app,
        rendered.state
      )
      yield* root.adopted
      yield* tick
      Assert.isFalse(byId("bar").hasAttribute("tabindex"))
      Assert.equals(tabindexes(), ["-1", "0", "-1"])
      Assert.strictEquals(document.activeElement, byId("edit"))
    }))

  it.effect("a disabled first menu hands the Tab stop to the next trigger", () =>
    Effect.gen(function*() {
      yield* mountPage({ fileDisabled: true })
      Assert.isTrue(byId("file").hasAttribute("disabled"))
      Assert.equals(tabindexes(), ["-1", "0", "-1"])
      byId("edit").focus()
      keydown(byId("edit"), "ArrowLeft")
      yield* tick
      Assert.strictEquals(document.activeElement, byId("view"))
    }))

  it.effect("a disabled menubar disables every trigger and keeps none in the Tab order", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ disabled: true })
      Assert.equals(tabindexes(), ["-1", "-1", "-1"])
      Assert.isTrue(
        ["file", "edit", "view"].every((id) => byId(id).hasAttribute("disabled"))
      )
      mousedown(byId("file"))
      yield* tick
      Assert.isFalse(shown("file-positioner"))
      Assert.equals(log(), [])
    }))
})
