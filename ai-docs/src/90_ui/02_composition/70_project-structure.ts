/**
 * @title Organizing an Effect UI app
 *
 * Folder layout, subpath imports, and where Commands and Layers live.
 */
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App } from "../fixtures/App.ts"
import { AppRoute } from "../fixtures/routes.ts"

// The fixtures are laid out as `src/` would be in a real app:
//
//   App.ts                      root component; imports the pages
//   routes.ts                   AppRoute, apart from App.ts so pages can link
//   domain/Note.ts              Schemas, errors, pure functions, Query.Tags
//   notes/                      a slice: the Notes service and its queries
//     Notes.ts                  the service and its Layers
//     GetNote.ts                one Query per file (ListNotes, SearchNotes…)
//   components/                 every component
//     NoteEditor.ts             a component and the Commands it runs
//     ActivityLog.ts
//   kit/Listbox.ts              headless or slotted parts; imports no app code
//   pages/                      one file per route, folders mirror the URL
//     NotesIndex.ts             /
//     notes/NotePage.ts         /notes/:id (a param segment gets no folder)
//     search/SearchPage.ts      /search
//   server/NotesApi.ts          the JSON API the Notes service calls
//
// `domain/`, `components/`, `kit/`, `pages/` and `server/` are the same
// in every app. Every other folder under `src/` is a slice: a flat folder
// holding only services and queries. There is no top-level `services/`,
// `queries/` or `shared/`.
//
// A slice is named after one thing in its code, in lower case with hyphens
// between words. Take the first of these that the slice has:
//
//   1. Its service, without a role suffix such as `Api`, `Store` or
//      `Client`: `Orders` gives `orders/`, `SessionStore` gives `session/`,
//      `PaymentMethods` gives `payment-methods/`.
//   2. The domain type its queries return, in the plural: `Person` gives
//      `people/`.
//
// Don't name slices after screens, workflows, teams or catch-all categories
// (`dashboard/`, `checkout/`, `admin/`, `core/`). If the name matches one
// of the five fixed folders, rename the code.
//
// A service starts a slice unless only one other slice uses it. In that
// case, put it in that slice and keep the slice's name. For example:
// `notes/Notes.ts` reads the helper service `notes/NoteDrafts.ts`.
//
// The shared server client is an ordinary slice: `api/ApiClient.ts`, with
// its connection errors in the same file. This slice holds connection
// queries such as `api/GetConnectionStatus.ts`, but no app data queries.
// Wrap the client in a service only when it adds behavior. For example:
// state, a local copy of data or several calls that belong in one step.
// Otherwise queries and Commands call the client directly.
//
// To place a query, exclude the API client from the services it reads. If
// the remaining services belong to one slice, put the query there. If none
// remain, or they span several slices, use the plural of the returned
// domain type as the slice name.
//
// Every component lives in `components/`, regardless of its imports. A
// component with several files gets a subfolder named after it, in lower
// case with hyphens (`components/sharing-panel/SharingPanel.ts`).
//
// `domain/` starts flat, and grows a subfolder only once it is hard to scan,
// and only for several files. The subfolder is named after the main type in
// the group (`domain/orders/Order.ts`, `OrderLine.ts`). A test sits next to
// the file it tests.
//
// Imports point one way, wherever the file lives:
//
//   domain ← slices (services ← queries) ← components ← pages ← App.ts, entries
//
// Slices can import each other without forming cycles. For example: if
// `orders/` imports `api/`, `api/` must not import `orders/`, even indirectly.
// `domain/` imports only `domain/` and packages. `kit/` imports no app code, and
// components and pages can import it. `server/` imports `domain` and the
// slices' services. Only `App.ts` imports pages. An RPC group or `HttpApi`
// that a service and the server both import is a Schema, so it goes in
// `domain/`.
//
// One subpath import in the app's package.json covers every folder:
//
//   "imports": { "#*": "./src/*.ts" }
//
// Node, TypeScript, Vite and Vitest all read `imports` with no other config,
// so a server entry still runs under plain `node`, and a new slice needs no
// edit. Inside its own top-level folder a file imports relatively, with the
// `.ts` extension. Anything outside it goes through `#` with no extension:
// `#domain/Note`, `#notes/GetNote`, `#components/ActivityLog`, `#routes`.
// Root files (`App.ts`, `routes.ts`, entries) import relatively.
//
// Commands live in the file of the component that runs them; there is no
// `commands/` folder. When two components need the same write, they share
// the service method and each keeps its own Command. Queries get their own
// files because components and pages both read them.
//
// A component provides the domain Layers it needs in its own file with
// `Component.provide`: its Commands, its queries and the services they
// capture. The plain name (`NotePage`) is the provided component, which
// parents and entries use; `NotePageNoDeps` is the bare one, for tests. A
// component that needs no domain Layers has only the plain name. A stateful
// service, such as a session or a sync engine, is provided by the component
// that owns its lifetime, usually the root.

// An entry module sits beside these folders (`main.ts`, `server.ts`, the
// tests). It defines no components and provides platform Layers only: the
// Router, the HTTP client, logging. The server and a whole-app test swap the
// HTTP client, never the domain services.
const Main = Layer.suspend(() => BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!)).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer])
)

Layer.launch(Main).pipe(Effect.runFork)
