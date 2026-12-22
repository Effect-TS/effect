import * as Kdf from "effect/crypto/Kdf"
import * as Password from "effect/crypto/Password"
import * as Redacted from "effect/Redacted"
import { describe, expect, it } from "tstyche"

describe("Kdf", () => {
  it("limits peppers to Argon2id, outside Password", () => {
    const pepper = Redacted.make(new Uint8Array(32))
    expect(Kdf.withPepper).type.not.toBeCallableWith(Kdf.pbkdf2Sha256, pepper)
    expect(Password.layer).type.not.toBeCallableWith({ algorithm: Kdf.withPepper(Kdf.argon2id(), pepper) })
  })
})
