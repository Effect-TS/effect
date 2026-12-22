import { assert, describe, it } from "@effect/vitest"
import { Crc32c } from "effect/encoding"

describe("Crc32c", () => {
  it("computes known vectors and matches across split updates", () => {
    assert.strictEqual(Crc32c.compute(new Uint8Array(0)), 0)
    assert.strictEqual(Crc32c.compute(new TextEncoder().encode("123456789")), 0xe3069283)

    const backing = new Uint8Array(86)
    for (let i = 0; i < 85; i++) backing[i + 1] = i
    const bytes = backing.subarray(1)
    const expected = 0xa6830eb0

    assert.strictEqual(Crc32c.compute(bytes), expected)
    const split = [bytes.subarray(0, 17), new Uint8Array(0), bytes.subarray(17)].reduce(Crc32c.update, 0)
    assert.strictEqual(split, expected)
  })
})
