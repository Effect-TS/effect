import { describe, it } from "@effect/vitest"
import * as CryptoError from "effect/crypto/CryptoError"
import { Assert } from "effect/testing"

describe("CryptoError", () => {
  it("prefixes the reason message with the module and method and copies the reason's cause", () => {
    const cause = new Error("DataError from fixture")
    const error = new CryptoError.CryptoError({
      module: "Mac",
      method: "key",
      reason: new CryptoError.InvalidKey({ description: "HMAC keys must not be empty", cause })
    })
    Assert.strictEquals(error.module, "Mac")
    Assert.strictEquals(error.method, "key")
    Assert.strictEquals(error.message, "Mac.key: HMAC keys must not be empty")
    Assert.strictEquals(error.cause, cause)
  })

  it("carries no detail for a failed decryption", () => {
    const reason = new CryptoError.DecryptionFailed()
    const error = new CryptoError.CryptoError({ module: "Aead", method: "decrypt", reason })
    Assert.strictEquals(error.message, `Aead.decrypt: ${reason.message}`)
    Assert.isUndefined(error.cause)
    Assert.isUndefined(reason.cause)
  })

  it("recognizes the error and each of its reasons", () => {
    const reasons: ReadonlyArray<CryptoError.CryptoErrorReason> = [
      new CryptoError.InvalidArgument({ description: "nonce must be 12 bytes" }),
      new CryptoError.InvalidKey({ description: "key must be 32 bytes" }),
      new CryptoError.DecryptionFailed(),
      new CryptoError.Unsupported({ description: "Kdf.layerWebCrypto does not provide argon2id" }),
      new CryptoError.NotExtractable({ description: "the CryptoKey is not extractable" })
    ]
    for (const reason of reasons) {
      const error = new CryptoError.CryptoError({ module: "Aead", method: "encrypt", reason })
      Assert.isTrue(CryptoError.isCryptoError(error))
      Assert.isFalse(CryptoError.isCryptoErrorReason(error))
      Assert.isTrue(CryptoError.isCryptoErrorReason(reason))
      Assert.isFalse(CryptoError.isCryptoError(reason))
    }
    Assert.isFalse(CryptoError.isCryptoError(new Error("Aead.encrypt: failed")))
    Assert.isFalse(CryptoError.isCryptoErrorReason(new Error("failed")))
  })
})
