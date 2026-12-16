import { Effect, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { Progress } from "effect/ui/kit"

const Upload = Html.component({
  name: "Upload",
  model: Schema.Number,
  message: Schema.Never
}).make({
  init: () => 40,
  update: ($) => $.model,
  view: (h, value) =>
    Progress(h, {
      props: { value },
      view: (progress) =>
        progress.root(h.div.attr("aria-label", "Upload")).children(
          progress.track(h.div.class("track")).children(progress.indicator(h.div.class("fill")))
        )
    })
})

Effect.runFork(
  Effect.gen(function*() {
    yield* BrowserHost.mountEffect(Upload, {}, document.getElementById("root")!)
    document.body.setAttribute("data-ready", "")
    return yield* Effect.never
  }).pipe(Effect.scoped)
)
