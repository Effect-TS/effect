/**
 * Protects an HTTP MCP server with OAuth as a resource server.
 *
 * The server publishes OAuth 2.0 Protected Resource Metadata (RFC 9728) so MCP
 * clients can find the authorization server that issues its access tokens,
 * answers requests without a bearer token with a `401` challenge pointing to
 * that document, verifies access tokens as JWTs signed by keys from `Jwks`,
 * and provides what a valid token grants to tools as {@link CurrentAccess}.
 *
 * @stability unstable
 * @since 4.2.0
 */
import type * as Arr from "../Array.ts"
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as Signature from "../crypto/Signature.ts"
import * as Effect from "../Effect.ts"
import * as HttpRouter from "../http/HttpRouter.ts"
import * as HttpServerRequest from "../http/HttpServerRequest.ts"
import * as HttpServerResponse from "../http/HttpServerResponse.ts"
import * as authorization from "../http/internal/authorization.ts"
import * as JoseError from "../jose/JoseError.ts"
import * as Jwk from "../jose/Jwk.ts"
import * as Jwks from "../jose/Jwks.ts"
import * as Jwt from "../jose/Jwt.ts"
import * as Layer from "../Layer.ts"
import * as Predicate from "../Predicate.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as McpRuntime from "./internal/mcpRuntime.ts"
import type * as McpProtocol from "./McpProtocol.ts"
import * as McpServer from "./McpServer.ts"

/**
 * The verified access granted by an OAuth access token: its subject,
 * normalized scopes, and full verified JWT payload.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Access {
  readonly subject: string
  readonly scopes: ReadonlyArray<string>
  readonly claims: Readonly<Record<string, Schema.Json>>
}

/**
 * The access granted by the token of the current MCP request.
 *
 * **Details**
 *
 * `subject` comes from the verified `sub` claim, `scopes` comes from `scope`
 * (or falls back to `scp` as a space-separated string or string array), and
 * `claims` holds the full verified JWT payload. A tool reads it by listing
 * `CurrentAccess` in its `dependencies`. The service is provided only to
 * requests that passed authentication.
 *
 * **Example** (Reading the caller in a tool)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import { McpServerAuth, Tool, Toolkit } from "effect/ai"
 *
 * const WhoAmI = Tool.make("WhoAmI", {
 *   success: Schema.String,
 *   dependencies: [McpServerAuth.CurrentAccess]
 * })
 * const Tools = Toolkit.make(WhoAmI)
 *
 * const ToolsLayer = Tools.toLayer({
 *   WhoAmI: () => Effect.map(McpServerAuth.CurrentAccess, (access) => access.subject)
 * })
 * ```
 *
 * @stability unstable
 * @category services
 * @since 4.2.0
 */
export class CurrentAccess extends Context.Service<CurrentAccess, Access>()(
  "effect/ai/McpServerAuth/CurrentAccess"
) {}

/**
 * OAuth resource-server configuration for {@link layerHttp} and
 * {@link layerHttpRequestScoped}.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface AuthOptions {
  /**
   * The canonical identifier clients use for this MCP server (RFC 9728).
   * Must be an `https` URL without credentials, query, or fragment; `http` is
   * also accepted on loopback hosts (`localhost`, `127.0.0.1`, `[::1]`).
   */
  readonly resource: string
  /**
   * The authorization server's issuer identifier (`iss` claim and
   * `authorization_servers` entry in Protected Resource Metadata).
   */
  readonly issuer: string
  /**
   * Expected `aud` claim value. Defaults to `resource`. Set this when the
   * authorization server issues tokens with a separate API or client ID as
   * `aud`.
   */
  readonly audience?: string | undefined
  /**
   * OAuth scopes advertised in the Protected Resource Metadata document.
   */
  readonly scopesSupported?: ReadonlyArray<string> | undefined
  /**
   * Require the JWT protected header `typ` to be `at+jwt` (RFC 9068).
   * Defaults to `false`.
   */
  readonly requireAccessTokenType?: boolean | undefined
}

// RFC 9728 section 3: insert /.well-known/oauth-protected-resource between origin and path.
const metadataPath = (resource: URL): `/${string}` =>
  `/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

const isLocalhost = (hostname: string): boolean =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"

// URL drops an empty fragment and strips ASCII control chars, so check the raw string too.
const checkUrl = (kind: "resource" | "issuer", value: string): Effect.Effect<URL, Cause.IllegalArgumentError> => {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (
    url === undefined ||
    value.includes("#") ||
    value.includes("?") ||
    hasControlChars(value) ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return Effect.fail(new Cause.IllegalArgumentError(`Invalid MCP ${kind} identifier "${value}"`))
  }
  // RFC 9728 requires https; plain http is accepted on loopback hosts for local development.
  return url.protocol === "https:" || (url.protocol === "http:" && isLocalhost(url.hostname))
    ? Effect.succeed(url)
    : Effect.fail(new Cause.IllegalArgumentError(`MCP ${kind} identifier "${value}" must use https`))
}

const quoteHeaderParam = (value: string): string => value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")

const splitScopes = (value: Schema.Json): ReadonlyArray<string> | undefined =>
  typeof value === "string" ? value.split(" ").filter((name) => name !== "") : undefined

const extractScopes = (claims: Access["claims"]): ReadonlyArray<string> | undefined => {
  if (Object.hasOwn(claims, "scope")) return splitScopes(claims.scope)
  if (!Object.hasOwn(claims, "scp")) return []
  const scp = claims.scp
  if (!Array.isArray(scp)) return splitScopes(scp)
  return scp.every(Predicate.isString) ? scp.filter((name) => name !== "") : undefined
}

// jose does not bound token size.
const MAX_TOKEN_LENGTH = 16384

const layerSignature = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

type ProtectedServerLayer<L extends Layer.Any> = Layer.Layer<
  Layer.Success<L>,
  Layer.Error<L>,
  Exclude<Layer.Services<L>, HttpRouter.Request<"Requires", CurrentAccess>> | Jwks.Jwks
>

// The constructors derive their precise types from the wrapped `McpServer` constructor.
const protect = (serverLayer: Layer.Layer<any, any, any>, auth: AuthOptions): Layer.Layer<any, any, any> =>
  Layer.unwrap(Effect.gen(function*() {
    const resource = yield* checkUrl("resource", auth.resource)
    yield* checkUrl("issuer", auth.issuer)
    if (auth.audience !== undefined && auth.audience.trim() === "") {
      return yield* new Cause.IllegalArgumentError("MCP auth audience must not be empty")
    }
    const services = Context.make(Jwks.Jwks, yield* Jwks.Jwks).pipe(
      Context.add(Signature.Signature, yield* Effect.provide(Signature.Signature, layerSignature))
    )
    const verifyOptions: Jwt.VerifyWithKeySetOptions = {
      algorithms: Jwk.AsymmetricAlgorithm.literals,
      issuer: auth.issuer,
      audience: auth.audience ?? auth.resource,
      typ: auth.requireAccessTokenType === true ? "at+jwt" : undefined,
      requiredClaims: ["exp", "sub"]
    }
    const path = metadataPath(resource)
    const metadataUrl = new URL(path, resource.origin).href
    const resourceMetadata = `resource_metadata="${quoteHeaderParam(metadataUrl)}"`
    const unauthorized = HttpServerResponse.empty({
      status: 401,
      headers: { "www-authenticate": `Bearer ${resourceMetadata}` }
    })
    const invalidToken = HttpServerResponse.empty({
      status: 401,
      headers: { "www-authenticate": `Bearer error="invalid_token", ${resourceMetadata}` }
    })
    const unavailable = HttpServerResponse.empty({ status: 503 })
    const authenticate = HttpRouter.middleware<{ provides: CurrentAccess }>()((effect) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const raw = authorization.getCredential(request.headers.authorization, "Bearer")
        if (raw === undefined) return Effect.succeed(unauthorized)
        if (raw.length > MAX_TOKEN_LENGTH) return Effect.succeed(invalidToken)
        // The payload is already a parsed JSON object, so skip re-validating it with a schema.
        const verified = Jwt.verifyWithKeySet(Schema.Unknown, Redacted.make(raw), verifyOptions)
        return Effect.matchEffect(Effect.provideContext(verified, services), {
          onFailure: (error) => {
            // An unreachable key set is not the client's fault; a 401 would send the user to sign in again.
            if (JoseError.isJoseError(error) && error.reason._tag === "KeySetUnavailable") {
              return Effect.as(
                Effect.logError("Failed to load JWKS for MCP server authentication", error),
                unavailable
              )
            }
            return Effect.succeed(invalidToken)
          },
          onSuccess: (verified) => {
            const claims = verified.claims as Access["claims"]
            const subject = verified.registeredClaims.sub
            const scopes = extractScopes(claims)
            if (subject === undefined || subject === "" || scopes === undefined) {
              return Effect.succeed(invalidToken)
            }
            return Effect.provideContext(
              effect,
              Context.make(CurrentAccess, { subject, scopes, claims }).pipe(
                Context.add(McpRuntime.SessionOwner, `${auth.issuer}\0${subject}`)
              )
            )
          }
        })
      })
    )
    const document = {
      resource: auth.resource,
      authorization_servers: [auth.issuer],
      ...(auth.scopesSupported === undefined || auth.scopesSupported.length === 0
        ? {}
        : { scopes_supported: auth.scopesSupported }),
      bearer_methods_supported: ["header"]
    }
    return Layer.merge(
      serverLayer.pipe(Layer.provide(authenticate.layer)),
      HttpRouter.add("GET", path, HttpServerResponse.jsonUnsafe(document))
    )
  }))

/**
 * Registers an OAuth-protected Streamable HTTP MCP server at `options.path`
 * and serves its public Protected Resource Metadata (RFC 9728) document.
 *
 * **Details**
 *
 * Wraps `McpServer.layerHttp` with bearer-token authentication on the MCP
 * route while keeping the metadata route unauthenticated so clients can
 * discover the authorization server before obtaining a token.
 *
 * Requests to the MCP route without an `Authorization: Bearer` header receive
 * `401` with `WWW-Authenticate: Bearer resource_metadata="..."`. Tokens are
 * verified as asymmetrically signed JWTs against the `Jwks` service with
 * `issuer`, `audience` (defaulting to `resource`), `exp`, and `sub`. Invalid
 * tokens receive `401` with `error="invalid_token"`; when the `Jwks` service
 * fails with `KeySetUnavailable`, the server logs the error and responds
 * `503`. Valid tokens provide {@link CurrentAccess} to handlers, satisfy any
 * `CurrentAccess` dependency declared on `registrations`, and bind stateful
 * HTTP sessions to the verified subject so another subject cannot reuse or
 * terminate a session while token renewal for the same subject continues to
 * work.
 *
 * **Example** (Protecting an HTTP MCP server)
 *
 * ```ts
 * import { Layer } from "effect"
 * import { McpProtocol, McpServerAuth } from "effect/ai"
 * import { FetchHttpClient } from "effect/http"
 * import { Jwks } from "effect/jose"
 *
 * const ServerLayer = McpServerAuth.layerHttp({
 *   name: "Files",
 *   version: "1.0.0",
 *   path: "/mcp",
 *   protocols: [McpProtocol.v2026_07_28],
 *   auth: {
 *     resource: "https://mcp.example.com/mcp",
 *     issuer: "https://auth.example.com/",
 *     scopesSupported: ["files:read"]
 *   }
 * }).pipe(
 *   Layer.provide(Jwks.layerRemote({ url: "https://auth.example.com/.well-known/jwks.json" })),
 *   Layer.provide(
 *     FetchHttpClient.layer.pipe(
 *       Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }))
 *     )
 *   )
 * )
 * ```
 *
 * @see {@link layerHttpRequestScoped} for serverless / request-scoped HTTP hosts
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layerHttp = <
  const Protocols extends Arr.NonEmptyReadonlyArray<McpProtocol.ProtocolAdapter>,
  RA = never,
  RE = never,
  RR = never
>(
  options: Parameters<typeof McpServer.layerHttp<Protocols, RA, RE, RR>>[0] & {
    readonly auth: AuthOptions
  }
): ProtectedServerLayer<ReturnType<typeof McpServer.layerHttp<Protocols, RA, RE, RR>>> => {
  const { auth, ...serverOptions } = options
  return protect(McpServer.layerHttp(serverOptions), auth)
}

/**
 * Registers an OAuth-protected request-scoped Streamable HTTP MCP server at
 * `options.path` and serves its public Protected Resource Metadata (RFC 9728)
 * document.
 *
 * **Details**
 *
 * Applies the same OAuth resource-server protection as {@link layerHttp} to
 * `McpServer.layerHttpRequestScoped`, for serverless hosts where execution
 * belongs to each HTTP request.
 *
 * @see {@link layerHttp} for the long-lived HTTP MCP server
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layerHttpRequestScoped = <
  const Protocols extends Arr.NonEmptyReadonlyArray<
    McpProtocol.ProtocolAdapter<McpProtocol.ProtocolVersion, McpProtocol.StatelessRuntimeDescriptor>
  >,
  RA = never,
  RE = never,
  RR = never
>(
  options: Parameters<typeof McpServer.layerHttpRequestScoped<Protocols, RA, RE, RR>>[0] & {
    readonly auth: AuthOptions
  }
): ProtectedServerLayer<ReturnType<typeof McpServer.layerHttpRequestScoped<Protocols, RA, RE, RR>>> => {
  const { auth, ...serverOptions } = options
  return protect(McpServer.layerHttpRequestScoped(serverOptions), auth)
}
