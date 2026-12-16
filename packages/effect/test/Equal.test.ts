import * as Equal from "effect/Equal"
import * as Hash from "effect/Hash"
import * as HashMap from "effect/HashMap"
import * as Option from "effect/Option"
import { Assert } from "effect/testing"
import { Window } from "happy-dom"
import { describe, it, vi } from "vitest"

class Key implements Equal.Equal, Hash.Hash {
  constructor(readonly group: string) {}

  [Equal.symbol](that: unknown) {
    return that instanceof Key && this.group === that.group
  }

  [Hash.symbol]() {
    return 0
  }
}

describe("Equal.equals", () => {
  it("does not cache an equality found through a provisional circular pair", () => {
    interface Child {
      parent?: Parent
    }

    class Parent implements Hash.Hash {
      constructor(readonly child: Child, readonly x: number, readonly y: number) {}

      [Hash.symbol](): number {
        return 0
      }
    }

    const p: Child = {}
    const q: Child = {}
    const a = new Parent(p, 1, 2)
    const b = new Parent(q, 2, 1)
    p.parent = a
    q.parent = b

    Assert.isFalse(Equal.equals(a, b))
    Assert.isFalse(Equal.equals(p, q))
  })

  describe("cyclic values", () => {
    class GraphNode implements Hash.Hash {
      v: number
      a: unknown = undefined
      b: unknown = undefined
      constructor(v: number) {
        this.v = v
      }
      [Hash.symbol](): number {
        return 0
      }
    }

    type Spec = ReadonlyArray<{ readonly v: number; readonly a: number; readonly b: number }>

    const graph = (spec: Spec): Array<GraphNode> => {
      const nodes = spec.map(({ v }) => new GraphNode(v))
      spec.forEach(({ a, b }, i) => {
        nodes[i].a = nodes[a]
        nodes[i].b = nodes[b]
      })
      return nodes
    }

    it("does not let an earlier comparison change a later result", () => {
      const [, n2] = graph([{ v: 1, a: 1, b: 0 }, { v: 1, a: 0, b: 0 }])
      const [m0, m1] = graph([{ v: 1, a: 1, b: 1 }, { v: 1, a: 1, b: 0 }])
      Equal.equals(n2, m1)
      Assert.isTrue(Equal.equals({ w: n2, k: 1 }, { w: m0, k: 1 }))
    })

    it("assumes cycles equal pair by pair", () => {
      const [loop] = graph([{ v: 0, a: 0, b: 0 }])
      const [, entry] = graph([{ v: 0, a: 0, b: 0 }, { v: 0, a: 0, b: 0 }])
      Assert.isTrue(Equal.equals(loop, entry))
      const [, p1] = graph([{ v: 1, a: 0, b: 0 }, { v: 0, a: 0, b: 0 }])
      const [, q1] = graph([{ v: 1, a: 1, b: 0 }, { v: 0, a: 0, b: 0 }])
      Assert.isFalse(Equal.equals(p1, q1))
    })

    it("keeps differently unrolled plain cycles consistent with Hash and HashMap", () => {
      const makeRing = (size: number) => {
        const nodes: Array<{ next?: unknown }> = Array.from({ length: size }, () => ({}))
        for (let i = 0; i < size; i++) nodes[i].next = nodes[(i + 1) % size]
        return nodes[0]
      }
      const makeShared = (size: number) => {
        const a = makeRing(size)
        return [a, { next: a.next }] as const
      }
      const k = Symbol("x")
      const j = Symbol("x")
      const wrap = (v: object) => ({ [k]: v, [j]: v })

      const pairs = [
        () => [makeRing(1), makeRing(2)] as const,
        () => [makeRing(37), makeRing(41)] as const,
        () => {
          const a: Array<unknown> = []
          a.push(a)
          const b1: Array<unknown> = []
          b1.push([b1])
          return [a, b1] as const
        },
        () => makeShared(2),
        () => {
          const [a, b] = makeShared(1)
          return [wrap(a), wrap(b)] as const
        }
      ]
      for (const make of pairs) {
        for (const prehash of ["none", "left", "right", "both"] as const) {
          const [a, b] = make()
          if (prehash === "left" || prehash === "both") Hash.hash(a)
          if (prehash === "right" || prehash === "both") Hash.hash(b)
          Assert.isFalse(Equal.equals(a, b), prehash)
          Assert.isFalse(Equal.equals(b, a), prehash)
          Assert.isFalse(HashMap.has(HashMap.make([a, 1]), b), prehash)
        }
      }
    })

    it("agrees with bisimilarity on random cyclic graphs", () => {
      // Compute the greatest bisimulation by eliminating invalid pairs.
      const bisimilar = (left: Spec, right: Spec): ReadonlyArray<ReadonlyArray<boolean>> => {
        const related = left.map((l) => right.map((r) => l.v === r.v))
        let changed = true
        while (changed) {
          changed = false
          left.forEach((l, i) =>
            right.forEach((r, j) => {
              if (related[i][j] && !(related[l.a][r.a] && related[l.b][r.b])) {
                related[i][j] = false
                changed = true
              }
            })
          )
        }
        return related
      }
      let seed = 1
      const random = (n: number): number => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
        return (seed >>> 16) % n
      }
      const randomSpec = (): Spec => {
        const size = 1 + random(4)
        return Array.from({ length: size }, () => ({ v: random(2), a: random(size), b: random(size) }))
      }
      const disagreements: Array<string> = []
      for (let run = 0; run < 500; run++) {
        const left = randomSpec()
        const right = randomSpec()
        const expected = bisimilar(left, right)
        for (let x = 0; x < left.length; x++) {
          for (let y = 0; y < right.length; y++) {
            if (Equal.equals(graph(left)[x], graph(right)[y]) !== expected[x][y]) {
              disagreements.push(`${JSON.stringify(left)}[${x}] vs ${JSON.stringify(right)}[${y}]`)
            }
          }
        }
      }
      Assert.equals(disagreements, [])
    })
  })

  describe("plain objects", () => {
    it("should return true for structurally identical objects (structural equality)", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should return true for same reference", () => {
      const obj = { a: 1, b: 2 }
      Assert.isTrue(Equal.equals(obj, obj))
    })

    it("should return true for empty objects", () => {
      Assert.isTrue(Equal.equals({}, {}))
    })

    it("should return false for objects with different values", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 3 }
      Assert.isFalse(Equal.equals(obj1, obj2))
    })

    it("should return false for objects with different keys", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, c: 2 }
      Assert.isFalse(Equal.equals(obj1, obj2))
    })

    it("reads fresh plain objects once and avoids exponential traversal on shared acyclic graphs", () => {
      let reads = 0
      const leaf = () => ({
        get v() {
          reads++
          return 1
        }
      })
      const dag = (tag: number) => {
        let node: unknown = leaf()
        for (let i = 0; i < 14; i++) node = { l: node, r: node }
        return { dag: node, tag }
      }

      Assert.isTrue(Equal.equals(leaf(), leaf()))
      Assert.strictEquals(reads, 2)

      reads = 0
      Assert.isFalse(Equal.equals(dag(0), dag(1)))
      Assert.strictEquals(reads, 2)

      reads = 0
      Assert.isTrue(Equal.equals(dag(0), dag(0)))
      Assert.strictEquals(reads, 2)

      reads = 0
      let a: unknown = leaf(), b1: unknown = leaf(), b2: unknown = leaf()
      for (let i = 0; i < 14; i++) {
        a = { l: a, r: a }
        ;[b1, b2] = [{ l: b1, r: b2 }, { l: b2, r: b1 }]
      }
      Assert.isTrue(Equal.equals(a, b1))
      Assert.strictEquals(reads, 4)
    })

    it("does not equate plain objects with built-ins that override constructor", () => {
      const record = { constructor: Object }
      const set = Object.assign(new Set(), record)
      Assert.isFalse(Equal.equals(record, set))
      Assert.isFalse(Equal.equals(set, record))
    })

    it("includes inherited properties on objects with custom plain prototypes", () => {
      const p1 = Object.create({ type: "p" })
      const p2 = Object.create({ type: "p" })
      const q = Object.create({ type: "q" })
      Assert.isTrue(Equal.equals(p1, p2))
      Assert.strictEquals(Hash.hash(p1), Hash.hash(p2))
      Assert.isFalse(Equal.equals(p1, q))
      Assert.isFalse(Equal.equals(p1, {}))
    })

    // The protocol keys are strings, so data can carry them without implementing the protocols.
    it("should compare non-callable protocol keys as data", () => {
      for (const key of [Equal.symbol, Hash.symbol]) {
        Assert.isTrue(Equal.equals({ [key]: "v1" }, { [key]: "v1" }), key)
        Assert.isFalse(Equal.equals({ [key]: "v1" }, { [key]: "v2" }), key)
      }
      Assert.isFalse(Equal.isEqual({ [Equal.symbol]: "v1" }))
      Assert.isTrue(Equal.isEqual(new Key("a")))
    })

    describe("symbol properties", () => {
      it("should return true for objects with identical symbol keys and values", () => {
        const sym1 = Symbol("test")
        const sym2 = Symbol("other")
        const obj1 = { [sym1]: 1, [sym2]: 2 }
        const obj2 = { [sym1]: 1, [sym2]: 2 }
        Assert.isTrue(Equal.equals(obj1, obj2))
      })

      it("should return false for objects with different symbol keys", () => {
        const sym1 = Symbol("test")
        const sym2 = Symbol("test") // Different symbol with same description
        const obj1 = { [sym1]: 1 }
        const obj2 = { [sym2]: 1 }
        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should return false for objects with different symbol values", () => {
        const sym = Symbol("test")
        const obj1 = { [sym]: 1 }
        const obj2 = { [sym]: 2 }
        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should return true for objects with mixed string and symbol keys", () => {
        const sym = Symbol("test")
        const obj1 = { a: 1, [sym]: 2 }
        const obj2 = { a: 1, [sym]: 2 }
        Assert.isTrue(Equal.equals(obj1, obj2))
      })

      it("should return false when one object has symbol keys and the other doesn't", () => {
        const sym = Symbol("test")
        const obj1 = { a: 1, [sym]: 2 }
        const obj2 = { a: 1 }
        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should consider non-enumerable symbol properties", () => {
        const sym1 = Symbol("enumerable")
        const sym2 = Symbol("non-enumerable")
        const obj1: any = { a: 1 }
        const obj2: any = { a: 1 }

        // Add enumerable symbol property
        obj1[sym1] = "visible"
        obj2[sym1] = "visible"

        // Add non-enumerable symbol property with same value
        Object.defineProperty(obj1, sym2, { value: "hidden", enumerable: false })
        Object.defineProperty(obj2, sym2, { value: "hidden", enumerable: false })

        Assert.isTrue(Equal.equals(obj1, obj2))
      })

      it("should consider non-enumerable symbol properties even when they differ", () => {
        const sym1 = Symbol("enumerable")
        const sym2 = Symbol("non-enumerable")
        const obj1: any = { a: 1 }
        const obj2: any = { a: 1 }

        // Add same enumerable symbol property
        obj1[sym1] = "visible"
        obj2[sym1] = "visible"

        // Add non-enumerable symbol properties with different values
        Object.defineProperty(obj1, sym2, { value: "hidden1", enumerable: false })
        Object.defineProperty(obj2, sym2, { value: "hidden2", enumerable: false })

        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should consider enumerable symbol properties even when string properties are the same", () => {
        const sym = Symbol("test")
        const obj1: any = { a: 1, b: 2 }
        const obj2: any = { a: 1, b: 2 }

        obj1[sym] = "different"
        obj2[sym] = "values"

        Assert.isFalse(Equal.equals(obj1, obj2))
      })
    })

    describe("non-enumerable properties", () => {
      it("should handle non-enumerable string properties correctly", () => {
        const obj1 = { a: 1 }
        const obj2 = { a: 1 }

        Object.defineProperty(obj1, "hidden", { value: "secret", enumerable: false })
        Object.defineProperty(obj2, "hidden", { value: "secret", enumerable: false })

        Assert.isTrue(Equal.equals(obj1, obj2))
      })

      it("should consider non-enumerable string properties even when they differ", () => {
        const obj1 = { a: 1 }
        const obj2 = { a: 1 }

        Object.defineProperty(obj1, "hidden", { value: "secret1", enumerable: false })
        Object.defineProperty(obj2, "hidden", { value: "secret2", enumerable: false })

        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should consider enumerable properties and non-enumerable ones", () => {
        const obj1: any = { a: 1 }
        const obj2: any = { a: 1 }

        // Add same enumerable property
        obj1.b = 2
        obj2.b = 2

        // Add different non-enumerable properties (should be considered)
        Object.defineProperty(obj1, "hidden", { value: "secret1", enumerable: false })
        Object.defineProperty(obj2, "hidden", { value: "secret2", enumerable: false })

        Assert.isFalse(Equal.equals(obj1, obj2))
      })
    })

    describe("hash consistency with symbol properties", () => {
      it("should produce same hash for objects with identical symbol keys and values", () => {
        const sym1 = Symbol("test")
        const sym2 = Symbol("other")
        const obj1 = { [sym1]: 1, [sym2]: 2 }
        const obj2 = { [sym1]: 1, [sym2]: 2 }

        Assert.strictEquals(Hash.hash(obj1), Hash.hash(obj2))
        Assert.isTrue(Equal.equals(obj1, obj2))
      })

      it("should produce different hash for symbols with different descriptions", () => {
        const sym1 = Symbol("first")
        const sym2 = Symbol("second")
        const obj1 = { [sym1]: 1 }
        const obj2 = { [sym2]: 1 }

        Assert.notStrictEquals(Hash.hash(obj1), Hash.hash(obj2))
        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should produce different hash for objects with different symbol values", () => {
        const sym = Symbol("test")
        const obj1 = { [sym]: 1 }
        const obj2 = { [sym]: 2 }

        Assert.notStrictEquals(Hash.hash(obj1), Hash.hash(obj2))
        Assert.isFalse(Equal.equals(obj1, obj2))
      })

      it("should produce same hash for objects with mixed string and symbol keys", () => {
        const sym = Symbol("test")
        const obj1 = { a: 1, [sym]: 2 }
        const obj2 = { a: 1, [sym]: 2 }

        Assert.strictEquals(Hash.hash(obj1), Hash.hash(obj2))
        Assert.isTrue(Equal.equals(obj1, obj2))
      })

      it("should consider non-enumerable symbol properties in hash calculation", () => {
        const sym1 = Symbol("enumerable")
        const sym2 = Symbol("non-enumerable")
        const obj1: any = { a: 1 }
        const obj2: any = { a: 1 }

        // Add same enumerable symbol property
        obj1[sym1] = "visible"
        obj2[sym1] = "visible"

        // Add different non-enumerable symbol properties
        Object.defineProperty(obj1, sym2, { value: "hidden1", enumerable: false })
        Object.defineProperty(obj2, sym2, { value: "hidden2", enumerable: false })

        Assert.notStrictEquals(Hash.hash(obj1), Hash.hash(obj2))
        Assert.isFalse(Equal.equals(obj1, obj2))
      })
    })
  })

  describe("plain arrays", () => {
    it("should return true for structurally identical arrays (structural equality)", () => {
      const arr1 = [1, 2, 3]
      const arr2 = [1, 2, 3]
      Assert.isTrue(Equal.equals(arr1, arr2))
    })

    it("should return true for same reference", () => {
      const arr = [1, 2, 3]
      Assert.isTrue(Equal.equals(arr, arr))
    })

    it("should return true for empty arrays", () => {
      Assert.isTrue(Equal.equals([], []))
    })

    it("should return false for arrays with different elements", () => {
      const arr1 = [1, 2, 3]
      const arr2 = [1, 2, 4]
      Assert.isFalse(Equal.equals(arr1, arr2))
    })

    it("should return false for arrays with different lengths", () => {
      const arr1 = [1, 2, 3]
      const arr2 = [1, 2]
      Assert.isFalse(Equal.equals(arr1, arr2))
    })

    it("compares arrays by index consistently while keeping Hash.array iterable-based", () => {
      const a = Object.assign([1], {
        *[Symbol.iterator]() {
          yield 2
        }
      })
      Assert.isTrue(Equal.equals(a, [1]))
      Assert.strictEquals(Hash.hash(a), Hash.hash([1]))
      Assert.isTrue(Equal.equals(a, [1]))
      Assert.strictEquals(Hash.array(a), Hash.array([...a]))
    })

    it("distinguishes sparse array holes from explicit undefined elements", () => {
      const sparse = () => {
        const arr = [1, 2, 3]
        delete arr[1]
        return arr
      }
      Assert.isFalse(Equal.equals(sparse(), [1, undefined, 3]))
      Assert.isTrue(Equal.equals(sparse(), sparse()))
      Assert.strictEquals(Hash.hash(sparse()), Hash.hash(sparse()))
    })
  })

  describe("primitives", () => {
    it("should work correctly for numbers", () => {
      Assert.isTrue(Equal.equals(42, 42))
      Assert.isFalse(Equal.equals(42, 43))
    })

    it("should work correctly for strings", () => {
      Assert.isTrue(Equal.equals("hello", "hello"))
      Assert.isFalse(Equal.equals("hello", "world"))
    })

    it("should work correctly for booleans", () => {
      Assert.isTrue(Equal.equals(true, true))
      Assert.isTrue(Equal.equals(false, false))
      Assert.isFalse(Equal.equals(true, false))
    })

    it("should work correctly for null and undefined", () => {
      Assert.isTrue(Equal.equals(null, null))
      Assert.isTrue(Equal.equals(undefined, undefined))
      Assert.isFalse(Equal.equals(null, undefined))
    })
  })

  describe("Date objects", () => {
    it("should compare dates by ISO string", () => {
      const date1 = new Date("2023-01-01T00:00:00.000Z")
      const date2 = new Date("2023-01-01T00:00:00.000Z")
      Assert.isTrue(Equal.equals(date1, date2))
    })

    it("should return false for different dates", () => {
      const date1 = new Date("2023-01-01T00:00:00.000Z")
      const date2 = new Date("2023-01-02T00:00:00.000Z")
      Assert.isFalse(Equal.equals(date1, date2))
    })

    it("should compare invalid dates without throwing", () => {
      Assert.isTrue(Equal.equals(new Date(NaN), new Date(NaN)))
    })

    it("keeps dates with custom methods consistent with Hash", () => {
      const customIso = Object.assign(new Date(0), { toISOString: () => "custom" })
      const plain = new Date(0)
      Assert.isFalse(Equal.equals(customIso, plain))
      Assert.isFalse(Equal.equals(plain, customIso))
      Assert.notStrictEquals(Hash.hash(customIso), Hash.hash(plain))

      const customTime = Object.assign(new Date(0), { getTime: () => 1000 })
      const later = new Date(1000)
      Assert.isFalse(Equal.equals(customTime, later))
      Assert.isFalse(Equal.equals(later, customTime))
      Assert.notStrictEquals(Hash.hash(customTime), Hash.hash(later))
    })
  })

  describe("ArrayBuffer objects", () => {
    const make = (Buffer: typeof ArrayBuffer | typeof SharedArrayBuffer, bytes: ReadonlyArray<number>) => {
      const buffer = new Buffer(bytes.length)
      new Uint8Array(buffer).set(bytes)
      return buffer
    }

    it("should compare bytes", () => {
      for (const Buffer of [ArrayBuffer, SharedArrayBuffer]) {
        Assert.isTrue(Equal.equals(make(Buffer, [1, 2]), make(Buffer, [1, 2])))
        Assert.isFalse(Equal.equals(make(Buffer, [1, 2]), make(Buffer, [9, 9])))
      }
    })

    it("should not equal views or other buffer kinds with the same bytes", () => {
      const buffer = make(ArrayBuffer, [1, 2])
      for (const other of [new Uint8Array(buffer), make(SharedArrayBuffer, [1, 2])]) {
        Assert.isFalse(Equal.equals(buffer, other))
        Assert.isFalse(Equal.equals(other, buffer))
      }
    })

    it("should compare detached buffers by reference", () => {
      const self = new ArrayBuffer(2)
      const that = new ArrayBuffer(2)
      structuredClone(self, { transfer: [self] })
      structuredClone(that, { transfer: [that] })
      Assert.isFalse(Equal.equals(self, that))
    })
  })

  describe("DataView objects", () => {
    it("should compare viewed bytes", () => {
      const self = new DataView(Uint8Array.of(1).buffer)
      const that = new DataView(Uint8Array.of(2).buffer)
      Assert.isFalse(Equal.equals(self, that))
    })
  })

  describe("Effect data structures", () => {
    it("should work with HashMap (implements Equal interface)", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.make(["a", 1], ["b", 2])
      Assert.isTrue(Equal.equals(map1, map2))
    })

    it("should work with Option (implements Equal interface)", () => {
      const opt1 = Option.some(42)
      const opt2 = Option.some(42)
      Assert.isTrue(Equal.equals(opt1, opt2))
    })

    it("HashMap should not equal plain objects", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      const obj = { a: 1, b: 2 }
      Assert.isFalse(Equal.equals(map, obj))
    })
  })

  describe("custom Equal implementations", () => {
    class CustomPoint implements Equal.Equal {
      constructor(readonly x: number, readonly y: number) {}

      [Equal.symbol](that: Equal.Equal): boolean {
        return that instanceof CustomPoint &&
          this.x === that.x &&
          this.y === that.y
      }

      [Hash.symbol](): number {
        return 0
      }
    }

    it("should work with custom Equal implementation", () => {
      const point1 = new CustomPoint(1, 2)
      const point2 = new CustomPoint(1, 2)
      Assert.isTrue(Equal.equals(point1, point2))
    })

    it("respects Hash-only implementations using reference hashing", () => {
      class RefHashed implements Hash.Hash {
        constructor(readonly x: number) {}
        [Hash.symbol](): number {
          return Hash.random(this)
        }
      }

      const a = new RefHashed(1)
      const b = new RefHashed(1)
      Assert.isTrue(Equal.equals(a, a))
      Assert.isFalse(Equal.equals(a, b))
      Assert.isFalse(Equal.equals(a, { x: 1 }))
      Assert.isFalse(Equal.equals({ x: 1 }, a))
    })

    it("clears visited state when a custom Equal throws", () => {
      let throws = true
      class Flaky implements Equal.Equal {
        constructor(readonly id: number) {}

        [Equal.symbol](that: Equal.Equal): boolean {
          if (throws) throw new Error("boom")
          return that instanceof Flaky && this.id === that.id
        }

        [Hash.symbol](): number {
          return 0
        }
      }

      const x = { k: new Flaky(1) }
      const y = { k: new Flaky(2) }
      Assert.throws(() => Equal.equals(x, y))
      throws = false
      Assert.isFalse(Equal.equals(x, y))
      Assert.isTrue(Equal.equals(x, { k: new Flaky(1) }))
    })
  })

  describe("nested structures", () => {
    it("should return true for nested objects (deep structural equality)", () => {
      const obj1 = { a: { b: 1 }, c: [1, 2] }
      const obj2 = { a: { b: 1 }, c: [1, 2] }
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should return true for nested arrays (deep structural equality)", () => {
      const arr1 = [[1, 2], [3, 4]]
      const arr2 = [[1, 2], [3, 4]]
      Assert.isTrue(Equal.equals(arr1, arr2))
    })

    it("should return false for nested objects with different values", () => {
      const obj1 = { a: { b: 1 }, c: [1, 2] }
      const obj2 = { a: { b: 2 }, c: [1, 2] }
      Assert.isFalse(Equal.equals(obj1, obj2))
    })

    it("should return false for nested arrays with different values", () => {
      const arr1 = [[1, 2], [3, 4]]
      const arr2 = [[1, 3], [3, 4]]
      Assert.isFalse(Equal.equals(arr1, arr2))
    })
  })

  describe("special values", () => {
    describe("NaN", () => {
      it("should handle NaN correctly (structural equality - NaN equals NaN)", () => {
        Assert.isTrue(Equal.equals(NaN, NaN))
      })

      it("should return false when comparing NaN with regular numbers", () => {
        Assert.isFalse(Equal.equals(NaN, 0))
        Assert.isFalse(Equal.equals(NaN, 42))
        Assert.isFalse(Equal.equals(42, NaN))
      })

      it("should return false when comparing NaN with Infinity", () => {
        Assert.isFalse(Equal.equals(NaN, Infinity))
        Assert.isFalse(Equal.equals(NaN, -Infinity))
        Assert.isFalse(Equal.equals(Infinity, NaN))
        Assert.isFalse(Equal.equals(-Infinity, NaN))
      })

      it("should handle NaN in arrays", () => {
        Assert.isTrue(Equal.equals([NaN], [NaN]))
        Assert.isTrue(Equal.equals([NaN, 1], [NaN, 1]))
        Assert.isFalse(Equal.equals([NaN, 1], [NaN, 2]))
        Assert.isFalse(Equal.equals([NaN], [Infinity]))
      })

      it("should handle NaN in objects", () => {
        Assert.isTrue(Equal.equals({ a: NaN }, { a: NaN }))
        Assert.isTrue(Equal.equals({ a: NaN, b: 1 }, { a: NaN, b: 1 }))
        Assert.isFalse(Equal.equals({ a: NaN }, { a: Infinity }))
        Assert.isFalse(Equal.equals({ a: NaN }, { a: 42 }))
      })

      it("should handle NaN in nested structures", () => {
        Assert.isTrue(Equal.equals({ arr: [NaN] }, { arr: [NaN] }))
        Assert.isTrue(Equal.equals([{ val: NaN }], [{ val: NaN }]))
        Assert.isTrue(Equal.equals({ nested: { deep: NaN } }, { nested: { deep: NaN } }))
        Assert.isFalse(Equal.equals({ arr: [NaN] }, { arr: [Infinity] }))
      })
    })

    describe("Infinity", () => {
      it("should handle Infinity correctly (structural equality)", () => {
        Assert.isTrue(Equal.equals(Infinity, Infinity))
      })

      it("should return false when comparing Infinity with regular numbers", () => {
        Assert.isFalse(Equal.equals(Infinity, 0))
        Assert.isFalse(Equal.equals(Infinity, 42))
        Assert.isFalse(Equal.equals(42, Infinity))
        Assert.isFalse(Equal.equals(Infinity, Number.MAX_VALUE))
      })

      it("should return false when comparing Infinity with -Infinity", () => {
        Assert.isFalse(Equal.equals(Infinity, -Infinity))
        Assert.isFalse(Equal.equals(-Infinity, Infinity))
      })

      it("should handle Infinity in arrays", () => {
        Assert.isTrue(Equal.equals([Infinity], [Infinity]))
        Assert.isTrue(Equal.equals([Infinity, 1], [Infinity, 1]))
        Assert.isFalse(Equal.equals([Infinity, 1], [Infinity, 2]))
        Assert.isFalse(Equal.equals([Infinity], [-Infinity]))
      })

      it("should handle Infinity in objects", () => {
        Assert.isTrue(Equal.equals({ a: Infinity }, { a: Infinity }))
        Assert.isTrue(Equal.equals({ a: Infinity, b: 1 }, { a: Infinity, b: 1 }))
        Assert.isFalse(Equal.equals({ a: Infinity }, { a: -Infinity }))
        Assert.isFalse(Equal.equals({ a: Infinity }, { a: 42 }))
      })

      it("should handle Infinity in nested structures", () => {
        Assert.isTrue(Equal.equals({ arr: [Infinity] }, { arr: [Infinity] }))
        Assert.isTrue(Equal.equals([{ val: Infinity }], [{ val: Infinity }]))
        Assert.isTrue(Equal.equals({ nested: { deep: Infinity } }, { nested: { deep: Infinity } }))
        Assert.isFalse(Equal.equals({ arr: [Infinity] }, { arr: [-Infinity] }))
      })
    })

    describe("-Infinity", () => {
      it("should handle -Infinity correctly (structural equality)", () => {
        Assert.isTrue(Equal.equals(-Infinity, -Infinity))
      })

      it("should return false when comparing -Infinity with regular numbers", () => {
        Assert.isFalse(Equal.equals(-Infinity, 0))
        Assert.isFalse(Equal.equals(-Infinity, -42))
        Assert.isFalse(Equal.equals(-42, -Infinity))
        Assert.isFalse(Equal.equals(-Infinity, Number.MIN_VALUE))
      })

      it("should handle -Infinity in arrays", () => {
        Assert.isTrue(Equal.equals([-Infinity], [-Infinity]))
        Assert.isTrue(Equal.equals([-Infinity, 1], [-Infinity, 1]))
        Assert.isFalse(Equal.equals([-Infinity, 1], [-Infinity, 2]))
        Assert.isFalse(Equal.equals([-Infinity], [Infinity]))
      })

      it("should handle -Infinity in objects", () => {
        Assert.isTrue(Equal.equals({ a: -Infinity }, { a: -Infinity }))
        Assert.isTrue(Equal.equals({ a: -Infinity, b: 1 }, { a: -Infinity, b: 1 }))
        Assert.isFalse(Equal.equals({ a: -Infinity }, { a: Infinity }))
        Assert.isFalse(Equal.equals({ a: -Infinity }, { a: -42 }))
      })

      it("should handle -Infinity in nested structures", () => {
        Assert.isTrue(Equal.equals({ arr: [-Infinity] }, { arr: [-Infinity] }))
        Assert.isTrue(Equal.equals([{ val: -Infinity }], [{ val: -Infinity }]))
        Assert.isTrue(Equal.equals({ nested: { deep: -Infinity } }, { nested: { deep: -Infinity } }))
        Assert.isFalse(Equal.equals({ arr: [-Infinity] }, { arr: [Infinity] }))
      })
    })

    describe("mixed special values", () => {
      it("should handle arrays with multiple special values", () => {
        Assert.isTrue(Equal.equals([NaN, Infinity, -Infinity], [NaN, Infinity, -Infinity]))
        Assert.isFalse(Equal.equals([NaN, Infinity], [Infinity, NaN])) // order matters
        Assert.isTrue(Equal.equals([NaN, Infinity, 0], [NaN, Infinity, 0]))
      })

      it("should handle objects with multiple special values", () => {
        Assert.isTrue(Equal.equals(
          { nan: NaN, inf: Infinity, negInf: -Infinity },
          { nan: NaN, inf: Infinity, negInf: -Infinity }
        ))
        Assert.isFalse(Equal.equals(
          { nan: NaN, inf: Infinity },
          { nan: NaN, inf: -Infinity }
        ))
      })

      it("should handle complex nested structures with special values", () => {
        const obj1 = {
          data: [
            { value: NaN, meta: { type: "special" } },
            { value: Infinity, meta: { type: "infinite" } },
            { value: -Infinity, meta: { type: "negative-infinite" } }
          ]
        }
        const obj2 = {
          data: [
            { value: NaN, meta: { type: "special" } },
            { value: Infinity, meta: { type: "infinite" } },
            { value: -Infinity, meta: { type: "negative-infinite" } }
          ]
        }
        const obj3 = {
          data: [
            { value: NaN, meta: { type: "special" } },
            { value: -Infinity, meta: { type: "infinite" } }, // swapped values
            { value: Infinity, meta: { type: "negative-infinite" } }
          ]
        }

        Assert.isTrue(Equal.equals(obj1, obj2))
        Assert.isFalse(Equal.equals(obj1, obj3))
      })
    })

    describe("zero values", () => {
      it("should handle -0 and +0 correctly", () => {
        Assert.isTrue(Equal.equals(-0, +0))
        Assert.isTrue(Equal.equals(0, -0))
        Assert.isTrue(Equal.equals(+0, -0))
      })

      it("should handle zero values in arrays", () => {
        Assert.isTrue(Equal.equals([-0], [+0]))
        Assert.isTrue(Equal.equals([0], [-0]))
        Assert.isTrue(Equal.equals([-0, 1], [+0, 1]))
      })

      it("should handle zero values in objects", () => {
        Assert.isTrue(Equal.equals({ a: -0 }, { a: +0 }))
        Assert.isTrue(Equal.equals({ a: 0 }, { a: -0 }))
      })
    })
  })

  describe("JavaScript Map", () => {
    it("should return true for structurally identical maps", () => {
      const map1 = new Map([["a", 1], ["b", 2]])
      const map2 = new Map([["a", 1], ["b", 2]])
      const map3 = new Map([["b", 2], ["a", 1]])
      Assert.isTrue(Equal.equals(map1, map2))
      Assert.isTrue(Equal.equals(map1, map3))
    })

    it("should return true for same reference", () => {
      const map = new Map([["a", 1]])
      Assert.isTrue(Equal.equals(map, map))
    })

    it("should return true for empty maps", () => {
      Assert.isTrue(Equal.equals(new Map(), new Map()))
    })

    it("should return false for maps with different values", () => {
      const map1 = new Map([["a", 1], ["b", 2]])
      const map2 = new Map([["a", 1], ["b", 3]])
      Assert.isFalse(Equal.equals(map1, map2))
    })

    it("should return false for maps with different keys", () => {
      const map1 = new Map([["a", 1], ["b", 2]])
      const map2 = new Map([["a", 1], ["c", 2]])
      Assert.isFalse(Equal.equals(map1, map2))
    })

    it("should return false for maps with different sizes", () => {
      const map1 = new Map([["a", 1], ["b", 2]])
      const map2 = new Map([["a", 1]])
      Assert.isFalse(Equal.equals(map1, map2))
    })

    it("should handle maps with object keys", () => {
      const key1 = { id: 1 }
      const key2 = { id: 1 }
      const map1 = new Map()
      map1.set(key1, "value1")
      map1.set({ nested: { x: 1 } }, "value2")

      const map2 = new Map()
      map2.set(key2, "value1")
      map2.set({ nested: { x: 1 } }, "value2")

      Assert.isTrue(Equal.equals(map1, map2))
    })

    it("should handle maps with object values", () => {
      const map1 = new Map([["a", { x: 1 }], ["b", { y: [1, 2] }]])
      const map2 = new Map([["a", { x: 1 }], ["b", { y: [1, 2] }]])
      Assert.isTrue(Equal.equals(map1, map2))
    })

    it("should handle nested maps", () => {
      const inner1 = new Map([["x", 1]])
      const inner2 = new Map([["x", 1]])
      const map1 = new Map([["nested", inner1]])
      const map2 = new Map([["nested", inner2]])
      Assert.isTrue(Equal.equals(map1, map2))
    })

    it("should handle maps with special values", () => {
      const map1 = new Map([[NaN, "nan"], [Infinity, "inf"], [-Infinity, "neginf"]])
      const map2 = new Map([[NaN, "nan"], [Infinity, "inf"], [-Infinity, "neginf"]])
      Assert.isTrue(Equal.equals(map1, map2))
    })
  })

  describe("JavaScript Set", () => {
    it("should return true for structurally identical sets", () => {
      const set1 = new Set([1, 2, 3])
      const set2 = new Set([1, 2, 3])
      Assert.isTrue(Equal.equals(set1, set2))
    })

    it("should return true for same reference", () => {
      const set = new Set([1, 2, 3])
      Assert.isTrue(Equal.equals(set, set))
    })

    it("should return true for empty sets", () => {
      Assert.isTrue(Equal.equals(new Set(), new Set()))
    })

    it("should return false for sets with different elements", () => {
      const set1 = new Set([1, 2, 3])
      const set2 = new Set([1, 2, 4])
      Assert.isFalse(Equal.equals(set1, set2))
    })

    it("should return false for sets with different sizes", () => {
      const set1 = new Set([1, 2, 3])
      const set2 = new Set([1, 2])
      Assert.isFalse(Equal.equals(set1, set2))
    })

    it("should return true for sets with same elements in different insertion order", () => {
      const set1 = new Set([1, 2, 3])
      const set2 = new Set([3, 1, 2])
      Assert.isTrue(Equal.equals(set1, set2))
    })

    it("should handle sets with object elements", () => {
      const set1 = new Set([{ x: 1 }, { y: 2 }])
      const set2 = new Set([{ x: 1 }, { y: 2 }])
      Assert.isTrue(Equal.equals(set1, set2))
    })

    it("should handle nested sets", () => {
      const inner1 = new Set([1, 2])
      const inner2 = new Set([1, 2])
      const set1 = new Set([inner1, "other"])
      const set2 = new Set([inner2, "other"])
      Assert.isTrue(Equal.equals(set1, set2))
    })

    it("should handle sets with special values", () => {
      const set1 = new Set([NaN, Infinity, -Infinity])
      const set2 = new Set([NaN, Infinity, -Infinity])
      Assert.isTrue(Equal.equals(set1, set2))
    })

    it("should handle sets with array elements", () => {
      const set1 = new Set([[1, 2], [3, 4]])
      const set2 = new Set([[1, 2], [3, 4]])
      Assert.isTrue(Equal.equals(set1, set2))
    })
  })

  describe("Map and Set mixed", () => {
    it("matches Map and Set entries one-to-one", () => {
      const setResult = Equal.equals(
        new Set([new Key("x"), new Key("x")]),
        new Set([new Key("x"), new Key("y")])
      )
      const mapResult = Equal.equals(
        new Map([[new Key("x"), 1], [new Key("x"), 1]]),
        new Map([[new Key("x"), 1], [new Key("y"), 1]])
      )

      Assert.equals([setResult, mapResult], [false, false])
    })

    it("matches colliding Map and Set entries independent of insertion order", () => {
      Assert.isTrue(Equal.equals(
        new Set([new Key("x"), new Key("y")]),
        new Set([new Key("y"), new Key("x")])
      ))
      Assert.isTrue(Equal.equals(
        new Map([[new Key("x"), 1], [new Key("y"), 2]]),
        new Map([[new Key("y"), 2], [new Key("x"), 1]])
      ))
    })

    it("matches cyclic values in colliding Map entries", () => {
      const left: { self?: unknown } = {}
      const right: { self?: unknown } = {}
      left.self = left
      right.self = right

      Assert.isTrue(Equal.equals(
        new Map<Key, unknown>([[new Key("x"), left], [new Key("y"), 1]]),
        new Map<Key, unknown>([[new Key("y"), 1], [new Key("x"), right]])
      ))
    })

    it("should handle objects containing maps and sets", () => {
      const obj1 = {
        map: new Map([["a", 1], ["b", 2]]),
        set: new Set([1, 2, 3]),
        array: [new Map([["x", 1]]), new Set([4, 5])]
      }
      const obj2 = {
        map: new Map([["a", 1], ["b", 2]]),
        set: new Set([1, 2, 3]),
        array: [new Map([["x", 1]]), new Set([4, 5])]
      }
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should return false when Map/Set differ in nested structures", () => {
      const obj1 = {
        map: new Map([["a", 1], ["b", 2]]),
        set: new Set([1, 2, 3])
      }
      const obj2 = {
        map: new Map([["a", 1], ["b", 3]]), // different value
        set: new Set([1, 2, 3])
      }
      Assert.isFalse(Equal.equals(obj1, obj2))
    })
  })

  describe("byReference", () => {
    it("should allow objects to opt out of structural equality", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }

      // Normal structural equality
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Create instance equality version of obj1
      const obj1Instance = Equal.byReference(obj1)
      Assert.isFalse(Equal.equals(obj1Instance, obj2))
      Assert.isTrue(Equal.equals(obj1Instance, obj1Instance))
    })

    it("should work with arrays", () => {
      const arr1 = [1, 2, 3]
      const arr2 = [1, 2, 3]

      // Normal structural equality
      Assert.isTrue(Equal.equals(arr1, arr2))

      // Create instance equality version of arr1
      const arr1Instance = Equal.byReference(arr1)
      Assert.isFalse(Equal.equals(arr1Instance, arr2))
      Assert.isTrue(Equal.equals(arr1Instance, arr1Instance))
    })

    it("should work with Maps", () => {
      const map1 = new Map([["a", 1]])
      const map2 = new Map([["a", 1]])

      // Normal structural equality
      Assert.isTrue(Equal.equals(map1, map2))

      // Create instance equality version of map1
      const map1Instance = Equal.byReference(map1)
      Assert.isFalse(Equal.equals(map1Instance, map2))
      Assert.isTrue(Equal.equals(map1Instance, map1Instance))
    })

    it("should work with Sets", () => {
      const set1 = new Set([1, 2])
      const set2 = new Set([1, 2])

      // Normal structural equality
      Assert.isTrue(Equal.equals(set1, set2))

      // Create instance equality version of set1
      const set1Instance = Equal.byReference(set1)
      Assert.isFalse(Equal.equals(set1Instance, set2))
      Assert.isTrue(Equal.equals(set1Instance, set1Instance))
    })

    it("should return a proxy that behaves like the original object", () => {
      const obj = { a: 1 }
      const result = Equal.byReference(obj)

      // The result should not be the same reference (it's a proxy)
      Assert.notStrictEquals(result, obj)

      // But it should behave the same way
      Assert.strictEquals(result.a, 1)

      // And should support property access
      Assert.strictEquals(result.a, obj.a)
    })

    it("should work when either object is marked for instance equality", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }

      // Create instance equality version of obj2
      const obj2Instance = Equal.byReference(obj2)
      Assert.isFalse(Equal.equals(obj1, obj2Instance))
      Assert.isFalse(Equal.equals(obj2Instance, obj1))
    })

    it("should work with nested structures", () => {
      const obj1 = { a: { b: 1 }, c: [1, 2] }
      const obj2 = { a: { b: 1 }, c: [1, 2] }

      // Normal structural equality
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Create instance equality version of obj1
      const obj1Instance = Equal.byReference(obj1)
      Assert.isFalse(Equal.equals(obj1Instance, obj2))
    })
  })

  describe("byReferenceUnsafe", () => {
    it("uses reference hashing after a structural hash was cached", () => {
      const obj = { value: 1 }
      const structuralHash = Hash.structure(obj)
      Assert.notStrictEquals(structuralHash, 0)
      Assert.strictEquals(Hash.hash(obj), structuralHash)

      const random = vi.spyOn(Math, "random").mockReturnValue(0)
      try {
        Equal.byReferenceUnsafe(obj)
        Assert.strictEquals(Hash.hash(obj), 0)
      } finally {
        random.mockRestore()
      }
    })

    it("should allow objects to opt out of structural equality without proxy", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }

      // Mark obj1 for reference equality (modifies obj1 directly)
      const obj1ByRef = Equal.byReferenceUnsafe(obj1)
      Assert.strictEquals(obj1ByRef, obj1) // Same object, no proxy created
      Assert.isFalse(Equal.equals(obj1ByRef, obj2)) // uses reference equality
      Assert.isTrue(Equal.equals(obj1ByRef, obj1ByRef)) // same reference

      // The original obj1 now uses reference equality
      Assert.isFalse(Equal.equals(obj1, obj2)) // obj1 uses reference equality
    })

    it("should work with arrays", () => {
      const arr1 = [1, 2, 3]
      const arr2 = [1, 2, 3]

      // Mark arr1 for reference equality
      const arr1ByRef = Equal.byReferenceUnsafe(arr1)
      Assert.strictEquals(arr1ByRef, arr1) // Same array, no proxy
      Assert.isFalse(Equal.equals(arr1ByRef, arr2))
      Assert.isTrue(Equal.equals(arr1ByRef, arr1ByRef))
    })

    it("should work with Maps", () => {
      const map1 = new Map([["a", 1]])
      const map2 = new Map([["a", 1]])

      // Mark map1 for reference equality
      const map1ByRef = Equal.byReferenceUnsafe(map1)
      Assert.strictEquals(map1ByRef, map1) // Same map, no proxy
      Assert.isFalse(Equal.equals(map1ByRef, map2))
      Assert.isTrue(Equal.equals(map1ByRef, map1ByRef))
    })

    it("should work with Sets", () => {
      const set1 = new Set([1, 2])
      const set2 = new Set([1, 2])

      // Mark set1 for reference equality
      const set1ByRef = Equal.byReferenceUnsafe(set1)
      Assert.strictEquals(set1ByRef, set1) // Same set, no proxy
      Assert.isFalse(Equal.equals(set1ByRef, set2))
      Assert.isTrue(Equal.equals(set1ByRef, set1ByRef))
    })

    it("should permanently change object equality behavior", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }

      // Mark obj1 for reference equality
      Equal.byReferenceUnsafe(obj1)

      // Now obj1 permanently uses reference equality
      Assert.isFalse(Equal.equals(obj1, obj2))
      Assert.isTrue(Equal.equals(obj1, obj1))
    })

    it("should work when either object is marked for reference equality", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }

      // Mark obj2 for reference equality
      Equal.byReferenceUnsafe(obj2)
      Assert.isFalse(Equal.equals(obj1, obj2))
      Assert.isFalse(Equal.equals(obj2, obj1))
    })

    it("should work with nested structures", () => {
      const obj1 = { a: { b: 1 }, c: [1, 2] }
      const obj2 = { a: { b: 1 }, c: [1, 2] }

      // Mark obj1 for reference equality
      Equal.byReferenceUnsafe(obj1)
      Assert.isFalse(Equal.equals(obj1, obj2))
    })
  })

  describe("Error objects", () => {
    it("should return true for Error objects with same message and additional properties", () => {
      const error1 = new Error("test message")
      ;(error1 as any).code = "TEST_CODE"
      ;(error1 as any).details = { info: "additional details" }

      const error2 = new Error("test message")
      ;(error2 as any).code = "TEST_CODE"
      ;(error2 as any).details = { info: "additional details" }

      // Error objects are now structurally comparable (stack is excluded)
      Assert.isTrue(Equal.equals(error1, error2))
    })

    it("should return false for Error objects with different messages", () => {
      const error1 = new Error("message 1")
      ;(error1 as any).code = "TEST_CODE"

      const error2 = new Error("message 2")
      ;(error2 as any).code = "TEST_CODE"

      Assert.isFalse(Equal.equals(error1, error2))
    })

    it("should work with custom Error classes", () => {
      class CustomError extends Error {
        readonly code: string
        constructor(message: string, code: string) {
          super(message)
          this.name = "CustomError"
          this.code = code
        }
      }

      const error1 = new CustomError("test", "CUSTOM")
      const error2 = new CustomError("test", "CUSTOM")

      // Custom Error objects are now structurally comparable (stack is excluded)
      Assert.isTrue(Equal.equals(error1, error2))
    })

    it("should ignore stack traces when comparing Error objects", () => {
      function createErrorAtDifferentLocation1() {
        return new Error("same message")
      }

      function createErrorAtDifferentLocation2() {
        return new Error("same message")
      }

      const error1 = createErrorAtDifferentLocation1()
      const error2 = createErrorAtDifferentLocation2()

      // Even though stack traces are different, errors should be equal
      Assert.notStrictEquals(error1.stack, error2.stack)
      Assert.isTrue(Equal.equals(error1, error2))
    })

    const withSiteMetadata = (line: number, enumerable: boolean): Error => {
      const error = new Error("same message")
      const metadata = { line, column: line, sourceURL: `file${line}.ts`, originalLine: line, originalColumn: line }
      for (const [key, value] of Object.entries(metadata)) {
        Object.defineProperty(error, key, { value, enumerable, writable: true, configurable: true })
      }
      return error
    }

    it("should ignore non-enumerable construction-site metadata (JavaScriptCore)", () => {
      Assert.isTrue(Equal.equals(withSiteMetadata(1, false), withSiteMetadata(2, false)))
    })

    it("should compare enumerable fields named like construction-site metadata", () => {
      Assert.isFalse(Equal.equals(withSiteMetadata(1, true), withSiteMetadata(2, true)))
    })
  })

  describe("objects with different constructors", () => {
    it("should return true for objects with different constructors but same shape", () => {
      class CustomClass {
        readonly a: number
        readonly b: number
        constructor() {
          this.a = 1
          this.b = 2
        }
      }

      const plainObject = { a: 1, b: 2 }
      const customObject = new CustomClass()
      Assert.isTrue(Equal.equals(plainObject, customObject))
    })

    it("should return true for objects with null prototype", () => {
      const nullProtoObject: any = Object.create(null)
      nullProtoObject.a = 1
      nullProtoObject.b = 2

      const plainObject = { a: 1, b: 2 }
      Assert.isTrue(Equal.equals(nullProtoObject, plainObject))
    })

    it("should return true for objects with different function constructors", () => {
      function Constructor1(this: any) {
        this.a = 1
        this.b = 2
      }

      function Constructor2(this: any) {
        this.a = 1
        this.b = 2
      }

      const obj1 = new (Constructor1 as any)()
      const obj2 = new (Constructor2 as any)()
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should return false when properties differ regardless of constructor", () => {
      class CustomClass1 {
        readonly a: number
        readonly b: number
        constructor() {
          this.a = 1
          this.b = 2
        }
      }

      class CustomClass2 {
        readonly a: number
        readonly b: number
        constructor() {
          this.a = 1
          this.b = 3 // Different value
        }
      }

      const obj1 = new CustomClass1()
      const obj2 = new CustomClass2()
      Assert.isFalse(Equal.equals(obj1, obj2))
    })

    it("should handle mixed constructor types in nested structures", () => {
      class CustomClass {
        readonly inner: { x: number }
        constructor() {
          this.inner = { x: 1 }
        }
      }

      const obj1 = { data: new CustomClass() }
      const obj2 = { data: { inner: { x: 1 } } }
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should include constructor property when it has a meaningful user-defined value", () => {
      const obj1 = { constructor: 10, a: 1 }
      const obj2 = { constructor: 10, a: 1 }
      const obj3 = { constructor: 20, a: 1 }

      // Objects with same constructor value should be equal
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Objects with different constructor values should not be equal
      Assert.isFalse(Equal.equals(obj1, obj3))
      Assert.isFalse(Equal.equals(obj2, obj3))
    })

    it("should include constructor property when it has a meaningful user-defined value from a prototype", () => {
      const obj1 = Object.setPrototypeOf({ a: 1 }, { constructor: 10 })
      const obj2 = Object.setPrototypeOf({ a: 1 }, { constructor: 10 })
      const obj3 = Object.setPrototypeOf({ a: 1 }, { constructor: 20 })

      // Objects with same constructor value should be equal
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Objects with different constructor values should not be equal
      Assert.isFalse(Equal.equals(obj1, obj3))
      Assert.isFalse(Equal.equals(obj2, obj3))
    })

    it("should include constructor property when it has a meaningful user-defined value from a prototype when it is a function", () => {
      const f = () => 10
      const g = () => 10
      const obj1 = Object.setPrototypeOf({ a: 1 }, { constructor: f })
      const obj2 = Object.setPrototypeOf({ a: 1 }, { constructor: f })
      const obj3 = Object.setPrototypeOf({ a: 1 }, { constructor: g })

      // Objects with same constructor value should be equal
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Objects with different constructor values should not be equal
      Assert.isFalse(Equal.equals(obj1, obj3))
      Assert.isFalse(Equal.equals(obj2, obj3))
    })

    it("should still ignore default constructor property", () => {
      const obj1 = { a: 1, b: 2 }
      const obj2 = { a: 1, b: 2 }

      // Normal objects should still be equal (constructor property ignored when it's the default)
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Verify that obj1.constructor and obj2.constructor are the default Object constructor
      Assert.strictEquals(obj1.constructor, Object)
      Assert.strictEquals(obj2.constructor, Object)
    })
  })

  describe("recursive objects", () => {
    it("should handle circular references in Equal implementations without infinite recursion", () => {
      class CircularEqualTest implements Equal.Equal {
        constructor(readonly value: string, public child: CircularEqualTest | null = null) {}

        [Equal.symbol](that: Equal.Equal): boolean {
          if (!(that instanceof CircularEqualTest)) {
            return false
          }

          // Circular references are handled automatically by the system
          // This implementation can safely call Equal.equals without manual tracking
          return this.value === that.value && Equal.equals(this.child, that.child)
        }

        [Hash.symbol](): number {
          return Hash.string(this.value)
        }
      }

      // Test case 1: Self-referencing objects
      const obj1 = new CircularEqualTest("test")
      obj1.child = obj1

      const obj2 = new CircularEqualTest("test")
      obj2.child = obj2

      // This should not cause infinite recursion
      Assert.isTrue(Equal.equals(obj1, obj2))

      // Test case 2: Different values should not be equal even with same structure
      const obj3 = new CircularEqualTest("different")
      obj3.child = obj3

      Assert.isFalse(Equal.equals(obj1, obj3))
    })

    it("should handle complex circular references in Equal implementations", () => {
      class ComplexEqualTest implements Equal.Equal {
        constructor(readonly id: number, public ref: ComplexEqualTest | null = null) {}

        [Equal.symbol](that: Equal.Equal): boolean {
          if (!(that instanceof ComplexEqualTest)) {
            return false
          }

          // Circular references are handled automatically by the system
          return this.id === that.id && Equal.equals(this.ref, that.ref)
        }

        [Hash.symbol](): number {
          return Hash.number(this.id)
        }
      }

      // Create cycle: obj1 -> obj2 -> obj1
      const obj1 = new ComplexEqualTest(1)
      const obj2 = new ComplexEqualTest(2)
      obj1.ref = obj2
      obj2.ref = obj1

      // Create identical cycle: obj3 -> obj4 -> obj3
      const obj3 = new ComplexEqualTest(1)
      const obj4 = new ComplexEqualTest(2)
      obj3.ref = obj4
      obj4.ref = obj3

      // Should not cause infinite recursion and should be equal
      Assert.isTrue(Equal.equals(obj1, obj3))
      Assert.isTrue(Equal.equals(obj2, obj4))
    })

    it("should expose visited sets for advanced use cases", () => {
      // Most implementations don't need manual tracking, but the sets are exposed
      // for advanced scenarios where integration with the tracking system is needed

      class SimpleContainer implements Equal.Equal {
        constructor(readonly name: string, readonly items: Array<SimpleContainer> = []) {}

        [Equal.symbol](that: Equal.Equal): boolean {
          if (!(that instanceof SimpleContainer)) {
            return false
          }

          // Simple implementation - no manual tracking needed
          // Circular references are handled automatically
          return this.name === that.name &&
            this.items.length === that.items.length &&
            this.items.every((item, i) => Equal.equals(item, that.items[i]))
        }

        [Hash.symbol](): number {
          // Simple hash implementation - circular references are handled automatically
          let result = Hash.string(this.name)
          for (const item of this.items) {
            result = Hash.combine(result, Hash.hash(item))
          }
          return result
        }
      }

      // Test that automatic circular reference handling works
      const container1 = new SimpleContainer("A")
      container1.items.push(container1) // Self-reference

      const container2 = new SimpleContainer("A")
      container2.items.push(container2) // Self-reference

      // Should not cause infinite recursion due to automatic tracking
      Assert.isTrue(Equal.equals(container1, container2))
    })

    it("should handle objects with circular references without infinite recursion", () => {
      // Create objects that reference themselves
      const obj1: any = { a: 1, b: 2 }
      obj1.self = obj1

      const obj2: any = { a: 1, b: 2 }
      obj2.self = obj2

      // This should not throw due to stack overflow
      Assert.doesNotThrow(() => Equal.equals(obj1, obj2))
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should handle arrays with circular references without infinite recursion", () => {
      // Create arrays that reference themselves
      const arr1: any = [1, 2, 3]
      arr1.push(arr1)

      const arr2: any = [1, 2, 3]
      arr2.push(arr2)

      // This should not throw due to stack overflow
      Assert.doesNotThrow(() => Equal.equals(arr1, arr2))
      Assert.isTrue(Equal.equals(arr1, arr2))
    })

    it("should handle Uint8Array", () => {
      const arr1: Uint8Array = new Uint8Array([1, 2, 3])
      const arr2: Uint8Array = new Uint8Array([1, 2, 3])
      Assert.isTrue(Equal.equals(arr1, arr2))
    })

    it("should handle mixed circular references between objects and arrays", () => {
      // Create complex circular structure
      const obj1: any = { type: "object", items: [] }
      const arr1: any = [1, 2, obj1]
      obj1.items = arr1

      const obj2: any = { type: "object", items: [] }
      const arr2: any = [1, 2, obj2]
      obj2.items = arr2

      // This should not throw due to stack overflow
      Assert.doesNotThrow(() => Equal.equals(obj1, obj2))
      Assert.isTrue(Equal.equals(obj1, obj2))
    })

    it("should handle hashing objects with circular references without infinite recursion", () => {
      // Create object that references itself
      const obj: any = { a: 1, b: 2 }
      obj.self = obj

      // This should not throw due to stack overflow
      Assert.doesNotThrow(() => Hash.hash(obj))

      // Hash should be consistent
      const hash1 = Hash.hash(obj)
      const hash2 = Hash.hash(obj)
      Assert.strictEquals(hash1, hash2)
    })

    it("should handle hashing arrays with circular references without infinite recursion", () => {
      // Create array that references itself
      const arr: any = [1, 2, 3]
      arr.push(arr)

      // This should not throw due to stack overflow
      Assert.doesNotThrow(() => Hash.hash(arr))

      // Hash should be consistent
      const hash1 = Hash.hash(arr)
      const hash2 = Hash.hash(arr)
      Assert.strictEquals(hash1, hash2)
    })

    it("should produce different hashes for objects with different circular structures", () => {
      const obj1: any = { a: 1, b: 2 }
      obj1.self = obj1

      const obj2: any = { a: 1, b: 3 } // Different value
      obj2.self = obj2

      // Should not throw and should produce different hashes
      Assert.doesNotThrow(() => Hash.hash(obj1))
      Assert.doesNotThrow(() => Hash.hash(obj2))
      Assert.notStrictEquals(Hash.hash(obj1), Hash.hash(obj2))
    })

    it("should return false for objects with different circular reference patterns", () => {
      // Object that references itself
      const obj1: any = { a: 1, b: 2 }
      obj1.self = obj1

      // Object that references a different object
      const obj2: any = { a: 1, b: 2 }
      const obj3: any = { a: 1, b: 2 }
      obj2.self = obj3

      // These should be considered different
      Assert.doesNotThrow(() => Equal.equals(obj1, obj2))
      Assert.isFalse(Equal.equals(obj1, obj2))
    })
  })

  it("compares DOM nodes and ranges by reference while preserving ordinary objects", async () => {
    const window = new Window()
    const other = new Window()
    try {
      const { document } = window
      const detached = document.implementation.createHTMLDocument()
      const div = document.createElement("div")
      class Bookmark {
        constructor(readonly startContainer: unknown, readonly offset: number) {}
      }
      class FakeNode {
        constructor(readonly nodeType: number, readonly ownerDocument: unknown) {}
      }
      class SelectionSnapshot {
        #tag = "SelectionSnapshot"
        constructor(readonly _start: unknown, readonly endContainer: unknown, readonly collapsed: boolean) {}
        get startContainer() {
          return this._start
        }
        get [Symbol.toStringTag]() {
          return this.#tag
        }
      }
      class GuardedNode {
        #kind = 1
        constructor(readonly ownerDocument: unknown) {}
        get nodeType() {
          return this.#kind
        }
        get ELEMENT_NODE() {
          return this.#kind
        }
      }
      class Interval {
        constructor(readonly start: number) {}
        compareBoundaryPoints() {
          return 0
        }
      }
      class SourceSpan {
        constructor(readonly start: number, readonly length: number) {}
        get startOffset() {
          return this.start
        }
        get endOffset() {
          return this.start + this.length
        }
      }
      class NodeKinds {
        constructor(readonly kind: number) {}
        get DOCUMENT_NODE() {
          return 9
        }
      }
      const makeForeignRecord = window.eval(
        "(node, doc) => ({ startContainer: node, nodeType: 1, ownerDocument: doc, offset: 0 })"
      ) as (node: unknown, doc: unknown) => object

      const pairs = [
        [document, other.document],
        [document.createElement("div"), document.createElement("div")],
        [detached.createElement("div"), detached.createElement("div")],
        [document.createRange(), other.document.createRange()],
        [detached.createRange(), detached.createRange()]
      ]
      for (const [a, b] of pairs) {
        Assert.isTrue(Equal.equals({ a }, { a }))
        Assert.isFalse(Equal.equals({ a }, { a: b }))
      }
      Assert.isTrue(Equal.equals(new Bookmark(div, 0), new Bookmark(div, 0)))
      Assert.isFalse(Equal.equals(new Bookmark(div, 0), new Bookmark(div, 1)))
      Assert.isTrue(Equal.equals(new FakeNode(1, document), new FakeNode(1, document)))
      Assert.isTrue(Equal.equals(new SelectionSnapshot(div, div, true), new SelectionSnapshot(div, div, true)))
      Assert.isTrue(Equal.equals(new GuardedNode(document), new GuardedNode(document)))
      Assert.isTrue(Equal.equals(makeForeignRecord(div, document), makeForeignRecord(div, document)))
      Assert.isTrue(Equal.equals(new Interval(0), new Interval(0)))
      Assert.isTrue(Equal.equals(new NodeKinds(1), new NodeKinds(1)))
      Assert.isTrue(Equal.equals(new SourceSpan(8, 3), new SourceSpan(8, 3)))

      const custom = (tag: number) =>
        Object.assign(document.createElement("div"), {
          tag,
          [Equal.symbol](that: any) {
            return that?.tag === tag
          },
          [Hash.symbol]() {
            return tag
          }
        })
      Assert.isTrue(Equal.equals(custom(1), custom(1)))
      Assert.isFalse(Equal.equals(custom(1), custom(2)))
    } finally {
      await window.happyDOM.close()
      await other.happyDOM.close()
    }
  })

  it("compares Headers and FormData by reference and URLSearchParams by serialization", () => {
    const form = (key: string, value: string) => {
      const fd = new FormData()
      fd.append(key, value)
      return fd
    }
    for (
      const [a, b] of [
        [form("a", "1"), form("b", "2")],
        [new URLSearchParams("a=1"), new URLSearchParams("b=2")],
        [new Headers({ a: "1" }), new Headers({ b: "2" })]
      ]
    ) {
      Assert.isFalse(Equal.equals(a, b))
      Assert.isFalse(Equal.equals({ value: a }, { value: b }))
    }
    Assert.isFalse(Equal.equals(form("a", "1"), form("a", "1")))

    const params = new URLSearchParams("x=1")
    Assert.isTrue(Equal.equals(params, new URLSearchParams("x=1")))
    Assert.strictEquals(Hash.hash(params), Hash.hash(new URLSearchParams("x=1")))
    Assert.isTrue(Equal.equals(new URL("https://example.com/?a=1"), new URL("https://example.com/?a=1")))

    // Only the prototype's own serializer counts: not RegExp's, an instance override, or an accessor.
    const regex = Object.assign(/x/, { toString: () => "x=1" })
    Assert.strictEquals(HashMap.size(HashMap.make([regex, 1], [params, 2])), 2)
    const headers = new Headers()
    Assert.isFalse(Equal.equals(Object.assign(new URLSearchParams("x=1"), { toString: () => headers }), headers))
    class AccessorParams extends URLSearchParams {
      // @ts-expect-error an accessor in place of the method
      get toString() {
        throw new Error("read")
      }
    }
    Object.defineProperty(AccessorParams.prototype, Symbol.toStringTag, { value: "URLSearchParams" })
    Assert.isTrue(Equal.equals(new AccessorParams("x=1"), new AccessorParams("x=1")))
    Assert.strictEquals(Hash.hash(new AccessorParams("x=1")), Hash.hash(params))

    // byReference and custom Equal / Hash take precedence.
    const ref = Equal.byReference(new URLSearchParams("x=1"))
    Assert.strictEquals(Hash.hash(ref), Hash.hash(ref))
    const custom = (query: string) =>
      Object.assign(new URLSearchParams(query), { [Equal.symbol]: () => true, [Hash.symbol]: () => 0 })
    Assert.isTrue(Equal.equals(custom("a=1"), custom("b=2")))
  })

  it("compares Maps without a global URLSearchParams", () => {
    vi.stubGlobal("URLSearchParams", undefined)
    try {
      Assert.isTrue(Equal.equals(new Map(), new Map()))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
