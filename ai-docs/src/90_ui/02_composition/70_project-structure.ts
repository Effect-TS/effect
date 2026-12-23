/**
 * @title Organizing an Effect UI app
 *
 * Where to put services, queries and components, how slices import each
 * other, and where to provide Layers.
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
//   notes/                      a slice: everything about notes
//     services/Notes.ts         the service and its Layers
//     queries/GetNote.ts        one Query per file (ListNotes, SearchNotes…)
//     components/NoteEditor.ts  a component and the Commands it runs
//   components/ActivityLog.ts   components that belong to no slice
//   kit/Listbox.ts              headless or slotted parts; imports no app code
//   pages/                      one file per route, folders mirror the URL
//     NotesIndex.ts             /
//     notes/NotePage.ts         /notes/:id (a param segment gets no folder)
//     search/SearchPage.ts      /search
//   server/NotesApi.ts          the JSON API the Notes service calls
//
// `domain/`, `components/`, `kit/`, `pages/` and `server/` are the same
// in every app. Every other folder under `src/` is a slice. There is no
// top-level `services/`, `queries/` or `shared/`.
//
// A slice holds everything about one part of the domain: a main type, the
// types that belong with it, their services, the queries that return them
// and the components that draw or edit them. Name the slice after the main
// type, in the plural, in lower case with hyphens between words: `Note`
// gives `notes/`, `Person` gives `people/`, `PaymentMethod` gives
// `payment-methods/`.
//
// Types share a slice when one is part of the other or is only reached
// through it: `orders/` holds `Order`, `OrderLine` and `Refund`, and
// `notes/` holds `Note` and the `NoteResults` a search returns. A type the
// app also uses apart from the other gets its own slice: an order has a
// `Customer`, but customers have their own pages, so they get `customers/`.
// If you can't tell, keep the types together, and split the slice once it
// is hard to scan.
//
// A service that is about no domain type gets a slice named after it,
// without a role suffix such as `Api`, `Store` or `Client`: `SessionStore`
// gives `session/`, `SyncEngine` gives `sync/`. If only one slice uses
// such a service, keep it in that slice instead: a `Clipboard` that only
// notes use is `notes/services/Clipboard.ts`.
//
// Don't name slices after screens, workflows, teams or catch-all categories
// (`dashboard/`, `checkout/`, `admin/`, `core/`). If the name matches one
// of the five fixed folders, rename the code.
//
// A service or a query starts a slice. A component never does: while its
// type has no slice, it stays in the top-level `components/`, as
// `EntryList` does in `examples/ui/routing`.
//
// The shared server client is an ordinary slice:
// `api/services/ApiClient.ts`, with its connection errors in the same file.
// Queries and Commands call the client directly unless a service adds
// behavior such as keeping a local copy, translating response statuses into
// domain errors or coordinating several calls.
//
// Put a query in the slice of the domain type it returns, whichever
// service it reads. `GetOrder` is `orders/queries/GetOrder.ts` whether it
// calls the API client or a sync engine, and it stays there when that
// changes. A query that returns no domain type goes in the slice of the
// service it reads: `api/queries/GetConnectionStatus.ts`. In
// `examples/ui/domains`, `SearchDomains` is in `domains/`, reads the
// `ApiClient` in `api/` and returns a list of `Domain` values. The Play
// test provides `ApiClient.layerSample` so it runs the real query without a
// network request.
//
// Put a component in the slice of the domain type it draws or edits.
// `NoteEditor` edits a `Note` and `NoteLinkPicker` picks one, so both are
// in `notes/`. Go by what the component is about, not by what it imports:
// `NoteEditor` stays in `notes/` when it starts to read `ListTags` from
// `tags/`. In `examples/ui/launch`, `posts/` holds `PostsApi`,
// `SearchPosts` and the `PostSearch` component that lists the results. A
// component about types from several slices, or about none (`Nav`, `Toast`,
// `Sidebar`), goes in the top-level `components/`.
//
// Inside a slice, each kind of file has its own folder: `services/`,
// `queries/` and `components/`. A slice has only the folders it needs, and
// no files beside them. The client is `api/services/ApiClient.ts` even
// while it is the only file in `api/`, so that adding a query later doesn't
// move it and change every import of it. Tests and private helpers sit
// beside the file they serve.
//
// A component is one file with its tests beside it. When its
// implementation spans files, give it a folder named after the component,
// in lower case with hyphens, in its slice's `components/` or in the
// top-level one. In `examples/ui/launch`, `components/counter-page/` holds
// `CounterPage.ts` and its private child `LabeledCounter.ts`.
//
// When the top-level `components/` gets hard to scan, group several
// components that belong to the same part of the UI. Use one level of
// folders named after that part, in lower case with hyphens. Move tests and
// private helpers with their components.
//
//   components/
//     code-listings/            the article's code listings
//       Code.ts
//       Code.scene.test.ts
//       Listing.ts
//     diagram/Diagram.ts
//     playtest/Playtest.ts
//     Scrubber.ts               both Diagram and Playtest use it
//
// Put a new component in the group that uses it. If two groups need it,
// move it up to `components/`. A multi-file component keeps its own
// folder wherever it goes. A slice's `components/` has no such groups.
//
// `domain/` starts flat, and grows a subfolder only once it is hard to scan,
// and only for several files. The subfolder groups types as their slice
// does and has the same name (`domain/orders/Order.ts`, `OrderLine.ts`). A
// test sits next to the file it tests.
//
// Imports point one way, wherever the file lives:
//
//   domain ← services ← queries ← components ← pages ← App.ts, entries
//
// Slices can import each other in that direction. A query in `orders/`
// calls the client in `api/`. A component in `notes/` reads `ListTags`
// from `tags/` while one in `tags/` reads `ListNotes` from `notes/`.
// Components in slices and in the top-level `components/` import each
// other the same way. Files must not form an import cycle: if `Orders.ts`
// imports `ApiClient.ts`, nothing that `ApiClient.ts` imports leads back to
// `Orders.ts`.
//
// `domain/` imports only `domain/` and packages. `kit/` imports no app
// code, and components and pages can import it. `server/` imports `domain/`
// and the slices' services. Only `App.ts` imports pages. An RPC group or
// `HttpApi` that a service and the server both import is a Schema, so it
// goes in `domain/`.
//
// One subpath import in the app's package.json covers every folder:
//
//   "imports": { "#*": "./src/*.ts" }
//
// Node, TypeScript, Vite and Vitest all read `imports` with no other config,
// so a server entry still runs under plain `node`, and a new slice needs no
// edit. Inside its own top-level folder a file imports relatively, with the
// `.ts` extension. Anything outside it goes through `#` with no extension:
// `#domain/Note`, `#notes/queries/GetNote`, `#components/ActivityLog`,
// `#routes`. Root files (`App.ts`, `routes.ts`, entries) import relatively.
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
// Router, the client, logging. The server and a whole-app test can swap
// the transport (here `HttpClient`, in `domains` the typed `ApiClient`)
// while keeping the same domain services.
const Main = Layer.suspend(() => BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!)).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer])
)

Layer.launch(Main).pipe(Effect.runFork)
