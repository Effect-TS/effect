/**
 * Queries and Commands defined from an `HttpApi` endpoint.
 *
 * `QueryService` and `CommandService` take an API, a client service, and a
 * group and endpoint name. They derive the args, success and error schemas
 * from the endpoint and come with a `layer` that calls the client. A
 * transport or decode failure reaches the query or Command as
 * `HttpApiClientError`, which holds only the failure's kind and the
 * response status, so a server render never writes a host, URL or response
 * body into the page, and the browser decodes the same value the server held.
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
import type * as Reactivity from "../reactivity/Reactivity.ts"
import * as Schema from "../Schema.ts"
import * as Command from "./Command.ts"
import * as Query from "./Query.ts"

/**
 * The endpoint of an API's groups with the given group and endpoint names.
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
 * The names of a group's endpoints whose success and errors a query or
 * Command can hold: not streamed, not an upgrade and not `WithHeaders`.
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
 * The fields of the args an endpoint's query or Command derives:
 * `params`, `query`, `payload` and `headers`, whichever it declares, each
 * holding the decoded value its client method takes.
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
 * The derived args of an endpoint's query or Command.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Args<Ep extends HttpApiEndpoint.ConstraintRequest> = Schema.Struct<ArgsFields<Ep>>["Type"]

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
  | Ep["~Error"]["Type"]
  | HttpApiMiddleware.Error<Ep["~Middleware"]>
  | HttpApiClientError.HttpApiClientError

/**
 * The request an endpoint's client method takes, which `request` returns.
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
  | HttpApiMiddleware.ErrorServicesDecode<Ep["~Middleware"]>

/** `args` with `request` replace the derived args, and an unrepresentable payload needs them. */
type ArgsGiven<Ep extends HttpApiEndpoint.ConstraintRequest, Args> = [Args] extends [never]
  ? Derivable<Ep> extends true ? {} : { readonly args: {}; readonly request: (args: never) => unknown }
  : { readonly request: (args: never) => unknown }

/** A client error from middleware needs a Schema that covers it. */
type ClientErrorGiven<Ep extends HttpApiEndpoint.ConstraintRequest, CE extends Schema.Top> =
  [HttpApiMiddleware.ClientError<Ep["~Middleware"]>] extends [never] ? {}
    : [HttpApiMiddleware.ClientError<Ep["~Middleware"]>] extends [CE["Type"]] ? { readonly clientError: CE }
    : { readonly clientError: Schema.Codec<HttpApiMiddleware.ClientError<Ep["~Middleware"]>, unknown> & Unsatisfiable }

interface Unsatisfiable {
  readonly "~clientError must cover the middleware's client error": unique symbol
}

/**
 * The options every endpoint-derived query or Command takes.
 *
 * **Details**
 *
 * - `api` is the `HttpApi` the endpoint belongs to, which the schemas come
 *   from.
 * - `client` is the service holding the API's client, such as a
 *   `Context.Service` built with `HttpApiClient.make`. Its base URL, client
 *   transforms and middleware stay where they're configured.
 * - `group` and `endpoint` name the endpoint. A top-level group's endpoint
 *   is named the same way.
 * - `args` with `request` replace the derived args: `args` declares the args
 *   Schema and `request` maps args to the client method's request. An endpoint
 *   with a multipart or streaming payload needs them.
 * - `clientError` is a Schema for the client errors of an endpoint's
 *   middleware, which the types require when it has any.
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

const resolve = (api: HttpApi.Top, group: string, endpoint: string): Resolved => {
  const g = Object.hasOwn(api.groups, group) ? api.groups[group] : undefined
  if (g === undefined) throw new globalThis.Error(`UiHttpApi: ${api.identifier} has no group "${group}"`)
  const ep = Object.hasOwn(g.endpoints, endpoint) ? g.endpoints[endpoint] : undefined
  if (ep === undefined) throw new globalThis.Error(`UiHttpApi: group "${group}" has no endpoint "${endpoint}"`)
  const name = `${group}.${endpoint}`
  const success = HttpApiEndpoint.getSuccessSchemas(ep)
  const error = HttpApiEndpoint.getErrorSchemas(ep)
  for (const schema of [...success, ...error]) {
    if (
      HttpApiSchema.isStreamSchema(schema) || HttpApiSchema.isUpgrade(schema) || HttpApiSchema.isWithHeaders(schema)
    ) {
      throw new globalThis.Error(
        `UiHttpApi: ${name} has a streaming, Upgrade or WithHeaders response, which a query or Command can't hold`
      )
    }
  }
  return {
    endpoint: ep,
    method: (client) => (g.topLevel ? client : client[group])[endpoint],
    // The type side: an endpoint's response codecs can't tell apart errors that encode alike, such as two empty bodies.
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
        throw new globalThis.Error(
          `UiHttpApi: ${endpoint.identifier} has a multipart or streaming payload: pass args and request`
        )
      }
    }
    fields.payload = Schema.toType(Schema.Union(HttpApiEndpoint.getPayloadSchemas(endpoint)))
  }
  if (endpoint.headers) fields.headers = Schema.toType(endpoint.headers)
  return Schema.Struct(fields)
}

const argsFor = (resolved: Resolved, args: unknown, request: unknown) => {
  if (args === undefined) return argsOf(resolved.endpoint)
  if (typeof request !== "function") {
    throw new globalThis.Error(`UiHttpApi: ${resolved.endpoint.identifier} has args without a request function`)
  }
  return args
}

const errorOf = (resolved: Resolved, clientError: Schema.Top | undefined): Schema.Top =>
  Schema.Union([
    ...resolved.error,
    ...(clientError === undefined ? [] : [Schema.toType(clientError)]),
    HttpApiClientError.HttpApiClientError
  ])

const layerOf = (
  Base: { readonly toLayer: (build: Effect.Effect<(args: any) => Effect.Effect<any, any, any>, never, any>) => any },
  resolved: Resolved,
  client: Context.Key<any, any>,
  request: ((args: unknown) => object) | undefined
) =>
  Base.toLayer(Effect.map(Effect.context<any>(), (context) => {
    const method = resolved.method(Context.get(context, client))
    // The body runs in the caller's fiber, so the services the client needs come from the Layer's context.
    return (args: object) =>
      HttpApiClientError.wrap(
        Effect.updateContext(
          // Other response modes would bypass the success and error schemas.
          method({ ...(request === undefined ? args : request(args)), responseMode: "decoded-only" }),
          (current) => Context.merge(context, current)
        )
      )
  }))

/**
 * The args, success and error schemas of an endpoint, for a hand-written
 * query or Command such as an `InfiniteService`.
 *
 * **Details**
 *
 * `args` is a struct of the endpoint's `params`, `query`, `payload` and
 * `headers`, whichever it declares. `error` is a union of the endpoint's
 * errors, its middleware's errors, `clientError` and `HttpApiClientError`.
 * The options are those of `QueryService` that name the endpoint, without
 * `client`. Each is the
 * decoded side of the endpoint's schema, so it encodes to JSON, not to the
 * HTTP wire format. Pair them with `HttpApiClientError.wrap` on the client
 * call.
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
 * **When to use**
 *
 * Use to load data from an `HttpApi` endpoint. For an infinite or streaming
 * query, write it by hand with `schemas` and `HttpApiClientError.wrap`.
 *
 * **Details**
 *
 * The class is a `Query.Service`. Its args are `{ params, query, payload,
 * headers }`, whichever the endpoint declares, as its client method takes
 * them, unless `args` and `request` replace them. Its success is the
 * endpoint's, and its error is the union of the endpoint's errors, its
 * middleware's errors, `clientError` and `HttpApiClientError`.
 *
 * The static `layer` requires only the client service. Every transport or
 * decode failure becomes an `HttpApiClientError` before it's stored, so the
 * server render and the browser render the same error. `toLayer` still
 * builds a fake.
 *
 * Every other option is `Query.Service`'s.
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
    & {
      readonly args?: Args | undefined
      readonly request?:
        | ((args: QueryArgs<Endpoint<Groups, G, E>, Args>["Type"]) => Request<Endpoint<Groups, G, E>>)
        | undefined
      readonly clientError?: CE | undefined
      readonly staleTime: Duration.Input
      readonly idleTimeToLive?: Duration.Input | undefined
      readonly refetchInterval?:
        | Query.RefetchInterval<
          QueryArgs<Endpoint<Groups, G, E>, Args>["Type"],
          Success<Endpoint<Groups, G, E>>,
          Error<Endpoint<Groups, G, E>> | CE["Type"]
        >
        | undefined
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
{
  const resolved = resolve(options.api as any, options.group as string, options.endpoint as string)
  const { api: _api, client, clientError, endpoint: _endpoint, group: _group, request, ...rest } = options as any
  const Base = Query.Service<any>()(name, {
    ...rest,
    args: argsFor(resolved, options.args, request),
    success: resolved.success,
    error: errorOf(resolved, clientError)
  } as any) as any
  return class extends Base {
    static readonly layer = layerOf(Base, resolved, client, request)
  } as any
}

type QueryArgs<
  Ep extends HttpApiEndpoint.ConstraintRequest,
  Args extends Query.Service.NoServices | Schema.Struct.Fields
> = [Args] extends [never] ? Schema.Struct<ArgsFields<Ep>> : Query.Service.ArgsSchema<Args>

/**
 * Defines a Command service class from an `HttpApi` endpoint, with a
 * `layer` that calls it through the client service.
 *
 * **When to use**
 *
 * Use to change data through an `HttpApi` endpoint, such as a `POST` or a
 * `DELETE`, from a component.
 *
 * **Details**
 *
 * The class is a `Command.Service` whose body returns the endpoint's
 * success. Its args, error and `layer` are those of `QueryService`, and
 * `invalidates`, `optimistic`, `writes` and `mode` are
 * `Command.Service`'s. `runGroup` is `Command.Service`'s `group`, the args
 * fields that split runs into groups, renamed because `group` names the API
 * group. Its error is never `never`, so `make` issues an
 * `Unmatched` Command: map both channels with `Command.match`.
 *
 * **Gotchas**
 *
 * The definition throws in the same cases as `QueryService`'s.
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
{
  const resolved = resolve(options.api as any, options.group as string, options.endpoint as string)
  const { api: _api, client, clientError, endpoint: _endpoint, group: _group, request, runGroup, ...rest } =
    options as any
  const Base = Command.Service<any>()(key, {
    ...rest,
    group: runGroup,
    args: argsFor(resolved, options.args, request),
    success: resolved.success,
    error: errorOf(resolved, clientError)
  } as any) as any
  return class extends Base {
    static readonly layer = layerOf(Base, resolved, client, request)
  } as any
}

type CommandIn<Ep extends HttpApiEndpoint.ConstraintRequest, In> = [In] extends [never] ? Schema.Struct<ArgsFields<Ep>>
  : In
