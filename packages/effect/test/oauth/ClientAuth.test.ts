import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Jwk from "effect/jose/Jwk"
import * as Jwt from "effect/jose/Jwt"
import { ClientAuth } from "effect/oauth"
import * as Redacted from "effect/Redacted"
import * as TestClock from "effect/testing/TestClock"
import { cryptoLayer } from "./utils.ts"

const request = { clientId: "client:1", issuer: "https://issuer.example", endpoint: "https://issuer.example/token" }

it.effect("secretBasic form-encodes the client ID and secret (RFC 6749 section 2.3.1)", () =>
  Effect.gen(function*() {
    const credentials = yield* ClientAuth.secretBasic(Redacted.make("s3cret %+"))(request)
    assert.deepStrictEqual(credentials, {
      headers: { authorization: `Basic ${btoa("client%3A1:s3cret+%25%2B")}` }
    })
  }))

it.effect("jwt signs a short-lived assertion for the issuer", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(1_000_000)
    const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "k1" })
    const key = yield* Jwk.importPrivate(pair.privateKey, "ES256")
    const credentials = yield* ClientAuth.jwt(key, { lifetime: "2 minutes" })(request)
    const params = credentials.params!
    assert.strictEqual(params.client_id, "client:1")
    assert.strictEqual(params.client_assertion_type, "urn:ietf:params:oauth:client-assertion-type:jwt-bearer")
    const { claims } = yield* Jwt.verify(
      Jwt.RegisteredClaims,
      params.client_assertion!,
      yield* Jwk.importPublic(pair.publicKey, "ES256"),
      {
        audience: request.issuer
      }
    )
    assert.deepInclude(claims, { iss: "client:1", sub: "client:1", aud: request.issuer, iat: 1000, exp: 1120 })
    assert.isString(claims.jti)
  }).pipe(Effect.provide(cryptoLayer)))
