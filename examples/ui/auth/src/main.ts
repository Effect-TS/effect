import { Effect, Layer } from "effect"
import { KeyValueStore } from "effect/persistence"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App, appProps } from "./App.ts"
import { AppRoute } from "./routes.ts"
import { SessionStore } from "./session/services/SessionStore.ts"

const Main = BrowserHost.mount(App, appProps, document.getElementById("root")!)
  .pipe(
    Layer.provide([
      BrowserRouter.layer({ routes: AppRoute }),
      SessionStore.layer.pipe(
        Layer.provide(KeyValueStore.layerStorage(() => localStorage))
      )
    ])
  )

Layer.launch(Main).pipe(Effect.runFork)
