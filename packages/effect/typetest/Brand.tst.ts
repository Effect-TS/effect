import { Brand, Schema } from "effect"
import { describe, expect, it } from "tstyche"

describe("Brand", () => {
  it("FromConstructor", () => {
    type Positive = number & Brand.Brand<"Positive">
    const Positive = Brand.check<Positive>(Schema.isGreaterThan(0))
    expect<Brand.Brand.FromConstructor<typeof Positive>>().type.toBe<Positive>()
  })

  it("Unbranded", () => {
    type Positive = number & Brand.Brand<"Positive">
    expect<Brand.Brand.Unbranded<Positive>>().type.toBe<number>()

    type PositiveInt = number & Brand.Brand<"Int"> & Brand.Brand<"Positive">
    expect<Brand.Brand.Unbranded<PositiveInt>>().type.toBe<number>()
  })

  it("Keys", () => {
    type Positive = number & Brand.Brand<"Positive">
    expect<Brand.Brand.Keys<Positive>>().type.toBe<"Positive">()

    type PositiveInt = number & Brand.Brand<"Int"> & Brand.Brand<"Positive">
    expect<Brand.Brand.Keys<PositiveInt>>().type.toBe<"Int" | "Positive">()
  })

  it("Brands", () => {
    type Positive = number & Brand.Brand<"Positive">
    expect<Brand.Brand.Brands<Positive>>().type.toBe<Brand.Brand<"Positive">>()

    type PositiveInt = number & Brand.Brand<"Int"> & Brand.Brand<"Positive">
    expect<Brand.Brand.Brands<PositiveInt>>().type.toBe<Brand.Brand<"Positive"> & Brand.Brand<"Int">>()
  })

  it("Extends", () => {
    type Positive = number & Brand.Brand<"Positive">
    expect<Brand.Brand.Extends<Positive, "Int">>().type.toBe<Brand.Brand<"Positive"> & Brand.Brand<"Int">>()

    type PositiveInt = number & Brand.Brand.Extends<Positive, "Int">
    expect<PositiveInt>().type.toBeAssignableTo<Positive>()
    expect<PositiveInt>().type.toBeAssignableTo<number & Brand.Brand<"Int">>()
    expect<Positive>().type.not.toBeAssignableTo<PositiveInt>()
    expect<Brand.Brand.Keys<PositiveInt>>().type.toBe<"Positive" | "Int">()
    expect<Brand.Brand.Unbranded<PositiveInt>>().type.toBe<number>()
  })

  it("Extends (Nominal)", () => {
    type Positive = number & Brand.Nominal<"Positive">
    expect<Brand.Brand.Extends<Positive, "Int">>().type.toBe<Brand.Nominal<"Positive"> & Brand.Nominal<"Int">>()

    type PositiveInt = number & Brand.Brand.Extends<Positive, "Int">
    expect<PositiveInt>().type.toBeAssignableTo<Positive>()
    expect<PositiveInt>().type.toBeAssignableTo<number & Brand.Nominal<"Int">>()
    expect<Positive>().type.not.toBeAssignableTo<PositiveInt>()
    expect<Brand.Brand.Keys<PositiveInt>>().type.toBe<"Positive" | "Int">()
    expect<Brand.Brand.Unbranded<PositiveInt>>().type.toBe<number>()
  })

  it("Nominal", () => {
    type Forged = { readonly "~effect/Brand": { readonly A: "A" } }
    expect<Forged>().type.toBeAssignableTo<Brand.Brand<"A">>()
    expect<Forged>().type.not.toBeAssignableTo<Brand.Nominal<"A">>()

    expect<Brand.Nominal<"A">>().type.toBeAssignableTo<Brand.Brand<"A">>()
    expect<Brand.Brand<"A">>().type.not.toBeAssignableTo<Brand.Nominal<"A">>()
    expect<Brand.Nominal<"A">>().type.not.toBeAssignableTo<Brand.Nominal<"B">>()
  })

  it("EnsureCommonBase", () => {
    type Int = number & Brand.Brand<"Int">
    const Int = Brand.check<Int>(Schema.isInt())

    type Positive = number & Brand.Brand<"Positive">
    const Positive = Brand.check<Positive>(Schema.isGreaterThan(0))

    expect<Brand.Brand.EnsureCommonBase<[typeof Positive, typeof Int]>>().type.toBe<[typeof Positive, typeof Int]>()

    type MyString = string & Brand.Brand<"MyString">
    const MyString = Brand.nominal<MyString>()

    expect<Brand.Brand.EnsureCommonBase<[typeof MyString, typeof Int]>>().type.toBe<
      [typeof MyString, "ERROR: All brands should have the same base type"]
    >()
  })
})
