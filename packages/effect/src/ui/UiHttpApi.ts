/**
 * Queries and Commands defined from an `HttpApi` endpoint.
 *
 * **Details**
 *
 * `QueryService` and `CommandService` derive args, success and error schemas
 * from an endpoint, and `InfiniteService` the page and error schemas of a list
 * that loads more. Their generated `layer` calls the supplied client service.
 * Transport and decode failures become `HttpApiClientError` values before
 * reaching the query or Command, exposing only the failure kind and optional
 * HTTP status. Declared endpoint and middleware errors pass through unchanged;
 * their schemas must be safe to expose in a server-rendered page.
 *
 * **Example** (A query and a Command from one API)
 *
 * ```ts
 * import { Context, Layer, Schema } from "effect"
 * import { HttpApi, HttpApiClient, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
 * import { UiHttpApi } from "effect/ui"
 *
 * class TodoNotFound extends Schema.TaggedError<TodoNotFound>()("TodoNotFound", {}, { httpApiStatus: 404 }) {}
 * const Todo = Schema.Struct({ id: Schema.Int, title: Schema.String })
 *
 * const Api = HttpApi.make("Api").add(
 *   HttpApiGroup.make("todos").add(
 *     HttpApiEndpoint.get("get", "/todos/:id", {
 *       params: { id: Schema.NumberFromString },
 *       success: Todo,
 *       error: TodoNotFound
 *     }),
 *     HttpApiEndpoint.post("create", "/todos", {
 *       payload: Schema.Struct({ title: Schema.String }),
 *       success: Todo
 *     })
 *   )
 * )
 *
 * class TodosClient extends Context.Service<TodosClient, HttpApiClient.ForApi<typeof Api>>()("app/TodosClient") {
 *   static readonly layer = Layer.effect(TodosClient, HttpApiClient.make(Api, { baseUrl: "/api" }))
 * }
 *
 * class GetTodo extends UiHttpApi.QueryService<GetTodo>()("todos/GetTodo", {
 *   api: Api,
 *   client: TodosClient,
 *   group: "todos",
 *   endpoint: "get",
 *   staleTime: "1 minute"
 * }) {}
 *
 * class CreateTodo extends UiHttpApi.CommandService<CreateTodo>()("todos/CreateTodo", {
 *   api: Api,
 *   client: TodosClient,
 *   group: "todos",
 *   endpoint: "create",
 *   invalidates: () => [GetTodo]
 * }) {}
 *
 * // Fails with TodoNotFound | HttpApiClientError
 * const todo = GetTodo.get({ params: { id: 1 } })
 * const create = CreateTodo.make({ payload: { title: "Buy milk" } })
 * // Provide GetTodo.layer and CreateTodo.layer, which require TodosClient
 * ```
 *
 * @stability experimental
 * @since 4.2.1
 */
import type { Brand } from "../Brand.ts"
import * as Context from "../Context.ts"
import type * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import type * as HttpApi from "../http-api/HttpApi.ts"
import type * as HttpApiClient from "../http-api/HttpApiClient.ts"
import * as HttpApiClientError from "../http-api/HttpApiClientError.ts"
import * as HttpApiEndpoint from "../http-api/HttpApiEndpoint.ts"
import type * as HttpApiGroup from "../http-api/HttpApiGroup.ts"
import type * as HttpApiMiddleware from "../http-api/HttpApiMiddleware.ts"
import * as HttpApiSchema from "../http-api/HttpApiSchema.ts"
import type * as Layer from "../Layer.ts"
import type * as Option from "../Option.ts"
import type * as Reactivity from "../reactivity/Reactivity.ts"
import * as Schema from "../Schema.ts"
import * as Command from "./Command.ts"
import type { Given } from "./internal/given.ts"
import * as Query from "./Query.ts"
import type * as QueryRecord from "./QueryRecord.ts"

/**
 * Selects an endpoint by its group and endpoint names.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Endpoint<Groups extends HttpApiGroup.Constraint, G extends string, E extends string> = Extract<
  HttpApiEndpoint.WithIdentifier<HttpApiGroup.EndpointsWithIdentifier<Groups, G>, E>,
  HttpApiEndpoint.ConstraintRequest
>

type Unsupported =
  | HttpApiSchema.StreamSchema
  | HttpApiSchema.Upgrade<any>
  | HttpApiSchema.WithHeaders<any, any>

/**
 * Names the endpoints whose success and error schemas contain no streams,
 * upgrades or `WithHeaders` responses.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Supported<Groups extends HttpApiGroup.Constraint, G extends string> =
  HttpApiGroup.EndpointsWithIdentifier<Groups, G> extends infer Ep ?
    Ep extends HttpApiEndpoint.ConstraintRequest ?
      [Extract<Ep["~Success"] | Ep["~Error"], Unsupported>] extends [never] ? Ep["identifier"] : never
    : never
    : never

/**
 * Schema fields for the endpoint's declared `params`, `query`, `payload`
 * and `headers`, using the decoded types accepted by its client method.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type ArgsFields<Ep extends HttpApiEndpoint.ConstraintRequest> = {
  readonly [K in keyof Slots as [Ep[Slots[K]]["Type"]] extends [never] ? never : K]: Schema.Codec<Ep[Slots[K]]["Type"]>
}

interface Slots {
  readonly params: "~Params"
  readonly query: "~Query"
  readonly payload: "~Payload"
  readonly headers: "~Headers"
}

/**
 * The decoded success of an endpoint.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Success<Ep extends HttpApiEndpoint.ConstraintRequest> = Ep["~Success"]["Type"]

/**
 * What an endpoint's query or Command fails with: its declared errors, its
 * middleware's errors, and `HttpApiClientError`.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Error<Ep extends HttpApiEndpoint.ConstraintRequest> =
  | HttpApiEndpoint.Errors<Ep>
  | HttpApiClientError.HttpApiClientError

/**
 * The client request returned by a custom `request` function.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Request<Ep extends HttpApiEndpoint.ConstraintRequest> = HttpApiEndpoint.ClientRequest<
  Ep["~Params"],
  Ep["~Query"],
  Ep["~Payload"],
  Ep["~Headers"],
  "decoded-only"
>

/** A multipart or streaming payload has no decoded form an args Schema can hold. */
type Derivable<Ep extends HttpApiEndpoint.ConstraintRequest> = [
  | Extract<Ep["~Payload"], HttpApiSchema.StreamUint8Array | HttpApiSchema.StreamNdjson<any>>
  | Extract<Ep["~Payload"]["Type"], Brand<HttpApiSchema.MultipartTypeId> | Brand<HttpApiSchema.MultipartStreamTypeId>>
] extends [never] ? true
  : false

/** The services the client method needs, captured by the Layer. */
type Services<Ep extends HttpApiEndpoint.ConstraintRequest> =
  | HttpApiEndpoint.ClientServices<Ep>
  | HttpApiEndpoint.ErrorServicesDecode<Ep>

/** `args` with `request` replace the derived args, and an unrepresentable payload needs them. */
type ArgsGiven<Ep extends HttpApiEndpoint.ConstraintRequest, Args> = [Args] extends [never]
  ? Derivable<Ep> extends true ? {} : { readonly args: {}; readonly request: (args: never) => unknown }
  : { readonly request: (args: never) => unknown }

type ClientErrorGiven<Ep extends HttpApiEndpoint.ConstraintRequest, CE extends Schema.Top> =
  [HttpApiMiddleware.ClientError<Ep["~Middleware"]>] extends [never] ? {}
    : [HttpApiMiddleware.ClientError<Ep["~Middleware"]>] extends [CE["Type"]] ? { readonly clientError: CE }
    : { readonly clientError: Schema.Codec<HttpApiMiddleware.ClientError<Ep["~Middleware"]>, unknown> & Unsatisfiable }

interface Unsatisfiable {
  readonly "~clientError must cover the middleware's client error": unique symbol
}

/**
 * Identifies the API endpoint and the service holding its client.
 *
 * **Details**
 *
 * `group` and `endpoint` select the endpoint, including for top-level groups.
 * `client` supplies the configured `HttpApiClient`, including its base URL,
 * transforms and middleware.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Target<ApiId extends string, Groups extends HttpApiGroup.Constraint, G, E, ClientId> {
  readonly api: HttpApi.HttpApi<ApiId, Groups>
  readonly client: Context.Key<ClientId, HttpApiClient.Client<Groups>>
  readonly group: G
  readonly endpoint: E
}

interface Resolved {
  readonly endpoint: HttpApiEndpoint.Top
  readonly method: (client: any) => (request: unknown) => Effect.Effect<unknown, unknown, unknown>
  readonly success: Schema.Top
  readonly error: ReadonlyArray<Schema.Top>
}

const fail = (message: string): never => {
  throw new globalThis.Error(`UiHttpApi: ${message}`)
}

const resolve = (api: HttpApi.Top, group: string, endpoint: string): Resolved => {
  const g = Object.hasOwn(api.groups, group) ? api.groups[group] : fail(`${api.identifier} has no group "${group}"`)
  const ep = Object.hasOwn(g.endpoints, endpoint)
    ? g.endpoints[endpoint]
    : fail(`group "${group}" has no endpoint "${endpoint}"`)
  const success = HttpApiEndpoint.getSuccessSchemas(ep)
  const error = HttpApiEndpoint.getErrorSchemas(ep)
  const unsupported = (schema: Schema.Top) =>
    HttpApiSchema.isStreamSchema(schema) || HttpApiSchema.isUpgrade(schema) || HttpApiSchema.isWithHeaders(schema)
  if (success.some(unsupported) || error.some(unsupported)) {
    fail(`${group}.${endpoint} has a streaming, Upgrade or WithHeaders response, which a query or Command can't hold`)
  }
  return {
    endpoint: ep,
    method: (client) => (g.topLevel ? client : client[group])[endpoint],
    // Preserve decoded values: distinct errors can share an HTTP encoding, such as an empty body.
    success: Schema.toType(Schema.Union(success)),
    error: error.map(Schema.toType)
  }
}

const argsOf = (endpoint: HttpApiEndpoint.Top): Schema.Struct<Schema.Struct.Fields> => {
  const fields: Record<string, Schema.Top> = {}
  if (endpoint.params) fields.params = Schema.toType(endpoint.params)
  if (endpoint.query) fields.query = Schema.toType(endpoint.query)
  if (endpoint.payload.size > 0) {
    for (const { encoding } of endpoint.payload.values()) {
      if (encoding._tag === "Stream" || encoding._tag === "Multipart") {
        fail(`${endpoint.identifier} has a multipart or streaming payload: pass args and request`)
      }
    }
    fields.payload = Schema.toType(Schema.Union(HttpApiEndpoint.getPayloadSchemas(endpoint)))
  }
  if (endpoint.headers) fields.headers = Schema.toType(endpoint.headers)
  return Schema.Struct(fields)
}

const errorOf = (resolved: Resolved, clientError: Schema.Top | undefined): Schema.Top =>
  // Give the tagged class precedence over broad schemas that would decode it as a plain object.
  Schema.Union([
    HttpApiClientError.HttpApiClientError,
    ...resolved.error,
    ...(clientError === undefined ? [] : [Schema.toType(clientError)])
  ])

const make = (service: (name: string, options: any) => any, name: string, options: any, isCommand: boolean) => {
  const { api, client, clientError, endpoint, group, request, runGroup, ...rest } = options
  const resolved = resolve(api, group, endpoint)
  if (rest.args !== undefined && typeof request !== "function") {
    fail(`${endpoint} has args without a request function`)
  }
  const Base = service(name, {
    ...rest,
    group: runGroup,
    // The layer returns an Effect, even if a reused options object sets `stream`.
    stream: false,
    args: rest.args ?? argsOf(resolved.endpoint),
    success: resolved.success,
    error: errorOf(resolved, clientError)
  })
  return Object.assign(Base, {
    layer: Base.toLayer(Effect.map(Effect.context<any>(), (context) => {
      const method = resolved.method(Context.get(context, client))
      // Commands need the layer's services at execution time; issuing-fiber services take precedence.
      // Query.toLayer already supplies its fetch context.
      const provide = (current: Context.Context<never>) => Context.merge(context, current)
      // Only an infinite query passes a cursor.
      return (args: object, cursor?: unknown) => {
        // Other response modes would bypass the success and error schemas.
        const effect = method({
          ...(request === undefined ? args : request(args, cursor)),
          responseMode: "decoded-only"
        })
        return HttpApiClientError.wrap(isCommand ? Effect.updateContext(effect, provide) : effect)
      }
    }))
  })
}

/**
 * Derives args, success and error schemas for a hand-written query or Command.
 * Supply `api`, `group` and `endpoint`.
 *
 * **Details**
 *
 * `args` contains the endpoint's declared `params`, `query`, `payload` and
 * `headers`. `error` combines `HttpApiClientError`, endpoint and middleware
 * errors, and the supplied `clientError` schema. Middleware with client errors
 * requires a `clientError` schema covering those errors.
 *
 * The schemas describe decoded values, not the HTTP wire format. Use
 * `Schema.toCodecJson` to derive JSON codecs. Wrap the client call with
 * `HttpApiClientError.wrap` to match the error schema.
 *
 * **Gotchas**
 *
 * Throws when the group or endpoint doesn't exist, when the endpoint has a
 * streaming, `Upgrade` or `WithHeaders` response, or a multipart or
 * streaming payload.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const schemas = <
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  const G extends HttpApiGroup.Identifier<Groups>,
  const E extends Supported<Groups, G>,
  CE extends Schema.Top = Schema.Never
>(
  options:
    & {
      readonly api: HttpApi.HttpApi<ApiId, Groups>
      readonly group: G
      readonly endpoint: E
      readonly clientError?: CE | undefined
    }
    & NoInfer<ClientErrorGiven<Endpoint<Groups, G, E>, CE>>
): {
  readonly args: Schema.Struct<ArgsFields<Endpoint<Groups, G, E>>>
  readonly success: Schema.Codec<Success<Endpoint<Groups, G, E>>>
  readonly error: Schema.Codec<Error<Endpoint<Groups, G, E>> | CE["Type"]>
} => {
  const resolved = resolve(options.api as any, options.group, options.endpoint)
  return {
    args: argsOf(resolved.endpoint) as any,
    success: resolved.success as any,
    error: errorOf(resolved, options.clientError) as any
  }
}

/**
 * Defines a query service class from an `HttpApi` endpoint, with a `layer`
 * that calls it through the client service.
 *
 * **Details**
 *
 * The class extends `Query.Service`. By default, args contain the endpoint's
 * declared `params`, `query`, `payload` and `headers` as decoded values.
 * Supply `args` and a `request` function to map custom args to a client request.
 * Both are required for multipart or streaming payloads.
 *
 * Success and error schemas are derived as in `schemas`. Supply `clientError`
 * when the endpoint's middleware declares client errors.
 * Transport and decode failures become `HttpApiClientError` before storage.
 *
 * The static `layer` requires the client service and any services needed by
 * the client call or error decoding. Use `toLayer` to supply a test handler.
 * Cache and reactivity options follow `Query.Service`.
 *
 * **Gotchas**
 *
 * - The definition throws when the group or endpoint doesn't exist, when the
 *   endpoint has a streaming, `Upgrade` or `WithHeaders` response, and when
 *   it has a multipart or streaming payload without `args` and `request`,
 *   or `args` without `request`.
 * - Headers are args, so they're part of the entry's key, which a server
 *   render writes into the page. Declare a secret header with
 *   `Schema.Redacted`, which keeps the query out of the page, or set it with a
 *   client transform.
 *
 * **Example** (Args in the page's terms)
 *
 * ```ts
 * import { Context, Schema } from "effect"
 * import { HttpApi, HttpApiClient, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
 * import { UiHttpApi } from "effect/ui"
 *
 * const Api = HttpApi.make("Api").add(
 *   HttpApiGroup.make("todos").add(
 *     HttpApiEndpoint.get("get", "/todos/:id", {
 *       params: { id: Schema.NumberFromString },
 *       success: Schema.Struct({ title: Schema.String })
 *     })
 *   )
 * )
 *
 * class TodosClient extends Context.Service<TodosClient, HttpApiClient.ForApi<typeof Api>>()("app/TodosClient") {}
 *
 * class GetTodo extends UiHttpApi.QueryService<GetTodo>()("todos/GetTodo", {
 *   api: Api,
 *   client: TodosClient,
 *   group: "todos",
 *   endpoint: "get",
 *   args: { id: Schema.Number },
 *   request: ({ id }) => ({ params: { id } }),
 *   staleTime: "1 minute"
 * }) {}
 *
 * const todo = GetTodo.get({ id: 1 })
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const QueryService = <Self>() =>
<
  const Name extends string,
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  const G extends HttpApiGroup.Identifier<Groups>,
  const E extends Supported<Groups, G>,
  ClientId,
  const Args extends Query.Service.NoServices | { readonly [x: string]: Query.Service.NoServices } = never,
  CE extends Query.Service.NoServices = Schema.Never
>(
  name: Name,
  options:
    & Target<ApiId, Groups, G, E, ClientId>
    & Query.HostRefetchOptions
    & {
      readonly args?: Args | undefined
      readonly request?:
        | ((args: QueryArgs<Endpoint<Groups, G, E>, Args>["Type"]) => Request<Endpoint<Groups, G, E>>)
        | undefined
      readonly clientError?: CE | undefined
      readonly sharing?:
        | QueryRecord.Sharing<
          NoInfer<QueryArgs<Endpoint<Groups, G, E>, Args>["Type"]>,
          NoInfer<Success<Endpoint<Groups, G, E>>>
        >
        | undefined
      readonly staleTime: Query.StaleTime<
        QueryArgs<Endpoint<Groups, G, E>, Args>["Type"],
        Success<Endpoint<Groups, G, E>>,
        Error<Endpoint<Groups, G, E>> | CE["Type"]
      >
      readonly idleTimeToLive?: Duration.Input | undefined
      readonly refetchInterval?:
        | Query.RefetchInterval<
          QueryArgs<Endpoint<Groups, G, E>, Args>["Type"],
          Success<Endpoint<Groups, G, E>>,
          Error<Endpoint<Groups, G, E>> | CE["Type"]
        >
        | undefined
      readonly clearOnInvalidate?: boolean | undefined
      readonly refetchOnInvalidate?: boolean | undefined
      readonly tags?: ReadonlyArray<Query.Tag> | undefined
      readonly persist?: boolean | undefined
      readonly reactivityKeys?:
        | ((args: QueryArgs<Endpoint<Groups, G, E>, Args>["Type"]) => Reactivity.KeysInput)
        | undefined
    }
    & NoInfer<ArgsGiven<Endpoint<Groups, G, E>, Args> & ClientErrorGiven<Endpoint<Groups, G, E>, CE>>
):
  & Query.Service<
    Self,
    Name,
    QueryArgs<Endpoint<Groups, G, E>, Args>,
    Schema.Codec<Success<Endpoint<Groups, G, E>>>,
    Schema.Codec<Error<Endpoint<Groups, G, E>> | CE["Type"]>
  >
  & { readonly layer: Layer.Layer<Self, never, ClientId | Services<Endpoint<Groups, G, E>>> } =>
  make(Query.Service<any>(), name, options, false)

/**
 * Defines an infinite query service class from an `HttpApi` endpoint that
 * returns one page, with a `layer` that calls it through the client service.
 *
 * **When to use**
 *
 * Use when each page an endpoint returns appends to what the screen shows,
 * such as an infinite feed or a "load more" button.
 *
 * **Details**
 *
 * The class extends `Query.InfiniteService`, with the endpoint's decoded
 * success as the page. `request` maps the args and the cursor of the page to
 * load, `None` for the first, to the client request. It's always required,
 * since only the app knows which field holds the cursor. `args` defaults to
 * none and is never derived: the endpoint's own fields include the cursor,
 * which must stay out of the entry's key.
 *
 * Errors, `clientError` and the layer's requirements follow `QueryService`.
 * The other options are those of `Query.InfiniteService`.
 *
 * **Gotchas**
 *
 * - Write `items` before `key`. TypeScript infers the item type from the
 *   first of the two it reads, so with `key` first an item is `unknown`.
 * - The definition throws when the group or endpoint doesn't exist, when the
 *   endpoint has a streaming, `Upgrade` or `WithHeaders` response, and when
 *   `request` is missing.
 *
 * **Example** (A list that loads more)
 *
 * ```ts
 * import { Context, Option, Schema } from "effect"
 * import { HttpApi, HttpApiClient, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
 * import { UiHttpApi } from "effect/ui"
 *
 * const Api = HttpApi.make("Api").add(
 *   HttpApiGroup.make("todos").add(
 *     HttpApiEndpoint.get("list", "/lists/:list/todos", {
 *       params: { list: Schema.String },
 *       query: { after: Schema.optional(Schema.String) },
 *       success: Schema.Struct({
 *         todos: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
 *         next: Schema.optional(Schema.String)
 *       })
 *     })
 *   )
 * )
 *
 * class TodosClient extends Context.Service<TodosClient, HttpApiClient.ForApi<typeof Api>>()("app/TodosClient") {}
 *
 * class ListTodos extends UiHttpApi.InfiniteService<ListTodos>()("todos/ListTodos", {
 *   api: Api,
 *   client: TodosClient,
 *   group: "todos",
 *   endpoint: "list",
 *   args: { list: Schema.String },
 *   cursor: Schema.String,
 *   request: ({ list }, cursor) => ({
 *     params: { list },
 *     query: { after: Option.getOrUndefined(cursor) }
 *   }),
 *   items: (page) => page.todos,
 *   key: (todo) => todo.id,
 *   next: (lastPage) => Option.fromUndefinedOr(lastPage.next),
 *   staleTime: "1 minute"
 * }) {}
 *
 * const firstPage = ListTodos.get({ list: "inbox" })
 * const nextPage = ListTodos.loadMore({ list: "inbox" })
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.3
 */
export const InfiniteService = <Self>() =>
<
  const Name extends string,
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  const G extends HttpApiGroup.Identifier<Groups>,
  const E extends Supported<Groups, G>,
  ClientId,
  const Args extends Query.Service.NoServices | { readonly [x: string]: Query.Service.NoServices } = {},
  Item = unknown,
  Cursor extends Query.Service.NoServices = never,
  CE extends Query.Service.NoServices = Schema.Never
>(
  name: Name,
  options:
    & Target<ApiId, Groups, G, E, ClientId>
    & Query.InfiniteOptions<
      Query.Service.ArgsSchema<Args>["Type"],
      Success<Endpoint<Groups, G, E>>,
      Item,
      Cursor["Type"],
      Error<Endpoint<Groups, G, E>> | CE["Type"]
    >
    & {
      readonly args?: Args | undefined
      readonly cursor: Cursor
      readonly request: (
        args: Query.Service.ArgsSchema<Args>["Type"],
        cursor: Option.Option<Cursor["Type"]>
      ) => Request<Endpoint<Groups, G, E>>
      readonly clientError?: CE | undefined
    }
    & NoInfer<Given<"args", Args, {}> & ClientErrorGiven<Endpoint<Groups, G, E>, CE>>
):
  & Query.InfiniteService<
    Self,
    Name,
    Query.Service.ArgsSchema<Args>,
    Schema.Codec<Success<Endpoint<Groups, G, E>>>,
    Item,
    Cursor,
    Schema.Codec<Error<Endpoint<Groups, G, E>> | CE["Type"]>
  >
  & { readonly layer: Layer.Layer<Self, never, ClientId | Services<Endpoint<Groups, G, E>>> } =>
  make(
    (name, options) => Query.InfiniteService<any>()(name, { ...options, page: options.success }),
    name,
    { ...options, args: options.args ?? {} },
    false
  )

type QueryArgs<
  Ep extends HttpApiEndpoint.ConstraintRequest,
  Args extends Query.Service.NoServices | Schema.Struct.Fields
> = [Args] extends [never] ? Schema.Struct<ArgsFields<Ep>> : Query.Service.ArgsSchema<Args>

/**
 * Defines a Command service class from an `HttpApi` endpoint, with a
 * `layer` that calls it through the client service.
 *
 * **Details**
 *
 * The class extends `Command.Service` and returns the endpoint's decoded
 * success value. Args, error handling, layer requirements and definition-time
 * errors follow `QueryService`.
 *
 * `invalidates`, `optimistic`, `writes` and `mode` follow `Command.Service`.
 * `runGroup` selects the args fields used to group runs, corresponding to
 * `Command.Service`'s `group` option; `group` here names the API group.
 *
 * Since the error type includes `HttpApiClientError`, `make` returns an
 * `Unmatched` Command. Handle success and failure with `Command.match`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const CommandService = <Self>() =>
<
  const Key extends string,
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  const G extends HttpApiGroup.Identifier<Groups>,
  const E extends Supported<Groups, G>,
  ClientId,
  const In extends Command.ArgsInput = never,
  CE extends Schema.Top = Schema.Never,
  const GroupBy extends Command.GroupField<CommandIn<Endpoint<Groups, G, E>, In>> = never
>(
  key: Key,
  options:
    & Target<ApiId, Groups, G, E, ClientId>
    & {
      readonly args?: In | undefined
      readonly request?:
        | ((args: Command.ArgsOf<CommandIn<Endpoint<Groups, G, E>, In>>) => Request<Endpoint<Groups, G, E>>)
        | undefined
      readonly clientError?: CE | undefined
      readonly mode?: Command.Mode | undefined
      readonly runGroup?: ReadonlyArray<GroupBy> | undefined
      readonly invalidates?:
        | ((args: Command.ArgsOf<CommandIn<Endpoint<Groups, G, E>, In>>) => ReadonlyArray<Query.Target>)
        | undefined
      readonly optimistic?:
        | ((args: Command.ArgsOf<CommandIn<Endpoint<Groups, G, E>, In>>) => ReadonlyArray<Query.Patch>)
        | undefined
      readonly writes?:
        | ((
          success: Success<Endpoint<Groups, G, E>>,
          args: Command.ArgsOf<CommandIn<Endpoint<Groups, G, E>, In>>
        ) => ReadonlyArray<Query.Write>)
        | undefined
    }
    & NoInfer<ArgsGiven<Endpoint<Groups, G, E>, In> & ClientErrorGiven<Endpoint<Groups, G, E>, CE>>
):
  & Command.Service<
    Self,
    Key,
    Command.ArgsOf<CommandIn<Endpoint<Groups, G, E>, In>>,
    Schema.Codec<Success<Endpoint<Groups, G, E>>>,
    false,
    Schema.Codec<Error<Endpoint<Groups, G, E>> | CE["Type"]>,
    GroupBy
  >
  & { readonly layer: Layer.Layer<Self, never, ClientId | Services<Endpoint<Groups, G, E>>> } =>
  make(Command.Service<any>(), key, options, true)

type CommandIn<Ep extends HttpApiEndpoint.ConstraintRequest, In> = [In] extends [never] ? Schema.Struct<ArgsFields<Ep>>
  : In
