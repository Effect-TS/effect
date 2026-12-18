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

  it("Brand entries", () => {
    type Positive = Brand.Brand<"Positive">
    expect<Positive["~effect/Brand"]>().type.toBe<{ readonly Positive: "Positive" }>()

    type BKey = { readonly B: unique symbol }
    type Mixed = Brand.Brand<"A" | BKey>
    expect<Brand.Brand.Keys<Mixed>>().type.toBe<"A" | "B">()
    expect<Mixed["~effect/Brand"]>().type.toBe<{ readonly A: "A"; readonly B: BKey["B"] }>()
    expect<Mixed["~effect/Brand"]["B"]>().type.toBe<BKey["B"]>()
    expect<Mixed["~effect/Brand"]["B"]>().type.not.toBe<symbol>()
    expect<Mixed["~effect/Brand"]>().type.not.toBe<{ readonly A: "A"; readonly B: symbol }>()

    expect<Brand.Brand<{ readonly A: unique symbol }>>().type.not.toBeAssignableTo<
      Brand.Brand<{ readonly A: unique symbol }>
    >()
    expect<Brand.Brand<{ readonly A: unique symbol }>>().type.not.toBeAssignableTo<Brand.Brand<"A">>()
  })

  it("Keys (Nominal)", () => {
    type Positive = number & Brand.Nominal<{ readonly Positive: unique symbol }>
    expect<Brand.Brand.Keys<Positive>>().type.toBe<"Positive">()

    type PositiveInt = Positive & Brand.Nominal<"Int">
    expect<Brand.Brand.Keys<PositiveInt>>().type.toBe<"Positive" | "Int">()
  })

  it("Brands (Nominal)", () => {
    type PositiveBrand = Brand.Nominal<{ readonly Positive: unique symbol }>
    type Positive = number & PositiveBrand
    expect<Brand.Brand.Brands<Positive>>().type.toBeAssignableTo<PositiveBrand>()
    expect<PositiveBrand>().type.toBeAssignableTo<Brand.Brand.Brands<Positive>>()
    expect<Brand.Brand.Brands<Positive>>().type.not.toBeAssignableTo<
      Brand.Nominal<{ readonly Positive: unique symbol }>
    >()
    expect<Brand.Brand.Unbranded<Positive>>().type.toBe<number>()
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

  it("Extends (Nominal, unique symbol)", () => {
    type IntKey = { readonly Int: unique symbol }
    type Positive = number & Brand.Nominal<{ readonly Positive: unique symbol }>

    type PositiveInt = number & Brand.Brand.Extends<Positive, IntKey>
    expect<PositiveInt>().type.toBeAssignableTo<Positive>()
    expect<PositiveInt>().type.toBeAssignableTo<number & Brand.Nominal<IntKey>>()
    expect<Positive>().type.not.toBeAssignableTo<PositiveInt>()
    expect<Brand.Brand.Keys<PositiveInt>>().type.toBe<"Positive" | "Int">()
    expect<Brand.Brand.Unbranded<PositiveInt>>().type.toBe<number>()

    type Inline = number & Brand.Brand.Extends<Positive, { readonly Int: unique symbol }>
    expect<Inline>().type.toBeAssignableTo<Positive>()
    expect<Inline>().type.not.toBeAssignableTo<PositiveInt>()
  })

  it("Nominal", () => {
    type Forged = { readonly "~effect/Brand": { readonly A: "A" } }
    expect<Forged>().type.toBeAssignableTo<Brand.Brand<"A">>()
    expect<Forged>().type.not.toBeAssignableTo<Brand.Nominal<"A">>()

    expect<Brand.Nominal<"A">>().type.toBeAssignableTo<Brand.Brand<"A">>()
    expect<Brand.Brand<"A">>().type.not.toBeAssignableTo<Brand.Nominal<"A">>()
    expect<Brand.Nominal<"A">>().type.not.toBeAssignableTo<Brand.Nominal<"B">>()
  })

  it("Nominal (unique symbol)", () => {
    type AKey = { readonly A: unique symbol }
    type A = Brand.Nominal<AKey>

    expect<A>().type.toBeAssignableTo<Brand.Brand<AKey>>()
    expect<Brand.Brand<AKey>>().type.not.toBeAssignableTo<A>()
    expect<A>().type.not.toBeAssignableTo<Brand.Nominal<{ readonly A: unique symbol }>>()
    expect<A>().type.not.toBeAssignableTo<Brand.Nominal<"A">>()
    expect<Brand.Nominal<"A">>().type.not.toBeAssignableTo<A>()
  })

  it("Nominal rejects non-symbol entries", () => {
    // @ts-expect-error: does not satisfy the constraint
    type _Invalid = Brand.Nominal<{ readonly A: "A" }>
  })

  it("rejects plain symbol entries", () => {
    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _Plain = Brand.Nominal<{ readonly A: symbol }>
    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _Mixed = Brand.Nominal<"A" | { readonly B: symbol }>
    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _Partial = Brand.Nominal<{ readonly A: unique symbol; readonly B: symbol }>

    type Positive = number & Brand.Nominal<"Positive">
    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _Extends = Brand.Brand.Extends<Positive, { readonly Int: symbol }>

    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _Brand = Brand.Brand<{ readonly A: symbol }>
    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _BrandMixed = Brand.Brand<"A" | { readonly B: symbol }>

    type Structural = number & Brand.Brand<"Positive">
    // @ts-expect-error: ERROR: Brand values must be unique symbols
    type _StructuralExtends = Brand.Brand.Extends<Structural, { readonly Int: symbol }>
  })

  it("UniqueSymbols", () => {
    type AKey = { readonly A: unique symbol }
    expect<Brand.Brand.UniqueSymbols<"A">>().type.toBe<"A">()
    expect<Brand.Brand.UniqueSymbols<AKey>>().type.toBe<{ readonly A: AKey["A"] }>()
    expect<Brand.Brand.UniqueSymbols<{ readonly A: symbol }>>().type.toBe<
      { readonly A: "ERROR: Brand values must be unique symbols" }
    >()
  })

  it("Extends (Nominal, union key)", () => {
    type BKey = { readonly B: unique symbol }
    type Positive = number & Brand.Nominal<"Positive">
    type Extended = number & Brand.Brand.Extends<Positive, "A" | BKey>
    expect<Extended>().type.toBeAssignableTo<Positive>()
    expect<Extended>().type.toBeAssignableTo<Brand.Nominal<"A" | BKey>>()
    expect<Brand.Brand.Keys<Extended>>().type.toBe<"Positive" | "A" | "B">()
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
