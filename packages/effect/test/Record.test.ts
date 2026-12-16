import { Equivalence, Number as Num, Option, Record, Result } from "effect"
import { pipe } from "effect/Function"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Record", () => {
  it("singleton", () => {
    Assert.equals(Record.singleton("a", 1), { a: 1 })
    Assert.equals(Record.singleton("__proto__", 1), { ["__proto__"]: 1 })
  })

  it("makeReducerUnion", () => {
    const R = Record.makeReducerUnion(Num.ReducerSum)

    Assert.equals(R.combine({ a: 1, b: 2 }, { a: 3, b: 4, c: 5 }), { a: 4, b: 6, c: 5 })
  })

  it("makeReducerIntersection", () => {
    const R = Record.makeReducerIntersection(Num.ReducerSum)

    Assert.equals(R.combine({ a: 1, b: 2 }, { a: 3, b: 4, c: 5 }), { a: 4, b: 6 })
  })
})

const symA = Symbol.for("a")
const symB = Symbol.for("b")
const symC = Symbol.for("c")

const stringRecord: Record<string, number> = { a: 1, [symA]: null }
const symbolRecord: Record<symbol, number> = { [symA]: 1, [symB]: 2 }
const makeChangingRecord = () => {
  let reads = 0
  return {
    get a(): string | number {
      return ++reads === 1 ? "ready" : 42
    }
  }
}

describe("Record", () => {
  describe("string | symbol APIs", () => {
    it("empty", () => {
      Assert.equals(Record.empty(), {})
    })

    it("fromIterableWith", () => {
      Assert.equals(Record.fromIterableWith([1, 2, 3, 4], (a) => [a === 3 ? "a" : String(a), a * 2]), {
        "1": 2,
        "2": 4,
        a: 6,
        "4": 8
      })
      Assert.equals(Record.fromIterableWith([1, 2, 3, 4], (a) => [a === 3 ? symA : String(a), a * 2]), {
        "1": 2,
        "2": 4,
        [symA]: 6,
        "4": 8
      })
    })

    it("fromIterableBy", () => {
      const users = [
        { id: "2", name: "name2" },
        { id: "1", name: "name1" }
      ]
      Assert.equals(Record.fromIterableBy(users, (user) => user.id), {
        "2": { id: "2", name: "name2" },
        "1": { id: "1", name: "name1" }
      })

      Assert.equals(Record.fromIterableBy(["a", symA], (s) => s), { a: "a", [symA]: symA })

      Assert.equals(pipe(users, Record.fromIterableBy((user) => user.id)), {
        "2": { id: "2", name: "name2" },
        "1": { id: "1", name: "name1" }
      })
    })

    it("fromEntries", () => {
      Assert.equals(Record.fromEntries([["1", 2], ["2", 4], ["3", 6], ["4", 8]]), {
        "1": 2,
        "2": 4,
        "3": 6,
        "4": 8
      })
      Assert.equals(Record.fromEntries([["1", 2], ["2", 4], ["3", 6], ["4", 8], [symA, 10], [symB, 12]]), {
        "1": 2,
        "2": 4,
        "3": 6,
        "4": 8,
        [symA]: 10,
        [symB]: 12
      })
    })

    it("has", () => {
      Assert.isTrue(Record.has(stringRecord, "a"))
      Assert.isFalse(Record.has(stringRecord, "c"))

      Assert.isTrue(Record.has(symbolRecord, symA))
      Assert.isFalse(Record.has(symbolRecord, symC))
    })

    it("get", () => {
      Assert.isNone(pipe(Record.empty<string>(), Record.get("a")))
      Assert.some(pipe(stringRecord, Record.get("a")), 1)

      Assert.isNone(pipe(Record.empty<symbol>(), Record.get(symA)))
      Assert.some(pipe(symbolRecord, Record.get(symA)), 1)
    })

    it("modify", () => {
      Assert.isNone(pipe(Record.empty<string>(), Record.modify("a", (n) => n + 1)))
      Assert.some(pipe(stringRecord, Record.modify("a", (n: number) => n + 1)), { a: 2, [symA]: null })
      Assert.some(pipe(stringRecord, Record.modify("a", (n: number) => String(n))), { a: "1", [symA]: null })

      Assert.isNone(pipe(Record.empty<symbol>(), Record.modify(symA, (n) => n + 1)))
      Assert.some(pipe(symbolRecord, Record.modify(symA, (n: number) => n + 1)), { [symA]: 2, [symB]: 2 })
      Assert.some(
        pipe(symbolRecord, Record.modify(symA, (n: number) => String(n))),
        { [symA]: "1", [symB]: 2 }
      )
    })

    it("replace", () => {
      Assert.isNone(pipe(Record.empty<string>(), Record.replace("a", 2)))
      Assert.some(pipe(stringRecord, Record.replace("a", 2)), { a: 2, [symA]: null })
      Assert.some(pipe(stringRecord, Record.replace("a", true)), { a: true, [symA]: null })

      Assert.isNone(pipe(Record.empty<symbol>(), Record.replace(symA, 2)))
      Assert.some(pipe(symbolRecord, Record.replace(symA, 2)), { [symA]: 2, [symB]: 2 })
      Assert.some(pipe(symbolRecord, Record.replace(symA, true)), { [symA]: true, [symB]: 2 })
    })

    it("remove", () => {
      Assert.equals(Record.remove(stringRecord, "a"), { [symA]: null })
      Assert.equals(Record.remove(stringRecord, "c"), stringRecord)

      Assert.equals(Record.remove(symbolRecord, symA), { [symB]: 2 })
      Assert.equals(Record.remove(symbolRecord, symC), symbolRecord)
    })

    describe("pop", () => {
      it("should return the value associated with the given key, if the key is present in the record", () => {
        const result1 = Record.pop(stringRecord, "a")
        Assert.some(result1, [1, { [symA]: null }])

        const result2 = Record.pop(symbolRecord, symA)
        Assert.some(result2, [1, { [symB]: 2 }])
      })

      it("should return none if the key is not present in the record", () => {
        const result1 = Record.pop(stringRecord, "c")
        Assert.isNone(result1)

        const result2 = Record.pop(symbolRecord, symC)
        Assert.isNone(result2)
      })
    })

    describe("set", () => {
      it("should replace an existing value", () => {
        Assert.equals(Record.set(stringRecord, "a", 2), { a: 2, [symA]: null })

        Assert.equals(Record.set(symbolRecord, symA, 2), { [symA]: 2, [symB]: 2 })
      })

      it("should add the key / value pair", () => {
        Assert.equals(Record.set(stringRecord, "c", 3), { a: 1, [symA]: null, c: 3 })

        Assert.equals(Record.set(symbolRecord, symC, 3), { [symA]: 1, [symB]: 2, [symC]: 3 })
      })
    })

    describe("assignProperty", () => {
      it("preserves __proto__ as an own property", () => {
        const record: Record<string, unknown> = {}
        const prototype = Object.getPrototypeOf(record)
        const value = { polluted: true }

        Record.assignProperty(record, "__proto__", value)

        Assert.strictEquals(Object.getPrototypeOf(record), prototype)
        Assert.isTrue(Object.hasOwn(record, "__proto__"))
        Assert.strictEquals(record["__proto__"], value)
      })
    })

    it("singleton", () => {
      Assert.equals(Record.singleton("a", 1), { a: 1 })

      Assert.equals(Record.singleton(symA, 1), { [symA]: 1 })
    })
  })

  describe("string only APIs", () => {
    it("map", () => {
      Assert.equals(pipe(stringRecord, Record.map((n) => n * 2)), { a: 2, [symA]: null })
      Assert.equals(pipe(stringRecord, Record.map((n, k) => `${k}-${n}`)), { a: "a-1", [symA]: null })
    })

    it("collect", () => {
      const x = { a: 1, b: 2, c: 3, [symA]: null }
      Assert.equals(Record.collect(x, (key, n) => [key, n]), [["a", 1], ["b", 2], ["c", 3]])
    })

    it("toEntries", () => {
      const x = { a: 1, b: 2, c: 3, [symA]: null }
      Assert.equals(Record.toEntries(x), [["a", 1], ["b", 2], ["c", 3]])
    })

    it("filterMap", () => {
      const x: Record<string, number> = { a: 1, b: 2, c: 3, [symA]: null }
      const filtered = Record.filterMap(x, (value, key) => (value > 2 ? Result.succeed(key) : Result.failVoid))
      Assert.equals(filtered, { c: "c" })
    })

    it("getSomes", () => {
      const x = { a: Option.some(1), b: Option.none(), c: Option.some(2), [symA]: null }
      Assert.equals(Record.getSomes(x), { a: 1, c: 2 })
    })

    it("filter", () => {
      const x: Record<string, number> = { a: 1, b: 2, c: 3, d: 4, [symA]: null }
      Assert.equals(Record.filter(x, (value) => value > 2), { c: 3, d: 4 })
      Assert.equals(Record.filter(makeChangingRecord(), (v): v is string => typeof v === "string"), { a: "ready" })
    })

    it("partition", () => {
      const f = (n: number) => (n > 2 ? Result.succeed(n + 1) : Result.fail(n - 1))
      Assert.equals(Record.partition({}, f), [{}, {}])
      Assert.equals(Record.partition({ a: 1, b: 3, [symA]: null }, f), [{ b: 4 }, { a: 0 }])
    })

    it("separate", () => {
      Assert.equals(
        Record.separate({ a: Result.fail("e"), b: Result.succeed(1), [symA]: null }),
        [{ b: 1 }, { a: "e" }]
      )
      // should ignore non own properties
      const o: Record.ReadonlyRecord<"a", Result.Result<number, string>> = Object.create({ a: 1 })
      Assert.equals(pipe(o, Record.separate), [{}, {}])
    })

    it("isEmptyRecord", () => {
      Assert.isTrue(Record.isEmptyRecord({}))
      Assert.isTrue(Record.isEmptyRecord({ [symA]: null }))
      Assert.isFalse(Record.isEmptyRecord({ a: 3 }))
    })

    it("isEmptyReadonlyRecord", () => {
      Assert.isTrue(Record.isEmptyReadonlyRecord({}))
      Assert.isTrue(Record.isEmptyReadonlyRecord({ [symA]: null }))
      Assert.isFalse(Record.isEmptyReadonlyRecord({ a: 3 }))
    })

    it("size", () => {
      Assert.equals(Record.size({ a: "a", b: 1, c: true, [symA]: null }), 3)
    })

    it("keys", () => {
      Assert.equals(Record.keys({ a: 1, b: 2, [symA]: null }), ["a", "b"])
    })

    it("values", () => {
      Assert.equals(Record.values({ a: 1, b: 2, [symA]: null }), [1, 2])
    })

    it("isSubrecord", () => {
      Assert.isTrue(Record.isSubrecord(Record.empty(), {}))
      Assert.isTrue(Record.isSubrecord(Record.empty<string>(), { a: 1 }))
      Assert.isTrue(Record.isSubrecord({ a: 1 }, { a: 1 }))
      Assert.isTrue(Record.isSubrecord(stringRecord, { a: 1 }))
      Assert.isTrue(Record.isSubrecord({ a: 1 }, stringRecord))
      Assert.isTrue(Record.isSubrecord({ a: 1 } as Record<string, number>, { a: 1, b: 2 }))
      Assert.isTrue(Record.isSubrecord({ b: 2, a: 1 }, { a: 1, b: 2 }))
      Assert.isFalse(Record.isSubrecord({ a: 1 }, { a: 2 }))
      Assert.isFalse(Record.isSubrecord({ b: 2 } as Record<string, number>, { a: 1 }))
    })

    it("reduce", () => {
      // data-first
      Assert.equals(
        Record.reduce({ k1: "a", k2: "b", [symA]: null }, "-", (accumulator, value, key) => accumulator + key + value),
        "-k1ak2b"
      )
      // data-last
      Assert.equals(
        pipe(
          { k1: "a", k2: "b", [symA]: null },
          Record.reduce("-", (accumulator, value, key) => accumulator + key + value)
        ),
        "-k1ak2b"
      )
    })

    it("every", () => {
      Assert.isTrue(Record.every((n: number) => n <= 2)({ a: 1, b: 2, [symA]: null }))
      Assert.isFalse(Record.every((n: number) => n <= 1)({ a: 1, b: 2, [symA]: null }))
    })

    it("some", () => {
      Assert.isTrue(Record.some((n: number) => n <= 1)({ a: 1, b: 2, [symA]: null }))
      Assert.isFalse(Record.some((n: number) => n <= 0)({ a: 1, b: 2, [symA]: null }))
    })

    it("union", () => {
      const combine = (s1: string, s2: string) => s1 + s2
      const x: Record.ReadonlyRecord<string, string> = {
        a: "a1",
        b: "b1",
        c: "c1",
        [symA]: null
      }
      const y: Record.ReadonlyRecord<string, string> = {
        b: "b2",
        c: "c2",
        d: "d2",
        [symA]: null
      }
      Assert.equals(Record.union(x, {}, combine), x)
      Assert.equals(Record.union({}, x, combine), x)
      Assert.equals(Record.union(x, {}, combine), x)
      Assert.equals(Record.union({}, x, combine), x)
      Assert.equals(Record.union(x, y, combine), {
        a: "a1",
        b: "b1b2",
        c: "c1c2",
        d: "d2"
      })
    })

    it("intersection", () => {
      const combine = (s1: string, s2: string) => s1 + s2
      const x: Record.ReadonlyRecord<string, string> = {
        a: "a1",
        b: "b1",
        c: "c1",
        [symA]: null
      }
      const y: Record.ReadonlyRecord<string, string> = {
        b: "b2",
        c: "c2",
        d: "d2",
        [symA]: null
      }
      Assert.equals(Record.intersection(x, {}, combine), {})
      Assert.equals(Record.intersection({}, y, combine), {})
      Assert.equals(Record.intersection(x, y, combine), {
        b: "b1b2",
        c: "c1c2"
      })
    })

    it("difference", () => {
      const x: Record.ReadonlyRecord<string, string> = {
        a: "a1",
        b: "b1",
        c: "c1",
        [symA]: null
      }
      const y: Record.ReadonlyRecord<string, string> = {
        b: "b2",
        c: "c2",
        d: "d2",
        [symA]: null
      }
      Assert.equals(Record.difference({}, x), x)
      Assert.equals(Record.difference(x, {}), x)
      Assert.equals(Record.difference({}, x), x)
      Assert.equals(Record.difference(x, {}), x)
      Assert.equals(Record.difference(x, y), {
        a: "a1",
        d: "d2"
      })
    })

    it("makeEquivalence", () => {
      Assert.isTrue(Record.makeEquivalence(Equivalence.strictEqual<number>())({ a: 1 }, { a: 1 }))
      Assert.isTrue(Record.makeEquivalence(Equivalence.strictEqual<number>())({ a: 1 }, stringRecord))
      Assert.isFalse(Record.makeEquivalence(Equivalence.strictEqual<number>())({ a: 1 }, { a: 2 }))
      Assert.isFalse(Record.makeEquivalence(Equivalence.strictEqual<number>())({ a: 1 }, { b: 1 }))
      const noPrototypeObject = Object.create(null)
      Assert.isFalse(Record.makeEquivalence(Equivalence.strictEqual<number>())(noPrototypeObject, { b: 1 }))
    })

    it("mapKeys", () => {
      Assert.equals(pipe({ a: 1, b: 2, [symA]: null }, Record.mapKeys((key) => key.toUpperCase())), {
        A: 1,
        B: 2
      })
    })

    it("mapEntries", () => {
      Assert.equals(pipe(stringRecord, Record.mapEntries((a, key) => [key.toUpperCase(), a + 1])), { A: 2 })
    })

    describe("findFirst", () => {
      it("refinement/predicate", () => {
        const record = {
          a: 1,
          b: 2,
          c: 1
        }
        Assert.some(pipe(record, Record.findFirst((v) => v < 2)), ["a", 1])
        Assert.some(pipe(record, Record.findFirst((v, k) => v < 2 && k !== "a")), ["c", 1])
        Assert.isNone(
          pipe(record, Record.findFirst((v) => v > 2))
        )
        Assert.some(Record.findFirst(record, (v) => v < 2), ["a", 1])
        Assert.some(Record.findFirst(makeChangingRecord(), (v): v is string => typeof v === "string"), ["a", "ready"])
      })
    })
  })
})
