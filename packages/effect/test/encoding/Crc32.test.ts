import { assert, describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { Crc32 } from "effect/encoding"

const makeOffsetBytes = (length: number): Uint8Array => {
  const backing = new Uint8Array(length + 1)
  for (let i = 0; i < length; i++) backing[i + 1] = i
  return backing.subarray(1)
}

describe("Crc32", () => {
  it("computes IEEE CRC-32 for known vectors", () => {
    assert.strictEqual(Crc32.compute(new Uint8Array(0)), 0)
    assert.strictEqual(Crc32.compute(new TextEncoder().encode("123456789")), 0xcbf43926)
    assert.strictEqual(Crc32.compute(makeOffsetBytes(32)), 0x91267e8a)
    assert.strictEqual(Crc32.compute(makeOffsetBytes(85)), 0x63b19ba4)
  })

  it.effect("matches one-shot computation across incremental updates", () =>
    Effect.gen(function*() {
      const bytes = makeOffsetBytes(85)
      const streamed = yield* Stream.make(
        bytes.subarray(0, 17),
        new Uint8Array(0),
        bytes.subarray(17)
      ).pipe(Stream.runFold(() => 0, Crc32.update))

      assert.strictEqual(streamed, 0x63b19ba4)
      assert.strictEqual(streamed, Crc32.compute(bytes))
      assert.strictEqual(Crc32.update(streamed, new Uint8Array(0)), streamed)
    }))
})
