// Public contracts adapted from panva/oauth4webapi v3.8.8 test/{client_auth,
// authorization_code,refresh_token,revocation,discovery}.test.ts and panva/openid-client
// v6.8.8 test/token-response.test.ts. Exact commits, selected case mappings and
// MIT notices in ../../THIRD_PARTY_NOTICES.md.
import { assert, it } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as UrlParams from "effect/http/UrlParams"
import { Jwk, Jwt } from "effect/jose"
import * as Layer from "effect/Layer"
import { ClientAuth, Discovery, Grant, OAuth, OAuthError, Oidc, Pkce } from "effect/oauth"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as TestClock from "effect/testing/TestClock"
import * as Tracer from "effect/Tracer"
import {
  assertReason,
  codeGrant,
  codeInput,
  cryptoLayer,
  form,
  localDiscovery,
  metadata,
  options,
  receipt,
  tokenBody,
  transport
} from "./utils.ts"

it.effect("uses RFC7636 S256 and fresh private 32-byte PKCE verifiers", () =>
  Effect.gen(function*() {
    assert.strictEqual(
      yield* Pkce.challenge(codeInput.pkceVerifier),
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    )
    assert.strictEqual(
      yield* Pkce.challenge(Redacted.value(codeInput.pkceVerifier)),
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    )
    const first = yield* Pkce.generate
    const second = yield* Pkce.generate

    assert.match(Redacted.value(first.verifier), /^[\w-]{43}$/)
    assert.strictEqual(first.challenge, yield* Pkce.challenge(first.verifier))
    assert.notStrictEqual(Redacted.value(first.verifier), Redacted.value(second.verifier))
    assert.notInclude(JSON.stringify(first), Redacted.value(first.verifier))
    const invalid = yield* Pkce.challenge(Redacted.make("short")).pipe(Effect.flip)

    assertReason(invalid, "InvalidArgument")
  }).pipe(Effect.provide(cryptoLayer)))

it.effect(
  "discovers the exact issuer including its trailing slash, supports RFC 8414 and local metadata, and rejects substituted metadata",
  () =>
    Effect.gen(function*() {
      const requests: Array<string> = []
      let document: Discovery.Metadata = { ...metadata, custom_extension: { nested: true } }

      const client = transport((request) => {
        requests.push(request.url)

        return Response.json(document)
      })

      const local = yield* Discovery.makeLocal(document)

      assert.deepStrictEqual(yield* local.resolve, document)

      const oidcRemote = yield* Discovery.makeRemote({
        issuer: metadata.issuer,
        timeout: "1 second"
      }).pipe(Effect.provideService(HttpClient.HttpClient, client))

      assert.deepStrictEqual(requests, [])
      assert.deepStrictEqual(yield* oidcRemote.resolve, document)
      assert.deepStrictEqual(yield* oidcRemote.resolve, document)
      assert.deepStrictEqual(requests, [
        "https://issuer.example/tenant/.well-known/openid-configuration"
      ])

      const rfc8414Remote = yield* Discovery.makeRemote({
        issuer: metadata.issuer,
        wellKnown: "oauth-authorization-server",
        timeout: "1 second"
      }).pipe(Effect.provideService(HttpClient.HttpClient, client))

      assert.deepStrictEqual(yield* rfc8414Remote.resolve, document)
      assert.strictEqual(
        requests[1],
        "https://issuer.example/.well-known/oauth-authorization-server/tenant"
      )

      document = { ...metadata, issuer: metadata.issuer.slice(0, -1) }

      const mismatched = yield* Discovery.makeRemote({
        issuer: metadata.issuer,
        timeout: "1 second"
      }).pipe(Effect.provideService(HttpClient.HttpClient, client))

      assertReason(yield* mismatched.resolve.pipe(Effect.flip), "DiscoveryFailed")
      assertReason(
        yield* Discovery.makeRemote({
          issuer: "http://issuer.example",
          timeout: "1 second"
        }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.flip),
        "InvalidArgument"
      )
      assert.strictEqual(requests.length, 3)

      const loopback = {
        ...metadata,
        issuer: "http://127.0.0.1:8080",
        token_endpoint: "http://localhost:8080/token",
        jwks_uri: "http://127.0.0.1:8080/jwks"
      }

      document = loopback

      const loopbackRemote = yield* Discovery.makeRemote({
        issuer: loopback.issuer,
        timeout: "1 second"
      }).pipe(Effect.provideService(HttpClient.HttpClient, client))

      assert.deepStrictEqual(yield* loopbackRemote.resolve, loopback)
      assert.strictEqual(requests[3], "http://127.0.0.1:8080/.well-known/openid-configuration")
    })
)

// Requested security seam: remote issuers cannot select HTTP loopback endpoints.
it.effect("binds HTTP loopback endpoints to an explicitly local issuer", () =>
  Effect.gen(function*() {
    const requests: Array<string> = []

    const remote = {
      ...metadata,
      token_endpoint: "http://localhost:9901/token",
      userinfo_endpoint: "http://127.0.0.1:8500/user"
    }

    const http = transport((request) => {
      requests.push(request.url)

      return Response.json(remote)
    })

    const remoteDiscovery = yield* Discovery.makeRemote({
      issuer: metadata.issuer,
      timeout: "1 second"
    }).pipe(Effect.provideService(HttpClient.HttpClient, http))

    assertReason(yield* remoteDiscovery.resolve.pipe(Effect.flip), "DiscoveryFailed")
    assertReason(
      yield* Discovery.makeRemote({
        issuer: metadata.issuer,
        timeout: "1 second",
        url: "http://localhost:8080/discovery"
      }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.flip),
      "InvalidArgument"
    )
    assertReason(yield* Discovery.makeLocal(remote).pipe(Effect.flip), "InvalidArgument")
    assert.deepStrictEqual(requests, [
      "https://issuer.example/tenant/.well-known/openid-configuration"
    ])

    const localMeta = { ...remote, issuer: "http://127.0.0.1:8080" }
    const local = yield* Discovery.makeLocal(localMeta)

    assert.strictEqual((yield* local.resolve).token_endpoint, remote.token_endpoint)
  }))

// Requested security seam: discovery metadata rejects prototype-polluting keys.
it.effect("rejects __proto__ members in remote and local discovery metadata", () =>
  Effect.gen(function*() {
    const polluted = {
      userinfo_endpoint: "http://localhost:9999/pwned",
      jwks_uri: "http://localhost:9999/jwks",
      authorization_response_iss_parameter_supported: "not-a-boolean"
    }

    const hostileJson =
      "{\"issuer\":\"https://issuer.example\",\"token_endpoint\":\"https://issuer.example/token\",\"__proto__\":" +
      "{\"userinfo_endpoint\":\"http://localhost:9999/pwned\",\"jwks_uri\":\"http://localhost:9999/jwks\",\"authorization_response_iss_parameter_supported\":\"not-a-boolean\"}}"

    const http = transport(
      () =>
        new Response(hostileJson, {
          status: 200,
          headers: { "content-type": "application/json" }
        })
    )

    const remote = yield* Discovery.makeRemote({
      issuer: "https://issuer.example",
      timeout: "1 second"
    }).pipe(Effect.provideService(HttpClient.HttpClient, http))

    assertReason(yield* remote.resolve.pipe(Effect.flip), "DiscoveryFailed")

    const hostileLocal = Object.defineProperty(
      {
        issuer: "https://issuer.example",
        token_endpoint: "https://issuer.example/token"
      },
      "__proto__",
      { value: polluted, enumerable: true, configurable: true, writable: true }
    ) as unknown as Discovery.Metadata

    assertReason(yield* Discovery.makeLocal(hostileLocal).pipe(Effect.flip), "InvalidArgument")
  }))

it.effect("authenticates Basic/Post/None once and preserves private raw provider receipts", () =>
  Effect.gen(function*() {
    for (const method of ["client_secret_basic", "client_secret_post", "none"] as const) {
      let count = 0
      const clientId = "client %&+-_.!~*'()"

      const client = yield* OAuth.make({
        ...options,
        clientId,
        clientAuth: method === "none"
          ? ClientAuth.none
          : method === "client_secret_basic"
          ? ClientAuth.secretBasic(Redacted.make(clientId))
          : ClientAuth.secretPost(Redacted.make(clientId))
      }).pipe(
        Effect.provide(localDiscovery),
        Effect.provideService(
          HttpClient.HttpClient,
          transport((request) => {
            count++
            assert.strictEqual(request.url, metadata.token_endpoint)
            assert.strictEqual(request.method, "POST")
            assert.isUndefined(request.headers.traceparent)
            const body = form(request)

            assert.strictEqual(body.get("grant_type"), "authorization_code")
            assert.strictEqual(body.get("code"), "single-use-code")
            assert.strictEqual(body.get("code_verifier"), Redacted.value(codeInput.pkceVerifier))
            assert.strictEqual(body.get("redirect_uri"), codeInput.redirectUri)
            assert.deepStrictEqual(body.getAll("resource"), [
              "https://api.example/one",
              "urn:api:two"
            ])
            assert.strictEqual(body.get("extension"), "value")
            if (method === "client_secret_basic") {
              assert.strictEqual(
                atob(request.headers.authorization.slice(6)),
                "client+%25%26%2B%2D%5F%2E%21%7E%2A%27%28%29:client+%25%26%2B%2D%5F%2E%21%7E%2A%27%28%29"
              )
              assert.isFalse(body.has("client_id"))
              assert.isFalse(body.has("client_secret"))
            } else {
              assert.isUndefined(request.headers.authorization)
              assert.strictEqual(body.get("client_id"), clientId)
              assert.strictEqual(body.get("client_secret"), method === "none" ? null : clientId)
            }

            return Response.json(tokenBody)
          })
        )
      )

      const raw = yield* client.exchangeRaw(
        Grant.authorizationCode({
          ...codeInput,
          resources: ["https://api.example/one", "urn:api:two"],
          parameters: { extension: "value" }
        })
      )

      assert.deepStrictEqual(Redacted.value(raw.body), tokenBody)
      const grant = yield* Grant.parseTokens(raw)

      assert.strictEqual(grant.tokenType, "bearer")
      assert.strictEqual(Redacted.value(grant.accessToken), "private-access")
      assert.strictEqual(grant.scope, "read:user, repo")
      assert.strictEqual(grant.expiresIn, 60)
      assert.notInclude(JSON.stringify([raw, grant]), "private-access")
      assert.isDefined(
        yield* Schema.encodeEffect(Schema.toCodecJson(Grant.TokenReceipt))(raw).pipe(Effect.flip)
      )

      const encodedStorage = yield* Schema.encodeEffect(
        Schema.toCodecJson(Grant.TokenReceiptFromJson)
      )(raw)

      const decodedStorage = yield* Schema.decodeEffect(
        Schema.toCodecJson(Grant.TokenReceiptFromJson)
      )(encodedStorage)

      assert.deepStrictEqual(Redacted.value(decodedStorage.body), tokenBody)
      assert.strictEqual(count, 1)
    }
  }))

it.effect(
  "does not block configured ClientAuth.none or revocation auth based on discovery *_auth_methods_supported",
  () =>
    Effect.gen(function*() {
      let tokenCalls = 0
      let revokeCalls = 0

      // Matches Google / Entra ID: omits "none" in token_endpoint_auth_methods_supported
      // and omits revocation_endpoint_auth_methods_supported while advertising jwks_uri.
      const {
        revocation_endpoint_auth_methods_supported: _omitRevoke,
        ...googleLikeMeta
      } = metadata

      const idpDiscovery = Discovery.layerLocal({
        ...googleLikeMeta,
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"]
      })

      const publicClient = yield* OAuth.make({
        clientId: "public-app",
        clientAuth: ClientAuth.none,
        timeout: "1 second"
      }).pipe(
        Effect.provide(idpDiscovery),
        Effect.provideService(
          HttpClient.HttpClient,
          transport((request) => {
            if (request.url === metadata.token_endpoint) {
              tokenCalls++
              return Response.json(tokenBody)
            }
            revokeCalls++
            return new Response(null, { status: 200 })
          })
        )
      )

      const tokens = yield* publicClient.exchange(codeGrant)
      assert.strictEqual(Redacted.value(tokens.accessToken), "private-access")
      yield* publicClient.revoke({ token: Redacted.make("private-refresh") })
      assert.strictEqual(tokenCalls, 1)
      assert.strictEqual(revokeCalls, 1)
    })
)

it.effect(
  "supports stateless OAuth operations without Discovery or issuer for pure OAuth 2.0 providers",
  () =>
    Effect.gen(function*() {
      const requests: Array<string> = []
      const http = transport((request) => {
        requests.push(request.url)
        if (request.url.endsWith("/access_token")) {
          return Response.json(tokenBody)
        }
        return new Response(null, { status: 200 })
      })

      const authUrl = yield* OAuth.authorizationUrl({
        authorizationEndpoint: "https://github.com/login/oauth/authorize",
        clientId: "gh-client",
        redirectUri: "https://app.example/callback?provider=github",
        scopes: ["read:user"],
        state: Redacted.make("state-1"),
        prompt: "login consent",
        parameters: {
          id_token_hint: "hint-jwt",
          authorization_details: "[{\"type\":\"payment\"}]",
          request_uri: "urn:ietf:params:oauth:request_uri:abc"
        }
      })

      const parsedUrl = new URL(Redacted.value(authUrl))
      assert.strictEqual(parsedUrl.searchParams.get("prompt"), "login consent")
      assert.strictEqual(parsedUrl.searchParams.get("id_token_hint"), "hint-jwt")
      assert.strictEqual(
        parsedUrl.searchParams.get("request_uri"),
        "urn:ietf:params:oauth:request_uri:abc"
      )

      const pkce = yield* Pkce.generate
      const prepared = yield* OAuth.prepareAuthorization({
        authorizationEndpoint: "https://github.com/login/oauth/authorize",
        clientId: "gh-client",
        redirectUri: "com.example.app:/oauth2redirect",
        scopes: ["read:user"],
        state: Redacted.make("state-2"),
        pkce
      })

      assert.isUndefined(prepared.transaction.issuer)
      assert.strictEqual(prepared.transaction.issuerIdentification, "unsupported")

      // Decode path-relative callback from HttpServerRequest.url and ?query string.
      const relParams = yield* OAuth.callbackParamsFromQuery("/oauth/callback?code=gh-code&state=state-2")
      const queryOnlyParams = yield* OAuth.callbackParamsFromQuery("?code=gh-code&state=state-2")
      const urlParamsDecoded = yield* OAuth.callbackParamsFromQuery(
        UrlParams.fromInput({ code: "gh-code", state: "state-2" })
      )

      for (const decoded of [relParams, queryOnlyParams, urlParamsDecoded]) {
        const result = yield* OAuth.validateCallback(decoded, prepared.transaction)
        assert.strictEqual(Redacted.value(result.code), "gh-code")
      }

      // Spread Grant value works without WeakMap breakage.
      const baseGrant = Grant.fromTransaction("gh-code", prepared.transaction)
      const spreadGrant: Grant.Grant = { ...baseGrant }

      const tokens = yield* OAuth.exchange({
        tokenEndpoint: "https://github.com/login/oauth/access_token",
        clientId: "gh-client",
        clientAuth: ClientAuth.secretPost(Redacted.make("gh-secret")),
        grant: spreadGrant
      }).pipe(Effect.provideService(HttpClient.HttpClient, http))

      assert.strictEqual(Redacted.value(tokens.accessToken), "private-access")

      yield* OAuth.revoke({
        revocationEndpoint: "https://github.com/login/oauth/revoke",
        clientId: "gh-client",
        clientAuth: ClientAuth.secretBasic(Redacted.make("gh-secret")),
        token: tokens.accessToken
      }).pipe(Effect.provideService(HttpClient.HttpClient, http))

      assert.deepStrictEqual(requests, [
        "https://github.com/login/oauth/access_token",
        "https://github.com/login/oauth/revoke"
      ])
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect("accepts RFC 8252 custom callback schemes, bare origins, and static query params", () =>
  Effect.gen(function*() {
    for (
      const validRedirect of [
        "com.example.app:/oauth2redirect",
        "myapp://callback",
        "http://127.0.0.1:8080",
        "https://app.example",
        "https://app.example/callback?tenant=acme"
      ]
    ) {
      const url = yield* OAuth.authorizationUrl({
        authorizationEndpoint: "https://issuer.example/authorize",
        clientId: "client",
        redirectUri: validRedirect,
        scopes: ["openid"],
        state: "s1"
      })
      assert.strictEqual(new URL(Redacted.value(url)).searchParams.get("redirect_uri"), validRedirect)
    }

    for (
      const invalidRedirect of [
        "http://app.example/callback",
        "https://app.example/callback#fragment",
        "javascript:alert(1)",
        "data:text/html,hi"
      ]
    ) {
      assertReason(
        yield* OAuth.authorizationUrl({
          authorizationEndpoint: "https://issuer.example/authorize",
          clientId: "client",
          redirectUri: invalidRedirect,
          scopes: ["openid"],
          state: "s1"
        }).pipe(Effect.flip),
        "InvalidArgument"
      )
    }
  }))

it.effect("decodes form_post relative URLs and classifies expired callbacks distinctly", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(1_000_000)

    const formParams = yield* OAuth.callbackParamsFromFormPost({
      url: "/oauth/callback",
      contentType: "application/x-www-form-urlencoded; charset=utf-8",
      body: "code=abc&state=s1"
    })
    assert.strictEqual(formParams.mode, "form_post")

    const expired = yield* OAuth.validateCallback(formParams, {
      state: Redacted.make("s1"),
      responseMode: "form_post",
      issuerIdentification: "unsupported",
      expiresAt: DateTime.makeUnsafe(999_000)
    }).pipe(Effect.flip)

    const expiredReason = assertReason(expired, "CallbackRejected")
    assert.strictEqual(expiredReason.reason, "expired")

    const wrongMode = yield* OAuth.validateCallback(formParams, {
      state: Redacted.make("s1"),
      responseMode: "query",
      issuerIdentification: "unsupported",
      expiresAt: DateTime.makeUnsafe(2_000_000)
    }).pipe(Effect.flip)

    const wrongModeReason = assertReason(wrongMode, "CallbackRejected")
    assert.strictEqual(wrongModeReason.reason, "invalidTransport")
  }))

it.effect(
  "preserves ClientAuth errors/causes, supports optional typ omission and custom claims, and avoids implicit client_id injection",
  () =>
    Effect.gen(function*() {
      const kmsError = new Error("KMS unavailable")
      const failingMethod = ClientAuth.make("custom_kms", () =>
        Effect.fail(
          new OAuthError.OAuthError({
            reason: new OAuthError.ClientAuthFailed({
              description: "KMS signing failed",
              cause: kmsError
            })
          })
        ))

      const directErr = yield* ClientAuth.withPreparedRequest(
        failingMethod,
        { clientId: "client", endpoint: "https://issuer.example/token" },
        [["grant_type", "client_credentials"]],
        () => Effect.void
      ).pipe(Effect.flip)

      const directReason = assertReason(directErr, "ClientAuthFailed")
      assert.strictEqual(directReason.description, "KMS signing failed")
      assert.strictEqual(directReason.cause, kmsError)

      const unwrappedErr = yield* ClientAuth.withPreparedRequest(
        ClientAuth.unwrap("custom_kms", Effect.fail(kmsError)),
        { clientId: "client", endpoint: "https://issuer.example/token" },
        [["grant_type", "client_credentials"]],
        () => Effect.void
      ).pipe(Effect.flip)

      const unwrappedReason = assertReason(unwrappedErr, "ClientAuthFailed")
      assert.strictEqual(unwrappedReason.cause, kmsError)

      // Custom header-based method does NOT get client_id auto-injected into form.
      const headerOnly = ClientAuth.make("custom_header", () =>
        Effect.succeed({
          headers: { "x-client-cert": "thumbprint" },
          form: []
        }))

      const prepared = yield* ClientAuth.withPreparedRequest(
        headerOnly,
        { clientId: "client", endpoint: "https://issuer.example/token" },
        [["grant_type", "client_credentials"]],
        (req) => Effect.succeed(req)
      )

      assert.strictEqual(prepared.headers["x-client-cert"], "thumbprint")
      assert.deepStrictEqual(prepared.parameters, [["grant_type", "client_credentials"]])

      // JWT client assertion with { kid: undefined }, explicit { typ: undefined } omission, and custom claims.
      const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256" })
      const privateKey = yield* Jwk.importPrivate(pair.privateKey, "ES256")
      const method = ClientAuth.privateKeyJwt(privateKey, {
        audience: (req) => req.endpoint,
        header: { kid: undefined, typ: undefined },
        claims: { tenant: "acme" }
      })

      const assertionToken = yield* ClientAuth.withPreparedRequest(
        method,
        { clientId: "client", endpoint: "https://issuer.example/token" },
        [["grant_type", "client_credentials"]],
        (req) => {
          const entry = req.parameters.find(([k]) => k === "client_assertion")
          return Effect.succeed(entry?.[1] ?? "")
        }
      )

      const decoded = yield* Jwt.decodeUnverified(assertionToken)
      assert.isUndefined(decoded.protectedHeader.typ)
      assert.isUndefined(decoded.protectedHeader.kid)
      assert.strictEqual(decoded.claims.aud, "https://issuer.example/token")
      assert.strictEqual(decoded.claims.tenant, "acme")
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "distinguishes complete invalid_grant 400 from other endpoint or malformed receipts and supports DPoP token types",
  () =>
    Effect.gen(function*() {
      const invalidGrant = yield* Grant.parseTokens(
        receipt({ error: "invalid_grant", error_description: "private-provider-data" }, 400)
      ).pipe(Effect.flip)

      const grantReason = assertReason(invalidGrant, "EndpointError")
      assert.strictEqual(grantReason.endpoint, "token")
      assert.strictEqual(grantReason.code, "invalid_grant")
      assert.strictEqual(grantReason.status, 400)
      assert.notInclude(JSON.stringify(invalidGrant), "private-")

      for (
        const [raw, expectedTag] of [
          [receipt({ error: "invalid_grant" }, 200), "InvalidResponse"],
          [receipt({ error: "invalid_grant" }, 500), "InvalidResponse"],
          [receipt({ error: "invalid_client" }, 400), "EndpointError"],
          [receipt({ error: "invalid_client" }, 401), "EndpointError"],
          [receipt({ error: "invalid_grant", error_description: 12 }, 400), "InvalidResponse"],
          [
            receipt({ error: "invalid_grant", access_token: "private-access" }, 400),
            "InvalidResponse"
          ],
          [receipt({ ...tokenBody, expires_in: "60junk" }), "InvalidResponse"],
          [receipt({ ...tokenBody, expires_in: -1 }), "InvalidResponse"],
          [receipt({ ...tokenBody, token_type: "DPoP" }), "InvalidResponse"],
          [{ ...receipt(tokenBody), contentType: "text/plain" }, "InvalidResponse"]
        ] as const
      ) {
        const failure = yield* Grant.parseTokens(raw).pipe(Effect.flip)

        assertReason(failure, expectedTag)
        assert.notInclude(JSON.stringify(failure), "private-")
      }

      // Opt-in DPoP token type works without breaking default Bearer safety.
      const dpopTokens = yield* Grant.parseTokens(
        receipt({ ...tokenBody, token_type: "DPoP" }),
        { expectedTokenType: "dpop" }
      )
      assert.strictEqual(dpopTokens.tokenType, "dpop")

      assert.strictEqual(
        (yield* Grant.parseTokens(receipt({ ...tokenBody, expires_in: 0 }))).expiresIn,
        0
      )
      const omitted = yield* Grant.parseTokens(receipt({ ...tokenBody, refresh_token: null }))

      assert.isUndefined(omitted.refreshToken)
      assert.strictEqual(Redacted.value(omitted.accessToken), "private-access")
      const extension = receipt({ error: "bad_verification_code" })

      assert.strictEqual(Redacted.value(extension.body).error, "bad_verification_code")
    })
)

it.effect(
  "binds authorization parameters, single-snapshot transactions, and Grant.fromTransaction issuer/clientId",
  () =>
    Effect.gen(function*() {
      const mutable = { ...metadata, authorization_response_iss_parameter_supported: true }
      const local = yield* Discovery.makeLocal(mutable)
      let discoveryReads = 0

      const countingDiscovery = Discovery.Discovery.of({
        resolve: Effect.suspend(() => {
          discoveryReads += 1

          return local.resolve
        })
      })

      const client = yield* OAuth.make(options).pipe(
        Effect.provideService(Discovery.Discovery, countingDiscovery),
        Effect.provideService(
          HttpClient.HttpClient,
          transport(() => Response.json(tokenBody))
        )
      )

      mutable.authorization_endpoint = "https://attacker.example/authorize"

      const input = {
        redirectUri: "http://127.0.0.1:3000/callback",
        scopes: ["openid", "profile", "r".repeat(256)],
        state: Redacted.make("state"),
        nonce: Redacted.make("nonce"),
        codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        maxAge: "0 seconds" as const,
        prompt: "consent",
        resources: ["urn:one", "urn:two"],
        parameters: { resource: "urn:legacy", audience: "api" }
      }

      const url = new URL(Redacted.value(yield* client.authorizationUrl(input)))

      assert.strictEqual(url.origin, "https://issuer.example")
      assert.strictEqual(url.searchParams.get("client_id"), "client")
      assert.strictEqual(url.searchParams.get("response_type"), "code")
      assert.isNull(url.searchParams.get("response_mode"))
      assert.strictEqual(url.searchParams.get("code_challenge_method"), "S256")
      assert.strictEqual(url.searchParams.get("max_age"), "0")
      assert.strictEqual(url.searchParams.get("prompt"), "consent")
      assert.deepStrictEqual(url.searchParams.getAll("resource"), [
        "urn:legacy",
        "urn:one",
        "urn:two"
      ])
      assert.strictEqual(url.searchParams.get("audience"), "api")
      for (
        const invalidOverride of [
          { parameters: { CLIENT_ID: "attacker" } },
          { parameters: { PROMPT: "none" } },
          { parameters: { LOGIN_HINT: "user@example.com" } },
          { prompt: "   " },
          { prompt: "none login" },
          { prompt: "login  consent" }
        ]
      ) {
        assertReason(
          yield* client.authorizationUrl({ ...input, ...invalidOverride }).pipe(Effect.flip),
          "InvalidArgument"
        )
      }
      assertReason(
        yield* client
          .exchangeRaw(
            Grant.authorizationCode({ ...codeInput, parameters: { code: "replacement" } })
          )
          .pipe(Effect.flip),
        "InvalidArgument"
      )

      const readsBeforeAuthorize = discoveryReads

      const authorized = yield* Oidc.authorize({
        redirectUri: "https://app.example/callback",
        scopes: ["openid", "profile"]
      }).pipe(Effect.provideService(OAuth.Client, client))

      assert.strictEqual(discoveryReads - readsBeforeAuthorize, 1)
      assert.strictEqual(authorized.transaction.issuer, metadata.issuer)
      assert.strictEqual(authorized.transaction.clientId, "client")
      assert.strictEqual(authorized.transaction.issuerIdentification, "required")
      assert.deepStrictEqual(authorized.transaction.scopes, ["openid", "profile"])
      assert.isDefined(authorized.transaction.nonce)
      assert.strictEqual(
        new URL(Redacted.value(authorized.url)).searchParams.get("nonce"),
        Redacted.value(authorized.transaction.nonce!)
      )

      assertReason(
        yield* OAuth.authorize({
          redirectUri: "https://app.example/callback",
          scopes: ["read"],
          issuerIdentification: "unsupported"
        }).pipe(Effect.provideService(OAuth.Client, client), Effect.flip),
        "InvalidArgument"
      )

      assertReason(
        yield* client
          .exchange(
            Grant.fromTransaction("code", {
              ...authorized.transaction,
              issuer: "https://other.example"
            })
          )
          .pipe(Effect.flip),
        "InvalidArgument"
      )
      assertReason(
        yield* client
          .exchange(
            Grant.fromTransaction("code", {
              ...authorized.transaction,
              clientId: "other-client"
            })
          )
          .pipe(Effect.flip),
        "InvalidArgument"
      )
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect("refreshes and revokes with separately installed credentials", () =>
  Effect.gen(function*() {
    const requests: Array<string> = []

    const client = yield* OAuth.make({
      ...options,
      revocationAuth: ClientAuth.secretBasic(Redacted.make("revocation-secret"))
    }).pipe(
      Effect.provide(localDiscovery),
      Effect.provideService(
        HttpClient.HttpClient,
        transport((request) => {
          requests.push(request.url)
          const body = form(request)

          if (request.url === metadata.token_endpoint) {
            assert.strictEqual(body.get("grant_type"), "refresh_token")
            assert.strictEqual(body.get("refresh_token"), "private-refresh")
            assert.isFalse(body.has("scope"))

            return Response.json(tokenBody)
          }
          assert.strictEqual(body.get("token_type_hint"), "refresh_token")
          assert.strictEqual(body.get("token"), "private-refresh")
          assert.strictEqual(atob(request.headers.authorization.slice(6)), "client:revocation%2Dsecret")

          return new Response(null, { status: 200 })
        })
      )
    )

    yield* client.exchange(Grant.refreshToken({ refreshToken: Redacted.make("private-refresh") }))
    yield* client.revoke({
      token: Redacted.make("private-refresh"),
      tokenTypeHint: "refresh_token"
    })
    assert.deepStrictEqual(requests, [metadata.token_endpoint, metadata.revocation_endpoint])
  }))

it.effect("rejects unsafe endpoints and invalid timeout before dispatch", () =>
  Effect.gen(function*() {
    let requests = 0

    const http = transport(() => {
      requests++

      return Response.json(tokenBody)
    })

    for (
      const badMeta of [
        { ...metadata, token_endpoint: "http://issuer.example/token" },
        { ...metadata, token_endpoint: "https://issuer.example/token#" },
        { ...metadata, token_endpoint: "https://user:pass@issuer.example/token" }
      ]
    ) {
      assertReason(yield* Discovery.makeLocal(badMeta).pipe(Effect.flip), "InvalidArgument")
    }

    assertReason(
      yield* OAuth.make({ ...options, timeout: Infinity }).pipe(
        Effect.provide(localDiscovery),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.flip
      ),
      "InvalidArgument"
    )
    assert.strictEqual(requests, 0)
  }))

it.effect(
  "merges existing FetchHttpClient.RequestInit, records local client spans without outbound traceparent, and avoids snapshotting globalThis.fetch",
  () =>
    Effect.gen(function*() {
      const seenInits: Array<RequestInit | undefined> = []
      const seenHeaders: Array<Headers> = []
      const recordedSpans: Array<string> = []

      const customTracer = Tracer.make({
        span: (spanOptions) => {
          recordedSpans.push(spanOptions.name)
          return new Tracer.NativeSpan(spanOptions)
        }
      })

      const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        seenInits.push(init)
        seenHeaders.push(new Headers(init?.headers))
        return Response.json(tokenBody)
      }) as typeof globalThis.fetch

      const client = yield* OAuth.make(options).pipe(
        Effect.provide(Layer.merge(localDiscovery, FetchHttpClient.layer)),
        Effect.provideService(FetchHttpClient.RequestInit, {
          integrity: "sha256-custom",
          redirect: "follow"
        })
      )

      const originalFetch = globalThis.fetch
      globalThis.fetch = fakeFetch
      try {
        yield* client.exchange(codeGrant).pipe(Effect.withTracer(customTracer))
      } finally {
        globalThis.fetch = originalFetch
      }

      assert.strictEqual(seenInits.length, 1)
      assert.strictEqual(seenInits[0]?.integrity, "sha256-custom")
      assert.strictEqual(seenInits[0]?.redirect, "manual")
      assert.strictEqual(seenInits[0]?.credentials, "omit")
      assert.strictEqual(seenInits[0]?.cache, "no-store")
      assert.isNull(seenHeaders[0].get("traceparent"))
      assert.isAbove(recordedSpans.length, 0)
    })
)

it.effect(
  "bounds bodies, refuses redirects and unexpected URLs, and never repeats failed exchange/revocation",
  () =>
    Effect.gen(function*() {
      for (
        const [response, reasonTag] of [
          [
            new Response(null, { status: 302, headers: { location: "https://attacker.example" } }),
            "TransportFailed"
          ],
          [
            new Response("x".repeat(129), { headers: { "content-type": "application/json" } }),
            "TransportFailed"
          ],
          [new Response("{}", { headers: { "content-type": "text/plain" } }), "InvalidResponse"],
          [Response.json([]), "InvalidResponse"]
        ] as const
      ) {
        let count = 0

        const client = yield* OAuth.make({ ...options, maxResponseBytes: 128 }).pipe(
          Effect.provide(localDiscovery),
          Effect.provideService(
            HttpClient.HttpClient,
            transport(() => {
              count++

              return response
            })
          )
        )

        const reason = assertReason(yield* client.exchangeRaw(codeGrant).pipe(Effect.flip), reasonTag)
        assert.strictEqual(reason.endpoint, "token")
        assert.strictEqual(count, 1)
      }
      const moved = Response.json(tokenBody)

      Object.defineProperty(moved, "url", { value: "https://attacker.example/token" })

      const client = yield* OAuth.make(options).pipe(
        Effect.provide(localDiscovery),
        Effect.provideService(
          HttpClient.HttpClient,
          transport(() => moved)
        )
      )

      const movedReason = assertReason(
        yield* client.exchangeRaw(codeGrant).pipe(Effect.flip),
        "TransportFailed"
      )
      assert.strictEqual(movedReason.endpoint, "token")
      let revocations = 0

      const revokeClient = yield* OAuth.make(options).pipe(
        Effect.provide(localDiscovery),
        Effect.provideService(
          HttpClient.HttpClient,
          transport(() => {
            revocations++

            return new Response(null, { status: 503 })
          })
        )
      )

      const revokeReason = assertReason(
        yield* revokeClient
          .revoke({ token: Redacted.make("private-refresh"), tokenTypeHint: "refresh_token" })
          .pipe(Effect.flip),
        "TransportFailed"
      )
      assert.strictEqual(revokeReason.endpoint, "revocation")
      assert.strictEqual(revokeReason.status, 503)
      assert.strictEqual(revocations, 1)
    })
)

it.effect("rejects deeply nested provider JSON as unavailable without repeating the exchange", () =>
  Effect.gen(function*() {
    const body = "{\"access_token\":\"private-access\",\"token_type\":\"Bearer\",\"extension\":" +
      "{\"x\":".repeat(20000) +
      "0" +
      "}".repeat(20000) +
      "}"

    let calls = 0

    assert.isBelow(new TextEncoder().encode(body).length, 1048576)

    const client = yield* OAuth.make(options).pipe(
      Effect.provide(localDiscovery),
      Effect.provideService(
        HttpClient.HttpClient,
        transport(() => {
          calls++

          return new Response(body, { headers: { "content-type": "application/json" } })
        })
      )
    )

    const reason = assertReason(
      yield* client.exchangeRaw(codeGrant).pipe(Effect.flip),
      "InvalidResponse"
    )
    assert.strictEqual(reason.endpoint, "token")
    assert.strictEqual(calls, 1)
  }))

for (const termination of ["interruption", "timeout"] as const) {
  it.live(`${termination} aborts a body read with Fetch injection and never repeats the code`, () =>
    Effect.gen(function*() {
      const reading = yield* Deferred.make<void>()
      let cancelled = false
      let calls = 0

      const fetch = (async (_request: string | URL | Request, init?: RequestInit) => {
        calls++
        assert.strictEqual(init?.redirect, "manual")
        assert.strictEqual(init?.credentials, "omit")

        return new Response(
          new ReadableStream(
            {
              pull() {
                Deferred.doneUnsafe(reading, Effect.void)
              },
              cancel() {
                cancelled = true
              }
            },
            { highWaterMark: 0 }
          ),
          { headers: { "content-type": "application/json" } }
        )
      }) as typeof globalThis.fetch

      const client = yield* OAuth.make({ ...options, timeout: 50 }).pipe(
        Effect.provide(Layer.merge(localDiscovery, FetchHttpClient.layer)),
        Effect.provideService(FetchHttpClient.Fetch, fetch)
      )

      const fiber = yield* client.exchangeRaw(codeGrant).pipe(Effect.forkChild)

      yield* Deferred.await(reading)
      if (termination === "interruption") yield* Fiber.interrupt(fiber)
      else {
        const reason = assertReason(yield* Fiber.join(fiber).pipe(Effect.flip), "TransportFailed")
        assert.strictEqual(reason.endpoint, "token")
      }
      assert.isTrue(cancelled)
      assert.strictEqual(calls, 1)
    }))
}

it.effect("invalidates remote discovery when its owning scope closes", () =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    let calls = 0

    const discovery = yield* Discovery.makeRemote({
      issuer: metadata.issuer,
      timeout: "1 second"
    }).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(
        HttpClient.HttpClient,
        transport(() => {
          calls++

          return Response.json(metadata)
        })
      )
    )

    yield* Scope.close(scope, Exit.void)
    const reason = assertReason(yield* discovery.resolve.pipe(Effect.flip), "TransportFailed")
    assert.strictEqual(reason.endpoint, "discovery")
    assert.strictEqual(calls, 0)
  }))

it.effect("decodes whole decimal expiry strings while preserving the private raw receipt", () =>
  Effect.gen(function*() {
    const raw = receipt({ ...tokenBody, expires_in: "60.5" })

    assert.strictEqual((yield* Grant.parseTokens(raw)).expiresIn, 60.5)
    assert.strictEqual(Redacted.value(raw.body).expires_in, "60.5")
    assertReason(
      yield* Grant.parseTokens(receipt({ ...tokenBody, expires_in: " 60" })).pipe(Effect.flip),
      "InvalidResponse"
    )
    assertReason(
      yield* Grant.parseTokens(receipt({ ...tokenBody, expires_in: "Infinity" })).pipe(Effect.flip),
      "InvalidResponse"
    )
  }))

for (const termination of ["caller", "timeout"] as const) {
  it.effect(`preserves OAuth cleanup defects during ${termination} termination`, () =>
    Effect.gen(function*() {
      const defect = { cleanup: termination }
      const entered = yield* Deferred.make<void>()
      let requests = 0
      let cleaned = false

      const http = HttpClient.make(() =>
        Effect.sync(() => {
          requests++
        }).pipe(
          Effect.andThen(Deferred.succeed(entered, undefined)),
          Effect.andThen(Effect.never),
          Effect.ensuring(
            Effect.sync(() => {
              cleaned = true
            }).pipe(Effect.andThen(Effect.die(defect)))
          )
        )
      )

      const client = yield* OAuth.make({ ...options, timeout: 10 }).pipe(
        Effect.provide(localDiscovery),
        Effect.provideService(HttpClient.HttpClient, http)
      )

      const active = yield* Effect.forkChild(client.exchangeRaw(codeGrant))

      yield* Deferred.await(entered)
      if (termination === "caller") yield* Fiber.interrupt(active)
      if (termination === "timeout") yield* TestClock.adjust(10)
      const exit = yield* Fiber.await(active)

      assert.isTrue(cleaned)
      assert.strictEqual(requests, 1)
      assert.isTrue(
        Exit.isFailure(exit) &&
          exit.cause.reasons.some((r) => Cause.isDieReason(r) && r.defect === defect)
      )
    }))
}

it.effect(
  "preserves caller Clock, RequestInit, and omits construction ParentSpan during client.exchange",
  () =>
    Effect.gen(function*() {
      const seenInits: Array<RequestInit | undefined> = []
      const seenParents: Array<Option.Option<Tracer.AnySpan>> = []
      const seenAssertions: Array<string> = []

      const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256" })
      const privateKey = yield* Jwk.importPrivate(pair.privateKey, "ES256")

      const customTracer = Tracer.make({
        span: (spanOptions) => {
          seenParents.push(spanOptions.parent)
          return new Tracer.NativeSpan(spanOptions)
        }
      })

      const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        seenInits.push(init)
        const body = new URLSearchParams(String(init?.body ?? ""))
        seenAssertions.push(body.get("client_assertion") ?? "")
        return Response.json(tokenBody)
      }) as typeof globalThis.fetch

      const baseClock = yield* Clock.Clock
      const fixedClock = (millis: number): Clock.Clock => ({
        ...baseClock,
        currentTimeMillis: Effect.succeed(millis),
        currentTimeMillisUnsafe: () => millis,
        currentTimeNanos: Effect.succeed(BigInt(millis) * 1_000_000n),
        currentTimeNanosUnsafe: () => BigInt(millis) * 1_000_000n
      })

      const client = yield* OAuth.make({
        clientId: "client",
        clientAuth: ClientAuth.privateKeyJwt(privateKey),
        timeout: "1 second"
      }).pipe(
        Effect.withSpan("startup-layer-span"),
        Effect.provide(Layer.merge(localDiscovery, FetchHttpClient.layer)),
        Effect.provideService(Clock.Clock, fixedClock(1_700_000_000_000)),
        Effect.provideService(FetchHttpClient.Fetch, fakeFetch),
        Effect.provideService(FetchHttpClient.RequestInit, { integrity: "sha256-construction" })
      )

      yield* client.exchange(codeGrant).pipe(
        Effect.provideService(Clock.Clock, fixedClock(1_800_000_000_000)),
        Effect.withTracer(customTracer),
        Effect.provideService(FetchHttpClient.RequestInit, { integrity: "sha256-caller" })
      )

      assert.strictEqual(seenInits[0]?.integrity, "sha256-caller")
      assert.strictEqual(seenInits[0]?.redirect, "manual")
      assert.isTrue(seenParents.length > 0)
      for (const parent of seenParents) {
        assert.isTrue(Option.isNone(parent))
      }
      const decoded = yield* Jwt.decodeUnverified(seenAssertions[0])
      assert.strictEqual(decoded.claims.iat, 1_800_000_000)
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "defaults issuerIdentification to optional when issuer is present and Oidc.authorize requireAdvertisedPkce to false",
  () =>
    Effect.gen(function*() {
      const { code_challenge_methods_supported: _omitPkce, ...minimalMeta } = metadata

      const statelessWithIssuer = yield* OAuth.prepareAuthorization({
        authorizationEndpoint: minimalMeta.authorization_endpoint!,
        clientId: "client",
        issuer: minimalMeta.issuer,
        redirectUri: "https://app.example/callback",
        scopes: ["openid"],
        state: Redacted.make("state-opt")
      })

      assert.strictEqual(statelessWithIssuer.transaction.issuerIdentification, "optional")

      const client = yield* OAuth.make(options).pipe(
        Effect.provide(Discovery.layerLocal(minimalMeta)),
        Effect.provideService(
          HttpClient.HttpClient,
          transport(() => Response.json(tokenBody))
        )
      )

      // Oidc.authorize succeeds without code_challenge_methods_supported by default
      // and defaults issuerIdentification to "optional".
      const authorized = yield* Oidc.authorize({
        redirectUri: "https://app.example/callback",
        scopes: ["profile"]
      }).pipe(Effect.provideService(OAuth.Client, client))

      assert.strictEqual(authorized.transaction.issuerIdentification, "optional")

      // Explicit requireAdvertisedPkce: true still rejects unadvertised PKCE as DiscoveryFailed.
      assertReason(
        yield* Oidc.authorize({
          redirectUri: "https://app.example/callback",
          scopes: ["profile"],
          requireAdvertisedPkce: true
        }).pipe(Effect.provideService(OAuth.Client, client), Effect.flip),
        "DiscoveryFailed"
      )

      const state = Redacted.value(authorized.transaction.state)
      const withMatchingIss = yield* OAuth.callbackParamsFromQuery(
        `/callback?code=c1&state=${state}&iss=${encodeURIComponent(minimalMeta.issuer)}`
      )
      const withoutIss = yield* OAuth.callbackParamsFromQuery(`/callback?code=c1&state=${state}`)
      const withWrongIss = yield* OAuth.callbackParamsFromQuery(
        `/callback?code=c1&state=${state}&iss=${encodeURIComponent("https://wrong.example")}`
      )

      assert.strictEqual(
        Redacted.value((yield* OAuth.validateCallback(withMatchingIss, authorized.transaction)).code),
        "c1"
      )
      assert.strictEqual(
        Redacted.value((yield* OAuth.validateCallback(withoutIss, authorized.transaction)).code),
        "c1"
      )
      const mismatch = assertReason(
        yield* OAuth.validateCallback(withWrongIss, authorized.transaction).pipe(Effect.flip),
        "CallbackRejected"
      )
      assert.strictEqual(mismatch.reason, "issuerMismatch")
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "validates PAR/JARM discovery fields and rejects direct prepareAuthorization when PAR is required",
  () =>
    Effect.gen(function*() {
      // HTTPS issuer cannot specify an HTTP loopback PAR endpoint.
      assertReason(
        yield* Discovery.makeLocal({
          ...metadata,
          pushed_authorization_request_endpoint: "http://127.0.0.1:8080/par"
        }).pipe(Effect.flip),
        "InvalidArgument"
      )

      const parMetadata: Discovery.Metadata = {
        ...metadata,
        pushed_authorization_request_endpoint: "https://issuer.example/par",
        require_pushed_authorization_requests: true,
        response_modes_supported: ["query", "form_post", "jwt"],
        authorization_signing_alg_values_supported: ["RS256", "ES256"]
      }

      const discovery = yield* Discovery.makeLocal(parMetadata)
      const resolved = yield* discovery.resolve

      assert.strictEqual(resolved.pushed_authorization_request_endpoint, "https://issuer.example/par")
      assert.strictEqual(resolved.require_pushed_authorization_requests, true)
      assert.deepStrictEqual(resolved.response_modes_supported, ["query", "form_post", "jwt"])
      assert.deepStrictEqual(resolved.authorization_signing_alg_values_supported, ["RS256", "ES256"])

      const client = yield* OAuth.make(options).pipe(
        Effect.provideService(Discovery.Discovery, discovery),
        Effect.provideService(
          HttpClient.HttpClient,
          transport(() => Response.json(tokenBody))
        )
      )

      // Direct front-channel prepareAuthorization / authorize fails with DiscoveryFailed.
      assertReason(
        yield* OAuth.authorize({
          redirectUri: "https://app.example/callback",
          scopes: ["read"]
        }).pipe(Effect.provideService(OAuth.Client, client), Effect.flip),
        "DiscoveryFailed"
      )

      // Remote discovery also rejects an HTTP loopback PAR endpoint on an HTTPS issuer.
      const remoteParDowngrade = yield* Discovery.makeRemote({
        issuer: metadata.issuer,
        timeout: "1 second"
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          transport(() =>
            Response.json({
              ...metadata,
              pushed_authorization_request_endpoint: "http://127.0.0.1:8080/par"
            })
          )
        )
      )

      assertReason(yield* remoteParDowngrade.resolve.pipe(Effect.flip), "DiscoveryFailed")
    }).pipe(Effect.provide(cryptoLayer))
)
