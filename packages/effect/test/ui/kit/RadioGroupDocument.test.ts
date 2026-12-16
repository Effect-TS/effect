// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { RadioGroup } from "effect/ui/kit"
import { container, tick } from "./utils/document.ts"

const items = [
  { value: "ssd" },
  { value: "hdd", disabled: true },
  { value: "nvme" },
  { value: "tape" }
]

const RadioGroupHostMessage = UiSchema.TaggedEnum({
  SetValue: { value: Schema.NullOr(Schema.String) },
  SetReadOnly: { readOnly: Schema.Boolean },
  SetShowIndicators: { show: Schema.Boolean }
})

const Host = Html.component({
  name: "RadioGroupHost",
  props: Schema.Struct({
    showIndicators: Schema.optional(Schema.Boolean),
    keepMounted: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({
    value: Schema.NullOr(Schema.String),
    readOnly: Schema.Boolean,
    showIndicators: Schema.Boolean
  }),
  message: RadioGroupHostMessage
}).make({
  init: ({ props }) => ({
    value: "ssd",
    readOnly: false,
    showIndicators: props.showIndicators ?? true
  }),
  update: {
    SetValue: ($, { value }) => ({ ...$.model, value }),
    SetReadOnly: ($, { readOnly }) => ({ ...$.model, readOnly }),
    SetShowIndicators: ($, { show }) => ({ ...$.model, showIndicators: show })
  },
  view: (h, model) =>
    h.div(
      RadioGroup(h, {
        props: { value: model.value, items, readOnly: model.readOnly },
        onEmit: {
          Picked: ({ value }) => RadioGroupHostMessage.SetValue({ value })
        },
        view: (radioGroup) =>
          radioGroup.root(h.div).children(
            ...items.map(({ value }) =>
              radioGroup.radio({
                element: h.button.attr("data-value", value),
                value
              }).children(
                model.showIndicators
                  ? radioGroup.indicator({
                    element: h.span.attr("data-dot", value),
                    value,
                    keepMounted: h.props.keepMounted
                  })
                  : undefined
              )
            )
          )
      }),
      ...items.map(({ value }) =>
        h.button.attrs({ type: "button", "data-set": value }).on(
          "click",
          RadioGroupHostMessage.SetValue({ value })
        )
      ),
      h.button.attrs({ type: "button", "data-readonly-toggle": "" }).on(
        "click",
        RadioGroupHostMessage.SetReadOnly({ readOnly: !model.readOnly })
      ),
      h.button.attrs({ type: "button", "data-indicators-toggle": "" }).on(
        "click",
        RadioGroupHostMessage.SetShowIndicators({ show: !model.showIndicators })
      )
    )
})

const holdExits = Effect.acquireRelease(
  Effect.sync(() => {
    const original = Element.prototype.getAnimations
    const pending: Array<() => void> = []
    Element.prototype.getAnimations = function(this: Element) {
      if (!this.hasAttribute("data-ending-style")) return []
      let finish = () => {}
      const running = {
        effect: { getComputedTiming: () => ({ endTime: 200 }) },
        finished: new Promise<void>((resolve) => (finish = resolve))
      } as unknown as Animation
      pending.push(finish)
      return [running]
    }
    return {
      original,
      finishAll: () => {
        for (const finish of pending.splice(0)) finish()
      }
    }
  }),
  ({ original }) => Effect.sync(() => (Element.prototype.getAnimations = original))
)

const holdFrames = Effect.acquireRelease(
  Effect.sync(() => {
    const original = window.requestAnimationFrame
    const queued: Array<FrameRequestCallback> = []
    window.requestAnimationFrame = (callback) => {
      queued.push(callback)
      return queued.length
    }
    return {
      original,
      flush: () => {
        for (const callback of queued.splice(0)) callback(0)
      }
    }
  }),
  ({ original }) => Effect.sync(() => (window.requestAnimationFrame = original))
)

describe("RadioGroup in a document", { concurrent: false }, () => {
  it.effect("keeps an entering indicator mounted for exit on rapid value changes and unmounts once animations finish", () =>
    Effect.gen(function*() {
      const exits = yield* holdExits
      const frames = yield* holdFrames
      const app = yield* container
      yield* BrowserHost.mountEffect(Host, {}, app)
      yield* tick

      const dot = (value: string) => app.querySelector(`[data-dot="${value}"]`)
      const set = (value: string) => app.querySelector<HTMLButtonElement>(`[data-set="${value}"]`)!.click()

      Assert.notNull(dot("ssd"))
      Assert.isNull(dot("ssd")!.getAttribute("data-starting-style"))
      Assert.isNull(dot("nvme"))

      set("nvme")
      yield* tick
      Assert.strictEquals(dot("nvme")?.getAttribute("data-starting-style"), "")
      Assert.strictEquals(dot("ssd")?.getAttribute("data-ending-style"), "")

      set("tape")
      yield* tick
      Assert.strictEquals(dot("tape")?.getAttribute("data-starting-style"), "")
      Assert.strictEquals(dot("nvme")?.getAttribute("data-ending-style"), "")
      Assert.strictEquals(dot("ssd")?.getAttribute("data-ending-style"), "")

      frames.flush()
      yield* tick
      Assert.isNull(dot("tape")?.getAttribute("data-starting-style"))
      Assert.strictEquals(dot("nvme")?.getAttribute("data-ending-style"), "")
      Assert.strictEquals(dot("ssd")?.getAttribute("data-ending-style"), "")

      exits.finishAll()
      yield* tick
      Assert.isNull(dot("ssd"))
      Assert.isNull(dot("nvme"))
      Assert.notNull(dot("tape"))
    }).pipe(Effect.scoped))

  it.effect("moves the tab stop to a new controlled value after focus moved away", () =>
    Effect.gen(function*() {
      const app = yield* container
      yield* BrowserHost.mountEffect(Host, {}, app)
      yield* tick

      const btn = (value: string) => app.querySelector<HTMLButtonElement>(`[data-value="${value}"]`)!
      app.querySelector<HTMLButtonElement>("[data-readonly-toggle]")!.click()
      yield* tick

      btn("ssd").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true
        })
      )
      yield* tick
      Assert.strictEquals(btn("nvme").getAttribute("tabindex"), "0")
      Assert.strictEquals(btn("ssd").getAttribute("tabindex"), "-1")

      app.querySelector<HTMLButtonElement>("[data-set=\"tape\"]")!.click()
      yield* tick
      Assert.strictEquals(btn("tape").getAttribute("tabindex"), "0")
      Assert.strictEquals(btn("nvme").getAttribute("tabindex"), "-1")
    }).pipe(Effect.scoped))

  it.effect("does not animate an exit for an indicator that was unmounted when the value changed", () =>
    Effect.gen(function*() {
      yield* holdExits
      const app = yield* container
      yield* BrowserHost.mountEffect(Host, { showIndicators: false }, app)
      yield* tick

      const dot = (value: string) => app.querySelector(`[data-dot="${value}"]`)
      const toggle = () =>
        app.querySelector<HTMLButtonElement>("[data-indicators-toggle]")!
          .click()
      Assert.isNull(dot("ssd"))

      app.querySelector<HTMLButtonElement>("[data-set=\"nvme\"]")!.click()
      yield* tick
      Assert.isNull(dot("ssd"))
      Assert.isNull(dot("nvme"))

      toggle()
      yield* tick
      Assert.isNull(dot("ssd"))
      Assert.notNull(dot("nvme"))
      Assert.isNull(dot("nvme")!.getAttribute("data-ending-style"))

      toggle()
      yield* tick
      Assert.isNull(dot("nvme"))

      app.querySelector<HTMLButtonElement>("[data-set=\"tape\"]")!.click()
      yield* tick
      toggle()
      yield* tick
      Assert.isNull(dot("nvme"))
      Assert.notNull(dot("tape"))
    }).pipe(Effect.scoped))

  it.effect("animates repeated exits when keepMounted keeps indicators in the document", () =>
    Effect.gen(function*() {
      const exits = yield* holdExits
      const app = yield* container
      yield* BrowserHost.mountEffect(Host, { keepMounted: true }, app)
      yield* tick

      const dot = (value: string) => app.querySelector(`[data-dot="${value}"]`)!
      const set = (value: string) => app.querySelector<HTMLButtonElement>(`[data-set="${value}"]`)!.click()

      set("nvme")
      yield* tick
      Assert.strictEquals(dot("ssd").getAttribute("data-ending-style"), "")
      exits.finishAll()
      yield* tick
      Assert.isNull(dot("ssd").getAttribute("data-ending-style"))

      set("ssd")
      yield* tick
      Assert.strictEquals(dot("nvme").getAttribute("data-ending-style"), "")
      exits.finishAll()
      yield* tick
      Assert.isNull(dot("nvme").getAttribute("data-ending-style"))

      set("nvme")
      yield* tick
      Assert.strictEquals(dot("ssd").getAttribute("data-ending-style"), "")
      exits.finishAll()
      yield* tick
      Assert.isNull(dot("ssd").getAttribute("data-ending-style"))
    }).pipe(Effect.scoped))
})
