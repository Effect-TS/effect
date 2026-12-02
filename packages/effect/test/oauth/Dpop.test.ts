import { assert, it } from "@effect/vitest"
import * as Signature from "effect/crypto/Signature"
import * as Effect from "effect/Effect"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Jwk from "effect/jose/Jwk"
import * as Jws from "effect/jose/Jws"
import * as Layer from "effect/Layer"
import { Dpop } from "effect/oauth"
import * as Redacted from "effect/Redacted"
import * as TestClock from "effect/testing/TestClock"
import { createHash } from "node:crypto"
import { cryptoLayer, failureReason } from "./utils.ts"

it.effect("signs dpop+jwt proofs with minimal public JWK, stripped htu, ath, and nonce", () =>
  Effect.gen(function*() {
    yield* TestClock.setTime(1_710_000_000_999)

    const generated = yield* Dpop.generate("ES256")
    assert.isTrue(Dpop.isSigner(generated))
    assert.strictEqual(generated.algorithm, "ES256")

    const pair = yield* Jwk.generateKeyPair({ algorithm: "EdDSA", kid: "should-not-appear" })
    const privateKey = yield* Jwk.importPrivate(pair.privateKey, "EdDSA")
    const signer = yield* Dpop.make(privateKey)

    assert.deepStrictEqual(Object.keys(signer.publicJwk).sort(), ["crv", "kty", "x"])
    assert.strictEqual(signer.thumbprint, yield* Jwk.thumbprint(signer.publicJwk))

    const request = yield* signer.authorize(
      HttpClientRequest.get("https://api.example/orders?page=1#top"),
      Redacted.make("dpop-access"),
      { nonce: "rs-nonce-1" }
    )
    assert.strictEqual(request.headers.authorization, "DPoP dpop-access")

    const rawProof = request.headers.dpop!
    const rawHeader = JSON.parse(Buffer.from(rawProof.split(".")[0], "base64url").toString("utf8"))
    assert.deepStrictEqual(Object.keys(rawHeader).sort(), ["alg", "jwk", "typ"])
    assert.strictEqual(rawHeader.alg, "EdDSA")
    assert.strictEqual(rawHeader.typ, "dpop+jwt")
    assert.deepStrictEqual(rawHeader.jwk, signer.publicJwk)

    const verified = yield* Jws.verify(rawProof, yield* Jwk.importPublic(signer.publicJwk, "EdDSA"))
    const payload = JSON.parse(new TextDecoder().decode(verified.payload))
    assert.strictEqual(payload.htm, "GET")
    assert.strictEqual(payload.htu, "https://api.example/orders")
    assert.strictEqual(payload.iat, 1_710_000_000)
    assert.strictEqual(payload.nonce, "rs-nonce-1")
    assert.strictEqual(payload.ath, createHash("sha256").update("dpop-access").digest("base64url"))
    assert.isString(payload.jti)

    const second = yield* signer.proof({ method: "POST", url: "http://127.0.0.1:8080/token?x=1" })
    const secondPayload = JSON.parse(Buffer.from(Redacted.value(second).split(".")[1], "base64url").toString("utf8"))
    assert.notStrictEqual(secondPayload.jti, payload.jti)
    assert.strictEqual(secondPayload.htu, "http://127.0.0.1:8080/token")
    assert.isUndefined(secondPayload.ath)

    for (
      const invalid of [
        { method: "POST", url: "http://api.example/token" },
        { method: "POST", url: "https://user:pass@api.example/token" },
        { method: "POST /", url: "https://api.example/token" },
        { method: "POST", url: "https://api.example/token", nonce: "bad\"quote" }
      ]
    ) {
      assert.strictEqual((yield* failureReason(signer.proof(invalid)))._tag, "ClientAuthFailed")
    }
  }).pipe(Effect.provide(cryptoLayer)))

it.live("proofs use the caller's clock, not the one the signer was built with", () =>
  Effect.gen(function*() {
    const signer = yield* Dpop.generate("ES256").pipe(
      Effect.provide(Layer.merge(cryptoLayer, TestClock.layer()))
    )
    const proof = yield* signer.proof({ method: "POST", url: "https://issuer.example/token" })
    const { iat } = JSON.parse(Buffer.from(Redacted.value(proof).split(".")[1], "base64url").toString("utf8"))
    assert.isAbove(iat, 1_000_000_000)
  }).pipe(Effect.provide(cryptoLayer)))

it.effect("supports non-extractable private keys when the matching public key is provided", () =>
  Effect.gen(function*() {
    const webPair = yield* Effect.promise(() =>
      crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])
    )
    const nonExtractable: Jwk.PrivateKey = {
      _tag: "PrivateKey",
      algorithm: "ES256",
      kid: undefined,
      key: yield* Signature.privateKeyFromCryptoKey(Signature.ecdsaP256, webPair.privateKey)
    }
    const exportedPublicJwk = (yield* Effect.promise(() =>
      crypto.subtle.exportKey("jwk", webPair.publicKey)
    )) as unknown as Jwk.PublicJwk

    assert.strictEqual((yield* failureReason(Dpop.make(nonExtractable)))._tag, "ClientAuthFailed")

    const fromJwk = yield* Dpop.make(nonExtractable, { publicKey: exportedPublicJwk })
    const importedPublic = yield* Jwk.importPublic(exportedPublicJwk, "ES256")
    const fromPublicKey = yield* Dpop.make(nonExtractable, { publicKey: importedPublic })

    assert.deepStrictEqual(Object.keys(fromJwk.publicJwk).sort(), ["crv", "kty", "x", "y"])
    assert.strictEqual(fromJwk.thumbprint, fromPublicKey.thumbprint)

    const proof = yield* fromJwk.proof({ method: "POST", url: "https://issuer.example/token" })
    const verified = yield* Jws.verify(proof, importedPublic)
    const payload = JSON.parse(new TextDecoder().decode(verified.payload))
    assert.strictEqual(payload.htm, "POST")
    assert.strictEqual(payload.htu, "https://issuer.example/token")

    const otherPair = yield* Jwk.generateKeyPair({ algorithm: "ES384" })
    assert.strictEqual(
      (yield* failureReason(Dpop.make(nonExtractable, { publicKey: otherPair.publicKey })))._tag,
      "ClientAuthFailed"
    )
    const otherPublic = yield* Jwk.importPublic(otherPair.publicKey, "ES384")
    assert.strictEqual(
      (yield* failureReason(Dpop.make(nonExtractable, { publicKey: otherPublic })))._tag,
      "ClientAuthFailed"
    )
  }).pipe(Effect.provide(cryptoLayer)))
