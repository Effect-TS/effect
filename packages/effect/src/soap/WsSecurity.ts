/**
 * WS-Security middleware for `SoapClient`: UsernameToken authentication and
 * timestamps, as described by the OASIS Web Services Security 1.1 SOAP
 * Message Security and Username Token Profile specifications.
 *
 * The middleware adds a `wsse:Security` header block to every request. It
 * does not process `wsse:Security` blocks in responses, so a response with one
 * marked `mustUnderstand` fails the call with a `MustUnderstandError`.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Digest from "../crypto/Digest.ts"
import * as SecureRandom from "../crypto/SecureRandom.ts"
import * as DateTime from "../DateTime.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Base64 from "../encoding/Base64.ts"
import type * as Xml from "../encoding/Xml.ts"
import * as Redacted from "../Redacted.ts"
import type * as SoapEnvelope from "./SoapEnvelope.ts"
import * as SoapMiddleware from "./SoapMiddleware.ts"

/**
 * The WS-Security 1.0 extension namespace, bound to `wsse`.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.1
 */
export const wsseNamespace = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"

/**
 * The WS-Security 1.0 utility namespace, bound to `wsu`.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.1
 */
export const wsuNamespace = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd"

const tokenProfile = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0"
const base64Binary = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary"

const envelopeNamespaces: Record<SoapEnvelope.Version, string> = {
  "1.1": "http://schemas.xmlsoap.org/soap/envelope/",
  "1.2": "http://www.w3.org/2003/05/soap-envelope"
}

const textEncoder = new TextEncoder()

const element = (
  name: string,
  attributes: Readonly<Record<string, string>>,
  children: ReadonlyArray<Xml.Element | string>
): Xml.Element => ({ name, attributes, children })

const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * Options for {@link usernameToken}.
 *
 * **Details**
 *
 * - `passwordType` is `"PasswordText"` by default, which sends the password
 *   itself and relies on TLS, as many services expect. `"PasswordDigest"` sends
 *   `Base64(SHA-1(nonce + created + password))` with a fresh nonce.
 * - `nonce` adds a nonce and creation time to a `PasswordText` token too.
 *   Digest tokens always have them.
 * - `timestamp` adds a `wsu:Timestamp` that expires after that duration.
 * - `mustUnderstand` marks the header block as one the service must process.
 *   Defaults to `true`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface UsernameTokenOptions {
  readonly username: string
  readonly password: Redacted.Redacted<string>
  readonly passwordType?: "PasswordText" | "PasswordDigest" | undefined
  readonly nonce?: boolean | undefined
  readonly timestamp?: Duration.Input | undefined
  readonly mustUnderstand?: boolean | undefined
}

/**
 * Makes a middleware implementation that sends a WS-Security UsernameToken
 * with every request.
 *
 * **Details**
 *
 * A token with a nonce needs `SecureRandom`, and a digest token also needs
 * `Digest`, when the middleware is made. Options whose password type or nonce
 * is not known statically require both. Each request gets a fresh nonce and
 * creation time from the Effect clock.
 *
 * Only requests are changed: a `wsse:Security` header block in a response is
 * not processed, so one that must be understood fails the call.
 *
 * **Example** (Authenticating with a username and password)
 *
 * ```ts
 * import { Effect, Layer, Redacted } from "effect"
 * import { SoapMiddleware, WsSecurity } from "effect/soap"
 *
 * class OrdersAuth extends SoapMiddleware.Service<OrdersAuth>()("app/OrdersAuth") {}
 *
 * const OrdersAuthLive = Layer.effect(
 *   OrdersAuth,
 *   WsSecurity.usernameToken({ username: "alice", password: Redacted.make("secret") })
 * )
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const usernameToken: {
  (
    options: UsernameTokenOptions & {
      readonly passwordType?: "PasswordText" | undefined
      readonly nonce?: false | undefined
    }
  ): Effect.Effect<SoapMiddleware.Implementation>
  (
    options: UsernameTokenOptions & { readonly passwordType?: "PasswordText" | undefined; readonly nonce: true }
  ): Effect.Effect<SoapMiddleware.Implementation, never, SecureRandom.SecureRandom>
  (
    options: UsernameTokenOptions
  ): Effect.Effect<SoapMiddleware.Implementation, never, Digest.Digest | SecureRandom.SecureRandom>
} = Effect.fnUntraced(function*(options: UsernameTokenOptions) {
  const digest = options.passwordType === "PasswordDigest"
  const withNonce = digest || options.nonce === true
  const random = withNonce ? yield* SecureRandom.SecureRandom : undefined
  const digests = digest ? yield* Digest.Digest : undefined
  const timestamp = options.timestamp === undefined ? undefined : Duration.fromInputUnsafe(options.timestamp)
  const mustUnderstand = options.mustUnderstand ?? true

  const token = Effect.fnUntraced(function*() {
    const now = yield* DateTime.now
    const created = DateTime.formatIso(now)
    const password = Redacted.value(options.password)
    const children: Array<Xml.Element> = [element("wsse:Username", {}, [options.username])]
    if (random === undefined) {
      children.push(element("wsse:Password", { Type: `${tokenProfile}#PasswordText` }, [password]))
      return { now, children }
    }
    const nonce = yield* random.randomBytes(16)
    const value = digests === undefined ? password : Base64.encode(
      yield* digests.digest(
        Digest.sha1,
        concat(nonce, textEncoder.encode(created), textEncoder.encode(password))
      )
    )
    children.push(
      element("wsse:Password", { Type: `${tokenProfile}#${digest ? "PasswordDigest" : "PasswordText"}` }, [value]),
      element("wsse:Nonce", { EncodingType: base64Binary }, [Base64.encode(nonce)]),
      element("wsu:Created", {}, [created])
    )
    return { now, children }
  })

  return SoapMiddleware.mapRequest(
    Effect.fnUntraced(function*(request) {
      const { children, now } = yield* token()
      const attributes: Record<string, string> = { "xmlns:wsse": wsseNamespace, "xmlns:wsu": wsuNamespace }
      if (mustUnderstand) {
        attributes["xmlns:soapenv"] = envelopeNamespaces[request.version]
        attributes["soapenv:mustUnderstand"] = request.version === "1.1" ? "1" : "true"
      }
      const blocks: Array<Xml.Element> = []
      if (timestamp !== undefined) {
        blocks.push(element("wsu:Timestamp", { "wsu:Id": "TS-1" }, [
          element("wsu:Created", {}, [DateTime.formatIso(now)]),
          element("wsu:Expires", {}, [DateTime.formatIso(DateTime.addDuration(now, timestamp))])
        ]))
      }
      blocks.push(element("wsse:UsernameToken", { "wsu:Id": "UT-1" }, children))
      return { ...request, header: [...request.header, element("wsse:Security", attributes, blocks)] }
    })
  )
}) as any
