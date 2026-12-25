// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Schema } from "effect"
import { Component, UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlKeyboard, HtmlSubscription } from "effect/ui/html"
import { Dialog, DialogTrigger, Menu, PreviewCard, ToastProvider, Tooltip } from "effect/ui/kit"
import {
  activate,
  byId,
  click,
  container,
  emptyEditable,
  focusability,
  focusVisibility,
  holdExits,
  inIframe,
  key,
  layout,
  popovers,
  press,
  tick
} from "./utils/document.ts"

// The dialog's document work, in a DOM: what a press, a focus move or a
// close does once the dialog shows.

const OpenMethod = Schema.NullOr(
  Schema.Literals(["mouse", "touch", "pen", "keyboard"])
)

const Message = UiSchema.TaggedEnum({
  Closed: {},
  Switched: {},
  ShowedToasts: {},
  AddedControl: {},
  AllowedFocus: {},
  Removed: {},
  RequestedOpen: {
    which: Schema.String,
    triggerId: Schema.NullOr(Schema.String),
    method: OpenMethod
  },
  RequestedClose: { which: Schema.String, reason: Schema.String },
  Settled: { which: Schema.String, open: Schema.Boolean }
})

const Modal = Schema.Union([Schema.Boolean, Schema.Literal("trap-focus")])
const Config = Schema.Struct({
  modal: Modal,
  // The nested or second dialog's mode, when it isn't `modal`.
  nestedModal: Schema.optional(Modal),
  a: Schema.Boolean,
  b: Schema.Boolean,
  // Two sibling dialogs, a second one drawn after the first.
  siblings: Schema.Boolean,
  // Two triggers, and the dialog open for one of them.
  triggers: Schema.Boolean,
  detached: Schema.Boolean,
  marked: Schema.Boolean,
  // The consumer's own `autofocus`, on a field `initialFocus` doesn't mark.
  autofocus: Schema.optional(Schema.Boolean),
  keepMounted: Schema.optional(Schema.Boolean),
  finalFocus: Schema.optional(Schema.Boolean),
  openMethod: OpenMethod,
  refuse: Schema.Boolean,
  toast: Schema.Boolean,
  nested: Schema.Boolean,
  viewport: Schema.Boolean,
  backdrop: Schema.Boolean,
  finalMark: Schema.Boolean,
  initialFocus: Schema.optional(Schema.Boolean),
  skips: Schema.Boolean,
  topLayer: Schema.optional(Schema.Boolean)
})
type Config = typeof Config.Type

const config = (overrides: Partial<Config>): Config => ({
  modal: true,
  a: true,
  b: false,
  siblings: false,
  triggers: false,
  detached: false,
  marked: false,
  openMethod: null,
  refuse: false,
  toast: false,
  nested: false,
  viewport: false,
  backdrop: false,
  finalMark: false,
  skips: false,
  ...overrides
})

const Page = Html.component({
  name: "Page",
  props: Config,
  model: Schema.Struct({
    config: Config,
    a: Schema.Boolean,
    b: Schema.Boolean,
    triggerId: Schema.NullOr(Schema.String),
    method: OpenMethod,
    toasts: Schema.Boolean,
    late: Schema.Boolean,
    removed: Schema.Boolean,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: ($) => ({
    config: $.props,
    a: $.props.a,
    b: $.props.b,
    triggerId: $.props.triggers ? "ta" : null,
    method: null,
    toasts: $.props.toast,
    late: false,
    removed: false,
    log: []
  }),
  update: {
    Closed: ($) => ({ ...$.model, a: false }),
    ShowedToasts: ($) => ({ ...$.model, toasts: true }),
    AddedControl: ($) => ({ ...$.model, late: true }),
    Switched: ($) => ({
      ...$.model,
      config: { ...$.model.config, modal: $.model.config.modal === false }
    }),
    Removed: ($) => ({ ...$.model, removed: true }),
    AllowedFocus: ($) => ({
      ...$.model,
      config: { ...$.model.config, initialFocus: true }
    }),
    RequestedOpen: ($, { method, triggerId, which }) => ({
      ...$.model,
      [which]: true,
      triggerId,
      method,
      log: [...$.model.log, `RequestedOpen ${which} ${triggerId} ${method}`]
    }),
    RequestedClose: ($, { reason, which }) => ({
      ...$.model,
      [which]: $.model.config.refuse ? $.model[which as "a" | "b"] : false,
      log: [...$.model.log, `RequestedClose ${which} ${reason}`]
    }),
    Settled: ($, { open, which }) => ({
      ...$.model,
      log: [...$.model.log, `Settled ${which} ${open}`]
    })
  },
  view: (h, model) => {
    const props = model.config
    const on = (which: string) => ({
      RequestedOpen: ({ triggerId }: { readonly triggerId: string | null }) =>
        Message.RequestedOpen({ which, triggerId, method: null }),
      RequestedClose: ({ reason }: { readonly reason: string }) => Message.RequestedClose({ which, reason }),
      Settled: ({ open }: { readonly open: boolean }) => Message.Settled({ which, open })
    })
    return ToastProvider(h, {
      view: (toastProvider) =>
        h.div(
          h.button.attr("id", "page").children("Page"),
          h.div(
            model.late ? h.button.attr("id", "late").children("Late") : null
          ),
          h.button.attr("id", "shut").on("click", Message.Closed()).children(
            "Shut"
          ),
          h.button.attr("id", "switch").on("click", Message.Switched())
            .children(
              "Switch"
            ),
          h.button.attr("id", "reopen").on(
            "click",
            Message.RequestedOpen({ which: "a", triggerId: null, method: null })
          )
            .children(
              "Reopen"
            ),
          model.toasts
            ? toastProvider.viewport(h.div.attr("id", "toasts")).children(
              h.button.attr("id", "toast").children("Undo")
            )
            : null,
          props.detached
            ? DialogTrigger(h, {
              element: h.button.attr("id", "detached"),
              props: { open: model.a, popupId: "settings" },
              onPress: ({ method, triggerId }) => Message.RequestedOpen({ which: "a", triggerId, method })
            }).children("Settings")
            : null,
          model.removed && !props.nested ? null : Dialog(h, {
            key: "a",
            props: {
              open: model.a,
              modal: props.modal,
              id: props.detached ? "settings" : undefined,
              keepMounted: props.keepMounted,
              triggerId: model.triggerId,
              finalFocus: props.finalFocus,
              initialFocus: props.initialFocus,
              openMethod: props.openMethod ?? model.method,
              topLayer: props.topLayer
            },
            onEmit: on("a"),
            view: (dialog) => {
              const popup = dialog.popup(h.div.attr("class", "popup-a"))
                .children(
                  props.skips
                    ? [
                      h.fieldset.attr("disabled", "").children(
                        h.input.attr("id", "in-fieldset")
                      ),
                      h.input.attrs({
                        id: "invisible",
                        style: "visibility:hidden"
                      }),
                      h.input.attrs({ id: "r1", type: "radio", name: "size" }),
                      h.input.attrs({
                        id: "r2",
                        type: "radio",
                        name: "size",
                        checked: ""
                      })
                    ]
                    : null,
                  h.input.attrs({
                    id: "first",
                    autofocus: props.autofocus ? "" : undefined
                  }),
                  props.marked
                    ? dialog.initialFocus(h.input.attr("id", "second"))
                    : h.input.attr("id", "second"),
                  props.siblings
                    ? h.button.attr("id", "open-b").on(
                      "click",
                      Message.RequestedOpen({
                        which: "b",
                        triggerId: null,
                        method: null
                      })
                    )
                      .children("Open B")
                    : null,
                  props.nested
                    ? Dialog(h, {
                      key: "b",
                      props: {
                        open: model.b,
                        modal: props.nestedModal ?? props.modal
                      },
                      onEmit: on("b"),
                      view: (nestedDialog) =>
                        h.div(
                          nestedDialog.trigger(h.button.attr("id", "trigger-b"))
                            .children("B"),
                          model.removed
                            ? null
                            : nestedDialog.finalFocus(
                              h.button.attr("id", "final-b")
                            ).children("Back"),
                          model.removed ?
                            null :
                            nestedDialog.portal(h.div)?.children(
                              nestedDialog.popup(h.div).children(
                                h.input.attr("id", "b-field")
                              )
                            )
                        )
                    })
                    : null
                )
              return h.div(
                props.triggers
                  ? h.div(
                    dialog.trigger(h.button.attr("id", "ta")).children("A"),
                    dialog.trigger(h.button.attr("id", "tb")).children("B")
                  )
                  : props.detached
                  ? null
                  : dialog.trigger(h.button.attr("id", "trigger")).children(
                    "Open"
                  ),
                props.finalMark
                  ? dialog.finalFocus(h.button.attr("id", "final")).children(
                    "Final"
                  )
                  : null,
                h.output.attr("id", "close-method").children(
                  String(dialog.closeMethod)
                ),
                dialog.portal(h.div)?.children(
                  props.backdrop
                    ? dialog.backdrop(h.div.attr("id", "backdrop"))
                    : null,
                  props.viewport
                    ? dialog.viewport(h.div.attr("id", "viewport")).children(
                      popup
                    )
                    : popup
                )
              )
            }
          }),
          props.siblings
            ? Dialog(h, {
              key: "b",
              props: { open: model.b, modal: props.nestedModal ?? props.modal },
              onEmit: on("b"),
              view: (dialog) =>
                h.div(
                  dialog.trigger(h.button.attr("id", "trigger-b")).children(
                    "B"
                  ),
                  dialog.portal(h.div)?.children(
                    dialog.popup(h.div).children(h.input.attr("id", "b-field"))
                  )
                )
            })
            : null
        )
    })
  }
})

// A list whose rows a dialog deletes, drawn in the row it asks about or once
// beside the list.
const RowsMessage = UiSchema.TaggedEnum({
  Asked: { row: Schema.String },
  Kept: {},
  Deleted: {}
})
const Rows = Html.component({
  name: "Rows",
  props: Schema.Struct({ within: Schema.Boolean }),
  model: Schema.Struct({
    rows: Schema.Array(Schema.String),
    asked: Schema.NullOr(Schema.String)
  }),
  message: RowsMessage
}).make({
  init: () => ({ rows: ["a", "b", "c"], asked: null }),
  update: {
    Asked: ($, { row }) => $.evolve({ asked: row }),
    Kept: ($) => $.evolve({ asked: null }),
    Deleted: ($) => ({ rows: $.model.rows.filter((row) => row !== $.model.asked), asked: null })
  },
  view: (h, model) => {
    const ask = (id: string, open: boolean, row: string | null) =>
      Dialog(h, {
        key: id,
        props: { id, open, triggerId: row },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => RowsMessage.Kept(),
          Settled: () => undefined
        },
        view: (dialog) =>
          h.div(
            dialog.portal(h.div)?.children(
              dialog.popup(h.div).children(
                h.button.attr("id", "delete").on("click", RowsMessage.Deleted()).children("Delete")
              )
            )
          )
      })
    return h.div(
      h.ul(model.rows.map((row) =>
        h.li.key(row).children(
          h.a.attrs({ id: `open-${row}`, href: `/${row}` }).children(row),
          DialogTrigger(h, {
            element: h.button.attr("id", row),
            props: { open: model.asked === row, popupId: h.props.within ? `ask-${row}` : "ask" },
            onPress: () => RowsMessage.Asked({ row })
          }).children("Delete"),
          h.props.within ? ask(`ask-${row}`, model.asked === row, row) : null
        )
      )),
      h.props.within ? null : ask("ask", model.asked !== null, model.asked)
    )
  }
})

// A menu that stays open under the dialog it holds.
const Renaming = Html.component({
  name: "Renaming",
  model: Schema.Null,
  message: UiSchema.TaggedEnum({})
}).make({
  init: () => null,
  update: {},
  view: (h) =>
    Menu(h, {
      props: { open: true, items: [{ value: "archive", label: "Archive" }] },
      onEmit: () => undefined,
      view: (menu) =>
        menu.positioner(h.div).children(
          menu.popup(h.div).children(
            menu.item({ element: h.div, value: "archive" }).children("Archive"),
            Dialog(h, {
              props: { open: true },
              onEmit: () => undefined,
              view: (dialog) =>
                h.div(dialog.portal(h.div)?.children(dialog.popup(h.div).children(h.input.attr("id", "name"))))
            })
          )
        )
    })
})

// A shell with document shortcuts, and a modal it opens over itself.
const ShellMessage = UiSchema.TaggedEnum({
  Shortcut: { name: Schema.String },
  RequestedClose: { reason: Schema.String }
})
const Shell = Html.component({
  name: "Shell",
  model: Schema.Struct({
    open: Schema.Boolean,
    log: Schema.Array(Schema.String)
  }),
  message: ShellMessage
}).make({
  init: () => ({ open: true, log: [] }),
  update: {
    Shortcut: ($, { name }) => ({ ...$.model, log: [...$.model.log, name] }),
    RequestedClose: ($, { reason }) => ({
      open: false,
      log: [...$.model.log, `RequestedClose ${reason}`]
    })
  },
  view: (h, model) =>
    Dialog(h, {
      props: { open: model.open, modal: true },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: ({ reason }) => ShellMessage.RequestedClose({ reason }),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div(
          dialog.trigger(h.button.attr("id", "trigger")).children("Open"),
          dialog.portal(h.div)?.children(
            dialog.popup(h.div).children(
              h.button.attr("id", "inside").children("Inside")
            )
          )
        )
    }),
  subscriptions: () => [
    HtmlSubscription.onDocument(
      "keydown",
      HtmlKeyboard.shortcuts(
        ["?", "Escape"].map((key) => ({
          key,
          message: ShellMessage.Shortcut({ name: key })
        }))
      ),
      { preventDefault: true }
    )
  ]
})

// A modal with a tooltip in it, and a preview card open outside it.
const HintMessage = UiSchema.TaggedEnum({
  RequestedHint: { open: Schema.Boolean },
  RequestedClose: {}
})
const Hinted = Html.component({
  name: "Hinted",
  props: Schema.Struct({ card: Schema.Boolean }),
  model: Schema.Struct({ open: Schema.Boolean, hint: Schema.Boolean }),
  message: HintMessage
}).make({
  init: () => ({ open: true, hint: false }),
  update: {
    RequestedHint: ($, { open }) => ({ ...$.model, hint: open }),
    RequestedClose: ($) => ({ ...$.model, open: false })
  },
  view: (h, model) =>
    Dialog(h, {
      // Only trap-focus lets a card outside the dialog keep focus.
      props: { open: model.open, modal: h.props.card ? "trap-focus" : true },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => HintMessage.RequestedClose(),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div(
          PreviewCard(h, {
            props: { open: h.props.card },
            onEmit: {
              RequestedOpen: () => undefined,
              RequestedClose: () => undefined,
              Settled: () => undefined
            },
            view: (card) =>
              h.div(
                card.trigger({ element: h.a.attr("href", "/a") }).children("A"),
                card.portal(h.div)?.children(
                  card.positioner(h.div).children(
                    card.popup(h.div).children(
                      h.a.attrs({ id: "card-link", href: "/b" }).children("B")
                    )
                  )
                )
              )
          }),
          dialog.portal(h.div)?.children(
            dialog.popup(h.div).children(
              Tooltip(h, {
                props: { open: model.hint },
                onEmit: (event) =>
                  HintMessage.RequestedHint({
                    open: event._tag === "RequestedOpen"
                  }),
                view: (tooltip) =>
                  h.div(
                    tooltip.trigger(h.button.attr("id", "hinted")).children(
                      "B"
                    ),
                    tooltip.positioner(h.div).children(
                      tooltip.popup(h.div).children("Bold")
                    )
                  )
              })
            )
          )
        )
    })
})

const mountPage = Effect.fnUntraced(
  function*(overrides: Partial<Config>, into?: HTMLElement) {
    if (into === undefined) yield* popovers
    const app = into ?? (yield* container)
    const root = yield* BrowserHost.mountEffect(Page, config(overrides), app)
    yield* tick
    return { app, log: () => root.model()!.log, send: root.send }
  }
)

const escape = (init: KeyboardEventInit = {}, target: EventTarget = document) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      ...init
    })
  )
const tab = (shiftKey = false) => {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true
  })
  document.dispatchEvent(event)
  return event.defaultPrevented
}
const layerOf = (dialog: Element) => dialog.querySelector(":scope > [data-dialog-blocker]")!
// Whether the page would scroll, or zoom with two fingers, under a touch drag.
const drag = (target: Element, fingers = 1) => {
  const event = new TouchEvent("touchmove", {
    bubbles: true,
    cancelable: true,
    touches: Array.from(
      { length: fingers },
      (_, identifier) => new Touch({ identifier, target })
    )
  })
  target.dispatchEvent(event)
  return !event.defaultPrevented
}

const elsewhere = Effect.acquireRelease(
  Effect.sync(() => {
    const other = document.implementation.createHTMLDocument()
    return other.body.appendChild(other.createElement("div"))
  }),
  (element) => Effect.sync(() => element.remove())
)

const closeWatchers = (
  platform: { readonly android: boolean; readonly closeWatcher: boolean }
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const made: Array<
        { destroyed: boolean; request: (cancelable: boolean) => boolean }
      > = []
      class Watcher extends EventTarget {
        destroyed = false
        constructor() {
          super()
          made.push(this)
        }
        destroy() {
          this.destroyed = true
        }
        request(cancelable: boolean) {
          const cancel = new Event("cancel", { cancelable })
          this.dispatchEvent(cancel)
          if (cancel.defaultPrevented) return true
          this.destroyed = true
          this.dispatchEvent(new Event("close"))
          return false
        }
      }
      const userAgent = platform.android
        ? "Mozilla/5.0 (Linux; Android 14) Chrome/130.0"
        : navigator.userAgent
      Object.defineProperty(navigator, "userAgent", {
        value: userAgent,
        configurable: true
      })
      if (platform.closeWatcher) {
        Object.assign(window, { CloseWatcher: Watcher })
      }
      return () => made.filter((watcher) => !watcher.destroyed)
    }),
    () =>
      Effect.sync(() => {
        delete (navigator as { userAgent?: string }).userAgent
        delete (window as { CloseWatcher?: unknown }).CloseWatcher
      })
  )
const android = { android: true, closeWatcher: true }
const back = (
  live: () => ReadonlyArray<{ request: (cancelable: boolean) => boolean }>,
  cancelable = true
) => {
  const watchers = live()
  assert.strictEqual(watchers.length, 1)
  return watchers[0]!.request(cancelable)
}

const dismissals = (log: ReadonlyArray<string>) => log.filter((line) => line.startsWith("RequestedClose"))
const opens = (log: ReadonlyArray<string>) => log.filter((line) => line.startsWith("RequestedOpen"))

// The tests share one document, and move focus.
describe("Dialog in a document", { concurrent: false }, () => {
  it.effect("a press inside the upper of two sibling dialogs is no press outside the lower one", () =>
    Effect.gen(function*() {
      for (const modal of [true, "trap-focus"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { log } = yield* mountPage({ modal, siblings: true, b: true })
          click(byId("b-field"))
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [], String(modal))
          // A press outside both is the upper dialog's alone.
          click(
            modal === true
              ? layerOf(document.querySelectorAll("[data-dialog-portal]")[1]!)
              : byId("page")
          )
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [
            "RequestedClose b outside-press"
          ], String(modal))
        }))
      }
    }))

  it.effect("a dialog that isn't a modal takes no sibling's focus handoff as focus leaving it, but the user's", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({ modal: false, siblings: true })
      // A button in A opens B, and B takes focus as it shows.
      byId("open-b").click()
      yield* tick
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      assert.strictEqual(document.activeElement?.id, "b-field")
      // One Escape closes B, which gives focus back to its trigger, outside A.
      escape()
      yield* tick
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose b escape-key"])
      assert.strictEqual(document.activeElement?.id, "trigger-b")
      assert.strictEqual(app.querySelectorAll("[data-dialog-portal]").length, 1)
      // Focus the user moves out of A still closes it.
      byId("page").focus()
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose b escape-key",
        "RequestedClose a focus-out"
      ])
    }))

  it.effect("of two dialogs open from the start, the upper one takes focus, and neither closes", () =>
    Effect.gen(function*() {
      const focused: Array<string> = []
      const record = (event: FocusEvent) => focused.push((event.target as Element).id)
      document.addEventListener("focusin", record)
      yield* Effect.addFinalizer(() => Effect.sync(() => document.removeEventListener("focusin", record)))
      const { log } = yield* mountPage({
        modal: false,
        siblings: true,
        b: true
      })
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      assert.strictEqual(document.activeElement?.id, "b-field")
      // The lower one doesn't take focus after the browser gave it to the upper one.
      assert.notInclude(focused.slice(focused.indexOf("b-field")), "first")
    }))

  it.effect("a press on another of the dialog's triggers is no press outside, and focus goes back to the latest", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ modal: false, triggers: true })
      press(byId("tb"))
      byId("tb").click()
      yield* tick
      assert.deepStrictEqual(opens(log()), ["RequestedOpen a tb null"])
      assert.deepStrictEqual(dismissals(log()), [])
      byId("first").focus()
      escape()
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement?.id, "tb")
    }))

  it.effect("a touch-opened dialog honors marked initial focus and can skip return focus", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const { app } = yield* mountPage({
        openMethod: "touch",
        marked: true,
        finalFocus: false
      })
      assert.strictEqual(document.activeElement?.id, "second")
      escape()
      yield* tick
      assert.isNotNull(app.querySelector("[data-dialog-portal]"))
      assert.strictEqual(document.activeElement, document.body)
      finish()
      yield* tick
      yield* tick
      assert.isNull(app.querySelector("[data-dialog-portal]"))
      assert.strictEqual(document.activeElement, document.body)
    }))

  it.effect("a refused Escape keeps the dialog open as often as it's pressed, but not an input method's", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({ refuse: true })
      const dialog = app.querySelector("[data-dialog-portal]")!
      byId("second").focus()
      for (let i = 0; i < 4; i++) escape()
      escape({ isComposing: true })
      escape({ keyCode: 229 })
      byId("second").dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true })
      )
      escape()
      yield* tick
      assert.deepStrictEqual(
        dismissals(log()),
        Array(4).fill("RequestedClose a escape-key")
      )
      assert.isTrue(dialog.matches(":popover-open"))
      assert.strictEqual(document.activeElement?.id, "second")
    }))

  it.effect("a looping animation inside the dialog doesn't hold its close", () =>
    Effect.gen(function*() {
      const looping = {
        effect: { getComputedTiming: () => ({ endTime: Infinity }) },
        finished: new Promise(() => {})
      }
      const original = Element.prototype.getAnimations
      Element.prototype.getAnimations = () => [looping as unknown as Animation]
      yield* Effect.addFinalizer(() => Effect.sync(() => (Element.prototype.getAnimations = original)))
      const { app, log } = yield* mountPage({ modal: false })
      byId("page").focus()
      yield* tick
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose a focus-out"])
      assert.isNull(app.querySelector("[data-dialog-portal]"))
      assert.include(log(), "Settled a false")
    }))

  it.effect("a detached trigger reports how it was pressed, points at the dialog, and gets focus back", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({
        modal: false,
        detached: true,
        a: false
      })
      const trigger = byId("detached")
      assert.isNull(trigger.getAttribute("aria-controls"))
      press(trigger, "touch")
      trigger.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          detail: 1,
          pointerType: "touch"
        })
      )
      yield* tick
      yield* tick
      assert.deepStrictEqual(opens(log()), ["RequestedOpen a detached touch"])
      assert.strictEqual(trigger.getAttribute("aria-controls"), "settings")
      assert.strictEqual(document.querySelector(".popup-a")?.id, "settings")
      assert.strictEqual(
        document.activeElement,
        document.querySelector(".popup-a")
      )
      press(trigger)
      yield* tick
      // A press on the trigger is the trigger's, not one outside.
      assert.deepStrictEqual(dismissals(log()), [])
      escape()
      yield* tick
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose a escape-key"])
      assert.strictEqual(document.activeElement?.id, "detached")
    }))

  it.effect("a modal keeps the page's document shortcuts from firing, Escape included, until it closes", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Shell, {}, app)
      yield* tick
      const key = (key: string, target: EventTarget) =>
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
        )
      byId("inside").focus()
      key("?", byId("inside"))
      key("Escape", byId("inside"))
      yield* tick
      yield* tick
      assert.deepStrictEqual(root.model()!.log, ["RequestedClose escape-key"])
      key("?", document.body)
      yield* tick
      assert.deepStrictEqual(root.model()!.log, [
        "RequestedClose escape-key",
        "?"
      ])
    }))

  it.effect("a menu around a dialog takes none of the keys typed in it", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* BrowserHost.mountEffect(Renaming, {}, yield* container)
      yield* tick
      for (const typed of ["a", " ", "ArrowDown", "Home", "Enter"]) {
        assert.isFalse(key(byId("name"), typed).defaultPrevented, typed)
      }
      assert.strictEqual(document.activeElement?.id, "name")
    }))

  it.effect("Escape closes a tooltip open in a modal first, and the modal only on the next press", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Hinted, { card: false }, app)
      yield* tick
      byId("hinted").focus()
      root.send(HintMessage.RequestedHint({ open: true }))
      yield* tick
      escape({}, byId("hinted"))
      yield* tick
      yield* tick
      assert.deepStrictEqual(root.model(), { open: true, hint: false })
      assert.strictEqual(document.activeElement?.id, "hinted")
      escape({}, byId("hinted"))
      yield* tick
      yield* tick
      assert.isFalse(root.model()!.open)
    }))

  it.effect("a trap-focus modal leaves Tab from a preview card open outside it to the browser", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* container
      yield* BrowserHost.mountEffect(Hinted, { card: true }, app)
      yield* tick
      byId("card-link").focus()
      assert.isFalse(tab())
      assert.strictEqual(document.activeElement?.id, "card-link")
    }))

  it.effect("a modal hides the page without making it inert, leaves live regions exposed and locks scrolling until close", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { app, log } = yield* mountPage({ toast: true, refuse: true })
      const dialog = app.querySelector("[data-dialog-portal]")!
      const background = ["page", "shut", "trigger"].map((id) => byId(id))
      const hidden = () => background.map((node) => node.getAttribute("aria-hidden"))
      for (const node of background) assert.isNull(node.closest("[inert]"))
      byId("page").focus()
      assert.strictEqual(document.activeElement?.id, "first")
      assert.deepStrictEqual(hidden(), ["true", "true", "true"])
      for (
        const element of [
          byId("toast"),
          app,
          app.firstElementChild!,
          dialog.parentElement!
        ]
      ) {
        assert.isNull(element.closest("[inert],[aria-hidden=true]"))
      }
      assert.strictEqual(document.body.style.overflowY, "hidden")
      assert.isNull(layerOf(dialog).getAttribute("inert"))
      assert.isFalse(drag(layerOf(dialog)))
      assert.isTrue(drag(layerOf(dialog), 2))
      assert.isTrue(drag(byId("first")))
      escape()
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose a escape-key"])
      assert.deepStrictEqual(hidden(), ["true", "true", "true"])
      byId("shut").click()
      yield* tick
      assert.isTrue(dialog.isConnected)
      assert.deepStrictEqual(hidden(), [null, null, null])
      assert.strictEqual(document.body.style.overflowY, "")
      assert.strictEqual(layerOf(dialog).getAttribute("inert"), "")
    }))

  it.effect("a modal in a shadow root hides its neighbours there and on the page, but not its host or a status region, and Tab moves through it", () =>
    Effect.gen(function*() {
      yield* popovers
      const host = yield* container
      const neighbour = yield* container
      const shadow = host.attachShadow({ mode: "open" })
      const sibling = shadow.appendChild(document.createElement("p"))
      const status = shadow.appendChild(document.createElement("div"))
      status.setAttribute("role", "status")
      yield* mountPage({}, shadow.appendChild(document.createElement("div")))
      assert.deepStrictEqual(
        [host, neighbour, sibling, status, shadow.getElementById("page")!]
          .map((element) => element.getAttribute("aria-hidden")),
        [null, "true", "true", null, "true"]
      )
      assert.strictEqual(shadow.activeElement?.id, "first")
      assert.isFalse(tab())
      shadow.getElementById("second")!.focus()
      assert.isTrue(tab())
      assert.strictEqual(shadow.activeElement?.id, "first")
    }))

  it.effect("a modal hides new content and reclaims focus, leaving live regions and the inspector usable", () =>
    Effect.gen(function*() {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
      svg.setAttribute("tabindex", "0")
      const popover = document.createElement("div")
      popover.setAttribute("popover", "manual")
      const inspector = document.createElement("iframe")
      inspector.srcdoc = "<!doctype html>"
      inspector.setAttribute("data-effect-ui-devtools", "")
      const added = () => {
        const region = document.createElement("div")
        region.append(
          document.createElement("p"),
          document.createElement("div")
        )
        region.lastElementChild!.setAttribute("aria-live", "polite")
        return region
      }
      const late = added()
      const button = late.lastElementChild!.appendChild(
        document.createElement("button")
      )
      button.append(document.createElement("output"))
      const host = document.createElement("div")
      yield* Effect.acquireRelease(
        Effect.sync(() => document.body.append(svg, host)),
        () => Effect.sync(() => [svg, popover, host, late, inspector].forEach((node) => node.remove()))
      )
      host.tabIndex = -1
      host.focus()
      host.addEventListener("blur", () => document.body.append(popover), { once: true })
      const { app } = yield* mountPage({})
      assert.strictEqual(svg.getAttribute("aria-hidden"), "true")
      svg.focus()
      assert.strictEqual(document.activeElement?.id, "first")
      app.tabIndex = -1
      app.focus()
      assert.strictEqual(document.activeElement?.id, "first")
      // Only the inspector stays usable above the modal.
      assert.strictEqual(popover.getAttribute("aria-hidden"), "true")
      document.body.append(late, inspector)
      yield* tick
      assert.isFalse(inspector.hasAttribute("inert"))
      assert.deepStrictEqual(
        [late, ...late.children, inspector].map((node) => node.getAttribute("aria-hidden")),
        [null, "true", null, null]
      )
      button.focus()
      assert.strictEqual(document.activeElement, button)
      // A live region added to a hidden host, and a marked element moved into
      // the popup, leave the hidden page.
      assert.strictEqual(host.getAttribute("aria-hidden"), "true")
      const region = host.appendChild(document.createElement("div"))
      region.setAttribute("role", "status")
      const moved = late.firstElementChild!
      document.querySelector(".popup-a")!.append(moved)
      yield* tick
      assert.isNull(host.getAttribute("aria-hidden"))
      assert.isNull(moved.getAttribute("aria-hidden"))
      // So does a role that comes or goes on an element already there.
      region.removeAttribute("role")
      yield* tick
      assert.strictEqual(host.getAttribute("aria-hidden"), "true")
      region.setAttribute("role", "alert")
      yield* tick
      assert.isNull(host.getAttribute("aria-hidden"))
      byId("shut").click()
      yield* tick
      assert.isNull(late.querySelector("[aria-hidden]"))
      assert.isNull(svg.getAttribute("aria-hidden"))
      assert.isNull(popover.getAttribute("aria-hidden"))
    }))

  it.effect("a modal hides the page once focus leaves it, makes its embedded documents inert, and keeps both through application writes until close", () =>
    Effect.gen(function*() {
      const host = yield* container
      const frame = document.createElement("iframe")
      frame.srcdoc = "<!doctype html>"
      const embedded = [frame, document.createElement("object"), document.createElement("embed")]
      host.append(...embedded)
      const [focused, next] = [0, 1].map(() => host.appendChild(document.createElement("button")))
      focused.focus()
      focused.addEventListener("blur", () => next.focus(), { once: true })
      yield* mountPage({})
      assert.strictEqual(host.getAttribute("aria-hidden"), "true")
      assert.isFalse(host.inert)
      for (const element of embedded) assert.isTrue(element.inert)
      host.setAttribute("aria-hidden", "false")
      for (const element of embedded) element.inert = false
      yield* tick
      assert.strictEqual(host.getAttribute("aria-hidden"), "true")
      for (const element of embedded) assert.isTrue(element.inert)
      // The application's latest value is the one restored on close.
      host.setAttribute("aria-hidden", "true")
      byId("shut").click()
      yield* tick
      assert.strictEqual(host.getAttribute("aria-hidden"), "true")
      for (const element of embedded) assert.isFalse(element.inert)
    }))

  it.effect("a modal in a shadow root leaves a field slotted into its popup usable", () =>
    Effect.gen(function*() {
      yield* popovers
      const host = yield* container
      const shadow = host.attachShadow({ mode: "open" })
      const field = host.appendChild(document.createElement("input"))
      field.slot = "field"
      yield* mountPage({}, shadow.appendChild(document.createElement("div")))
      const slot = document.createElement("slot")
      slot.name = "field"
      shadow.querySelector(".popup-a")!.append(slot)
      yield* tick
      assert.isNull(field.closest("[inert],[aria-hidden=true]"))
      field.focus()
      yield* tick
      assert.strictEqual(document.activeElement, field)
    }))

  it.effect("a non-modal dialog opened from a modal stays usable while the page stays hidden", () =>
    Effect.gen(function*() {
      yield* mountPage({ siblings: true, nestedModal: false })
      byId("open-b").click()
      yield* tick
      assert.isNull(byId("b-field").closest("[inert],[aria-hidden=true]"))
      assert.strictEqual(byId("page").getAttribute("aria-hidden"), "true")
    }))

  it.effect("a trap-focus dialog in a shadow root inside a modal only hides the modal's content", () =>
    Effect.gen(function*() {
      yield* mountPage({})
      const host = document.querySelector(".popup-a")!.appendChild(
        document.createElement("div")
      )
      const shadow = host.attachShadow({ mode: "open" })
      yield* mountPage(
        { modal: "trap-focus" },
        shadow.appendChild(document.createElement("div"))
      )
      assert.strictEqual(
        shadow.getElementById("page")!.getAttribute("aria-hidden"),
        "true"
      )
      assert.isNull(shadow.getElementById("page")!.closest("[inert]"))
      assert.strictEqual(byId("first").getAttribute("aria-hidden"), "true")
      assert.strictEqual(byId("page").getAttribute("aria-hidden"), "true")
    }))

  it.effect("trap-focus hides the page but leaves its scroll and focus alone", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ modal: "trap-focus" })
      assert.strictEqual(byId("page").getAttribute("aria-hidden"), "true")
      assert.isNull(byId("page").getAttribute("inert"))
      assert.strictEqual(document.body.style.overflowY, "")
      byId("page").focus()
      yield* tick
      assert.strictEqual(document.activeElement?.id, "page")
      assert.isFalse(tab())
      byId("first").focus()
      assert.isFalse(tab())
      assert.deepStrictEqual(dismissals(log()), [])
    }))

  it.effect("a modal takes a click on its layer as outside, and not a press on the toasts above it", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({ toast: true })
      const layer = layerOf(app.querySelector("[data-dialog-portal]")!)
      click(byId("toast"))
      press(layer)
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      press(byId("first"))
      layer.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          detail: 1,
          pointerType: "mouse"
        })
      )
      press(layer, "mouse")
      layer.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          isPrimary: true,
          button: 2
        })
      )
      layer.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          detail: 1,
          pointerType: "mouse"
        })
      )
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      escape({}, byId("toast"))
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      click(layer)
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
    }))

  it.effect("trap-focus takes a press on late toasts as outside, but not one on what the page added since", () =>
    Effect.gen(function*() {
      const { log, send } = yield* mountPage({ modal: "trap-focus" })
      const root = document.body.appendChild(document.createElement("div"))
      const label = document.createElement("span")
      label.setAttribute("role", "presentation")
      document.querySelector(".popup-a")!.appendChild(label)
      yield* Effect.addFinalizer(() => Effect.sync(() => root.remove()))
      send(Message.AddedControl())
      yield* tick
      click(root.appendChild(document.createElement("button")))
      click(byId("late"))
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      send(Message.ShowedToasts())
      yield* tick
      press(byId("toast"))
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
    }))

  it.effect("a non-modal dialog takes a click on late toasts as outside", () =>
    Effect.gen(function*() {
      const { log, send } = yield* mountPage({ modal: false })
      send(Message.ShowedToasts())
      yield* tick
      click(byId("toast"))
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
    }))

  it.effect("focus skips what Tab doesn't reach, and a focused element that can't keep it gives focus to the popup", () =>
    Effect.gen(function*() {
      const { app } = yield* mountPage({ skips: true })
      assert.strictEqual(document.activeElement?.id, "r2")
      const popup = app.querySelector(".popup-a")!
      const second = byId("second")
      for (const change of ["disabled", "inert", "remove"] as const) {
        second.focus()
        yield* tick
        assert.strictEqual(document.activeElement, second, change)
        if (change === "remove") second.remove()
        else second.setAttribute(change, "")
        yield* tick
        assert.strictEqual(document.activeElement, popup, change)
        if (change !== "remove") second.removeAttribute(change)
      }
    }))

  it.effect("a dialog opens with focus on its first control in sight, or on the popup when all are scrolled out of it", () =>
    Effect.gen(function*() {
      const place = yield* layout
      for (
        const [scroller, height, first, second, focused] of [
          ["popup", 300, 100, 200, "first"],
          ["popup", 300, 800, 200, "second"],
          ["popup", 300, 800, 850, "popup"],
          ["viewport", 300, 800, 850, "popup"],
          // A popup that grows as it enters has no height yet.
          ["popup", 0, 100, 200, "first"]
        ] as const
      ) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* mountPage({ a: false, keepMounted: true, viewport: true })
          const viewport = byId("viewport")
          const popup = document.querySelector<HTMLElement>(".popup-a")!
          const tops = [[viewport, 0], [popup, 0], [byId("first"), first], [byId("second"), second]] as const
          for (const [element, top] of tops) {
            // Laid out in the window, and drawn below it, where it slides in from.
            place(element, 0, top, 10, 10)
            element.getBoundingClientRect = () => new DOMRect(0, top + 2000, 10, 10)
          }
          const box = scroller === "popup" ? popup : viewport
          box.style.overflowY = "auto"
          Object.defineProperties(box, { clientHeight: { value: height }, scrollHeight: { value: 900 } })
          byId("trigger").click()
          yield* tick
          assert.strictEqual(
            document.activeElement,
            focused === "popup" ? popup : byId(focused),
            `${scroller} ${height} ${first} ${second}`
          )
        }))
      }
    }))

  it.effect("Tab from static content moves natively, and a stop at the popup's far edge wraps", () =>
    Effect.gen(function*() {
      yield* mountPage({})
      const first = byId("first")
      const second = byId("second")
      const popup = first.parentElement!
      const wrapper = document.createElement("div")
      wrapper.tabIndex = -1
      wrapper.textContent = "Static"
      first.before(wrapper)
      wrapper.append(first)

      wrapper.focus()
      // Simulate the caret left by a click in Firefox.
      document.getSelection()!.collapse(wrapper.firstChild, 1)
      assert.isFalse(tab(true))
      assert.strictEqual(document.getSelection()!.rangeCount, 0)
      const start = popup.firstElementChild as HTMLElement
      assert.strictEqual(start.tabIndex, 0)
      start.focus()
      assert.strictEqual(document.activeElement, second)

      wrapper.focus()
      assert.isFalse(tab())
      const end = popup.lastElementChild as HTMLElement
      assert.strictEqual(end.tabIndex, 0)
      end.focus()
      assert.strictEqual(document.activeElement, first)
    }))

  it.effect("Tab reaches editing hosts, media controls and a details without a summary, skipping a details with a summary or what a closed details hides", () =>
    Effect.gen(function*() {
      yield* emptyEditable
      yield* mountPage({})
      const popup = document.querySelector(".popup-a")!
      for (
        const [html, wraps] of [
          ["<div contenteditable></div>", true],
          ["<div contenteditable=\"true\"></div>", true],
          ["<div contenteditable=\"plaintext-only\"></div>", true],
          ["<details>More</details>", true],
          ["<audio controls></audio>", true],
          ["<video controls></video>", true],
          ["<details><summary>More</summary></details>", false]
        ] as const
      ) {
        popup.insertAdjacentHTML("beforeend", html)
        const last = popup.lastElementChild as HTMLElement
        last.focus()
        assert.strictEqual(tab(), wraps, html)
        if (wraps) assert.strictEqual(document.activeElement?.id, "first", html)
        last.remove()
      }
      // When script can't focus the disclosure, the wrap leaves the move to the browser.
      yield* focusability
      const details = popup.appendChild(document.createElement("details"))
      details.appendChild(document.createElement("button")).id = "inner"
      byId("first").focus()
      assert.isFalse(tab(true))
      assert.strictEqual(
        document.activeElement?.previousElementSibling,
        details
      )
      details.open = true
      details.prepend(byId("first"), byId("second"))
      byId("inner").focus()
      assert.isFalse(tab())
      assert.strictEqual(document.activeElement?.nextElementSibling, details)
    }))

  it.effect("a kept-mounted modal keeps its popup element as it opens, closes and reopens", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({ a: false, keepMounted: true })
      const popup = app.querySelector(".popup-a")
      assert.isNotNull(popup)
      byId("trigger").click()
      yield* tick
      assert.strictEqual(app.querySelector(".popup-a"), popup)
      click(layerOf(app.querySelector("[data-dialog-portal]")!))
      yield* tick
      yield* tick
      assert.include(log(), "Settled a false")
      assert.strictEqual(app.querySelector(".popup-a"), popup)
      byId("reopen").click()
      yield* tick
      assert.strictEqual(app.querySelector(".popup-a"), popup)
    }))

  it.effect("a touch on the page dismisses as it lands and presses it, and one on the dialog's own surface dismisses on its tap alone", () =>
    Effect.gen(function*() {
      for (
        const [own, overrides] of [
          [false, { modal: false }],
          [true, { modal: true }],
          [true, { modal: true, backdrop: true }],
          [true, { modal: false, backdrop: true }],
          [true, { modal: "trap-focus", viewport: true }]
        ] satisfies ReadonlyArray<readonly [boolean, Partial<Config>]>
      ) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { log } = yield* mountPage(overrides)
          const label = JSON.stringify(overrides)
          const page = byId("page")
          const asked = ["RequestedClose a outside-press"]
          const surface = !own
            ? page
            : byId("backdrop") ?? byId("viewport") ?? layerOf(document.querySelector("[data-dialog-portal]")!)
          let presses = 0
          page.addEventListener("click", () => presses++)
          const finger = (type: string, pointerId = 0) =>
            surface.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, pointerType: "touch" }))

          press(surface, "touch")
          yield* tick
          assert.deepStrictEqual(dismissals(log()), own ? [] : asked, label)
          if (own) {
            // A finger that slides away takes its press back, whether or not
            // the browser scrolls with it, and so does a second finger.
            finger("pointercancel")
            activate(surface, "touch")
            press(surface, "touch")
            finger("pointerup")
            press(surface, "touch")
            finger("pointerdown", 2)
            activate(surface, "touch")
            finger("pointerup")
            finger("pointerup", 2)
            yield* tick
            assert.deepStrictEqual(dismissals(log()), [], label)
            press(surface, "touch")
          }
          finger("pointerup")
          // The browser's mouse events for a tap come after the touch and
          // before the click, and move focus to what they land on.
          const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
          surface.dispatchEvent(down)
          assert.strictEqual(down.defaultPrevented, overrides.modal !== false, label)
          activate(surface, "touch")
          yield* tick
          assert.deepStrictEqual(dismissals(log()), asked, label)
          assert.strictEqual(presses, own ? 0 : 1, label)
          assert.strictEqual(document.activeElement?.id, "trigger", label)
        }))
      }
    }))

  it.effect("a click on the backdrop asks to close once", () =>
    Effect.gen(function*() {
      // A refused close keeps the dialog open, so a second ask would count.
      const { log } = yield* mountPage({ backdrop: true, refuse: true })
      click(byId("backdrop"))
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
    }))

  it.effect("drawn in place, it isn't modal and opens without moving focus", () =>
    Effect.gen(function*() {
      const { app, log, send } = yield* mountPage({
        a: false,
        modal: true,
        topLayer: false,
        initialFocus: false
      })
      const page = byId("page")
      page.focus()
      send(Message.RequestedOpen({ which: "a", triggerId: null, method: null }))
      yield* tick
      const dialog = app.querySelector<HTMLElement>("[data-dialog-portal]")!
      assert.isFalse(dialog.hidden)
      assert.isFalse(dialog.hasAttribute("popover"))
      assert.strictEqual(document.activeElement, page)
      assert.isNull(page.closest("[aria-hidden]"))
      assert.strictEqual(document.body.style.overflowY, "")
      let clicks = 0
      page.addEventListener("click", () => clicks++)
      click(page, "touch")
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
      assert.strictEqual(clicks, 1)
    }))

  it.effect("a close before the first frame still exits and settles", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({ a: false })
      byId("trigger").click()
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 0)))
      assert.isNotNull(app.querySelector("[data-dialog-portal]"))
      byId("shut").click()
      yield* tick
      yield* tick
      assert.isNull(app.querySelector("[data-dialog-portal]"))
      assert.include(log(), "Settled a false")
    }))

  for (const nestedModal of [true, "trap-focus"] as const) {
    it.effect(`a nested dialog with modal: ${nestedModal} open with its modal parent hides the parent's content, its own trigger included, and the page stays hidden`, () =>
      Effect.gen(function*() {
        yield* mountPage({ nested: true, b: true, nestedModal })
        assert.isNotNull(byId("trigger-b").closest("[aria-hidden=true]"))
        assert.strictEqual(byId("first").getAttribute("aria-hidden"), "true")
        assert.strictEqual(byId("page").getAttribute("aria-hidden"), "true")
        assert.isNull(byId("b-field").closest("[inert],[aria-hidden]"))
        assert.strictEqual(document.activeElement?.id, "b-field")
      }))
  }

  it.effect("a dialog whose exit ends after another one opened leaves focus in the newer one", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const { log } = yield* mountPage({ siblings: true, finalMark: true })
      byId("shut").click()
      yield* tick
      byId("trigger-b").click()
      yield* tick
      assert.strictEqual(document.activeElement?.id, "b-field")
      finish()
      yield* tick
      yield* tick
      assert.include(log(), "Settled a false")
      assert.strictEqual(document.activeElement?.id, "b-field")
    }))

  it.effect("closing the upper of two modal dialogs keeps focus in the lower one, not on the trigger it hides", () =>
    Effect.gen(function*() {
      const { app } = yield* mountPage({ siblings: true, b: true })
      assert.strictEqual(document.activeElement?.id, "b-field")
      escape()
      yield* tick
      assert.isTrue(app.querySelector(".popup-a")!.contains(document.activeElement))
    }))

  it.effect("a dialog reopened during its exit takes focus back from the page and finishes entering", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { app, log } = yield* mountPage({})
      const popup = app.querySelector(".popup-a")!
      byId("shut").click()
      yield* tick
      assert.strictEqual(popup.getAttribute("inert"), "")
      byId("page").focus()
      byId("reopen").click()
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement?.id, "first")
      assert.isNull(popup.getAttribute("inert"))
      assert.strictEqual(popup.getAttribute("data-open"), "")
      assert.isNull(popup.getAttribute("data-starting-style"))
      assert.strictEqual(byId("page").getAttribute("aria-hidden"), "true")
      assert.strictEqual(
        log().filter((line) => line === "Settled a true").length,
        2
      )
    }))

  it.effect("reopening a lower sibling modal during its exit leaves the upper Escape recipient exposed", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { log } = yield* mountPage({ siblings: true, b: true })
      byId("shut").click()
      yield* tick
      byId("reopen").click()
      yield* tick
      assert.isNull(byId("b-field").closest("[inert],[aria-hidden=true]"))
      escape()
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose b escape-key"])
    }))

  it.effect("a dialog closed before its first frame and reopened during the exit finishes entering", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { app, log } = yield* mountPage({ a: false })
      byId("trigger").click()
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 0)))
      byId("shut").click()
      yield* tick
      byId("reopen").click()
      yield* tick
      yield* tick
      assert.isNull(
        app.querySelector(".popup-a")!.getAttribute("data-starting-style")
      )
      assert.deepStrictEqual(
        log().filter((line) => line.startsWith("Settled")),
        ["Settled a true"]
      )
    }))

  it.effect("the first opening frame clears data-starting-style and preserves focus redirected to a slotted field", () =>
    Effect.gen(function*() {
      yield* popovers
      const host = yield* container
      const shadow = host.attachShadow({ mode: "open" })
      const projected = host.appendChild(document.createElement("input"))
      projected.slot = "field"
      let redirected: Element | undefined
      const redirect = (event: FocusEvent) => {
        // `document` sees the shadow host as `target`.
        const target = event.composedPath()[0] as Element
        if (target.id !== "second" || redirected) return
        redirected = target
        const slot = document.createElement("slot")
        slot.name = "field"
        target.after(slot)
        projected.focus()
      }
      // Chromium skips `second`'s `focusin` after the redirect; happy-dom
      // still dispatches it, so suppress it to match the browser.
      const drop = (event: FocusEvent) => {
        if (event.composedPath()[0] === redirected) {
          event.stopImmediatePropagation()
        }
      }
      const original = window.requestAnimationFrame
      const queued: Array<FrameRequestCallback> = []
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          window.requestAnimationFrame = (f) => queued.push(f)
          document.addEventListener("focus", redirect, true)
          document.addEventListener("focusin", drop, true)
        }),
        () =>
          Effect.sync(() => {
            window.requestAnimationFrame = original
            document.removeEventListener("focus", redirect, true)
            document.removeEventListener("focusin", drop, true)
          })
      )
      yield* mountPage(
        { a: false, marked: true },
        shadow.appendChild(document.createElement("div"))
      )
      // The browser focuses the `autofocus` field as the portal shows.
      shadow.getElementById("trigger")!.click()
      yield* tick
      const popup = shadow.querySelector(".popup-a")!
      assert.strictEqual(popup.getAttribute("data-starting-style"), "")
      assert.strictEqual(document.activeElement, projected)
      for (const f of queued.splice(0)) f(performance.now())
      yield* tick
      assert.isNull(popup.getAttribute("data-starting-style"))
      assert.strictEqual(document.activeElement, projected)
    }))

  it.effect("initialFocus: false takes back the focus the browser gives an autofocus field as the portal shows", () =>
    Effect.gen(function*() {
      yield* mountPage({
        a: false,
        modal: "trap-focus",
        initialFocus: false,
        autofocus: true
      })
      byId("trigger").focus()
      byId("trigger").click()
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement?.id, "trigger")
    }))

  it.effect("a modal open without initial focus focuses its popup, then its first field once initialFocus allows it", () =>
    Effect.gen(function*() {
      const { send } = yield* mountPage({ a: false, initialFocus: false })
      byId("trigger").focus()
      byId("trigger").click()
      yield* tick
      yield* tick
      assert.isTrue(document.activeElement?.classList.contains("popup-a"))
      send(Message.AllowedFocus())
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement?.id, "first")
    }))

  it.effect("a press that ends inside the popup isn't outside, though its click lands around it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ viewport: true })
      const viewport = byId("viewport")
      press(viewport)
      byId("first").dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" })
      )
      viewport.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          detail: 1,
          pointerType: "mouse"
        })
      )
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [])
      click(viewport)
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
    }))

  it.effect("switching modes keeps the popup, updates page visibility and scroll locking without a layout probe, and moves focus in", () =>
    Effect.gen(function*() {
      yield* mountPage({ refuse: true })
      const field = byId("first")
      const state = () => [
        byId("page").getAttribute("aria-hidden"),
        document.body.style.overflowY
      ]
      assert.deepStrictEqual(state(), ["true", "hidden"])
      byId("switch").click()
      yield* tick
      assert.deepStrictEqual(state(), [null, ""])
      assert.strictEqual(byId("first"), field)
      // happy-dom shows a classic scrollbar: `innerWidth` exceeds `clientWidth`.
      const styles: Array<string | null> = []
      const observer = new MutationObserver((records) => records.forEach((record) => styles.push(record.oldValue)))
      observer.observe(document.body, {
        attributeFilter: ["style"],
        attributeOldValue: true
      })
      byId("switch").focus()
      byId("switch").click()
      yield* tick
      yield* tick
      observer.disconnect()
      assert.deepStrictEqual(state(), ["true", "hidden"])
      assert.notMatch(styles.join(), /overflow-y: scroll/)
      assert.strictEqual(document.activeElement, field)
    }))

  it.effect("a nested dialog gives its finalFocus focus as its close starts, and its exit ending takes none back", () =>
    Effect.gen(function*() {
      const { finish } = yield* holdExits
      const { log } = yield* mountPage({ nested: true, b: true })
      escape()
      yield* tick
      assert.notInclude(log(), "Settled b false")
      assert.strictEqual(document.activeElement?.id, "final-b")
      byId("first").focus()
      finish()
      yield* tick
      yield* tick
      assert.include(log(), "Settled b false")
      assert.strictEqual(document.activeElement?.id, "first")
    }))

  it.effect("keyboard open, Tab wrap and Escape ask for a focus ring as the popup goes inert, while an external close leaves it to the browser", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { calls } = yield* focusVisibility
      const { app, log } = yield* mountPage({ openMethod: "keyboard" })
      const popup = app.querySelector(".popup-a")!
      assert.deepStrictEqual(calls.at(-1), ["first", true])
      assert.isNull(popup.getAttribute("inert"))
      byId("second").focus()
      assert.isTrue(tab())
      assert.deepStrictEqual(calls.at(-1), ["first", true])
      escape()
      yield* tick
      assert.notInclude(log(), "Settled a false")
      assert.isTrue(popup.isConnected)
      assert.strictEqual(popup.getAttribute("inert"), "")
      assert.strictEqual(document.activeElement?.id, "trigger")
      assert.deepStrictEqual(calls.at(-1), ["trigger", true])
      byId("reopen").click()
      yield* tick
      byId("shut").click()
      yield* tick
      assert.deepStrictEqual(calls.at(-1), ["trigger", undefined])
    }))

  it.effect("focus leaving or a press that focuses the page keeps focus where it went as the close starts", () =>
    Effect.gen(function*() {
      for (const modal of [false, "trap-focus"] as const) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* holdExits
          const { log } = yield* mountPage({ modal, finalMark: true })
          if (modal === false) byId("page").focus()
          else {
            press(byId("page"))
            byId("page").focus()
            byId("page").dispatchEvent(
              new PointerEvent("pointerup", { bubbles: true })
            )
          }
          yield* tick
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [
            modal
              ? "RequestedClose a outside-press"
              : "RequestedClose a focus-out"
          ])
          assert.strictEqual(document.activeElement?.id, "page", String(modal))
        }))
      }
    }))

  it.effect("a press in an iframe of the page closes a dialog that isn't modal, and one in its own iframe doesn't", () =>
    Effect.gen(function*() {
      const { app, log } = yield* mountPage({ modal: false })
      const popup = app.querySelector(".popup-a")!
      const presses: ReadonlyArray<readonly [Element, Array<string>]> = [
        [popup, []],
        [app, ["RequestedClose a focus-out"]]
      ]
      for (const [parent, asked] of presses) {
        const frame = parent.appendChild(document.createElement("iframe"))
        // A press in an iframe sends the page the blur of its window alone.
        const quiet = new AbortController()
        for (const type of ["focus", "focusin", "focusout"]) {
          window.addEventListener(type, (event) => event.stopImmediatePropagation(), {
            capture: true,
            signal: quiet.signal
          })
        }
        frame.focus()
        quiet.abort()
        window.dispatchEvent(new Event("blur"))
        yield* tick
        assert.deepStrictEqual(dismissals(log()), asked)
        assert.strictEqual(document.activeElement, frame)
      }
    }))

  it.effect("a touch that closes the dialog moves focus once it lifts, and leaves a field the tap focused", () =>
    Effect.gen(function*() {
      for (const focuses of [false, true]) {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* holdExits
          const { log } = yield* mountPage({ modal: false })
          const page = byId("page")
          press(page, "touch")
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [
            "RequestedClose a outside-press"
          ])
          assert.notStrictEqual(
            document.activeElement?.id,
            "trigger",
            String(focuses)
          )
          if (focuses) page.focus()
          page.dispatchEvent(
            new PointerEvent("pointerup", {
              bubbles: true,
              pointerType: "touch"
            })
          )
          yield* tick
          assert.strictEqual(
            document.activeElement?.id,
            focuses ? "page" : "trigger",
            String(focuses)
          )
        }))
      }
    }))

  it.effect("a press that opens another dialog leaves focus in it as the first one closes", () =>
    Effect.gen(function*() {
      yield* holdExits
      const { log } = yield* mountPage({
        modal: false,
        siblings: true,
        finalMark: true
      })
      click(byId("trigger-b"))
      yield* tick
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a outside-press"
      ])
      assert.deepStrictEqual(opens(log()), ["RequestedOpen b trigger-b null"])
      assert.strictEqual(document.activeElement?.id, "b-field")
    }))

  for (
    const { initialFocus = false, removed = false, reverse = false } of [
      {},
      { reverse: true },
      { initialFocus: true },
      { reverse: true, initialFocus: true },
      { initialFocus: true, removed: true }
    ]
  ) {
    it.effect(`opening a modal dialog as another closes focuses its first field and returns focus to the first trigger on close (${reverse ? "opening first" : "closing first"}${initialFocus ? ", initialFocus" : ""}${removed ? ", first removed" : ""})`, () =>
      Effect.gen(function*() {
        yield* popovers
        const SwapMessage = UiSchema.TaggedEnum({
          Opened: {},
          Swapped: {},
          Closed: {}
        })
        const Swapped = Html.component({
          name: "Swapped",
          props: Schema.Struct({ reverse: Schema.Boolean, initialFocus: Schema.Boolean, removed: Schema.Boolean }),
          model: Schema.NullOr(Schema.Literals(["actions", "edit"])),
          message: SwapMessage
        }).make({
          init: () => null,
          update: {
            Opened: () => "actions" as const,
            Swapped: () => "edit" as const,
            Closed: () => null
          },
          view: (h, model) => {
            const trigger = h.button.attr("id", "actions-trigger")
            const actions = h.props.removed && model !== "actions" ? null : Dialog(h, {
              key: "actions",
              props: { open: model === "actions" },
              onEmit: {
                RequestedOpen: () => SwapMessage.Opened(),
                RequestedClose: () => SwapMessage.Closed(),
                Settled: () => undefined
              },
              view: (dialog) =>
                h.div(
                  h.props.removed ? null : dialog.trigger(trigger).children("Actions"),
                  dialog.portal(h.div)?.children(
                    dialog.popup(h.div).children(
                      h.button.attr("id", "edit-action").on("click", SwapMessage.Swapped()).children("Edit")
                    )
                  )
                )
            })
            const edit = Dialog(h, {
              key: "edit",
              props: { open: model === "edit" },
              onEmit: {
                RequestedOpen: () => undefined,
                RequestedClose: () => SwapMessage.Closed(),
                Settled: () => undefined
              },
              view: (dialog) =>
                h.div(
                  dialog.portal(h.div)?.children(
                    dialog.popup(h.div).children(
                      (h.props.initialFocus ? dialog.initialFocus(h.input) : h.input).attr("id", "edit-field")
                    )
                  )
                )
            })
            return h.div(
              h.props.removed ? trigger.key("trigger").on("click", SwapMessage.Opened()).children("Actions") : null,
              ...(h.props.reverse ? [edit, actions] : [actions, edit])
            )
          }
        })
        const app = yield* container
        yield* BrowserHost.mountEffect(Swapped, { reverse, initialFocus, removed }, app)
        yield* tick
        byId("actions-trigger").focus()
        byId("actions-trigger").click()
        yield* tick
        assert.strictEqual(document.activeElement?.id, "edit-action")
        byId("edit-action").click()
        yield* tick
        assert.strictEqual(document.activeElement?.id, "edit-field")
        escape()
        yield* tick
        assert.strictEqual(document.activeElement?.id, "actions-trigger")
      }))
  }

  it.effect("disposing an open dialog leaves focus where the next view puts it", () =>
    Effect.gen(function*() {
      const page = yield* container
      page.appendChild(document.createElement("button")).focus()
      yield* Effect.scoped(mountPage({}))
      const next = page.appendChild(document.createElement("input"))
      next.focus()
      yield* tick
      assert.strictEqual(document.activeElement, next)
    }))

  it.effect("a dialog unmounted while open gives focus back", () =>
    Effect.gen(function*() {
      const { send } = yield* mountPage({ a: false })
      byId("page").focus()
      byId("trigger").click()
      yield* tick
      assert.strictEqual(document.activeElement?.id, "first")
      send(Message.Removed())
      yield* tick
      assert.isNull(document.querySelector(".popup-a"))
      assert.strictEqual(document.activeElement?.id, "page")
    }))

  for (const mode of ["document", "open", "closed"] as const) {
    it.effect(`a nested dialog unmounted while open gives focus back to its trigger after its parent takes focus (${mode})`, () =>
      Effect.gen(function*() {
        yield* popovers
        const host = yield* container
        const root = mode === "document" ? document : host.attachShadow({ mode })
        const into = root === document ? host : root.appendChild(document.createElement("div"))
        const { app, send } = yield* mountPage({ nested: true, b: true }, into)
        assert.strictEqual(root.activeElement?.id, "b-field")
        const parent = app.querySelector<HTMLElement>(".popup-a")!
        const recovery = new MutationObserver(() => {
          if (root.getElementById("b-field") === null) parent.focus()
        })
        recovery.observe(app, { childList: true, subtree: true })
        send(Message.Removed())
        yield* tick
        recovery.disconnect()
        assert.isNull(root.getElementById("b-field"))
        assert.strictEqual(root.activeElement?.id, "trigger-b")
      }))
  }

  it.effect("with the trigger disabled or gone, focus goes back to what had it before the open, over what had it since", () =>
    Effect.gen(function*() {
      yield* mountPage({ detached: true, a: false })
      byId("page").focus()
      byId("detached").click()
      yield* tick
      byId("detached").setAttribute("disabled", "")
      byId("shut").focus()
      byId("first").focus()
      escape()
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement?.id, "page")
      byId("detached").removeAttribute("disabled")
      byId("detached").click()
      yield* tick
      byId("detached").remove()
      escape()
      yield* tick
      yield* tick
      assert.strictEqual(document.activeElement?.id, "page")
    }))

  it.effect("a dialog that deletes the row it was opened from gives focus to the control nearest to it", () =>
    Effect.gen(function*() {
      for (const within of [true, false]) {
        for (const [rows, nearest] of [[["b"], "open-c"], [["b", "c"], "a"]] as const) {
          yield* Effect.scoped(Effect.gen(function*() {
            yield* popovers
            yield* BrowserHost.mountEffect(Rows, { within }, yield* container)
            for (const row of rows) {
              byId(row).focus()
              byId(row).click()
              yield* tick
              assert.strictEqual(document.activeElement?.id, "delete")
              byId("delete").click()
              yield* tick
              assert.isNull(byId(row))
            }
            assert.strictEqual(document.activeElement?.id, nearest, `${rows} ${within}`)
          }))
        }
      }
    }))

  it.effect("without a backdrop, a mouse press that focuses a late button keeps the dialog open, and Tab out closes it", () =>
    Effect.gen(function*() {
      const { log, send } = yield* mountPage({ modal: false })
      const root = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => root.remove()))
      send(Message.AddedControl())
      yield* tick
      for (
        const button of [
          byId("late"),
          root.appendChild(document.createElement("button"))
        ]
      ) {
        press(button)
        button.focus()
        button.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" })
        )
        button.dispatchEvent(
          new PointerEvent("click", {
            bubbles: true,
            detail: 1,
            pointerType: "mouse"
          })
        )
        yield* tick
        assert.strictEqual(document.activeElement, button)
      }
      assert.deepStrictEqual(dismissals(log()), [])
      byId("first").focus()
      byId("late").focus()
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose a focus-out"])
    }))

  it.effect("a close the dialog didn't ask for, after a reopen, has no close method from the last close", () =>
    Effect.gen(function*() {
      for (const held of [false, true]) {
        yield* Effect.scoped(Effect.gen(function*() {
          if (held) yield* holdExits
          const { log } = yield* mountPage({})
          const closeMethod = () => byId("close-method").textContent
          escape()
          yield* tick
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [
            "RequestedClose a escape-key"
          ], String(held))
          assert.strictEqual(closeMethod(), "keyboard", String(held))
          byId("reopen").click()
          yield* tick
          yield* tick
          assert.strictEqual(closeMethod(), "null", String(held))
          byId("shut").click()
          yield* tick
          yield* tick
          assert.strictEqual(closeMethod(), "null", String(held))
        }))
      }
    }))

  it.effect("on Android, back asks the dialog to close, and a refused close keeps listening until it closes", () =>
    Effect.gen(function*() {
      const live = yield* closeWatchers(android)
      const { log } = yield* mountPage({ refuse: true })
      assert.isTrue(back(live))
      yield* tick
      assert.deepStrictEqual(dismissals(log()), [
        "RequestedClose a close-watcher"
      ])
      back(live, false)
      yield* tick
      back(live)
      yield* tick
      assert.deepStrictEqual(
        dismissals(log()),
        Array(3).fill("RequestedClose a close-watcher")
      )
      click(byId("shut"))
      yield* tick
      assert.strictEqual(live().length, 0)
    }))

  it.effect("on Android, only the upper of two dialogs, nested or side by side, hears back", () =>
    Effect.gen(function*() {
      for (const layout of [{ nested: true }, { siblings: true }]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const live = yield* closeWatchers(android)
          yield* holdExits
          const { log } = yield* mountPage({ ...layout, b: true })
          back(live)
          yield* tick
          back(live)
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [
            "RequestedClose b close-watcher",
            "RequestedClose a close-watcher"
          ])
        }))
      }
    }))

  it.effect("on Android, an open dialog stops listening for back once it unmounts", () =>
    Effect.gen(function*() {
      const live = yield* closeWatchers(android)
      yield* Effect.scoped(mountPage({}))
      assert.strictEqual(live().length, 0)
    }))

  it.effect("off Android, or without CloseWatcher, the dialog makes no watcher and still hears Escape", () =>
    Effect.gen(function*() {
      for (
        const platform of [{ android: false, closeWatcher: true }, {
          android: true,
          closeWatcher: false
        }]
      ) {
        yield* Effect.scoped(Effect.gen(function*() {
          const live = yield* closeWatchers(platform)
          const { log } = yield* mountPage({})
          assert.strictEqual(live().length, 0)
          escape()
          yield* tick
          assert.deepStrictEqual(dismissals(log()), [
            "RequestedClose a escape-key"
          ])
        }))
      }
    }))

  it.effect("a dialog in another document leaves this one's topmost dialog, hidden page and scroll lock alone", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({})
      const app = yield* elsewhere
      const other = app.ownerDocument
      const second = yield* mountPage({}, app)
      assert.strictEqual(byId("page").getAttribute("aria-hidden"), "true")
      assert.strictEqual(
        other.getElementById("page")!.getAttribute("aria-hidden"),
        "true"
      )
      escape()
      yield* tick
      assert.deepStrictEqual(dismissals(log()), ["RequestedClose a escape-key"])
      assert.isNull(byId("page").getAttribute("aria-hidden"))
      assert.strictEqual(document.body.style.overflowY, "")
      assert.strictEqual(
        other.getElementById("page")!.getAttribute("aria-hidden"),
        "true"
      )
      escape({}, other)
      yield* tick
      assert.deepStrictEqual(dismissals(second.log()), [
        "RequestedClose a escape-key"
      ])
    }))

  it.effect("focus goes back to what had it before a dialog opened while a Layer above it built", () =>
    Effect.gen(function*() {
      yield* popovers
      const gate = yield* Deferred.make<void>()
      const ClosedMessage = UiSchema.TaggedEnum({ Closed: {} })
      const Gated = Component.provide(
        Html.component({
          name: "Gated",
          model: Schema.Boolean,
          message: ClosedMessage
        }).make({
          init: () => true,
          update: { Closed: () => false },
          view: (h, open) =>
            Dialog(h, {
              props: { open },
              onEmit: {
                RequestedOpen: () => undefined,
                RequestedClose: () => ClosedMessage.Closed(),
                Settled: () => undefined
              },
              view: (dialog) =>
                h.div(
                  dialog.portal(h.div)?.children(
                    dialog.popup(h.div).children(h.input.attr("id", "field"))
                  )
                )
            })
        }),
        Layer.effectDiscard(Deferred.await(gate))
      )
      const app = yield* container
      const before = document.body.appendChild(document.createElement("button"))
      yield* Effect.addFinalizer(() => Effect.sync(() => before.remove()))
      before.focus()
      yield* BrowserHost.mountEffect(Gated, {}, app)
      yield* tick
      yield* Deferred.succeed(gate, undefined)
      yield* tick
      assert.strictEqual(document.activeElement?.id, "field")
      escape()
      yield* tick
      assert.strictEqual(document.activeElement, before)
    }))

  it.effect("focus goes back to what had it before the open, and stays there without initialFocus, in an iframe", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* inIframe
      const other = app.ownerDocument
      yield* mountPage({ detached: true, a: false }, app)
      other.getElementById("page")!.focus()
      other.getElementById("detached")!.click()
      yield* tick
      assert.strictEqual(other.activeElement?.id, "first")
      other.getElementById("detached")!.remove()
      escape({}, other)
      yield* tick
      yield* tick
      assert.strictEqual(other.activeElement?.id, "page")

      const app2 = other.body.appendChild(other.createElement("div"))
      yield* mountPage({
        detached: true,
        a: false,
        modal: "trap-focus",
        initialFocus: false
      }, app2)
      app2.querySelector<HTMLElement>("#page")!.focus()
      app2.querySelector<HTMLElement>("#detached")!.click()
      yield* tick
      assert.strictEqual(other.activeElement, app2.querySelector("#page"))
    }))
})
