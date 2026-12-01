import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Jwk from "effect/jose/Jwk"
import * as Jwt from "effect/jose/Jwt"
import * as Layer from "effect/Layer"
import { OAuth, Oidc } from "effect/oauth"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { cryptoLayer, failureReason, issuer, server, stubHttp } from "./utils.ts"

const now = 1_700_000_000
const redirectUri = "https://app.example/callback"

const atHash = async (accessToken: string) => {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken)))
  return Buffer.from(hash.subarray(0, 16)).toString("base64url")
}

const setup = Effect.gen(function*() {
  yield* TestClock.setTime(now * 1000)
  const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "k1" })
  const key = yield* Jwk.importPrivate(pair.privateKey, "ES256")
  const sign = (claims: Record<string, unknown>, typ?: string) =>
    Jwt.sign(
      Schema.Record(Schema.String, Schema.Unknown),
      { iss: issuer, sub: "user", aud: "client", iat: now, exp: now + 60, ...claims },
      key,
      typ === undefined ? undefined : { typ }
    ).pipe(Effect.map(Redacted.value), Effect.provide(cryptoLayer))
  let tokenBody: Record<string, unknown> = {}
  const http = stubHttp((request) => {
    switch (request.url) {
      case server.jwks_uri:
        return Response.json({ keys: [pair.publicKey] })
      case server.token_endpoint:
        return Response.json({ access_token: "access", token_type: "Bearer", ...tokenBody })
      default:
        return request.headers.authorization === "Bearer access"
          ? Response.json({ sub: "user", email: "user@example.com" })
          : new Response(null, { status: 401 })
    }
  })
  const client = yield* Oidc.make({ server, clientId: "client", audiences: ["client2"] }).pipe(
    Effect.provide(Layer.merge(cryptoLayer, http.layer))
  )
  return {
    client,
    sign,
    requests: http.requests,
    setTokenBody: (body: Record<string, unknown>) => {
      tokenBody = body
    }
  }
}).pipe(Effect.provide(cryptoLayer))

describe("callback", () => {
  it.effect("requests openid with a nonce and verifies the ID token against the transaction", () =>
    Effect.gen(function*() {
      const { client, requests, setTokenBody, sign } = yield* setup
      const { transaction, url } = yield* client.authorize({
        redirectUri,
        scopes: ["email", "openid"],
        maxAge: "5 minutes"
      })
      assert.strictEqual(url.searchParams.get("scope"), "openid email")
      assert.strictEqual(url.searchParams.get("max_age"), "300")
      assert.strictEqual(url.searchParams.get("nonce"), transaction.nonce)
      assert.strictEqual(transaction.maxAge, 300)
      const reserved = yield* failureReason(client.authorize({ redirectUri, parameters: { nonce: "n" } }))
      assert.strictEqual(reserved._tag, "RequestFailed")

      setTokenBody({
        id_token: yield* sign({
          nonce: transaction.nonce,
          auth_time: now,
          at_hash: yield* Effect.promise(() => atHash("access"))
        })
      })
      const result = yield* client.callback(transaction, { code: "code", state: transaction.state })
      assert.strictEqual(result.claims.sub, "user")
      assert.strictEqual(Redacted.value(result.accessToken), "access")
      // The key set is fetched once and reused.
      yield* client.verifyIdToken(result.idToken!, { nonce: transaction.nonce })
      assert.strictEqual(requests.filter((request) => request.url === server.jwks_uri).length, 1)

      // `verifyIdToken` trusts `client2`, but the callback needs a token for `client`.
      const forClient2 = yield* sign({ nonce: transaction.nonce, auth_time: now, aud: "client2" })
      yield* client.verifyIdToken(forClient2)
      setTokenBody({ id_token: forClient2 })
      const otherClient = yield* failureReason(client.callback(transaction, { code: "code", state: transaction.state }))
      assert.strictEqual(otherClient._tag, "VerificationFailed")

      setTokenBody({})
      const missing = yield* failureReason(client.callback(transaction, { code: "code", state: transaction.state }))
      assert.strictEqual(missing._tag, "VerificationFailed")
    }))
})

it.effect("verifyIdToken rejects tokens that fail a protocol check", () =>
  Effect.gen(function*() {
    const { client, sign } = yield* setup
    const options = { nonce: "n", maxAge: "1 minute", requestedAt: now * 1000, accessToken: "access" } as const
    const valid = { nonce: "n", auth_time: now }
    yield* client.verifyIdToken(yield* sign(valid), options)

    const rejected: Array<[Record<string, unknown>, string?]> = [
      [{ ...valid, nonce: "other" }],
      [{ ...valid, aud: "other" }],
      [{ ...valid, iss: "https://other.example" }],
      [{ ...valid, exp: now - 31 }],
      [{ ...valid, azp: "other" }],
      [{ ...valid, aud: ["client", "untrusted"], azp: "client" }],
      [{ ...valid, aud: ["client", "client2"] }],
      [{ ...valid, iat: now + 31 }],
      [{ ...valid, auth_time: now + 31 }],
      [{ ...valid, auth_time: now - 120 }],
      [{ nonce: "n" }],
      [{ ...valid, at_hash: "wrong" }],
      [valid, "at+jwt"]
    ]
    for (const [claims, typ] of rejected) {
      const reason = yield* failureReason(client.verifyIdToken(yield* sign(claims, typ), options))
      assert.strictEqual(reason._tag, "VerificationFailed", JSON.stringify(claims))
    }
    // Within the default 30 second clock tolerance.
    yield* client.verifyIdToken(yield* sign({ ...valid, exp: now - 29 }), options)
    yield* client.verifyIdToken(yield* sign({ ...valid, aud: ["client", "client2"], azp: "client" }), options)
  }))

it.effect("userInfo sends the access token and checks the subject", () =>
  Effect.gen(function*() {
    const { client } = yield* setup
    assert.deepStrictEqual(yield* client.userInfo("access", { subject: "user" }), {
      sub: "user",
      email: "user@example.com"
    })
    assert.strictEqual(
      (yield* failureReason(client.userInfo("access", { subject: "other" })))._tag,
      "VerificationFailed"
    )
    assert.deepInclude(yield* failureReason(client.userInfo("expired")), { _tag: "RequestFailed", status: 401 })
  }))

it.effect("layer provides the client as OAuth.Client", () =>
  Effect.gen(function*() {
    const oauth = yield* OAuth.Client
    const oidc = yield* Oidc.Client
    assert.strictEqual(oauth, oidc as unknown)
  }).pipe(
    Effect.provide(
      Oidc.layer({ server, clientId: "client" }).pipe(
        Layer.provide(Layer.merge(cryptoLayer, stubHttp(() => new Response()).layer))
      )
    )
  ))
