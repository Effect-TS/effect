import { describe, it } from "@effect/vitest"
import { MutableHashSet } from "effect"
import { Assert } from "effect/testing"

describe("MutableHashSet", () => {
  it("isMutableHashSet distinguishes Effect mutable hash sets from native sets", () => {
    Assert.isTrue(MutableHashSet.isMutableHashSet(MutableHashSet.make("a", "b")))
    Assert.isFalse(MutableHashSet.isMutableHashSet(new Set(["a", "b"])))
  })
})
