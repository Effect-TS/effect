import { assert, describe, it } from "@effect/vitest"
import * as Aead from "effect/crypto/Aead"
import * as Digest from "effect/crypto/Digest"
import * as KeyAgreement from "effect/crypto/KeyAgreement"
import * as KeyFormat from "effect/crypto/KeyFormat"
import * as KeyWrap from "effect/crypto/KeyWrap"
import * as Mac from "effect/crypto/Mac"
import * as SecureRandom from "effect/crypto/SecureRandom"
import * as Signature from "effect/crypto/Signature"
import * as Effect from "effect/Effect"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import { Buffer } from "node:buffer"
import * as NodeCrypto from "node:crypto"
import { assertReason, bytes, unreachable } from "../utils/crypto.ts"

// Keys generated and encoded by node:crypto, independently of the module under
// test.
const p256 = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
const p384 = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-384" })
const ed25519 = NodeCrypto.generateKeyPairSync("ed25519")
const x25519 = NodeCrypto.generateKeyPairSync("x25519")
const rsa = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 })

// RFC 9881, appendix C.1.1.3: the ML-DSA-44 key with the seed 000102…1f in the
// form holding both the seed and the expanded key.
const mlDsa44Both = Buffer.from(
  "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" +
    "aA==",
  "base64"
)

const der = (key: NodeCrypto.KeyObject, type: "spki" | "pkcs8" | "pkcs1" | "sec1") =>
  new Uint8Array(key.export({ format: "der", type }))
const pem = (key: NodeCrypto.KeyObject, type: "spki" | "pkcs8" | "pkcs1" | "sec1") =>
  key.export({ format: "pem", type })
const jwk = (key: NodeCrypto.KeyObject) => key.export({ format: "jwk" })
// The private key behind PKCS#8 bytes, read back by node:crypto.
const nodeJwk = (pkcs8: Uint8Array) =>
  NodeCrypto.createPrivateKey({ key: Buffer.from(pkcs8), format: "der", type: "pkcs8" }).export({ format: "jwk" })

const rsaPss2048 = Signature.rsaPss({ hash: Digest.sha256, modulusLength: 2048 })
const rsaOaep2048 = KeyWrap.rsaOaep({ hash: Digest.sha256, modulusLength: 2048 })

describe("KeyFormat", () => {
  it.effect("rejects RSA PKCS#8 decoded as ECDSA with InvalidKey", () =>
    Effect.gen(function*() {
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.ecdsaP256, der(rsa.privateKey, "pkcs8"))),
        "InvalidKey",
        "decodePrivate"
      )
    }))

  it.effect("rejects a point-less P-384 PKCS#8 decoded as P-256 with InvalidKey", () =>
    Effect.gen(function*() {
      const d = Result.getOrThrow(Base64Url.decode(jwk(p384.privateKey).d!))
      const pkcs8 = Uint8Array.of(
        ...bytes("304e020100301006072a8648ce3d020106052b81040022043730350201010430"),
        ...d
      )
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.ecdsaP256, pkcs8)),
        "InvalidKey",
        "decodePrivate"
      )
    }))

  it.effect("reports the imported RSA PKCS#8 modulus rather than the generation default", () =>
    Effect.gen(function*() {
      const key = yield* KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.rsaPssSha256, der(rsa.privateKey, "pkcs8"))
      assert.strictEqual(key.algorithm.modulusLength, 2048)
    }))

  it.effect("decodes and encodes SPKI and PKCS#8 for every asymmetric family", () =>
    Effect.gen(function*() {
      const cases = [
        [Signature.ecdsaP256, p256],
        [KeyAgreement.ecdhP384, p384],
        [Signature.ed25519, ed25519],
        [KeyAgreement.x25519, x25519],
        [rsaPss2048, rsa],
        [rsaOaep2048, rsa]
      ] as const
      for (const [algorithm, pair] of cases) {
        const publicKey = yield* KeyFormat.decodePublic(KeyFormat.spki, algorithm, der(pair.publicKey, "spki"))
        assert.strictEqual(publicKey.algorithm, algorithm)
        assert.deepStrictEqual(yield* KeyFormat.encode(KeyFormat.spki, publicKey), der(pair.publicKey, "spki"))

        const privateKey = yield* KeyFormat.decodePrivate(KeyFormat.pkcs8, algorithm, der(pair.privateKey, "pkcs8"))
        assert.strictEqual(privateKey.algorithm, algorithm)
        assert.deepStrictEqual(nodeJwk(yield* KeyFormat.encode(KeyFormat.pkcs8, privateKey)), jwk(pair.privateKey))
      }

      // Decoded keys hold the section 5 forms: an EC private key's PKCS#8 and
      // an Ed25519 seed.
      const ecPrivate = yield* KeyFormat.decodePrivate(
        KeyFormat.pkcs8,
        Signature.ecdsaP256,
        der(p256.privateKey, "pkcs8")
      )
      assert.deepStrictEqual(
        yield* Signature.toBytes(ecPrivate),
        yield* KeyFormat.encode(KeyFormat.pkcs8, ecPrivate)
      )
      const edPrivate = yield* KeyFormat.decodePrivate(
        KeyFormat.pkcs8,
        Signature.ed25519,
        der(ed25519.privateKey, "pkcs8")
      )
      assert.deepStrictEqual(
        yield* Signature.toBytes(edPrivate),
        Result.getOrThrow(Base64Url.decode(jwk(ed25519.privateKey).d!))
      )
    }))

  // Deno's node:crypto has no ML-DSA, so the expected encodings come from
  // RFC 9881 and from node:crypto (OpenSSL) on Node.
  it.effect("decodes and encodes ML-DSA, reducing a PKCS#8 key holding the expanded key to its seed", () =>
    Effect.gen(function*() {
      const seed = Uint8Array.from({ length: 32 }, (_, i) => i)
      const seedForm = Uint8Array.of(...bytes("3034020100300b0609608648016503040311042280"), 32, ...seed)
      const privateKey = yield* KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.mlDsa44, mlDsa44Both)
      assert.deepStrictEqual(yield* Signature.toBytes(privateKey), seed)
      assert.deepStrictEqual(yield* KeyFormat.encode(KeyFormat.pkcs8, privateKey), seedForm)
      const fromSeedForm = yield* KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.mlDsa44, seedForm)
      assert.deepStrictEqual(yield* Signature.toBytes(fromSeedForm), seed)
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.mlDsa65, seedForm)),
        "InvalidKey",
        "decodePrivate"
      )

      // SPKI holds the raw public key after a fixed prefix.
      const publicKey = yield* (yield* Signature.Signature).publicKeyOf(privateKey)
      const encoded = yield* KeyFormat.encode(KeyFormat.spki, publicKey)
      assert.strictEqual(
        NodeCrypto.createHash("sha256").update(encoded).digest("hex"),
        "837832708c5236d951581f1fddf2b79991b3424a0486d16da1ddad0fd69701be"
      )
      const decoded = yield* KeyFormat.decodePublic(KeyFormat.spki, Signature.mlDsa44, encoded)
      assert.deepStrictEqual(yield* Signature.toBytes(decoded), encoded.subarray(22))

      // A sequence holding the seed without the expanded key is neither form.
      const seedOnly = Uint8Array.of(...bytes("3036020100300b06096086480165030403110424302204"), 32, ...seed)
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.mlDsa44, seedOnly)),
        "InvalidKey",
        "decodePrivate"
      )

      // RFC 9881, appendix C.1.1.2: the expanded key alone, without the seed.
      const expandedOnly = Uint8Array.of(
        ...bytes("30820a18020100300b060960864801650304031104820a04"),
        ...mlDsa44Both.subarray(-2564)
      )
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.mlDsa44, expandedOnly)),
        "Unsupported",
        "decodePrivate"
      )
      // An expanded key of the wrong length is corrupt rather than unsupported.
      assertReason(
        yield* Effect.flip(
          KeyFormat.decodePrivate(
            KeyFormat.pkcs8,
            Signature.mlDsa44,
            bytes("3014020100300b060960864801650304031104020400")
          )
        ),
        "InvalidKey",
        "decodePrivate"
      )

      // ML-DSA keys are not read or written as JWK.
      assertReason(yield* Effect.flip(KeyFormat.encode(KeyFormat.jwk, privateKey)), "Unsupported", "encode")
      assertReason(
        yield* Effect.flip(
          KeyFormat.decodePublic(KeyFormat.jwk, Signature.mlDsa44, { kty: "AKP", alg: "ML-DSA-44", pub: "" } as never)
        ),
        "Unsupported",
        "decodePublic"
      )
    }).pipe(Effect.provide(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))))

  it.effect("rejects malformed DER and keys for another algorithm", () =>
    Effect.gen(function*() {
      const cases = [
        [KeyFormat.spki, Signature.ecdsaP256, new Uint8Array(32)],
        [KeyFormat.spki, Signature.ecdsaP256, der(p384.publicKey, "spki")],
        [KeyFormat.spki, Signature.ed25519, der(x25519.publicKey, "spki")]
      ] as const
      for (const [format, algorithm, data] of cases) {
        assertReason(yield* Effect.flip(KeyFormat.decodePublic(format, algorithm, data)), "InvalidKey", "decodePublic")
      }
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.ecdsaP256, der(p256.publicKey, "spki"))),
        "InvalidKey",
        "decodePrivate"
      )

      const cryptoKey = yield* Effect.promise(() =>
        globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])
      )
      const nonExtractable = yield* Signature.privateKeyFromCryptoKey(Signature.ecdsaP256, cryptoKey.privateKey)
      assertReason(
        yield* Effect.flip(KeyFormat.encode(KeyFormat.pkcs8, nonExtractable)),
        "NotExtractable",
        "encode"
      )

      // Formats carry their role, direction and data type.
      const wrongRole = () =>
        // @ts-expect-error
        KeyFormat.decodePublic(KeyFormat.pkcs8, Signature.ecdsaP256, new Uint8Array())
      const encodePkcs1 = () =>
        // @ts-expect-error
        KeyFormat.encode(KeyFormat.pkcs1, nonExtractable)
      const pemBytes = () =>
        // @ts-expect-error
        KeyFormat.decodePublic(KeyFormat.pem(KeyFormat.spki), Signature.ecdsaP256, new Uint8Array())
      void wrongRole
      void encodePkcs1
      void pemBytes
    }))

  it.effect("imports PKCS#1 and SEC1 private keys, checking the SEC1 curve", () =>
    Effect.gen(function*() {
      const fromPkcs1 = yield* KeyFormat.decodePrivate(KeyFormat.pkcs1, rsaPss2048, der(rsa.privateKey, "pkcs1"))
      assert.deepStrictEqual(nodeJwk(yield* KeyFormat.encode(KeyFormat.pkcs8, fromPkcs1)), jwk(rsa.privateKey))

      // node:crypto writes SEC1 with the `[0]` curve parameters and `[1]` point.
      for (const algorithm of [Signature.ecdsaP256, KeyAgreement.ecdhP256]) {
        const fromSec1 = yield* KeyFormat.decodePrivate(KeyFormat.sec1, algorithm, der(p256.privateKey, "sec1"))
        assert.deepStrictEqual(nodeJwk(yield* KeyFormat.encode(KeyFormat.pkcs8, fromSec1)), jwk(p256.privateKey))
      }
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.sec1, Signature.ecdsaP384, der(p256.privateKey, "sec1"))),
        "InvalidKey",
        "decodePrivate"
      )

      // Safari cannot import an EC private key without its public point, so
      // core refuses it everywhere.
      const d = Result.getOrThrow(Base64Url.decode(jwk(p256.privateKey).d!))
      const curve = bytes("06082a8648ce3d030107")
      const sec1 = Uint8Array.of(...bytes("3031020101"), 0x04, 0x20, ...d, 0xa0, 0x0a, ...curve)
      const pkcs8 = Uint8Array.of(
        ...bytes("3041020100301306072a8648ce3d0201"),
        ...curve,
        ...bytes("0427302502010104"),
        0x20,
        ...d
      )
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.sec1, Signature.ecdsaP256, sec1)),
        "Unsupported",
        "decodePrivate"
      )
      assertReason(
        yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.pkcs8, Signature.ecdsaP256, pkcs8)),
        "Unsupported",
        "decodePrivate"
      )
    }))

  it.effect("reads and writes strict PEM", () =>
    Effect.gen(function*() {
      const spkiPem = pem(rsa.publicKey, "spki")
      const publicKey = yield* KeyFormat.decodePublic(KeyFormat.pem(KeyFormat.spki), rsaPss2048, spkiPem)
      // One block with 64-column lines, as node:crypto writes it.
      assert.strictEqual((yield* KeyFormat.encode(KeyFormat.pem(KeyFormat.spki), publicKey)).trim(), spkiPem.trim())

      const cases = [
        [KeyFormat.pem(KeyFormat.pkcs8), pem(rsa.privateKey, "pkcs8")],
        [KeyFormat.pem(KeyFormat.pkcs1), pem(rsa.privateKey, "pkcs1")]
      ] as const
      for (const [format, data] of cases) {
        const privateKey = yield* KeyFormat.decodePrivate(format, rsaPss2048, data)
        assert.deepStrictEqual(nodeJwk(yield* KeyFormat.encode(KeyFormat.pkcs8, privateKey)), jwk(rsa.privateKey))
      }
      const fromSec1 = yield* KeyFormat.decodePrivate(
        KeyFormat.pem(KeyFormat.sec1),
        Signature.ecdsaP256,
        pem(p256.privateKey, "sec1")
      )
      assert.deepStrictEqual(nodeJwk(yield* KeyFormat.encode(KeyFormat.pkcs8, fromSec1)), jwk(p256.privateKey))

      // The label must match, and there must be exactly one block.
      for (const data of [pem(rsa.privateKey, "pkcs8"), spkiPem + spkiPem, "not a key"]) {
        assertReason(
          yield* Effect.flip(KeyFormat.decodePublic(KeyFormat.pem(KeyFormat.spki), rsaPss2048, data)),
          "InvalidKey",
          "decodePublic"
        )
      }
    }))

  it.effect("reads and writes JWK with only kty, crv and the key material", () =>
    Effect.gen(function*() {
      const cases = [[Signature.ecdsaP256, p256], [Signature.ed25519, ed25519]] as const
      for (const [algorithm, pair] of cases) {
        const publicJwk = jwk(pair.publicKey)
        const privateJwk = jwk(pair.privateKey)
        // JOSE members other than kty, crv and alg are ignored on import.
        const decorated = { ...publicJwk, use: "sig", kid: "1", key_ops: ["verify"], ext: true }
        const publicKey = yield* KeyFormat.decodePublic(KeyFormat.jwk, algorithm, decorated)
        assert.deepStrictEqual(yield* KeyFormat.encode(KeyFormat.jwk, publicKey), publicJwk)
        const privateKey = yield* KeyFormat.decodePrivate(KeyFormat.jwk, algorithm, privateJwk)
        assert.deepStrictEqual(yield* KeyFormat.encode(KeyFormat.jwk, privateKey), privateJwk)

        // `d` decides the role.
        assertReason(
          yield* Effect.flip(KeyFormat.decodePublic(KeyFormat.jwk, algorithm, privateJwk)),
          "InvalidKey",
          "decodePublic"
        )
        assertReason(
          yield* Effect.flip(KeyFormat.decodePrivate(KeyFormat.jwk, algorithm, publicJwk)),
          "InvalidKey",
          "decodePrivate"
        )
      }

      // alg, crv and kty are checked when present.
      const p256Jwk = jwk(p256.publicKey)
      assert.strictEqual(
        (yield* KeyFormat.decodePublic(KeyFormat.jwk, Signature.ecdsaP256, { ...p256Jwk, alg: "ES256" })).algorithm,
        Signature.ecdsaP256
      )
      for (const mismatch of [{ alg: "ES384" }, { crv: "P-384" }, { kty: "OKP" }]) {
        assertReason(
          yield* Effect.flip(KeyFormat.decodePublic(KeyFormat.jwk, Signature.ecdsaP256, { ...p256Jwk, ...mismatch })),
          "InvalidKey",
          "decodePublic"
        )
      }

      const secret = { kty: "oct", k: Base64Url.encode(new Uint8Array(32).fill(7)) }
      const macKey = yield* KeyFormat.decodeSecret(KeyFormat.jwk, Mac.hmacSha256, { ...secret, alg: "HS256" })
      assert.deepStrictEqual(yield* Mac.toBytes(macKey), new Uint8Array(32).fill(7))
      assert.deepStrictEqual(yield* KeyFormat.encode(KeyFormat.jwk, macKey), secret)
      assertReason(
        yield* Effect.flip(KeyFormat.decodeSecret(KeyFormat.jwk, Mac.hmacSha256, { ...secret, alg: "HS512" })),
        "InvalidKey",
        "decodeSecret"
      )
      const kek = yield* KeyFormat.decodeSecret(KeyFormat.jwk, KeyWrap.aes256Kw, secret)
      assert.deepStrictEqual(yield* KeyWrap.toBytes(kek), new Uint8Array(32).fill(7))
    }))

  it.effect("handles ChaCha JWK without subtle", () =>
    Effect.gen(function*() {
      const secret = { kty: "oct", k: Base64Url.encode(new Uint8Array(32).fill(7)) }
      for (const algorithm of [Aead.chacha20Poly1305, Aead.xchacha20Poly1305]) {
        const key = yield* KeyFormat.decodeSecret(KeyFormat.jwk, algorithm, secret)
        assert.strictEqual(key.algorithm, algorithm)
        assert.deepStrictEqual(yield* Aead.toBytes(key), new Uint8Array(32).fill(7))
        assert.deepStrictEqual(yield* KeyFormat.encode(KeyFormat.jwk, key), secret)
      }
      for (const bad of [{ ...secret, kty: "RSA" }, { kty: "oct", k: Base64Url.encode(new Uint8Array(16)) }]) {
        assertReason(
          yield* Effect.flip(KeyFormat.decodeSecret(KeyFormat.jwk, Aead.chacha20Poly1305, bad)),
          "InvalidKey",
          "decodeSecret"
        )
      }
    }).pipe(Effect.provide(unreachable)))
})
