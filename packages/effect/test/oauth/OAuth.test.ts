import { assert, describe, it } from "@effect/vitest"
import { Digest, SecureRandom } from "effect/crypto"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as Jwk from "effect/jose/Jwk"
import * as Layer from "effect/Layer"
import { ClientAuth, OAuth } from "effect/oauth"
import * as Redacted from "effect/Redacted"
import * as TestClock from "effect/testing/TestClock"
import { cryptoLayer, failureReason, form, issuer, server, stubHttp } from "./utils.ts"

const tokenBody = { access_token: "access", token_type: "Bearer", expires_in: 60, team: { id: "T1" } }

const makeClient = (
  respond: (request: Parameters<Parameters<typeof stubHttp>[0]>[0]) => Response,
  options?: Partial<OAuth.Options>
) => {
  const http = stubHttp(respond)
  return Effect.map(
    OAuth.make({ server, clientId: "client", clientAuth: ClientAuth.secretPost("secret"), ...options } as OAuth.Options)
      .pipe(Effect.provide(Layer.merge(cryptoLayer, http.layer))),
    (client) => ({ client, requests: http.requests })
  )
}

const transaction: OAuth.Transaction = {
  issuer,
  clientId: "client",
  state: "state",
  codeVerifier: "verifier",
  redirectUri: "https://app.example/callback",
  requestedAt: 0
}

describe("discover", () => {
  it.effect("falls back to the RFC 8414 URL and checks the issuer", () =>
    Effect.gen(function*() {
      const tenant = `${issuer}/tenant`
      const http = stubHttp((request) =>
        request.url === `${issuer}/.well-known/oauth-authorization-server/tenant`
          ? Response.json({ ...server, issuer: tenant })
          : new Response(null, { status: 404 })
      )
      const metadata = yield* OAuth.discover(tenant).pipe(Effect.provide(http.layer))
      assert.strictEqual(metadata.issuer, tenant)
      assert.deepStrictEqual(http.requests.map((request) => request.url), [
        `${issuer}/tenant/.well-known/openid-configuration`,
        `${issuer}/.well-known/oauth-authorization-server/tenant`
      ])

      const reason = yield* failureReason(OAuth.discover(issuer).pipe(Effect.provide(http.layer)))
      assert.strictEqual(reason._tag, "RequestFailed")
      const mismatch = yield* failureReason(
        OAuth.discover(`${issuer}/other`).pipe(
          Effect.provide(stubHttp(() => Response.json(server)).layer)
        )
      )
      assert.include(mismatch.message, "another issuer")
    }))

  it.effect("requires HTTPS endpoints, or HTTP on a loopback host", () =>
    Effect.gen(function*() {
      const insecure = { ...server, token_endpoint: "http://issuer.example/token" }
      const discovered = yield* failureReason(
        OAuth.discover(issuer).pipe(Effect.provide(stubHttp(() => Response.json(insecure)).layer))
      )
      assert.deepInclude(discovered, { _tag: "RequestFailed", description: "The token_endpoint is not an HTTPS URL" })
      const { client } = yield* makeClient(() => new Response(), { server: { ...server, authorization_endpoint: "x" } })
      assert.strictEqual(
        (yield* failureReason(client.authorize({ redirectUri: "https://app.example" })))._tag,
        "RequestFailed"
      )

      const local = "http://localhost:8080"
      const metadata = yield* OAuth.discover(local).pipe(
        Effect.provide(stubHttp(() => Response.json({ issuer: local, token_endpoint: `${local}/token` })).layer)
      )
      assert.strictEqual(metadata.issuer, local)
    }))

  it.effect("runs on first use and retries after a failure", () =>
    Effect.gen(function*() {
      let available = false
      const { client, requests } = yield* makeClient(
        (request) =>
          request.url.endsWith("openid-configuration") && available
            ? Response.json(server)
            : new Response(null, { status: 503 }),
        { issuer, server: undefined }
      )
      assert.strictEqual(requests.length, 0)
      assert.strictEqual((yield* failureReason(client.server))._tag, "RequestFailed")
      available = true
      yield* client.server
      yield* client.server
      assert.strictEqual(requests.length, 3)
    }))
})

it.effect("authorize builds a PKCE S256 request (RFC 7636 appendix B)", () =>
  Effect.gen(function*() {
    // Base64url of these bytes is the appendix B code verifier.
    const verifierBytes = Uint8Array.from(Buffer.from("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "base64url"))
    yield* TestClock.setTime(1_000)
    const { url, transaction } = yield* OAuth.make({ server, clientId: "client" }).pipe(
      Effect.flatMap((client) =>
        client.authorize({
          redirectUri: "https://app.example/callback",
          scopes: ["read", "write"],
          parameters: { prompt: "consent", resource: ["https://a.example", "https://b.example"] }
        })
      ),
      Effect.provide(Layer.mergeAll(
        Digest.layerWebCrypto,
        Layer.succeed(SecureRandom.SecureRandom, SecureRandom.make(() => verifierBytes)),
        stubHttp(() => new Response()).layer
      ))
    )
    assert.strictEqual(url.origin + url.pathname, server.authorization_endpoint)
    assert.deepStrictEqual([...url.searchParams], [
      ["response_type", "code"],
      ["client_id", "client"],
      ["redirect_uri", "https://app.example/callback"],
      ["scope", "read write"],
      ["state", "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"],
      ["code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"],
      ["code_challenge_method", "S256"],
      ["prompt", "consent"],
      ["resource", "https://a.example"],
      ["resource", "https://b.example"]
    ])
    assert.deepStrictEqual(transaction, {
      issuer,
      clientId: "client",
      state: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      codeVerifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      redirectUri: "https://app.example/callback",
      requestedAt: 1_000
    })
  }))

it.effect("authorize rejects reserved parameters and servers that require PAR", () =>
  Effect.gen(function*() {
    const { client } = yield* makeClient(() => new Response())
    for (const key of ["state", "code_verifier"]) {
      const reason = yield* failureReason(
        client.authorize({ redirectUri: "https://app.example", parameters: { [key]: "x" } })
      )
      assert.deepInclude(reason, { _tag: "RequestFailed", endpoint: "authorization" })
    }
    const par = yield* makeClient(() => new Response(), {
      server: { ...server, require_pushed_authorization_requests: true }
    })
    const reason = yield* failureReason(par.client.authorize({ redirectUri: "https://app.example" }))
    assert.include(reason.message, "pushed authorization requests")
  }))

describe("callback", () => {
  it.effect("redeems the code with the transaction's verifier", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(1_000)
      const { client, requests } = yield* makeClient(() => Response.json(tokenBody))
      const tokens = yield* client.callback(
        transaction,
        `/callback?code=code&state=state&iss=${encodeURIComponent(issuer)}`
      )
      assert.strictEqual(requests[0].url, server.token_endpoint)
      assert.strictEqual(requests[0].headers.accept, "application/json")
      assert.deepStrictEqual(form(requests[0]), {
        grant_type: "authorization_code",
        code: "code",
        redirect_uri: "https://app.example/callback",
        code_verifier: "verifier",
        client_id: "client",
        client_secret: "secret"
      })
      assert.strictEqual(Redacted.value(tokens.accessToken), "access")
      assert.strictEqual(tokens.tokenType, "Bearer")
      assert.strictEqual(tokens.expiresAt, 61_000)
      assert.deepStrictEqual(tokens.extra, { team: { id: "T1" } })
    }))

  it.effect("rejects callbacks that do not match the transaction or server without a token request", () =>
    Effect.gen(function*() {
      const { client, requests } = yield* makeClient(() => Response.json(tokenBody), {
        server: { ...server, authorization_response_iss_parameter_supported: true }
      })
      const reject = (params: OAuth.CallbackInput) => failureReason(client.callback(transaction, params))
      const iss = issuer
      for (
        const [params, expected] of [
          ["http://[", "invalidUrl"],
          [{ code: "code", state: "other", iss }, "stateMismatch"],
          [[["code", "a"], ["code", "b"], ["state", "state"], ["iss", iss]], "duplicateParameter"],
          [{ code: "code", state: "state", iss: "https://other.example" }, "issuerMismatch"],
          [{ code: "code", state: "state" }, "missingIssuer"],
          [{ state: "state", iss }, "missingCode"]
        ] as const
      ) {
        const reason = yield* reject(params as OAuth.CallbackInput)
        assert.strictEqual(reason._tag, "CallbackRejected")
        assert.strictEqual(reason._tag === "CallbackRejected" && reason.reason, expected)
      }
      // A transaction from another client.
      for (
        const other of [{ ...transaction, clientId: "other" }, { ...transaction, issuer: "https://other.example" }]
      ) {
        assert.deepInclude(yield* failureReason(client.callback(other, { code: "code", state: "state", iss })), {
          _tag: "CallbackRejected",
          reason: "transactionMismatch"
        })
      }
      const denied = yield* reject({ error: "access_denied", error_description: "No", state: "state", iss })
      assert.deepInclude(denied, { _tag: "ErrorResponse", endpoint: "authorization", code: "access_denied" })
      assert.strictEqual(requests.length, 0)
    }))
})

it.effect("reports token endpoint errors and malformed responses", () =>
  Effect.gen(function*() {
    let response = () => Response.json({ error: "invalid_grant", error_description: "Expired" }, { status: 400 })
    const { client } = yield* makeClient(() => response())

    assert.deepInclude(yield* failureReason(client.refresh("refresh")), {
      _tag: "ErrorResponse",
      endpoint: "token",
      code: "invalid_grant",
      description: "Expired",
      status: 400
    })
    // Some servers report errors with status 200.
    response = () => Response.json({ error: "bad_verification_code" })
    assert.deepInclude(yield* failureReason(client.refresh("refresh")), { _tag: "ErrorResponse", status: 200 })
    response = () => Response.json({ token_type: "Bearer" })
    assert.deepInclude(yield* failureReason(client.refresh("refresh")), { _tag: "RequestFailed", status: 200 })
  }))

it.effect("token requests send redirect manual over RequestInit and keep the request out of errors", () =>
  Effect.gen(function*() {
    const inits: Array<RequestInit | undefined> = []
    const client = yield* OAuth.make({ server, clientId: "client", clientAuth: ClientAuth.secretPost("secret") })
    const reason = yield* failureReason(client.clientCredentials()).pipe(
      Effect.provideService(
        FetchHttpClient.Fetch,
        ((_input: RequestInfo | URL, init?: RequestInit) => {
          inits.push(init)
          return Promise.reject(new TypeError("network"))
        }) as typeof fetch
      ),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "follow" })
    )
    assert.strictEqual(inits[0]?.redirect, "manual")
    assert.strictEqual(reason._tag, "RequestFailed")
    assert.instanceOf(reason._tag === "RequestFailed" && reason.cause, TypeError)
  }).pipe(Effect.provide(Layer.merge(cryptoLayer, FetchHttpClient.layer))))

it.effect("token requests are not redirected by followRedirects", () =>
  Effect.gen(function*() {
    const { client, requests } = yield* makeClient(
      () => new Response(null, { status: 307, headers: { location: "https://attacker.example/token" } }),
      { transformClient: HttpClient.followRedirects() }
    )
    assert.deepInclude(yield* failureReason(client.clientCredentials()), { _tag: "RequestFailed", status: 307 })
    assert.strictEqual(requests.length, 1)
  }))

it.effect("refresh, client credentials, and extension grants send their parameters", () =>
  Effect.gen(function*() {
    const { client, requests } = yield* makeClient(() => Response.json(tokenBody))

    const refreshed = yield* client.refresh(Redacted.make("refresh"), { scopes: ["read"] })
    // The server did not rotate the refresh token, so the given one is kept.
    assert.strictEqual(refreshed.refreshToken && Redacted.value(refreshed.refreshToken), "refresh")
    yield* client.clientCredentials({ scopes: ["api"], parameters: { resource: "https://api.example" } })
    yield* client.tokenRequest({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: "t" })

    assert.deepStrictEqual(requests.map(form), [
      {
        grant_type: "refresh_token",
        refresh_token: "refresh",
        scope: "read",
        client_id: "client",
        client_secret: "secret"
      },
      {
        grant_type: "client_credentials",
        scope: "api",
        resource: "https://api.example",
        client_id: "client",
        client_secret: "secret"
      },
      {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "t",
        client_id: "client",
        client_secret: "secret"
      }
    ])
  }))

it.live("client assertions use the caller's clock, not the one the client was built with", () =>
  Effect.gen(function*() {
    const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256" })
    const key = yield* Jwk.importPrivate(pair.privateKey, "ES256")
    const http = stubHttp(() => Response.json(tokenBody))
    const client = yield* OAuth.make({ server, clientId: "client", clientAuth: ClientAuth.jwt(key) }).pipe(
      Effect.provide(Layer.mergeAll(cryptoLayer, http.layer, TestClock.layer()))
    )
    yield* client.clientCredentials()
    const assertion = form(http.requests[0]).client_assertion
    const { iat } = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString())
    assert.isAbove(iat, 1_000_000_000)
  }).pipe(Effect.provide(cryptoLayer)))

it.effect("revoke posts the token and reports failures", () =>
  Effect.gen(function*() {
    let status = 200
    const { client, requests } = yield* makeClient(() =>
      status === 200 ? new Response() : Response.json({ error: "unsupported_token_type" }, { status })
    )
    yield* client.revoke("refresh", { tokenTypeHint: "refresh_token" })
    assert.strictEqual(requests[0].url, server.revocation_endpoint)
    assert.deepStrictEqual(form(requests[0]), {
      token: "refresh",
      token_type_hint: "refresh_token",
      client_id: "client",
      client_secret: "secret"
    })
    status = 400
    assert.deepInclude(yield* failureReason(client.revoke("refresh")), {
      _tag: "ErrorResponse",
      endpoint: "revocation",
      code: "unsupported_token_type"
    })
  }))
