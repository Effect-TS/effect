import { describe, it } from "@effect/vitest"
import { Effect, Ref, TxRef } from "effect"
import { Assert } from "effect/testing"

describe("TxRef", () => {
  it.effect("isTxRef accepts a TxRef and rejects a Ref", () =>
    Effect.gen(function*() {
      Assert.isTrue(TxRef.isTxRef(yield* TxRef.make(0)))
      Assert.isFalse(TxRef.isTxRef(yield* Ref.make(0)))
    }))
})
