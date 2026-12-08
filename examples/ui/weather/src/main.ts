import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { BrowserHost } from "effect/ui/html"
import { Weather } from "./Weather.ts"
import { WeatherService } from "./WeatherService.ts"

const Main = BrowserHost.mount(
  Weather,
  {},
  document.getElementById("root")!
).pipe(
  Layer.provide(
    WeatherService.layer.pipe(Layer.provide(FetchHttpClient.layer))
  )
)

Layer.launch(Main).pipe(Effect.runFork)
