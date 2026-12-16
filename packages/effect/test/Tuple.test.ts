import { Equivalence, Number, pipe, Schema, String, Tuple } from "effect"
import { Assert, TestSchema } from "effect/testing"
import { describe, it } from "vitest"

const tuple = ["a", 2, true] as [string, number, boolean]

describe("Tuple", () => {
  it("make creates a tuple from ordered values", () => {
    Assert.equals(Tuple.make("a", 2, true), ["a", 2, true])
  })

  it("get", () => {
    Assert.strictEquals(pipe(tuple, Tuple.get(0)), "a")
    Assert.strictEquals(pipe(tuple, Tuple.get(1)), 2)

    Assert.strictEquals(Tuple.get(tuple, 0), "a")
    Assert.strictEquals(Tuple.get(tuple, 1), 2)
  })

  it("pick", () => {
    Assert.equals(pipe(tuple, Tuple.pick([0, 2])), ["a", true])
    Assert.equals(Tuple.pick(tuple, [0, 2]), ["a", true])
  })

  it("omit", () => {
    Assert.equals(pipe(tuple, Tuple.omit([1])), ["a", true])
    Assert.equals(Tuple.omit(tuple, [1]), ["a", true])
  })

  it("evolve", () => {
    Assert.equals(
      pipe(
        tuple,
        Tuple.evolve([
          (s) => s.length,
          undefined,
          (b) => `b: ${b}`
        ])
      ),
      [1, 2, "b: true"]
    )
    Assert.equals(
      Tuple.evolve(
        tuple,
        [
          (s) => s.length,
          undefined,
          (b) => `b: ${b}`
        ] as const
      ),
      [1, 2, "b: true"]
    )
  })

  describe("renameIndices", () => {
    it("partial index mapping", () => {
      Assert.equals(pipe(tuple, Tuple.renameIndices(["1", "0"])), [2, "a", true])
      Assert.equals(Tuple.renameIndices(tuple, ["1", "0"]), [2, "a", true])
    })

    it("full index mapping", () => {
      Assert.equals(pipe(tuple, Tuple.renameIndices(["2", "1", "0"])), [true, 2, "a"])
      Assert.equals(Tuple.renameIndices(tuple, ["2", "1", "0"]), [true, 2, "a"])
    })
  })

  it("map transforms every schema element with a lambda", () => {
    const tuple = [Schema.String, Schema.Number, Schema.Boolean] as const
    TestSchema.Asserts.ast.elements.equals(pipe(tuple, Tuple.map(Schema.NullOr)), [
      Schema.NullOr(Schema.String),
      Schema.NullOr(Schema.Number),
      Schema.NullOr(Schema.Boolean)
    ])
    TestSchema.Asserts.ast.elements.equals(Tuple.map(tuple, Schema.NullOr), [
      Schema.NullOr(Schema.String),
      Schema.NullOr(Schema.Number),
      Schema.NullOr(Schema.Boolean)
    ])
  })

  it("mapPick transforms only the selected schema elements", () => {
    const tuple = [Schema.String, Schema.Number, Schema.Boolean] as const
    TestSchema.Asserts.ast.elements.equals(pipe(tuple, Tuple.mapPick([0, 2], Schema.NullOr)), [
      Schema.NullOr(Schema.String),
      Schema.Number,
      Schema.NullOr(Schema.Boolean)
    ])
    TestSchema.Asserts.ast.elements.equals(Tuple.mapPick(tuple, [0, 2], Schema.NullOr), [
      Schema.NullOr(Schema.String),
      Schema.Number,
      Schema.NullOr(Schema.Boolean)
    ])
  })

  it("mapOmit transforms every schema element except the omitted indices", () => {
    const tuple = [Schema.String, Schema.Number, Schema.Boolean] as const
    TestSchema.Asserts.ast.elements.equals(pipe(tuple, Tuple.mapOmit([1], Schema.NullOr)), [
      Schema.NullOr(Schema.String),
      Schema.Number,
      Schema.NullOr(Schema.Boolean)
    ])
    TestSchema.Asserts.ast.elements.equals(Tuple.mapOmit(tuple, [1], Schema.NullOr), [
      Schema.NullOr(Schema.String),
      Schema.Number,
      Schema.NullOr(Schema.Boolean)
    ])
  })

  it("makeCombiner combines tuple positions independently", () => {
    const C = Tuple.makeCombiner([
      Number.ReducerSum,
      String.ReducerConcat
    ])

    Assert.equals(C.combine([1, "a"], [2, "b"]), [3, "ab"])
  })

  it("makeReducer derives a tuple-shaped initial value and combines position-wise", () => {
    const R = Tuple.makeReducer([
      Number.ReducerSum,
      String.ReducerConcat
    ])

    Assert.equals(R.initialValue, [0, ""])
  })

  it("appendElement appends a single element in both data-first and data-last forms", () => {
    Assert.equals(pipe(Tuple.make(1, 2), Tuple.appendElement("end")), [1, 2, "end"])
    Assert.equals(Tuple.appendElement(Tuple.make(1, 2), "end"), [1, 2, "end"])
  })

  it("appendElements concatenates a tuple in both data-first and data-last forms", () => {
    Assert.equals(pipe(Tuple.make(1, 2), Tuple.appendElements(["a", "b"] as const)), [1, 2, "a", "b"])
    Assert.equals(Tuple.appendElements(Tuple.make(1, 2), ["a", "b"] as const), [1, 2, "a", "b"])
  })

  it("makeEquivalence compares tuple positions independently", () => {
    const eq = Tuple.makeEquivalence([
      Equivalence.strictEqual<string>(),
      Equivalence.strictEqual<number>()
    ])

    Assert.isTrue(eq(["Alice", 30], ["Alice", 30]))
    Assert.isFalse(eq(["Alice", 30], ["Bob", 30]))
    Assert.isFalse(eq(["Alice", 30], ["Alice", 31]))
  })

  it("makeOrder orders tuple positions lexicographically", () => {
    const ord = Tuple.makeOrder([String.Order, Number.Order])

    Assert.strictEquals(ord(["Alice", 30], ["Bob", 25]), -1)
    Assert.strictEquals(ord(["Alice", 30], ["Alice", 30]), 0)
    Assert.strictEquals(ord(["Bob", 25], ["Alice", 30]), 1)
    Assert.strictEquals(ord(["Alice", 30], ["Alice", 25]), 1)
  })
})
