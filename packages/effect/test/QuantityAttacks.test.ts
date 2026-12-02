import { describe, it } from "@effect/vitest"
import { assertTrue } from "@effect/vitest/utils"
import { Dimension, Quantity, Result, Schema } from "effect"

const V = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {}, "1": { "%": -2 } })
const fast = <A>(label: string, f: () => A): A => {
  const start = performance.now()
  const result = f()
  const elapsed = performance.now() - start
  assertTrue(elapsed < 200, `${label}: ${elapsed.toFixed(0)} ms`)
  return result
}
const refused = (input: string) => {
  const result = fast(input, () => Quantity.parse(input, V))
  assertTrue(Result.isFailure(result), `${input} was read`)
  assertTrue(/power of ten|safe integer/.test(result.failure.message), result.failure.message)
}

describe("Quantity under attack", () => {
  it("refuses units whose power of ten is out of bounds, however it is built", () => {
    refused("1 %^99999999")
    refused("1 k€^99999999·€^-99999999")
    refused("1 k€^4000000000000000·€^-4000000000000000")
    refused("1 m/%^600")
    assertTrue(Result.isFailure(Quantity.parseUnit("%^501", V)))
    assertTrue(Result.isSuccess(Quantity.parse("1 %^500", V)))
    assertTrue(Result.isSuccess(Quantity.parse("1 k€^2·€^-2", V)))
  })

  it("reads what a profile allows past the default bounds", () => {
    const wide = Quantity.profile(V, { read: { maximumExponent: 100_000 } })
    assertTrue(Result.isSuccess(Quantity.parse("1 %^50000", wide)))
  })

  it("decodes only bounded quantities from JSON", () => {
    const decode = Schema.decodeUnknownResult(Schema.toCodecJson(Schema.Quantity))
    const fails = (input: unknown) => assertTrue(Result.isFailure(fast(JSON.stringify(input), () => decode(input))))
    fails({ amount: "1", dimension: "m", scale: 999999999 })
    fails({ amount: "1", dimension: "m", scale: -1001 })
    fails({ amount: "9".repeat(1001), dimension: "m", scale: 0 })
    fails({ amount: "1e-1001", dimension: "m", scale: 0 })
    assertTrue(Result.isSuccess(decode({ amount: "12.5", dimension: "m", scale: 3 })))
    assertTrue(Result.isSuccess(decode({ amount: "9".repeat(1000), dimension: "m", scale: -1000 })))
  })

  it("keeps the worst bounded operations fast", () => {
    const eur = (text: string) =>
      Result.getOrThrow(Quantity.refine(Quantity.parseUnsafe(text, V), Dimension.make("EUR")))
    const big = eur("1e1000 €")
    const small = eur("1e-1000 k€")
    fast("sum of extremes", () => Quantity.sum(big, small))
    fast("compare extremes", () => Quantity.isLessThan(small, big))
    fast("format extremes", () => Quantity.formatWith(Quantity.sum(big, small), V))
    const digits = eur("9".repeat(990) + " €")
    fast("exact ratio of long amounts", () => Quantity.ratio(digits, eur("7".repeat(989) + "3 €")))
  })
})
