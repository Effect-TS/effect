import { Effect, Layer, Schema } from "effect"
import { Component, Mount } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"

// The browser app of ui-plain.ts with a mount that takes no args.
const Mark = Mount.node("Mark", (node: HTMLDivElement) =>
  Effect.sync(() => {
    node.dataset.ready = "yes"
    return Component.noop
  }))

const App = Html.component({
  name: "App",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.div.onMount(Mark()).children("Ready")
})

Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, document.body)))
