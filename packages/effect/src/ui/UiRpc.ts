/**
 * Queries and Commands defined from an RPC in an `RpcGroup`.
 *
 * **Details**
 *
 * `QueryService`, `StreamService` and `CommandService` derive args, success
 * and error schemas from the RPC selected by `group` and `tag`. Their
 * generated `layer` calls the RPC through the supplied client service, which
 * may hold an object client or a flat client (`flatten: true`).
 *
 * `RpcClientError` failures become `UiRpcError` values before reaching the
 * query or Command. They expose only the failure kind, an optional HTTP status
 * and an optional socket close code, so a server render never writes an
 * upstream URL, response body, close reason or cause into the page. Declared
 * RPC and middleware errors pass through unchanged; their schemas must be safe
 * to expose in a server-rendered page.
 *
 * **Example** (Queries and a Command from one group)
 *
 * ```ts
 * import { Context, Layer, Schema } from "effect"
 * import { Rpc, RpcClient, type RpcClientError, RpcGroup } from "effect/rpc"
 * import { UiRpc } from "effect/ui"
 *
 * class TodoNotFound extends Schema.TaggedError<TodoNotFound>()("TodoNotFound", { id: Schema.Int }) {}
 * const Todo = Schema.Struct({ id: Schema.Int, title: Schema.String })
 *
 * const TodoRpcs = RpcGroup.make(
 *   Rpc.make("GetTodo", { payload: { id: Schema.Int }, success: Todo, error: TodoNotFound }),
 *   Rpc.make("RenameTodo", { payload: { id: Schema.Int, title: Schema.String }, success: Todo }),
 *   Rpc.make("WatchTodo", { payload: { id: Schema.Int }, success: Todo, stream: true })
 * )
 *
 * class TodosClient extends Context.Service<
 *   TodosClient,
 *   RpcClient.FromGroup<typeof TodoRpcs, RpcClientError.RpcClientError>
 * >()("app/TodosClient") {
 *   // Also provide an RpcClient.Protocol
 *   static readonly layer = Layer.effect(TodosClient, RpcClient.make(TodoRpcs))
 * }
 *
 * class GetTodo extends UiRpc.QueryService<GetTodo>()("todos/GetTodo", {
 *   group: TodoRpcs,
 *   client: TodosClient,
 *   tag: "GetTodo",
 *   staleTime: "1 minute"
 * }) {}
 *
 * class WatchTodo extends UiRpc.StreamService<WatchTodo>()("todos/WatchTodo", {
 *   group: TodoRpcs,
 *   client: TodosClient,
 *   tag: "WatchTodo"
 * }) {}
 *
 * class RenameTodo extends UiRpc.CommandService<RenameTodo>()("todos/RenameTodo", {
 *   group: TodoRpcs,
 *   client: TodosClient,
 *   tag: "RenameTodo",
 *   runGroup: ["id"],
 *   invalidates: ({ id }) => [GetTodo.entry({ id })]
 * }) {}
 *
 * // Fails with TodoNotFound | UiRpcError
 * const todo = GetTodo.get({ id: 1 })
 * const rename = RenameTodo.make({ id: 1, title: "Buy milk" })
 * // Provide the layers of GetTodo, WatchTodo and RenameTodo, which require TodosClient
 * ```
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import type * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import type * as Headers from "../http/Headers.ts"
import type * as Layer from "../Layer.ts"
import type * as Reactivity from "../reactivity/Reactivity.ts"
import type * as Rpc from "../rpc/Rpc.ts"
import type * as RpcClientError from "../rpc/RpcClientError.ts"
import type * as RpcGroup from "../rpc/RpcGroup.ts"
import * as RpcSchema from "../rpc/RpcSchema.ts"
import * as Schema from "../Schema.ts"
import type * as SchemaAST from "../SchemaAST.ts"
import * as Stream from "../Stream.ts"
import * as Struct from "../Struct.ts"
import * as Command from "./Command.ts"
import * as Query from "./Query.ts"

type Kind =
  | Exclude<RpcClientError.RpcClientError["reason"]["_tag"], "HttpError">
  | Extract<RpcClientError.RpcClientError["reason"], { readonly _tag: "HttpError" }>["kind"]

/**
 * An RPC client failure containing only its kind, an optional HTTP status and
 * an optional socket close code. The encoded error contains no URL, headers,
 * body, close reason, message or cause.
 *
 * **Details**
 *
 * `kind` is the `HttpClientError` reason for HTTP failures, and the reason's
 * tag for socket, worker and protocol failures. `status` is present when an
 * HTTP failure has a response, and `code` when a socket closed with one. The
 * `message` getter derives the same text before and after serialization.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class UiRpcError extends Schema.TaggedError<UiRpcError>()("UiRpcError", {
  kind: Schema.Literals(
    [
      "TransportError",
      "EncodeError",
      "InvalidUrlError",
      "StatusCodeError",
      "DecodeError",
      "EmptyBodyError",
      "SocketReadError",
      "SocketWriteError",
      "SocketOpenError",
      "SocketUpgradeError",
      "SocketCloseError",
      "WorkerSpawnError",
      "WorkerSendError",
      "WorkerReceiveError",
      "WorkerUnknownError",
      "RpcClientDefect"
    ] satisfies ReadonlyArray<Kind>
  ),
  status: Schema.optional(Schema.Int),
  code: Schema.optional(Schema.Int)
}) {
  override get message(): string {
    const detail = this.status ?? this.code
    return detail === undefined ? this.kind : `${this.kind} (${detail})`
  }
}

const toUiRpcError = (error: unknown) => {
  // Detected by its type id, so the RPC transports stay out of the bundle.
  if (typeof error !== "object" || error === null || !("~effect/rpc/RpcClientError" in error)) return error
  const { reason } = error as RpcClientError.RpcClientError
  if (reason._tag === "HttpError") {
    const status = (reason.cause as { readonly response?: { readonly status?: unknown } } | undefined)?.response
      ?.status
    return new UiRpcError({ kind: reason.kind, status: Number.isInteger(status) ? status as number : undefined })
  }
  return new UiRpcError({ kind: reason._tag, code: reason._tag === "SocketCloseError" ? reason.code : undefined })
}

/**
 * Replaces the `RpcClientError` failures of an RPC client call with
 * `UiRpcError`, leaving every other failure unchanged.
 *
 * @stability experimental
 * @category combinators
 * @since 4.2.1
 */
export const wrap = <A, E, R>(
  self: Effect.Effect<A, E, R>
): Effect.Effect<A, Exclude<E, RpcClientError.RpcClientError> | UiRpcError, R> =>
  Effect.mapError(self, toUiRpcError) as any

/**
 * Replaces the `RpcClientError` failures of a streaming RPC client call with
 * `UiRpcError`, leaving every other failure unchanged.
 *
 * @stability experimental
 * @category combinators
 * @since 4.2.1
 */
export const wrapStream = <A, E, R>(
  self: Stream.Stream<A, E, R>
): Stream.Stream<A, Exclude<E, RpcClientError.RpcClientError> | UiRpcError, R> =>
  Stream.mapError(self, toUiRpcError) as any

/**
 * The client a `client` service may hold for one RPC: an object or flat client
 * for any group containing it, checked against that RPC alone.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export type Client<R, Tag extends string> =
  | { readonly [K in Tag]: Call<R> }
  | ((tag: Tag, ...args: Parameters<Call<R>>) => ReturnType<Call<R>>)

type Call<R> = (
  payload: Rpc.PayloadConstructor<R>,
  options?: { readonly headers?: Headers.Input | undefined; readonly context?: Context.Context<never> | undefined }
) => R extends { readonly successSchema: RpcSchema.Stream<infer A, infer E> }
  ? Stream.Stream<A["Type"], E["Type"] | Rpc.Error<R> | RpcClientError.RpcClientError | ClientError<R>, any>
  : Effect.Effect<Rpc.Success<R>, Rpc.Error<R> | RpcClientError.RpcClientError | ClientError<R>, any>

type IsStream<R> = R extends { readonly successSchema: RpcSchema.Stream<any, any> } ? true : false

/**
 * Names the RPCs whose success isn't a stream.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type NonStreamingTag<Rpcs extends Rpc.Any> = Rpcs extends Rpc.Any
  ? IsStream<Rpcs> extends true ? never : Rpcs["_tag"]
  : never

/**
 * Names the RPCs whose success is a stream.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type StreamingTag<Rpcs extends Rpc.Any> = Rpcs extends Rpc.Any
  ? IsStream<Rpcs> extends true ? Rpcs["_tag"] : never
  : never

type PayloadSchema<R> = R extends { readonly payloadSchema: infer P extends Schema.Top } ? P : never

/**
 * The args fields derived from an RPC's payload: none for a void payload, the
 * fields of a struct or class payload, and `payload` for any other payload,
 * using decoded types.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type ArgsFields<R> = PayloadSchema<R> extends infer P extends Schema.Top ? P["ast"] extends SchemaAST.Void ? {}
  : P extends { readonly fields: infer F extends Schema.Struct.Fields } ?
    { readonly [K in keyof F]: Schema.toType<F[K]> }
  : { readonly payload: Schema.toType<P> }
  : never

/**
 * The decoded success of an RPC, or the element of a streaming RPC.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Success<R> = Rpc.SuccessExitSchema<R>["Type"]

/**
 * What a query, stream or Command defined from an RPC fails with: its
 * declared and stream errors, its middleware's errors, and `UiRpcError`.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Error<R> = Rpc.ErrorExit<R> | UiRpcError

/**
 * The client call returned by a custom `request` function. `payload` may be
 * omitted for a void payload.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Request<R> =
  & (PayloadSchema<R>["ast"] extends SchemaAST.Void ? { readonly payload?: void | undefined }
    : { readonly payload: Rpc.PayloadConstructor<R> })
  & {
    readonly headers?: Headers.Input | undefined
    readonly context?: Context.Context<never> | undefined
  }

/**
 * Identifies the RPC and the service holding its client.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Target<Rpcs extends Rpc.Any, Tag, ClientId> {
  readonly group: RpcGroup.RpcGroup<Rpcs>
  // Inferring the RPCs from `group` alone lets a client for a larger group fit.
  readonly client: Context.Key<ClientId, NoInfer<Client<Rpc.ExtractTag<Rpcs, Tag & string>, Tag & string>>>
  readonly tag: Tag
}

type ClientError<R> = R extends { readonly middlewares: ReadonlySet<infer M> } ?
  M extends { readonly "~ClientError": infer CE } ? CE : never
  : never

/** `args` replace the derived args, so they need a `request`. */
type ArgsGiven<Args> = [Args] extends [never] ? {} : { readonly request: (args: never) => unknown }

type ClientErrorGiven<R, CE extends Schema.Top> = [ClientError<R>] extends [never] ? {}
  : [ClientError<R>] extends [CE["Type"]] ? { readonly clientError: CE }
  : { readonly clientError: Schema.Codec<ClientError<R>, unknown> & Unsatisfiable }

interface Unsatisfiable {
  readonly "~clientError must cover the middleware's client error": unique symbol
}

type QueryArgs<R, Args extends Query.Service.NoServices | Schema.Struct.Fields> = [Args] extends [never] ?
  Schema.Struct<ArgsFields<R>>
  : Query.Service.ArgsSchema<Args>

type CommandIn<R, In> = [In] extends [never] ? Schema.Struct<ArgsFields<R>> : In

const fail = (message: string): never => {
  throw new globalThis.Error(`UiRpc: ${message}`)
}

interface Resolved {
  readonly args: Schema.Struct<Schema.Struct.Fields>
  /** Builds the client payload from derived args. */
  readonly payload: (args: any) => unknown
  readonly success: Schema.Top
  readonly error: Schema.Top
}

const resolve = (
  group: RpcGroup.Any,
  tag: string,
  clientError: Schema.Top | undefined,
  stream?: boolean
): Resolved => {
  const rpc = (group as RpcGroup.RpcGroup<Rpc.AnyWithProps>).requests.get(tag) ?? fail(`the group has no RPC "${tag}"`)
  const streamSchema = RpcSchema.isStreamSchema(rpc.successSchema) ? rpc.successSchema : undefined
  if (stream !== undefined && stream !== (streamSchema !== undefined)) {
    fail(stream ? `${tag} isn't a streaming RPC` : `${tag} is a streaming RPC, which only a StreamService can hold`)
  }
  const payload = rpc.payloadSchema as Schema.Top & Partial<Pick<Schema.Struct<Schema.Struct.Fields>, "mapFields">>
  const isVoid = payload.ast._tag === "Void"
  return {
    args: isVoid
      ? Schema.Struct({})
      : payload.mapFields
      // Keeps whole-payload checks, so failing args fail validation instead of the client call.
      ? payload.mapFields((fields) => Struct.map(fields, Schema.toType), { unsafePreserveChecks: true })
      : Schema.Struct({ payload: Schema.toType(payload) }),
    payload: (args) => isVoid ? undefined : payload.mapFields ? args : args.payload,
    success: Schema.toType(streamSchema ? streamSchema.success : rpc.successSchema),
    // Give the tagged class precedence over broad schemas that would decode it as a plain object.
    error: Schema.Union(
      [
        UiRpcError,
        rpc.errorSchema,
        ...(streamSchema ? [streamSchema.error] : []),
        ...Array.from(rpc.middlewares, (middleware) => middleware.error),
        ...(clientError ? [clientError] : [])
      ].map(Schema.toType)
    )
  }
}

/** A dropped connection or an unavailable server, rather than a request the server will keep rejecting. */
const isTransient = ({ kind, status }: UiRpcError) =>
  kind === "StatusCodeError"
    ? status === undefined || status >= 500 || status === 408 || status === 429
    : /^(Socket|Worker|Transport)/.test(kind)

/**
 * After an element arrives, a transient client failure reconnects with backoff
 * instead of closing the stream. The backoff resets once a connection has
 * lasted 30 seconds, so a server that fails right after its first element
 * isn't reconnected to every 500ms.
 */
const reconnect = <A, E, R>(open: () => Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
  Stream.suspend(() => {
    let started = false
    let attempt = 0
    let failedAt = -Infinity
    const loop = (): Stream.Stream<A, E, R> =>
      Stream.catch(
        Stream.mapArray(open(), (chunk) => {
          started = true
          return chunk
        }),
        (error) =>
          started && error instanceof UiRpcError && isTransient(error)
            ? Stream.unwrap(Effect.flatMap(Clock.currentTimeMillis, (now) => {
              if (now - failedAt >= 30_000) attempt = 0
              failedAt = now
              return Effect.as(
                Effect.andThen(Query.reconnecting, Effect.sleep(Math.min(500 * 1.5 ** attempt++, 5000))),
                Stream.suspend(loop)
              )
            }))
            : Stream.fail(error)
      )
    return loop()
  })

const make = (
  service: (name: string, options: any) => any,
  name: string,
  options: any,
  kind: "query" | "stream" | "command"
) => {
  const { client, clientError, group, request, runGroup, tag, ...rest } = options
  const resolved = resolve(group, tag, clientError, kind === "stream")
  if (rest.args !== undefined && typeof request !== "function") {
    fail(`${tag} has args without a request function`)
  }
  const Base = service(name, {
    ...rest,
    group: runGroup,
    // The layer returns an Effect, even if a reused options object sets `stream`.
    stream: false,
    args: rest.args ?? resolved.args,
    success: resolved.success,
    error: resolved.error
  })
  return Object.assign(Base, {
    layer: Base.toLayer(Effect.map(Effect.context<any>(), (context) => {
      const rpcClient: any = Context.get(context, client)
      // Commands need the layer's services at execution time; issuing-fiber services take precedence.
      // Query.toLayer already supplies its fetch context.
      const provide = (current: Context.Context<never>) => Context.merge(context, current)
      return (args: object) => {
        const call = request === undefined ? { payload: resolved.payload(args) } : request(args)
        // Only headers and context reach the client: `discard` or `asQueue` would change the result.
        const run = () => {
          const opts = { headers: call.headers, context: call.context }
          return typeof rpcClient === "function"
            ? rpcClient(tag, call.payload, opts)
            : rpcClient[tag](call.payload, opts)
        }
        return kind === "stream"
          ? reconnect(() => wrapStream(run()))
          : wrap(kind === "command" ? Effect.updateContext(run(), provide) : run())
      }
    }))
  })
}

/**
 * Derives args, success and error schemas for a hand-written query, stream
 * or Command, such as an `InfiniteService`. Supply `group` and `tag`.
 *
 * **Details**
 *
 * `args` holds the payload's fields for a struct or class payload, keeping
 * the struct's checks, no fields for a void payload, and a `payload` field
 * for any other payload.
 * `success` is the stream element for a streaming RPC. `error` combines
 * `UiRpcError`, the declared and stream errors, the middleware errors and the
 * supplied `clientError` schema. Middleware with client errors requires a
 * `clientError` schema covering those errors.
 *
 * The schemas describe decoded values, not the RPC wire format. Wrap the
 * client call with `wrap` or `wrapStream` to match the error schema.
 *
 * **Gotchas**
 *
 * Throws when the group has no RPC with the tag.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.1
 */
export const schemas = <
  Rpcs extends Rpc.Any,
  const Tag extends Rpcs["_tag"],
  CE extends Schema.Top = Schema.Never
>(
  options:
    & {
      readonly group: RpcGroup.RpcGroup<Rpcs>
      readonly tag: Tag
      readonly clientError?: CE | undefined
    }
    & NoInfer<ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
): {
  readonly args: Schema.Struct<ArgsFields<Rpc.ExtractTag<Rpcs, Tag>>>
  readonly success: Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>
  readonly error: Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>
} => {
  const { args, error, success } = resolve(options.group, options.tag, options.clientError)
  return { args, success, error } as any
}

/**
 * Defines a query service class from an RPC, with a `layer` that calls it
 * through the client service.
 *
 * **Details**
 *
 * The class extends `Query.Service`. Args, success and error schemas are
 * derived as in `schemas`. Supply `request` to set the call's headers or
 * context, and `args` with `request` to map custom args to the payload.
 * Supply `clientError` when the RPC's middleware declares client errors.
 * `RpcClientError` failures become `UiRpcError` before storage.
 *
 * The static `layer` requires the client service and any services needed to
 * encode the payload or decode the result. Use `toLayer` to supply a test
 * handler. Cache and reactivity options follow `Query.Service`.
 *
 * **Gotchas**
 *
 * - The definition throws when the group has no RPC with the tag, when the
 *   RPC is a streaming RPC, and when it has `args` without `request`.
 * - Args are part of the entry's key, which a server render writes into the
 *   page. Headers derived from args are therefore visible too; declare a
 *   secret arg with `Schema.Redacted`, which keeps the query out of the page,
 *   or set the header in the client's protocol.
 *
 * **Example** (Headers from args)
 *
 * ```ts
 * import { Context, Schema } from "effect"
 * import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from "effect/rpc"
 * import { UiRpc } from "effect/ui"
 *
 * const TodoRpcs = RpcGroup.make(
 *   Rpc.make("GetTodo", { payload: { id: Schema.Int }, success: Schema.Struct({ title: Schema.String }) })
 * )
 *
 * class TodosClient extends Context.Service<
 *   TodosClient,
 *   RpcClient.FromGroup<typeof TodoRpcs, RpcClientError.RpcClientError>
 * >()("app/TodosClient") {}
 *
 * class GetTodo extends UiRpc.QueryService<GetTodo>()("todos/GetTodo", {
 *   group: TodoRpcs,
 *   client: TodosClient,
 *   tag: "GetTodo",
 *   args: { id: Schema.Int, locale: Schema.String },
 *   request: ({ id, locale }) => ({ payload: { id }, headers: { "accept-language": locale } }),
 *   staleTime: "1 minute"
 * }) {}
 *
 * const todo = GetTodo.get({ id: 1, locale: "en" })
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const QueryService = <Self>() =>
<
  const Name extends string,
  Rpcs extends Rpc.Any,
  const Tag extends NonStreamingTag<Rpcs>,
  ClientId,
  const Args extends Query.Service.NoServices | { readonly [x: string]: Query.Service.NoServices } = never,
  CE extends Query.Service.NoServices = Schema.Never
>(
  name: Name,
  options:
    & Target<Rpcs, Tag, ClientId>
    & {
      readonly args?: Args | undefined
      readonly request?:
        | ((args: QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"]) => Request<Rpc.ExtractTag<Rpcs, Tag>>)
        | undefined
      readonly clientError?: CE | undefined
      readonly staleTime: Duration.Input
      readonly idleTimeToLive?: Duration.Input | undefined
      readonly refetchInterval?:
        | Query.RefetchInterval<
          QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"],
          Success<Rpc.ExtractTag<Rpcs, Tag>>,
          Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]
        >
        | undefined
      readonly tags?: ReadonlyArray<Query.Tag> | undefined
      readonly persist?: boolean | undefined
      readonly reactivityKeys?:
        | ((args: QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"]) => Reactivity.KeysInput)
        | undefined
    }
    & NoInfer<ArgsGiven<Args> & ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
):
  & Query.Service<
    Self,
    Name,
    QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>,
    Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>,
    Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>
  >
  & { readonly layer: Layer.Layer<Self, never, ClientId | Rpc.ServicesClient<Rpc.ExtractTag<Rpcs, Tag>>> } =>
  make(Query.Service<any>(), name, options, "query")

/**
 * Defines a stream query service class from a streaming RPC, with a `layer`
 * that subscribes through the client service.
 *
 * **Details**
 *
 * The class extends `Query.StreamService`: each element replaces the
 * entry's value. Args, `request`, `clientError` and the layer's
 * requirements follow `QueryService`; `success` is the stream element.
 *
 * Once the stream has delivered an element, a connection failure doesn't
 * close it: a socket, worker or transport `UiRpcError`, or an HTTP status of
 * 5xx, 408 or 429. The entry is marked `Query.reconnecting` and the RPC is
 * called again after a backoff of 500 milliseconds growing to 5 seconds,
 * which resets once a connection has lasted 30 seconds. Any other failure,
 * one before the first element, and every declared error are stored as
 * usual. Use `Query.StreamService` with `schemas` and `wrapStream` for
 * another retry policy.
 *
 * **Gotchas**
 *
 * The definition throws when the group has no RPC with the tag, when the RPC
 * isn't a streaming RPC, and when it has `args` without `request`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const StreamService = <Self>() =>
<
  const Name extends string,
  Rpcs extends Rpc.Any,
  const Tag extends StreamingTag<Rpcs>,
  ClientId,
  const Args extends Query.Service.NoServices | { readonly [x: string]: Query.Service.NoServices } = never,
  CE extends Query.Service.NoServices = Schema.Never
>(
  name: Name,
  options:
    & Target<Rpcs, Tag, ClientId>
    & {
      readonly args?: Args | undefined
      readonly request?:
        | ((args: QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"]) => Request<Rpc.ExtractTag<Rpcs, Tag>>)
        | undefined
      readonly clientError?: CE | undefined
      readonly idleTimeToLive?: Duration.Input | undefined
      readonly tags?: ReadonlyArray<Query.Tag> | undefined
      readonly persist?: boolean | undefined
      readonly reactivityKeys?:
        | ((args: QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"]) => Reactivity.KeysInput)
        | undefined
    }
    & NoInfer<ArgsGiven<Args> & ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
):
  & Query.StreamService<
    Self,
    Name,
    QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>,
    Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>,
    Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>
  >
  & { readonly layer: Layer.Layer<Self, never, ClientId | Rpc.ServicesClient<Rpc.ExtractTag<Rpcs, Tag>>> } =>
  make(Query.StreamService<any>(), name, options, "stream")

/**
 * Defines a Command service class from an RPC, with a `layer` that calls it
 * through the client service.
 *
 * **Details**
 *
 * The class extends `Command.Service` and returns the RPC's decoded success
 * value. Args, `request`, error handling, layer requirements and
 * definition-time errors follow `QueryService`.
 *
 * `invalidates`, `optimistic`, `writes` and `mode` follow
 * `Command.Service`. `runGroup` selects the args fields used to group runs,
 * corresponding to `Command.Service`'s `group` option; `group` here is the
 * `RpcGroup`.
 *
 * Since the error type includes `UiRpcError`, `make` returns an
 * `Unmatched` Command. Handle success and failure with `Command.match`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const CommandService = <Self>() =>
<
  const Key extends string,
  Rpcs extends Rpc.Any,
  const Tag extends NonStreamingTag<Rpcs>,
  ClientId,
  const In extends Command.ArgsInput = never,
  CE extends Schema.Top = Schema.Never,
  const GroupBy extends Command.GroupField<CommandIn<Rpc.ExtractTag<Rpcs, Tag>, In>> = never
>(
  key: Key,
  options:
    & Target<Rpcs, Tag, ClientId>
    & {
      readonly args?: In | undefined
      readonly request?:
        | ((
          args: Command.ArgsOf<CommandIn<Rpc.ExtractTag<Rpcs, Tag>, In>>
        ) => Request<Rpc.ExtractTag<Rpcs, Tag>>)
        | undefined
      readonly clientError?: CE | undefined
      readonly mode?: Command.Mode | undefined
      readonly runGroup?: ReadonlyArray<GroupBy> | undefined
      readonly invalidates?:
        | ((args: Command.ArgsOf<CommandIn<Rpc.ExtractTag<Rpcs, Tag>, In>>) => ReadonlyArray<Query.Target>)
        | undefined
      readonly optimistic?:
        | ((args: Command.ArgsOf<CommandIn<Rpc.ExtractTag<Rpcs, Tag>, In>>) => ReadonlyArray<Query.Patch>)
        | undefined
      readonly writes?:
        | ((
          success: Success<Rpc.ExtractTag<Rpcs, Tag>>,
          args: Command.ArgsOf<CommandIn<Rpc.ExtractTag<Rpcs, Tag>, In>>
        ) => ReadonlyArray<Query.Write>)
        | undefined
    }
    & NoInfer<ArgsGiven<In> & ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
):
  & Command.Service<
    Self,
    Key,
    Command.ArgsOf<CommandIn<Rpc.ExtractTag<Rpcs, Tag>, In>>,
    Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>,
    false,
    Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>,
    GroupBy
  >
  & { readonly layer: Layer.Layer<Self, never, ClientId | Rpc.ServicesClient<Rpc.ExtractTag<Rpcs, Tag>>> } =>
  make(Command.Service<any>(), key, options, "command")
