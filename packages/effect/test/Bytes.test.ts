import { describe, it } from "@effect/vitest"
import { Bytes } from "effect"
import { Assert } from "effect/testing"

const b = (...bytes: Array<number>) => new Uint8Array(bytes)

describe("Bytes", () => {
  it("concat", () => {
    Assert.equals(Bytes.concat([]), b())
    Assert.equals(Bytes.concat([b(1, 2, 3, 4).subarray(1, 3), b(), b(5)]), b(2, 3, 5))

    const single = b(1, 2)
    const copy = Bytes.concat([single])
    single[0] = 9
    Assert.equals(copy, b(1, 2))
  })

  it("Equivalence", () => {
    Assert.isTrue(Bytes.Equivalence(b(1, 2), b(1, 2)))
    Assert.isFalse(Bytes.Equivalence(b(1, 2), b(1, 3)))
    Assert.isFalse(Bytes.Equivalence(b(1, 2), b(1)))
  })

  it("Order", () => {
    Assert.strictEquals(Bytes.Order(b(1, 2), b(1, 2)), 0)
    Assert.strictEquals(Bytes.Order(b(1, 2), b(1, 3)), -1)
    Assert.strictEquals(Bytes.Order(b(2), b(1, 9)), 1)
    Assert.strictEquals(Bytes.Order(b(1), b(1, 0)), -1)
    Assert.strictEquals(Bytes.Order(b(0xff), b(0x00)), 1)
  })
})
