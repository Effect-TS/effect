import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Jwk from "effect/jose/Jwk"
import * as Jws from "effect/jose/Jws"
import * as Jwt from "effect/jose/Jwt"
import * as Layer from "effect/Layer"
import { Dpop, OAuth, Oidc } from "effect/oauth"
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
    requests: http.requests,
    sign,
    setTokenBody: (body: Record<string, unknown>) => {
      tokenBody = body
    }
  }
}).pipe(Effect.provide(cryptoLayer))

describe("callback", () => {
  it.effect("requests openid with a nonce and verifies the ID token against the transaction", () =>
    Effect.gen(function*() {
      const { client, setTokenBody, sign } = yield* setup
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

  it.effect("rejects a transaction without a nonce before redeeming the code", () =>
    Effect.gen(function*() {
      const { client, requests } = yield* setup
      const { transaction } = yield* client.authorize({ redirectUri })
      const { nonce: _, ...withoutNonce } = transaction
      assert.deepInclude(
        yield* failureReason(client.verifyCallback(withoutNonce, { code: "code", state: transaction.state })),
        { _tag: "CallbackRejected", reason: "transactionMismatch" }
      )
      assert.deepStrictEqual(
        yield* client.verifyCallback(transaction, { code: "code", state: transaction.state }),
        { code: "code" }
      )
      const reason = yield* failureReason(client.callback(withoutNonce, { code: "code", state: transaction.state }))
      assert.deepInclude(reason, { _tag: "CallbackRejected", reason: "transactionMismatch" })
      assert.strictEqual(requests.length, 0)
    }))
})

it.effect("algorithms pins accepted ID token signing algorithms", () =>
  Effect.gen(function*() {
    const { sign } = yield* setup
    const es256Pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "k-es256" })
    const es384Pair = yield* Jwk.generateKeyPair({ algorithm: "ES384", kid: "k-es384" })
    const es256Key = yield* Jwk.importPrivate(es256Pair.privateKey, "ES256")
    const es384Key = yield* Jwk.importPrivate(es384Pair.privateKey, "ES384")
    const http = stubHttp(() => Response.json({ keys: [es256Pair.publicKey, es384Pair.publicKey] }))
    const algorithms: Array<Jwk.AsymmetricAlgorithm> = ["ES384"]
    const pinned = yield* Oidc.make({ server, clientId: "client", algorithms }).pipe(
      Effect.provide(Layer.merge(cryptoLayer, http.layer))
    )
    algorithms.push("ES256")
    const signWith = (signingKey: Jwk.PrivateKey) =>
      Jwt.sign(
        Schema.Record(Schema.String, Schema.Unknown),
        { iss: issuer, sub: "user", aud: "client", iat: now, exp: now + 60 },
        signingKey
      )
    yield* pinned.verifyIdToken(yield* signWith(es384Key))
    const wrongAlg = yield* failureReason(pinned.verifyIdToken(yield* signWith(es256Key)))
    assert.strictEqual(wrongAlg._tag, "VerificationFailed")
    // Ensure setup's unused `sign` isn't flagged while keeping time initialized.
    assert.isFunction(sign)
  }).pipe(Effect.provide(cryptoLayer)))

it.effect("maps JWKS outages to RequestFailed and disables redirects on jwks_uri and userInfo", () =>
  Effect.gen(function*() {
    const { sign } = yield* setup
    const idToken = yield* sign({})

    const outageHttp = stubHttp(() => new Response(null, { status: 503 }))
    const outageClient = yield* Oidc.make({ server, clientId: "client" }).pipe(
      Effect.provide(Layer.merge(cryptoLayer, outageHttp.layer))
    )
    const outage = yield* failureReason(outageClient.verifyIdToken(idToken))
    assert.deepInclude(outage, { _tag: "RequestFailed", endpoint: "discovery" })

    const redirectHttp = stubHttp((request) =>
      request.url === server.jwks_uri
        ? new Response(null, { status: 302, headers: { location: "https://attacker.example/jwks" } })
        : new Response(null, { status: 307, headers: { location: "https://attacker.example/userinfo" } })
    )
    const redirectClient = yield* Oidc.make({
      server,
      clientId: "client",
      transformClient: HttpClient.followRedirects()
    }).pipe(Effect.provide(Layer.merge(cryptoLayer, redirectHttp.layer)))

    const jwksRedirect = yield* failureReason(redirectClient.verifyIdToken(idToken))
    assert.deepInclude(jwksRedirect, { _tag: "RequestFailed", endpoint: "discovery" })
    assert.strictEqual(redirectHttp.requests.filter((r) => r.url === server.jwks_uri).length, 1)

    const userInfoRedirect = yield* failureReason(redirectClient.userInfo("access"))
    assert.deepInclude(userInfoRedirect, { _tag: "RequestFailed", endpoint: "userinfo", status: 307 })
    assert.strictEqual(redirectHttp.requests.length, 2)
  }).pipe(Effect.provide(cryptoLayer)))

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

    const minimal = yield* Oidc.make({
      server: { issuer, token_endpoint: server.token_endpoint },
      clientId: "client"
    }).pipe(Effect.provide(Layer.merge(cryptoLayer, stubHttp(() => new Response()).layer)))
    assert.deepInclude(yield* failureReason(minimal.userInfo("access")), {
      _tag: "Unsupported",
      endpoint: "userinfo"
    })
    assert.deepInclude(yield* failureReason(minimal.verifyIdToken("a.b.c")), {
      _tag: "Unsupported",
      endpoint: "discovery"
    })
  }))

it.effect("supports DPoP across authorize, callback, and userInfo with WWW-Authenticate nonce challenge", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(now * 1000)
    const idpPair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "idp-1" })
    const idpKey = yield* Jwk.importPrivate(idpPair.privateKey, "ES256")
    const dpop = yield* Dpop.generate("ES256")
    const dpopPublic = yield* Jwk.importPublic(dpop.publicJwk, "ES256")
    let idToken = ""

    const http = stubHttp((request) => {
      switch (request.url) {
        case server.jwks_uri:
          return Response.json({ keys: [idpPair.publicKey] })
        case server.token_endpoint: {
          assert.isString(request.headers.dpop)
          return Response.json({ access_token: "dpop-access", token_type: "DPoP", id_token: idToken })
        }
        default: {
          assert.strictEqual(request.headers.authorization, "DPoP dpop-access")
          const payload = JSON.parse(Buffer.from(request.headers.dpop!.split(".")[1], "base64url").toString("utf8"))
          if (payload.nonce === undefined) {
            return new Response(null, {
              status: 401,
              headers: {
                "WWW-Authenticate": "Bearer realm=\"idp, DPoP\", DPoP error=\"use_dpop_nonce\", algs=\"ES256\"",
                "DPoP-Nonce": "rs-n1"
              }
            })
          }
          assert.strictEqual(payload.nonce, "rs-n1")
          return Response.json({ sub: "user", email: "user@example.com" })
        }
      }
    })

    const client = yield* Oidc.make({ server, clientId: "client", dpop }).pipe(
      Effect.provide(Layer.merge(cryptoLayer, http.layer))
    )

    const { transaction, url } = yield* client.authorize({ redirectUri })
    assert.strictEqual(url.searchParams.get("dpop_jkt"), dpop.thumbprint)
    assert.strictEqual(transaction.dpopJkt, dpop.thumbprint)

    idToken = Redacted.value(
      yield* Jwt.sign(
        Schema.Record(Schema.String, Schema.Unknown),
        {
          iss: issuer,
          sub: "user",
          aud: "client",
          iat: now,
          exp: now + 60,
          nonce: transaction.nonce,
          at_hash: yield* Effect.promise(() => atHash("dpop-access"))
        },
        idpKey
      )
    )

    const exchanged = yield* client.callback(transaction, { code: "code", state: transaction.state })
    assert.strictEqual(exchanged.tokenType, "DPoP")
    assert.strictEqual(exchanged.claims.sub, "user")

    const profile = yield* client.userInfo(exchanged.accessToken, { subject: "user" })
    assert.deepStrictEqual(profile, { sub: "user", email: "user@example.com" })

    const userInfoCalls = http.requests.filter((r) => r.url === server.userinfo_endpoint)
    assert.strictEqual(userInfoCalls.length, 2)
    const verifiedProof = yield* Jws.verify(userInfoCalls[1].headers.dpop!, dpopPublic)
    const proofClaims = JSON.parse(new TextDecoder().decode(verifiedProof.payload))
    assert.strictEqual(proofClaims.htm, "GET")
    assert.strictEqual(proofClaims.htu, server.userinfo_endpoint)
    assert.strictEqual(proofClaims.nonce, "rs-n1")

    // Cached `rs-n1` is reused on the next UserInfo request without a 401 challenge.
    yield* client.userInfo(exchanged.accessToken, { subject: "user" })
    assert.strictEqual(http.requests.filter((r) => r.url === server.userinfo_endpoint).length, 3)
  }).pipe(Effect.provide(cryptoLayer)))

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
