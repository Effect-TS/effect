import { describe, it } from "@effect/vitest"
import { Equivalence, pipe } from "effect"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "./utils/structFields.ts"

describe("Equivalence", () => {
  it("String", () => {
    Assert.isTrue(Equivalence.String("a", "a"))
    Assert.isFalse(Equivalence.String("a", "b"))
  })

  it("Number", () => {
    Assert.isTrue(Equivalence.Number(1, 1))
    Assert.isFalse(Equivalence.Number(1, 2))
    Assert.isTrue(Equivalence.Number(NaN, NaN))
    Assert.isFalse(Equivalence.Number(NaN, 1))
    Assert.isFalse(Equivalence.Number(1, NaN))
    Assert.isTrue(Equivalence.Number(0, -0))
  })

  it("Boolean", () => {
    Assert.isTrue(Equivalence.Boolean(true, true))
    Assert.isTrue(Equivalence.Boolean(false, false))
    Assert.isFalse(Equivalence.Boolean(true, false))
    Assert.isFalse(Equivalence.Boolean(false, true))
  })

  it("BigInt", () => {
    Assert.isTrue(Equivalence.BigInt(1n, 1n))
    Assert.isFalse(Equivalence.BigInt(1n, 2n))
  })

  it("mapInput", () => {
    interface Person {
      readonly name: string
      readonly age: number
    }
    const eqPerson = pipe(Equivalence.strictEqual<string>(), Equivalence.mapInput((p: Person) => p.name))
    Assert.isTrue(eqPerson({ name: "a", age: 1 }, { name: "a", age: 2 }))
    Assert.isTrue(eqPerson({ name: "a", age: 1 }, { name: "a", age: 1 }))
    Assert.isFalse(eqPerson({ name: "a", age: 1 }, { name: "b", age: 1 }))
    Assert.isFalse(eqPerson({ name: "a", age: 1 }, { name: "b", age: 2 }))
  })

  it("combine", () => {
    type T = readonly [string, number, boolean]
    const E0: Equivalence.Equivalence<T> = Equivalence.mapInput((x: T) => x[0])(Equivalence.strictEqual<string>())
    const E1: Equivalence.Equivalence<T> = Equivalence.mapInput((x: T) => x[1])(Equivalence.strictEqual<number>())
    const eqE0E1 = Equivalence.combine(E0, E1)
    Assert.isTrue(eqE0E1(["a", 1, true], ["a", 1, true]))
    Assert.isTrue(eqE0E1(["a", 1, true], ["a", 1, false]))
    Assert.isFalse(eqE0E1(["a", 1, true], ["b", 1, true]))
    Assert.isFalse(eqE0E1(["a", 1, true], ["a", 2, false]))
  })

  it("combineAll", () => {
    type T = readonly [string, number, boolean]
    const E0: Equivalence.Equivalence<T> = Equivalence.mapInput((x: T) => x[0])(Equivalence.strictEqual<string>())
    const E1: Equivalence.Equivalence<T> = Equivalence.mapInput((x: T) => x[1])(Equivalence.strictEqual<number>())
    const E2: Equivalence.Equivalence<T> = Equivalence.mapInput((x: T) => x[2])(Equivalence.strictEqual<boolean>())
    const eqE0E1E2 = Equivalence.combineAll([E0, E1, E2])
    Assert.isTrue(eqE0E1E2(["a", 1, true], ["a", 1, true]))
    Assert.isFalse(eqE0E1E2(["a", 1, true], ["b", 1, true]))
    Assert.isFalse(eqE0E1E2(["a", 1, true], ["a", 2, true]))
    Assert.isFalse(eqE0E1E2(["a", 1, true], ["a", 1, false]))
  })

  it("combineAll reuses finite criteria across comparisons", () => {
    const eq = Equivalence.combineAll([Equivalence.Number].values())
    Assert.isFalse(eq(1, 2))
    Assert.isFalse(eq(1, 2))
  })

  it("Tuple", () => {
    const eq = Equivalence.Tuple([Equivalence.strictEqual<string>(), Equivalence.strictEqual<number>()])

    Assert.isTrue(eq(["a", 1], ["a", 1]))
    Assert.isFalse(eq(["a", 1], ["c", 1]))
    Assert.isFalse(eq(["a", 1], ["a", 2]))
  })

  it("Array", () => {
    const eq = Equivalence.Array(Equivalence.strictEqual<number>())

    Assert.isTrue(eq([], []))
    Assert.isTrue(eq([1, 2, 3], [1, 2, 3]))
    Assert.isFalse(eq([1, 2, 3], [1, 2, 4]))
    Assert.isFalse(eq([1, 2, 3], [1, 2]))
  })

  describe("Struct", () => {
    it("string keys", () => {
      const eq = Equivalence.Struct({
        a: Equivalence.strictEqual<string>(),
        b: Equivalence.strictEqual<number>()
      })

      Assert.isTrue(eq({ a: "a", b: 1 }, { a: "a", b: 1 }))
      Assert.isFalse(eq({ a: "a", b: 1 }, { a: "c", b: 1 }))
      Assert.isFalse(eq({ a: "a", b: 1 }, { a: "a", b: 2 }))
    })

    it("symbol keys", () => {
      const a = Symbol.for("a")
      const b = Symbol.for("b")
      const eq = Equivalence.Struct({
        [a]: Equivalence.strictEqual<string>(),
        [b]: Equivalence.strictEqual<number>()
      })

      Assert.isTrue(eq({ [a]: "a", [b]: 1 }, { [a]: "a", [b]: 1 }))
      Assert.isFalse(eq({ [a]: "a", [b]: 1 }, { [a]: "c", [b]: 1 }))
      Assert.isFalse(eq({ [a]: "a", [b]: 1 }, { [a]: "a", [b]: 2 }))
    })

    it("discovers enumerable own fields and reads non-enumerable input fields", () => {
      const b = Symbol.for("b")
      const eq = Equivalence.Struct(withIgnoredProperties({
        a: Equivalence.strictEqual<string>(),
        [b]: Equivalence.strictEqual<number>()
      }))
      const input = Object.defineProperties({ a: "a", [b]: 1 }, {
        a: { enumerable: false },
        [b]: { enumerable: false }
      })

      Assert.isTrue(eq(input, { a: "a", [b]: 1 }))
      Assert.isFalse(eq(input, { a: "c", [b]: 1 }))
      Assert.isFalse(eq(input, { a: "a", [b]: 2 }))
    })
  })

  describe("Record", () => {
    it("string keys", () => {
      const eq = Equivalence.Record(Equivalence.strictEqual<number>())

      Assert.isTrue(eq({ a: 1, b: 2 }, { a: 1, b: 2 }))
      Assert.isFalse(eq({ a: 1, b: 2 }, { a: 1, b: 3 }))
      Assert.isFalse(eq({ a: 1, b: 2 }, { a: 1 }))
      Assert.isFalse(eq({ a: 1 }, { a: 1, b: 2 }))
    })

    it("symbol keys", () => {
      const a = Symbol.for("a")
      const b = Symbol.for("b")
      const eq = Equivalence.Record(Equivalence.strictEqual<number>())

      Assert.isTrue(eq({ [a]: 1, [b]: 2 }, { [a]: 1, [b]: 2 }))
      Assert.isFalse(eq({ [a]: 1, [b]: 2 }, { [a]: 1, [b]: 3 }))
      Assert.isFalse(eq({ [a]: 1, [b]: 2 }, { [a]: 1 }))
      Assert.isFalse(eq({ [a]: 1 }, { [a]: 1, [b]: 2 }))
    })

    it("compares only enumerable own string and symbol entries", () => {
      const b = Symbol.for("b")
      const eq = Equivalence.Record(Equivalence.strictEqual<number>())
      const input = withIgnoredProperties({ a: 1, [b]: 2 })

      Assert.isTrue(eq(input, { a: 1, [b]: 2 }))
      Assert.isTrue(eq({ a: 1, [b]: 2 }, input))
      Assert.isTrue(eq(withIgnoredProperties({}), {}))
      Assert.isFalse(eq(input, { a: 1, [b]: 3 }))
      Assert.isFalse(eq(input, { a: 1 }))
      Assert.isFalse(eq({ a: 1 }, input))
    })

    it("requires the same enumerable keys on both sides", () => {
      const eq = Equivalence.Record(Equivalence.Number)
      for (const key of ["a", Symbol("a")]) {
        const left = { [key]: 1 }
        const right = Object.defineProperty({ b: 1 }, key, { value: 1, enumerable: false })

        Assert.isFalse(eq(left, right))
        Assert.isFalse(eq(right, left))
      }
    })
  })

  it("Date", () => {
    const d1 = new Date("2020-01-01T00:00:00.000Z")
    const d2 = new Date("2020-01-01T00:00:00.000Z")
    const d3 = new Date("2021-01-01T00:00:00.000Z")

    Assert.isTrue(Equivalence.Date(d1, d2))
    Assert.isFalse(Equivalence.Date(d1, d3))
    Assert.isTrue(Equivalence.Date(d1, d1))

    const invalid1 = new Date("foo")
    const invalid2 = new Date("bar")

    Assert.isTrue(Equivalence.Date(invalid1, invalid2))
    Assert.isFalse(Equivalence.Date(invalid1, d1))
    Assert.isFalse(Equivalence.Date(d1, invalid2))
  })
})
