import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { Uploads } from "./Uploads.ts"

const Main = BrowserHost.mount(Uploads, {}, document.getElementById("root")!)

Layer.launch(Main).pipe(Effect.runFork)
