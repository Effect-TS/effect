/**
 * Declares middleware for schema-driven HTTP APIs.
 *
 * HTTP API middleware wraps endpoint execution on the server and, when the API
 * requires it, can also wrap requests made by generated clients. It is used for
 * cross-cutting behavior that belongs to the API contract, such as
 * authentication, authorization, logging, tracing, rate limiting,
 * request-scoped services, schema-error handling, and client request
 * decoration. This module defines the middleware service keys and helpers used
 * by `HttpApi` declarations.
 *
 * @stability unstable
 * @since 4.0.0
 */
/** @effect-diagnostics floatingEffect:skip-file */
/** @effect-diagnostics classSelfMismatch:off */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as ErrorReporter from "../ErrorReporter.ts"
import type * as HttpClientError from "../http/HttpClientError.ts"
import type * as HttpClientRequest from "../http/HttpClientRequest.ts"
import type * as HttpClientResponse from "../http/HttpClientResponse.ts"
import type * as HttpRouter from "../http/HttpRouter.ts"
import * as HttpServerRespondable from "../http/HttpServerRespondable.ts"
import type { HttpServerResponse } from "../http/HttpServerResponse.ts"
import { getStackTraceLimit, setStackTraceLimit } from "../internal/stackTraceLimit.ts"
import * as Layer from "../Layer.ts"
import { hasProperty } from "../Predicate.ts"
import type * as Schema from "../Schema.ts"
import * as SchemaIssue from "../SchemaIssue.ts"
import { Scope } from "../Scope.ts"
import type { unhandled, UnionToIntersection } from "../Types.ts"
import type * as HttpApiEndpoint from "./HttpApiEndpoint.ts"
import { BadRequestProblem, HttpApiSchemaError, InternalServerErrorProblem } from "./HttpApiError.ts"
import type * as HttpApiGroup from "./HttpApiGroup.ts"
import type * as HttpApiSecurity from "./HttpApiSecurity.ts"
import { securityEncode } from "./internal/securityEncode.ts"
import type * as OpenApi from "./OpenApi.ts"

const TypeId = "~effect/http-api/HttpApiMiddleware"

const SecurityTypeId = "~effect/http-api/HttpApiMiddleware/Security"

/**
 * Returns `true` when an HTTP API middleware service is security middleware.
 *
 * @stability unstable
 * @category guards
 * @since 4.0.0
 */
export const isSecurity = (u: AnyService): u is AnyServiceSecurity => hasProperty(u, SecurityTypeId)

type ErrorConstraint = Schema.Top | ReadonlyArray<Schema.Top>

type ErrorSchemaFromConstraint<E> = E extends ReadonlyArray<Schema.Constraint> ? E[number]
  : E extends Schema.Constraint ? E
  : never

/**
 * Server-side middleware function for an HTTP API endpoint.
 *
 * **Details**
 *
 * It receives the endpoint response effect and endpoint/group metadata, and returns
 * a new response effect that may require additional services and fail with the
 * middleware's declared error schema. `mergedAnnotations` holds the API, group,
 * and endpoint annotations, where the endpoint's values win over the group's and
 * the group's over the API's.
 *
 * When the middleware declares `handles`, the response effect can also fail with
 * those errors and the middleware must catch them.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type HttpApiMiddleware<Provides, E extends ErrorConstraint, Requires, Handles = never> = (
  httpEffect: Effect.Effect<HttpServerResponse, unhandled | Handles, Provides>,
  options: {
    readonly endpoint: HttpApiEndpoint.Top
    readonly group: HttpApiGroup.Top
    readonly mergedAnnotations: Context.Context<never>
  }
) => Effect.Effect<HttpServerResponse, unhandled | ErrorSchemaFromConstraint<E>["Type"], Requires | HttpRouter.Provided>

/**
 * Server-side middleware implementations for one or more security schemes.
 *
 * **Details**
 *
 * Each property handles the credential decoded for that scheme and wraps the
 * endpoint response effect with the middleware's declared requirements and errors.
 * `mergedAnnotations` holds the API, group, and endpoint annotations, where the
 * endpoint's values win over the group's and the group's over the API's.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type HttpApiMiddlewareSecurity<
  Security extends Record<string, HttpApiSecurity.HttpApiSecurity>,
  Provides,
  E extends ErrorConstraint,
  Requires
> = {
  readonly [K in keyof Security]: (
    httpEffect: Effect.Effect<HttpServerResponse, unhandled, Provides>,
    options: {
      readonly credential: HttpApiSecurity.HttpApiSecurity.Type<Security[K]>
      readonly endpoint: HttpApiEndpoint.Top
      readonly group: HttpApiGroup.Top
      readonly mergedAnnotations: Context.Context<never>
    }
  ) => Effect.Effect<
    HttpServerResponse,
    unhandled | ErrorSchemaFromConstraint<E>["Type"],
    Requires | HttpRouter.Provided
  >
}

/**
 * Client-side middleware function for generated HTTP API clients.
 *
 * **Details**
 *
 * It receives endpoint/group metadata, the outgoing request, and a `next` function
 * for continuing the request pipeline.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface HttpApiMiddlewareClient<_E, CE, R> {
  (options: {
    readonly endpoint: HttpApiEndpoint.Top
    readonly group: HttpApiGroup.Top
    readonly request: HttpClientRequest.HttpClientRequest
    readonly next: (
      request: HttpClientRequest.HttpClientRequest
    ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>
  }): Effect.Effect<HttpClientResponse.HttpClientResponse, CE | HttpClientError.HttpClientError, R>
}

/**
 * Client-side service marker required when a middleware declares `requiredForClient`.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export interface ForClient<Id> {
  readonly _: unique symbol
  readonly id: Id
}

/**
 * Describes in OpenAPI how a middleware without `security` protects its endpoints.
 *
 * **Details**
 *
 * - `schemes` declares the security schemes by name, either as `HttpApiSecurity`
 *   values or as plain OpenAPI security scheme objects.
 * - `requirements` receives the merged API, group, and endpoint annotations, and
 *   returns the alternatives that let a request in. Every scheme within one
 *   alternative is required, and `{}` makes authentication optional. An empty list
 *   adds no requirement. Without `requirements`, each scheme is an alternative.
 *
 * Scopes are only emitted for `oauth2` and `openIdConnect` schemes. Scopes that an
 * `oauth2` scheme does not list in any of its `flows` are added to every flow in the
 * generated document with an empty description.
 *
 * **Gotchas**
 *
 * This only affects the generated document. The middleware implementation has to
 * enforce what it describes. `OpenApi.fromApi` throws when a requirement names a
 * scheme that `schemes` does not declare.
 *
 * @see {@link Service} to attach this description to a middleware
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface OpenApiSecurity {
  readonly schemes: Readonly<Record<string, HttpApiSecurity.HttpApiSecurity | OpenApi.OpenAPISecurityScheme>>
  readonly requirements?:
    | ((mergedAnnotations: Context.Context<never>) => ReadonlyArray<Readonly<Record<string, ReadonlyArray<string>>>>)
    | undefined
}

/**
 * Base service key shape for HTTP API middleware services, including provided services, declared error schemas, and client requirements.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export interface AnyService extends Context.Key<any, any> {
  readonly [TypeId]: typeof TypeId
  readonly provides: any
  readonly error: ReadonlySet<Schema.Top>
  readonly requiredForClient: boolean
  readonly openApiSecurity: OpenApiSecurity | undefined
  readonly "~ClientError": any
}

/**
 * Middleware service key shape for security middleware, including the security schemes handled by the service.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export interface AnyServiceSecurity extends AnyService {
  readonly [SecurityTypeId]: typeof SecurityTypeId
  readonly security: Record<string, HttpApiSecurity.HttpApiSecurity>
}

/**
 * Type-level identifier carried by middleware services to track provided services, required services, errors, handled errors, client errors, and client requirements.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export interface AnyId {
  readonly [TypeId]: {
    readonly provides: any
    readonly requires: any
    readonly error: ErrorConstraint
    readonly clientError: any
    readonly requiredForClient: boolean
    readonly handles: any
  }
}

/**
 * Extracts the services provided by a middleware identifier.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type Provides<A> = A extends { readonly [TypeId]: { readonly provides: infer P } } ? P : never

/**
 * Extracts the services required to run a middleware implementation.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type Requires<A> = A extends { readonly [TypeId]: { readonly requires: infer R } } ? R : never

/**
 * Extracts the errors that a middleware catches from the handlers behind it.
 *
 * @see {@link Error} for the errors that a middleware can produce
 * @stability unstable
 * @category utility types
 * @since 4.3.0
 */
export type Handles<A> = A extends { readonly [TypeId]: { readonly handles: infer H } } ? H : never

/**
 * Applies a middleware's service changes to an existing requirement type by removing services it provides and adding services it requires.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type ApplyServices<A extends AnyId, R> = Exclude<R, Provides<A>> | Requires<A>

/**
 * Extracts the schema or schema union used for errors declared by a middleware identifier.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type ErrorSchema<A> = A extends { readonly [TypeId]: { readonly error: infer E } } ? ErrorSchemaFromConstraint<E>
  : never

/**
 * Extracts the decoded error type declared by a middleware identifier.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type Error<A> = ErrorSchema<A>["Type"]

/**
 * Extracts the client-side error type for middleware that is required on generated clients.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type ClientError<A> = A extends {
  readonly [TypeId]: {
    readonly clientError: infer CE
    readonly requiredForClient: true
  }
} ? CE
  : never

/**
 * Computes the client-side service marker required for middleware that must also run in generated clients.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type MiddlewareClient<A> = A extends {
  readonly [TypeId]: {
    readonly requiredForClient: true
  }
} ? ForClient<A>
  : never

/**
 * Extracts the schema services required to encode errors declared by a middleware identifier.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type ErrorServicesEncode<A> = ErrorSchema<A>["EncodingServices"]

/**
 * Extracts the schema services required to decode errors declared by a middleware identifier.
 *
 * @stability unstable
 * @category utility types
 * @since 4.0.0
 */
export type ErrorServicesDecode<A> = ErrorSchema<A>["DecodingServices"]

type ConfigHandles<Config> = Config extends { readonly handles: infer H } ? H : never

/**
 * Class type produced by `Service` for an HTTP API middleware service.
 *
 * **Details**
 *
 * It combines a `Context.Service` class with the middleware metadata used by
 * endpoints, builders, and generated clients.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export type ServiceClass<
  Self,
  Id extends string,
  Config extends {
    requires: any
    provides: any
    error: ErrorConstraint
    clientError: any
    requiredForClient: boolean
    security: Record<string, HttpApiSecurity.HttpApiSecurity>
    handles?: any
  },
  Service = ([Config["security"]] extends [never] ? HttpApiMiddleware<
      Config["provides"],
      Config["error"],
      Config["requires"],
      ConfigHandles<Config>
    >
    : HttpApiMiddlewareSecurity<Config["security"], Config["provides"], Config["error"], Config["requires"]>)
> =
  & Context.Service<Self, Service>
  & {
    new(_: never): Context.ServiceClass.Shape<Id, Service> & {
      readonly [TypeId]: {
        readonly error: Config["error"]
        readonly requires: Config["requires"]
        readonly provides: Config["provides"]
        readonly clientError: Config["clientError"]
        readonly requiredForClient: Config["requiredForClient"]
        readonly handles: ConfigHandles<Config>
      }
    }
    readonly [TypeId]: typeof TypeId
    readonly error: ReadonlySet<Schema.Top>
    readonly requiredForClient: Config["requiredForClient"]
    readonly openApiSecurity: OpenApiSecurity | undefined
    readonly "~ClientError": Config["clientError"]
  }
  & ([keyof Config["security"]] extends [never] ? {} : {
    readonly [SecurityTypeId]: typeof SecurityTypeId
    readonly security: Config["security"]
  })

/**
 * Creates a `Context.Service` class for an HTTP API middleware implementation.
 *
 * **When to use**
 *
 * Use when you need an HTTP API middleware service whose configuration declares
 * required services, provided services, typed error schemas, handled errors,
 * security schemes, client errors, or a matching client middleware requirement.
 *
 * **Details**
 *
 * - `handles` lists errors that the middleware catches. Handlers behind it may
 *   fail with them without declaring them on the endpoint.
 * - `openApiSecurity` describes a middleware that authenticates requests without
 *   `security` in the generated OpenAPI document.
 *
 * Neither can be combined with `security`.
 *
 * **Example** (Handling an error that handlers fail with)
 *
 * ```ts
 * import { Data, Effect, Layer, Schema } from "effect"
 * import { HttpServerResponse } from "effect/http"
 * import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api"
 *
 * class PlanRequired extends Data.TaggedError("PlanRequired")<{
 *   readonly plan: string
 * }> {}
 *
 * class Billing extends HttpApiMiddleware.Service<Billing, {
 *   handles: PlanRequired
 * }>()("app/Billing") {}
 *
 * const BillingLayer = Layer.succeed(Billing)((httpEffect) =>
 *   Effect.catchTag(httpEffect, "PlanRequired", ({ plan }) =>
 *     Effect.succeed(HttpServerResponse.text(`Requires the ${plan} plan`, { status: 402 })))
 * )
 *
 * const Api = HttpApi.make("api").add(
 *   HttpApiGroup.make("reports").add(
 *     HttpApiEndpoint.get("export", "/export", { success: Schema.String }).middleware(Billing)
 *   )
 * )
 *
 * const ReportsLayer = HttpApiBuilder.group(Api, "reports", (handlers) =>
 *   handlers.handle("export", () => Effect.fail(new PlanRequired({ plan: "pro" })))
 * ).pipe(Layer.provide(BillingLayer))
 * ```
 *
 * @see {@link OpenApiSecurity} for the options of `openApiSecurity`
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Service = <
  Self,
  Config extends {
    requires?: any
    provides?: any
    clientError?: any
    handles?: any
  } = { requires: never; provides: never; clientError: never }
>(): <
  const Id extends string,
  const Error extends ErrorConstraint = never,
  const Security extends Record<string, HttpApiSecurity.HttpApiSecurity> = never,
  RequiredForClient extends boolean = false
>(
  id: Id,
  options?: {
    readonly error?: Error | undefined
    readonly security?: (Security & ([ConfigHandles<Config>] extends [never] ? unknown : never)) | undefined
    readonly requiredForClient?: RequiredForClient | undefined
    readonly openApiSecurity?: ([Security] extends [never] ? OpenApiSecurity : never) | undefined
  } | undefined
) => ServiceClass<Self, Id, {
  requires: "requires" extends keyof Config ? Config["requires"] : never
  provides: "provides" extends keyof Config ? Config["provides"] : never
  error: Error
  clientError: "clientError" extends keyof Config ? Config["clientError"] : never
  requiredForClient: RequiredForClient
  security: Security
  handles: ConfigHandles<Config>
}> =>
(
  id: string,
  options?: {
    readonly security?: Record<string, HttpApiSecurity.HttpApiSecurity> | undefined
    readonly error?: ErrorConstraint | undefined
    readonly requiredForClient?: boolean | undefined
    readonly openApiSecurity?: OpenApiSecurity | undefined
  } | undefined
) => {
  const limit = getStackTraceLimit()
  let creationError: globalThis.Error | undefined
  if (limit !== 0) {
    setStackTraceLimit(2)
    try {
      creationError = new globalThis.Error()
    } finally {
      setStackTraceLimit(limit)
    }
  }

  class Service extends Context.Service<Self, any>()(id) {}
  const self = Service as any
  Object.defineProperty(Service, "stack", {
    get() {
      return creationError?.stack
    }
  })
  self[TypeId] = TypeId
  self.error = getError(options?.error)
  self.requiredForClient = options?.requiredForClient ?? false
  self.openApiSecurity = options?.openApiSecurity
  if (options?.security !== undefined) {
    if (options.openApiSecurity !== undefined) {
      throw new Error("HttpApiMiddleware.Service: openApiSecurity cannot be combined with security")
    }
    if (Object.keys(options.security).length === 0) {
      throw new Error("HttpApiMiddleware.Service: security object must not be empty")
    }
    self[SecurityTypeId] = SecurityTypeId
    self.security = options.security
  }
  return self
}

function getError(error: ErrorConstraint | undefined): ReadonlySet<Schema.Top> {
  if (error === undefined) return new Set()
  return new Set(Array.isArray(error) ? error : [error])
}

/**
 * Creates a middleware layer that transforms `HttpApiSchemaError` failures.
 *
 * **Details**
 *
 * The middleware catches schema errors produced while running an endpoint and uses
 * the supplied `transform` function to convert them into the middleware's declared
 * error schema.
 *
 * **Example** (Mapping schema errors to custom errors)
 *
 * ```ts import.meta.vitest
 * import { Context, Effect, Schema, type Types } from "effect"
 * import { HttpRouter, HttpServerResponse } from "effect/http"
 * import {
 *   HttpApiEndpoint,
 *   HttpApiError,
 *   HttpApiGroup,
 *   HttpApiMiddleware
 * } from "effect/http-api"
 *
 * class CustomError extends Schema.TaggedError<CustomError>()("CustomError", {}) {}
 *
 * class ErrorHandler extends HttpApiMiddleware.Service<ErrorHandler>()("api/ErrorHandler", {
 *   error: CustomError
 * }) {}
 *
 * const messages: Array<string> = []
 * const ErrorHandlerLayer = HttpApiMiddleware.layerSchemaErrorTransform(
 *   ErrorHandler,
 *   (schemaError) =>
 *     Effect.sync(() => messages.push(`Mapping ${schemaError.kind} schema error`)).pipe(
 *       Effect.andThen(Effect.fail(new CustomError()))
 *     )
 * )
 *
 * const endpoint = HttpApiEndpoint.get("example", "/")
 * const group = HttpApiGroup.make("examples").add(endpoint)
 * const middlewareContext = {
 *   endpoint: endpoint as unknown as HttpApiEndpoint.Top,
 *   group: group as unknown as HttpApiGroup.Top,
 *   mergedAnnotations: Context.empty()
 * }
 * const Routes = HttpRouter.add(
 *   "GET",
 *   "/",
 *   Effect.gen(function*() {
 *     const applySchemaErrorTransform = yield* ErrorHandler
 *     const schemaError = yield* HttpApiError.HttpApiSchemaError.wrap(
 *       "Body",
 *       Schema.decodeUnknownEffect(Schema.String)(42)
 *     ).pipe(Effect.flip)
 *     const failingResponse = Effect.fail(schemaError as unknown as Types.unhandled)
 *     const result = yield* applySchemaErrorTransform(failingResponse, middlewareContext).pipe(
 *       Effect.match({
 *         onFailure: (error) => error instanceof CustomError ? error._tag : "UnexpectedError",
 *         onSuccess: () => "Success"
 *       })
 *     )
 *     return HttpServerResponse.text(result)
 *   })
 * ).pipe(HttpRouter.provideRequest(ErrorHandlerLayer))
 *
 * const program = Effect.acquireUseRelease(
 *   Effect.sync(() => HttpRouter.toWebHandler(Routes, { disableLogger: true })),
 *   ({ handler }) =>
 *     Effect.gen(function*() {
 *       const response = yield* Effect.promise(() => handler(new Request("http://localhost/")))
 *       const body = yield* Effect.promise(() => response.text())
 *       return body
 *     }),
 *   ({ dispose }) => Effect.promise(dispose)
 * )
 *
 * const body = await Effect.runPromise(program)
 * const result = [messages, body] // => [["Mapping Body schema error"], "CustomError"]
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerSchemaErrorTransform = <Id, E extends ErrorConstraint, Requires>(
  service: Context.Service<Id, HttpApiMiddleware<never, E, Requires>>,
  transform: (
    error: HttpApiSchemaError,
    context: {
      readonly endpoint: HttpApiEndpoint.Top
      readonly group: HttpApiGroup.Top
      readonly mergedAnnotations: Context.Context<never>
    }
  ) => Effect.Effect<
    HttpServerResponse,
    ErrorSchemaFromConstraint<E>["Type"] | HttpApiSchemaError,
    Requires | HttpRouter.Provided
  >
): Layer.Layer<Id> =>
  Layer.succeed(
    service,
    (httpEffect, options) =>
      Effect.catch(
        httpEffect,
        (e): Effect.Effect<
          HttpServerResponse,
          unhandled | HttpApiSchemaError | ErrorSchemaFromConstraint<E>["Type"],
          Requires | HttpRouter.Provided
        > => HttpApiSchemaError.is(e) ? transform(e, options) : Effect.fail(e)
      )
  )

/**
 * Middleware that renders request decoding and response encoding failures as
 * RFC 9457 problems.
 *
 * **Details**
 *
 * It declares `HttpApiError.BadRequestProblem` at 400 and
 * `HttpApiError.InternalServerErrorProblem` at 500, so the OpenAPI document and
 * generated clients of an API using it know both responses. Provide it with
 * {@link layerProblemDetails}.
 *
 * **Example** (Opting in to problem details)
 *
 * ```ts
 * import { Layer, Schema } from "effect"
 * import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api"
 *
 * const Users = HttpApiGroup.make("users").add(
 *   HttpApiEndpoint.get("list", "/users", { query: { page: Schema.Number } })
 * )
 * const Api = HttpApi.make("api").add(Users).middleware(HttpApiMiddleware.ProblemDetails)
 *
 * // A request whose query fails decoding now responds with 400 and
 * // { "type": "about:blank", "title": "Bad Request", "status": 400, "detail": "Request validation failed" }
 * const ServerLive = HttpApiBuilder.layer(Api).pipe(
 *   Layer.provide(HttpApiMiddleware.layerProblemDetails())
 * )
 * ```
 *
 * @stability unstable
 * @category services
 * @since 4.0.6
 */
export class ProblemDetails extends Service<ProblemDetails>()("effect/http-api/HttpApiMiddleware/ProblemDetails", {
  error: [BadRequestProblem, InternalServerErrorProblem]
}) {}

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1()

const toPathSegment = (segment: PropertyKey | { readonly key: PropertyKey }): string | number => {
  const key = typeof segment === "object" ? segment.key : segment
  return typeof key === "number" ? key : String(key)
}

const toProblemIssues = (error: HttpApiSchemaError) => {
  const slot = error.kind.toLowerCase()
  return formatIssues(error.cause.issue).issues.map((issue) => ({
    path: [slot, ...(issue.path ?? []).map(toPathSegment)],
    message: issue.message
  }))
}

/**
 * Provides the {@link ProblemDetails} middleware.
 *
 * **Details**
 *
 * A request decoding failure becomes a `400` problem with a generic `detail`
 * and no information about the request or the schema. With
 * `includeDetails: true` the problem also carries `errors`, one entry per
 * issue with the path of the offending value prefixed by its request slot and
 * the issue message. A response encoding failure is reported to the configured
 * error reporters, as it is without the middleware, and becomes a `500`
 * problem with no detail.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.6
 */
export const layerProblemDetails = (options?: {
  readonly includeDetails?: boolean | undefined
}): Layer.Layer<ProblemDetails> => {
  const includeDetails = options?.includeDetails === true
  return layerSchemaErrorTransform(ProblemDetails, (error) => {
    if (error.kind === "Body" || error.kind === "ResponseHeaders") {
      return Effect.andThen(
        ErrorReporter.report(Cause.fail(error)),
        HttpServerRespondable.toResponse(new InternalServerErrorProblem())
      )
    }
    return Effect.fail(
      new BadRequestProblem(
        includeDetails ? { ...requestValidationFailed, errors: toProblemIssues(error) } : requestValidationFailed
      )
    )
  })
}

const requestValidationFailed = { detail: "Request validation failed" }

/**
 * Provides a client-side middleware implementation for a middleware that is required by generated clients.
 *
 * **Details**
 *
 * The layer captures the surrounding services and makes the middleware available
 * through the `ForClient` service marker used by HTTP API clients.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerClient = <Id extends AnyId, S, R, EX = never, RX = never>(
  tag: Context.Key<Id, S>,
  service:
    | HttpApiMiddlewareClient<Error<Id>, Id[typeof TypeId]["clientError"], R>
    | Effect.Effect<
      HttpApiMiddlewareClient<Error<Id>, Id[typeof TypeId]["clientError"], R>,
      EX,
      RX
    >
): Layer.Layer<ForClient<Id>, EX, R | Exclude<RX, Scope>> =>
  Layer.effectContext(Effect.gen(function*() {
    const services = (yield* Effect.context<R | Scope>()).pipe(
      Context.omit(Scope)
    ) as Context.Context<R>
    const middleware = Effect.isEffect(service) ? yield* service : service
    return Context.makeUnsafe(
      new Map([[
        `${tag.key}/Client`,
        (options: any) =>
          Effect.updateContext(
            middleware(options),
            (requestContext) => Context.merge(services, requestContext)
          )
      ]])
    )
  }))

/**
 * Creates a client middleware layer that runs a credential effect for each request
 * and encodes its result using the declared security scheme selected by `key`.
 *
 * **When to use**
 *
 * Use to authenticate requests without repeating the scheme's encoding or API-key
 * name and location in the client.
 *
 * **Details**
 *
 * The credential effect may fail only with the middleware's `clientError`;
 * its service requirements become requirements of the layer. When `key` is a
 * union, the credential must fit every candidate scheme.
 *
 * See `HttpApiClient.securityEncode` for cookie handling and custom-header
 * redaction guidance.
 *
 * **Example** (Sending an API key from the declaration)
 *
 * ```ts
 * import { Effect, Redacted } from "effect"
 * import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api"
 *
 * class Auth extends HttpApiMiddleware.Service<Auth>()("Auth", {
 *   security: { apiKey: HttpApiSecurity.apiKey({ key: "x-api-key" }) }
 * }) {}
 *
 * const AuthClient = HttpApiMiddleware.layerClientSecurity(
 *   Auth,
 *   "apiKey",
 *   Effect.succeed(Redacted.make("secret"))
 * )
 * ```
 *
 * @see {@link layerClient} to send no credential or customize the request further, together with `HttpApiClient.securityEncode`
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerClientSecurity = <
  Id extends AnyId,
  Security extends Record<string, HttpApiSecurity.HttpApiSecurity>,
  const Key extends keyof Security & string,
  R
>(
  tag: Context.Key<Id, any> & { readonly security: Security },
  key: Key,
  credential: Effect.Effect<
    UnionToIntersection<HttpApiSecurity.HttpApiSecurity.Type<Security[Key]>>,
    Id[typeof TypeId]["clientError"],
    R
  >
): Layer.Layer<ForClient<Id>, never, R> => {
  const security = tag.security[key]
  return layerClient(
    tag,
    ({ next, request }) => Effect.flatMap(credential, (value) => next(securityEncode(request, security, value)))
  )
}
