// Claim and auth_time contracts adapted from panva/oauth4webapi v3.8.8
// test/{authorization_code,auth_time,jwt_claims}.test.ts; this
// profile additionally verifies RS256 before definite claim classification.
// MIT, Copyright Filip Skokan. Exact commits and selected case mappings in
// ../../THIRD_PARTY_NOTICES.md. Refresh continuity is an Effect-specific case.
import { assert, it } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Signature from "effect/crypto/Signature"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import { ClientAuth, Discovery, OAuth, Oidc } from "effect/oauth"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Struct from "effect/Struct"
import * as TestClock from "effect/testing/TestClock"
import * as jose from "jose"
import { createHash } from "node:crypto"
import { assertReason, cryptoLayer, metadata, transport } from "./utils.ts"

const seconds = 2_000_000_000

const hash = (value: string) => createHash("sha256").update(value).digest().subarray(0, 16).toString("base64url")

const claims = {
  iss: metadata.issuer,
  sub: "provider-subject",
  aud: "client",
  azp: "client",
  iat: seconds,
  exp: seconds + 300,
  auth_time: seconds - 10,
  nonce: "nonce",
  email: "ada@example.com",
  email_verified: true,
  hd: "example.com",
  at_hash: hash("private-access"),
  c_hash: hash("single-use-code")
}

const verification: Oidc.VerifyOptions = {
  requestedAt: DateTime.makeUnsafe(seconds * 1000 - 1000),
  nonce: Redacted.make("nonce"),
  maxAge: "60 seconds",
  accessToken: Redacted.make("private-access"),
  code: Redacted.make("single-use-code")
}

const generate = Effect.promise(() => jose.generateKeyPair("RS256", { extractable: true }))

const sign = (
  key: jose.CryptoKey,
  data: jose.JWTPayload,
  header: Partial<jose.JWTHeaderParameters> = {}
) =>
  Effect.promise(() => new jose.SignJWT(data).setProtectedHeader({ alg: "RS256", kid: "key", ...header }).sign(key))
    .pipe(Effect.map(Redacted.make))

const makeRemoteVerifier = (
  http: HttpClient.HttpClient,
  options: Partial<Oidc.VerifierOptions> = {},
  discoveryMetadata: Discovery.Metadata = metadata
) =>
  Oidc.makeVerifierRemote({
    clientId: "client",
    jwks: { timeout: 1000 },
    ...options
  }).pipe(
    Effect.provide(Discovery.layerLocal(discoveryMetadata)),
    Effect.provideService(HttpClient.HttpClient, http)
  )

it.effect(
  "verifies signed OIDC claims/hashes, decodes StandardClaims, and preserves unmutated authenticatedAt",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))
      let calls = 0

      const verifier = yield* makeRemoteVerifier(
        transport((request) => {
          calls++
          assert.strictEqual(request.url, metadata.jwks_uri)

          return Response.json({ keys: [{ ...jwk, kid: "key" }] })
        })
      )

      const result = yield* verifier.verify(yield* sign(keys.privateKey, claims), verification)

      assert.strictEqual(result.subject, "provider-subject")
      assert.strictEqual(result.issuer, metadata.issuer)
      assert.deepStrictEqual(result.audience, ["client"])
      assert.strictEqual(result.protectedHeader.alg, "RS256")
      assert.strictEqual(Redacted.value(result.claims).hd, "example.com")
      assert.strictEqual(DateTime.toEpochMillis(result.authenticatedAt!), (seconds - 10) * 1000)

      // Typed claims decoding via Oidc.StandardClaims.
      const typed = yield* verifier.verify(yield* sign(keys.privateKey, claims), {
        ...verification,
        claims: Oidc.StandardClaims
      })
      assert.strictEqual(Redacted.value(typed.claims).email, "ada@example.com")
      assert.strictEqual(Redacted.value(typed.claims).email_verified, true)

      // Positive IdP clock skew within tolerance preserves exact auth_time so refresh continuity succeeds.
      const skewed = yield* verifier.verify(
        yield* sign(keys.privateKey, { ...claims, auth_time: seconds + 5 }),
        verification
      )

      assert.strictEqual(DateTime.toEpochMillis(skewed.authenticatedAt!), (seconds + 5) * 1000)

      const refreshedFromSkewed = yield* verifier.verify(
        yield* sign(keys.privateKey, {
          ...claims,
          nonce: undefined,
          c_hash: undefined,
          auth_time: seconds + 5
        }),
        { previous: skewed }
      )
      assert.strictEqual(refreshedFromSkewed.subject, "provider-subject")

      yield* verifier.verify(
        yield* sign(keys.privateKey, { ...claims, aud: ["client"] }),
        verification
      )
      const longSubject = "s".repeat(1024)

      assert.strictEqual(
        (yield* verifier.verify(
          yield* sign(keys.privateKey, { ...claims, sub: longSubject }),
          verification
        )).subject,
        longSubject
      )
      assert.strictEqual(calls, 1)
      assert.notInclude(JSON.stringify(result), "ada@example.com")
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "supports HTTP loopback JWKS when issuer is HTTP loopback while rejecting HTTPS-to-HTTP downgrade",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))
      const requests: Array<string> = []

      const loopbackIssuer = "http://localhost:8080"
      const loopbackJwks = "http://localhost:8080/jwks"

      const loopbackVerifier = yield* makeRemoteVerifier(
        transport((request) => {
          requests.push(request.url)
          return Response.json({ keys: [{ ...jwk, kid: "key" }] })
        }),
        {},
        {
          ...metadata,
          issuer: loopbackIssuer,
          authorization_endpoint: "http://localhost:8080/authorize",
          token_endpoint: "http://localhost:8080/token",
          revocation_endpoint: "http://localhost:8080/revoke",
          jwks_uri: loopbackJwks
        }
      )

      const verified = yield* loopbackVerifier.verify(
        yield* sign(keys.privateKey, { ...claims, iss: loopbackIssuer }),
        verification
      )
      assert.strictEqual(verified.issuer, loopbackIssuer)
      assert.deepStrictEqual(requests, [loopbackJwks])

      // Anti-downgrade: HTTPS issuer + HTTP loopback jwks_uri is still rejected before fetch.
      const downgradeRequests: Array<string> = []
      const downgradeVerifier = yield* Oidc.makeVerifierRemote({
        clientId: "client",
        jwks: { timeout: 1000 }
      }).pipe(
        Effect.provideService(
          Discovery.Discovery,
          Discovery.Discovery.of({
            resolve: Effect.succeed({
              ...metadata,
              jwks_uri: "http://127.0.0.1:8080/jwks"
            })
          })
        ),
        Effect.provideService(
          HttpClient.HttpClient,
          transport((request) => {
            downgradeRequests.push(request.url)
            return Response.json({ keys: [] })
          })
        )
      )

      assertReason(
        yield* downgradeVerifier.verify("eyJhbGciOiJSUzI1NiJ9.e30.AQ").pipe(Effect.flip),
        "DiscoveryFailed"
      )
      assert.deepStrictEqual(downgradeRequests, [])
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect("fetches UserInfo with explicit userInfoEndpoint, optional expectedSubject, and claims schema", () =>
  Effect.gen(function*() {
    const http = transport((request) => {
      assert.strictEqual(request.url, "https://issuer.example/userinfo")
      assert.strictEqual(request.headers.authorization, "Bearer access-123")
      return Response.json({ sub: "user-1", email: "ada@example.com", email_verified: true })
    })

    // Standalone call with explicit userInfoEndpoint, no Discovery, no expectedSubject, and typed schema.
    const typed = yield* Oidc.fetchUserInfo({
      userInfoEndpoint: "https://issuer.example/userinfo",
      accessToken: Redacted.make("access-123"),
      claims: Oidc.StandardClaims
    }).pipe(Effect.provideService(HttpClient.HttpClient, http))

    assert.strictEqual(Redacted.value(typed).sub, "user-1")
    assert.strictEqual(Redacted.value(typed).email, "ada@example.com")

    // Subject mismatch when expectedSubject is supplied.
    const mismatch = yield* Oidc.fetchUserInfo({
      userInfoEndpoint: "https://issuer.example/userinfo",
      accessToken: Redacted.make("access-123"),
      expectedSubject: "other-user"
    }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.flip)

    const reason = assertReason(mismatch, "TokenVerificationFailed")
    assert.strictEqual(reason.reason, "subjectMismatch")

    // Custom schema failure returns InvalidResponse.
    const badSchema = yield* Oidc.fetchUserInfo({
      userInfoEndpoint: "https://issuer.example/userinfo",
      accessToken: Redacted.make("access-123"),
      claims: Schema.Struct({ sub: Schema.String, required_field: Schema.Number })
    }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.flip)

    assertReason(badSchema, "InvalidResponse")
  }))

it.effect(
  "rejects authenticated wrong typ/issuer/aud/azp/time/nonce/hash claims with zero clock tolerance",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

      const verifier = yield* makeRemoteVerifier(
        transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] })),
        { clockTolerance: 0 }
      )

      // typ is rejected immediately after signature verification, before exp/claim checks.
      const typErr = assertReason(
        yield* verifier
          .verify(
            yield* sign(keys.privateKey, { ...claims, exp: 0 }, { typ: "at+jwt" }),
            verification
          )
          .pipe(Effect.flip),
        "TokenVerificationFailed"
      )
      assert.strictEqual(typErr.reason, "typ")

      const invalidCases: ReadonlyArray<readonly [Partial<jose.JWTPayload>, string]> = [
        [{ iss: metadata.issuer.slice(0, -1) }, "issuer"],
        [{ aud: "other" }, "audience"],
        [{ aud: ["client", "other"] }, "audience"],
        [{ azp: "other" }, "audience"],
        [{ exp: seconds }, "expired"],
        [{ iat: seconds + 1 }, "notYetValid"],
        [{ nbf: seconds + 1 }, "notYetValid"],
        [{ nonce: "other" }, "nonce"],
        [{ nonce: undefined }, "nonce"],
        [{ auth_time: seconds + 1 }, "notYetValid"],
        [{ auth_time: seconds - 62 }, "maxAge"],
        [{ auth_time: undefined }, "maxAge"],
        [{ at_hash: hash("other") }, "hash"],
        [{ c_hash: hash("other") }, "hash"],
        [{ sub: "" }, "claim"]
      ]

      for (const [override, expectedReason] of invalidCases) {
        const reason = assertReason(
          yield* verifier
            .verify(yield* sign(keys.privateKey, { ...claims, ...override }), verification)
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        )
        assert.strictEqual(reason.reason, expectedReason)
      }

      const futureReqErr = assertReason(
        yield* verifier
          .verify(yield* sign(keys.privateKey, claims), {
            ...verification,
            requestedAt: DateTime.makeUnsafe(seconds * 1000 + 1)
          })
          .pipe(Effect.flip),
        "TokenVerificationFailed"
      )
      assert.strictEqual(futureReqErr.reason, "maxAge")

      const missingCodeHashErr = assertReason(
        yield* verifier
          .verify(yield* sign(keys.privateKey, claims), {
            ...Struct.omit(verification, ["code"]),
            requireCodeHash: true
          })
          .pipe(Effect.flip),
        "TokenVerificationFailed"
      )
      assert.strictEqual(missingCodeHashErr.reason, "hash")

      // Exact future-tolerance boundary divides once ((nowMillis + toleranceMillis) / 1000)
      // so exact equality passes for iat, nbf, and auth_time.
      const boundaryNowMillis = Date.parse("2026-01-01T00:00:00.001Z")
      const exactFutureSeconds = (boundaryNowMillis + 100) / 1000
      const pastFutureSeconds = (boundaryNowMillis + 101) / 1000

      yield* TestClock.setTime(boundaryNowMillis)

      const tolerantVerifier = yield* makeRemoteVerifier(
        transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] })),
        { clockTolerance: "100 millis" }
      )

      const boundaryVerified = yield* tolerantVerifier.verify(
        yield* sign(keys.privateKey, {
          ...claims,
          iat: exactFutureSeconds,
          nbf: exactFutureSeconds,
          auth_time: exactFutureSeconds,
          exp: Math.floor(boundaryNowMillis / 1000) + 300
        }),
        {
          ...verification,
          requestedAt: DateTime.makeUnsafe(boundaryNowMillis)
        }
      )

      assert.strictEqual(boundaryVerified.subject, "provider-subject")
      assert.strictEqual(
        DateTime.toEpochMillis(boundaryVerified.authenticatedAt!),
        boundaryNowMillis + 100
      )

      for (
        const futureOverride of [
          { iat: pastFutureSeconds },
          { nbf: pastFutureSeconds },
          { auth_time: pastFutureSeconds }
        ]
      ) {
        const reason = assertReason(
          yield* tolerantVerifier
            .verify(
              yield* sign(keys.privateKey, {
                ...claims,
                iat: Math.floor(boundaryNowMillis / 1000),
                exp: Math.floor(boundaryNowMillis / 1000) + 300,
                auth_time: Math.floor(boundaryNowMillis / 1000),
                ...futureOverride
              }),
              {
                ...verification,
                requestedAt: DateTime.makeUnsafe(boundaryNowMillis)
              }
            )
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        )
        assert.strictEqual(reason.reason, "notYetValid")
      }
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "verifies signatures before definite claim rejection and keeps key/signature faults ambiguous",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const other = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

      const verifier = yield* makeRemoteVerifier(
        transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] }))
      )

      const invalid = yield* sign(other.privateKey, {
        ...claims,
        iss: "https://attacker.example",
        exp: 0
      })

      assert.strictEqual(
        assertReason(
          yield* verifier.verify(invalid, verification).pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "signature"
      )
      assert.strictEqual(
        assertReason(
          yield* verifier
            .verify(Redacted.make("malformed.jwt.signature"), verification)
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "malformed"
      )

      const unavailable = yield* makeRemoteVerifier(
        transport(() => new Response(null, { status: 503 }))
      )

      assert.strictEqual(
        assertReason(
          yield* unavailable
            .verify(yield* sign(keys.privateKey, claims), verification)
            .pipe(Effect.flip),
          "TransportFailed"
        ).endpoint,
        "jwks"
      )
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "refresh binds issuer/subject/audience/optional nonce/authenticatedAt without treating old max_age as a new login",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

      const verifier = yield* makeRemoteVerifier(
        transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] }))
      )

      const input: Oidc.VerifyOptions = {
        ...verification,
        previous: {
          subject: "provider-subject",
          issuer: metadata.issuer,
          audience: "client",
          nonce: Redacted.make("nonce"),
          authenticatedAt: DateTime.makeUnsafe((seconds - 7200) * 1000)
        }
      }

      const refreshed = {
        ...claims,
        nonce: undefined,
        auth_time: seconds - 7200,
        c_hash: undefined
      }

      assert.strictEqual(
        (yield* verifier.verify(yield* sign(keys.privateKey, refreshed), input)).subject,
        "provider-subject"
      )
      for (
        const [override, expectedReason] of [
          [{ sub: "different" }, "continuity"],
          [{ nonce: "different" }, "nonce"],
          [{ auth_time: seconds - 7199 }, "continuity"]
        ] as const
      ) {
        const reason = assertReason(
          yield* verifier
            .verify(yield* sign(keys.privateKey, { ...refreshed, ...override }), input)
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        )
        assert.strictEqual(reason.reason, expectedReason)
      }
    }).pipe(Effect.provide(cryptoLayer))
)

// Regression at c4752e3 (Effect-TS/effect#9884): max_age=0 checked auth_time + 0 < floor(now),
// rejecting fresh logins that took >= 1s after the authorization request began.
it.effect(
  "accepts max_age=0 when auth_time is at or after requestedAt despite >=1s login delay",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

      const verifier = yield* makeRemoteVerifier(
        transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] })),
        { clockTolerance: 0 }
      )

      const requestedAt = DateTime.makeUnsafe((seconds - 5) * 1000)

      const verified = yield* verifier.verify(
        yield* sign(keys.privateKey, { ...claims, auth_time: seconds - 2 }),
        {
          ...verification,
          requestedAt,
          maxAge: 0
        }
      )

      assert.strictEqual(verified.subject, "provider-subject")
      assert.strictEqual(DateTime.toEpochMillis(verified.authenticatedAt!), (seconds - 2) * 1000)

      // Authentication before requestedAt is still rejected under max_age=0.
      assert.strictEqual(
        assertReason(
          yield* verifier
            .verify(yield* sign(keys.privateKey, { ...claims, auth_time: seconds - 6 }), {
              ...verification,
              requestedAt,
              maxAge: 0
            })
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "maxAge"
      )

      // Millisecond precision: fractional requestedAt neither admits an extra
      // second nor falsely rejects auth_time at the exact millisecond cutoff.
      const fractionalRequestedAt = DateTime.makeUnsafe((seconds - 5) * 1000 + 900)

      assert.strictEqual(
        assertReason(
          yield* verifier
            .verify(yield* sign(keys.privateKey, { ...claims, auth_time: seconds - 10 + 0.2 }), {
              ...verification,
              requestedAt: fractionalRequestedAt,
              maxAge: "5 seconds"
            })
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "maxAge"
      )

      const exactCutoff = yield* verifier.verify(
        yield* sign(keys.privateKey, { ...claims, auth_time: seconds - 10 + 0.9 }),
        {
          ...verification,
          requestedAt: fractionalRequestedAt,
          maxAge: "5 seconds"
        }
      )

      assert.strictEqual(exactCutoff.subject, "provider-subject")

      // Integer auth_time covers its whole second even when requestedAt has sub-second millis.
      const sameSecondInteger = yield* verifier.verify(
        yield* sign(keys.privateKey, { ...claims, auth_time: seconds - 5 }),
        {
          ...verification,
          requestedAt: DateTime.makeUnsafe((seconds - 5) * 1000 + 750),
          maxAge: 0
        }
      )

      assert.strictEqual(sameSecondInteger.subject, "provider-subject")

      // Exact fractional equality does not suffer from float multiplication rounding (2038-02-01T00:00:00.002Z).
      const y2038Millis = 2_148_595_200_002
      const y2038Seconds = 2_148_595_200.002

      yield* TestClock.setTime(y2038Millis)

      const exactY2038 = yield* verifier.verify(
        yield* sign(keys.privateKey, {
          ...claims,
          iat: 2_148_595_200,
          exp: 2_148_595_500,
          auth_time: y2038Seconds
        }),
        {
          ...verification,
          requestedAt: DateTime.makeUnsafe(y2038Millis),
          maxAge: 0
        }
      )

      assert.strictEqual(DateTime.toEpochMillis(exactY2038.authenticatedAt!), y2038Millis)
    }).pipe(Effect.provide(cryptoLayer))
)

// Regression at c4752e3: refresh compared claims.auth_time !== previous.authenticatedAt even when
// previous.authenticatedAt was omitted, falsely rejecting refreshed tokens that include auth_time.
it.effect(
  "accepts refresh ID token carrying auth_time when previous.authenticatedAt is omitted",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

      const verifier = yield* makeRemoteVerifier(
        transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] }))
      )

      const verified = yield* verifier.verify(
        yield* sign(keys.privateKey, {
          ...claims,
          nonce: undefined,
          auth_time: seconds - 7200,
          c_hash: undefined
        }),
        {
          ...verification,
          previous: {
            subject: "provider-subject",
            issuer: metadata.issuer,
            audience: "client",
            nonce: Redacted.make("nonce")
          }
        }
      )

      assert.strictEqual(verified.subject, "provider-subject")
      assert.strictEqual(DateTime.toEpochMillis(verified.authenticatedAt!), (seconds - 7200) * 1000)
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect("rejects missing jwks_uri, non-matching algorithms, and closed verifier scopes", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(seconds * 1000)
    const keys = yield* generate
    const http = transport(() => Response.json({ keys: [] }))
    const token = yield* sign(keys.privateKey, claims)

    const { jwks_uri: _jwksUri, ...withoutJwks } = metadata
    const missingJwks = yield* makeRemoteVerifier(http, {}, withoutJwks)

    assertReason(yield* missingJwks.verify(token, verification).pipe(Effect.flip), "DiscoveryFailed")

    const hmacOnly = yield* makeRemoteVerifier(
      http,
      {},
      { ...metadata, id_token_signing_alg_values_supported: ["HS256"] }
    )

    assertReason(yield* hmacOnly.verify(token, verification).pipe(Effect.flip), "DiscoveryFailed")

    assertReason(
      yield* Oidc.fetchUserInfo({
        accessToken: Redacted.make("access-123")
      }).pipe(
        Effect.provide(Discovery.layerLocal(metadata)),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.flip
      ),
      "DiscoveryFailed"
    )

    assertReason(
      yield* Oidc.makeVerifierRemote({
        clientId: "client",
        jwks: { filter: "not-a-function" as unknown as (jwk: Record<string, unknown>) => boolean }
      }).pipe(
        Effect.provide(Discovery.layerLocal(metadata)),
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.flip
      ),
      "InvalidArgument"
    )

    const scope = yield* Scope.make()

    const verifier = yield* makeRemoteVerifier(http).pipe(
      Effect.provideService(Scope.Scope, scope)
    )

    yield* Scope.close(scope, Exit.void)

    const closedReason = assertReason(
      yield* verifier.verify(token, verification).pipe(Effect.flip),
      "TransportFailed"
    )
    assert.strictEqual(closedReason.endpoint, "jwks")
  }).pipe(Effect.provide(cryptoLayer)))

it.effect("captures verification policy before JWKS I/O", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(seconds * 1000)
    const keys = yield* generate
    const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const http = HttpClient.transformResponse(
      transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] })),
      (effect) =>
        Effect.andThen(
          Deferred.succeed(entered, undefined),
          Effect.andThen(Deferred.await(release), effect)
        )
    )

    const verifier = yield* makeRemoteVerifier(http)
    const policy = { ...verification, nonce: Redacted.make("nonce") }
    const token = yield* sign(keys.privateKey, claims)
    const fiber = yield* verifier.verify(token, policy).pipe(Effect.forkChild)

    yield* Deferred.await(entered)
    policy.nonce = Redacted.make("substituted")
    yield* Deferred.succeed(release, undefined)
    assert.strictEqual((yield* Fiber.join(fiber)).subject, "provider-subject")
  }).pipe(Effect.provide(cryptoLayer)))

it.effect("caller interruption interrupts and joins active OIDC verification", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(seconds * 1000)
    const keys = yield* generate
    const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

    const signatures = yield* Signature.Signature
    const entered = yield* Deferred.make<void>()
    const cleanupStarted = yield* Deferred.make<void>()
    const allowCleanup = yield* Deferred.make<void>()
    let shouldGate = true
    let cleanupFinished = false
    let terminationFinished = false

    yield* Effect.addFinalizer(() => Deferred.succeed(allowCleanup, undefined))

    const gated = Signature.Signature.of({
      ...signatures,
      verify: (key, signature, data) =>
        shouldGate
          ? signatures.verify(key, signature, data).pipe(
            Effect.tap(() => Deferred.succeed(entered, undefined)),
            Effect.andThen(Effect.never),
            Effect.ensuring(
              Effect.gen(function*() {
                yield* Deferred.succeed(cleanupStarted, undefined)
                yield* Deferred.await(allowCleanup)
                cleanupFinished = true
              })
            )
          )
          : signatures.verify(key, signature, data)
    })

    const verifier = yield* makeRemoteVerifier(
      transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] }))
    ).pipe(Effect.provideService(Signature.Signature, gated))

    const token = yield* sign(keys.privateKey, { ...claims, nonce: "wrong-nonce" })
    const active = yield* verifier.verify(token, verification).pipe(Effect.forkChild)

    yield* Deferred.await(entered)

    const terminating = yield* Fiber.interrupt(active).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          terminationFinished = true
        })
      ),
      Effect.forkChild
    )

    assert.strictEqual(
      yield* Effect.raceFirst(
        Deferred.await(cleanupStarted).pipe(Effect.as("cleanup")),
        Fiber.join(terminating).pipe(Effect.as("terminated"))
      ),
      "cleanup"
    )
    assert.isFalse(terminationFinished)
    yield* Deferred.succeed(allowCleanup, undefined)
    yield* Fiber.join(terminating)
    assert.isTrue(cleanupFinished)

    const exit = yield* Fiber.await(active)

    assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
    shouldGate = false
    assert.strictEqual(
      (yield* verifier.verify(yield* sign(keys.privateKey, claims), verification)).subject,
      "provider-subject"
    )
  }).pipe(Effect.provide(cryptoLayer)))

it.effect(
  "Oidc.verifyTransaction binds idToken, nonce, maxAge, requestedAt, accessToken, issuer, and clientId",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const keys = yield* generate
      const jwk = yield* Effect.promise(() => jose.exportJWK(keys.publicKey))

      const http = transport(() => Response.json({ keys: [{ ...jwk, kid: "key" }] }))
      const verifier = yield* makeRemoteVerifier(http)
      const client = yield* OAuth.make({
        clientId: "client",
        clientAuth: ClientAuth.none
      }).pipe(
        Effect.provide(Discovery.layerLocal(metadata)),
        Effect.provideService(HttpClient.HttpClient, http)
      )

      const { transaction } = yield* Oidc.authorize({
        redirectUri: "https://app.example/callback",
        scopes: ["profile"],
        maxAge: "60 seconds"
      }).pipe(Effect.provideService(OAuth.Client, client))

      const idToken = yield* sign(keys.privateKey, {
        ...claims,
        nonce: Redacted.value(transaction.nonce!)
      })

      // Top-level Oidc.verifyTransaction with typed claims schema.
      const identity = yield* Oidc.verifyTransaction(
        { idToken, accessToken: Redacted.make("private-access") },
        transaction,
        { claims: Oidc.StandardClaims }
      ).pipe(Effect.provideService(Oidc.Verifier, verifier))

      assert.strictEqual(identity.subject, "provider-subject")
      assert.strictEqual(Redacted.value(identity.claims).email, "ada@example.com")

      // Missing idToken fails with InvalidResponse instead of silently succeeding.
      const missingIdToken = assertReason(
        yield* verifier
          .verifyTransaction({ accessToken: Redacted.make("private-access") }, transaction)
          .pipe(Effect.flip),
        "InvalidResponse"
      )
      assert.strictEqual(missingIdToken.endpoint, "token")
      assert.strictEqual(missingIdToken.status, 200)

      // Cross-check clientId and issuer mismatches.
      assertReason(
        yield* verifier
          .verifyTransaction(
            { idToken, accessToken: Redacted.make("private-access") },
            { ...transaction, clientId: "other-client" }
          )
          .pipe(Effect.flip),
        "InvalidArgument"
      )
      assertReason(
        yield* verifier
          .verifyTransaction(
            { idToken, accessToken: Redacted.make("private-access") },
            { ...transaction, issuer: "https://other.example" }
          )
          .pipe(Effect.flip),
        "InvalidArgument"
      )

      // Nonce mismatch is caught automatically through transaction binding.
      assert.strictEqual(
        assertReason(
          yield* verifier
            .verifyTransaction(
              {
                idToken: yield* sign(keys.privateKey, { ...claims, nonce: "wrong" }),
                accessToken: Redacted.make("private-access")
              },
              transaction
            )
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "nonce"
      )
    }).pipe(Effect.provide(cryptoLayer))
)

it.effect(
  "distinguishes keyNotFound (unknown kid or omitted kid against multi-key JWKS) from key (duplicate kid)",
  () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(seconds * 1000)
      const first = yield* generate
      const second = yield* generate
      const jwk1 = yield* Effect.promise(() => jose.exportJWK(first.publicKey))
      const jwk2 = yield* Effect.promise(() => jose.exportJWK(second.publicKey))

      // (a) Unknown kid -> keyNotFound
      const distinctKeyVerifier = yield* makeRemoteVerifier(
        transport(() =>
          Response.json({
            keys: [
              { ...jwk1, kid: "k1" },
              { ...jwk2, kid: "k2" }
            ]
          })
        )
      )

      assert.strictEqual(
        assertReason(
          yield* distinctKeyVerifier
            .verify(yield* sign(first.privateKey, claims, { kid: "unknown-kid" }), verification)
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "keyNotFound"
      )

      // (b) Omitted kid against a 2-key same-alg JWKS -> keyNotFound
      const noKidToken = yield* Effect.promise(() =>
        new jose.SignJWT(claims).setProtectedHeader({ alg: "RS256" }).sign(first.privateKey)
      ).pipe(Effect.map(Redacted.make))

      assert.strictEqual(
        assertReason(
          yield* distinctKeyVerifier.verify(noKidToken, verification).pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "keyNotFound"
      )

      // (c) Duplicate kid with matching header.kid -> key
      const duplicateKidVerifier = yield* makeRemoteVerifier(
        transport(() =>
          Response.json({
            keys: [
              { ...jwk1, kid: "dup" },
              { ...jwk2, kid: "dup" }
            ]
          })
        )
      )

      assert.strictEqual(
        assertReason(
          yield* duplicateKidVerifier
            .verify(yield* sign(first.privateKey, claims, { kid: "dup" }), verification)
            .pipe(Effect.flip),
          "TokenVerificationFailed"
        ).reason,
        "key"
      )
    }).pipe(Effect.provide(cryptoLayer))
)
