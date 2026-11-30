/**
 * Protects an HTTP MCP server with OAuth as a resource server.
 *
 * The server publishes OAuth 2.0 Protected Resource Metadata (RFC 9728) so MCP
 * clients can find the authorization server that issues its access tokens, and
 * answers requests without a bearer token with a `401` challenge pointing to
 * that document.
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Cause from "../Cause.ts"
import * as Effect from "../Effect.ts"
import * as HttpApiBuilder from "../http-api/HttpApiBuilder.ts"
import * as HttpApiSecurity from "../http-api/HttpApiSecurity.ts"
import * as HttpRouter from "../http/HttpRouter.ts"
import * as HttpServerResponse from "../http/HttpServerResponse.ts"
import * as Layer from "../Layer.ts"
import * as Redacted from "../Redacted.ts"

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
 * **Example** (Publishing the metadata of an MCP endpoint)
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
  readonly scopesSupported?: ReadonlyArray<Scope> | undefined
}): Layer.Layer<never, Cause.IllegalArgumentError, HttpRouter.HttpRouter> =>
  Layer.unwrap(Effect.gen(function*() {
    const resource = yield* checkResource(options.resource)
    const path = metadataPath(resource)
    const unauthorized = HttpServerResponse.empty({
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="${new URL(path + resource.search, resource.origin).href}"`
      }
    })
    const authenticate = HttpRouter.middleware((effect) =>
      Effect.flatMap(
        HttpApiBuilder.securityDecode(HttpApiSecurity.bearer),
        (token) => Redacted.value(token) === "" ? Effect.succeed(unauthorized) : effect
      )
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
