import * as Digest from "effect/crypto/Digest"
import { describe, expect, it } from "tstyche"

describe("Digest", () => {
  it("limits synchronous hashing to algorithms with a TypeScript implementation", () => {
    expect(Digest.makeHasher).type.not.toBeCallableWith(Digest.sha256)
    expect(Digest.digestSync).type.not.toBeCallableWith(Digest.sha256, new Uint8Array())
  })
})
