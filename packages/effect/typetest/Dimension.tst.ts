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

describe("Dimension: no undesirable state", () => {
  const runtime: string = "m"
  const n: number = 2

  it("names base dimensions validly", () => {
    expect(Dimension.make).type.not.toBeCallableWith("a b")
    expect(Dimension.make).type.not.toBeCallableWith("m²")
    expect(Dimension.make).type.not.toBeCallableWith("")
    expect(Dimension.make).type.not.toBeCallableWith("1")
    expect(Dimension.make).type.not.toBeCallableWith(runtime)
    if (Dimension.isValidName(runtime)) {
      expect(Dimension.make(runtime)).type.toBe<Dimension.Dimension<Dimension.Exponents>>()
    }
  })

  it("raises to integer powers only", () => {
    expect(Dimension.pow).type.not.toBeCallableWith(Dimension.make("m"), n)
    expect(Dimension.pow).type.not.toBeCallableWith(Dimension.make("m"), 0.5)
    expect(Dimension.fromExponents).type.not.toBeCallableWith({ m: 0.5 })
    expect(Dimension.fromExponents).type.not.toBeCallableWith({ "a b": 1 })
    expect(Dimension.fromExponents({ m: 2, s: -1 })).type.toBe<Dimension.Dimension<{ readonly m: 2; readonly s: -1 }>>()
  })
})

describe("Dimension: review of the literal checks", () => {
  it("a valid entry hides no invalid one, and no entry is valid", () => {
    expect(Dimension.fromExponents).type.not.toBeCallableWith({ m: 1, "a b": 1 })
    expect(Dimension.fromExponents).type.not.toBeCallableWith({ m: 1, s: 0.5 })
    expect(Dimension.fromExponents).type.toBeCallableWith({})
    expect(Dimension.pow).type.not.toBeCallableWith(Dimension.make("m"), 9007199254740992)
  })
})
