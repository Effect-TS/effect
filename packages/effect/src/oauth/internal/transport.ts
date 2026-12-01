import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as FetchHttpClient from "../../http/FetchHttpClient.ts"
import * as HttpClient from "../../http/HttpClient.ts"
import type * as HttpClientRequest from "../../http/HttpClientRequest.ts"
import * as Predicate from "../../Predicate.ts"
import * as Redacted from "../../Redacted.ts"
import * as Schema from "../../Schema.ts"
import * as Stream from "../../Stream.ts"
import * as OAuthError from "../OAuthError.ts"
import * as V from "./validation.ts"

const utf8Decoder = new TextDecoder("utf-8", { fatal: true })

/** @internal */
export interface Options {
  readonly timeoutMs: number
  readonly maxResponseBytes: number
}

const mergeRequestInit = (
  existing: globalThis.RequestInit | undefined
): globalThis.RequestInit => ({
  ...existing,
  // Workers supports manual redirects; the status check below rejects them.
  redirect: "manual",
  credentials: "omit",
  cache: "no-store"
})

const sanitizeTransportCause = (error: unknown): unknown => {
  if (
    Predicate.isObject(error) &&
    (error as { readonly _tag?: unknown })._tag === "HttpClientError"
  ) {
    const reason = (error as { readonly reason?: unknown }).reason

    const reasonTag = Predicate.isObject(reason) && typeof (reason as { readonly _tag?: unknown })._tag === "string"
      ? (reason as { readonly _tag: string })._tag
      : undefined

    return reasonTag === undefined
      ? { _tag: "HttpClientError" }
      : { _tag: "HttpClientError", reason: reasonTag }
  }

  return undefined
}

const transportFailed = (
  endpoint: OAuthError.TransportFailed["endpoint"],
  description: string,
  options?: { readonly status?: number | undefined; readonly cause?: unknown }
): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.TransportFailed({
      endpoint,
      description,
      ...(options?.status === undefined ? {} : { status: options.status }),
      ...(options?.cause === undefined ? {} : { cause: options.cause })
    })
  })

const concatChunks = (chunks: ReadonlyArray<Uint8Array>, totalBytes: number): Uint8Array => {
  if (chunks.length === 0) return new Uint8Array(0)
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/**
 * Caller supplies a nonretrying, nonredirecting HttpClient. Each body and socket
 * belongs to this request's Scope; cancellation reaches the entire body read.
 *
 * @internal
 */
export const request = Effect.fnUntraced(
  function*(
    client: HttpClient.HttpClient,
    request: HttpClientRequest.HttpClientRequest,
    options: Options,
    endpoint: OAuthError.TransportFailed["endpoint"]
  ) {
    const response = yield* HttpClient.withScope(client).execute(request)

    if (response.url !== request.url || (response.status >= 300 && response.status < 400)) {
      return yield* transportFailed(
        endpoint,
        "Redirects and unexpected response URLs are not allowed",
        {
          status: response.status
        }
      )
    }
    if (response.status >= 500) {
      return yield* transportFailed(endpoint, "Upstream endpoint returned a server error", {
        status: response.status
      })
    }
    const announced = response.headers["content-length"]

    if (
      announced !== undefined &&
      (!/^\d+$/u.test(announced) || Number(announced) > options.maxResponseBytes)
    ) {
      return yield* transportFailed(endpoint, "Response body exceeds maximum allowed size", {
        status: response.status
      })
    }

    const chunks: Array<Uint8Array> = []
    const totalBytes = yield* Stream.runFoldEffect(
      response.stream,
      () => 0,
      (length, chunk) => {
        const nextLength = length + chunk.byteLength
        if (nextLength > options.maxResponseBytes) {
          return Effect.fail(
            transportFailed(endpoint, "Response body exceeds maximum allowed size", {
              status: response.status
            })
          )
        }
        if (chunk.byteLength > 0) chunks.push(chunk)
        return Effect.succeed(nextLength)
      }
    ).pipe(
      Effect.catchCauseIf(
        (cause) =>
          cause.reasons.length > 0 &&
          cause.reasons.every(
            (reason) =>
              Cause.isFailReason(reason) &&
              reason.error._tag === "HttpClientError" &&
              reason.error.reason._tag === "EmptyBodyError"
          ),
        () => Effect.succeed(0)
      )
    )

    return {
      status: response.status,
      contentType: response.headers["content-type"] ?? null,
      wwwAuthenticate: response.headers["www-authenticate"] ?? null,
      bytes: Redacted.make(concatChunks(chunks, totalBytes))
    }
  },
  (effect, _client, _request, options, endpoint) =>
    Effect.suspend(() => {
      let failure: Cause.Cause<OAuthError.OAuthError> | undefined

      return Effect.flatMap(Effect.context<never>(), (context) =>
        effect.pipe(
          Effect.scoped,
          Effect.provideService(
            FetchHttpClient.RequestInit,
            mergeRequestInit(Context.getOrUndefined(context, FetchHttpClient.RequestInit))
          ),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.catchCause((cause) =>
            Effect.failCause(
              Cause.map(cause, (error) =>
                OAuthError.isOAuthError(error)
                  ? error
                  : transportFailed(endpoint, "HTTP transport request failed", {
                    cause: sanitizeTransportCause(error)
                  }))
            )
          ),
          // timeoutOrElse joins its loser but discards that Exit. Retain cleanup
          // failures before the race, including when the caller cancels the race.
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) failure = exit.cause
            })
          ),
          Effect.timeoutOrElse({
            duration: options.timeoutMs,
            orElse: () => {
              const timeout = transportFailed(endpoint, "HTTP request timed out")

              return Effect.failCause(
                failure === undefined
                  ? Cause.fail(timeout)
                  : Cause.combine(Cause.fail(timeout), failure)
              )
            }
          }),
          Effect.onInterrupt(() => (failure === undefined ? Effect.void : Effect.failCause(failure)))
        ))
    })
)

/** @internal */
export const isJson = (contentType: string | null) =>
  contentType?.split(";", 1)[0]?.trim().toLowerCase() === "application/json"

const jsonError = (
  endpoint: OAuthError.TransportFailed["endpoint"],
  status: number,
  description: string
): OAuthError.OAuthError =>
  endpoint === "discovery" || endpoint === "jwks"
    ? transportFailed(endpoint, description, { status })
    : new OAuthError.OAuthError({
      reason: new OAuthError.InvalidResponse({ endpoint, status, description })
    })

/** @internal */
export const json = Effect.fnUntraced(function*(
  response: Effect.Success<ReturnType<typeof request>>,
  endpoint: OAuthError.TransportFailed["endpoint"]
) {
  if (!isJson(response.contentType)) {
    return yield* jsonError(endpoint, response.status, "Expected application/json response")
  }

  const bytes = yield* V.reveal(
    response.bytes,
    () => jsonError(endpoint, response.status, "Response body is unavailable")
  )

  const text = yield* Effect.try({
    try: () => utf8Decoder.decode(bytes),
    catch: () => jsonError(endpoint, response.status, "Response body is not valid UTF-8")
  })

  const body = yield* V.decode(
    Json,
    text,
    () => jsonError(endpoint, response.status, "Response body is not a bounded JSON object")
  )

  return {
    status: response.status,
    contentType: response.contentType,
    body: Redacted.make(body)
  }
})

const Json = Schema.fromJsonString(V.JsonObject)

/**
 * Capture the installed `HttpClient` and any explicitly provided `Fetch` or
 * `RequestInit` without snapshotting `globalThis.fetch` when `Fetch` was not
 * provided in context.
 *
 * @internal
 */
export const capture = Effect.gen(function*() {
  const client = yield* HttpClient.HttpClient
  const context = yield* Effect.context<never>()
  const capturedFetch = Context.getOrUndefined(context, FetchHttpClient.Fetch)
  const capturedInit = Context.getOrUndefined(context, FetchHttpClient.RequestInit)

  return HttpClient.transformResponse(client, (effect) =>
    Effect.flatMap(Effect.context<never>(), (callContext) => {
      const callInit = Context.getOrUndefined(callContext, FetchHttpClient.RequestInit)
      const mergedInit = mergeRequestInit(
        capturedInit === undefined
          ? callInit
          : callInit === undefined
          ? capturedInit
          : { ...capturedInit, ...callInit }
      )

      let next = effect.pipe(
        Effect.provideService(FetchHttpClient.RequestInit, mergedInit),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false)
      )

      if (
        capturedFetch !== undefined &&
        Context.getOrUndefined(callContext, FetchHttpClient.Fetch) === undefined
      ) {
        next = Effect.provideService(next, FetchHttpClient.Fetch, capturedFetch)
      }

      return next
    }))
})
