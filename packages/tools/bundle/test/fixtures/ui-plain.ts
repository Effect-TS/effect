import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"

// The browser app of ui-node-mount.ts without its mount.
const App = Html.component({
  name: "App",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.div.children("Ready")
})

Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, document.body)))
