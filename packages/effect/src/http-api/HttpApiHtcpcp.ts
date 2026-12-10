/**
 * Schema-first brewing endpoints for RFC 2324 and RFC 7168. Build handlers
 * with `HttpApiBuilder`, generate clients with `HttpApiClient`, and document
 * the same endpoints with `OpenApi`.
 * Use `HttpApiEndpoint.get`, `HttpApiEndpoint.propfind` and
 * `HttpApiEndpoint.when` with the appliance's own representation schemas.
 * For root-mounted appliances, use `handleRaw` with `Htcpcp.makeHandler` to
 * reuse its protocol dispatch and its command body limit. Typed HttpApi
 * handlers use the server's configured request body limit.
 *
 * @stability unstable
 * @since 4.3.0
 */
import { constUndefined } from "../Function.ts"
import * as Htcpcp from "../http/Htcpcp.ts"
import type * as HttpRouter from "../http/HttpRouter.ts"
import { coffeeContentType, teaContentType } from "../http/internal/htcpcp.ts"
import * as Option from "../Option.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import * as HttpApiEndpoint from "./HttpApiEndpoint.ts"
import * as HttpApiError from "./HttpApiError.ts"
import * as HttpApiSchema from "./HttpApiSchema.ts"

const command = Schema.Literals(["start", "stop"])

const commandPayload = <const Beverage extends "coffee" | "tea">(beverage: Beverage, contentType: string) =>
  command.pipe(
    Schema.decodeTo(
      Schema.Struct({ beverage: Schema.Literal(beverage), command }),
      SchemaTransformation.transform({
        decode: (command) => ({ beverage, command }),
        encode: (payload) => payload.command
      })
    ),
    HttpApiSchema.asText({ contentType })
  )

const CoffeePayload = commandPayload("coffee", coffeeContentType)
const TeaPayload = commandPayload("tea", teaContentType)

const TeaDiscoveryPayload = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Struct({ beverage: Schema.Literal("tea") }),
    SchemaTransformation.transform({ decode: () => ({ beverage: "tea" as const }), encode: () => "" })
  ),
  HttpApiSchema.asText({ contentType: teaContentType })
)

const AcceptAdditions = Schema.String.check(Schema.makeFilter(
  (value) => Option.isSome(Htcpcp.parseAcceptAdditions(value)),
  {
    expected: "an HTCPCP Accept-Additions header",
    description: "HTCPCP Accept-Additions header"
  }
))

const Safe = Schema.String.check(Schema.makeFilter(
  (value) => Option.isSome(Htcpcp.parseSafe(value)),
  {
    expected: "an HTCPCP Safe header",
    description: "HTCPCP Safe header"
  }
))

const Alternates = Schema.String.check(Schema.makeFilter(
  (value) => Option.isSome(Htcpcp.parseAlternates(value)),
  {
    expected: "an HTCPCP Alternates header",
    description: "HTCPCP Alternates header"
  }
))

const responseHeaders = {
  safe: Schema.optionalKey(Safe),
  alternates: Schema.optionalKey(Alternates)
}

const discoveryHeaders = {
  ...responseHeaders,
  alternates: Schema.String.check(Schema.makeFilter(
    (value) =>
      Option.exists(
        Htcpcp.parseAlternates(value),
        (variants) => variants.some((variant) => variant.beverage === "tea")
      ),
    {
      expected: "an HTCPCP Alternates header advertising at least one tea variety",
      description: "HTCPCP Alternates header advertising at least one tea variety"
    }
  ))
}

const Discovery = Schema.TaggedStruct("TeaDiscovery", { headers: Schema.Struct(discoveryHeaders) }).pipe(
  HttpApiSchema.encodeToWithHeaders(
    { body: HttpApiSchema.Empty(300), headers: discoveryHeaders },
    {
      decode: ({ headers }) => ({ _tag: "TeaDiscovery", headers }),
      encode: ({ headers }) => ({ body: undefined, headers })
    }
  )
)

const Teapot = Schema.TaggedStruct("Teapot", {}).pipe(
  HttpApiSchema.asNoContent({ decode: () => ({ _tag: "Teapot" }) }),
  HttpApiSchema.status("ImATeapot")
)

const Acknowledgment = Schema.Undefined.pipe(
  HttpApiSchema.asNoContent({ decode: constUndefined }),
  HttpApiSchema.status("NoContent")
)

/**
 * Options for a brewing endpoint with coffee and tea command payloads,
 * negotiation headers, discovery and appliance error responses.
 *
 * **When to use**
 *
 * Use with `HttpApiEndpoint.brew` or `HttpApiEndpoint.post` when the endpoint
 * needs path parameters or additional request and response schemas.
 *
 * **Details**
 *
 * The client and handler use `{ beverage, command }` payloads. The beverage
 * selects the wire media type and the command is sent as plain text. The
 * default successes cover an empty acknowledgment, a text representation
 * and a tea discovery response. Discovery carries its choices in
 * `headers.alternates`. Use `Htcpcp.parseAlternates` to read the choices.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const brewOptions = {
  payload: [CoffeePayload, TeaPayload],
  headers: { "accept-additions": Schema.optionalKey(AcceptAdditions) },
  success: [
    Discovery,
    HttpApiSchema.WithHeaders(Acknowledgment, responseHeaders),
    HttpApiSchema.WithHeaders(Schema.String.pipe(HttpApiSchema.asText()), responseHeaders)
  ],
  error: [
    HttpApiError.ForbiddenNoContent,
    HttpApiError.NotFoundNoContent,
    Schema.Array(Schema.String).pipe(HttpApiSchema.status("NotAcceptable")),
    Schema.String.pipe(HttpApiSchema.asText(), HttpApiSchema.status("UnsupportedMediaType")),
    HttpApiSchema.WithHeaders(Teapot, responseHeaders),
    HttpApiError.ServiceUnavailableNoContent
  ]
} as const

const rootOptions = { ...brewOptions, payload: [CoffeePayload, TeaDiscoveryPayload] as const }

const rootEndpoints = {
  BREW: <const Identifier extends string>(identifier: Identifier) => HttpApiEndpoint.brew(identifier, "/", rootOptions),
  POST: <const Identifier extends string>(identifier: Identifier) => HttpApiEndpoint.post(identifier, "/", rootOptions)
}

/**
 * Creates an appliance root endpoint constructor for coffee commands and tea
 * discovery.
 *
 * **Details**
 *
 * A tea request carries `{ beverage: "tea" }` and requires no command body.
 * A coffee request carries `{ beverage: "coffee", command }`. Use `BREW` for
 * either beverage or `POST` for the equivalent fallback.
 *
 * **Example** (Discovering teas with a generated client)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Htcpcp, HttpServer, HttpServerResponse } from "effect/http"
 * import { HttpApi, HttpApiBuilder, HttpApiGroup, HttpApiHtcpcp, HttpApiTest } from "effect/http-api"
 *
 * const Api = HttpApi.make("Appliance").add(
 *   HttpApiGroup.make("pot").add(HttpApiHtcpcp.root("BREW")("brew"))
 * )
 * const appliance = Htcpcp.makeHandler({
 *   teas: { "/darjeeling": () => Effect.succeed(HttpServerResponse.text("Darjeeling")) }
 * })
 * const Pot = HttpApiBuilder.group(Api, "pot", (handlers) =>
 *   handlers.handleRaw("brew", ({ request }) => Effect.orDie(appliance(request))))
 *
 * const program = Effect.gen(function*() {
 *   const client = yield* HttpApiTest.groups(Api, ["pot"])
 *   const [discovery, response] = yield* client.pot.brew({
 *     headers: {},
 *     payload: { beverage: "tea" },
 *     responseMode: "decoded-and-response"
 *   })
 *   return [response.status, discovery.headers.alternates]
 * }).pipe(Effect.provide([Pot, HttpServer.layerServices]), Effect.scoped)
 *
 * await Effect.runPromise(program) // => [300, '{"/darjeeling" 1 {type message/teapot}}']
 * ```
 *
 * @see {@link brew} for commands at a selected pot or tea variety
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const root = <const Method extends keyof typeof rootEndpoints>(method: Method): (typeof rootEndpoints)[Method] =>
  rootEndpoints[method]

/**
 * Creates a `BREW` endpoint for commands at a selected pot or tea variety.
 *
 * @see {@link post} for the equivalent POST endpoint
 * @see {@link root} for discovery without a command
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const brew = <const Identifier extends string, const Path extends HttpRouter.PathInput>(
  identifier: Identifier,
  path: Path
) => HttpApiEndpoint.brew(identifier, path, brewOptions)

/**
 * Creates the equivalent `POST` endpoint for clients and transports that use
 * the HTCPCP fallback.
 *
 * @see {@link brew} for the BREW endpoint
 * @see {@link root} for discovery at the appliance root over POST
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const post = <const Identifier extends string, const Path extends HttpRouter.PathInput>(
  identifier: Identifier,
  path: Path
) => HttpApiEndpoint.post(identifier, path, brewOptions)
