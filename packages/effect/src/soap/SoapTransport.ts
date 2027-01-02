/**
 * The transport that sends SOAP requests for `SoapClient`, and its HTTP
 * implementation.
 *
 * A `SoapRequest` holds the envelope's parts before they are written, so
 * middleware can add header blocks and HTTP headers; a `SoapResponse` holds
 * the decoded envelope. The HTTP transport follows the SOAP 1.1 and 1.2 HTTP
 * bindings: it posts the envelope with the media type and action of its SOAP
 * version, and reads a SOAP envelope from any status, since faults arrive
 * with `500` or `400`.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import type * as Xml from "../encoding/Xml.ts"
import * as Headers from "../http/Headers.ts"
import * as HttpClient from "../http/HttpClient.ts"
import * as HttpClientRequest from "../http/HttpClientRequest.ts"
import { parseRetryAfter } from "../internal/graphqlHeaders.ts"
import * as Layer from "../Layer.ts"
import * as Stream from "../Stream.ts"
import * as SoapClientError from "./SoapClientError.ts"
import * as SoapEnvelope from "./SoapEnvelope.ts"

/**
 * A request about to be sent.
 *
 * **Details**
 *
 * - `header` holds the header blocks and `body` the Body's children, as
 *   elements whose names use the prefixes in `namespaces`.
 * - `namespaces` maps prefixes to namespace names declared on the Envelope.
 * - `headers` holds HTTP headers added to the transport's own.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface SoapRequest {
  readonly version: SoapEnvelope.Version
  readonly action: string | undefined
  readonly header: ReadonlyArray<Xml.Element>
  readonly body: ReadonlyArray<Xml.Element>
  readonly namespaces: Readonly<Record<string, string>>
  readonly headers: Headers.Headers
}

/**
 * A response with its decoded envelope, or `undefined` for a response without
 * one, such as `202 Accepted` for a one-way operation.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface SoapResponse {
  readonly status: number
  readonly headers: Headers.Headers
  readonly envelope: SoapEnvelope.Envelope | undefined
}

/**
 * The service `SoapClient` sends requests with.
 *
 * **Details**
 *
 * `send` fails with a `TransportError` when no SOAP response arrived and a
 * `DecodeError` when the response is not a valid envelope. Provide one with
 * {@link layerHttp}, or with `Layer.succeed` in tests.
 *
 * **Gotchas**
 *
 * The client reads a response envelope's elements by their resolved
 * namespaces, which hand-built elements lack. In tests, build response
 * envelopes with `SoapEnvelope.decodeString`.
 *
 * **Example** (A transport for tests)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { Headers } from "effect/http"
 * import { SoapEnvelope, SoapTransport } from "effect/soap"
 *
 * const response = `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">` +
 *   `<soapenv:Body><o:GetOrdersResponse xmlns:o="urn:example:orders"/></soapenv:Body></soapenv:Envelope>`
 *
 * const TestTransport = Layer.succeed(SoapTransport.SoapTransport)({
 *   send: () =>
 *     SoapEnvelope.decodeString(response).pipe(
 *       Effect.map((envelope) => ({ status: 200, headers: Headers.empty, envelope })),
 *       Effect.orDie
 *     )
 * })
 * ```
 *
 * @stability experimental
 * @category services
 * @since 4.2.1
 */
export class SoapTransport extends Context.Service<SoapTransport, {
  readonly send: (
    request: SoapRequest
  ) => Effect.Effect<
    SoapResponse,
    SoapClientError.TransportError | SoapClientError.EncodeError | SoapClientError.DecodeError
  >
}>()("effect/soap/SoapTransport") {}

const maxErrorBody = 4096

const charsetOf = (contentType: string | undefined): string | undefined =>
  contentType === undefined ? undefined : /;\s*charset="?([^";\s]+)"?/i.exec(contentType)?.[1]

const isNotSpace = (byte: number): boolean => byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d

const isXmlMediaType = (contentType: string | undefined): boolean => {
  if (contentType === undefined) return false
  const semicolon = contentType.indexOf(";")
  const type = (semicolon === -1 ? contentType : contentType.slice(0, semicolon)).trim().toLowerCase()
  return type === "text/xml" || type === "application/xml" || (type.endsWith("+xml") && type.includes("/"))
}

/**
 * Makes an HTTP transport that posts every request to `url`.
 *
 * **Details**
 *
 * - `headers` are sent with every request, before the request's own.
 * - A SOAP 1.1 request has `Content-Type: text/xml; charset=utf-8` and a
 *   quoted `SOAPAction` header; a SOAP 1.2 request has
 *   `application/soap+xml` with an `action` parameter.
 * - A response with an XML media type, `text/xml`, `application/xml` or any
 *   `+xml` type such as `application/soap+xml`, is decoded as an envelope at
 *   any status. `202` and `204` responses, and other successful responses
 *   with an empty body, whatever their media type, have no envelope. Anything
 *   else, including a body that cannot be read, fails with a `TransportError`
 *   holding the status, the
 *   start of the body when there is one, and the delay of a `Retry-After`
 *   header.
 * - The charset of the response's `Content-Type` is honored, including
 *   charsets other than UTF-8.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const makeHttp = (options: {
  readonly url: string | URL
  readonly headers?: Headers.Input | undefined
}): Effect.Effect<SoapTransport["Service"], never, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const client = yield* HttpClient.HttpClient
    const baseHeaders = Headers.fromInput(options.headers)
    return {
      send: Effect.fnUntraced(function*(request) {
        const bytes = yield* SoapEnvelope.encodeBytes({
          version: request.version,
          header: request.header,
          body: request.body,
          namespaces: request.namespaces
        }).pipe(
          Effect.mapError((cause) => new SoapClientError.EncodeError({ description: cause.message, cause }))
        )
        const binding = SoapEnvelope.httpHeaders(request.version, request.action)
        const httpRequest = HttpClientRequest.post(options.url).pipe(
          HttpClientRequest.setHeaders(baseHeaders),
          HttpClientRequest.setHeaders(binding.headers),
          HttpClientRequest.setHeaders(request.headers),
          HttpClientRequest.bodyUint8Array(bytes, binding.contentType)
        )
        const response = yield* client.execute(httpRequest).pipe(
          Effect.mapError((error) => SoapClientError.TransportError.fromHttpClientError(error))
        )
        const contentType = response.headers["content-type"]
        if (response.status === 202 || response.status === 204) {
          return { status: response.status, headers: response.headers, envelope: undefined }
        }
        if (!isXmlMediaType(contentType)) {
          const text = yield* response.text.pipe(
            Effect.mapError((error) => SoapClientError.TransportError.fromHttpClientError(error))
          )
          if (text.length === 0 && response.status >= 200 && response.status < 300) {
            return { status: response.status, headers: response.headers, envelope: undefined }
          }
          return yield* new SoapClientError.TransportError({
            description: `HTTP ${response.status} without a SOAP envelope`,
            status: response.status,
            headers: response.headers,
            body: text.slice(0, maxErrorBody),
            retryAfter: parseRetryAfter(response.headers["retry-after"], Date.now())
          })
        }
        // A successful response with an empty body has no envelope, whatever
        // its media type
        let empty = true
        const body = Stream.map(response.stream, (bytes) => {
          if (empty && bytes.some(isNotSpace)) empty = false
          return bytes
        })
        const success = response.status >= 200 && response.status < 300
        const envelope = yield* SoapEnvelope.decodeStream(body, { charset: charsetOf(contentType) }).pipe(
          Effect.map((envelope): SoapEnvelope.Envelope | undefined => envelope),
          Effect.catchIf(
            (cause) => success && empty && SoapEnvelope.isSoapEnvelopeError(cause),
            () => Effect.succeed(undefined)
          ),
          Effect.mapError((cause) =>
            SoapEnvelope.isSoapEnvelopeError(cause)
              ? new SoapClientError.DecodeError({ description: cause.message, status: response.status, cause })
              : SoapClientError.TransportError.fromHttpClientError(cause)
          )
        )
        return { status: response.status, headers: response.headers, envelope }
      })
    } satisfies SoapTransport["Service"]
  })

/**
 * Provides an HTTP {@link SoapTransport} that posts every request to `url`.
 *
 * **Example** (Posting to a service endpoint)
 *
 * ```ts
 * import { SoapTransport } from "effect/soap"
 *
 * const Transport = SoapTransport.layerHttp({
 *   url: "https://example.com/soap/orders"
 * })
 * ```
 *
 * @stability experimental
 * @category layers
 * @since 4.2.1
 */
export const layerHttp = (options: {
  readonly url: string | URL
  readonly headers?: Headers.Input | undefined
}): Layer.Layer<SoapTransport, never, HttpClient.HttpClient> => Layer.effect(SoapTransport)(makeHttp(options))
