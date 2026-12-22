/**
 * Runs server-side handlers for RPC groups.
 *
 * This module connects typed handlers for an `RpcGroup` to a server `Protocol`.
 * It receives client messages, decodes request payloads, runs matching handlers
 * and middleware, tracks in-flight requests, handles acknowledgements and
 * interrupts, and sends responses back to clients. It also provides constructors
 * and layers for decoded messages, HTTP, WebSocket, sockets, stdio, and worker
 * runner protocols.
 *
 * @stability unstable
 * @since 4.0.0
 */
import type { NonEmptyReadonlyArray } from "../Array.ts"
import * as Bytes from "../Bytes.ts"
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as Deferred from "../Deferred.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import { constant, constTrue, constUndefined, constVoid, identity } from "../Function.ts"
import * as Headers from "../http/Headers.ts"
import * as HttpRouter from "../http/HttpRouter.ts"
import * as HttpServerRequest from "../http/HttpServerRequest.ts"
import * as HttpServerResponse from "../http/HttpServerResponse.ts"
import { reportCauseUnsafe } from "../internal/effect.ts"
import * as Latch from "../Latch.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import type { PlatformError } from "../PlatformError.ts"
import * as Predicate from "../Predicate.ts"
import * as Pull from "../Pull.ts"
import * as Queue from "../Queue.ts"
import { LogToStderr } from "../References.ts"
import * as Runtime from "../Runtime.ts"
import * as Schedule from "../Schedule.ts"
import * as Schema from "../Schema.ts"
import * as SchemaIssue from "../SchemaIssue.ts"
import * as Scope from "../Scope.ts"
import * as Semaphore from "../Semaphore.ts"
import * as Socket from "../socket/Socket.ts"
import * as SocketServer from "../socket/SocketServer.ts"
import { Stdio } from "../Stdio.ts"
import * as Stream from "../Stream.ts"
import * as Tracer from "../Tracer.ts"
import type * as Types from "../Types.ts"
import * as Transferable from "../workers/Transferable.ts"
import type { WorkerError } from "../workers/WorkerError.ts"
import * as WorkerRunner from "../workers/WorkerRunner.ts"
import * as RpcTracing from "./internal/tracing.ts"
import * as Rpc from "./Rpc.ts"
import type * as RpcGroup from "./RpcGroup.ts"
import type {
  FromClient,
  FromClientEncoded,
  FromServer,
  FromServerEncoded,
  Request,
  RequestEncoded,
  ResponseExitEncoded
} from "./RpcMessage.ts"
import { constEof, constPong, RequestId, ResponseDefectEncoded } from "./RpcMessage.ts"
import * as RpcSchema from "./RpcSchema.ts"
import * as RpcSerialization from "./RpcSerialization.ts"
import type { InitialMessage } from "./RpcWorker.ts"
import { withRun } from "./Utils.ts"

/**
 * The decoded RPC server boundary, accepting client messages for a client id
 * and allowing that client to be disconnected.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface RpcServer<A extends Rpc.Any> {
  readonly write: (clientId: number, message: FromClient<A>, options?: {
    readonly onRequest?:
      | (<X, E, R>(effect: Effect.Effect<X, E, R>, request: Request<A>) => Effect.Effect<X, E, R>)
      | undefined
  }) => Effect.Effect<void>
  readonly disconnect: (clientId: number) => Effect.Effect<void>
}

/**
 * Creates an RPC server for an already-decoded message channel, running
 * handlers for a group and sending decoded server responses through
 * `onFromServer`.
 *
 * **Details**
 *
 * If writing a stream `Chunk` fails with anything other than an interruption,
 * the request fails with that cause. `onFromServer` is assumed to have already
 * answered the client and reported it, so nothing else is sent or reported.
 *
 * A request with `isNotification` set runs like any other, but no `Exit`,
 * `Chunk` or `Defect` is sent for it. Its failures are still reported.
 *
 * A request with `discard` set is acknowledged with a successful `Exit` once
 * its handler starts, after the concurrency permit is taken and the
 * middleware has run. Nothing else is sent for it after that, and its
 * failures are only reported. A failure before the acknowledgement is sent as
 * a failed `Exit` for that request.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const makeNoSerialization: <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: {
    readonly onFromServer: (response: FromServer<Rpcs>) => Effect.Effect<void>
    readonly disableTracing?: boolean | undefined
    readonly disableSpanPropagation?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly disableClientAcks?: boolean | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
  }
) => Effect.Effect<
  RpcServer<Rpcs>,
  never,
  Rpc.ToHandler<Rpcs> | Rpc.Middleware<Rpcs> | Scope.Scope
> = Effect.fnUntraced(function*<Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options: {
    readonly onFromServer: (response: FromServer<Rpcs>) => Effect.Effect<void>
    readonly disableTracing?: boolean | undefined
    readonly disableSpanPropagation?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly disableClientAcks?: boolean | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
  }
) {
  const enableTracing = options.disableTracing !== true
  const enableSpanPropagation = options.disableSpanPropagation !== true
  const supportsAck = options.disableClientAcks !== true
  const spanPrefix = options.spanPrefix
  const groupTracing = Context.get(group.annotations, RpcTracing.GroupTracing)
  const concurrency = options.concurrency ?? "unbounded"
  const disableFatalDefects = options.disableFatalDefects ?? false
  const services = yield* Effect.context<Rpc.ToHandler<Rpcs> | Scope.Scope>()
  const scope = Context.get(services, Scope.Scope)
  const trackFiber = Fiber.runIn(Scope.forkUnsafe(scope, "parallel"))
  const concurrencySemaphore = concurrency === "unbounded"
    ? undefined
    : yield* Semaphore.make(concurrency)

  type Client = {
    readonly id: number
    // lazily created: only streaming requests with client acks use latches
    latches: Map<RequestId, Latch.Latch> | undefined
    readonly fibers: Map<RequestId, Fiber.Fiber<unknown, any>>
    readonly serverClient: Rpc.ServerClient
    ended: boolean
  }

  const clients = new Map<number, Client>()
  let isShutdown = false
  const shutdownLatch = Latch.makeUnsafe(false)
  yield* Scope.addFinalizer(
    scope,
    Effect.withFiber((parent) => {
      isShutdown = true
      for (const client of clients.values()) {
        client.ended = true
        if (client.fibers.size === 0) {
          trackFiber(Effect.runForkWith(services)(endClient(client)))
          continue
        }
        for (const fiber of client.fibers.values()) {
          fiber.interruptUnsafe(parent.id)
        }
      }
      if (clients.size === 0) {
        return Effect.void
      }
      return shutdownLatch.await
    })
  )

  const disconnect = (clientId: number) =>
    Effect.withFiber((parent) => {
      const client = clients.get(clientId)
      if (!client) return Effect.void
      for (const fiber of client.fibers.values()) {
        fiber.interruptUnsafe(parent.id)
      }
      clients.delete(clientId)
      return Effect.void
    })

  const write: RpcServer<Rpcs>["write"] = (clientId, message, opts) =>
    Effect.catchDefect(
      Effect.withFiber((requestFiber) => {
        if (isShutdown) return Effect.interrupt
        let client = clients.get(clientId)
        if (!client) {
          client = {
            id: clientId,
            latches: undefined,
            fibers: new Map(),
            ended: false,
            serverClient: new Rpc.ServerClient(clientId)
          }
          clients.set(clientId, client)
        } else if (
          client.ended &&
          ((message._tag !== "Interrupt" && message._tag !== "Ack") || !client.fibers.has(message.requestId))
        ) {
          return Effect.interrupt
        }

        switch (message._tag) {
          case "Request": {
            return handleRequest(requestFiber, client, message, opts)
          }
          case "Ack": {
            const latch = client.latches?.get(message.requestId)
            return latch ? Effect.asVoid(latch.open) : Effect.void
          }
          case "Interrupt": {
            const fiber = client.fibers.get(message.requestId)
            if (fiber) {
              fiber.interruptUnsafe(requestFiber.id, RpcSchema.ClientAbort.annotation)
              return Effect.void
            }
            return options.onFromServer({
              _tag: "Exit",
              clientId,
              requestId: message.requestId,
              exit: Exit.interrupt()
            })
          }
          case "Eof": {
            client.ended = true
            if (client.fibers.size > 0) return Effect.void
            return endClient(client)
          }
          default: {
            return sendDefect(client, `Unknown request tag: ${(message as any)._tag}`)
          }
        }
      }),
      (defect) => sendDefect(clients.get(clientId)!, defect)
    )

  const endClient = (client: Client) => {
    clients.delete(client.id)
    const write = options.onFromServer({
      _tag: "ClientEnd",
      clientId: client.id
    })
    if (isShutdown && clients.size === 0) {
      return Effect.andThen(write, shutdownLatch.open)
    }
    return write
  }

  const handleRequest = (
    requestFiber: Fiber.Fiber<any, any>,
    client: Client,
    request: Request<Rpcs>,
    opts: Parameters<RpcServer<Rpcs>["write"]>[2]
  ): Effect.Effect<void> => {
    if (client.fibers.has(request.id)) {
      return Effect.interrupt
    }
    const isNotification = request.isNotification === true
    const isDiscard = !isNotification && request.discard === true
    let acknowledged = false
    // a notification, or a discarded call once it has been acknowledged, gets
    // no reply of any kind
    const respond = (exit: Exit.Exit<any, any>): Effect.Effect<void> =>
      isNotification || acknowledged ? Effect.void : options.onFromServer({
        _tag: "Exit",
        clientId: client.id,
        requestId: request.id,
        exit
      })
    const rpc = group.requests.get(request.tag) as any as Rpc.AnyWithProps
    const entry = Context.getOrUndefinedUnsafe(services, rpc?.key) as Rpc.Handler<Rpcs["_tag"]>
    if (!rpc || !entry) {
      const write = Effect.catchDefect(
        respond(Exit.die(`Unknown request tag: ${request.tag}`)),
        (defect) => sendDefect(client, defect)
      )
      if (!client.ended || client.fibers.size > 0) return write
      return Effect.ensuring(write, endClient(client))
    }
    const isStream = RpcSchema.isStreamSchema(rpc.successSchema)
    const metadata = {
      rpc,
      client: client.serverClient,
      requestId: request.id,
      remoteParentSpan: enableSpanPropagation && request.traceId && request.spanId
        ? Tracer.externalSpan({ traceId: request.traceId, spanId: request.spanId, sampled: request.sampled })
        : undefined,
      headers: request.headers,
      payload: request.payload
    }
    let handlerResult: ReturnType<typeof entry.handler>
    // a handler that throws while being constructed never starts, so it is
    // neither streamed nor acknowledged
    let constructionFailed = false
    try {
      handlerResult = entry.handler(request.payload, metadata)
    } catch (defect) {
      handlerResult = Effect.die(defect)
      constructionFailed = true
    }
    // a const, so that the narrowing below can be aliased
    const result = handlerResult

    // if the handler requested forking, then we skip the concurrency control
    const isWrapper = Rpc.isWrapper(result)
    const isFork = isWrapper && result.fork
    const isUninterruptible = isWrapper && result.uninterruptible
    // unwrap the fork data type
    const streamOrEffect = isWrapper ? result.value : result
    // set when a chunk could not be written; the writer has already responded
    let writeFailure: Cause.Cause<never> | undefined
    let handler = isStream && !constructionFailed
      ? (streamEffect(client, request, streamOrEffect, (cause) => {
        writeFailure = cause
      }) as Effect.Effect<{} | Deferred.Deferred<any, any>>)
      : (streamOrEffect as Effect.Effect<{} | Deferred.Deferred<any, any>>)
    if (isDiscard && !constructionFailed) {
      // the acknowledgement runs inside the middleware, so it is only sent
      // once the permit is held and the middleware has started the handler
      handler = Effect.andThen(
        Effect.suspend(() => {
          const ack = respond(Exit.void)
          acknowledged = true
          return ack
        }),
        handler
      )
    }

    const withMiddleware = rpc.middlewares.size === 0
      ? handler
      : isStream
      // middleware may rewrite or swallow a chunk write failure, so restore it
      ? Effect.flatMap(
        Effect.exit(applyMiddleware(services, handler, metadata)),
        (exit) => writeFailure ? Effect.failCause(writeFailure) : exit
      )
      : applyMiddleware(services, handler, metadata)
    let responded = false
    const scope = Scope.makeUnsafe()
    let deferred: Deferred.Deferred<unknown, unknown> | undefined = undefined
    let effect = Effect.onExit(withMiddleware, (exit) => {
      responded = true
      let write: Effect.Effect<void>
      if (exit._tag === "Success") {
        if (Deferred.isDeferred(exit.value)) {
          deferred = exit.value
          write = Effect.void
        } else {
          write = respond(exit)
        }
      } else if (writeFailure) {
        // onFromServer has already answered the client and reported the failure
        return Scope.closeUnsafe(scope, exit) ?? Effect.void
      } else if (
        !disableFatalDefects &&
        // a notification or a discarded call only ever fails itself
        !isNotification &&
        !isDiscard &&
        Cause.hasDies(exit.cause) &&
        !Cause.hasInterrupts(exit.cause)
      ) {
        write = sendDefect(client, Cause.squash(exit.cause))
      } else {
        write = respond(exit)
      }
      const close = Scope.closeUnsafe(scope, exit)
      if (exit._tag === "Failure") {
        reportCauseUnsafe(Fiber.getCurrent()!, exit.cause)
      }
      return close ? Effect.ensuring(write, close) : write
    })
    if (opts?.onRequest) {
      effect = opts.onRequest(effect, request)
    }
    const tracing = Context.get(rpc.annotations, Rpc.TracingEnabled)
    if (enableTracing && (tracing === "both" || tracing === "server")) {
      const method = RpcTracing.methodName(groupTracing, request.tag)
      const parentSpan = Context.getOrUndefined(
        requestFiber.context,
        Tracer.ParentSpan
      )
      effect = Effect.withSpan(effect, RpcTracing.spanName(spanPrefix, method), {
        captureStackTrace: false,
        kind: "server",
        attributes: RpcTracing.spanAttributes(groupTracing, method, options.spanAttributes),
        parent: metadata.remoteParentSpan,
        links: enableSpanPropagation && parentSpan
          ? [
            {
              span: parentSpan,
              attributes: {}
            }
          ]
          : undefined
      })
    }
    if (!isFork && concurrencySemaphore) {
      effect = concurrencySemaphore.withPermit(effect)
    }
    const runFork = Effect.runForkWith(
      Context.add(handlerContext(entry, requestFiber.context), Scope.Scope, scope)
    )
    const fiber = trackFiber(
      runFork(
        // Register before the handler runs to catch synchronous cancellation.
        Effect.withFiber((fiber) => {
          client.fibers.set(request.id, fiber)
          return effect
        }),
        isUninterruptible ? { uninterruptible: true } : undefined
      )
    )
    fiber.addObserver(function onExit(exit: Exit.Exit<any, any>): void {
      if (deferred) {
        const fiber = trackFiber(
          runFork(
            Effect.onExit(Deferred.await(deferred), (exit) => {
              // a failure with no reply to carry it is only reported
              if (exit._tag === "Failure" && (isNotification || acknowledged)) {
                reportCauseUnsafe(Fiber.getCurrent()!, exit.cause)
              }
              return respond(exit)
            })
          )
        )
        client.fibers.set(request.id, fiber)
        deferred = undefined
        fiber.addObserver(onExit)
        return
      }
      if (!responded && !isNotification && !acknowledged && exit._tag === "Failure") {
        trackFiber(runFork(respond(Exit.interrupt())))
      }
      client.fibers.delete(request.id)
      client.latches?.delete(request.id)
      if (client.ended && client.fibers.size === 0) {
        trackFiber(runFork(endClient(client)))
      }
    })
    return Effect.void
  }

  const streamEffect = (
    client: Client,
    request: Request<Rpcs>,
    stream:
      | Stream.Stream<any, any>
      | Effect.Effect<Queue.Dequeue<any, any>, any, Scope.Scope>,
    onWriteFailure: (cause: Cause.Cause<never>) => void
  ) => {
    // the chunks of a notification or a discarded call have no reader, so they
    // are neither sent nor acknowledged
    const silent = request.isNotification === true || request.discard === true
    const writeChunk = (values: NonEmptyReadonlyArray<any>) =>
      silent ? Effect.void : Effect.onError(
        options.onFromServer({ _tag: "Chunk", clientId: client.id, requestId: request.id, values }),
        (cause) => {
          if (!Cause.hasInterruptsOnly(cause)) onWriteFailure(cause)
          return Effect.void
        }
      )
    let latch: Latch.Latch | undefined
    if (supportsAck && !silent) {
      client.latches ??= new Map()
      latch = client.latches.get(request.id)
      if (!latch) {
        latch = Latch.makeUnsafe(false)
        client.latches.set(request.id, latch)
      }
    }
    if (Effect.isEffect(stream)) {
      return stream.pipe(
        Effect.flatMap((queue) =>
          Effect.whileLoop({
            while: constTrue,
            body: constant(
              Effect.flatMap(Queue.takeAll(queue), (values) => {
                const write = writeChunk(values)
                if (!latch) return write
                latch.closeUnsafe()
                return Effect.flatMap(write, () => latch.await)
              })
            ),
            step: constVoid
          })
        ),
        Pull.catchDone(() => Effect.void),
        Effect.scoped
      )
    }
    return Stream.runForEachArray(stream, (values) => {
      const write = writeChunk(values)
      if (!latch) return write
      latch.closeUnsafe()
      return Effect.andThen(write, latch.await)
    })
  }

  const sendDefect = (client: Client, defect: unknown) =>
    Effect.suspend(() => {
      const shouldEnd = client.ended && client.fibers.size === 0
      const write = options.onFromServer({
        _tag: "Defect",
        clientId: client.id,
        defect
      })
      if (!shouldEnd) return write
      return Effect.andThen(write, endClient(client))
    })

  return identity<RpcServer<Rpcs>>({
    write,
    disconnect
  })
})

// Built-in JSON codecs depend only on the RPC schemas and can be shared.
// Other factories may capture state at construction, so keep them per server.
const isSharedCodecFor = (codecFor: RpcSerialization.CodecFor) => codecFor === RpcSerialization.json.codecFor

interface RpcCodecs {
  readonly decode: (u: unknown) => Effect.Effect<any, Schema.SchemaError>
  readonly encodeChunk: (
    u: NonEmptyReadonlyArray<unknown>
  ) => Effect.Effect<NonEmptyReadonlyArray<unknown>, Schema.SchemaError>
  readonly encodeExit: (u: unknown) => Effect.Effect<ResponseExitEncoded["exit"], Schema.SchemaError>
}

const sharedRpcCodecs = new WeakMap<Rpc.AnyWithProps, RpcCodecs>()

const rpcCodecs = (codecFor: RpcSerialization.CodecFor, rpc: Rpc.AnyWithProps): RpcCodecs => {
  const shared = isSharedCodecFor(codecFor)
  let codecs = shared ? sharedRpcCodecs.get(rpc) : undefined
  if (codecs === undefined) {
    const streamSchemas = RpcSchema.getStreamSchemas(rpc.successSchema)
    const parseOptions = Context.get(rpc.annotations, Rpc.ParseOptions)
    codecs = {
      decode: Schema.decodeUnknownEffect(codecFor(rpc.payloadSchema), parseOptions) as any,
      encodeChunk: Schema.encodeUnknownEffect(
        codecFor(
          Schema.NonEmptyArray(Option.isSome(streamSchemas) ? streamSchemas.value.success : Schema.Any)
        ),
        parseOptions
      ) as any,
      encodeExit: Schema.encodeUnknownEffect(codecFor(Rpc.exitSchema(rpc as any)), parseOptions) as any
    }
    if (shared) sharedRpcCodecs.set(rpc, codecs)
  }
  return codecs
}

interface DefectCodecs {
  readonly encodeDefectUnsafe: (defect: unknown) => unknown
  readonly encodeUnknownRequestExit: (u: unknown) => Effect.Effect<ResponseExitEncoded["exit"], Schema.SchemaError>
}

let sharedDefectCodecs: DefectCodecs | undefined

const makeDefectCodecs = (codecFor: RpcSerialization.CodecFor): DefectCodecs => ({
  encodeDefectUnsafe: Schema.encodeSync(codecFor(Schema.Defect())),
  // Unknown tags have no RPC schema, so use a defect-only exit schema.
  encodeUnknownRequestExit: Schema.encodeUnknownEffect(
    codecFor(Schema.Exit(Schema.Never, Schema.Never, Schema.Defect()))
  ) as any
})

const defectCodecs = (codecFor: RpcSerialization.CodecFor): DefectCodecs =>
  isSharedCodecFor(codecFor) ? (sharedDefectCodecs ??= makeDefectCodecs(codecFor)) : makeDefectCodecs(codecFor)

// Merging the handler entry services with the request fiber services costs
// O(services), so the merged context is cached per (entry, fiber context)
// pair. Request fibers on persistent connections keep one context across
// requests, leaving a single O(1) overlay per request for the request scope.
const handlerContextCache = new WeakMap<
  Rpc.Handler<any>,
  WeakMap<Context.Context<never>, Context.Context<never>>
>()

const handlerContext = (
  entry: Rpc.Handler<any>,
  fiberContext: Context.Context<never>
): Context.Context<never> => {
  let cache = handlerContextCache.get(entry)
  if (cache === undefined) {
    cache = new WeakMap()
    handlerContextCache.set(entry, cache)
  }
  let merged = cache.get(fiberContext)
  if (merged === undefined) {
    merged = Context.merge(entry.context, fiberContext)
    cache.set(fiberContext, merged)
  }
  return merged
}

const applyMiddleware = <A, E, R>(
  context: Context.Context<never>,
  handler: Effect.Effect<A, E, R>,
  options: {
    readonly rpc: Rpc.AnyWithProps
    readonly client: Rpc.ServerClient
    readonly requestId: RequestId
    readonly remoteParentSpan: Tracer.ExternalSpan | undefined
    readonly headers: Headers.Headers
    readonly payload: unknown
  }
) => {
  for (const service of options.rpc.middlewares) {
    try {
      const middleware = Context.getUnsafe(context, service)
      handler = middleware(handler as any, options) as any
    } catch (defect) {
      handler = Effect.die(defect)
    }
  }

  return handler
}

/**
 * Describes a request rejected before dispatch, passed to `onInvalidRequest`.
 *
 * **Details**
 *
 * `message` is the defect text sent to the client or logged for a notification.
 * `request` is the unvalidated envelope delivered by `Protocol`, passed by
 * reference. Its fields can hold values outside their declared types. A
 * notification keeps its wire `id`.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface InvalidRequest {
  readonly reason: "UnknownTag" | "InvalidPayload" | "InvalidHeaders" | "InvalidId"
  readonly message: string
  readonly clientId: number
  readonly request: RequestEncoded
}

/**
 * Runs an RPC server for a group using the current server `Protocol`, decoding
 * requests, invoking handlers, encoding responses, and managing in-flight
 * request lifetime.
 *
 * **Details**
 *
 * The server consumes `Protocol.disconnects` to interrupt a disconnected
 * client's requests, so use the `onDisconnect` option to observe disconnects
 * instead of taking from that queue.
 *
 * `onRequest` wraps the effect that runs one decoded request: its middleware
 * and handler and, when the handler returns its result directly, the response
 * write. The wrapped effect is interrupted when the request is cancelled, its
 * client disconnects or the server stops. It runs inside the request's tracing
 * span unless tracing is disabled.
 *
 * `onDisconnect` is called for each disconnect reported by the `Protocol`,
 * after the server has requested interruption of that client's in-flight
 * requests. It does not wait for those requests to finish. It is not called
 * when a client ends its input normally, or for clients still connected when
 * the server stops.
 *
 * Each callback runs in its own fiber, so a slow callback does not delay
 * cleanup for other clients, and callbacks may run concurrently. Pending
 * callbacks are interrupted when the server stops. Failures are ignored and
 * logged at `References.UnhandledLogLevel`.
 *
 * `onInvalidRequest` observes unknown tags and invalid payloads, headers or ids
 * that never reach `onRequest` or middleware. It runs on the delivering
 * fiber before the rejection is sent or the notification is logged and dropped.
 * A slow callback delays subsequent messages on that fiber. Callback failures
 * and defects are ignored and logged at `References.UnhandledLogLevel`;
 * rejection responses and notification handling are unchanged.
 *
 * **Gotchas**
 *
 * When a handler succeeds with a `Deferred`, the effect wrapped by
 * `onRequest` ends at that point. The reply is sent once the `Deferred`
 * completes, outside the wrapped effect.
 *
 * `onInvalidRequest` cannot change the reply, so clients always receive a
 * defect for an invalid request. To send a typed refusal instead, such as
 * telling an outdated client to upgrade, make the request decodable and fail
 * with a declared error. For a removed RPC, keep a server-only RPC under its
 * tag whose handler fails with that error. For an outdated payload, evolve the
 * payload schema so it still decodes the old shape, for example with a union
 * of the old and new shapes. Middleware runs for these requests, so callers
 * are authenticated before anything is disclosed. Older clients can decode
 * the error only if it was in their exit schema. Declaring it on group
 * middleware from the start adds it to every RPC's exit schema.
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */
export const make: <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?:
    | {
      readonly disableTracing?: boolean | undefined
      readonly spanPrefix?: string | undefined
      readonly spanAttributes?: Record<string, unknown> | undefined
      readonly concurrency?: number | "unbounded" | undefined
      readonly disableFatalDefects?: boolean | undefined
      readonly onRequest?:
        | (<X, E, R>(effect: Effect.Effect<X, E, R>, request: Request<Rpcs>) => Effect.Effect<X, E, R>)
        | undefined
      readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
      readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
    }
    | undefined
) => Effect.Effect<
  never,
  never,
  | Protocol
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> = Effect.fnUntraced(function*<Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onRequest?:
      | (<X, E, R>(effect: Effect.Effect<X, E, R>, request: Request<Rpcs>) => Effect.Effect<X, E, R>)
      | undefined
    readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
  }
) {
  const {
    codecFor,
    disconnects,
    end,
    run,
    send,
    supportsAck,
    supportsSpanPropagation,
    supportsTransferables
  } = yield* Protocol
  const { encodeDefectUnsafe, encodeUnknownRequestExit } = defectCodecs(codecFor)
  const services = yield* Effect.context<Rpc.ToHandler<Rpcs> | Rpc.Middleware<Rpcs>>()
  const scope = yield* Scope.make()

  const writeOptions = options?.onRequest ? { onRequest: options.onRequest } : undefined
  const server = yield* makeNoSerialization(group, {
    ...options,
    disableClientAcks: !supportsAck,
    disableSpanPropagation: !supportsSpanPropagation,
    onFromServer(response): Effect.Effect<void> {
      const client = clients.get(response.clientId)
      if (!client) return Effect.void
      switch (response._tag) {
        case "Chunk": {
          const schemas = client.schemas.get(response.requestId)
          if (!schemas) return Effect.void
          return handleEncode(
            client,
            response.requestId,
            schemas,
            schemas.encodeChunk(response.values),
            "Chunk"
          )
        }
        case "Exit": {
          const schemas = client.schemas.get(response.requestId)
          if (!schemas) return Effect.void
          client.schemas.delete(response.requestId)
          return handleEncode(
            client,
            response.requestId,
            schemas,
            schemas.encodeExit(response.exit),
            "Exit"
          )
        }
        case "Defect": {
          return sendDefect(client, response.defect)
        }
        case "ClientEnd": {
          clients.delete(response.clientId)
          return end(response.clientId)
        }
      }
    }
  }).pipe(Scope.provide(scope))

  // handle disconnects
  const onDisconnect = options?.onDisconnect
  const handleDisconnect = onDisconnect
    ? (clientId: number) =>
      Effect.andThen(
        server.disconnect(clientId),
        Effect.ignoreCause(Effect.suspend(() => onDisconnect(clientId)), {
          log: "Unhandled",
          message: "RpcServer onDisconnect hook failed"
        }).pipe(Effect.forkIn(scope))
      )
    : server.disconnect
  yield* Effect.forkChild(
    Effect.whileLoop({
      while: constTrue,
      body: constant(
        Effect.flatMap(Queue.take(disconnects), (clientId) => {
          clients.delete(clientId)
          return handleDisconnect(clientId)
        })
      ),
      step: constVoid
    })
  )

  type Schemas = {
    readonly tag: string
    readonly decode: (u: unknown) => Effect.Effect<Rpc.Payload<Rpcs>, Schema.SchemaError>
    readonly encodeChunk: (
      u: NonEmptyReadonlyArray<unknown>
    ) => Effect.Effect<NonEmptyReadonlyArray<unknown>, Schema.SchemaError>
    readonly encodeExit: (u: unknown) => Effect.Effect<ResponseExitEncoded["exit"], Schema.SchemaError>
    readonly context: Context.Context<never>
    readonly collector?: Transferable.Collector["Service"] | undefined
  }

  const schemasCache = new WeakMap<any, Schemas>()
  const getSchemas = (rpc: Rpc.AnyWithProps) => {
    let schemas = schemasCache.get(rpc)
    if (!schemas) {
      const entry = Context.getOrUndefinedUnsafe(services, rpc.key) as Rpc.Handler<Rpcs["_tag"]>
      schemas = {
        tag: rpc._tag,
        ...rpcCodecs(codecFor, rpc),
        context: entry.context
      }
      schemasCache.set(rpc, schemas)
    }
    return schemas
  }

  // The only successful Exit sent for a discarded call is its acknowledgement,
  // which carries no value, so its Exits are encoded with a void success.
  const discardSchemasCache = new WeakMap<any, Schemas>()
  const getDiscardSchemas = (rpc: Rpc.AnyWithProps, schemas: Schemas) => {
    let discardSchemas = discardSchemasCache.get(rpc)
    if (!discardSchemas) {
      const exitSchema = Rpc.exitSchema(rpc as any)
      discardSchemas = {
        ...schemas,
        encodeExit: Schema.encodeUnknownEffect(
          codecFor(Schema.Exit(Schema.Void, exitSchema.error, exitSchema.defect)),
          Context.get(rpc.annotations, Rpc.ParseOptions)
        ) as any
      }
      discardSchemasCache.set(rpc, discardSchemas)
    }
    return discardSchemas
  }

  type Client = {
    readonly id: number
    readonly schemas: Map<RequestId, Schemas>
  }
  const clients = new Map<number, Client>()

  const responseEnvelope = (
    requestId: RequestId,
    tag: "Chunk" | "Exit",
    value: unknown
  ): FromServerEncoded =>
    tag === "Chunk"
      ? { _tag: "Chunk", requestId, values: value as NonEmptyReadonlyArray<unknown> }
      : { _tag: "Exit", requestId, exit: value as ResponseExitEncoded["exit"] }

  const handleEncode = (
    client: Client,
    requestId: RequestId,
    schemas: Schemas,
    effect: Effect.Effect<unknown, Schema.SchemaError>,
    tag: "Chunk" | "Exit"
  ) => {
    const collector = schemas.collector
    let encodeFailed = false
    // The schema encoders evaluate eagerly, so an encode that needs no
    // services is already a resolved success and can skip the effect wrappers.
    const write = Exit.isExit(effect) && Exit.isSuccess(effect)
      ? send(client.id, responseEnvelope(requestId, tag, effect.value), collector && collector.clearUnsafe())
      : Effect.flatMap(
        Effect.catch(
          Effect.provideContext(
            collector ? Effect.provideService(effect, Transferable.Collector, collector) : effect,
            schemas.context
          ),
          (error) => {
            encodeFailed = true
            return Effect.die(
              `Failed to encode response for RPC "${schemas.tag}": ${SchemaIssue.defaultFormatter(error.issue)}`
            )
          }
        ),
        (value) => send(client.id, responseEnvelope(requestId, tag, value), collector && collector.clearUnsafe())
      )
    return Effect.catchCause(write, (cause) =>
      Effect.withFiber((fiber) => {
        client.schemas.delete(requestId)
        const defect = Cause.squash(cause)
        // The protocol dies with `MaxBufferSizeExceeded` for a frame over the limit.
        const failed = encodeFailed || Predicate.isTagged(defect, "MaxBufferSizeExceeded")
        if (failed) reportCauseUnsafe(fiber, cause)
        // A response that cannot be sent ends the request with the defect, so the
        // request span records it. Other failures stop the request as a cancellation.
        return Effect.andThen(
          sendRequestDefect(client, requestId, schemas.encodeExit, defect),
          failed ? Effect.failCause(cause) : server.write(client.id, { _tag: "Interrupt", requestId, interruptors: [] })
        )
      }))
  }

  const sendRequestDefect = (
    client: Client,
    requestId: RequestId,
    encodeExit: Schemas["encodeExit"],
    defect: unknown
  ) =>
    Effect.catchCause(
      Effect.flatMap(
        encodeExit(Exit.die(defect)),
        (exit) => send(client.id, responseEnvelope(requestId, "Exit", exit))
      ),
      (cause) => sendDefect(client, Cause.squash(cause))
    )

  const sendDefect = (client: Client, defect: unknown) =>
    Effect.catchCause(
      send(client.id, ResponseDefectEncoded(encodeDefectUnsafe(defect))),
      (cause) =>
        Effect.annotateLogs(Effect.logDebug(cause), {
          module: "RpcServer",
          method: "sendDefect"
        })
    )

  // a notification has no reply to carry the error, so it is only logged
  const dropNotification = (reason: string) =>
    Effect.annotateLogs(Effect.logDebug(`Dropped RPC notification: ${reason}`), {
      module: "RpcServer",
      method: "dropNotification"
    })

  const onInvalidRequest = options?.onInvalidRequest
  // An invalid id requires a connection-level defect.
  const rejectRequest = (
    client: Client,
    request: RequestEncoded,
    reason: InvalidRequest["reason"],
    message: string,
    requestId?: RequestId,
    encodeExit: Schemas["encodeExit"] = encodeUnknownRequestExit
  ): Effect.Effect<void> => {
    // Preserve the reply decision if the hook mutates the envelope.
    const isNotification = request.isNotification === true
    // Defer sending until after the hook: `Protocol.send` may write eagerly.
    const reply = () =>
      isNotification
        ? dropNotification(message)
        : requestId === undefined
        ? sendDefect(client, message)
        : sendRequestDefect(client, requestId, encodeExit, message)
    return onInvalidRequest
      ? Effect.andThen(
        Effect.ignoreCause(
          Effect.suspend(() => onInvalidRequest({ reason, message, clientId: client.id, request })),
          { log: "Unhandled", message: "RpcServer onInvalidRequest hook failed" }
        ),
        reply
      )
      : reply()
  }

  const writeDecodedRequest = (
    client: Client,
    requestId: RequestId,
    schemas: Schemas,
    request: RequestEncoded,
    payload: unknown
  ) => {
    // the headers come from the wire unvalidated, and malformed input makes
    // `Headers.fromInput` throw
    let headers: Headers.Headers
    try {
      headers = Headers.fromInput(request.headers)
    } catch {
      return rejectRequest(client, request, "InvalidHeaders", "Invalid request headers", requestId, schemas.encodeExit)
    }
    // nothing is encoded for a notification, and only a reply would remove its schemas
    if (request.isNotification !== true) {
      client.schemas.set(
        requestId,
        supportsTransferables
          ? {
            ...schemas,
            collector: Transferable.makeCollectorUnsafe()
          }
          : schemas
      )
    }
    // the envelope is owned by this protocol loop, so it is decoded in place
    // instead of copied for every request
    const decoded = request as Types.Mutable<RequestEncoded>
    decoded.id = requestId
    decoded.payload = payload
    decoded.headers = headers as any
    return server.write(client.id, decoded as any, writeOptions)
  }

  let notificationCount = 0

  // main server loop
  return yield* run((clientId, request) => {
    let client = clients.get(clientId)
    if (!client) {
      client = {
        id: clientId,
        schemas: new Map()
      }
      clients.set(clientId, client)
    }

    switch (request._tag) {
      case "Request": {
        const tag = Object.hasOwn(request, "tag") ? (request.tag as string) : ""
        const isNotification = request.isNotification === true
        let requestId: RequestId
        if (isNotification) {
          // JSON-RPC notifications share an empty id, and no reply ever names one
          requestId = RequestId(`@effect/rpc/notification/${notificationCount++}`)
        } else {
          switch (typeof request.id) {
            case "number":
            case "string": {
              requestId = RequestId(request.id)
              break
            }
            default: {
              return rejectRequest(client, request, "InvalidId", `Invalid request id: ${request.id}`)
            }
          }
        }
        const rpc = group.requests.get(tag)
        if (!rpc) {
          return rejectRequest(client, request, "UnknownTag", `Unknown request tag: ${tag}`, requestId)
        }
        const schemas = getSchemas(rpc as any)
        const replySchemas = !isNotification && request.discard === true
          ? getDiscardSchemas(rpc as any, schemas)
          : schemas
        const decoded = schemas.decode(request.payload)
        // The schema decoders evaluate eagerly, so a decode that needs no
        // services is already a resolved success and can skip the effect
        // wrappers.
        if (Exit.isExit(decoded) && Exit.isSuccess(decoded)) {
          return writeDecodedRequest(client, requestId, replySchemas, request, decoded.value)
        }
        return Effect.matchEffect(
          Effect.provideContext(decoded, schemas.context),
          {
            onFailure: (error) =>
              rejectRequest(
                client,
                request,
                "InvalidPayload",
                SchemaIssue.defaultFormatter(error.issue),
                requestId,
                replySchemas.encodeExit
              ),
            onSuccess: (payload) => writeDecodedRequest(client, requestId, replySchemas, request, payload)
          }
        )
      }
      case "Ping": {
        return Effect.catchCause(send(client.id, constPong), (cause) => sendDefect(client, Cause.squash(cause)))
      }
      case "Eof": {
        return server.write(clientId, request)
      }
      case "Ack": {
        // the branded `RequestId` shares the runtime representation of the
        // encoded id, so the message can be forwarded as-is
        return server.write(clientId, request as FromClient<Rpcs>)
      }
      case "Interrupt": {
        return server.write(clientId, {
          ...request,
          requestId: RequestId(request.requestId),
          interruptors: []
        })
      }
      default: {
        return sendDefect(client, `Unknown request tag: ${(request as any)._tag}`)
      }
    }
  }).pipe(
    Effect.tapCause((cause) => Effect.logFatal("BUG: RpcServer protocol crashed", cause)),
    Effect.onExit((exit) => Scope.close(scope, exit))
  )
})

/**
 * Provides a scoped layer that starts an RPC server for a group using the
 * current server `Protocol`.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer = <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
  }
): Layer.Layer<
  never,
  never,
  | Protocol
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> => Layer.effectDiscard(Effect.forkScoped(make(group, options)))

/**
 * Creates a RPC server that registers a HTTP route with a `HttpRouter`.
 *
 * **Details**
 *
 * Defaults to using websockets for communication, but can be configured to use
 * HTTP.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerHttp = <Rpcs extends Rpc.Any>(options: {
  readonly group: RpcGroup.RpcGroup<Rpcs>
  readonly path: HttpRouter.PathInput
  readonly protocol?: "http" | "websocket" | undefined
  readonly disableTracing?: boolean | undefined
  readonly spanPrefix?: string | undefined
  readonly spanAttributes?: Record<string, unknown> | undefined
  readonly concurrency?: number | "unbounded" | undefined
  readonly disableFatalDefects?: boolean | undefined
  readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
  readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
  readonly streamBufferSize?: number | "unbounded" | undefined
  /**
   * Closes a WebSocket connection with code 1001 when no frame, pings
   * included, arrives for this long. Set it above the client's
   * `pingInterval`. JSON-RPC clients do not ping, so it can cut a slow
   * request. Ignored by the `"http"` protocol. Disabled by default.
   */
  readonly idleTimeout?: Duration.Input | undefined
}): Layer.Layer<
  never,
  never,
  | RpcSerialization.RpcSerialization
  | HttpRouter.HttpRouter
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> =>
  layer(options.group, options).pipe(
    Layer.provide(
      options.protocol === "http"
        ? layerProtocolHttp(options)
        : layerProtocolWebsocket(options)
    )
  )

/**
 * Creates the handlers layer for a group served through an `HttpRouter`,
 * letting handlers read the services the router provides to a route.
 *
 * **When to use**
 *
 * Use with `layerHttp` when a handler needs more of the HTTP request than
 * the headers passed to every handler, such as its URL, remote address, path
 * parameters or search parameters.
 *
 * **Details**
 *
 * Accepts the same handlers as `RpcGroup.toLayer` and builds the same layer.
 * The services in `HttpRouter.Provided` read inside a handler, such as
 * `HttpServerRequest`, `HttpRouter.RouteContext` and
 * `HttpServerRequest.ParsedSearchParams`, become request-level requirements,
 * which `HttpRouter.serve` and `HttpRouter.toWebHandler` satisfy. Other
 * services used by the handlers, and every service used while building them,
 * remain requirements of the layer.
 *
 * With the `"http"` protocol the request is the one that carried the RPC.
 * With WebSockets it is the request that opened the connection.
 *
 * **Gotchas**
 *
 * The handlers only receive these services from an RPC server that registers
 * its route on the `HttpRouter`. A client that calls them in process, such as
 * `RpcTest.makeClient`, type checks inside a router app but the handlers
 * fail with a missing service.
 *
 * **Example** (Reading the current request in a handler)
 *
 * ```ts
 * import { Effect, Layer, Schema } from "effect"
 * import { HttpRouter, HttpServerRequest } from "effect/http"
 * import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc"
 *
 * class Rpcs extends RpcGroup.make(
 *   Rpc.make("RequestUrl", { success: Schema.String })
 * ) {}
 *
 * const Handlers = RpcServer.layerHandlersHttp(Rpcs, {
 *   RequestUrl: () =>
 *     Effect.map(HttpServerRequest.HttpServerRequest, (request) => request.url)
 * })
 *
 * const App = RpcServer.layerHttp({ group: Rpcs, path: "/rpc", protocol: "http" }).pipe(
 *   Layer.provide(Handlers),
 *   Layer.provide(RpcSerialization.layerJson)
 * )
 *
 * export const { handler } = HttpRouter.toWebHandler(App)
 * ```
 *
 * @see {@link layerHttp} for the server these handlers are provided to
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerHandlersHttp = <
  Rpcs extends Rpc.Any,
  Handlers extends RpcGroup.HandlersFrom<Rpcs>,
  EX = never,
  RX = never
>(
  group: RpcGroup.RpcGroup<Rpcs>,
  build: Handlers | Effect.Effect<Handlers, EX, RX>
): Layer.Layer<
  Rpc.ToHandler<Rpcs>,
  EX,
  Exclude<RX, Scope.Scope> | HttpHandlerServices<RpcGroup.HandlersServices<Rpcs, Handlers>>
> => group.toLayer(build) as any

type HttpHandlerServices<R> =
  | Exclude<R, HttpRouter.Provided>
  | HttpRouter.Request.From<"Requires", Extract<R, HttpRouter.Provided>>

/**
 * Defines the service interface for an RPC server transport, responsible for receiving
 * encoded client messages, sending encoded responses, tracking clients, and
 * declaring transport capabilities.
 *
 * **When to use**
 *
 * Use to provide the transport boundary for RPC servers over HTTP, WebSocket,
 * workers, sockets, or custom protocols.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export class Protocol extends Context.Service<
  Protocol,
  {
    readonly run: (
      f: (clientId: number, data: FromClientEncoded) => Effect.Effect<void>
    ) => Effect.Effect<never>
    readonly disconnects: Queue.Dequeue<number>
    readonly send: (
      clientId: number,
      response: FromServerEncoded,
      transferables?: ReadonlyArray<globalThis.Transferable>
    ) => Effect.Effect<void>
    readonly end: (clientId: number) => Effect.Effect<void>
    readonly clientIds: Effect.Effect<ReadonlySet<number>>
    readonly initialMessage: Effect.Effect<Option.Option<unknown>>
    readonly supportsAck: boolean
    readonly supportsTransferables: boolean
    readonly supportsSpanPropagation: boolean
    readonly supportsNotifications: boolean
    /**
     * Builds the codec that fills the `unknown` holes of the protocol messages,
     * re-passed from the `RpcSerialization` backing this transport.
     */
    readonly codecFor: RpcSerialization.CodecFor
  }
>()("effect/rpc/RpcServer/Protocol") {
  /**
   * Creates a server protocol service from the supplied RPC implementation.
   *
   * @stability unstable
   * @since 4.0.0
   */
  static make = withRun<Protocol["Service"]>()
}

/**
 * Creates a server `Protocol` backed by the current `SocketServer`, accepting
 * socket connections and routing decoded RPC messages.
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolSocketServer: (options?: {
  /**
   * Closes a connection with code 1001 when no frame, pings included, arrives
   * for this long. Set it above the client's `pingInterval`. JSON-RPC clients
   * do not ping, so it can cut a slow request. Disabled by default.
   */
  readonly idleTimeout?: Duration.Input | undefined
}) => Effect.Effect<
  Protocol["Service"],
  never,
  RpcSerialization.RpcSerialization | SocketServer.SocketServer | Scope.Scope
> = Effect.fnUntraced(function*(options) {
  const server = yield* SocketServer.SocketServer
  const { onSocket, protocol } = yield* makeSocketProtocol(options)
  yield* Effect.forkScoped(
    server.run((socket) => Effect.scoped(onSocket(socket)))
  )
  return protocol
})

/**
 * RPC protocol that uses `SocketServer` for communication.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerProtocolSocketServer = (options?: {
  /**
   * Closes a connection with code 1001 when no frame, pings included, arrives
   * for this long. Set it above the client's `pingInterval`. JSON-RPC clients
   * do not ping, so it can cut a slow request. Disabled by default.
   */
  readonly idleTimeout?: Duration.Input | undefined
}): Layer.Layer<
  Protocol,
  never,
  RpcSerialization.RpcSerialization | SocketServer.SocketServer
> => Layer.effect(Protocol)(makeProtocolSocketServer(options))

/**
 * Creates a websocket server `Protocol` together with an HTTP effect that
 * upgrades the current request to a websocket and attaches it to the protocol.
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolWithHttpEffectWebsocket: (options?: {
  /**
   * Closes a connection with code 1001 when no frame, pings included, arrives
   * for this long. Set it above the client's `pingInterval`. JSON-RPC clients
   * do not ping, so it can cut a slow request. Disabled by default.
   */
  readonly idleTimeout?: Duration.Input | undefined
}) => Effect.Effect<
  {
    readonly protocol: Protocol["Service"]
    readonly httpEffect: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      Scope.Scope | HttpServerRequest.HttpServerRequest
    >
  },
  never,
  RpcSerialization.RpcSerialization
> = Effect.fnUntraced(function*(options) {
  const { onSocket, protocol } = yield* makeSocketProtocol(options)

  const httpEffect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    Scope.Scope | HttpServerRequest.HttpServerRequest
  > = Effect.gen(function*() {
    const request = yield* HttpServerRequest.HttpServerRequest
    const socket = yield* Effect.orDie(request.upgrade)
    yield* onSocket(socket, Object.entries(request.headers))
    return HttpServerResponse.empty()
  })

  return { protocol, httpEffect } as const
})

/**
 * Creates a websocket server `Protocol` and registers its upgrade handler as a
 * GET route on the current `HttpRouter`.
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolWebsocket: (options: {
  readonly path: HttpRouter.PathInput
  /**
   * Closes a connection with code 1001 when no frame, pings included, arrives
   * for this long. Set it above the client's `pingInterval`. JSON-RPC clients
   * do not ping, so it can cut a slow request. Disabled by default.
   */
  readonly idleTimeout?: Duration.Input | undefined
}) => Effect.Effect<
  Protocol["Service"],
  never,
  RpcSerialization.RpcSerialization | HttpRouter.HttpRouter
> = Effect.fnUntraced(function*(options) {
  const { httpEffect, protocol } = yield* makeProtocolWithHttpEffectWebsocket(options)
  const router = yield* HttpRouter.HttpRouter
  yield* router.add("GET", options.path, httpEffect)
  return protocol
})

/**
 * RPC protocol that uses WebSockets for communication.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerProtocolWebsocket = (options: {
  readonly path: HttpRouter.PathInput
  /**
   * Closes a connection with code 1001 when no frame, pings included, arrives
   * for this long. Set it above the client's `pingInterval`. JSON-RPC clients
   * do not ping, so it can cut a slow request. Disabled by default.
   */
  readonly idleTimeout?: Duration.Input | undefined
}): Layer.Layer<
  Protocol,
  never,
  RpcSerialization.RpcSerialization | HttpRouter.HttpRouter
> => {
  return Layer.effect(Protocol)(makeProtocolWebsocket(options))
}

/**
 * Creates an HTTP request/response server `Protocol` together with an HTTP
 * effect that decodes the current request and streams or returns encoded RPC
 * responses.
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolWithHttpEffect: (
  options?: {
    readonly streamBufferSize?: number | "unbounded" | undefined
  } | undefined
) => Effect.Effect<
  {
    readonly protocol: Protocol["Service"]
    readonly httpEffect: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      Scope.Scope | HttpServerRequest.HttpServerRequest
    >
  },
  never,
  RpcSerialization.RpcSerialization
> = Effect.fnUntraced(function*(options = {}) {
  const serialization = yield* RpcSerialization.RpcSerialization
  const { encodeDefectUnsafe } = defectCodecs(serialization.codecFor)
  const includesFraming = serialization.includesFraming
  const isBinary = !serialization.contentType.includes("json")

  const disconnects = yield* Queue.make<number>()
  let writeRequest!: (
    clientId: number,
    message: FromClientEncoded
  ) => Effect.Effect<void>

  let clientId = 0

  type Client = {
    readonly write: (bytes: FromServerEncoded) => Effect.Effect<void>
    readonly end: Effect.Effect<void>
  }
  const clients = new Map<number, Client>()
  const clientIds = new Set<number>()

  const encoder = new TextEncoder()

  const httpEffect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    Scope.Scope | HttpServerRequest.HttpServerRequest
  > = Effect.gen(function*() {
    const fiber = Fiber.getCurrent()!
    const request = Context.getUnsafe(fiber.context, HttpServerRequest.HttpServerRequest)
    const scope = Context.getUnsafe(fiber.context, Scope.Scope)
    const requestHeaders = Object.entries(request.headers)
    const data = yield* Effect.orDie<string | Uint8Array, any, never>(
      isBinary ? Effect.map(request.arrayBuffer, (buf) => new Uint8Array(buf)) : request.text
    )
    const id = clientId++
    const queue = yield* Queue.make<Uint8Array | FromServerEncoded, Cause.Done>({
      capacity: includesFraming && options.streamBufferSize !== "unbounded"
        ? options.streamBufferSize ?? 16
        : undefined
    })
    const parser = serialization.makeUnsafe()
    const requestIds: Array<RequestId> = []

    const offer = (data: Uint8Array | string) =>
      typeof data === "string" ? Queue.offer(queue, encoder.encode(data)) : Queue.offer(queue, data)
    const client: Client = {
      write: !includesFraming
        ? (response) =>
          // buffered responses cannot carry notifications, so they are dropped
          response._tag === "Request" && response.isNotification === true
            ? Effect.void
            : Queue.offer(queue, response)
        : (response) => {
          try {
            const encoded = parser.encode(response)
            if (encoded === undefined) return Effect.void
            return offer(encoded)
          } catch (cause) {
            return offer(parser.encode(ResponseDefectEncoded(encodeDefectUnsafe(cause)))!)
          }
        },
      end: Effect.andThen(Queue.end(queue), Queue.flush(queue))
    }

    // Ends an unfinished response, failing it with `cause` when given, and interrupts its requests.
    const terminate = (cause?: Cause.Cause<never>) =>
      Effect.suspend(() => {
        if (queue.state._tag === "Done") return Effect.void
        if (cause) Queue.failCauseUnsafe(queue, cause)
        Queue.shutdownUnsafe(queue)
        return Effect.forEach(
          requestIds,
          (requestId) => writeRequest(id, { _tag: "Interrupt", requestId }),
          { discard: true }
        )
      })
    yield* Scope.addFinalizerExit(scope, () => {
      clients.delete(id)
      clientIds.delete(id)
      Queue.offerUnsafe(disconnects, id)
      return terminate()
    })
    clients.set(id, client)
    clientIds.add(id)

    const dispatch = Effect.gen(function*() {
      // @effect-diagnostics-next-line tryCatchInEffectGen:off
      try {
        const decoded = parser.decode(data) as ReadonlyArray<FromClientEncoded>
        for (let i = 0; i < decoded.length; i++) {
          const message = decoded[i]
          if (message._tag === "Request") {
            requestIds.push(RequestId(message.id))
            ;(message as Types.Mutable<RequestEncoded>).headers = requestHeaders.concat(message.headers)
          }
          yield* writeRequest(id, message)
        }
      } catch (cause) {
        yield* client.write(ResponseDefectEncoded(encodeDefectUnsafe(cause)))
      }
      yield* writeRequest(id, constEof)
    })

    if (!includesFraming) {
      yield* dispatch
      // Allow request aborts during response waits without unmasking response construction.
      const responses = yield* Effect.interruptible(Queue.collect(queue))
      // Notification-only batches encode without a response body.
      const encoded = parser.encode(responses)
      return HttpServerResponse.text(encoded === undefined ? "" : encoded as string, {
        contentType: serialization.contentType
      })
    }

    // Dispatch concurrently so the bounded queue can drain; a failed dispatch fails the response.
    yield* Effect.forkIn(Effect.onError(dispatch, terminate), scope, { startImmediately: true })

    const initialChunk = yield* Effect.interruptible(Pull.catchDone(
      Queue.takeAll(queue as Queue.Dequeue<Uint8Array, Cause.Done>),
      () => Effect.succeed([])
    ))
    if (queue.state._tag === "Done") {
      // A failed dispatch may have completed the queue after the initial chunk was taken.
      yield* Pull.doneExitFromCause<Cause.Done>(queue.state.exit.cause)
      return HttpServerResponse.uint8Array(initialChunk.length === 1 ? initialChunk[0] : Bytes.concat(initialChunk), {
        contentType: serialization.contentType
      })
    }

    return HttpServerResponse.stream(
      Stream.fromArray(initialChunk).pipe(
        Stream.concat(
          Stream.fromQueue(queue as Queue.Dequeue<Uint8Array, Cause.Done>)
        )
      ),
      { contentType: serialization.contentType }
    )
  })

  const protocol = yield* Protocol.make((writeRequest_) => {
    writeRequest = writeRequest_
    return Effect.succeed({
      disconnects,
      send(clientId, response) {
        const client = clients.get(clientId)
        if (!client) return Effect.void
        return client.write(response)
      },
      end(clientId) {
        const client = clients.get(clientId)
        if (!client) return Effect.void
        return client.end
      },
      clientIds: Effect.sync(() => clientIds),
      initialMessage: Effect.succeedNone,
      supportsAck: false,
      supportsTransferables: false,
      supportsSpanPropagation: false,
      supportsNotifications: includesFraming,
      codecFor: serialization.codecFor
    })
  })

  return { protocol, httpEffect } as const
})

/**
 * Creates an HTTP server `Protocol` and registers its request handler as a POST
 * route on the current `HttpRouter`.
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolHttp: (options: {
  readonly path: HttpRouter.PathInput
  readonly streamBufferSize?: number | "unbounded" | undefined
}) => Effect.Effect<
  Protocol["Service"],
  never,
  RpcSerialization.RpcSerialization | HttpRouter.HttpRouter
> = Effect.fnUntraced(function*(options) {
  const { httpEffect, protocol } = yield* makeProtocolWithHttpEffect(options)
  const router = yield* HttpRouter.HttpRouter
  yield* router.add("POST", options.path, httpEffect)
  return protocol
})

/**
 * Provides a server `Protocol` that uses HTTP POST requests for RPC
 * communication.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerProtocolHttp = (options: {
  readonly path: HttpRouter.PathInput
  readonly streamBufferSize?: number | "unbounded" | undefined
}): Layer.Layer<Protocol, never, RpcSerialization.RpcSerialization | HttpRouter.HttpRouter> => {
  return Layer.effect(Protocol)(makeProtocolHttp(options))
}

/**
 * Starts an RPC server for a group and returns the HTTP request/response effect
 * that serves the non-websocket HTTP RPC protocol.
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */
export const toHttpEffect: <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
    readonly streamBufferSize?: number | "unbounded" | undefined
  } | undefined
) => Effect.Effect<
  Effect.Effect<HttpServerResponse.HttpServerResponse, never, Scope.Scope | HttpServerRequest.HttpServerRequest>,
  never,
  | Scope.Scope
  | RpcSerialization.RpcSerialization
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> = Effect.fnUntraced(function*<Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
    readonly streamBufferSize?: number | "unbounded" | undefined
  }
) {
  const { httpEffect, protocol } = yield* makeProtocolWithHttpEffect(options)
  yield* make(group, options).pipe(
    Effect.provideService(Protocol, protocol),
    Effect.forkScoped
  )
  // @effect-diagnostics-next-line returnEffectInGen:off
  return httpEffect
})

/**
 * Starts an RPC server for a group and returns the HTTP effect that upgrades
 * requests to the websocket RPC protocol.
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */
export const toHttpEffectWebsocket: <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
    /**
     * Closes a connection with code 1001 when no frame, pings included, arrives
     * for this long. Set it above the client's `pingInterval`. JSON-RPC clients
     * do not ping, so it can cut a slow request. Disabled by default.
     */
    readonly idleTimeout?: Duration.Input | undefined
  } | undefined
) => Effect.Effect<
  Effect.Effect<HttpServerResponse.HttpServerResponse, never, Scope.Scope | HttpServerRequest.HttpServerRequest>,
  never,
  | Scope.Scope
  | RpcSerialization.RpcSerialization
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> = Effect.fnUntraced(function*<Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onDisconnect?: ((clientId: number) => Effect.Effect<void>) | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
    readonly idleTimeout?: Duration.Input | undefined
  }
) {
  const { httpEffect, protocol } = yield* makeProtocolWithHttpEffectWebsocket(options)
  yield* make(group, options).pipe(
    Effect.provideService(Protocol, protocol),
    Effect.forkScoped
  )
  // @effect-diagnostics-next-line returnEffectInGen:off
  return httpEffect
})

/**
 * Creates a server `Protocol` that reads RPC messages from `Stdio.stdin` and
 * writes encoded responses to `Stdio.stdout`.
 *
 * **Details**
 *
 * The protocol serves a single client with id `0`. When stdout ends, the
 * fiber that created the protocol is interrupted with exit code `0`. When
 * writing to stdout fails, the failure is logged to stderr and the fiber is
 * interrupted with exit code `1`.
 *
 * `onStdinEnd` controls what happens when stdin ends. With `"drain"`, the
 * default, in-flight requests run to completion and their responses are
 * written before stdout ends. With `"interrupt"`, queued output is flushed
 * and stdout ends, stopping the server and interrupting in-flight requests.
 * Shutdown waits for their finalizers without sending further responses or
 * remote cancellation notifications. This stops the server rather than
 * reporting a client disconnect, so `onDisconnect` is not called.
 *
 * **Gotchas**
 *
 * With `"drain"`, a request that never completes, such as a long-running
 * tool call, keeps stdout open and the process alive after stdin ends.
 *
 * Interrupting the server does not wait for a stalled stdout. Responses that
 * have not been written yet can be discarded.
 *
 * Only the fiber that creates the protocol is interrupted. If that fiber has
 * already finished, as when the protocol is built inside `Layer.mergeAll`, the
 * application keeps running after stdout ends. Use {@link runStdio} when
 * completion matters.
 *
 * @see {@link runStdio} for an effect that completes when the session ends
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolStdio = Effect.fnUntraced(function*(options?: {
  readonly onStdinEnd?: "drain" | "interrupt" | undefined
}) {
  const { protocol, stdout } = yield* makeProtocolWithStdout(options)
  yield* forkStdioSession(stdout)
  return protocol
})

/**
 * Forks a stdio session in the current scope and interrupts the calling fiber
 * when it ends, with exit code `0` on success and `1` on failure.
 *
 * @internal
 */
export const forkStdioSession = <E, R>(session: Effect.Effect<void, E, R>) =>
  Effect.withFiber((fiber) =>
    session.pipe(
      Effect.onExit((exit) => {
        if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return Effect.void
        const interrupt = Fiber.interruptAs(
          fiber,
          undefined,
          Context.make(Runtime.InterruptExitCode, Exit.isSuccess(exit) ? 0 : 1)
        )
        return Effect.forkDetach(
          Exit.isSuccess(exit)
            ? interrupt
            // The interruption hides the failure, and stdout may be what failed.
            : Effect.logError(exit.cause).pipe(
              Effect.provideService(LogToStderr, true),
              Effect.ensuring(interrupt)
            ),
          { startImmediately: true }
        )
      }),
      Effect.forkScoped
    )
  )

// Opens when the server handling the current request shuts down.
const ServerStopped = Context.Reference<Latch.Latch | undefined>("effect/rpc/RpcServer/ServerStopped", {
  defaultValue: constUndefined
})

/**
 * Creates the stdio `Protocol` together with the effect that writes its
 * responses. `stdout` must be run once. It succeeds when the session ends and
 * fails when a write fails, which is not retried because the failed chunk has
 * already left the queue.
 *
 * @internal
 */
export const makeProtocolWithStdout = Effect.fnUntraced(function*(options?: {
  readonly onStdinEnd?: "drain" | "interrupt" | undefined
}) {
  const stdio = yield* Stdio
  const serialization = yield* RpcSerialization.RpcSerialization
  const { encodeDefectUnsafe } = defectCodecs(serialization.codecFor)
  const queue = yield* Queue.bounded<Uint8Array | string, Cause.Done>(8)
  const offer = (encoded: Uint8Array | string) =>
    Effect.withFiber((fiber) => {
      if (Queue.offerUnsafe(queue, encoded)) return Effect.void
      // Server shutdown must not wait for room in the queue.
      const stopped = fiber.getRef(ServerStopped)
      const write = Queue.offer(queue, encoded)
      return stopped ? Effect.raceFirst(write, stopped.await) : write
    })

  const protocol = yield* Protocol.make(Effect.fnUntraced(function*(writeRequest) {
    const errors: Array<unknown> = []
    const parser = serialization.makeUnsafe({ onDecodeError: (error) => errors.push(error) })
    const write = (response: FromServerEncoded) => {
      const encoded = parser.encode(response)
      return encoded === undefined ? Effect.void : offer(encoded)
    }

    yield* stdio.stdin.pipe(
      Stream.runForEach((data) => {
        let decoded: ReadonlyArray<FromClientEncoded> = []
        try {
          decoded = parser.decode(data) as ReadonlyArray<FromClientEncoded>
        } catch (cause) {
          errors.push(cause)
        }
        let i = 0
        const requests = decoded.length === 0 ? Effect.void : Effect.whileLoop({
          while: () => i < decoded.length,
          body: () => writeRequest(0, decoded[i++]),
          step: constVoid
        })
        if (errors.length === 0) return requests
        // Answer decode failures instead of failing, which would resubscribe to stdin and lose input.
        return Effect.andThen(
          Effect.forEach(
            errors.splice(0),
            (error) => write(ResponseDefectEncoded(encodeDefectUnsafe(error))),
            { discard: true }
          ),
          requests
        )
      }),
      Effect.sandbox,
      Effect.tapError(Effect.logError),
      Effect.retry(Schedule.spaced(500)),
      Effect.andThen(() => options?.onStdinEnd === "interrupt" ? Queue.end(queue) : writeRequest(0, constEof)),
      Effect.forkScoped
    )

    return {
      disconnects: yield* Queue.make<number>(),
      send: (_clientId, response) => write(response),
      end(_clientId) {
        return Queue.end(queue)
      },
      clientIds: Effect.succeed(new Set([0])),
      initialMessage: Effect.succeedNone,
      supportsAck: serialization.supportsControlMessages !== false,
      supportsTransferables: false,
      supportsSpanPropagation: true,
      supportsNotifications: true,
      codecFor: serialization.codecFor
    }
  }))

  return {
    protocol: Protocol.of({
      ...protocol,
      run: (f) =>
        Effect.suspend(() => {
          const stopped = Latch.makeUnsafe(false)
          // Handler contexts are cached by request context, so reuse it.
          let previous: Context.Context<never> | undefined
          let current!: Context.Context<never>
          const addStopped = (context: Context.Context<never>) => {
            if (context !== previous) {
              previous = context
              current = Context.add(context, ServerStopped, stopped)
            }
            return current
          }
          return Effect.ensuring(
            protocol.run((clientId, request) => Effect.updateContext(f(clientId, request), addStopped)),
            stopped.open
          )
        })
    }),
    stdout: Stream.fromQueue(queue).pipe(
      Stream.run(stdio.stdout()),
      // Release blocked writers, which would otherwise hold up server shutdown.
      Effect.ensuring(Queue.shutdown(queue))
    )
  }
})

/**
 * Provides a server `Protocol` that reads RPC messages from `Stdio.stdin` and
 * writes encoded responses to `Stdio.stdout`.
 *
 * **Details**
 *
 * `onStdinEnd` selects whether in-flight requests are drained (the default)
 * or interrupted when stdin ends. See {@link makeProtocolStdio} for the
 * shutdown sequence of each mode and when the application exits.
 *
 * **Gotchas**
 *
 * Merging this layer with others, as with `Layer.mergeAll` or an array passed
 * to `Layer.provide`, builds it in a child fiber, and the application keeps
 * running after the session ends. Use {@link runStdio} when completion matters.
 *
 * Interrupting the server does not wait for a stalled stdout. Responses that
 * have not been written yet can be discarded.
 *
 * @see {@link runStdio} for an effect that completes when the session ends
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerProtocolStdio = (options?: {
  readonly onStdinEnd?: "drain" | "interrupt" | undefined
}): Layer.Layer<
  Protocol,
  never,
  RpcSerialization.RpcSerialization | Stdio
> => Layer.effect(Protocol, makeProtocolStdio(options))

/**
 * Runs an RPC server over standard input and output until the session ends.
 *
 * **When to use**
 *
 * Use when a program needs to know when a stdio session has completed or why it
 * failed, or to exit when the client closes stdin.
 *
 * **Details**
 *
 * The effect succeeds once stdin has ended and stdout has finished writing, and
 * fails with the original `PlatformError` when writing to stdout fails.
 * `onStdinEnd` selects whether active requests are drained (the default) or
 * interrupted when stdin ends. In every case the effect waits for the
 * finalizers of interrupted handlers before it completes.
 *
 * stdout is reserved for protocol messages, so `Logger.LogToStderr` is set for
 * the session.
 *
 * **Gotchas**
 *
 * With the default `"drain"`, a request that never completes keeps the session
 * open after the client closes stdin. Interrupting the effect discards responses
 * that have not been written yet.
 *
 * Layers provided to this effect need `Logger.LogToStderr` set separately.
 *
 * **Example** (Exiting when the client closes stdin)
 *
 * ```ts
 * import { NodeRuntime, NodeStdio } from "@effect/platform-node"
 * import { Effect, Schema } from "effect"
 * import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc"
 *
 * const Group = RpcGroup.make(Rpc.make("Ping", { success: Schema.String }))
 *
 * const Handlers = Group.toLayer({
 *   Ping: () => Effect.succeed("pong")
 * })
 *
 * const program = RpcServer.runStdio(Group).pipe(
 *   Effect.provide([Handlers, RpcSerialization.layerNdjson, NodeStdio.layer])
 * )
 *
 * NodeRuntime.runMain(program)
 * ```
 *
 * @see {@link layerProtocolStdio} for the `Protocol` layer
 * @see {@link make} for running over an existing `Protocol`
 *
 * @stability unstable
 * @category running
 * @since 4.2.2
 */
export const runStdio = <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  options?: {
    readonly disableTracing?: boolean | undefined
    readonly spanPrefix?: string | undefined
    readonly spanAttributes?: Record<string, unknown> | undefined
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly onInvalidRequest?: ((invalid: InvalidRequest) => Effect.Effect<void>) | undefined
    readonly onStdinEnd?: "drain" | "interrupt" | undefined
  }
): Effect.Effect<
  void,
  PlatformError,
  | RpcSerialization.RpcSerialization
  | Stdio
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> =>
  makeProtocolWithStdout(options).pipe(
    // Racing interrupts both sides together, so a stalled stdout cannot hold up handler cleanup.
    Effect.flatMap(({ protocol, stdout }) =>
      Effect.raceFirst(stdout, Effect.provideService(make(group, options), Protocol, protocol))
    ),
    Effect.scoped,
    Effect.provideService(LogToStderr, true)
  )

/**
 * Creates a server `Protocol` backed by `WorkerRunnerPlatform`, routing worker
 * messages to the RPC server and server responses back to workers.
 *
 * @stability unstable
 * @category protocols
 * @since 4.0.0
 */
export const makeProtocolWorkerRunner: Effect.Effect<
  Protocol["Service"],
  WorkerError,
  WorkerRunner.WorkerRunnerPlatform | Scope.Scope
> = Protocol.make(Effect.fnUntraced(function*(writeRequest) {
  const fiber = Fiber.getCurrent()!
  const runner = yield* WorkerRunner.WorkerRunnerPlatform
  const backing = yield* runner.start<FromServerEncoded, FromClientEncoded | InitialMessage.Encoded>()
  const initialMessage = yield* Deferred.make<unknown>()
  const clientIds = new Set<number>()
  const disconnects = yield* Queue.make<number>()

  yield* backing.run((clientId, message) => {
    clientIds.add(clientId)
    if (message._tag === "InitialMessage") {
      return Deferred.succeed(initialMessage, message.value)
    }
    return writeRequest(clientId, message)
  }).pipe(
    Effect.tapCause(Effect.logError),
    Effect.onExit(() =>
      Effect.sync(() => {
        fiber.currentDispatcher.scheduleTask(() => fiber.interruptUnsafe(fiber.id), 0)
      })
    ),
    Effect.forkScoped
  )

  if (backing.disconnects) {
    yield* Queue.take(backing.disconnects).pipe(
      Effect.tap((clientId) => {
        clientIds.delete(clientId)
        return Queue.offer(disconnects, clientId)
      }),
      Effect.forever,
      Effect.forkScoped
    )
  }

  return {
    disconnects,
    send: backing.send,
    end(_clientId) {
      return Effect.void
    },
    clientIds: Effect.sync(() => clientIds),
    initialMessage: Effect.asSome(Deferred.await(initialMessage)),
    supportsAck: true,
    supportsTransferables: true,
    supportsSpanPropagation: true,
    supportsNotifications: true,
    // Worker protocols use structured clone, so they do not depend on
    // `RpcSerialization`. A binary worker protocol is a separate protocol.
    codecFor: Schema.toCodecJson as RpcSerialization.CodecFor
  }
}))

/**
 * Provides a server `Protocol` backed by the current `WorkerRunnerPlatform`.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerProtocolWorkerRunner: Layer.Layer<
  Protocol,
  WorkerError,
  WorkerRunner.WorkerRunnerPlatform
> = Layer.effect(Protocol)(makeProtocolWorkerRunner)

// internal

const makeSocketProtocol = Effect.fnUntraced(function*(options?: {
  readonly idleTimeout?: Duration.Input | undefined
}) {
  const serialization = yield* RpcSerialization.RpcSerialization
  const idleTimeout = options?.idleTimeout === undefined ? undefined : Duration.fromInputUnsafe(options.idleTimeout)
  const idleNanos = idleTimeout !== undefined && Duration.isFinite(idleTimeout) && Duration.isPositive(idleTimeout)
    ? Duration.toNanosUnsafe(idleTimeout)
    : undefined
  const { encodeDefectUnsafe } = defectCodecs(serialization.codecFor)
  const disconnects = yield* Queue.make<number>()

  let clientId = 0
  const clients = new Map<number, {
    readonly write: (bytes: FromServerEncoded) => Effect.Effect<void>
  }>()
  const clientIds = new Set<number>()

  let writeRequest!: (clientId: number, message: FromClientEncoded) => Effect.Effect<void>

  const onSocket = Effect.fnUntraced(function*(socket: Socket.Socket, headers?: ReadonlyArray<[string, string]>) {
    const scope = yield* Effect.scope
    const parser = serialization.makeUnsafe()
    const id = clientId++
    yield* Scope.addFinalizerExit(scope, () => {
      clients.delete(id)
      clientIds.delete(id)
      return Queue.offer(disconnects, id)
    })

    const writer = yield* socket.writer
    const clock = idleNanos === undefined ? undefined : yield* Clock.Clock
    // Undefined while the reader is busy. A reader write waits on the peer, so it counts as idle.
    let reader: Fiber.Fiber<unknown, unknown> | undefined
    let idleSince = clock?.monotonicTimeNanosUnsafe()
    const busy = Effect.sync(() => {
      idleSince = undefined
    })
    const writeSocket = (chunk: Uint8Array | string | Socket.CloseEvent) =>
      reader === undefined
        ? writer.write(chunk)
        : Effect.withFiber((fiber) => {
          if (fiber !== reader) return writer.write(chunk)
          idleSince = clock!.monotonicTimeNanosUnsafe()
          return Effect.ensuring(writer.write(chunk), busy)
        })
    const write = (response: FromServerEncoded) => {
      try {
        const encoded = parser.encode(response)
        if (encoded === undefined) {
          return Effect.void
        }
        return Effect.orDie(writeSocket(encoded))
      } catch (cause) {
        // Only the request the response belongs to fails.
        return Effect.die(cause)
      }
    }
    clients.set(id, { write })
    clientIds.add(id)

    const processData = (data: Uint8Array | string): Effect.Effect<void, Socket.SocketError> => {
      try {
        const decoded = parser.decode(data) as ReadonlyArray<FromClientEncoded>
        if (decoded.length === 0) return Effect.void
        let i = 0
        return Effect.whileLoop({
          while: () => i < decoded.length,
          body() {
            const message = decoded[i++]
            if (message._tag === "Request" && headers) {
              ;(message as Types.Mutable<RequestEncoded>).headers = headers.concat(message.headers)
            }
            return writeRequest(id, message)
          },
          step: constVoid
        })
      } catch (cause) {
        // Best effort, so the connection still closes if the defect cannot be sent.
        const sendDefect = Effect.ignoreCause(
          Effect.suspend(() => write(ResponseDefectEncoded(encodeDefectUnsafe(cause))))
        )
        return Effect.logError("Error decoding RPC message", cause).pipe(
          Effect.andThen(sendDefect),
          Effect.andThen(
            // The rest of the stream cannot be framed after a rejected frame.
            Predicate.isTagged(cause, "MaxBufferSizeExceeded")
              ? Effect.andThen(
                Effect.ignore(writeSocket(new Socket.CloseEvent(1009, String(cause)))),
                Effect.fail(new Socket.SocketError({ reason: new Socket.SocketCloseError({ code: 1009 }) }))
              )
              : Effect.void
          )
        )
      }
    }

    const read = Effect.gen(function*() {
      if (clock !== undefined) reader = yield* Effect.fiber
      const { pull } = yield* socket.reader
      while (true) {
        const frames = yield* pull
        idleSince = undefined
        for (let i = 0; i < frames.length; i++) {
          yield* processData(frames[i])
        }
        if (clock !== undefined) idleSince = clock.monotonicTimeNanosUnsafe()
      }
    }).pipe(
      Effect.catchReason("SocketError", "SocketCloseError", (_) => Effect.void),
      Effect.orDie,
      Effect.annotateLogs({ module: "RpcServer", method: "makeSocketProtocol" })
    )
    if (idleNanos === undefined || clock === undefined) return yield* read

    const idle: Effect.Effect<void> = Effect.suspend(() => {
      const remaining = idleSince === undefined ? idleNanos : idleSince + idleNanos - clock.monotonicTimeNanosUnsafe()
      return remaining > 0 ? Effect.flatMap(clock.sleep(Duration.nanos(remaining)), () => idle) : Effect.void
    })
    yield* Effect.raceFirst(
      read,
      Effect.andThen(idle, Effect.ignore(writer.write(new Socket.CloseEvent(1001, "Idle timeout"))))
    )
  })

  const protocol = yield* Protocol.make((writeRequest_) => {
    writeRequest = writeRequest_
    return Effect.succeed({
      disconnects,
      send: (clientId, response) => {
        const client = clients.get(clientId)
        if (!client) return Effect.void
        return Effect.orDie(client.write(response))
      },
      end(_clientId) {
        return Effect.void
      },
      clientIds: Effect.sync(() => clientIds),
      initialMessage: Effect.succeedNone,
      supportsAck: serialization.supportsControlMessages !== false,
      supportsTransferables: false,
      supportsSpanPropagation: true,
      supportsNotifications: true,
      codecFor: serialization.codecFor
    })
  })

  return { protocol, onSocket } as const
})
