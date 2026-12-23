/**
 * @title Organizing an Effect UI app
 *
 * A short guide to app folders, slices, imports and Layer ownership.
 */
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App } from "../fixtures/App.ts"
import { AppRoute } from "../fixtures/routes.ts"

// A typical `src/` layout looks like this:
//
//   App.ts                    root component
//   routes.ts                 route definitions
//   domain/                   types, with one subfolder per slice
//     notes/Note.ts           schemas, errors, pure functions and Query.Tags
//   notes/                    a slice: services, queries and components
//   components/               components that do not belong to one slice
//   kit/                      reusable headless or slotted UI
//   pages/                    route components, with folders matching URLs
//   server/                   server-side handlers and API wiring
//
// `domain/`, `components/`, `kit/`, `pages/` and `server/` are fixed folders.
// Every other top-level folder is a slice. There are no top-level `services/`,
// `queries/` or `shared/` folders.
//
// ## Slices
//
// A slice holds the services, queries and components for one part of the
// domain: a main type and the types related to it. Name it after the main type
// in the plural, using lower-case hyphenated words. `Note` becomes `notes/` and
// `PaymentMethod` becomes `payment-methods/`. A type the app has only one of
// stays singular, such as `session/`.
//
// The types themselves stay in `domain/`, not in the slice. Slices, pages and
// the server all import them from there, and `domain/` imports no app code, so
// a type shared by several slices needs no owner and cannot cause a cycle.
//
// `domain/` has a subfolder for each slice, with the same name, from the first
// type on: `domain/orders/OrderLine.ts`. Put no files directly in `domain/`. A
// type whose slice does not exist yet still gets the folder its slice would have.
//
// A type shares a slice when it is part of another type or is only reached
// through it. For example, `orders/` covers `Order`, `OrderLine` and `Refund`. A
// type with its own page, list or service gets its own slice, even when other
// types refer to it. An order has a `Customer`, but customers have their own
// pages, so they get `customers/`.
//
// A service with no domain type gets a slice named after the service, without
// role suffixes such as `Api`, `Store` or `Client`. A single-use service stays
// in the slice that owns it. The app's server client is the `api/` slice.
//
// Each slice has only the folders it needs:
//
//   notes/
//     services/Notes.ts
//     queries/GetNote.ts
//     components/NoteEditor.ts
//
// Do not put files beside these folders, even when a slice has only one file.
// Tests and private helpers sit beside the file they serve. A component never
// creates a slice. Until its type has a service or query, keep it in the
// top-level `components/`.
//
// ## Queries and components
//
// Put a query in the slice of the domain type it returns. This keeps `GetOrder`
// in `orders/` when its implementation switches from an API client to a sync
// service. A query with no domain result goes in the slice of the service it
// reads, such as `api/queries/GetConnectionStatus.ts`.
//
// Put a component in the slice of the type it draws or edits, based on what it
// is about rather than what it imports. A component about several slices, or
// about no domain type, belongs in top-level `components/`.
//
// Every `components/` folder has one file per component. A component split into
// several files, or components that share private files, get a hyphenated folder
// such as `components/code-listings/`. Add no other grouping.
//
// Pages are route components. Keep one route per file and mirror URL folders.
// Commands live beside the component that runs them. Shared writes belong in a
// service method, while each component keeps its own Command. Queries have one
// file each because pages and components can both read them.
//
// ## Imports
//
// The usual direction is `domain <- slices <- components <- pages <- App.ts`.
// Slices may import each other. Only file import cycles are errors. For example,
// `orders/` may use `api/`, but an import path from `api/` must not lead back to
// `orders/`. The `pnpm circular` check covers the examples and fixtures.
//
// `domain/` imports only domain code and packages. `kit/` imports no app code.
// `server/` imports domain code and slice services. An RPC group or `HttpApi`
// shared by a service and the server goes in the domain folder of the service's
// slice, such as `domain/api/OrdersApi.ts`.
//
// Use one package import pattern for every source folder:
//
//   "imports": { "#*": "./src/*.ts" }
//
// Inside a top-level folder, use relative imports with the `.ts` extension.
// Across folders, use `#` imports without an extension, such as
// `#notes/queries/GetNote`. Root files import their siblings relatively.
//
// ## Layers and entries
//
// A component provides the domain Layers it needs with `Component.provide`,
// including its Commands, queries and captured services. A stateful service,
// such as a session or sync engine, is provided by the component that owns its
// lifetime, usually the root. An entry module (`main.ts`, `server.ts` or a test)
// defines no components. It provides platform Layers such as the Router, client
// and logging, so the app and tests can swap transports.

const Main = Layer.suspend(() => BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!)).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer])
)

Layer.launch(Main).pipe(Effect.runFork)
