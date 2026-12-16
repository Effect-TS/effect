// @vitest-environment happy-dom
import { it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { AlertDialog } from "effect/ui/kit"
import { click, container, popovers, tick } from "./utils/document.ts"

const Message = UiSchema.TaggedEnum({ RequestedClose: {} })

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ open: true }),
  update: { RequestedClose: () => ({ open: false }) },
  view: (h, model) =>
    AlertDialog(h, {
      props: {
        ...({ topLayer: false } as object),
        open: model.open
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.RequestedClose(),
        Settled: () => undefined
      },
      view: (alertDialog) =>
        h.div(
          alertDialog.portal(h.div)?.children(
            alertDialog.popup(h.div.attr("role", "dialog")).attr(
              "role",
              "region"
            )
          )
        )
    })
})

it.effect("opens as a modal alertdialog and ignores a press on its layer despite consumer attributes", () =>
  Effect.gen(function*() {
    yield* popovers
    const app = yield* container
    const root = yield* BrowserHost.mountEffect(Page, {}, app)
    yield* tick
    const dialog = app.querySelector("[data-dialog-portal]")!
    const layer = dialog.querySelector(":scope > [data-dialog-blocker]")!
    Assert.strictEquals(dialog.getAttribute("popover"), "manual")
    Assert.strictEquals(
      dialog.querySelector("[aria-modal=true]")?.getAttribute("role"),
      "alertdialog"
    )
    Assert.strictEquals(layer.getAttribute("role"), "presentation")
    Assert.strictEquals(document.body.style.overflowY, "hidden")
    click(layer)
    yield* tick
    Assert.isTrue(root.model()!.open)
  }))
