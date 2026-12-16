import { describe, it } from "@effect/vitest"
import { Equivalence, Number, pipe, Schema, String, String as Str, Struct, UndefinedOr } from "effect"
import { Assert, TestSchema } from "effect/testing"
import { withIgnoredProperties } from "./utils/structFields.ts"

const equals = TestSchema.Asserts.ast.fields.equals

describe("Struct", () => {
  it("get", () => {
    Assert.strictEquals(pipe({ a: "a", b: 1 }, Struct.get("a")), "a")
    Assert.strictEquals(pipe({ a: "a", b: 1 }, Struct.get("b")), 1)

    Assert.strictEquals(Struct.get({ a: "a", b: 1 }, "a"), "a")
    Assert.strictEquals(Struct.get({ a: "a", b: 1 }, "b"), 1)
  })

  it("keys", () => {
    const aSym = Symbol.for("a")
    Assert.equals(pipe({ a: 1, b: 2, [aSym]: 3 }, Struct.keys), ["a", "b"])
    Assert.equals(Struct.keys({ a: 1, b: 2, [aSym]: 3 }), ["a", "b"])
  })

  describe("pick", () => {
    it("defined properties", () => {
      const s: { a: string; b: number; c: boolean } = { a: "a", b: 1, c: true }
      Assert.equals(pipe(s, Struct.pick(["a", "b"])), { a: "a", b: 1 })
      Assert.equals(Struct.pick(s, ["a", "b"]), { a: "a", b: 1 })
    })

    it("omitted properties", () => {
      const s: { a?: string; b?: number; c?: boolean } = { b: 1, c: true }
      Assert.equals(pipe(s, Struct.pick(["a", "b"])), { b: 1 })
      Assert.equals(Struct.pick(s, ["a", "b"]), { b: 1 })
    })

    it("numeric properties", () => {
      const s: { 1: string; 2: number } = { 1: "a", 2: 1 }
      Assert.equals(pipe(s, Struct.pick([1])), { 1: "a" })
      Assert.equals(Struct.pick(s, [1]), { 1: "a" })
    })
  })

  describe("omit", () => {
    it("defined properties", () => {
      const s: { a: string; b: number; c: boolean } = { a: "a", b: 1, c: true }
      Assert.equals(pipe(s, Struct.omit(["c"])), { a: "a", b: 1 })
      Assert.equals(Struct.omit(s, ["c"]), { a: "a", b: 1 })
    })

    it("omitted properties", () => {
      const s: { a?: string; b?: number; c?: boolean } = { b: 1, c: true }
      Assert.equals(pipe(s, Struct.omit(["c"])), { b: 1 })
      Assert.equals(Struct.omit(s, ["c"]), { b: 1 })
    })

    it("numeric properties", () => {
      const s: { 1: string; 2: number } = { 1: "a", 2: 1 }
      Assert.equals(pipe(s, Struct.omit([2])), { 1: "a" })
      Assert.equals(Struct.omit(s, [2]), { 1: "a" })
    })

    it("copies only enumerable own string and symbol properties", () => {
      const key = Symbol("key")
      const input = withIgnoredProperties({ a: 1, [key]: 2 })

      Assert.equals(Struct.omit(input, []), { a: 1, [key]: 2 })
    })
  })

  describe("evolve", () => {
    it("partial required fields", () => {
      const s = { a: "a", b: 1 }
      Assert.equals(pipe(s, Struct.evolve({ a: (s) => s.length })), { a: 1, b: 1 })
      Assert.equals(Struct.evolve(s, { a: (s) => s.length }), { a: 1, b: 1 })
    })

    it("all required fields", () => {
      const s = { a: "a", b: 1 }
      Assert.equals(pipe(s, Struct.evolve({ a: (s) => s.length, b: (b) => b > 0 })), { a: 1, b: true })
      Assert.equals(Struct.evolve(s, { a: (s) => s.length, b: (b) => b > 0 }), { a: 1, b: true })
    })
  })

  it("evolveKeys", () => {
    Assert.equals(pipe({ a: "a", b: 2 }, Struct.evolveKeys({ a: (k) => Str.toUpperCase(k) })), { A: "a", b: 2 })
    Assert.equals(Struct.evolveKeys({ a: "a", b: 2 }, { a: (k) => Str.toUpperCase(k) }), { A: "a", b: 2 })
  })

  it("renameKeys", () => {
    Assert.equals(pipe({ a: "a", b: 1, c: true }, Struct.renameKeys({ a: "A", b: "B" })), { A: "a", B: 1, c: true })
    Assert.equals(Struct.renameKeys({ a: "a", b: 1, c: true }, { a: "A", b: "B" }), { A: "a", B: 1, c: true })

    const from = Symbol.for("from")
    const to = Symbol.for("to")
    Assert.equals(pipe({ [from]: "a", b: 1 }, Struct.renameKeys({ [from]: to })), { [to]: "a", b: 1 })
    Assert.equals(Struct.renameKeys({ a: "a", b: 1 }, { a: to }), { [to]: "a", b: 1 })
  })

  it("evolveEntries transforms a selected key and value together", () => {
    Assert.equals(
      pipe({ a: "a", b: 2 }, Struct.evolveEntries({ a: (k, v) => [Str.toUpperCase(k), v.length] })),
      { A: 1, b: 2 }
    )
    Assert.equals(Struct.evolveEntries({ a: "a", b: 2 }, { a: (k, v) => [Str.toUpperCase(k), v.length] }), {
      A: 1,
      b: 2
    })
  })

  it("map", () => {
    equals(pipe({ a: Schema.String, b: Schema.Number }, Struct.map(Schema.NullOr)), {
      a: Schema.NullOr(Schema.String),
      b: Schema.NullOr(Schema.Number)
    })
    equals(Struct.map({ a: Schema.String, b: Schema.Number }, Schema.NullOr), {
      a: Schema.NullOr(Schema.String),
      b: Schema.NullOr(Schema.Number)
    })
  })

  it("mapPick", () => {
    equals(
      pipe({ a: Schema.String, b: Schema.Number }, Struct.mapPick(["a"], Schema.NullOr)),
      {
        a: Schema.NullOr(Schema.String),
        b: Schema.Number
      }
    )
    equals(
      Struct.mapPick({ a: Schema.String, b: Schema.Number }, ["a"], Schema.NullOr),
      {
        a: Schema.NullOr(Schema.String),
        b: Schema.Number
      }
    )
  })

  it("mapPick numeric properties", () => {
    equals(
      Struct.mapPick({ 1: Schema.String, 2: Schema.Number }, [1], Schema.NullOr),
      {
        1: Schema.NullOr(Schema.String),
        2: Schema.Number
      }
    )
  })

  it("mapOmit", () => {
    equals(
      pipe({ a: Schema.String, b: Schema.Number }, Struct.mapOmit(["b"], Schema.NullOr)),
      {
        a: Schema.NullOr(Schema.String),
        b: Schema.Number
      }
    )
    equals(
      Struct.mapOmit({ a: Schema.String, b: Schema.Number }, ["b"], Schema.NullOr),
      {
        a: Schema.NullOr(Schema.String),
        b: Schema.Number
      }
    )
  })

  it("mapOmit numeric properties", () => {
    equals(
      Struct.mapOmit({ 1: Schema.String, 2: Schema.Number }, [2], Schema.NullOr),
      {
        1: Schema.NullOr(Schema.String),
        2: Schema.Number
      }
    )
  })

  it("makeEquivalence compares structs by configured fields", () => {
    const PersonEquivalence = Struct.makeEquivalence({
      a: Equivalence.strictEqual<string>(),
      b: Equivalence.strictEqual<number>()
    })

    Assert.isTrue(PersonEquivalence({ a: "a", b: 1 }, { a: "a", b: 1 }))
    Assert.isFalse(PersonEquivalence({ a: "a", b: 1 }, { a: "a", b: 2 }))
  })

  describe("makeCombiner", () => {
    it("discovers enumerable own fields and reads non-enumerable input fields", () => {
      const key = Symbol("key")
      const combiner = Struct.makeCombiner(withIgnoredProperties({ a: Number.ReducerSum, [key]: Number.ReducerSum }))
      const input = Object.defineProperties({ a: 1, [key]: 2 }, {
        a: { enumerable: false },
        [key]: { enumerable: false }
      })

      Assert.equals(combiner.combine(input, { a: 3, [key]: 4 }), { a: 4, [key]: 6 })
    })

    it("default omitKeyWhen (never omit)", () => {
      const C = Struct.makeCombiner({
        n: Number.ReducerSum,
        s: String.ReducerConcat
      })

      Assert.equals(C.combine({ n: 1, s: "a" }, { n: 2, s: "b" }), { n: 3, s: "ab" })
    })

    it("custom omitKeyWhen", () => {
      const C = Struct.makeCombiner<{ n?: number | undefined; s?: string | undefined }>(
        {
          n: UndefinedOr.makeReducer(Number.ReducerSum),
          s: UndefinedOr.makeReducer(String.ReducerConcat)
        },
        { omitKeyWhen: (v) => v === undefined }
      )

      // merged values equal to undefined should be omitted
      Assert.equals(C.combine({ n: undefined, s: "a" }, { n: undefined, s: "b" }), { s: "ab" })
      Assert.equals(C.combine({ s: undefined }, { s: "b" }), { s: "b" })
      Assert.equals(C.combine({ s: "a" }, { s: undefined }), { s: "a" })
      Assert.equals(C.combine({ s: "a" }, { s: "b" }), { s: "ab" })
    })
  })

  describe("Record", () => {
    it("string keys", () => {
      Assert.equals(Struct.Record(["a", "b"], "value"), { a: "value", b: "value" })
    })

    it("symbol keys", () => {
      const s1 = Symbol.for("s1")
      const s2 = Symbol.for("s2")
      Assert.equals(Struct.Record([s1, s2], 42), { [s1]: 42, [s2]: 42 })
    })

    it("mixed keys", () => {
      const sym = Symbol.for("sym")
      Assert.equals(Struct.Record(["a", sym], true), { a: true, [sym]: true })
    })

    it("empty keys", () => {
      Assert.equals(Struct.Record([], "value"), {})
    })
  })

  describe("makeReducer", () => {
    it("uses enumerable own string and symbol fields for its initial value and combination", () => {
      const key = Symbol("key")
      const reducer = Struct.makeReducer(withIgnoredProperties({ a: Number.ReducerSum, [key]: Number.ReducerSum }))

      Assert.equals(reducer.initialValue, { a: 0, [key]: 0 })
      Assert.equals(reducer.combineAll([{ a: 1, [key]: 2 }, { a: 3, [key]: 4 }]), { a: 4, [key]: 6 })
    })

    it("custom omitKeyWhen", () => {
      const R = Struct.makeReducer<{ n: number; s?: string | undefined }>(
        {
          n: Number.ReducerSum,
          s: UndefinedOr.makeReducer(String.ReducerConcat)
        },
        { omitKeyWhen: (v) => v === undefined }
      )

      Assert.equals(R.initialValue, { n: 0 })
    })
  })
})
