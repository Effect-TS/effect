// @vitest-environment happy-dom
import { it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { BrowserHost, Html } from "effect/ui/html"
import { Field, Slider } from "effect/ui/kit"
import { container, tick } from "./utils/document.ts"

it.effect("a range slider in a field is named by the legend, described, and focused and touched as a whole", () =>
  Effect.gen(function*() {
    const Price = Html.component({
      name: "Price",
      model: Schema.Struct({}),
      message: Schema.Never
    })
      .make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          h.div(
            Field(h, {
              props: { invalid: true, described: true },
              view: (field) =>
                field.root(h.div.class("field")).children(
                  field.legend(h.div).children("Price"),
                  Slider(h, {
                    props: { value: [20, 80], disabled: field.disabled },
                    view: (slider) =>
                      slider.root(field.group(h.div)).children(
                        slider.control(h.div).children(
                          slider.track(h.div).children(
                            ...["Minimum", "Maximum"].map((name, index) =>
                              slider.thumb({
                                element: h.div,
                                index,
                                input: field.member(h.input).attr(
                                  "aria-label",
                                  name
                                )
                              })
                            )
                          )
                        )
                      )
                  }),
                  field.description(h.p).children("In dollars"),
                  field.error(h.span)?.children("Enter a range")
                )
            }),
            h.button("After")
          )
      })
    const app = yield* container
    yield* BrowserHost.mountEffect(Price, {}, app)
    yield* tick
    const field = app.querySelector(".field")!
    const group = app.querySelector("[role=group]")!
    const [minimum, maximum] = Array.from(app.querySelectorAll("input"))
    const ids = [app.querySelector("p")!.id, app.querySelector("span")!.id]
      .join(" ")
    Assert.strictEquals(
      app.querySelector(`#${group.getAttribute("aria-labelledby")}`)
        ?.textContent,
      "Price"
    )
    Assert.isFalse(group.hasAttribute("aria-invalid"))
    for (const input of [minimum!, maximum!]) {
      Assert.isFalse(input.hasAttribute("id"))
      Assert.strictEquals(input.getAttribute("aria-describedby"), ids)
      Assert.strictEquals(input.getAttribute("aria-invalid"), "true")
    }
    const assertState = (focused: boolean, touched: boolean) => {
      for (const part of [field, group, minimum!, maximum!]) {
        Assert.strictEquals(part.hasAttribute("data-focused"), focused)
        Assert.strictEquals(part.hasAttribute("data-touched"), touched)
      }
    }
    minimum!.focus()
    yield* tick
    Assert.strictEquals(document.activeElement, minimum)
    assertState(true, false)
    maximum!.focus()
    yield* tick
    Assert.strictEquals(document.activeElement, maximum)
    assertState(true, false)
    app.querySelector("button")!.focus()
    yield* tick
    assertState(false, true)
  }).pipe(Effect.scoped))
