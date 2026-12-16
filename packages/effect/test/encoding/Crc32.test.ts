import { describe, it } from "@effect/vitest"
import { Crc32 } from "effect/encoding"
import { Assert } from "effect/testing"

describe("Crc32", () => {
  it("computes known vectors and matches across split updates", () => {
    Assert.strictEquals(Crc32.compute(new Uint8Array(0)), 0)
    Assert.strictEquals(Crc32.compute(new TextEncoder().encode("123456789")), 0xcbf43926)

    const backing = new Uint8Array(86)
    for (let i = 0; i < 85; i++) backing[i + 1] = i
    const bytes = backing.subarray(1)
    const expected = 0x63b19ba4

    Assert.strictEquals(Crc32.compute(bytes), expected)
    const split = [bytes.subarray(0, 17), new Uint8Array(0), bytes.subarray(17)].reduce(Crc32.update, 0)
    Assert.strictEquals(split, expected)
  })
})
