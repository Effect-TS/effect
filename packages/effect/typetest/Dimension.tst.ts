import { Dimension } from "effect"
import { describe, expect, it } from "tstyche"

const EUR = Dimension.make("EUR")
const seat = Dimension.make("seat")
const m = Dimension.make("m")

describe("Dimension", () => {
  it("tracks exponents through products, quotients, and powers", () => {
    expect(EUR).type.toBe<Dimension.Dimension<{ readonly EUR: 1 }>>()
    expect(Dimension.divide(EUR, seat)).type.toBe<Dimension.Dimension<{ readonly EUR: 1; readonly seat: -1 }>>()
    expect(Dimension.multiply(seat, Dimension.divide(EUR, seat))).type.toBe<Dimension.Dimension<{ readonly EUR: 1 }>>()
    expect(Dimension.multiply(EUR, Dimension.invert(EUR))).type.toBe<Dimension.Dimension<{}>>()
    expect(Dimension.pow(m, 3)).type.toBe<Dimension.Dimension<{ readonly m: 3 }>>()
    expect(Dimension.pow(Dimension.divide(m, seat), -2)).type.toBe<
      Dimension.Dimension<{ readonly m: -2; readonly seat: 2 }>
    >()
    expect(Dimension.fromExponents({ m: 2, s: -1, A: 0 })).type.toBe<
      Dimension.Dimension<{ readonly m: 2; readonly s: -1 }>
    >()
    expect(m.pipe(Dimension.multiply(m))).type.toBe<Dimension.Dimension<{ readonly m: 2 }>>()
  })

  it("widens what is known only at runtime", () => {
    expect(Dimension.parseUnsafe("m")).type.toBe<Dimension.Dimension<Dimension.Exponents>>()
    expect(Dimension.multiply(Dimension.parseUnsafe("m"), EUR)).type.toBe<Dimension.Dimension<Dimension.Exponents>>()
    expect(Dimension.pow(m, 3 as number)).type.toBe<Dimension.Dimension<Dimension.Exponents>>()
    expect(EUR).type.toBeAssignableTo<Dimension.Dimension>()
    expect(Dimension.parseUnsafe("m")).type.not.toBeAssignableTo<Dimension.Dimension<{ readonly m: 1 }>>()
  })

  it("tells dimensions apart", () => {
    expect<Dimension.IsSame<{ readonly EUR: 1 }, { readonly EUR: 1 }>>().type.toBe<true>()
    expect<Dimension.IsSame<{ readonly EUR: 1; readonly seat: -1 }, { readonly EUR: 1 }>>().type.toBe<false>()
    expect<Dimension.IsSame<{ readonly EUR: 1 }, { readonly m: 1 }>>().type.toBe<false>()
    expect<Dimension.IsSame<{}, { readonly m: 1 }>>().type.toBe<false>()
    expect<Dimension.IsSame<Dimension.Exponents, { readonly m: 1 }>>().type.toBe<false>()
  })
})
