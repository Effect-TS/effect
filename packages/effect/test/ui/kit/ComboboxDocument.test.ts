// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Combobox, Dialog, Field } from "effect/ui/kit"
import {
  activate,
  byId,
  click,
  container,
  holdExits,
  inIframe,
  mouse,
  popovers,
  press,
  pressAndRelease,
  screenReaderPress,
  tick
} from "./utils/document.ts"

type Rect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const rects = new Map<string, Rect>([["group", {
  x: 100,
  y: 300,
  width: 160,
  height: 30
}]])

class StillResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const geometry = Effect.acquireRelease(
  Effect.sync(() => {
    const element = window.Element.prototype as any
    const root = document.documentElement as any
    const saved = {
      rect: element.getBoundingClientRect,
      ResizeObserver: (window as any).ResizeObserver
    }
    ;(window as any).ResizeObserver = StillResizeObserver
    element.getBoundingClientRect = function(this: Element) {
      const { height, width, x, y } = rects.get(this.id) ??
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
    }
  }),
  (restore) => Effect.sync(restore)
)

const items = [
  { value: "apple", label: "Apple" },
  { value: "apricot", label: "Apricot" },
  { value: "banana", label: "Banana" },
  { value: "grape", label: "Grape" }
]

const Config = Schema.Struct({
  multiple: Schema.Boolean,
  inputInPopup: Schema.Boolean,
  required: Schema.Boolean,
  dialog: Schema.Boolean,
  rtlPopup: Schema.Boolean,
  grid: Schema.Boolean,
  inline: Schema.Boolean,
  modal: Schema.Boolean,
  keepOpen: Schema.Boolean,
  autoHighlight: Schema.Boolean
})
type Config = typeof Config.Type

const Message = UiSchema.TaggedEnum({
  RequestedOpen: { reason: Schema.String },
  RequestedClose: { reason: Schema.String },
  Picked: { value: Schema.Array(Schema.String) },
  RequestedInputValue: { inputValue: Schema.String, reason: Schema.String },
  RequestedCloseDialog: { reason: Schema.String }
})

const Page = Html.component({
  name: "Page",
  props: Config,
  model: Schema.Struct({
    open: Schema.Boolean,
    value: Schema.Array(Schema.String),
    inputValue: Schema.String,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({ open: false, value: [], inputValue: "", log: [] }),
  update: {
    RequestedOpen: ($, { reason }) => ({
      ...$.model,
      open: true,
      log: [...$.model.log, "RequestedOpen " + reason]
    }),
    RequestedClose: ($, { reason }) => ({
      ...$.model,
      open: $.props.keepOpen ? $.model.open : false,
      log: [...$.model.log, "RequestedClose " + reason]
    }),
    Picked: ($, { value }) => ({
      ...$.model,
      value,
      log: [...$.model.log, "Picked " + value.join(",")]
    }),
    RequestedInputValue: ($, { inputValue, reason }) => ({
      ...$.model,
      inputValue,
      log: [
        ...$.model.log,
        "RequestedInputValue " + JSON.stringify(inputValue) + " " + reason
      ]
    }),
    RequestedCloseDialog: ($, { reason }) => ({
      ...$.model,
      log: [...$.model.log, "RequestedCloseDialog " + reason]
    })
  },
  view: (h, model) => {
    const multiple = h.props.multiple
    const inPopup = h.props.inputInPopup
    const combobox = Field(h, {
      props: {},
      view: (field) =>
        Combobox(h, {
          props: {
            open: model.open,
            inputValue: model.inputValue,
            value: multiple ? model.value : model.value[0] ?? null,
            items,
            multiple,
            inputInPopup: inPopup,
            name: "fruit",
            required: h.props.required,
            grid: h.props.grid,
            inline: h.props.inline,
            autoHighlight: h.props.autoHighlight,
            ...(h.props.modal ? { modal: true } : {})
          },
          onEmit: {
            RequestedOpen: ({ reason }) => Message.RequestedOpen({ reason }),
            RequestedClose: ({ reason }) => Message.RequestedClose({ reason }),
            Picked: ({ reason, value }) =>
              reason === "none" && value === null ? undefined : Message.Picked({
                value: value === null
                  ? []
                  : typeof value === "string"
                  ? [value]
                  : value
              }),
            RequestedInputValue: ({ inputValue, reason }) => Message.RequestedInputValue({ inputValue, reason }),
            Highlighted: () => undefined,
            Settled: () => undefined
          },
          view: (combobox) => {
            const input = combobox.input(
              inPopup
                ? h.input.class("input")
                : field.control(h.input.class("input"))
            )
            const list = combobox.list(h.div.attr("id", "list")).children(
              ...combobox.items.map(({ label, value }) =>
                combobox.item({
                  element: h.div.attr("data-testid", value),
                  value
                }).children(label)
              )
            )
            return field.root(h.div.attr("id", "field")).children(
              inPopup
                ? combobox.label(h.div.class("label")).children("Fruit")
                : field.label(h.label.attr("id", "label")).children("Fruit"),
              inPopup
                ? combobox.trigger(h.button.attr("id", "trigger")).children(
                  combobox.value(h.span)
                )
                : multiple
                ? combobox.chips(h.div.attr("id", "group")).children(
                  ...combobox.selectedItems.map(({ label, value }) =>
                    combobox.chip({
                      element: h.div.attr("data-testid", "chip-" + value),
                      value
                    }).children(label)
                  ),
                  input
                )
                : combobox.inputGroup(h.div.attr("id", "group")).children(
                  input,
                  combobox.trigger(h.button.attr("id", "trigger")).children("▾")
                ),
              combobox.positioner(
                h.div.attrs({
                  id: "positioner",
                  style: h.props.rtlPopup ? "direction:rtl" : undefined
                })
              ).children(
                combobox.popup(h.div.attr("id", "popup")).children(
                  ...(inPopup ? [input] : []),
                  ...(h.props.modal
                    ? [
                      h.button.attrs({
                        id: "shown",
                        type: "button",
                        tabindex: "1"
                      }),
                      h.button.attrs({
                        id: "unseen",
                        type: "button",
                        style: "visibility:hidden"
                      }),
                      h.div.attrs({ id: "notes", contenteditable: "TRUE" }),
                      h.div.attrs({
                        id: "skipped",
                        contenteditable: "true",
                        tabindex: "-1"
                      })
                    ]
                    : []),
                  list
                )
              )
            )
          }
        })
    })
    const form = h.form.attr("id", "form").children(
      h.button.attrs({ id: "before", type: "button" }).children("Before"),
      combobox,
      h.button.attrs({ id: "after", type: "button" }).children("After")
    )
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
              dialog.popup(h.div).children(form)
            )
          )
      })
      : form
  }
})

const mountPage = Effect.fnUntraced(function*(
  config: Partial<Config> = {},
  into: typeof container = container
) {
  yield* popovers
  yield* geometry
  const app = yield* into
  const props = {
    multiple: false,
    inputInPopup: false,
    required: false,
    dialog: false,
    rtlPopup: false,
    grid: false,
    inline: false,
    modal: false,
    keepOpen: false,
    autoHighlight: false,
    ...config
  }
  const root = yield* BrowserHost.mountEffect(Page, props, app)
  yield* tick
  return { app, root, props, log: () => root.model()?.log ?? [] }
})

const input = () => document.querySelector<HTMLInputElement>(".input")!
const item = (value: string) => document.querySelector<HTMLElement>("[data-testid=" + value + "]")!
const shown = () => byId("positioner").matches(":popover-open")
const drawn = () => Array.from(document.querySelectorAll("[role=option]")).map((option) => option.textContent)
const keyEvent = (type: "keydown" | "keyup") =>
(
  target: Element,
  key: string,
  init: KeyboardEventInit = {}
) => {
  const event = new KeyboardEvent(type, {
    key,
    bubbles: true,
    cancelable: true,
    ...init
  })
  target.dispatchEvent(event)
  return event
}
const keydown = keyEvent("keydown")
const keyup = keyEvent("keyup")
const mousedown = (target: Element) => {
  const event = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    button: 0
  })
  target.dispatchEvent(event)
  return event
}
const highlighted = () => document.getElementById(input().getAttribute("aria-activedescendant") ?? "")?.dataset.testid
const type = (value: string) => {
  const target = input()
  target.focus()
  target.value = value
  target.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: value
    })
  )
}

describe("Combobox in a document", { concurrent: false }, () => {
  it.effect("typing filters below the input, and Enter or clicking an item picks while keeping focus in the input", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      type("ap")
      yield* tick
      assert.isTrue(shown())
      assert.deepStrictEqual(drawn(), ["Apple", "Apricot", "Grape"])
      assert.strictEqual(
        byId("positioner").style.getPropertyValue("top"),
        "330px"
      )
      assert.strictEqual(byId("positioner").getAttribute("data-side"), "bottom")
      assert.strictEqual(document.activeElement, input())
      keydown(input(), "ArrowDown")
      keydown(input(), "ArrowDown")
      yield* tick
      assert.strictEqual(
        input().getAttribute("aria-activedescendant"),
        item("apricot").id
      )
      assert.strictEqual(document.activeElement, input())
      keydown(input(), "Enter")
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(input().value, "Apricot")
      assert.strictEqual(document.activeElement, input())
      assert.deepStrictEqual(drawn(), ["Apple", "Apricot", "Banana", "Grape"])
      mousedown(byId("trigger"))
      yield* tick
      assert.isTrue(shown())
      assert.strictEqual(document.activeElement, input())
      assert.isTrue(mousedown(item("banana")).defaultPrevented)
      item("banana").dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          detail: 1,
          pointerType: "mouse"
        })
      )
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(input().value, "Banana")
      assert.strictEqual(document.activeElement, input())
      assert.deepStrictEqual(log(), [
        "RequestedInputValue \"ap\" input-change",
        "RequestedOpen input-change",
        "Picked apricot",
        "RequestedInputValue \"Apricot\" item-press",
        "RequestedClose item-press",
        "RequestedOpen trigger-press",
        "Picked banana",
        "RequestedInputValue \"Banana\" item-press",
        "RequestedClose item-press"
      ])
    }).pipe(Effect.scoped))

  it.effect("the Enter that commits an IME composition keeps the text and the list, and a later Enter still closes it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage()
      const target = input()
      target.focus()
      target.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true })
      )
      target.value = "京都"
      target.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          isComposing: true,
          inputType: "insertCompositionText",
          data: "京都"
        })
      )
      yield* tick
      // UI Events order: the key that commits is a composing keydown, then
      // compositionend, then a keyup that alone looks like a plain Enter.
      keydown(target, "Enter", {
        code: "Enter",
        isComposing: true,
        keyCode: 229
      })
      yield* tick
      target.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "京都" })
      )
      yield* tick
      keyup(target, "Enter", { code: "Enter", keyCode: 13 })
      yield* tick
      assert.strictEqual(target.value, "京都")
      assert.isTrue(shown())
      keydown(target, "Enter", { code: "Enter", keyCode: 13 })
      yield* tick
      keyup(target, "Enter", { code: "Enter", keyCode: 13 })
      yield* tick
      assert.isFalse(shown())
      assert.deepStrictEqual(log(), [
        "RequestedOpen input-change",
        "RequestedInputValue \"京都\" input-change",
        "RequestedClose none",
        "RequestedInputValue \"\" input-clear"
      ])
    }).pipe(Effect.scoped))

  const keyboards = [["Android", "Linux; Android 16", true], ["Linux", "X11; Linux", false]] as const
  for (const [platform, userAgent, filters] of keyboards) {
    it.effect(`on ${platform}, text being composed ${filters ? "filters the list, as its keyboards compose every word" : "waits for its end"}`, () =>
      Effect.gen(function*() {
        yield* Effect.acquireRelease(
          Effect.sync(() => Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent })),
          () => Effect.sync(() => Reflect.deleteProperty(navigator, "userAgent"))
        )
        const { log } = yield* mountPage()
        const target = input()
        target.focus()
        target.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
        const composing = { bubbles: true, isComposing: true, inputType: "insertCompositionText" }
        for (const text of ["g", "gr"]) {
          target.value = text
          target.dispatchEvent(new InputEvent("input", { ...composing, data: text }))
          yield* tick
        }
        assert.deepStrictEqual(drawn(), filters ? ["Grape"] : ["Apple", "Apricot", "Banana", "Grape"])
        target.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "gr" }))
        yield* tick
        assert.deepStrictEqual(drawn(), ["Grape"])
        assert.strictEqual(log().filter((line) => line === "RequestedInputValue \"gr\" input-change").length, 1)
      }).pipe(Effect.scoped))
  }

  it.effect("a held Enter picks once, and doesn't submit the form as it closes", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ autoHighlight: true })
      type("ban")
      yield* tick
      assert.isTrue(keydown(input(), "Enter").defaultPrevented)
      yield* tick
      assert.isFalse(shown())
      assert.isTrue(keydown(input(), "Enter", { repeat: true }).defaultPrevented)
      keyup(input(), "Enter")
      yield* tick
      assert.isFalse(keydown(input(), "Enter").defaultPrevented)
      assert.strictEqual(log().filter((line) => line.startsWith("Picked")).length, 1)
    }).pipe(Effect.scoped))

  it.effect("a non-modal popup leaves the page exposed, a press outside closes it and puts the selected label back, and focus leaving closes it", () =>
    Effect.gen(function*() {
      const { log, props, root } = yield* mountPage()
      root.send(Message.Picked({ value: ["banana"] }))
      root.send(
        Message.RequestedInputValue({ inputValue: "Banana", reason: "test" })
      )
      type("gr")
      yield* tick
      assert.deepStrictEqual(drawn(), ["Grape"])
      assert.isNull(byId("after").getAttribute("aria-hidden"))
      press(document.body)
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(input().value, "Banana")
      mousedown(input())
      yield* tick
      assert.isTrue(shown())
      assert.deepStrictEqual(drawn(), ["Apple", "Apricot", "Banana", "Grape"])
      byId("after").focus()
      yield* tick
      assert.isFalse(shown())
      input().focus()
      mousedown(input())
      yield* tick
      // Simulate window deactivation with the input still active.
      input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
      yield* tick
      assert.isTrue(shown())
      input().blur()
      yield* tick
      assert.isFalse(shown())
      root.setProps({ ...props, keepOpen: true })
      input().focus()
      mousedown(input())
      yield* tick
      byId("after").focus()
      yield* tick
      assert.isTrue(shown())
      assert.deepStrictEqual(
        log().filter((line) => !line.startsWith("RequestedInputValue") && !line.startsWith("Picked")),
        [
          "RequestedOpen input-change",
          "RequestedClose outside-press",
          "RequestedOpen input-press",
          "RequestedClose focus-out",
          "RequestedOpen input-press",
          "RequestedClose focus-out",
          "RequestedOpen input-press",
          "RequestedClose focus-out"
        ]
      )
    }).pipe(Effect.scoped))

  it.effect("the field's label names the input, and a required combobox blocks its form until it has a value", () =>
    Effect.gen(function*() {
      const { root } = yield* mountPage({ required: true })
      assert.strictEqual(byId("label").getAttribute("for"), input().id)
      const form = byId("form") as HTMLFormElement
      assert.isFalse(form.checkValidity())
      root.send(Message.Picked({ value: ["grape"] }))
      yield* tick
      assert.isTrue(form.checkValidity())
      assert.strictEqual(new FormData(form).get("fruit"), "grape")
    }).pipe(Effect.scoped))

  it.effect("chips: ArrowLeft at the start of the input reaches the chips, and Backspace removes one, whatever the popup's direction", () =>
    Effect.gen(function*() {
      const { log, root } = yield* mountPage({ multiple: true, rtlPopup: true })
      root.send(Message.Picked({ value: ["apple", "banana", "grape"] }))
      yield* tick
      assert.deepStrictEqual(
        Array.from(
          new FormData(byId("form") as HTMLFormElement).getAll("fruit")
        ),
        ["apple", "banana", "grape"]
      )
      input().focus()
      // The popup is right-to-left, the chips are not.
      keydown(input(), "ArrowDown")
      yield* tick
      assert.isTrue(shown())
      input().setSelectionRange(0, 0)
      keydown(input(), "ArrowLeft")
      yield* tick
      assert.strictEqual(document.activeElement, item("chip-grape"))
      assert.isFalse(
        keydown(item("chip-grape"), "ArrowLeft", { altKey: true })
          .defaultPrevented
      )
      keydown(item("chip-grape"), "ArrowLeft")
      assert.strictEqual(document.activeElement, item("chip-banana"))
      // A stylesheet alone turning the chips right-to-left applies at once.
      const sheet = document.head.appendChild(document.createElement("style"))
      sheet.textContent = "#group { direction: rtl }"
      keydown(item("chip-banana"), "ArrowLeft")
      assert.strictEqual(document.activeElement, item("chip-grape"))
      sheet.remove()
      keydown(item("chip-grape"), "ArrowLeft")
      assert.strictEqual(document.activeElement, item("chip-banana"))
      keydown(item("chip-banana"), "Backspace")
      yield* tick
      assert.strictEqual(document.activeElement, item("chip-grape"))
      assert.isNull(document.querySelector("[data-testid=chip-banana]"))
      keydown(item("chip-grape"), "ArrowRight")
      assert.strictEqual(document.activeElement, input())
      keydown(input(), "Backspace")
      yield* tick
      assert.deepStrictEqual(log(), [
        "Picked apple,banana,grape",
        "RequestedOpen list-navigation",
        "Picked apple,grape",
        "Picked apple"
      ])
    }).pipe(Effect.scoped))

  it.effect("a grid's Left and Right follow a direction change while focus stays in the input", () =>
    Effect.gen(function*() {
      yield* mountPage({ grid: true })
      input().focus()
      keydown(input(), "ArrowDown")
      yield* tick
      assert.strictEqual(highlighted(), "apple")
      byId("field").style.direction = "rtl"
      yield* tick
      keydown(input(), "ArrowLeft")
      yield* tick
      assert.strictEqual(highlighted(), "apricot")
      // Reopened after a change while closed, it reads the direction again.
      keydown(input(), "Escape")
      yield* tick
      byId("field").style.direction = "ltr"
      keydown(input(), "ArrowDown")
      yield* tick
      assert.strictEqual(highlighted(), "apple")
      keydown(input(), "ArrowRight")
      yield* tick
      assert.strictEqual(highlighted(), "apricot")
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, opening moves focus into it and closing returns it to the trigger", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ inputInPopup: true })
      assert.strictEqual(
        byId("trigger").getAttribute("aria-labelledby"),
        document.querySelector(".label")!.id
      )
      byId("trigger").focus()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      assert.isTrue(shown())
      assert.strictEqual(document.activeElement, input())
      type("ban")
      yield* tick
      assert.deepStrictEqual(drawn(), ["Banana"])
      keydown(input(), "ArrowDown")
      yield* tick
      keydown(input(), "Enter")
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement, byId("trigger"))
      assert.strictEqual(byId("trigger").textContent, "Banana")
      assert.strictEqual(input().value, "")
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      input().blur()
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement, byId("trigger"))
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      const hadFocus = document.hasFocus
      document.hasFocus = () => false
      try {
        input().blur()
        yield* tick
      } finally {
        document.hasFocus = hadFocus
      }
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement, document.body)
      assert.deepStrictEqual(log(), [
        "RequestedOpen list-navigation",
        "RequestedInputValue \"ban\" input-change",
        "Picked banana",
        "RequestedClose item-press",
        "RequestedInputValue \"\" input-clear",
        "RequestedOpen list-navigation",
        "RequestedClose focus-out",
        "RequestedOpen list-navigation",
        "RequestedClose focus-out"
      ])
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, a change of modal while open keeps the input, and only a modal popup hides the page", () =>
    Effect.gen(function*() {
      const { props, root } = yield* mountPage({ inputInPopup: true })
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      const field = input()
      for (const modal of [true, false]) {
        root.setProps({ ...props, modal })
        yield* tick
        assert.strictEqual(input(), field)
        assert.strictEqual(
          byId("positioner").querySelector("[data-combobox-blocker]") !== null,
          modal
        )
        assert.strictEqual(
          byId("after").getAttribute("aria-hidden"),
          modal ? "true" : null
        )
      }
    }).pipe(Effect.scoped))

  it.effect("an inline list in a modal positioner still blocks outside presses", () =>
    Effect.gen(function*() {
      yield* mountPage({ inline: true, modal: true })
      assert.isNotNull(
        byId("positioner").querySelector("[data-combobox-blocker]")
      )
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup and modal, the popup is a modal dialog that Tab doesn't leave", () =>
    Effect.gen(function*() {
      yield* mountPage({ inputInPopup: true, modal: true })
      byId("trigger").focus()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      assert.strictEqual(
        input().closest("[role=dialog]")?.getAttribute("aria-modal"),
        "true"
      )
      assert.strictEqual(document.activeElement, input())
      // Tab order: the button with tabindex="1", then the input and the
      // editing host. The hidden button and the editor with tabindex="-1"
      // are no stops.
      const order = [byId("shown"), input(), byId("notes")]
      for (const shiftKey of [false, false, false, true, true, true]) {
        const at = order.indexOf(document.activeElement as HTMLElement)
        assert.isTrue(keydown(order[at]!, "Tab", { shiftKey }).defaultPrevented)
        assert.strictEqual(
          document.activeElement,
          order.at((at + (shiftKey ? -1 : 1)) % order.length)
        )
      }
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, Escape gives focus back to the trigger as the close starts, and the popup is inert", () =>
    Effect.gen(function*() {
      yield* holdExits
      yield* mountPage({ inputInPopup: true })
      byId("trigger").focus()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      assert.strictEqual(document.activeElement, input())
      assert.isNull(input().closest("[inert]"))
      keydown(input(), "Escape")
      yield* tick
      assert.isTrue(shown())
      assert.isNotNull(input().closest("[inert]"))
      assert.strictEqual(document.activeElement, byId("trigger"))
    }).pipe(Effect.scoped))

  it.effect("an opening press that slips off the trigger's edge keeps it open, and one dragged away cancels it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ inputInPopup: true })
      rects.set("trigger", { x: 100, y: 300, width: 120, height: 30 })
      yield* Effect.addFinalizer(() => Effect.sync(() => rects.delete("trigger")))
      for (const [x, stays] of [[97, true], [40, false]] as const) {
        const release = pressAndRelease(byId("trigger"), x, 310)
        yield* tick
        release()
        yield* tick
        assert.strictEqual(shown(), stays)
        if (stays) keydown(input(), "Escape")
        yield* tick
      }
      assert.deepStrictEqual(log(), [
        "RequestedOpen trigger-press",
        "RequestedClose escape-key",
        "RequestedOpen trigger-press",
        "RequestedClose cancel-open"
      ])
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, it belongs to no form, so Enter in it submits none", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ inputInPopup: true })
      click(byId("trigger"), "touch")
      yield* tick
      type("zzz")
      yield* tick
      assert.isNull(document.getElementById(input().getAttribute("form")!))
      assert.deepStrictEqual(log(), ["RequestedOpen trigger-press", "RequestedInputValue \"zzz\" input-change"])
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, focus that lands on the popup or its list goes back to the input", () =>
    Effect.gen(function*() {
      yield* mountPage({ inputInPopup: true })
      byId("trigger").focus()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      for (const target of ["[role=dialog]", "[role=listbox]"]) {
        document.querySelector<HTMLElement>(target)!.focus()
        yield* tick
        assert.strictEqual(document.activeElement, input())
      }
    }).pipe(Effect.scoped))

  it.effect("clearing the search keeps its place: on the item just toggled, or on the first one selected", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ inputInPopup: true, multiple: true, autoHighlight: true })
      byId("trigger").focus()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      type("gr")
      yield* tick
      assert.strictEqual(highlighted(), "grape")
      keydown(input(), "Enter")
      yield* tick
      assert.strictEqual(input().value, "")
      assert.strictEqual(highlighted(), "grape")
      type("ap")
      yield* tick
      assert.strictEqual(highlighted(), "apple")
      type("")
      yield* tick
      assert.strictEqual(highlighted(), "grape")
      keydown(input(), "Enter")
      yield* tick
      assert.deepStrictEqual(log().filter((line) => line.startsWith("Picked")), ["Picked grape", "Picked "])
    }).pipe(Effect.scoped))

  it.effect("a screen reader's press on the trigger opens it once, with focus in the input", () =>
    Effect.gen(function*() {
      for (const inputInPopup of [true, false]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { log } = yield* mountPage({ inputInPopup })
          screenReaderPress(byId("trigger"))
          yield* tick
          assert.strictEqual(document.activeElement, input())
          assert.deepStrictEqual(log(), ["RequestedOpen trigger-press"])
        }))
      }
    }))

  it.effect("the popup stays on its side while typing shortens the list, until it opens again", () =>
    Effect.gen(function*() {
      const place = (y: number) => rects.set("group", { x: 100, y, width: 160, height: 30 })
      yield* Effect.addFinalizer(() => Effect.sync(() => place(300)))
      // Four rows don't fit under the input, and one does.
      place(650)
      yield* mountPage()
      Object.defineProperty(byId("positioner"), "offsetHeight", { get: () => drawn().length * 50 })
      const side = () => {
        window.dispatchEvent(new Event("resize"))
        return Effect.map(tick, () => byId("positioner").getAttribute("data-side"))
      }
      input().focus()
      keydown(input(), "ArrowDown")
      yield* tick
      assert.strictEqual(yield* side(), "top")
      type("ban")
      yield* tick
      assert.strictEqual(yield* side(), "top")
      keydown(input(), "Escape")
      yield* tick
      place(300)
      keydown(input(), "ArrowDown")
      yield* tick
      assert.strictEqual(yield* side(), "bottom")
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, a touch opens with focus on the popup, and Escape there closes it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ inputInPopup: true })
      click(byId("trigger"), "touch")
      yield* tick
      const popup = document.querySelector("[role=dialog]")!
      assert.strictEqual(document.activeElement, popup)
      const escape = keydown(popup, "Escape")
      assert.isTrue(escape.defaultPrevented)
      yield* tick
      assert.isFalse(shown())
      assert.deepStrictEqual(log(), [
        "RequestedOpen trigger-press",
        "RequestedClose escape-key"
      ])
    }).pipe(Effect.scoped))

  it.effect("driven from the parent window in an iframe, a mousedown on the modal backdrop is prevented, so the input keeps focus", () =>
    Effect.gen(function*() {
      const { app } = yield* mountPage({ modal: true }, inIframe)
      const doc = app.ownerDocument
      mousedown(doc.querySelector(".input")!)
      yield* tick
      const blocker = doc.querySelector("[data-combobox-blocker]")!
      assert.isTrue(mousedown(blocker).defaultPrevented)
    }).pipe(Effect.scoped))

  it.effect("in a modal dialog, Escape closes only the combobox", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ dialog: true })
      type("a")
      yield* tick
      assert.isTrue(shown())
      const escape = keydown(input(), "Escape")
      assert.isTrue(escape.defaultPrevented)
      yield* tick
      assert.isFalse(shown())
      assert.deepStrictEqual(log(), [
        "RequestedInputValue \"a\" input-change",
        "RequestedOpen input-change",
        "RequestedClose escape-key",
        "RequestedInputValue \"\" input-clear"
      ])
    }).pipe(Effect.scoped))

  for (const inline of [false, true]) {
    it.effect(`${inline ? "inline" : "popup"}: a still pointer leaves the keyboard highlight alone, and moving it highlights the item under it`, () =>
      Effect.gen(function*() {
        yield* mountPage({ inline })
        input().focus()
        keydown(input(), "ArrowDown")
        yield* tick
        // Simulate the list appearing under a stationary pointer, including
        // a pointermove at unchanged coordinates.
        mouse(item("apricot"), "mouseover", 0, 20)
        mouse(item("apricot"), "mouseenter", 0, 20)
        mouse(item("apricot"), "mousemove", 0, 20)
        yield* tick
        assert.strictEqual(highlighted(), "apple")
        // Simulate scrolling the highlighted item out from under the pointer.
        keydown(input(), "ArrowDown")
        yield* tick
        mouse(item("apricot"), "mouseleave", 0, 20)
        mouse(item("grape"), "mouseover", 0, 20)
        mouse(item("grape"), "mouseenter", 0, 20)
        yield* tick
        assert.strictEqual(highlighted(), "apricot")
        mouse(item("grape"), "mousemove", 0, 24)
        yield* tick
        assert.strictEqual(highlighted(), "grape")
        type("a")
        yield* tick
        assert.isUndefined(highlighted())
        mouse(item("grape"), "mousemove", 0, 28)
        yield* tick
        assert.strictEqual(highlighted(), "grape")
      }).pipe(Effect.scoped))
  }

  it.effect("with the input in the popup, moving over the input leaves the list under keyboard control", () =>
    Effect.gen(function*() {
      yield* mountPage({ inputInPopup: true })
      byId("trigger").focus()
      keydown(byId("trigger"), "ArrowDown")
      yield* tick
      assert.strictEqual(highlighted(), "apple")
      mouse(input(), "mouseover", 0, 10)
      mouse(input(), "mousemove", 0, 14)
      yield* tick
      mouse(item("banana"), "mouseover", 0, 20)
      mouse(item("banana"), "mouseenter", 0, 20)
      yield* tick
      assert.strictEqual(highlighted(), "apple")
      mouse(item("banana"), "mousemove", 0, 24)
      yield* tick
      assert.strictEqual(highlighted(), "banana")
    }).pipe(Effect.scoped))

  it.effect("with the input in the popup, opening with Enter on the trigger stays open on release, even if held to repeat, and a later Enter in the input still closes it", () =>
    Effect.gen(function*() {
      const { log } = yield* mountPage({ inputInPopup: true })
      const trigger = byId("trigger")
      trigger.focus()
      // Native button activation clicks on Enter's keydown, moving focus to the
      // input before the same press's keyup lands there.
      assert.isFalse(keydown(trigger, "Enter", { code: "Enter" }).defaultPrevented)
      activate(trigger)
      yield* tick
      assert.isTrue(shown())
      assert.strictEqual(document.activeElement, input())
      assert.isUndefined(highlighted())
      keyup(input(), "Enter", { code: "Enter" })
      yield* tick
      assert.isTrue(shown())
      assert.strictEqual(document.activeElement, input())
      // A fresh Enter pressed and released in the input leaves keydown
      // unprevented (so a form can submit) and closes the popup on keyup.
      assert.isFalse(keydown(input(), "Enter", { code: "Enter" }).defaultPrevented)
      yield* tick
      keyup(input(), "Enter", { code: "Enter" })
      yield* tick
      assert.isFalse(shown())
      assert.strictEqual(document.activeElement, trigger)
      // Holding Enter on the trigger sends repeated keydowns to the input after
      // focus moves; releasing that held key still leaves the popup open.
      assert.isFalse(keydown(trigger, "Enter", { code: "Enter" }).defaultPrevented)
      activate(trigger)
      yield* tick
      assert.isTrue(shown())
      assert.strictEqual(document.activeElement, input())
      assert.isFalse(
        keydown(input(), "Enter", { code: "Enter", repeat: true }).defaultPrevented
      )
      yield* tick
      keyup(input(), "Enter", { code: "Enter" })
      yield* tick
      assert.isTrue(shown())
      assert.strictEqual(document.activeElement, input())
      assert.deepStrictEqual(log(), [
        "RequestedOpen trigger-press",
        "RequestedClose none",
        "RequestedOpen trigger-press"
      ])
    }).pipe(Effect.scoped))

  it.effect("an inline combobox ignores an Escape release whose press started elsewhere, and still clears on an Escape pressed in the input", () =>
    Effect.gen(function*() {
      const { root } = yield* mountPage({ inline: true })
      root.send(Message.Picked({ value: ["apple"] }))
      root.send(
        Message.RequestedInputValue({ inputValue: "Apple", reason: "test" })
      )
      yield* tick
      assert.strictEqual(input().value, "Apple")
      // Focus moving to the inline input during an Escape keydown elsewhere
      // (for example, closing a nested popup) lands that key's keyup here.
      byId("before").focus()
      keydown(byId("before"), "Escape", { code: "Escape" })
      input().focus()
      keyup(input(), "Escape", { code: "Escape" })
      yield* tick
      assert.strictEqual(input().value, "Apple")
      assert.deepStrictEqual(root.model()?.value, ["apple"])
      // A fresh Escape pressed and released in the input leaves keydown
      // unprevented (so a surrounding dialog can close) and clears on keyup.
      assert.isFalse(keydown(input(), "Escape", { code: "Escape" }).defaultPrevented)
      yield* tick
      keyup(input(), "Escape", { code: "Escape" })
      yield* tick
      assert.strictEqual(input().value, "")
      assert.deepStrictEqual(root.model()?.value, [])
    }).pipe(Effect.scoped))
})
