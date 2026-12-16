import {
  BigDecimal,
  DateTime,
  Duration,
  Equivalence,
  HashMap,
  HashSet,
  Option,
  Redacted,
  Result,
  Schema,
  SchemaGetter
} from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

const Modulo2 = Schema.Number.annotate({
  toEquivalence: (): Equivalence.Equivalence<number> => Equivalence.make((a, b) => a % 2 === b % 2)
})

const Modulo3 = Schema.Number.annotate({
  toEquivalence: (): Equivalence.Equivalence<number> => Equivalence.make((a, b) => a % 3 === b % 3)
})

describe("toEquivalence", () => {
  it("Never", () => {
    const equivalence = Schema.toEquivalence(Schema.Never)
    const value = {} as never

    Assert.isTrue(equivalence(value, value))
    Assert.isFalse(equivalence({} as never, {} as never))
  })

  it("String", () => {
    const schema = Schema.String
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence("a", "a"))
    Assert.isFalse(equivalence("a", "b"))
  })

  describe("Tuple", () => {
    it("should fail on non-array inputs", () => {
      const schema = Schema.Tuple([Schema.String, Schema.Number])
      const equivalence = Schema.toEquivalence(schema)
      Assert.isFalse(equivalence(["a", 1], null as never))
    })

    it("empty", () => {
      const schema = Schema.Tuple([])
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence([], []))
    })

    it("required elements", () => {
      const schema = Schema.Tuple([Schema.String, Schema.Number])
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence(["a", 1], ["a", 1]))
      Assert.isFalse(equivalence(["a", 1], ["b", 1]))
    })

    it("optionalKey elements", () => {
      const schema = Schema.Tuple([Schema.String, Schema.optionalKey(Schema.Number)])
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence(["a", 1], ["a", 1]))
      Assert.isTrue(equivalence(["a"], ["a"]))
      Assert.isFalse(equivalence(["a", 1], ["b", 1]))
      Assert.isFalse(equivalence(["a"], ["b"]))
    })

    it("optional elements", () => {
      const schema = Schema.Tuple([Schema.String, Schema.optional(Schema.Number)])
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence(["a", 1], ["a", 1]))
      Assert.isTrue(equivalence(["a"], ["a"]))
      Assert.isTrue(equivalence(["a", undefined], ["a", undefined]))
      Assert.isFalse(equivalence(["a", 1], ["b", 1]))
      Assert.isFalse(equivalence(["a"], ["b"]))
      Assert.isFalse(equivalence(["a", undefined], ["b", undefined]))
    })
  })

  it("Array", () => {
    const schema = Schema.Array(Schema.String)
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(["a", "b", "c"], ["a", "b", "c"]))
    Assert.isFalse(equivalence(["a", "b", "c"], ["a", "b", "d"]))
    Assert.isFalse(equivalence(["a", "b", "c"], ["a", "b"]))
    Assert.isFalse(equivalence(["a", "b", "c"], ["a", "b", "c", "d"]))
  })

  it("TupleWithRest", () => {
    const schema = Schema.TupleWithRest(Schema.Tuple([Schema.String, Schema.Number]), [Schema.String, Schema.Number])
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(["a", 1, 2], ["a", 1, 2]))
    Assert.isTrue(equivalence(["a", 1, "b", 2], ["a", 1, "b", 2]))

    Assert.isFalse(equivalence(["a", 1, 2], ["a", 2, 2]))
    Assert.isFalse(equivalence(["a", 1, 2], ["a", 1, 3]))
    Assert.isFalse(equivalence(["a", 1, "b", 2], ["c", 1, "b", 2]))
    Assert.isFalse(equivalence(["a", 1, "b", 2], ["a", 1, "c", 2]))
    Assert.isFalse(equivalence(["a", 1, "b", 2], ["a", 2, "b", 2]))
    Assert.isFalse(equivalence(["a", 1, "b", 2], ["a", 1, "b", 3]))
  })

  it("TupleWithRest with multiple post-rest elements", () => {
    const schema = Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
      Schema.String,
      Schema.Number,
      Schema.Boolean,
      Schema.String
    ])
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(["head", "tail", 1, true, "last"], ["head", "tail", 1, true, "last"]))
    Assert.isFalse(equivalence(["head", "tail", 1, true, "A"], ["head", "tail", 1, true, "B"]))
  })

  describe("rest elements", () => {
    // Pairwise distinct, so a rest element read at the wrong index is observable.
    const Mod = (n: number) =>
      Schema.Number.annotate({
        toEquivalence: (): Equivalence.Equivalence<number> => Equivalence.make((a, b) => a % n === b % n)
      })

    it("one trailing element after the rest element", () => {
      const schema = Schema.TupleWithRest(Schema.Tuple([Mod(2)]), [Mod(3), Mod(5)])
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence([2, 5], [4, 10]))
      Assert.isFalse(equivalence([2, 5], [4, 7]))
      Assert.isTrue(equivalence([2, 3, 5], [4, 6, 10]))
      Assert.isFalse(equivalence([2, 3, 5], [4, 7, 10]))
      Assert.isFalse(equivalence([2, 3, 5], [4, 6, 7]))
      Assert.isTrue(equivalence([2, 3, 6, 5], [4, 6, 9, 10]))
      Assert.isFalse(equivalence([2, 3, 6, 5], [4, 6, 10, 10]))
    })

    it("multiple trailing elements after the rest element", () => {
      const equivalence = Schema.toEquivalence(
        Schema.TupleWithRest(Schema.Tuple([Mod(2)]), [Mod(3), Mod(5), Mod(7)])
      )
      Assert.isTrue(equivalence([2, 5, 7], [4, 10, 14]))
      Assert.isFalse(equivalence([2, 5, 7], [4, 7, 14]))
      Assert.isFalse(equivalence([2, 5, 7], [4, 10, 9]))
      Assert.isTrue(equivalence([2, 3, 5, 7], [4, 6, 10, 14]))
      Assert.isFalse(equivalence([2, 3, 5, 7], [4, 7, 10, 14]))
    })
  })

  describe("Struct", () => {
    it("should fail on non-record inputs", () => {
      const schema = Schema.Struct({ a: Schema.String })
      const equivalence = Schema.toEquivalence(schema)
      Assert.isFalse(equivalence({ a: "a" }, 1 as never))
    })

    it("empty", () => {
      const schema = Schema.Struct({})
      const equivalence = Schema.toEquivalence(schema)
      const a = {}
      Assert.isTrue(equivalence(a, a))
      Assert.isTrue(equivalence({}, {})) // Now supports structural equality
    })

    it("required fields", () => {
      const schema = Schema.Struct({
        a: Schema.String,
        b: Schema.Number
      })
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: "a", b: 1 }, { a: "a", b: 1 }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "b", b: 1 }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "a", b: 2 }))
    })

    it("symbol keys", () => {
      const a = Symbol.for("a")
      const b = Symbol.for("b")
      const schema = Schema.Struct({
        [a]: Schema.String,
        [b]: Schema.Number
      })
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(
        equivalence({ [a]: "a", [b]: 1 }, { [a]: "a", [b]: 1 })
      )
      Assert.isFalse(
        equivalence({ [a]: "a", [b]: 1 }, { [a]: "b", [b]: 1 })
      )
      Assert.isFalse(
        equivalence({ [a]: "a", [b]: 1 }, { [a]: "a", [b]: 2 })
      )
    })

    it("optionalKey fields", () => {
      const schema = Schema.Struct({
        a: Schema.String,
        b: Schema.optionalKey(Schema.Number)
      })
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: "a", b: 1 }, { a: "a", b: 1 }))
      Assert.isTrue(equivalence({ a: "a" }, { a: "a" }))
      Assert.isFalse(equivalence({ a: "a" }, { a: "b" }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "b", b: 1 }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "a", b: 2 }))
    })

    it("optional fields", () => {
      const schema = Schema.Struct({
        a: Schema.String,
        b: Schema.optional(Schema.Number)
      })
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: "a", b: 1 }, { a: "a", b: 1 }))
      Assert.isTrue(equivalence({ a: "a" }, { a: "a" }))
      Assert.isTrue(equivalence({ a: "a", b: undefined }, { a: "a", b: undefined }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "b", b: 1 }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "a", b: 2 }))
      Assert.isFalse(equivalence({ a: "a", b: 1 }, { a: "a", b: undefined }))
      Assert.isFalse(equivalence({ a: "a", b: undefined }, { a: "a", b: 1 }))
    })
  })

  it("Class", () => {
    class A extends Schema.Class<A>("A")({
      value: Schema.String
    }) {}

    const equivalence = Schema.toEquivalence(A)
    const a = new A({ value: "a" })
    const b = new A({ value: "a" })
    ;(b as A & { metadata?: number }).metadata = 1

    Assert.isTrue(equivalence(a, b))
    Assert.isFalse(equivalence(a, new A({ value: "b" })))
  })

  describe("Record", () => {
    it("Record(String, Number)", () => {
      const schema = Schema.Record(Schema.String, Schema.Number)
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: 1, b: 2 }, { a: 1, b: 2 }))
      Assert.isFalse(equivalence({ a: 1, b: 2 }, { a: 1, b: 3 }))
      Assert.isFalse(equivalence({ a: 1, b: 2 }, { a: 2, b: 2 }))
      Assert.isFalse(equivalence({ a: 1, b: 2 }, { a: 1, b: 2, c: 3 }))
      Assert.isFalse(equivalence({ a: 1, b: 2, c: 3 }, { a: 1, b: 2 }))
    })

    it("Record(String, UndefinedOr(Number))", () => {
      const schema = Schema.Record(Schema.String, Schema.UndefinedOr(Schema.Number))
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: 1, b: undefined }, { a: 1, b: undefined }))
      Assert.isFalse(equivalence({ a: 1, b: undefined }, { a: 1 }))
      Assert.isFalse(equivalence({ a: 1 }, { a: 1, b: undefined }))
    })

    it("Record(String.check, Number) should use the key checks to select keys", () => {
      const schema = Schema.Record(Schema.String.check(Schema.isPattern(/^a/)), Schema.Number)
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: 1, b: 1 }, { a: 1, b: 2 }))
      Assert.isFalse(equivalence({ a: 1 }, { a: 2 }))
    })

    it("Record with a transformed key should select keys by the decoded key", () => {
      const UpperCase = Schema.String.check(Schema.isPattern(/^[a-z]+$/)).pipe(
        Schema.decodeTo(Schema.String.check(Schema.isPattern(/^[A-Z]+$/)), {
          decode: SchemaGetter.transform((s: string) => s.toUpperCase()),
          encode: SchemaGetter.transform((s: string) => s.toLowerCase())
        })
      )
      const equivalence = Schema.toEquivalence(Schema.Record(UpperCase, Schema.Number))
      Assert.isTrue(equivalence({ A: 1 }, { A: 1 }))
      Assert.isFalse(equivalence({ A: 1 }, { A: 2 }))
      Assert.isFalse(equivalence({ A: 1 }, {}))
    })

    it("Record(Symbol, Number)", () => {
      const a = Symbol.for("a")
      const b = Symbol.for("b")
      const c = Symbol.for("c")
      const schema = Schema.Record(Schema.Symbol, Schema.Number)
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(
        equivalence({ [a]: 1, [b]: 2 }, { [a]: 1, [b]: 2 })
      )
      Assert.isFalse(
        equivalence({ [a]: 1, [b]: 2 }, { [a]: 1, [b]: 3 })
      )
      Assert.isFalse(
        equivalence({ [a]: 1, [b]: 2 }, { [a]: 2, [b]: 2 })
      )
      Assert.isFalse(
        equivalence({ [a]: 1, [b]: 2 }, {
          [a]: 1,
          [b]: 2,
          [c]: 3
        })
      )
      Assert.isFalse(
        equivalence({ [a]: 1, [b]: 2, [c]: 3 }, {
          [a]: 1,
          [b]: 2
        })
      )
    })
  })

  describe("suspend", () => {
    it("reuses the compiled recursive body for deeper values", () => {
      interface Tree {
        readonly value: number
        readonly children: ReadonlyArray<Tree>
      }
      let derivations = 0
      const value = Schema.Number.annotate({
        toEquivalence: () => {
          derivations++
          return Equivalence.strictEqual<number>()
        }
      })
      const schema = Schema.Struct({
        value,
        children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => schema))
      })
      const make = (depth: number, leafValue = 0): Tree => ({
        value: depth === 0 ? leafValue : depth,
        children: depth === 0 ? [] : [make(depth - 1, leafValue)]
      })
      const equivalence = Schema.toEquivalence(schema)

      Assert.strictEquals(derivations, 1)
      for (const depth of [1, 8, 32]) {
        Assert.isTrue(equivalence(make(depth), make(depth)))
        Assert.isFalse(equivalence(make(depth), make(depth, -1)))
        Assert.strictEquals(derivations, 1)
      }
    })

    it("recursive schema", () => {
      interface A {
        readonly a: string
        readonly as: ReadonlyArray<A>
      }
      const schema = Schema.Struct({
        a: Schema.String,
        as: Schema.Array(Schema.suspend((): Schema.Codec<A> => schema))
      })
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(equivalence({ a: "a", as: [] }, { a: "a", as: [] }))
      Assert.isFalse(equivalence({ a: "a", as: [] }, { a: "b", as: [] }))
      Assert.isFalse(equivalence({ a: "a", as: [{ a: "a", as: [] }] }, { a: "a", as: [] }))
      Assert.isFalse(equivalence({ a: "a", as: [] }, { a: "a", as: [{ a: "a", as: [] }] }))
    })

    it("mutually recursive schemas", () => {
      interface Expression {
        readonly type: "expression"
        readonly value: number | Operation
      }

      interface Operation {
        readonly type: "operation"
        readonly operator: "+" | "-"
        readonly left: Expression
        readonly right: Expression
      }

      const Expression = Schema.Struct({
        type: Schema.Literal("expression"),
        value: Schema.Union([Schema.Finite, Schema.suspend((): Schema.Codec<Operation> => Operation)])
      })

      const Operation = Schema.Struct({
        type: Schema.Literal("operation"),
        operator: Schema.Literals(["+", "-"]),
        left: Expression,
        right: Expression
      })

      const schema = Operation
      const equivalence = Schema.toEquivalence(schema)
      Assert.isTrue(
        equivalence({
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        }, {
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        })
      )
      Assert.isFalse(
        equivalence({
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        }, {
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 3 }
        })
      )
      Assert.isFalse(
        equivalence({
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        }, {
          type: "operation",
          operator: "-",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        })
      )
      Assert.isFalse(
        equivalence({
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        }, {
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 2 },
          right: { type: "expression", value: 2 }
        })
      )
    })
  })

  it("precompiles Union members", () => {
    let derivations = 0
    const member = Schema.Struct({
      tag: Schema.Literal("a"),
      value: Schema.String
    }).pipe(
      Schema.overrideToEquivalence(() => {
        derivations++
        return Equivalence.make((a, b) => a.value === b.value)
      })
    )
    const equivalence = Schema.toEquivalence(Schema.Union([member, Schema.Never]))

    Assert.strictEquals(derivations, 1)
    Assert.isTrue(equivalence({ tag: "a", value: "a" }, { tag: "a", value: "a" }))
    Assert.isFalse(equivalence({ tag: "a", value: "a" }, { tag: "a", value: "b" }))
    Assert.strictEquals(derivations, 1)
  })

  it("compiles a shared nested schema once", () => {
    let derivations = 0
    const leaf = Schema.Number.pipe(
      Schema.overrideToEquivalence(() => {
        derivations++
        return Equivalence.strictEqual<number>()
      })
    )
    const pair = Schema.Struct({ a: leaf, b: leaf })
    const schema = Schema.Struct({
      left: pair,
      right: pair,
      tuple: Schema.TupleWithRest(Schema.Tuple([leaf]), [leaf, leaf]),
      record: Schema.Record(Schema.String, leaf),
      union: Schema.Union([leaf, Schema.String]),
      option: Schema.Option(leaf),
      redacted: Schema.Redacted(leaf)
    })

    Schema.toEquivalence(schema)
    Assert.strictEquals(derivations, 1)
  })

  it("selects transformed Union members on the Type side", () => {
    const Target = Schema.Struct({ value: Schema.String }).pipe(
      Schema.overrideToEquivalence(() => Equivalence.make((a, b) => a.value === b.value))
    )
    const Transformed = Schema.String.pipe(
      Schema.decodeTo(Target, {
        decode: SchemaGetter.transform((s) => ({ value: s })),
        encode: SchemaGetter.transform((a) => a.value)
      })
    )
    const equivalence = Schema.toEquivalence(Schema.Union([Transformed, Schema.Boolean]))

    Assert.isTrue(equivalence({ value: "a" }, { value: "a" }))
    Assert.isFalse(equivalence({ value: "a" }, { value: "b" }))
  })

  it("preserves Union member equivalence annotations", () => {
    const member = Schema.String.pipe(
      Schema.flip,
      Schema.check(Schema.makeFilter(() => true)),
      Schema.flip,
      Schema.overrideToEquivalence(() => Equivalence.make((a, b) => a[0] === b[0]))
    )
    const equivalence = Schema.toEquivalence(Schema.Union([member, Schema.Number]))

    Assert.isTrue(equivalence("ab", "ac"))
    Assert.isFalse(equivalence("ab", "bc"))
  })

  it("Date", () => {
    const schema = Schema.Date
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(new Date(0), new Date(0)))
    Assert.isFalse(equivalence(new Date(0), new Date(1)))
  })

  it("URL", () => {
    const schema = Schema.URL
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(new URL("https://example.com"), new URL("https://example.com")))
    Assert.isFalse(equivalence(new URL("https://example.com"), new URL("https://example.org")))
  })

  it("RegExp", () => {
    const schema = Schema.RegExp
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(new RegExp("a"), new RegExp("a")))
    Assert.isTrue(equivalence(new RegExp("a", "i"), new RegExp("a", "i")))
    Assert.isFalse(equivalence(new RegExp("a"), new RegExp("b")))
    Assert.isFalse(equivalence(new RegExp("a", "i"), new RegExp("a", "g")))
  })

  it("Redacted(String)", () => {
    const schema = Schema.Redacted(Schema.String)
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(Redacted.make("a"), Redacted.make("a")))
    Assert.isFalse(equivalence(Redacted.make("a"), Redacted.make("b")))
  })

  it("Option(Modulo2)", () => {
    const schema = Schema.Option(Modulo2)
    const equivalence = Schema.toEquivalence(schema)

    Assert.isTrue(equivalence(Option.none(), Option.none()))
    Assert.isTrue(equivalence(Option.some(0), Option.some(2)))
    Assert.isTrue(equivalence(Option.some(1), Option.some(3)))

    Assert.isFalse(equivalence(Option.none(), Option.some(0)))
    Assert.isFalse(equivalence(Option.some(0), Option.none()))
    Assert.isFalse(equivalence(Option.some(0), Option.some(1)))
  })

  it("Result(Modulo2, Modulo3)", () => {
    const schema = Schema.Result(Modulo2, Modulo3)
    const equivalence = Schema.toEquivalence(schema)

    Assert.isTrue(equivalence(Result.succeed(0), Result.succeed(2)))
    Assert.isTrue(equivalence(Result.succeed(1), Result.succeed(3)))
    Assert.isTrue(equivalence(Result.fail(0), Result.fail(3)))
    Assert.isTrue(equivalence(Result.fail(1), Result.fail(4)))
    Assert.isTrue(equivalence(Result.fail(2), Result.fail(5)))

    Assert.isFalse(equivalence(Result.succeed(0), Result.fail(2)))
    Assert.isFalse(equivalence(Result.fail(0), Result.succeed(3)))
  })

  it("ReadonlySet(Modulo2)", () => {
    const schema = Schema.ReadonlySet(Modulo2)
    const equivalence = Schema.toEquivalence(schema)

    Assert.isTrue(equivalence(new Set(), new Set()))
    Assert.isTrue(equivalence(new Set([0]), new Set([0])))
    Assert.isTrue(equivalence(new Set([0]), new Set([2])))
    Assert.isTrue(equivalence(new Set([0, 1]), new Set([1, 0])))
    Assert.isTrue(equivalence(new Set([0, 1]), new Set([2, 3])))

    Assert.isFalse(equivalence(new Set([0]), new Set([1])))
    Assert.isFalse(equivalence(new Set([0, 1]), new Set([2, 2])))
  })

  it.each([0, 1])("ReadonlySet rejects a proper subset of size %i in both orders", (size) => {
    const equivalence = Schema.toEquivalence(Schema.ReadonlySet(Modulo2))
    const subset = new Set([0, 1].slice(0, size))
    const superset = new Set([0, 1])

    Assert.isFalse(equivalence(superset, subset))
    Assert.isFalse(equivalence(subset, superset))
  })

  it("ReadonlyMap(Modulo2, Modulo3)", () => {
    const schema = Schema.ReadonlyMap(Modulo2, Modulo3)
    const equivalence = Schema.toEquivalence(schema)

    Assert.isTrue(equivalence(new Map(), new Map()))
    Assert.isTrue(equivalence(new Map([[0, 1]]), new Map([[0, 1]])))
    Assert.isTrue(equivalence(new Map([[0, 1]]), new Map([[2, 4]])))
    Assert.isTrue(equivalence(new Map([[0, 1], [1, 2]]), new Map([[0, 1], [1, 2]])))
    Assert.isTrue(equivalence(new Map([[0, 1], [1, 2]]), new Map([[1, 2], [0, 1]])))

    Assert.isFalse(equivalence(new Map([[0, 1]]), new Map([[1, 1]])))
    Assert.isFalse(equivalence(new Map([[0, 1]]), new Map([[0, 2]])))
    Assert.isFalse(equivalence(new Map([[0, 1], [1, 2]]), new Map([[0, 1], [1, 3]])))
    Assert.isFalse(equivalence(new Map([[0, 1], [1, 2]]), new Map([[0, 1], [2, 2]])))
  })

  it.each([0, 1])("ReadonlyMap rejects a proper subset of size %i in both orders", (size) => {
    const equivalence = Schema.toEquivalence(Schema.ReadonlyMap(Modulo2, Modulo3))
    const entries: Array<[number, number]> = [[0, 1], [1, 2]]
    const subset = new Map(entries.slice(0, size))
    const superset = new Map(entries)

    Assert.isFalse(equivalence(superset, subset))
    Assert.isFalse(equivalence(subset, superset))
  })

  it.each([0, 1])("HashSet rejects a proper subset of size %i in both orders", (size) => {
    const equivalence = Schema.toEquivalence(Schema.HashSet(Modulo2))
    const subset = HashSet.fromIterable([0, 1].slice(0, size))
    const superset = HashSet.make(0, 1)

    Assert.isFalse(equivalence(superset, subset))
    Assert.isFalse(equivalence(subset, superset))
  })

  it("HashMap(Modulo2, Modulo3)", () => {
    const schema = Schema.HashMap(Modulo2, Modulo3)
    const equivalence = Schema.toEquivalence(schema)

    Assert.isTrue(equivalence(HashMap.empty(), HashMap.empty()))
    Assert.isTrue(equivalence(HashMap.make([0, 1]), HashMap.make([0, 1])))
    Assert.isTrue(equivalence(HashMap.make([0, 1]), HashMap.make([2, 4])))
    Assert.isTrue(equivalence(HashMap.make([0, 1], [1, 2]), HashMap.make([0, 1], [1, 2])))
    Assert.isTrue(equivalence(HashMap.make([0, 1], [1, 2]), HashMap.make([1, 2], [0, 1])))

    Assert.isFalse(equivalence(HashMap.make([0, 1]), HashMap.make([1, 1])))
    Assert.isFalse(equivalence(HashMap.make([0, 1]), HashMap.make([0, 2])))
    Assert.isFalse(equivalence(HashMap.make([0, 1], [1, 2]), HashMap.make([0, 1], [1, 3])))
    Assert.isFalse(equivalence(HashMap.make([0, 1], [1, 2]), HashMap.make([0, 1], [2, 2])))
  })

  it.each([0, 1])("HashMap rejects a proper subset of size %i in both orders", (size) => {
    const equivalence = Schema.toEquivalence(Schema.HashMap(Modulo2, Modulo3))
    const entries: Array<[number, number]> = [[0, 1], [1, 2]]
    const subset = HashMap.fromIterable(entries.slice(0, size))
    const superset = HashMap.fromIterable(entries)

    Assert.isFalse(equivalence(superset, subset))
    Assert.isFalse(equivalence(subset, superset))
  })

  it("Duration", () => {
    const schema = Schema.Duration
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(Duration.millis(1), Duration.millis(1)))
    Assert.isFalse(equivalence(Duration.millis(1), Duration.millis(2)))
    Assert.isTrue(equivalence(Duration.nanos(1n), Duration.nanos(1n)))
    Assert.isTrue(equivalence(Duration.millis(1), Duration.nanos(1_000_000n)))
    Assert.isFalse(equivalence(Duration.nanos(1n), Duration.nanos(2n)))
    Assert.isTrue(equivalence(Duration.infinity, Duration.infinity))
    Assert.isFalse(equivalence(Duration.infinity, Duration.millis(1)))
    Assert.isTrue(equivalence(Duration.negativeInfinity, Duration.negativeInfinity))
    Assert.isFalse(equivalence(Duration.negativeInfinity, Duration.infinity))
  })

  it("BigDecimal", () => {
    const schema = Schema.BigDecimal
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(equivalence(BigDecimal.fromStringUnsafe("1.5"), BigDecimal.fromStringUnsafe("1.50")))
    Assert.isFalse(equivalence(BigDecimal.fromStringUnsafe("1.5"), BigDecimal.fromStringUnsafe("2")))
    Assert.isTrue(equivalence(BigDecimal.fromStringUnsafe("0"), BigDecimal.fromStringUnsafe("0")))
  })

  it("DateTimeUtc", () => {
    const schema = Schema.DateTimeUtc
    const equivalence = Schema.toEquivalence(schema)
    Assert.isTrue(
      equivalence(DateTime.makeUnsafe("2021-01-01T00:00:00.000Z"), DateTime.makeUnsafe("2021-01-01T00:00:00.000Z"))
    )
    Assert.isFalse(
      equivalence(DateTime.makeUnsafe("2021-01-01T00:00:00.000Z"), DateTime.makeUnsafe("2021-01-01T00:00:00.001Z"))
    )
  })

  it("TimeZoneOffset", () => {
    const equivalence = Schema.toEquivalence(Schema.TimeZoneOffset)
    Assert.isTrue(
      equivalence(DateTime.zoneMakeOffset(3 * 60 * 60 * 1000), DateTime.zoneMakeOffset(3 * 60 * 60 * 1000))
    )
    Assert.isFalse(
      equivalence(DateTime.zoneMakeOffset(3 * 60 * 60 * 1000), DateTime.zoneMakeOffset(4 * 60 * 60 * 1000))
    )
  })

  it("TimeZoneNamed", () => {
    const equivalence = Schema.toEquivalence(Schema.TimeZoneNamed)
    Assert.isTrue(
      equivalence(DateTime.zoneMakeNamedUnsafe("Europe/London"), DateTime.zoneMakeNamedUnsafe("Europe/London"))
    )
    Assert.isFalse(
      equivalence(DateTime.zoneMakeNamedUnsafe("Europe/London"), DateTime.zoneMakeNamedUnsafe("America/New_York"))
    )
  })

  it("TimeZone", () => {
    const equivalence = Schema.toEquivalence(Schema.TimeZone)
    Assert.isTrue(
      equivalence(DateTime.zoneMakeOffset(0), DateTime.zoneMakeOffset(0))
    )
    Assert.isFalse(
      equivalence(DateTime.zoneMakeOffset(0), DateTime.zoneMakeOffset(3 * 60 * 60 * 1000))
    )
  })

  it("DateTimeZoned", () => {
    const equivalence = Schema.toEquivalence(Schema.DateTimeZoned)
    const z1 = DateTime.makeZonedUnsafe("2024-01-01T00:00:00.000Z", { timeZone: "Europe/London" })
    const sameInstant = DateTime.makeZonedUnsafe("2024-01-01T00:00:00.000Z", { timeZone: "America/New_York" })
    const z2 = DateTime.makeZonedUnsafe("2024-01-02T00:00:00.000Z", { timeZone: "Europe/London" })
    Assert.isTrue(equivalence(z1, z1))
    Assert.isTrue(equivalence(z1, sameInstant))
    Assert.isFalse(equivalence(z1, z2))
  })

  describe("Annotations", () => {
    describe("overrideToEquivalence", () => {
      it("String", () => {
        const schema = Schema.String.pipe(
          Schema.overrideToEquivalence(() => Equivalence.make((a, b) => a.substring(0, 1) === b.substring(0, 1)))
        )
        const equivalence = Schema.toEquivalence(schema)
        Assert.isTrue(equivalence("ab", "ac"))
      })

      it("String & isMinLength(1)", () => {
        const schema = Schema.String.check(Schema.isMinLength(1)).pipe(
          Schema.overrideToEquivalence(() => Equivalence.make((a, b) => a.substring(0, 1) === b.substring(0, 1)))
        )
        const equivalence = Schema.toEquivalence(schema)
        Assert.isTrue(equivalence("ab", "ac"))
      })

      it("overrides a compiler-owned Declaration", () => {
        const schema = Schema.Option(Schema.Number).pipe(
          Schema.overrideToEquivalence(() => () => true)
        )
        const equivalence = Schema.toEquivalence(schema)
        Assert.isTrue(equivalence(Option.none(), Option.some(1)))
      })
    })
  })
})
