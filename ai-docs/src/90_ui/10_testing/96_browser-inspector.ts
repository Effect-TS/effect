/**
 * @title Exposing the Inspector to a browser test
 *
 * A test-only entry module that feeds the message log to an `Inspector`
 * synchronously, so a tool driving the page can read encoded Models,
 * failures and Command runs.
 */
import { Inspector } from "@effect/ui-devtools"
import { Effect, Layer } from "effect"
import { MessageLog, Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App } from "../fixtures/App.ts"
import { AppRoute } from "../fixtures/routes.ts"
import { NotesHttpFake } from "./fixtures/NotesHttpFake.ts"

// The page's own global, under a name the app picks. Declaring it here types it
// for the test's specification too, which is in the same TypeScript project.
declare global {
  interface Window {
    __inspector?: Inspector.Inspector
  }
}

// `size: Infinity` keeps every entry, so a failure early in a run is still
// there at the end. The log then grows for as long as the page lives, which
// is one reason this belongs in a test build only.
const inspector = Inspector.make({ size: Infinity })

// `record` encodes and ingests each entry before it returns, so the Inspector
// is never behind the Model. `MessageLog.makeEncoded` would queue entries, and
// a test could read the DOM of one message and the Model of the one before.
//
// Use one encoder per log. It encodes a Model once per reference, and what it
// writes is the Wire format: a `Schema.Redacted` value is a placeholder, never
// the secret.
const encoder = MessageLog.makeEncoder()
const InspectorLog = Layer.succeed(MessageLog.MessageLog, {
  enabled: true,
  record: (entry) => inspector.ingest([encoder.encode(entry)])
})

window.__inspector = inspector

// The rest is the app's entry module, with a fake API instead of
// `FetchHttpClient`. `InspectorLog` takes the place of `DevTools.layer()`, so
// there is no overlay in the page.
const Main = BrowserHost.mount(
  App,
  Router.props(AppRoute),
  document.getElementById("app")!
).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    NotesHttpFake([
      { id: "n1", title: "Shopping", body: "Milk" },
      { id: "n2", title: "Packing", body: "Socks" }
    ]),
    InspectorLog
  ])
)

Layer.launch(Main).pipe(Effect.runFork)
