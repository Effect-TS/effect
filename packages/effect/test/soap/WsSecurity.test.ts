import { assert, describe, it } from "@effect/vitest"
import { Effect, Redacted, Schema } from "effect"
import { Digest, SecureRandom } from "effect/crypto"
import { Base64, type Xml } from "effect/encoding"
import { Headers } from "effect/http"
import { Soap, type SoapMiddleware, type SoapTransport, WsSecurity } from "effect/soap"

const operation = Soap.operation("Ping", { input: Schema.Struct({}) })

const request = (version: "1.1" | "1.2"): SoapTransport.SoapRequest => ({
  version,
  action: undefined,
  header: [],
  body: [],
  namespaces: {},
  headers: Headers.empty
})

// Runs a middleware on a request and returns the request it sends
const sent = Effect.fnUntraced(function*(middleware: SoapMiddleware.Implementation, version: "1.1" | "1.2" = "1.1") {
  let captured: SoapTransport.SoapRequest | undefined
  yield* middleware.call({
    operation,
    request: request(version),
    next: (request) => {
      captured = request
      return Effect.succeed({ status: 200, headers: Headers.empty, envelope: undefined })
    }
  })
  return captured!
})

const children = (element: Xml.Element) => element.children.flatMap((child) => typeof child === "string" ? [] : [child])

const describeElement = (element: Xml.Element): unknown => [
  element.name,
  element.attributes,
  element.children.map((child) => typeof child === "string" ? child : describeElement(child))
]

describe("WsSecurity", () => {
  it.effect("adds a UsernameToken with the password as text", () =>
    Effect.gen(function*() {
      const middleware = yield* WsSecurity.usernameToken({ username: "alice", password: Redacted.make("secret") })
      assert.isUndefined(middleware.understands)
      const [security] = (yield* sent(middleware)).header
      assert.deepStrictEqual(describeElement(security), [
        "wsse:Security",
        {
          "xmlns:wsse": WsSecurity.wsseNamespace,
          "xmlns:wsu": WsSecurity.wsuNamespace,
          "xmlns:soapenv": "http://schemas.xmlsoap.org/soap/envelope/",
          "soapenv:mustUnderstand": "1"
        },
        [[
          "wsse:UsernameToken",
          { "wsu:Id": "UT-1" },
          [
            ["wsse:Username", {}, ["alice"]],
            [
              "wsse:Password",
              {
                Type: "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText"
              },
              ["secret"]
            ]
          ]
        ]]
      ])
      // SOAP 1.2 marks the block with its own namespace and "true"
      const [security12] = (yield* sent(middleware, "1.2")).header
      assert.strictEqual(security12.attributes["xmlns:soapenv"], "http://www.w3.org/2003/05/soap-envelope")
      assert.strictEqual(security12.attributes["soapenv:mustUnderstand"], "true")
      const unmarked = yield* WsSecurity.usernameToken({
        username: "u",
        password: Redacted.make("p"),
        mustUnderstand: false
      })
      assert.deepStrictEqual(Object.keys((yield* sent(unmarked)).header[0].attributes), ["xmlns:wsse", "xmlns:wsu"])
    }))

  it.effect("adds a digest token with a nonce and a timestamp", () =>
    Effect.gen(function*() {
      const nonce = Uint8Array.from({ length: 16 }, (_, i) => i)
      const middleware = yield* WsSecurity.usernameToken({
        username: "u",
        password: Redacted.make("p"),
        passwordType: "PasswordDigest",
        timestamp: "5 minutes"
      }).pipe(
        Effect.provideService(SecureRandom.SecureRandom, SecureRandom.make((size) => nonce.slice(0, size))),
        Effect.provide(Digest.layerWebCrypto)
      )
      const [security] = (yield* sent(middleware)).header
      const [timestamp, token] = children(security)
      assert.deepStrictEqual(describeElement(timestamp), [
        "wsu:Timestamp",
        { "wsu:Id": "TS-1" },
        [
          ["wsu:Created", {}, ["1970-01-01T00:00:00.000Z"]],
          ["wsu:Expires", {}, ["1970-01-01T00:05:00.000Z"]]
        ]
      ])
      const [, password, nonceElement, created] = children(token)
      assert.deepStrictEqual(nonceElement.children, [Base64.encode(nonce)])
      assert.deepStrictEqual(created.children, ["1970-01-01T00:00:00.000Z"])
      // Base64(SHA-1(nonce + created + password))
      const input = new Uint8Array([...nonce, ...new TextEncoder().encode("1970-01-01T00:00:00.000Zp")])
      const expected = Base64.encode(new Uint8Array(yield* Effect.promise(() => crypto.subtle.digest("SHA-1", input))))
      assert.deepStrictEqual(password.children, [expected])
      assert.match(password.attributes.Type, /#PasswordDigest$/)
    }))
})
