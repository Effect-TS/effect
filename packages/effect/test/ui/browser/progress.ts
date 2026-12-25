import { Effect, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { Progress } from "effect/ui/kit"

const Upload = Html.component({
  name: "Upload",
  model: Schema.Number,
  message: Schema.Number
}).make({
  init: () => 40,
  update: (_, value) => value,
  view: (h, value) =>
    h.form.style({ "--progress": `${value}%` }).children(
      h.input.attrs({ type: "hidden", name: "style" }),
      Progress(h, {
        props: { value },
        view: (progress) =>
          progress.root(h.div.attr("aria-label", "Upload")).children(
            progress.track(h.div.class("track")).children(progress.indicator(h.div.class("fill")))
          )
      })
    )
})

Effect.runFork(
  Effect.gen(function*() {
    const root = yield* BrowserHost.mountEffect(Upload, {}, document.getElementById("root")!)
    Object.assign(globalThis, { advance: () => root.send(70) })
    document.body.setAttribute("data-ready", "")
    return yield* Effect.never
  }).pipe(Effect.scoped)
)
