/**
 * Queries and Commands defined from an RPC in an `RpcGroup`.
 *
 * **Details**
 *
 * `QueryService`, `StreamService` and `CommandService` derive args, success
 * and error schemas from the RPC selected by `group` and `tag`, and
 * `InfiniteService` the page and error schemas of a list that loads more. Their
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
import type * as Arr from "../Array.ts"
import * as Cause from "../Cause.ts"
import * as Channel from "../Channel.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import type * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import type * as Headers from "../http/Headers.ts"
import type * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Predicate from "../Predicate.ts"
import * as Pull from "../Pull.ts"
import type * as Reactivity from "../reactivity/Reactivity.ts"
import type * as Rpc from "../rpc/Rpc.ts"
import type * as RpcClientError from "../rpc/RpcClientError.ts"
import type * as RpcGroup from "../rpc/RpcGroup.ts"
import * as RpcSchema from "../rpc/RpcSchema.ts"
import * as Schema from "../Schema.ts"
import type * as SchemaAST from "../SchemaAST.ts"
import * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import * as Struct from "../Struct.ts"
import * as Command from "./Command.ts"
import type { Given } from "./internal/given.ts"
import * as Query from "./Query.ts"
import type * as QueryRecord from "./QueryRecord.ts"

type Kind =
  | Exclude<RpcClientError.RpcClientError["reason"]["_tag"], "HttpError">
  | Extract<RpcClientError.RpcClientError["reason"], { readonly _tag: "HttpError" }>["kind"]

// Keyed by kind, so a reason added to `effect/rpc` fails to compile until it is listed.
const kinds: { readonly [K in Kind]: null } = {
  TransportError: null,
  EncodeError: null,
  InvalidUrlError: null,
  StatusCodeError: null,
  DecodeError: null,
  EmptyBodyError: null,
  SocketReadError: null,
  SocketWriteError: null,
  SocketOpenError: null,
  SocketUpgradeError: null,
  SocketCloseError: null,
  WorkerSpawnError: null,
  WorkerSendError: null,
  WorkerReceiveError: null,
  WorkerUnknownError: null,
  RpcClientDefect: null
}

/**
 * An RPC client failure containing only its kind, an optional HTTP status and
 * an optional socket close code. The encoded error contains no URL, headers,
 * body, close reason, message or cause.
 *
 * **Details**
 *
 * `kind` is the `HttpClientError` reason for HTTP failures, and the reason's
 * tag for socket, worker and protocol failures. `status` is the HTTP status
 * of a failed request or rejected WebSocket upgrade, when known, and `code`
 * the close code of a closed socket. The `message` getter derives the same
 * text before and after serialization.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class UiRpcError extends Schema.TaggedError<UiRpcError>()("UiRpcError", {
  kind: Schema.Literals(Object.keys(kinds) as Array<Kind>),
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
  if (!Predicate.hasProperty(error, "~effect/rpc/RpcClientError")) return error
  const { reason } = error as RpcClientError.RpcClientError
  if (reason._tag === "HttpError") {
    const status = (reason.cause as { readonly response?: { readonly status?: unknown } } | undefined)?.response
      ?.status
    return new UiRpcError({ kind: reason.kind, status: Number.isInteger(status) ? status as number : undefined })
  }
  return new UiRpcError({
    kind: reason._tag,
    status: reason._tag === "SocketOpenError" ? reason.status : undefined,
    code: reason._tag === "SocketCloseError" ? reason.code : undefined
  })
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

// The environment is what the generated layer requires, so a client can't need more.
type Call<R> = (
  payload: Rpc.PayloadConstructor<R>,
  options?: {
    readonly headers?: Headers.Input | undefined
    readonly context?: Context.Context<never> | undefined
    readonly streamBufferSize?: number | undefined
  }
) => R extends { readonly successSchema: RpcSchema.Stream<infer A, infer E> } ? Stream.Stream<
    A["Type"],
    E["Type"] | Rpc.Error<R> | RpcClientError.RpcClientError | ClientError<R>,
    Rpc.ServicesClient<R>
  >
  : Effect.Effect<
    Rpc.Success<R>,
    Rpc.Error<R> | RpcClientError.RpcClientError | ClientError<R>,
    Rpc.ServicesClient<R>
  >

interface Streaming {
  readonly successSchema: RpcSchema.Stream<Schema.Top, Schema.Top>
}

/**
 * Names the RPCs whose success isn't a stream.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type NonStreamingTag<Rpcs extends Rpc.Any> = Exclude<Rpcs, Streaming>["_tag"]

/**
 * Names the RPCs whose success is a stream.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type StreamingTag<Rpcs extends Rpc.Any> = Extract<Rpcs, Streaming>["_tag"]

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
 * omitted for a void payload, and `streamBufferSize` sets a streaming RPC's
 * buffer.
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
  & (R extends Streaming ? { readonly streamBufferSize?: number | undefined } : {})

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

interface StreamOptions<R, Args extends Query.Service.NoServices | Schema.Struct.Fields, CE>
  extends Query.HostRefetchOptions
{
  readonly args?: Args | undefined
  readonly request?: ((args: QueryArgs<R, Args>["Type"]) => Request<R>) | undefined
  readonly clientError?: CE | undefined
  readonly idleTimeToLive?: Duration.Input | undefined
  readonly clearOnInvalidate?: boolean | undefined
  readonly refetchOnInvalidate?: boolean | undefined
  readonly tags?: ReadonlyArray<Query.Tag> | undefined
  readonly persist?: boolean | undefined
  readonly reactivityKeys?: ((args: QueryArgs<R, Args>["Type"]) => Reactivity.KeysInput) | undefined
}

interface QueryOptions<R, Args extends Query.Service.NoServices | Schema.Struct.Fields, CE extends Schema.Top>
  extends StreamOptions<R, Args, CE>
{
  readonly staleTime: Query.StaleTime<QueryArgs<R, Args>["Type"], Success<R>, Error<R> | CE["Type"]>
  readonly refetchInterval?:
    | Query.RefetchInterval<QueryArgs<R, Args>["Type"], Success<R>, Error<R> | CE["Type"]>
    | undefined
}

interface CommandOptions<R, In, CE, GroupBy> {
  readonly args?: In | undefined
  readonly request?: ((args: Command.ArgsOf<CommandIn<R, In>>) => Request<R>) | undefined
  readonly clientError?: CE | undefined
  readonly mode?: Command.Mode | undefined
  readonly runGroup?: ReadonlyArray<GroupBy> | undefined
  readonly invalidates?: ((args: Command.ArgsOf<CommandIn<R, In>>) => ReadonlyArray<Query.Target>) | undefined
  readonly optimistic?: ((args: Command.ArgsOf<CommandIn<R, In>>) => ReadonlyArray<Query.Patch>) | undefined
  readonly writes?:
    | ((success: Success<R>, args: Command.ArgsOf<CommandIn<R, In>>) => ReadonlyArray<Query.Write>)
    | undefined
}

interface WithLayer<Self, ClientId, R> {
  readonly layer: Layer.Layer<Self, never, ClientId | Rpc.ServicesClient<R>>
}

const fail = (message: string): never => {
  throw new globalThis.Error(`UiRpc: ${message}`)
}

type AnyPayload = Schema.Top & Partial<Pick<Schema.Struct<Schema.Struct.Fields>, "mapFields">>

const resolve = (group: RpcGroup.Any, tag: string, clientError: Schema.Top | undefined, stream?: boolean) => {
  const rpc = (group as RpcGroup.RpcGroup<Rpc.AnyWithProps>).requests.get(tag) ?? fail(`the group has no RPC "${tag}"`)
  const streamSchema = RpcSchema.isStreamSchema(rpc.successSchema) ? rpc.successSchema : undefined
  if (stream !== undefined && stream !== (streamSchema !== undefined)) {
    fail(stream ? `${tag} isn't a streaming RPC` : `${tag} is a streaming RPC, which only a StreamService can hold`)
  }
  return {
    payload: rpc.payloadSchema as AnyPayload,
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

const isVoid = (payload: AnyPayload) => payload.ast._tag === "Void"

const argsOf = (payload: AnyPayload): Schema.Struct<Schema.Struct.Fields> =>
  isVoid(payload)
    ? Schema.Struct({})
    : payload.mapFields
    // Keeps whole-payload checks, so failing args fail validation instead of the client call.
    ? payload.mapFields((fields) => Struct.map(fields, Schema.toType), { unsafePreserveChecks: true })
    : Schema.Struct({ payload: Schema.toType(payload) })

/** Builds the client payload from derived args. */
const payloadOf = (payload: AnyPayload): (args: any) => unknown =>
  isVoid(payload) ? () => undefined : payload.mapFields ? (args) => args : (args) => args.payload

/** As `HttpClient.isTransientError`; a status code failure without a status is permanent. */
const isTransient = ({ kind, status }: UiRpcError) =>
  kind === "StatusCodeError"
    ? status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504
    : /^(Socket|Worker|Transport)/.test(kind)

/**
 * After the first element, a transient failure reconnects with backoff, which
 * resets once a connection has lasted 30 seconds.
 */
const reconnect = <A, E, R>(open: () => Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
  Stream.fromChannel(Channel.fromTransform((_, scope) =>
    Effect.sync(() => {
      let started = false
      let attempt = 0
      let openedAt = 0
      let current: Pull.Pull<Arr.NonEmptyReadonlyArray<A>, E, void, R> | undefined
      const start = Effect.sync(() => {
        started = true
      })
      const connect = (): Pull.Pull<Arr.NonEmptyReadonlyArray<A>, E, void, R> =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => {
          openedAt = now
          const attemptScope = Scope.forkUnsafe(scope)
          return Effect.flatMap(
            Channel.toPullScoped(Stream.onFirst(open(), () => start).channel, attemptScope),
            (pull) =>
              current = Effect.catchCause(pull, (cause) => {
                const error = Cause.findErrorOption(cause)
                // Defects and interruptions are never retried.
                const retry = started && Option.isSome(error) && error.value instanceof UiRpcError &&
                  isTransient(error.value) && !Cause.hasDies(cause) && !Cause.hasInterrupts(cause)
                return Effect.andThen(
                  Scope.close(attemptScope, Pull.doneExitFromCause(cause)),
                  retry
                    ? Effect.flatMap(Clock.currentTimeMillis, (now) => {
                      if (now - openedAt >= 30_000) attempt = 0
                      return Query.reconnecting.pipe(
                        Effect.andThen(Effect.sleep(Math.min(500 * 1.5 ** attempt++, 5000))),
                        Effect.andThen(Effect.suspend(connect))
                      )
                    })
                    : Effect.failCause(cause)
                )
              })
          )
        })
      return Effect.suspend(() => current ?? connect())
    })
  ))

const make = (
  service: (name: string, options: any) => any,
  name: string,
  options: any,
  kind: "query" | "stream" | "command"
) => {
  const { client, clientError, group, request, runGroup, tag, ...rest } = options
  const { error, payload, success } = resolve(group, tag, clientError, kind === "stream")
  if (rest.args !== undefined && typeof request !== "function") {
    fail(`${tag} has args without a request function`)
  }
  const Base = service(name, {
    ...rest,
    group: runGroup,
    // The layer returns an Effect, even if a reused options object sets `stream`.
    stream: false,
    args: rest.args ?? argsOf(payload),
    success,
    error
  })
  const toPayload = payloadOf(payload)
  const toRequest: (args: object, cursor?: unknown) => Request<any> = request ??
    ((args) => ({ payload: toPayload(args) }))
  return Object.assign(Base, {
    layer: Base.toLayer(Effect.map(Effect.context<any>(), (context) => {
      const rpcClient: any = Context.get(context, client)
      const call: (payload: unknown, options: object) => any = typeof rpcClient === "function"
        ? (payload, options) => rpcClient(tag, payload, options)
        : (payload, options) => rpcClient[tag](payload, options)
      const run = (args: object, cursor?: unknown) => {
        const { context, headers, payload, streamBufferSize } = toRequest(args, cursor) as Request<any> & {
          readonly streamBufferSize?: number | undefined
        }
        // Options that change the result's shape, such as `discard` or `asQueue`, never reach the client.
        return call(payload, { headers, context, streamBufferSize })
      }
      if (kind === "stream") return (args: object) => reconnect(() => wrapStream(run(args)))
      // Only an infinite query passes a cursor.
      if (kind === "query") return (args: object, cursor?: unknown) => wrap(run(args, cursor))
      // Commands run outside the layer, so provide its services; the caller's take precedence.
      const provide = (current: Context.Context<never>) => Context.merge(context, current)
      return (args: object) => wrap(Effect.updateContext(run(args), provide))
    }))
  })
}

/**
 * Derives args, success and error schemas for a hand-written query, stream
 * or Command. Supply `group` and `tag`.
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
  const { error, payload, success } = resolve(options.group, options.tag, options.clientError)
  return { args: argsOf(payload), success, error } as any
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
      readonly sharing?:
        | QueryRecord.Sharing<
          NoInfer<QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"]>,
          NoInfer<Success<Rpc.ExtractTag<Rpcs, Tag>>>
        >
        | undefined
    }
    & QueryOptions<Rpc.ExtractTag<Rpcs, Tag>, Args, CE>
    & NoInfer<ArgsGiven<Args> & ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
):
  & Query.Service<
    Self,
    Name,
    QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>,
    Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>,
    Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>
  >
  & WithLayer<Self, ClientId, Rpc.ExtractTag<Rpcs, Tag>> => make(Query.Service<any>(), name, options, "query")

/**
 * Defines an infinite query service class from an RPC that returns one page,
 * with a `layer` that calls it through the client service.
 *
 * **When to use**
 *
 * Use when each page an RPC returns appends to what the screen shows, such as
 * an infinite feed or a "load more" button.
 *
 * **Details**
 *
 * The class extends `Query.InfiniteService`, with the RPC's decoded success
 * as the page. `request` maps the args and the cursor of the page to load,
 * `None` for the first, to the payload, and may set the call's headers or
 * context. It's always required, since only the app knows which field holds
 * the cursor. `args` defaults to none and is never derived: the payload's own
 * fields include the cursor, which must stay out of the entry's key.
 *
 * Errors, `clientError` and the layer's requirements follow `QueryService`.
 * The other options are those of `Query.InfiniteService`.
 *
 * **Gotchas**
 *
 * - Write `items` before `key`. TypeScript infers the item type from the
 *   first of the two it reads, so with `key` first an item is `unknown`.
 * - The definition throws when the group has no RPC with the tag, when the
 *   RPC is a streaming RPC, and when `request` is missing.
 *
 * **Example** (A list that loads more)
 *
 * ```ts
 * import { Context, Option, Schema } from "effect"
 * import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from "effect/rpc"
 * import { UiRpc } from "effect/ui"
 *
 * const TodoRpcs = RpcGroup.make(
 *   Rpc.make("ListTodos", {
 *     payload: { list: Schema.String, after: Schema.optional(Schema.String) },
 *     success: Schema.Struct({
 *       todos: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
 *       next: Schema.optional(Schema.String)
 *     })
 *   })
 * )
 *
 * class TodosClient extends Context.Service<
 *   TodosClient,
 *   RpcClient.FromGroup<typeof TodoRpcs, RpcClientError.RpcClientError>
 * >()("app/TodosClient") {}
 *
 * class ListTodos extends UiRpc.InfiniteService<ListTodos>()("todos/ListTodos", {
 *   group: TodoRpcs,
 *   client: TodosClient,
 *   tag: "ListTodos",
 *   args: { list: Schema.String },
 *   cursor: Schema.String,
 *   request: ({ list }, cursor) => ({ payload: { list, after: Option.getOrUndefined(cursor) } }),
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
  Rpcs extends Rpc.Any,
  const Tag extends NonStreamingTag<Rpcs>,
  ClientId,
  const Args extends Query.Service.NoServices | { readonly [x: string]: Query.Service.NoServices } = {},
  Item = unknown,
  Cursor extends Query.Service.NoServices = never,
  CE extends Query.Service.NoServices = Schema.Never
>(
  name: Name,
  options:
    & Target<Rpcs, Tag, ClientId>
    & Query.InfiniteOptions<
      Query.Service.ArgsSchema<Args>["Type"],
      Success<Rpc.ExtractTag<Rpcs, Tag>>,
      Item,
      Cursor["Type"],
      Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]
    >
    & {
      readonly args?: Args | undefined
      readonly cursor: Cursor
      readonly request: (
        args: Query.Service.ArgsSchema<Args>["Type"],
        cursor: Option.Option<Cursor["Type"]>
      ) => Request<Rpc.ExtractTag<Rpcs, Tag>>
      readonly clientError?: CE | undefined
    }
    & NoInfer<Given<"args", Args, {}> & ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
):
  & Query.InfiniteService<
    Self,
    Name,
    Query.Service.ArgsSchema<Args>,
    Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>,
    Item,
    Cursor,
    Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>
  >
  & WithLayer<Self, ClientId, Rpc.ExtractTag<Rpcs, Tag>> =>
  make(
    (name, options) => Query.InfiniteService<any>()(name, { ...options, page: options.success }),
    name,
    { ...options, args: options.args ?? {} },
    "query"
  )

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
 * close it: a socket, worker or transport `UiRpcError`, or an HTTP status
 * of 408, 429, 500, 502, 503 or 504, as `HttpClient.isTransientResponse`
 * accepts. The entry is marked `Query.reconnecting` and the RPC is called
 * again after a backoff of 500 milliseconds growing to 5 seconds,
 * which resets once a connection has lasted 30 seconds. Any other failure,
 * including a status code failure whose status was lost in transit, one
 * before the first element, and every declared error are stored as usual. Use `Query.StreamService` with `schemas` and `wrapStream` for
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
      readonly sharing?:
        | QueryRecord.Sharing<
          NoInfer<QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>["Type"]>,
          NoInfer<never>
        >
        | undefined
    }
    & StreamOptions<Rpc.ExtractTag<Rpcs, Tag>, Args, CE>
    & NoInfer<ArgsGiven<Args> & ClientErrorGiven<Rpc.ExtractTag<Rpcs, Tag>, CE>>
):
  & Query.StreamService<
    Self,
    Name,
    QueryArgs<Rpc.ExtractTag<Rpcs, Tag>, Args>,
    Schema.Codec<Success<Rpc.ExtractTag<Rpcs, Tag>>>,
    Schema.Codec<Error<Rpc.ExtractTag<Rpcs, Tag>> | CE["Type"]>
  >
  & WithLayer<Self, ClientId, Rpc.ExtractTag<Rpcs, Tag>> => make(Query.StreamService<any>(), name, options, "stream")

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
    & CommandOptions<Rpc.ExtractTag<Rpcs, Tag>, In, CE, GroupBy>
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
  & WithLayer<Self, ClientId, Rpc.ExtractTag<Rpcs, Tag>> => make(Command.Service<any>(), key, options, "command")
