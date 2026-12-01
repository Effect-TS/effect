# Effect library documentation

This documentation covers the Effect library and its related packages.

When you need to find information about Effect, use this documentation and the
Effect source code available in your environment. Avoid unrelated copies of
Effect or external documentation, as they may be outdated or incorrect.

**Note**: The examples in this documentation contain comments for illustration
purposes. In practice, you would not include these comments in your code.

## Writing `Effect` code

Prefer `Effect.gen` for inline Effect code. For reusable functions, prefer
`Effect.fn("name")` when tracing is useful and `Effect.fnUntraced` when it is not,
particularly in library implementations and hot paths. Avoid functions that only
wrap and return `Effect.gen`. Attach additional behaviour with combinators; this
style is more readable and easier to maintain than using combinators alone.

### Using Effect.gen

Use `Effect.gen` to write code in an imperative style similar to async await.
You can use `yield*` to access the result of an effect.

```ts
import { Effect, Schema } from "effect"

Effect.gen(function*() {
  yield* Effect.log("Starting the file processing...")
  yield* Effect.log("Reading file...")

  // Always return when raising an error, to ensure typescript understands that
  // the function will not continue executing.
  return yield* new FileProcessingError({ message: "Failed to read the file" })
}).pipe(
  // Add additional functionality with .pipe
  Effect.catch((error) => Effect.logError(`An error occurred: ${error}`)),
  Effect.withSpan("fileProcessing", {
    attributes: {
      method: "Effect.gen"
    }
  })
)

// Use Schema.TaggedError to define a custom error
export class FileProcessingError extends Schema.TaggedError<FileProcessingError>()("FileProcessingError", {
  message: Schema.String
}) {}
```

### Using Effect.fn and Effect.fnUntraced

When writing reusable functions that return an Effect, use `Effect.fn` or
`Effect.fnUntraced` to use the generator syntax.

Use `Effect.fn("name")` when the function should create a tracing span. Prefer
`Effect.fnUntraced` when tracing is not needed, particularly for library
implementations and hot paths.

**Avoid creating functions that only wrap and return an `Effect.gen`**.

```ts
import { Effect, Schema } from "effect"

// Pass a string to Effect.fn, which will improve stack traces and also
// attach a tracing span (using Effect.withSpan behind the scenes).
//
// The name string should match the function name.
//
export const effectFunction = Effect.fn("effectFunction")(
  // You can use `Effect.fn.Return` to specify the return type of the function.
  // It accepts the same type parameters as `Effect.Effect`.
  function*(n: number): Effect.fn.Return<string, SomeError> {
    yield* Effect.logInfo("Received number:", n)

    // Always return when raising an error, to ensure typescript understands that
    // the function will not continue executing.
    return yield* new SomeError({ message: "Failed to read the file" })
  },
  // Add additional functionality by passing in additional arguments.
  // **Do not** use .pipe with Effect.fn
  Effect.catch((error) => Effect.logError(`An error occurred: ${error}`)),
  Effect.annotateLogs({
    method: "effectFunction"
  })
)

// Effect.fnUntraced avoids tracing and stack-frame capture while still reusing
// the generator body. This is preferred for library functions that do not
// represent a useful tracing boundary.
export const validateBatchSize = Effect.fnUntraced(function*(size: number): Effect.fn.Return<number, SomeError> {
  if (!Number.isInteger(size) || size <= 0) {
    return yield* new SomeError({ message: "Batch size must be a positive integer" })
  }
  return size
})

// Use Schema.TaggedError to define a custom error
export class SomeError extends Schema.TaggedError<SomeError>()("SomeError", {
  message: Schema.String
}) {}
```

### More examples

- **[Creating effects from common sources](./ai-docs/src/01_effect/01_basics/10_creating-effects.ts)**:
  Learn how to create effects from various sources, including plain values,
  synchronous code, Promise APIs, optional values, and callback-based APIs.

## Defining schemas and domain models

All validation and domain modeling in Effect is done with `Schema`.

**AVOID using predicates or manual parsing**, instead use `Schema` to parse untrusted data and validate it.

For a comprehensive guide, see [SCHEMA.md](https://github.com/Effect-TS/effect/blob/main/packages/effect/SCHEMA.md). Make sure to read the guide in chunks, as it is a large document.

- **[Schema basics](./ai-docs/src/01_effect/02_schema/10_schema-basics.ts)**:
  Define `Schema.Class`s, decode unknown input into typed values, and
  encode typed values back into their external representation.

## Writing Effect services

Effect services are the most common way to structure Effect code. Prefer using
services to encapsulate behaviour over other approaches, as it ensures that your
code is modular, testable, and maintainable.

### Context.Service

The default way to define a service is to extend `Context.Service`,
passing in the service interface as a type parameter.

```ts
// file: src/db/Database.ts
import { Context, Effect, Layer, Schema } from "effect"

// Pass in the service class name as the first type parameter, and the service
// interface as the second type parameter.
export class Database extends Context.Service<Database, {
  query(sql: string): Effect.Effect<Array<unknown>, DatabaseError>
}>()(
  // The string identifier for the service, which should include the package
  // name and the subdirectory path to the service file.
  "myapp/db/Database"
) {
  // Attach a static layer to the service, which will be used to provide an
  // implementation of the service.
  static readonly layer = Layer.effect(
    Database,
    Effect.gen(function*() {
      // Define the service methods using Effect.fn
      const query = Effect.fn("Database.query")(function*(sql: string) {
        yield* Effect.log("Executing SQL query:", sql)
        return [{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }]
      })

      // Return an instance of the service using Database.of, passing in an
      // object that implements the service interface.
      return Database.of({
        query
      })
    })
  )
}

export class DatabaseError extends Schema.TaggedError<DatabaseError>()("DatabaseError", {
  cause: Schema.Defect()
}) {}

// If you ever need to access the service type, use `Database["Service"]`
export type DatabaseService = Database["Service"]
```

### More examples

- **[Context.Reference](./ai-docs/src/01_effect/03_services/10_reference.ts)**: For defining configuration values, feature flags, or any other service that has a default value.
- **[Composing services with the Layer module](./ai-docs/src/01_effect/03_services/20_layer-composition.ts)**:
  Build focused service layers, then compose them with `Layer.provide` and
  `Layer.provideMerge` based on what services you want to expose.
- **[Creating Layers from configuration and/or Effects](./ai-docs/src/01_effect/03_services/20_layer-unwrap.ts)**: Build a layer dynamically from an Effect / Config with `Layer.unwrap`.

## Error handling

### Error handling basics

Defining custom errors and handling them with Effect.catch and Effect.catchTag.

```ts
import { Effect, Schema } from "effect"

// Define custom errors using Schema.TaggedError
export class ParseError extends Schema.TaggedError<ParseError>()("ParseError", {
  input: Schema.String,
  message: Schema.String
}) {}

export class ReservedPortError extends Schema.TaggedError<ReservedPortError>()("ReservedPortError", {
  port: Schema.Int
}) {}

declare const loadPort: (input: string) => Effect.Effect<number, ParseError | ReservedPortError>

export const recovered = loadPort("80").pipe(
  // Catch multiple errors with Effect.catchTag, and return a default port number.
  Effect.catchTag(["ParseError", "ReservedPortError"], (_) => Effect.succeed(3000))
)

export const withFinalFallback = loadPort("invalid").pipe(
  // Catch a specific error with Effect.catchTag
  Effect.catchTag("ReservedPortError", (_) => Effect.succeed(3000)),
  // Catch all errors with Effect.catch
  Effect.catch((_) => Effect.succeed(3000))
)
```

### More examples

- **[Catch multiple errors with Effect.catchTags](./ai-docs/src/01_effect/04_errors/10_catch-tags.ts)**: Use `Effect.catchTags` to handle several tagged errors in one place.
- **[Creating and handling errors with reasons](./ai-docs/src/01_effect/04_errors/20_reason-errors.ts)**:
  Define a tagged error with a tagged `reason` field, then recover with
  `Effect.catchReason`, `Effect.catchReasons`, or by unwrapping the reason into
  the error channel with `Effect.unwrapReason`.

## Managing resources and `Scope`s

Learn how to safely manage resources in Effect using `Scope`s and finalizers.

- **[Acquiring resources with Effect.acquireRelease](./ai-docs/src/01_effect/05_resources/10_acquire-release.ts)**:
  Define a service that uses `Effect.acquireRelease` to manage the lifecycle of
  a resource, ensuring that it is properly cleaned up when the service is no
  longer needed.
- **[Creating Layers that run background tasks](./ai-docs/src/01_effect/05_resources/20_layer-side-effects.ts)**: Use Layer.effectDiscard to encapsulate background tasks without a service interface.
- **[Dynamic resources with LayerMap](./ai-docs/src/01_effect/05_resources/30_layer-map.ts)**:
  Use `LayerMap.Service` to dynamically build and manage resources that are
  keyed by some identifier, such as a tenant ID.

## Running Effect programs

- **[Running effects with NodeRuntime and BunRuntime](./ai-docs/src/01_effect/06_running/10_run-main.ts)**: Use `NodeRuntime.runMain` to run an Effect program as your process entrypoint.
- **[Using Layer.launch as the application entry point](./ai-docs/src/01_effect/06_running/20_layer-launch.ts)**: Use `Layer.launch` to run a long-running Effect program as your process entrypoint.

## Broadcasting messages with PubSub

Use `PubSub` when you need one producer to fan out messages to many consumers.

- **[Broadcasting domain events with PubSub](./ai-docs/src/01_effect/07_pubsub/10_pubsub.ts)**: Build an in-process event bus with `PubSub` and expose it as a service.

## Working with Streams

Effect Streams represent effectful, pull-based sequences of values over time.
They let you model finite or infinite data sources.

- **[Creating streams from common data sources](./ai-docs/src/03_stream/10_creating-streams.ts)**:
  Learn how to create streams from various data sources. Includes:
  
  - `Stream.fromIterable` for arrays and other iterables
  - `Stream.fromEffectSchedule` for polling effects
  - `Stream.paginate` for paginated APIs
  - `Stream.fromAsyncIterable` for async iterables
  - `Stream.fromEventListener` for DOM events
  - `Stream.callback` for any callback-based API
  - `NodeStream.fromReadable` for Node.js readable streams
- **[Consuming and transforming streams](./ai-docs/src/03_stream/20_consuming-streams.ts)**: How to transform and consume streams using operators like `map`, `flatMap`, `filter`, `mapEffect`, and various `run*` methods.
- **[Decoding and encoding streams](./ai-docs/src/03_stream/30_encoding.ts)**:
  Use `Stream.pipeThroughChannel` with the `Ndjson` and `SchemaBinary` modules to
  decode and encode streams of structured data.

## Integrating Effect into existing applications

`ManagedRuntime` bridges Effect programs with non-Effect code. Build one runtime
from your application Layer, then use it anywhere you need imperative execution,
like web handlers, framework hooks, worker queues, or legacy callback APIs.

- **[Using ManagedRuntime with Hono](./ai-docs/src/04_integration/10_managed-runtime.ts)**: Use `ManagedRuntime` to run Effect programs from external frameworks while keeping your domain logic in services and Layers.

## Batching external requests

Learn how to batch multiple requests into fewer external calls.

- **[Batching requests with RequestResolver](./ai-docs/src/05_batching/10_request-resolver.ts)**: Define request types with `Request.Class`, resolve them in batches with `RequestResolver`.

## Working with Schedules

Schedules define recurring patterns for retries, repeats and polling.

- **[Working with the Schedule module](./ai-docs/src/06_schedule/10_schedules.ts)**: Build schedules, compose them, and use them with `Effect.retry` and `Effect.repeat`.

## Working with DateTime

When working with dates and time, use the `DateTime` module instead of `Date` and `Date.now`.

Use it when your Effect programs need testable current time, safe parsing, stable ISO formatting, time-zone conversion, or calendar arithmetic.

- **[Creating and formatting DateTime values](./ai-docs/src/07_datetime/10_creating-and-formatting.ts)**:
  Parse incoming date values safely, use Clock-powered current time, and format
  instants for API payloads or user-facing labels.
- **[Working with time zones](./ai-docs/src/07_datetime/20_time-zones.ts)**:
  Attach IANA zones to instants, render zoned ISO strings, and provide a
  CurrentTimeZone service for code that should use the workspace/user zone.

## Observability

Effect has built-in support for structured logging, distributed tracing, and
metrics. For exporting telemetry, use the lightweight Otlp modules from
`effect/observability` in new projects, or use
`@effect/opentelemetry` NodeSdk when integrating with an existing OpenTelemetry
setup.

- **[Customizing logging](./ai-docs/src/08_observability/10_logging.ts)**: Configure loggers & log-level filtering for production applications.
- **[Setting up tracing with Otlp modules](./ai-docs/src/08_observability/20_otlp-tracing.ts)**: Configure Otlp tracing + log export with a reusable observability layer.

## Testing Effect programs

- **[Writing Effect tests with @effect/vitest](./ai-docs/src/09_testing/10_effect-tests.ts)**: Using `it.effect` for Effect-based tests.
- **[Testing services with shared layers](./ai-docs/src/09_testing/20_layer-tests.ts)**: How to test Effect services that depend on other services.

## Runtime type guards

The `Predicate` module contains small, reusable runtime checks.

**NEVER** write your own helper functions like `isRecord` or `isString`, instead
use the helpers from the `Predicate` module.

Predicates can be composed with apis such as `Predicate.and`,
`Predicate.or`, `Predicate.not`, and `Predicate.compose`.

### Using the Predicate module



```ts
import { Predicate } from "effect"

const thing: unknown = {
  a: 1
}

if (Predicate.isObject(thing)) {
  if (Predicate.isNumber(thing.a)) {
    console.log("number", thing.a)
  }
}
```

## Working with SQL databases

Use the `effect/sql` modules together with a driver package such as
`@effect/sql-sqlite-node` to access SQL databases. Define domain models with
`Model.Class` to derive schemas for the database and JSON boundaries, run
migrations, and write type-safe queries.

- **[Getting started with SQL](./ai-docs/src/40_sql/10_basics.ts)**:
  Define a schema-backed domain model, run migrations against a SQLite
  database, and expose a derived repository through a service.

## Effect HttpClient

Build http clients with the `HttpClient` module.

- **[Getting started with HttpClient](./ai-docs/src/50_http-client/10_basics.ts)**: Define a service that uses the HttpClient module to fetch data from an external API

## Building HttpApi servers

`HttpApi` gives you schema-first, type-safe HTTP APIs with runtime validation, typed clients, and OpenAPI docs from one definition.

- **[Getting started with HttpApi](./ai-docs/src/51_http-server/10_basics.ts)**:
  Define a schema-first API, implement handlers, secure endpoints with
  middleware, serve it over HTTP, and call it using a generated typed client.
- **[Testing HttpApi implementations](./ai-docs/src/51_http-server/20_testing.ts)**:
  Test handlers through an in-memory typed client with `HttpApiTest`, without
  starting an HTTP server or touching a real database.

## Typed GraphQL clients with `effect/graphql`

Use the `effect/graphql` modules to call GraphQL APIs with typed
operations. Run `graphqlgen` from `@effect/graphql-generator` to generate
operations from `.graphql` documents, then build a client with
`GraphQLClient.make` and provide a transport from `GraphQLProtocol`.

- **[Getting started with GraphQL clients](./ai-docs/src/52_graphql/10_basics.ts)**:
  Define a query, build a typed client service over HTTP with an auth
  middleware, and page through a cursor connection.
- **[Testing code that uses a GraphQL client](./ai-docs/src/52_graphql/20_testing.ts)**:
  Replace a client service with `GraphQLClient.layerTest`, answering each
  operation from a handler instead of a server.
- **[Batching lookups with GraphQLResolver](./ai-docs/src/52_graphql/30_batching.ts)**:
  Collect concurrent lookups by id into one `nodes(ids:)` request with
  `GraphQLResolver`, instead of one request per id.
- **[Batching single-item lookups with aliases](./ai-docs/src/52_graphql/40_aliased-batching.ts)**:
  When an API has no field that takes a list of keys, `GraphQLResolver.aliased`
  repeats a generated operation under aliases, so concurrent lookups share one
  request and keep their generated types.
- **[Handling GraphQL errors, retries and rate limits](./ai-docs/src/52_graphql/50_errors-and-retries.ts)**:
  Read rate-limit headers in a middleware, tell GraphQL errors apart by their
  fields, and retry timeouts and rate limits with `Effect.retry`.

## Working with child processes

Use the `effect/process` modules to define child processes and run them with `ChildProcessSpawner`.

- **[Working with child processes](./ai-docs/src/60_child-process/10_working-with-child-processes.ts)**: This example shows how to collect process output, compose pipelines, and stream long-running command output.

## Building CLI applications

Use the "effect/cli" modules to build CLI applications. These modules
provide utilities for parsing command-line arguments, handling user input, and
managing the flow of a CLI application.

- **[Getting started with Effect CLI modules](./ai-docs/src/70_cli/10_basics.ts)**:
  Build a command-line app with typed arguments and flags, then wire subcommand
  handlers into a single executable command.

## Working with AI modules

Effect's AI modules provide a provider-agnostic interface for language models.
You can generate text, decode structured objects with `Schema` and stream partial
responses.

- **[Using LanguageModel for text, objects, and streams](./ai-docs/src/71_ai/10_language-model.ts)**:
  Configure a provider once, then use `LanguageModel` for plain text
  generation, schema-validated object generation, and streaming responses.
- **[Defining and using AI tools](./ai-docs/src/71_ai/20_tools.ts)**:
  Define tools with schemas, group them into toolkits, implement handlers,
  and pass them to `LanguageModel.generateText`.
- **[Stateful chat sessions](./ai-docs/src/71_ai/30_chat.ts)**:
  The AI `Chat` module maintains conversation history automatically. Build
  AI agents or chat assistants.

## Building distributed applications with cluster

The cluster modules let you model stateful services as entities and distribute
them across multiple machines.

- **[Defining cluster entities](./ai-docs/src/80_cluster/10_entities.ts)**: Define distributed entity RPCs and run them in a cluster.

## Building user interfaces with `effect/ui`

`effect/ui` is a frontend framework built on Effect. A component is Schemas
for its props, Model, messages and events, plus pure `init`, `update` and
`view` functions. Side effects are Commands, Subscriptions and mounts that
the runtime runs, data comes from queries, and an app is wired together with
Layers. Every `effect/ui` module is marked `@stability unstable`.

- `effect/ui`: components, Commands, queries, routing, validation and shared state.
- `effect/ui/html`: HTML elements, the browser host and router, server rendering.
- `effect/ui/kit`: unstyled, accessible components such as `Dialog` and `Select`.
- `effect/ui/testing` and `effect/ui/html/testing`: `Story`, `Scene` and `Play`.

Effect UI requires `strict` and `exactOptionalPropertyTypes` in
`tsconfig.json`. Without `exactOptionalPropertyTypes`, some component types
are inferred too widely and mounting them fails to type-check.

The examples below share one notes app in `ai-docs/src/90_ui/fixtures`, laid
out as it would be under `src/` in a real app. Read an example, then the
fixtures it imports.

## Effect UI components: the basics

The shape of a component and the conventions every component follows: naming,
Model updates, Commands and view functions.

### Writing a component

A note title editor: Schemas, `init`/`update`/`view`, a `Command.Service`
save and a `BrowserHost` mount.

```ts
import { Note } from "#domain/Note"
import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { Command, Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Notes } from "../fixtures/notes/services/Notes.ts"

// Messages are facts, verb first in the past tense. Events go to the parent.
const NoteTitleMessage = UiSchema.TaggedEnum({
  UpdatedTitle: { title: Schema.String },
  SubmittedTitleForm: {},
  SucceededRenameNote: { note: Note },
  FailedRenameNote: { reason: Schema.String }
})
const NoteTitleEvents = UiSchema.TaggedEnum({ Renamed: { note: Note } })

// I/O goes in a `Command.Service`. `toLayer` captures `Notes`, so the
// component requires only `RenameNote`. The body returns this component's
// messages, typed failure included.
class RenameNote extends Command.Service<RenameNote>()("notes/RenameNote", {
  args: { note: Note },
  success: NoteTitleMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const notes = yield* Notes
    return ({ note }) =>
      notes.save(note).pipe(Effect.match({
        onSuccess: (note) => NoteTitleMessage.SucceededRenameNote({ note }),
        onFailure: ({ reason }) => NoteTitleMessage.FailedRenameNote({ reason })
      }))
  }))
}

export const NoteTitle = Html.component({
  name: "NoteTitle",
  props: Schema.Struct({ note: Note }),
  model: Schema.Struct({ title: Schema.String, error: Schema.NullOr(Schema.String) }),
  message: NoteTitleMessage,
  events: NoteTitleEvents
}).make({
  init: ($) => ({ title: $.props.note.title, error: null }),
  // One pure handler per tag. `.run` issues a Command as data, `.emit`
  // reports to the parent.
  update: {
    UpdatedTitle: ($, { title }) => $.evolve({ title }),
    SubmittedTitleForm: ($) =>
      $.evolve({ error: null })
        .run(RenameNote.make({ note: { ...$.props.note, title: $.model.title } })),
    SucceededRenameNote: ($, { note }) => $.emit(NoteTitleEvents.Renamed({ note })),
    FailedRenameNote: ($, { reason }) => $.evolve({ error: reason })
  },
  view: (h, model) =>
    h.form.on("submit", NoteTitleMessage.SubmittedTitleForm()).children(
      h.input.value(model.title)
        .on("input", ({ value }) => NoteTitleMessage.UpdatedTitle({ title: value })),
      h.button.disabled(h.isRunning(RenameNote)).children("Rename"),
      model.error && h.p.attr("role", "alert").children(model.error)
    )
}).pipe(
  // A component provides its own domain Layers.
  Component.provide(RenameNote.layer.pipe(Layer.provide(Notes.layerHttp)))
)

// The browser entry provides only platform Layers.
BrowserHost.mount(
  NoteTitle,
  { note: { id: "welcome", title: "Welcome", body: "" } },
  document.getElementById("app")!
).pipe(Layer.provide(FetchHttpClient.layer), Layer.launch, Effect.runFork)
```

### More examples

- **[Mounting an app from an entry module](./ai-docs/src/90_ui/01_basics/10_entry-module.ts)**:
  Mount a large component from an entry module that provides only platform
  Layers.
- **[Naming messages, events, Commands and mounts](./ai-docs/src/90_ui/01_basics/20_naming.ts)**: How to name messages, events, Commands, mounts and a component's Schemas.
- **[Updating the Model with evolve](./ai-docs/src/90_ui/01_basics/30_updating-the-model.ts)**:
  `$.evolve` and `UiStruct.evolve` on rows, nested structs, unions and
  nullable fields.
- **[Command results and lifetime](./ai-docs/src/90_ui/01_basics/40_command-results.ts)**:
  Return your own messages from a Command, `Command.match` a shared one, and
  pick which instance issues it.
- **[Tracing a workflow across Commands](./ai-docs/src/90_ui/01_basics/50_tracing-a-workflow.ts)**:
  Continue one trace across several Commands with `Command.SpanContext` and
  `withParentSpan`.
- **[Reusable view functions](./ai-docs/src/90_ui/01_basics/60_view-functions.ts)**: Stateless wrappers such as `Card` and `Field` as plain functions of `h`.

## Composing Effect UI components

A parent declares children in its view, passes them props and maps their
events to its own messages. Each component provides its own Layers with
`Component.provide`.

- **[Children, keys and events](./ai-docs/src/90_ui/02_composition/10_children.ts)**:
  Keyed children, mapping their events and failures, and restarting a child by
  changing its key.
- **[Providing Layers to components](./ai-docs/src/90_ui/02_composition/20_providing-layers.ts)**:
  Commands provided per component, stateful services at the root, and `{
  local: true }`.
- **[Swappable children with Feature.Service](./ai-docs/src/90_ui/02_composition/30_feature-services.ts)**:
  Render a swappable child with `Feature.Service`, implemented differently by
  the app and a story.
- **[Filling a component's slots](./ai-docs/src/90_ui/02_composition/40_slots.ts)**:
  Pass markup and children into a component's named slots, and when to use
  slots over headless.
- **[Keeping children alive with h.keepAlive](./ai-docs/src/90_ui/02_composition/50_keep-alive.ts)**:
  Keep hidden tabs' state with `h.keepAlive`, and end closed ones with a
  predicate.
- **[Splitting a page into its own chunk with Component.lazy](./ai-docs/src/90_ui/02_composition/60_code-splitting.ts)**:
  Load a page from its own chunk with `Component.lazy`, with a fallback and
  preloading.
- **[Organizing an Effect UI app](./ai-docs/src/90_ui/02_composition/70_project-structure.ts)**:
  Folder layout, `#domain` and `#queries` imports, and where Commands and
  Layers live.

## Headless Effect UI components

A headless component owns its Model, `update`, keyboard handling and ARIA but
no markup. It finishes with `parts` instead of `view`, and whoever places it
draws it.

- **[Drawing a headless component](./ai-docs/src/90_ui/03_headless/10_drawing-a-headless-component.ts)**:
  Place a headless `Listbox` with a `view` closure and apply its parts to your
  own markup.
- **[Composing headless components](./ai-docs/src/90_ui/03_headless/20_composing-headless-components.ts)**: Build a headless tag picker on top of the headless `Listbox` with `p.child`.

## Loading data in Effect UI components

A component lists the queries it shows in `queries`, and the runtime fetches
and caches them. Fetched data stays in the query results, never in the Model.

- **[Declaring a component's queries](./ai-docs/src/90_ui/04_data/10_component-queries.ts)**:
  Query entries with args, `queryMany`, debounce, disabling, `waiting` and
  `onChange`.
- **[Following server-pushed data with a stream query](./ai-docs/src/90_ui/04_data/20_stream-queries.ts)**:
  A `Query.StreamService` over server-pushed changes, shared by several
  filtered views.
- **[Writing to rows of a stream query](./ai-docs/src/90_ui/04_data/30_stream-writes.ts)**:
  Optimistic writes to rows of a stream query, a version overlay and queued
  renames.

## Owning and sharing state in Effect UI

Each value has one owner: a caller's prop, a component's Model, a headless
owner of shared state, or an effect Atom.

- **[Who owns the state](./ai-docs/src/90_ui/05_state/10_who-owns-the-state.ts)**:
  Choose between a controlled prop, the Model and an `initial*` seed, and
  which channel carries what.
- **[Resetting a draft when its value changes](./ai-docs/src/90_ui/05_state/20_resetting-a-draft.ts)**:
  Keep a draft beside the value it follows, and react to a prop change, which
  sends no message.
- **[Choosing a popup or modal by who closes it](./ai-docs/src/90_ui/05_state/30_popups-and-modals.ts)**: Choose a popover or dialog mode by who decides when it closes.
- **[Sharing state with descendants](./ai-docs/src/90_ui/05_state/40_shared-state.ts)**:
  Share an owner's state with its descendants with `shares`, `reads` and
  `$.send`.
- **[Nested owners, optional reads and reports](./ai-docs/src/90_ui/05_state/50_nested-owners-and-reports.ts)**:
  Owners that read their own kind, derived shares, optional readers and
  `collects` reports.
- **[Sharing effect Atoms with components](./ai-docs/src/90_ui/05_state/60_sharing-atoms.ts)**:
  Share effect Atoms with components through `UiAtom.share` and
  `UiAtom.family`.
- **[What Back and forward restore](./ai-docs/src/90_ui/05_state/70_history-restore.ts)**:
  Use `restore` to keep secrets and in-flight state out of what Back and
  forward bring back.

## Forms and files in Effect UI

`Validation` derives each field's errors from the form state kept in the
Model. `HtmlFiles` reads and saves files from Commands.

- **[Validating a form](./ai-docs/src/90_ui/06_forms/10_validation.ts)**:
  Field rules, a cross-field rule, the `onBlur` mode and a requirements
  checklist.
- **[Checking a field on the server](./ai-docs/src/90_ui/06_forms/20_async-check.ts)**:
  Check a field on the server with a debounced query, and show a server
  rejection with `reject`.
- **[Secret fields such as passwords](./ai-docs/src/90_ui/06_forms/30_secret-fields.ts)**: Keep passwords as `Schema.Redacted` in the Model, messages and Command args.
- **[Choosing and reading files](./ai-docs/src/90_ui/06_forms/40_choosing-files.ts)**:
  Choose files with an input or a picker shortcut, and read them in a
  cancellable Command.
- **[Downloading a file the app makes](./ai-docs/src/90_ui/06_forms/50_downloading-files.ts)**:
  Download a file the app makes with `HtmlFiles.download`, checked with
  `TestFiles`.

## Browser APIs in Effect UI

Mounts, page-wide keys, canvas, SVG and web components. Each runs through the
runtime, so `view` stays pure and tests need no DOM.

- **[Attaching a third-party widget with a mount](./ai-docs/src/90_ui/07_browser/10_mounts.ts)**:
  Hand an element to an editor library with `Mount.makeStream`, and test it in
  a Scene.
- **[Keyboard shortcuts on the whole page](./ai-docs/src/90_ui/07_browser/20_document-events.ts)**:
  Page-wide keyboard shortcuts with `HtmlSubscription.keySequences`, gated on
  the Model.
- **[Drawing on a canvas](./ai-docs/src/90_ui/07_browser/30_canvas.ts)**:
  Draw the Model with `Canvas.view`, handle pointer drags and animate with
  `onAnimationFrame`.
- **[Icons and charts with SVG](./ai-docs/src/90_ui/07_browser/40_svg.ts)**: SVG builders on `h` for an icon and a labelled progress ring.
- **[Using web components from other libraries](./ai-docs/src/90_ui/07_browser/50_custom-elements.ts)**:
  Use a third-party web component with typed properties and events via
  `Html.customElement`.
- **[Publishing a component as a web component](./ai-docs/src/90_ui/07_browser/60_publishing-web-components.ts)**: Publish a component as a web component with `BrowserHost.defineElement`.

## Routing in Effect UI apps

A `Route.union` parses and prints typed URLs, the root keeps the current route
in its Model, and each page sets its part of the document head.

- **[Mounting a routed app](./ai-docs/src/90_ui/08_routing/10_routing.ts)**:
  Typed routes, per-page head, and search state in the URL with
  `Router.patchSearch`.
- **[Animating navigation with view transitions](./ai-docs/src/90_ui/08_routing/20_view-transitions.ts)**: Slide pages in the direction of navigation with `$.viewTransition`.

## Server rendering Effect UI apps

The same components render on the server and hydrate in the browser, adopting
the server's DOM, Models and query results. For Vite setup and
`ssr.noExternal`, see the `effect/ui/html/HtmlServerVite` module docs.

- **[Rendering pages on the server](./ai-docs/src/90_ui/09_server/10_server-rendering.ts)**: Serve pages with `layerHttp` next to a JSON API on one `HttpRouter`.
- **[Hydrating server-rendered pages](./ai-docs/src/90_ui/09_server/20_hydration.ts)**: Hydrate server-rendered pages in the browser with `HtmlHydrate.hydrate`.
- **[Markdown pages with component islands](./ai-docs/src/90_ui/09_server/30_markdown.ts)**:
  Render Markdown compiled by the `MarkdownVite` plugin, with components as
  islands.

## Testing Effect UI components

A `Story` drives `update` with messages, a `Scene` drives the rendered view,
and a `Play` mounts the tree on `TestHost`. Write mostly Stories and Scenes,
and a few Plays.

- **[Testing update with a Story](./ai-docs/src/90_ui/10_testing/10_story.ts)**:
  Drive `update` with messages and resolve Commands by hand, with no runtime
  or view.
- **[Exploring every order of messages and results](./ai-docs/src/90_ui/10_testing/20_story-explore.ts)**:
  Check an invariant across every order of messages and results with
  `Story.explore`.
- **[Testing what a user sees with an HtmlScene](./ai-docs/src/90_ui/10_testing/30_scene.ts)**: Type, click and press keys through the real view and query elements by role.
- **[Scenes of parents: query results, children and slots](./ai-docs/src/90_ui/10_testing/40_scene-parent.ts)**: Scenes of parents: `loaded` query results, `childEmit` and slot content.
- **[Testing a Command against a fake service](./ai-docs/src/90_ui/10_testing/50_command.ts)**: Run a `Command.Service` body through its Layer over an in-memory service.
- **[Running a component for real with an HtmlPlay](./ai-docs/src/90_ui/10_testing/60_play.ts)**:
  Mount on `TestHost` with real Commands over test Layers, and move time with
  `TestClock`.
- **[Testing a headless component and its wrapper](./ai-docs/src/90_ui/10_testing/70_headless.ts)**: Test parts with `Story.parts`, and a headless component's wrapper in a Play.
- **[Naming component states with Case](./ai-docs/src/90_ui/10_testing/80_case.ts)**: Name component states once with `Case`, for Plays and the browser workbench.
- **[Testing the whole app: a Play and server rendering](./ai-docs/src/90_ui/10_testing/90_app.ts)**:
  Test the whole app with `Router.memory` and a fake HTTP client, and
  hydration with `ssr`.
- **[Reading a Play's message log and replaying it](./ai-docs/src/90_ui/10_testing/95_timeline.ts)**:
  Read a Play's timeline, check every render timing, and replay with
  `Story.fromLog`.

## Using the Effect UI kit

`effect/ui/kit` has unstyled, accessible components such as `Dialog`, `Select`
and `Field`. You draw each element with your own `h` builders and style it
with classes and data attributes. Each module's JSDoc lists its parts, data
attributes and keys.

- **[Building a dialog from kit parts](./ai-docs/src/90_ui/11_kit/10_dialog-form.ts)**:
  A rename dialog from `Dialog`, `Form`, `Field`, `Input` and `Button`, with
  refused close requests.
- **[Styling the kit once in app view functions](./ai-docs/src/90_ui/11_kit/20_styled-wrappers.ts)**: Style kit components once in the app's own view functions and components.
- **[Showing toasts from components and services](./ai-docs/src/90_ui/11_kit/30_toasts.ts)**:
  Draw `ToastProvider` in the app shell and post toasts from components and
  services.

## Other Effect UI hosts and devtools

The browser host ships in `effect`. Terminal, native and devtools support are
separate packages, and one component's logic can run on several hosts.

- `@effect/ui-opentui`: terminal apps on OpenTUI (`packages/ui/opentui/README.md`).
- `@effect/ui-native`: React Native apps through Fabric, without React (`packages/ui/native/README.md`).
- `@effect/ui-devtools`: an in-page inspector and MCP server for an app's message log (`packages/ui/devtools/README.md`). Unrelated to the `effect/devtools` module.

- **[Sharing a component across hosts](./ai-docs/src/90_ui/12_hosts/10_sharing-logic.ts)**:
  Write logic once with `.logic(...)` and finish it with `Html.component` and
  `OpenTui.component`.