// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlScheduler } from "effect/ui/html"
import { DatePicker, DatePickerChangeReason, Dialog, Field } from "effect/ui/kit"
import { byId, click, container, inIframe, popovers, press, tick } from "./utils/document.ts"

const utc = (iso: string) => DateTime.makeUnsafe(iso + "T00:00:00Z")

const Message = UiSchema.TaggedEnum({
  Picked: { date: Schema.NullOr(Schema.DateTimeUtc) },
  RequestedOpen: { reason: DatePickerChangeReason },
  RequestedClose: { reason: DatePickerChangeReason },
  RequestedMonth: { month: Schema.DateTimeUtc },
  ToggledDecline: {},
  Closed: {}
})

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ topLayer: Schema.Boolean }),
  model: Schema.Struct({
    date: Schema.NullOr(Schema.DateTimeUtc),
    open: Schema.Boolean,
    declining: Schema.Boolean,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({
    date: utc("2026-11-15"),
    open: false,
    declining: false,
    log: []
  }),
  update: {
    Picked: ($, { date }) =>
      $.evolve({
        date,
        log: [
          ...$.model.log,
          "Picked " + (date && DateTime.formatIsoDateUtc(date))
        ]
      }),
    RequestedOpen: ($, { reason }) =>
      $.evolve({
        open: true,
        log: [...$.model.log, "RequestedOpen " + reason]
      }),
    RequestedClose: ($, { reason }) =>
      $.evolve({
        open: $.model.declining,
        log: [...$.model.log, "RequestedClose " + reason]
      }),
    RequestedMonth: ($) => $.model,
    ToggledDecline: ($) => $.evolve({ declining: !$.model.declining }),
    Closed: ($) => $.evolve({ open: false })
  },
  view: (h, model) =>
    h.div(
      h.pre.attr("id", "log").children(model.log.join("\n")),
      Field(h, {
        view: (field) =>
          DatePicker(h, {
            props: {
              value: model.date,
              open: model.open,
              month: utc("2026-11-01"),
              today: utc("2026-11-26"),
              locale: "en-GB",
              topLayer: h.props.topLayer
            },
            onEmit: {
              Picked: ({ date }) => Message.Picked({ date }),
              RequestedOpen: ({ reason }) => Message.RequestedOpen({ reason }),
              RequestedClose: ({ reason }) => Message.RequestedClose({ reason }),
              RequestedMonth: ({ month }) => Message.RequestedMonth({ month })
            },
            view: (datePicker) =>
              field.root(field.focusWithin(h.div.attr("id", "field"))).children(
                datePicker.input(field.member(h.input.attr("id", "input"))),
                datePicker.trigger(h.button.attr("id", "trigger")),
                datePicker.positioner(h.div.attr("id", "positioner")).children(
                  datePicker.popup(h.div).children(
                    ...datePicker.months.map((month) =>
                      month.grid(h.table).children(
                        h.tbody(
                          ...month.weeks.map((week) =>
                            h.tr(
                              ...week.map((date) =>
                                month.cell({ element: h.td, date }).children(
                                  month.day({
                                    element: h.button.attr(
                                      "id",
                                      DateTime.formatIsoDateUtc(date)
                                    ),
                                    date
                                  })
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
              )
          })
      }),
      h.button.attrs({ id: "outside", type: "button" }),
      // Clicked with a synthetic event, which moves no focus
      h.button.attrs({ id: "decline", type: "button" }).on(
        "click",
        Message.ToggledDecline()
      ),
      h.button.attrs({ id: "close", type: "button" }).on(
        "click",
        Message.Closed()
      )
    )
})

// A picker drawn in a dialog's popup, the composition in Effect-TS/effect#12401.
const InDialogMessage = UiSchema.TaggedEnum({
  RequestedCloseDialog: { reason: Schema.String },
  RequestedOpenPicker: { reason: DatePickerChangeReason },
  RequestedClosePicker: { reason: DatePickerChangeReason },
  RequestedMonth: { month: Schema.DateTimeUtc }
})

const PickerInDialog = Html.component({
  name: "PickerInDialog",
  props: Schema.Struct({ modal: Schema.Boolean }),
  model: Schema.Struct({
    dialog: Schema.Boolean,
    picker: Schema.Boolean,
    log: Schema.Array(Schema.String)
  }),
  message: InDialogMessage
}).make({
  init: () => ({ dialog: true, picker: false, log: [] }),
  update: {
    RequestedCloseDialog: ($, { reason }) =>
      $.evolve({
        dialog: false,
        log: [...$.model.log, "dialog:" + reason]
      }),
    RequestedOpenPicker: ($, { reason }) =>
      $.evolve({
        picker: true,
        log: [...$.model.log, "picker:open:" + reason]
      }),
    RequestedClosePicker: ($, { reason }) =>
      $.evolve({
        picker: false,
        log: [...$.model.log, "picker:close:" + reason]
      }),
    RequestedMonth: ($) => $.model
  },
  view: (h, model) =>
    Dialog(h, {
      props: { open: model.dialog, modal: h.props.modal },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: ({ reason }) => InDialogMessage.RequestedCloseDialog({ reason }),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div(
          h.button.attr("id", "outside").children("Outside"),
          dialog.trigger(h.button.attr("id", "open-dialog")).children("Open dialog"),
          dialog.portal(h.div)?.children(
            dialog.viewport(h.div).children(
              dialog.popup(h.div.attr("id", "dialog-popup")).children(
                dialog.title(h.h2).children("Trip"),
                h.button.attr("id", "dialog-save").children("Save"),
                DatePicker(h, {
                  props: {
                    value: utc("2026-11-15"),
                    open: model.picker,
                    month: utc("2026-11-01"),
                    today: utc("2026-11-26"),
                    locale: "en-GB"
                  },
                  onEmit: {
                    Picked: () => undefined,
                    RequestedOpen: ({ reason }) => InDialogMessage.RequestedOpenPicker({ reason }),
                    RequestedClose: ({ reason }) => InDialogMessage.RequestedClosePicker({ reason }),
                    RequestedMonth: ({ month }) => InDialogMessage.RequestedMonth({ month })
                  },
                  view: (datePicker) =>
                    h.div(
                      datePicker.input(h.input.attr("id", "picker-input")),
                      datePicker.trigger(h.button.attr("id", "picker-trigger")).children("Choose date"),
                      datePicker.positioner(h.div.attr("id", "picker-positioner")).children(
                        datePicker.popup(h.div.attr("aria-label", "Date")).children(
                          ...datePicker.months.map((month) =>
                            month.grid(h.table).children(
                              h.tbody(
                                ...month.weeks.map((week) =>
                                  h.tr(
                                    ...week.map((date) =>
                                      month.cell({ element: h.td, date }).children(
                                        month.day({
                                          element: h.button.attr("id", DateTime.formatIsoDateUtc(date)),
                                          date
                                        })
                                      )
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                })
              )
            )
          )
        )
    })
})

const log = () => byId("log").textContent!.split("\n").filter((line) => line !== "")
const touched = () => byId("field").hasAttribute("data-touched")
const shown = () => {
  const positioner = byId("positioner") as HTMLElement
  return positioner.hasAttribute("popover")
    ? positioner.matches(":popover-open")
    : !positioner.hidden
}
const pickerShown = () => {
  const positioner = byId("picker-positioner") as HTMLElement
  return positioner.hasAttribute("popover")
    ? positioner.matches(":popover-open")
    : !positioner.hidden
}
// The day takes focus a frame after the popup shows, which can take a while
// on a busy machine
const focusOn = (id: string) =>
  Effect.promise(async () => {
    for (let i = 0; i < 50 && document.activeElement?.id !== id; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.strictEqual(document.activeElement?.id, id)
  })
const open = Effect.fnUntraced(function*(day: string) {
  click(byId("trigger"))
  yield* focusOn(day)
  assert.isTrue(shown())
})
const escape = (target: Element, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      ...init
    })
  )
// A synthetic click sends the button's message without moving focus
const send = (id: string) => byId(id).dispatchEvent(new MouseEvent("click", { bubbles: true }))

describe("DatePicker in a document", { concurrent: false }, () => {
  it.effect("moves focus to the focused day and back to the trigger, so the field isn't touched until focus leaves", () =>
    Effect.gen(function*() {
      yield* popovers
      yield* BrowserHost.mountEffect(Page, { topLayer: true }, yield* container)
      yield* tick
      byId("trigger").focus()
      // Escape closes it from the trigger too, as after Shift+Tab out of the popup
      yield* open("2026-11-15")
      byId("trigger").focus()
      escape(byId("trigger"))
      yield* tick
      assert.isFalse(shown())

      yield* open("2026-11-15")
      click(byId("2026-11-20"))
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement?.id, "trigger")
      assert.strictEqual(
        (byId("input") as HTMLInputElement).value,
        "20/11/2026"
      )
      assert.isFalse(touched())

      // A press in the input keeps the popup open, and so does an Escape that
      // ends an input method's composition there
      yield* open("2026-11-20")
      press(byId("input"))
      byId("input").focus()
      escape(byId("input"), { isComposing: true })
      escape(byId("input"), { keyCode: 229 })
      byId("input").dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true })
      )
      escape(byId("input"))
      yield* tick
      assert.isTrue(shown())
      assert.isFalse(touched())

      press(byId("outside"))
      byId("outside").focus()
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement?.id, "outside")
      assert.isTrue(touched())

      // Focus leaving for the page, as Tab out of the popup does, closes it
      yield* open("2026-11-20")
      byId("outside").focus()
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement?.id, "outside")
      assert.deepStrictEqual(log(), [
        "RequestedOpen trigger-press",
        "RequestedClose escape-key",
        "RequestedOpen trigger-press",
        "Picked 2026-11-20",
        "RequestedClose day-press",
        "RequestedOpen trigger-press",
        "RequestedClose outside-press",
        "RequestedOpen trigger-press",
        "RequestedClose focus-out"
      ])
    }).pipe(Effect.scoped))

  it.effect("driven from the parent window in an iframe, a press in the input keeps it open", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* inIframe
      yield* BrowserHost.mountEffect(Page, { topLayer: true }, app)
      yield* tick
      const doc = app.ownerDocument
      click(byId("trigger", doc))
      yield* tick
      press(byId("input", doc))
      yield* tick
      assert.strictEqual(
        byId("log", doc).textContent,
        "RequestedOpen trigger-press"
      )
    }).pipe(Effect.scoped))

  for (const topLayer of [true, false]) {
    it.effect(`focus follows open, not the close request (topLayer: ${topLayer})`, () =>
      Effect.gen(function*() {
        yield* popovers
        yield* BrowserHost.mountEffect(Page, { topLayer }, yield* container)
        yield* tick
        byId("trigger").focus()
        send("decline")
        yield* open("2026-11-15")
        // The consumer keeps it open, so focus stays on the day
        escape(document.activeElement!)
        yield* tick
        assert.isTrue(shown())
        assert.strictEqual(document.activeElement?.id, "2026-11-15")
        // Check focus after the close commit, before the browser can render.
        yield* Effect.promise(async () => {
          send("close")
          await Promise.resolve()
        })
        assert.isFalse(shown())
        assert.strictEqual(document.activeElement?.id, "trigger")
        assert.isFalse(touched())
        assert.deepStrictEqual(log(), [
          "RequestedOpen trigger-press",
          "RequestedClose escape-key"
        ])
      }).pipe(
        Effect.scoped,
        Effect.provide(HtmlScheduler.layer({ budget: 0 }))
      ))
  }

  it.effect("a press outside a dialog with an open picker closes the picker first, and the dialog on the next press", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(
        PickerInDialog,
        { modal: true },
        app
      )
      yield* tick
      click(byId("picker-trigger"))
      yield* focusOn("2026-11-15")
      assert.isTrue(pickerShown())
      // A press on the modal layer is outside the dialog popup.
      click(app.querySelector("[data-dialog-blocker]")!)
      yield* tick
      assert.isTrue(root.model()!.dialog)
      assert.isFalse(root.model()!.picker)
      // A press inside the dialog popup, outside the picker, closes only the picker.
      click(byId("picker-trigger"))
      yield* focusOn("2026-11-15")
      click(byId("dialog-save"))
      yield* tick
      assert.isTrue(root.model()!.dialog)
      assert.isFalse(root.model()!.picker)
      // With no picker open, the next press outside closes the dialog.
      click(app.querySelector("[data-dialog-blocker]")!)
      yield* tick
      assert.isFalse(root.model()!.dialog)
      assert.deepStrictEqual(root.model()!.log, [
        "picker:open:trigger-press",
        "picker:close:outside-press",
        "picker:open:trigger-press",
        "picker:close:outside-press",
        "dialog:outside-press"
      ])
    }).pipe(Effect.scoped))

  it.effect("Escape closes the picker before the dialog around it", () =>
    Effect.gen(function*() {
      yield* popovers
      const root = yield* BrowserHost.mountEffect(
        PickerInDialog,
        { modal: true },
        yield* container
      )
      yield* tick
      click(byId("picker-trigger"))
      yield* focusOn("2026-11-15")
      escape(document.activeElement!)
      yield* tick
      assert.isTrue(root.model()!.dialog)
      assert.isFalse(root.model()!.picker)
      assert.strictEqual(document.activeElement?.id, "picker-trigger")
      escape(document.activeElement!)
      yield* tick
      assert.isFalse(root.model()!.dialog)
      assert.deepStrictEqual(root.model()!.log, [
        "picker:open:trigger-press",
        "picker:close:escape-key",
        "dialog:escape-key"
      ])
    }).pipe(Effect.scoped))

  it.effect("focus moving out of a non-modal dialog with an open picker closes only the picker", () =>
    Effect.gen(function*() {
      yield* popovers
      const root = yield* BrowserHost.mountEffect(
        PickerInDialog,
        { modal: false },
        yield* container
      )
      yield* tick
      click(byId("picker-trigger"))
      yield* focusOn("2026-11-15")
      assert.isTrue(pickerShown())
      byId("outside").focus()
      yield* tick
      assert.isTrue(root.model()!.dialog)
      assert.isFalse(root.model()!.picker)
      assert.deepStrictEqual(root.model()!.log, [
        "picker:open:trigger-press",
        "picker:close:focus-out"
      ])
    }).pipe(Effect.scoped))

  it.effect("inside a closed shadow root, a press inside the open picker keeps it open and an outside press closes it", () =>
    Effect.gen(function*() {
      yield* popovers
      const app = yield* container
      const host = app.appendChild(document.createElement("div"))
      const root = host.attachShadow({ mode: "closed" })
      const into = root.appendChild(document.createElement("div"))
      yield* BrowserHost.mountEffect(Page, { topLayer: true }, into)
      yield* tick
      const byRootId = (id: string) => root.getElementById(id)!
      // Outside a closed root, a browser shows the host as the target and
      // leaves the root's contents out of the path. happy-dom doesn't.
      const send = (target: Element, event: Event) => {
        const native = Event.prototype.composedPath
        const inside = () => {
          const current = event.currentTarget as Node | null
          return current === null || current === root || root.contains(current)
        }
        Object.defineProperties(event, {
          target: { get: () => inside() ? target : host },
          composedPath: {
            value: () => {
              const path = native.call(event)
              return inside() ? path : path.slice(path.indexOf(host))
            }
          }
        })
        target.dispatchEvent(event)
      }
      const pressIn = (id: string) => {
        const target = byRootId(id)
        send(
          target,
          new PointerEvent("pointerdown", {
            bubbles: true,
            composed: true,
            isPrimary: true,
            button: 0,
            pointerType: "mouse"
          })
        )
      }
      const clickIn = (id: string) => {
        pressIn(id)
        send(
          byRootId(id),
          new PointerEvent("click", {
            bubbles: true,
            composed: true,
            detail: 1,
            pointerType: "mouse"
          })
        )
      }
      const waitDay = Effect.promise(async () => {
        for (
          let i = 0;
          i < 50 && root.activeElement?.id !== "2026-11-15";
          i++
        ) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        assert.strictEqual(root.activeElement?.id, "2026-11-15")
      })
      const inRootShown = () => {
        const positioner = byRootId("positioner") as HTMLElement
        return positioner.hasAttribute("popover")
          ? positioner.matches(":popover-open")
          : !positioner.hidden
      }
      const logIn = () => byRootId("log").textContent!.split("\n").filter((line) => line !== "")
      clickIn("trigger")
      yield* waitDay
      assert.isTrue(inRootShown())
      clickIn("input")
      yield* tick
      assert.isTrue(inRootShown())
      assert.deepStrictEqual(logIn(), ["RequestedOpen trigger-press"])
      clickIn("2026-11-15")
      yield* tick
      assert.isFalse(inRootShown())
      assert.deepStrictEqual(logIn(), [
        "RequestedOpen trigger-press",
        "Picked 2026-11-15",
        "RequestedClose day-press"
      ])
      clickIn("trigger")
      yield* waitDay
      clickIn("outside")
      yield* tick
      assert.isFalse(inRootShown())
      assert.deepStrictEqual(logIn(), [
        "RequestedOpen trigger-press",
        "Picked 2026-11-15",
        "RequestedClose day-press",
        "RequestedOpen trigger-press",
        "RequestedClose outside-press"
      ])
    }).pipe(Effect.scoped))
})
