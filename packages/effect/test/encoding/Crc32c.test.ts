import { assert, describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import { Crc32c } from "effect/encoding"

const makeOffsetBytes = (length: number): Uint8Array => {
  const backing = new Uint8Array(length + 1)
  for (let i = 0; i < length; i++) backing[i + 1] = i
  return backing.subarray(1)
}

describe("Crc32c", () => {
  it("computes Castagnoli CRC-32C for known vectors", () => {
    assert.strictEqual(Crc32c.compute(new Uint8Array(0)), 0)
    assert.strictEqual(Crc32c.compute(new TextEncoder().encode("123456789")), 0xe3069283)
    assert.strictEqual(Crc32c.compute(makeOffsetBytes(32)), 0x46dd794e)
    assert.strictEqual(Crc32c.compute(makeOffsetBytes(85)), 0xa6830eb0)
  })

  it.effect("matches one-shot computation across incremental updates", () =>
    Effect.gen(function*() {
      const bytes = makeOffsetBytes(85)
      const streamed = yield* Stream.make(
        bytes.subarray(0, 17),
        new Uint8Array(0),
        bytes.subarray(17)
      ).pipe(Stream.runFold(() => 0, Crc32c.update))

      assert.strictEqual(streamed, 0xa6830eb0)
      assert.strictEqual(streamed, Crc32c.compute(bytes))
      assert.strictEqual(Crc32c.update(streamed, new Uint8Array(0)), streamed)
    }))
})
