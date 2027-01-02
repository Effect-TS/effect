import { Effect, Layer } from "effect"
import { BrowserHost } from "effect/ui/html"
import { App } from "./App.ts"
import { Greeter } from "./Greeter.ts"

const Main = BrowserHost.mount(App, {}, document.getElementById("root")!).pipe(
  Layer.provide(Greeter.layer(Effect.sleep("600 millis")))
)

Layer.launch(Main).pipe(Effect.runFork)
