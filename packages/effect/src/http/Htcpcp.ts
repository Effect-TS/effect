/**
 * Coffee pot and tea appliance requests, headers and server handlers for
 * [RFC 2324](https://www.rfc-editor.org/rfc/rfc2324) and
 * [RFC 7168](https://www.rfc-editor.org/rfc/rfc7168).
 *
 * Use a transport that supports extension methods such as `BREW` and `WHEN`.
 * Node's HTTP/1 server parser rejects those methods and its HTTP/2 server
 * accepts them. Bun 1.4.5's Web `Request` converts both to `GET`. Use `POST`
 * as an equivalent brewing command on transports that cannot send `BREW`.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as ByteSize from "../ByteSize.ts"
import * as Effect from "../Effect.ts"
import * as Option from "../Option.ts"
import * as HttpClientRequest from "./HttpClientRequest.ts"
import type { HttpServerError } from "./HttpServerError.ts"
import * as HttpServerRequest from "./HttpServerRequest.ts"
import * as HttpServerResponse from "./HttpServerResponse.ts"
import * as HttpStatus from "./HttpStatus.ts"
import * as internal from "./internal/htcpcp.ts"
import * as MediaType from "./internal/mediaType.ts"

const coffee = internal.coffeeContentType
const tea = internal.teaContentType

const commandLimit = ByteSize.bytes(5)

const coffeeSchemes = new Set([
  "koffie",
  "q%c3%a6hv%c3%a6",
  "%d9%82%d9%87%d9%88%d8%a9",
  "akeita",
  "koffee",
  "kahva",
  "kafe",
  "caf%c3%a9",
  "%e5%92%96%e5%95%a1",
  "kava",
  "k%c3%a1va",
  "kaffe",
  "coffee",
  "kafo",
  "kohv",
  "kahvi",
  "%4baffee",
  "%ce%ba%ce%b1%cf%86%ce%ad",
  "%e0%a4%95%e0%a5%8c%e0%a4%ab%e0%a5%80",
  "%e3%82%b3%e3%83%bc%e3%83%92%e3%83%bc",
  "%ec%bb%a4%ed%94%bc",
  "%d0%ba%d0%be%d1%84%d0%b5",
  "%e0%b8%81%e0%b8%b2%e0%b9%81%e0%b8%9f"
])

/**
 * Address of a coffee pot, including its optional host, pot designator and additions.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface CoffeeUri {
  readonly host?: string | undefined
  readonly pot?: `pot-${string}` | undefined
  readonly additions: ReadonlyArray<string>
}

/**
 * Parses an RFC 2324 coffee URI, accepting each localized scheme and the
 * verified spelling of the French, Catalan and Galician alias.
 *
 * **Details**
 *
 * The host is normalized as an HTTP authority. Pot designators retain their
 * digits, including leading zeros. The URI carries addressing information
 * that callers can combine with the transport used by their appliance.
 *
 * @see {@link formatCoffeeUri} for writing the canonical scheme
 * @stability unstable
 * @category decoding
 * @since 4.3.0
 */
export const parseCoffeeUri = (input: string): Option.Option<CoffeeUri> => {
  const parts = /^([^:]+):(?:\/\/([^/?#]+))?(?:\/(pot-[0-9]+))?(?:\?([^#]*))?$/i.exec(input)
  if (parts === null || !coffeeSchemes.has(parts[1].toLowerCase())) return Option.none()
  const [, , authority, pot, query] = parts
  try {
    if (authority !== undefined && (!internal.isUri.test(authority) || authority.includes("@"))) return Option.none()
    const host = authority === undefined ? undefined : new URL(`http://${authority}`).host
    const additions = query === undefined ? [] : query.split(",").filter((part) => part !== "").map(decodeURIComponent)
    if (!additions.every((addition) => internal.isToken.test(addition))) return Option.none()
    return Option.some({ host, pot: pot?.toLowerCase() as CoffeeUri["pot"], additions })
  } catch {
    return Option.none()
  }
}

/**
 * Formats a coffee pot address using the canonical `coffee:` scheme.
 *
 * @see {@link parseCoffeeUri} for reading localized schemes
 * @stability unstable
 * @category encoding
 * @since 4.3.0
 */
export const formatCoffeeUri = (uri: CoffeeUri): string =>
  `coffee:${uri.host === undefined ? "" : `//${uri.host}`}${uri.pot === undefined ? "" : `/${uri.pot}`}${
    uri.additions.length === 0 ? "" : `?${uri.additions.map(encodeURIComponent).join(",")}`
  }`

/**
 * A requested addition with its quality and HTTP parameters.
 *
 * **Details**
 *
 * The name and parameter keys are normalized to lowercase. A quality of
 * `0` marks the addition as unacceptable. The name can be a wildcard.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Addition {
  readonly name: string
  readonly quality: number
  readonly parameters: ReadonlyMap<string, string | undefined>
}

/**
 * Parses coffee or tea `Accept-Additions` values, including wildcards,
 * quality values, quoted parameters and extension tokens.
 *
 * @stability unstable
 * @category decoding
 * @since 4.3.0
 */
export const parseAcceptAdditions = (input: string): Option.Option<ReadonlyArray<Addition>> => {
  const members = internal.list(input)
  if (Option.isNone(members)) return Option.none()
  const additions: Array<Addition> = []
  for (const member of members.value) {
    if (member === "") continue
    internal.additionName.lastIndex = 0
    const name = internal.additionName.exec(member)?.[0].toLowerCase()
    if (name === undefined) return Option.none()
    const parameters = new Map<string, string | undefined>()
    let quality = 1
    let hasQuality = false
    let index = name.length
    while (index < member.length) {
      internal.additionParameter.lastIndex = index
      const parameter = internal.additionParameter.exec(member)
      if (parameter === null) return Option.none()
      index = internal.additionParameter.lastIndex
      const key = parameter[1].toLowerCase()
      if (key === "q") {
        if (hasQuality || parameter[2] === undefined || !internal.isQuality.test(parameter[2])) return Option.none()
        quality = Number(parameter[2])
        hasQuality = true
      } else {
        if (parameters.has(key) || (!hasQuality && parameter[2] === undefined && parameter[3] === undefined)) {
          return Option.none()
        }
        parameters.set(key, parameter[3] === undefined ? parameter[2] : internal.unquote(parameter[3]))
      }
    }
    additions.push({ name, quality, parameters })
  }
  return Option.some(additions)
}

/**
 * Parses the `Safe` response header as an unconditional decision or an
 * `if-<condition>` token, such as `if-user-awake`.
 *
 * @stability unstable
 * @category decoding
 * @since 4.3.0
 */
export const parseSafe = (input: string): Option.Option<"yes" | "no" | `if-${string}`> => {
  const value = input.trim().toLowerCase()
  if (value === "yes" || value === "no") return Option.some(value)
  return value.startsWith("if-") && internal.isToken.test(value.slice(3))
    ? Option.some(value as `if-${string}`)
    : Option.none()
}

/**
 * A beverage variant advertised by a tea-capable pot.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Variant {
  readonly uri: string
  readonly beverage: "coffee" | "tea"
  readonly quality: number
}

/**
 * Reads coffee and tea variants from the `Alternates` response header.
 *
 * **Details**
 *
 * Accepts both the RFC 2295 quality syntax and the shorthand examples in
 * RFC 7168, where quality defaults to `1`. URIs can be relative to the
 * discovery request. The caller selects a variant before brewing.
 *
 * @stability unstable
 * @category decoding
 * @since 4.3.0
 */
export const parseAlternates = (input: string): Option.Option<ReadonlyArray<Variant>> => {
  const members = internal.list(input)
  if (Option.isNone(members)) return Option.none()
  const variants: Array<Variant> = []
  for (const member of members.value) {
    if (!member.startsWith("{")) continue
    const start = internal.variantStart.exec(member)
    if (start === null) return Option.none()
    const uri = internal.unquote(start[1])
    if (!internal.isUri.test(uri)) return Option.none()
    let mediaType: string | undefined
    let index = start[0].length
    while (member.slice(index).trim() !== "}") {
      internal.variantAttribute.lastIndex = index
      const attribute = internal.variantAttribute.exec(member)
      if (attribute === null) return Option.none()
      index = internal.variantAttribute.lastIndex
      if (attribute[1].toLowerCase() === "type") {
        if (mediaType !== undefined || attribute[2] === undefined) return Option.none()
        mediaType = MediaType.normalize(attribute[2])
      }
    }
    if (mediaType === tea || mediaType === coffee) {
      variants.push({ uri, beverage: mediaType === tea ? "tea" : "coffee", quality: Number(start[2] ?? 1) })
    }
  }
  return Option.some(variants)
}

/**
 * Creates a `BREW` request to discover teas, or to start or stop brewing a
 * selected coffee pot or tea variety.
 *
 * **Details**
 *
 * Pass the appliance root and select `tea` to discover choices with
 * {@link parseAlternates}. Send the next request to the selected variant
 * URI. Use `method: "POST"` for transports that require the fallback.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const brew = (
  url: string | URL,
  options: {
    readonly beverage: "coffee" | "tea"
    readonly command: "start" | "stop"
    readonly method?: "BREW" | "POST" | undefined
    readonly acceptAdditions?: string | undefined
  }
): HttpClientRequest.HttpClientRequest => {
  const request = options.method === "POST" ? HttpClientRequest.post(url) : HttpClientRequest.brew(url)
  return HttpClientRequest.bodyText(
    options.acceptAdditions === undefined
      ? request
      : HttpClientRequest.setHeader(request, "accept-additions", options.acceptAdditions),
    options.command,
    options.beverage === "tea" ? tea : coffee
  )
}

/**
 * Creates a `WHEN` request asking an appliance to stop pouring an addition.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const when = HttpClientRequest.when

/**
 * Creates a `PROPFIND` request for metadata about a pot or brewed resource.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const propfind = HttpClientRequest.propfind

/**
 * A brew command with the selected resource, additions and original request.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface BrewCommand {
  readonly command: "start" | "stop"
  readonly path: string
  readonly additions: ReadonlyArray<Addition>
  readonly request: HttpServerRequest.HttpServerRequest
}

const badRequestResponse = HttpServerResponse.empty({ status: HttpStatus.fromLiteral("BadRequest") })
const notFoundResponse = HttpServerResponse.empty({ status: HttpStatus.fromLiteral("NotFound") })
const unsupportedMediaTypeResponse = HttpServerResponse.empty({
  status: HttpStatus.fromLiteral("UnsupportedMediaType")
})
const imATeapotResponse = HttpServerResponse.empty({
  status: HttpStatus.fromLiteral("ImATeapot"),
  statusText: "I'm a teapot"
})

/**
 * Creates a `406` response listing the additions available on the appliance.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const additionsNotAcceptable = (available: ReadonlyArray<string>): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(available, { status: HttpStatus.fromLiteral("NotAcceptable") })

/**
 * Creates an Effect HTTP handler that dispatches coffee and tea commands to an
 * application's appliance operations.
 *
 * **Details**
 *
 * Mount at the appliance root using an all-method route, such as
 * `HttpRouter.add("*", "/*", handler)`. The root advertises configured teas in
 * `Alternates` without starting a tea brew. Variety paths use their exact
 * serialized spelling. Both brew verbs dispatch the same decoded command.
 *
 * Appliance operations own physical state, brewing strength, and serving the
 * beverage after a `stop` command. They can return `403` to reject a tea
 * recipe, {@link additionsNotAcceptable} to report available additions, or
 * `503` to signal temporary coffee unavailability. They can attach a
 * `Safe` header to describe whether a request can be repeated.
 *
 * **Example** (Discovering tea varieties)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Htcpcp, HttpClientRequest, HttpRouter, HttpServerResponse } from "effect/http"
 *
 * const appliance = Htcpcp.makeHandler({
 *   teas: { "/darjeeling": () => Effect.succeed(HttpServerResponse.text("Darjeeling")) }
 * })
 * const app = HttpRouter.toWebHandler(HttpRouter.add("*", "/*", appliance), { disableLogger: true })
 *
 * try {
 *   const request = Htcpcp.brew("http://localhost/", { beverage: "tea", command: "start", method: "POST" })
 *   const response = await app.handler(await Effect.runPromise(HttpClientRequest.toWeb(request)))
 *   response.status // => 300
 *   const choices = Option.getOrThrow(Htcpcp.parseAlternates(response.headers.get("alternates")!))
 *   choices[0].uri // => "/darjeeling"
 * } finally {
 *   await app.dispose()
 * }
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const makeHandler = <
  EC = never,
  RC = never,
  ET = never,
  RT = never,
  EG = never,
  RG = never,
  EP = never,
  RP = never,
  EW = never,
  RW = never
>(options: {
  readonly coffee?:
    | ((command: BrewCommand) => Effect.Effect<HttpServerResponse.HttpServerResponse, EC, RC>)
    | undefined
  readonly teas?:
    | Readonly<
      Record<
        `/${string}`,
        (command: BrewCommand) => Effect.Effect<HttpServerResponse.HttpServerResponse, ET, RT>
      >
    >
    | undefined
  readonly get?:
    | ((request: HttpServerRequest.HttpServerRequest) => Effect.Effect<HttpServerResponse.HttpServerResponse, EG, RG>)
    | undefined
  readonly propfind?:
    | ((request: HttpServerRequest.HttpServerRequest) => Effect.Effect<HttpServerResponse.HttpServerResponse, EP, RP>)
    | undefined
  readonly when?:
    | ((request: HttpServerRequest.HttpServerRequest) => Effect.Effect<HttpServerResponse.HttpServerResponse, EW, RW>)
    | undefined
}): (
  request: HttpServerRequest.HttpServerRequest
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  EC | ET | EG | EP | EW | HttpServerError,
  RC | RT | RG | RP | RW
> => {
  const teas = new Map<
    string,
    (command: BrewCommand) => Effect.Effect<HttpServerResponse.HttpServerResponse, ET, RT>
  >(Object.entries(options.teas ?? {}))
  for (const path of teas.keys()) {
    const url = new URL(path, "http://localhost")
    if (
      !path.startsWith("/") || path.startsWith("//") || path === "/" || !internal.isUri.test(path) ||
      url.pathname !== path || url.search || url.hash
    ) {
      throw new TypeError(`Invalid HTCPCP tea variety path: ${path}`)
    }
  }
  const allow = [
    "BREW",
    "POST",
    ...(options.get !== undefined ? ["GET", "HEAD"] : []),
    ...(options.propfind !== undefined ? ["PROPFIND"] : []),
    ...(options.when !== undefined ? ["WHEN"] : [])
  ].join(", ")
  const methodNotAllowed = HttpServerResponse.empty({
    status: HttpStatus.fromLiteral("MethodNotAllowed"),
    headers: { allow }
  })
  return Effect.fnUntraced(function*(request: HttpServerRequest.HttpServerRequest) {
    switch (request.method) {
      case "GET":
      case "HEAD":
        return options.get === undefined ? methodNotAllowed : yield* options.get(request)
      case "PROPFIND":
        return options.propfind === undefined ? methodNotAllowed : yield* options.propfind(request)
      case "WHEN":
        return options.when === undefined ? methodNotAllowed : yield* options.when(request)
      case "BREW":
      case "POST":
        break
      default:
        return methodNotAllowed
    }

    const url = HttpServerRequest.toURL(request)
    if (Option.isNone(url)) return badRequestResponse
    const path = url.value.pathname
    const contentType = MediaType.normalize(request.headers["content-type"] ?? "")
    const isTea = contentType === tea
    if (!isTea && contentType !== coffee) return unsupportedMediaTypeResponse

    const advertises = path === "/" && teas.size > 0
    const alternates = advertises
      ? formatAlternates(request, options.coffee !== undefined, teas.keys())
      : undefined
    if (isTea && alternates !== undefined) {
      return HttpServerResponse.empty({
        status: HttpStatus.fromLiteral("MultipleChoices"),
        headers: { alternates }
      })
    }
    const handler = isTea ? teas.get(path) : options.coffee
    if (handler === undefined) {
      return isTea
        ? notFoundResponse
        : alternates === undefined
        ? imATeapotResponse
        : HttpServerResponse.setHeader(imATeapotResponse, "alternates", alternates)
    }
    const additions = parseAcceptAdditions(request.headers["accept-additions"] ?? "")
    if (Option.isNone(additions)) return badRequestResponse
    const limit = yield* HttpServerRequest.MaxBodySize
    const command = yield* Effect.provideService(
      request.text,
      HttpServerRequest.MaxBodySize,
      limit === undefined ? commandLimit : ByteSize.min(limit, commandLimit)
    )
    if (command !== "start" && command !== "stop") return badRequestResponse

    const response = yield* handler({ command, path, additions: additions.value, request })
    return alternates === undefined ? response : HttpServerResponse.setHeader(response, "alternates", alternates)
  })
}

const formatAlternates = (
  request: HttpServerRequest.HttpServerRequest,
  hasCoffee: boolean,
  teaPaths: Iterable<string>
): string => {
  // The mounted router exposes a local URL. Choices must resolve from the client-visible root.
  const original = HttpServerRequest.toURL(request.modify({ url: request.originalUrl }))
  const base = Option.isNone(original) ? "" : original.value.pathname.replace(/^\/+/, "/").replace(/\/+$/, "")
  const variants = hasCoffee ? [`{"${base}/" 1 {type ${coffee}}}`] : []
  for (const path of teaPaths) variants.push(`{"${base}${path}" 1 {type ${tea}}}`)
  return variants.join(", ")
}
