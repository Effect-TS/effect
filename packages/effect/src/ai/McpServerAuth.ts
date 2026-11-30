/**
 * Protects an HTTP MCP server with OAuth as a resource server.
 *
 * The server publishes OAuth 2.0 Protected Resource Metadata (RFC 9728) so MCP
 * clients can find the authorization server that issues its access tokens,
 * answers requests without a bearer token with a `401` challenge pointing to
 * that document, verifies access tokens as JWTs signed by that server, and
 * provides what a valid token grants to tools as {@link CurrentAccess}.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as Signature from "../crypto/Signature.ts"
import * as Effect from "../Effect.ts"
import * as HttpApiBuilder from "../http-api/HttpApiBuilder.ts"
import * as HttpApiSecurity from "../http-api/HttpApiSecurity.ts"
import type * as HttpClient from "../http/HttpClient.ts"
import * as HttpRouter from "../http/HttpRouter.ts"
import * as HttpServerResponse from "../http/HttpServerResponse.ts"
import * as JoseError from "../jose/JoseError.ts"
import * as Jwk from "../jose/Jwk.ts"
import * as Jwks from "../jose/Jwks.ts"
import * as Jwt from "../jose/Jwt.ts"
import * as Layer from "../Layer.ts"
import * as Redacted from "../Redacted.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"

/**
 * An OAuth scope a server declares once and refers to by value.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Scope {
  readonly name: string
  readonly implies: ReadonlyArray<Scope>
}

/**
 * What a verified access token grants: the subject it was issued for and its
 * scopes.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface Access {
  readonly subject: string
  readonly scopes: ReadonlyArray<string>
}

/**
 * The access granted by the token of the current MCP request.
 *
 * **Details**
 *
 * `subject` and `scopes` come from the `access` schema of {@link layer}, and
 * `claims` holds the whole verified token payload. A tool reads it by listing
 * `CurrentAccess` in its `dependencies`. The service is provided only to requests that passed
 * authentication.
 *
 * **Example** (Reading the caller in a tool)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import { McpServerAuth, Tool, Toolkit } from "effect/ai"
 *
 * const WhoAmI = Tool.make("WhoAmI", { success: Schema.String, dependencies: [McpServerAuth.CurrentAccess] })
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
export class CurrentAccess extends Context.Service<
  CurrentAccess,
  Access & {
    readonly claims: Readonly<Record<string, Schema.Json>>
  }
>()("effect/ai/McpServerAuth/CurrentAccess") {}

/**
 * Decodes the claims of a JWT access token as defined by RFC 9068: `sub` is
 * the subject and `scope` holds the space-separated scopes.
 *
 * **Example** (Decoding RFC 9068 claims)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { McpServerAuth } from "effect/ai"
 *
 * const decode = Schema.decodeUnknownSync(McpServerAuth.AccessTokenClaims)
 *
 * decode({ sub: "user_1", scope: "files:read files:write" }) // => { subject: "user_1", scopes: ["files:read", "files:write"] }
 * ```
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const AccessTokenClaims: Schema.Codec<Access, { readonly sub: string; readonly scope?: string | undefined }> =
  Schema.Struct({ sub: Schema.String, scope: Schema.optional(Schema.String) }).pipe(
    Schema.decodeTo(
      Schema.Struct({ subject: Schema.String, scopes: Schema.Array(Schema.String) }),
      SchemaTransformation.transform({
        decode: ({ scope, sub }): Access => ({
          subject: sub,
          scopes: scope === undefined ? [] : scope.split(" ").filter((name) => name !== "")
        }),
        encode: ({ scopes, subject }) => ({ sub: subject, scope: scopes.join(" ") })
      })
    )
  )

/**
 * Declares an OAuth scope, optionally implying narrower scopes it includes.
 *
 * **Example** (Declaring a scope hierarchy)
 *
 * ```ts import.meta.vitest
 * import { McpServerAuth } from "effect/ai"
 *
 * const FilesRead = McpServerAuth.scope("files:read")
 * const FilesWrite = McpServerAuth.scope("files:write", { implies: [FilesRead] })
 *
 * FilesWrite.implies.map((scope) => scope.name) // => ["files:read"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.2.0
 */
export const scope = (name: string, options?: {
  readonly implies?: ReadonlyArray<Scope> | undefined
}): Scope => ({ name, implies: options?.implies ?? [] })

const metadataPath = (resource: URL): `/${string}` =>
  `/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`

const checkResource = (resource: string): Effect.Effect<URL, Cause.IllegalArgumentError> =>
  Effect.suspend(() => {
    const url = URL.canParse(resource) ? new URL(resource) : undefined
    // URL drops an empty fragment, so the raw string is checked.
    if (url === undefined || resource.includes("#")) {
      return Effect.fail(new Cause.IllegalArgumentError(`Invalid MCP resource identifier "${resource}"`))
    }
    // RFC 9728 requires https; plain http is accepted on loopback hosts for local development.
    if (url.protocol === "https:" || (url.protocol === "http:" && isLocalhost(url.hostname))) {
      return Effect.succeed(url)
    }
    return Effect.fail(new Cause.IllegalArgumentError(`MCP resource identifier "${resource}" must use https`))
  })

const isLocalhost = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"

// jose does not bound token size.
const MAX_TOKEN_LENGTH = 16384

const layerSignature = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const Payload = Schema.Record(Schema.String, Schema.Json)

/**
 * Protects the MCP endpoints it is provided to and serves the Protected
 * Resource Metadata document of the server.
 *
 * **Details**
 *
 * A request to a protected endpoint without an `Authorization: Bearer` header
 * receives `401` with `WWW-Authenticate: Bearer resource_metadata="..."`, the
 * URL of the metadata document, and no error code. The scheme is matched
 * without case, and tokens sent in the query string or the body are ignored.
 *
 * The token must be a JWT signed with one of `algorithms` (every asymmetric
 * algorithm by default) by a key from `jwksUri`, issued by `issuer`, with
 * `resource` among its audiences and an `exp` in the future. Its claims are
 * decoded with `access`, {@link AccessTokenClaims} by default. A token that
 * fails any check receives `401` with `error="invalid_token"`. When the key
 * set cannot be loaded the response is `503`, so clients do not ask the user
 * to sign in again.
 *
 * A valid token provides {@link CurrentAccess} to the protected endpoints.
 * Provide the layer to the `McpServer.layerHttp` layer: provided to the
 * registrations instead, it still compiles, but the endpoint is not protected
 * and tools fail with a missing `CurrentAccess`.
 *
 * RFC 9068 requires the `typ` header to be `at+jwt`; set
 * `requireAccessTokenType` when the authorization server sends it.
 *
 * `jwksUri` must be an `https` URL, and the layer requires an `HttpClient` to
 * fetch the keys.
 *
 * The document lists `resource`, the `issuer` as its only authorization
 * server, the names of `scopesSupported`, and `header` as the only bearer
 * method. It is served without authentication.
 *
 * The document path inserts `/.well-known/oauth-protected-resource` between
 * the host and the path of `resource`, as RFC 9728 section 3 defines, so
 * `https://mcp.example.com/mcp` publishes it at
 * `/.well-known/oauth-protected-resource/mcp`. A query in `resource` is kept
 * in the document URL, which is served at the same path.
 *
 * `resource` is the identifier clients use for the MCP server. As RFC 9728
 * section 1.2 defines, it must use `https` and have no fragment; `http` is
 * also accepted on localhost. Otherwise building the layer fails with
 * `IllegalArgumentError`.
 *
 * **Example** (Protecting an MCP endpoint)
 *
 * ```ts
 * import { Layer } from "effect"
 * import { McpProtocol, McpServer, McpServerAuth } from "effect/ai"
 *
 * const FilesRead = McpServerAuth.scope("files:read")
 *
 * McpServer.layerHttp({
 *   name: "Files",
 *   version: "1.0.0",
 *   path: "/mcp",
 *   protocols: [McpProtocol.v2026_07_28]
 * }).pipe(
 *   Layer.provide(McpServerAuth.layer({
 *     resource: "https://mcp.example.com/mcp",
 *     issuer: "https://auth.example.com/",
 *     jwksUri: "https://auth.example.com/.well-known/jwks.json",
 *     scopesSupported: [FilesRead]
 *   }))
 * )
 * ```
 *
 * @stability unstable
 * @category layers
 * @since 4.2.0
 */
export const layer = (options: {
  readonly resource: string
  readonly issuer: string
  readonly jwksUri: string
  readonly algorithms?: ReadonlyArray<Jwk.AsymmetricAlgorithm> | undefined
  readonly requireAccessTokenType?: boolean | undefined
  readonly access?: Schema.ConstraintDecoder<Access> | undefined
  readonly scopesSupported?: ReadonlyArray<Scope> | undefined
}): Layer.Layer<
  HttpRouter.Request<"Requires", CurrentAccess>,
  Cause.IllegalArgumentError | JoseError.JoseError,
  HttpRouter.HttpRouter | HttpClient.HttpClient
> =>
  Layer.unwrap(Effect.gen(function*() {
    const resource = yield* checkResource(options.resource)
    const path = metadataPath(resource)
    const resourceMetadata = `resource_metadata="${new URL(path + resource.search, resource.origin).href}"`
    const unauthorized = HttpServerResponse.empty({
      status: 401,
      headers: { "www-authenticate": `Bearer ${resourceMetadata}` }
    })
    const invalidToken = HttpServerResponse.empty({
      status: 401,
      headers: { "www-authenticate": `Bearer error="invalid_token", ${resourceMetadata}` }
    })
    const unavailable = HttpServerResponse.empty({ status: 503 })
    const jwks = yield* Jwks.makeRemote({ url: options.jwksUri })
    const signature = yield* Effect.provide(Signature.Signature, layerSignature)
    const decodeAccess = Schema.decodeUnknownEffect(options.access ?? AccessTokenClaims)
    const verify = (token: Redacted.Redacted<string>) =>
      Jwt.verifyWithKeySet(Payload, token, {
        algorithms: options.algorithms ?? Jwk.AsymmetricAlgorithm.literals,
        issuer: options.issuer,
        audience: options.resource,
        typ: options.requireAccessTokenType === true ? "at+jwt" : undefined,
        // jose checks exp only when present.
        requiredClaims: ["exp"]
      }).pipe(
        Effect.flatMap(({ claims }) =>
          Effect.map(decodeAccess(claims), (access) => ({
            subject: access.subject,
            scopes: access.scopes,
            claims
          }))
        ),
        Effect.provideService(Jwks.Jwks, jwks),
        Effect.provideService(Signature.Signature, signature)
      )
    const authenticate = HttpRouter.middleware<{ provides: CurrentAccess }>()((effect) =>
      Effect.flatMap(HttpApiBuilder.securityDecode(HttpApiSecurity.bearer), (token) => {
        const value = Redacted.value(token)
        if (value === "") return Effect.succeed(unauthorized)
        if (value.length > MAX_TOKEN_LENGTH) return Effect.succeed(invalidToken)
        return Effect.matchEffect(verify(token), {
          onFailure: (error) =>
            // An unreachable key set is not the client's fault; a 401 would send the user to sign in again.
            Effect.succeed(
              JoseError.isJoseError(error) && error.reason._tag === "KeySetUnavailable" ? unavailable : invalidToken
            ),
          onSuccess: (access) => Effect.provideService(effect, CurrentAccess, access)
        })
      })
    )
    const document = {
      resource: options.resource,
      authorization_servers: [options.issuer],
      ...(options.scopesSupported === undefined
        ? {}
        : { scopes_supported: options.scopesSupported.map((scope) => scope.name) }),
      bearer_methods_supported: ["header"]
    }
    return Layer.merge(authenticate.layer, HttpRouter.add("GET", path, HttpServerResponse.jsonUnsafe(document)))
  }))
