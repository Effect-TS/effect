import { Equal, Hash, HashMap, Option, Result } from "effect"
import { Assert } from "effect/testing"
import * as fc from "fast-check"
import { describe, it } from "vitest"

describe("HashMap", () => {
  describe("constructors", () => {
    it("empty", () => {
      const map = HashMap.empty<string, number>()
      Assert.isTrue(HashMap.isEmpty(map))
      Assert.strictEquals(HashMap.size(map), 0)
    })

    it("make", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      Assert.strictEquals(HashMap.size(map), 3)
      Assert.some(HashMap.get(map, "a"), 1)
      Assert.some(HashMap.get(map, "b"), 2)
      Assert.some(HashMap.get(map, "c"), 3)
    })

    it("fromIterable", () => {
      const entries = [["a", 1], ["b", 2], ["c", 3]] as const
      const map = HashMap.fromIterable(entries)
      Assert.strictEquals(HashMap.size(map), 3)
      Assert.some(HashMap.get(map, "a"), 1)
      Assert.some(HashMap.get(map, "b"), 2)
      Assert.some(HashMap.get(map, "c"), 3)
    })
  })

  describe("basic operations", () => {
    it("modifyHash stores a new key under the supplied hash", () => {
      const key = {}
      const hash = 12345
      const map = HashMap.modifyHash(HashMap.empty<object, string>(), key, hash, () => Option.some("value"))

      Assert.some(HashMap.getHash(map, key, hash), "value")
    })

    it("modifyHash removes a key using the supplied hash", () => {
      const key = {}
      const hash = 12345
      const map = HashMap.modifyHash(HashMap.empty<object, string>(), key, hash, () => Option.some("value"))
      const removed = HashMap.modifyHash(map, key, hash, () => Option.none())

      Assert.isNone(HashMap.getHash(removed, key, hash))
    })

    it("get - existing key", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      Assert.some(HashMap.get(map, "a"), 1)
      Assert.some(HashMap.get(map, "b"), 2)
    })

    it("get - non-existing key", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      Assert.isNone(HashMap.get(map, "c"))
    })

    it("has - existing key", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      Assert.isTrue(HashMap.has(map, "a"))
      Assert.isTrue(HashMap.has(map, "b"))
    })

    it("has - non-existing key", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      Assert.isFalse(HashMap.has(map, "c"))
    })

    it("set - new key", () => {
      const map1 = HashMap.make(["a", 1])
      const map2 = HashMap.set(map1, "b", 2)
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.some(HashMap.get(map2, "a"), 1)
      Assert.some(HashMap.get(map2, "b"), 2)
      // Original should be unchanged
      Assert.strictEquals(HashMap.size(map1), 1)
      Assert.isFalse(HashMap.has(map1, "b"))
    })

    it("set - existing key", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.set(map1, "a", 10)
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.some(HashMap.get(map2, "a"), 10)
      Assert.some(HashMap.get(map2, "b"), 2)
      // Original should be unchanged
      Assert.some(HashMap.get(map1, "a"), 1)
    })

    it("remove - existing key", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const map2 = HashMap.remove(map1, "b")
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.isTrue(HashMap.has(map2, "a"))
      Assert.isFalse(HashMap.has(map2, "b"))
      Assert.isTrue(HashMap.has(map2, "c"))
      // Original should be unchanged
      Assert.strictEquals(HashMap.size(map1), 3)
      Assert.isTrue(HashMap.has(map1, "b"))
    })

    it("remove - non-existing key", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.remove(map1, "c")
      Assert.strictEquals(map1, map2) // Should return same reference
      Assert.strictEquals(HashMap.size(map2), 2)
    })

    it("getUnsafe - existing key", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      Assert.strictEquals(HashMap.getUnsafe(map, "a"), 1)
      Assert.strictEquals(HashMap.getUnsafe(map, "b"), 2)
    })

    it("getUnsafe - non-existing key", () => {
      const map = HashMap.make(["a", 1])
      Assert.includes(
        Assert.throws(() => HashMap.getUnsafe(map, "b"), Error).message,
        "HashMap.getUnsafe: key not found"
      )
    })
  })

  describe("iterators and getters", () => {
    it("keys", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const keys = Array.from(HashMap.keys(map)).sort()
      Assert.equals(keys, ["a", "b", "c"])
    })

    it("values", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const values = Array.from(HashMap.values(map)).sort()
      Assert.equals(values, [1, 2, 3])
    })

    it("toValues", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const values = HashMap.toValues(map).sort()
      Assert.equals(values, [1, 2, 3])
    })

    it("entries", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      const entries = Array.from(HashMap.entries(map)).sort(([a], [b]) => a.localeCompare(b))
      Assert.equals(entries, [["a", 1], ["b", 2]])
    })

    it("toEntries", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      const entries = HashMap.toEntries(map).sort(([a], [b]) => a.localeCompare(b))
      Assert.equals(entries, [["a", 1], ["b", 2]])
    })

    it("Symbol.iterator", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      const entries = Array.from(map).sort(([a], [b]) => a.localeCompare(b))
      Assert.equals(entries, [["a", 1], ["b", 2]])
    })

    it("preserves traversal order across every node kind", () => {
      const expectIteration = <A>(iterator: Iterator<A>, expected: ReadonlyArray<A>) => {
        for (const value of expected) {
          Assert.equals(iterator.next(), { done: false, value })
        }
        Assert.equals(iterator.next(), { done: true, value: undefined })
        Assert.equals(iterator.next(), { done: true, value: undefined })
      }

      const empty = HashMap.empty<string, number>()
      expectIteration(empty[Symbol.iterator](), [])
      expectIteration(HashMap.entries(empty), [])
      expectIteration(HashMap.keys(empty), [])
      expectIteration(HashMap.values(empty), [])

      const input = [
        ...Array.from({ length: 16 }, (_, i) => [`leaf-${17 - i}`, 17 - i, 17 - i] as const),
        ["nested-2", 65, 102] as const,
        ["collision-first", 0, 1] as const,
        ["nested-0", 1, 100] as const,
        ["collision-second", 0, 2] as const,
        ["nested-1", 33, 101] as const
      ]
      let map = empty
      for (const [key, hash, value] of input) {
        map = HashMap.modifyHash(map, key, hash, () => Option.some(value))
      }

      const expected: Array<[string, number]> = [
        ["collision-first", 1],
        ["collision-second", 2],
        ["nested-0", 100],
        ["nested-1", 101],
        ["nested-2", 102],
        ...Array.from({ length: 16 }, (_, i) => [`leaf-${i + 2}`, i + 2] as [string, number])
      ]
      expectIteration(map[Symbol.iterator](), expected)
      expectIteration(HashMap.entries(map), expected)
      expectIteration(HashMap.keys(map), expected.map(([key]) => key))
      expectIteration(HashMap.values(map), expected.map(([, value]) => value))
    })

    it("does not expose mutable collision entries", () => {
      const map = HashMap.make(["fF", 1], ["AA", 2])
      const entry = Array.from(HashMap.entries(map)).find(([key]) => key === "fF")!

      entry[1] = 99

      Assert.strictEquals(HashMap.getUnsafe(map, "fF"), 1)
    })
  })

  describe("bulk operations", () => {
    it("removeMany", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2], ["c", 3], ["d", 4])
      const map2 = HashMap.removeMany(map1, ["b", "d"])
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.isTrue(HashMap.has(map2, "a"))
      Assert.isFalse(HashMap.has(map2, "b"))
      Assert.isTrue(HashMap.has(map2, "c"))
      Assert.isFalse(HashMap.has(map2, "d"))
    })

    it("setMany", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const newEntries = [["c", 3], ["d", 4], ["a", 10]] as const // "a" should be overwritten
      const map2 = HashMap.setMany(map1, newEntries)

      Assert.strictEquals(HashMap.size(map2), 4)
      Assert.some(HashMap.get(map2, "a"), 10) // overwritten
      Assert.some(HashMap.get(map2, "b"), 2) // preserved
      Assert.some(HashMap.get(map2, "c"), 3) // new
      Assert.some(HashMap.get(map2, "d"), 4) // new
    })

    it("setMany - pipe syntax", () => {
      const map1 = HashMap.empty<string, number>()
      const map2 = HashMap.setMany([["x", 100], ["y", 200]])(map1)

      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.some(HashMap.get(map2, "x"), 100)
      Assert.some(HashMap.get(map2, "y"), 200)
    })

    it("setMany - different iterables", () => {
      const map1 = HashMap.make(["existing", 1])

      // Test with Map
      const jsMap = new Map([["from-map", 2], ["another", 3]])
      const map2 = HashMap.setMany(map1, jsMap)

      Assert.strictEquals(HashMap.size(map2), 3)
      Assert.some(HashMap.get(map2, "existing"), 1)
      Assert.some(HashMap.get(map2, "from-map"), 2)
      Assert.some(HashMap.get(map2, "another"), 3)

      // Test with Set of tuples
      const setOfTuples = new Set([["from-set", 4]] as const)
      const map3 = HashMap.setMany(map2, setOfTuples)

      Assert.strictEquals(HashMap.size(map3), 4)
      Assert.some(HashMap.get(map3, "from-set"), 4)
    })

    it("union", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.make(["b", 20], ["c", 3])
      const map3 = HashMap.union(map1, map2)
      Assert.strictEquals(HashMap.size(map3), 3)
      Assert.some(HashMap.get(map3, "a"), 1)
      Assert.some(HashMap.get(map3, "b"), 20) // map2 wins
      Assert.some(HashMap.get(map3, "c"), 3)
    })
  })

  describe("mapping operations", () => {
    it("map", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const map2 = HashMap.map(map1, (value, _key) => value * 2)
      Assert.strictEquals(HashMap.size(map2), 3)
      Assert.some(HashMap.get(map2, "a"), 2)
      Assert.some(HashMap.get(map2, "b"), 4)
      Assert.some(HashMap.get(map2, "c"), 6)
    })

    it("flatMap", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.flatMap(map1, (value, key) => HashMap.make([key + "1", value], [key + "2", value * 2]))
      Assert.strictEquals(HashMap.size(map2), 4)
      Assert.some(HashMap.get(map2, "a1"), 1)
      Assert.some(HashMap.get(map2, "a2"), 2)
      Assert.some(HashMap.get(map2, "b1"), 2)
      Assert.some(HashMap.get(map2, "b2"), 4)
    })
  })

  describe("filtering operations", () => {
    it("filter", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2], ["c", 3], ["d", 4])
      const map2 = HashMap.filter(map1, (value) => value % 2 === 0)
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.isFalse(HashMap.has(map2, "a"))
      Assert.isTrue(HashMap.has(map2, "b"))
      Assert.isFalse(HashMap.has(map2, "c"))
      Assert.isTrue(HashMap.has(map2, "d"))
    })

    it("compact", () => {
      const map1 = HashMap.make(
        ["a", Option.some(1)],
        ["b", Option.none()],
        ["c", Option.some(3)]
      )
      const map2 = HashMap.compact(map1)
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.some(HashMap.get(map2, "a"), 1)
      Assert.isFalse(HashMap.has(map2, "b"))
      Assert.some(HashMap.get(map2, "c"), 3)
    })

    it("filterMap", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2], ["c", 3], ["d", 4])
      const map2 = HashMap.filterMap(map1, (value) => value % 2 === 0 ? Result.succeed(value * 2) : Result.failVoid)
      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.some(HashMap.get(map2, "b"), 4)
      Assert.some(HashMap.get(map2, "d"), 8)
      Assert.isFalse(HashMap.has(map2, "a"))
      Assert.isFalse(HashMap.has(map2, "c"))
    })

    it("filterMap - key argument", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2], ["c", 3], ["d", 4])
      const map2 = HashMap.filterMap(
        map1,
        (value, key) => key < "c" ? Result.succeed(`${key}:${value}`) : Result.failVoid
      )

      Assert.strictEquals(HashMap.size(map2), 2)
      Assert.some(HashMap.get(map2, "a"), "a:1")
      Assert.some(HashMap.get(map2, "b"), "b:2")
      Assert.isFalse(HashMap.has(map2, "c"))
      Assert.isFalse(HashMap.has(map2, "d"))
    })
  })

  describe("search operations", () => {
    it("findFirst returns an entry matching both key and value", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const result = HashMap.findFirst(map, (value) => value > 1)
      Assert.equals(result, Option.some(["c", 3]))
    })

    it("findFirst - not found", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      const result = HashMap.findFirst(map, (value) => value > 5)
      Assert.equals(result, Option.none())
    })

    it("some", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      Assert.isTrue(HashMap.some(map, (value) => value > 2))
      Assert.isFalse(HashMap.some(map, (value) => value > 5))
    })

    it("every", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      Assert.isTrue(HashMap.every(map, (value) => value > 0))
      Assert.isFalse(HashMap.every(map, (value) => value > 1))
    })

    it("hasBy", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      Assert.isTrue(HashMap.hasBy(map, (value, key) => key === "b" && value === 2))
      Assert.isFalse(HashMap.hasBy(map, (value, key) => key === "b" && value === 5))
    })
  })

  describe("modification operations", () => {
    it("modifyAt - existing key", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.modifyAt(
        map1,
        "a",
        (option) => Option.isSome(option) ? Option.some(option.value * 2) : Option.none()
      )
      Assert.some(HashMap.get(map2, "a"), 2)
    })

    it("modifyAt - non-existing key", () => {
      const map1 = HashMap.make(["a", 1])
      const map2 = HashMap.modifyAt(map1, "b", (option) => Option.isSome(option) ? option : Option.some(10))
      Assert.some(HashMap.get(map2, "b"), 10)
    })

    it("modifyAt - remove via None", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.modifyAt(map1, "a", () => Option.none())
      Assert.isFalse(HashMap.has(map2, "a"))
      Assert.isTrue(HashMap.has(map2, "b"))
    })

    it("modify", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.modify(map1, "a", (value) => value * 3)
      Assert.some(HashMap.get(map2, "a"), 3)
      Assert.some(HashMap.get(map2, "b"), 2)
    })
  })

  describe("reduction operations", () => {
    it("reduce", () => {
      const map = HashMap.make(["a", 1], ["b", 2], ["c", 3])
      const sum = HashMap.reduce(map, 0, (acc, value) => acc + value)
      Assert.strictEquals(sum, 6)
    })

    it("forEach visits each key and value", () => {
      const map = HashMap.make(["a", 1], ["b", 2])
      const collected: Array<[string, number]> = []
      HashMap.forEach(map, (value, key) => {
        collected.push([key, value])
      })
      Assert.equals(collected.sort(), [["a", 1], ["b", 2]])
    })
  })

  describe("mutation helpers", () => {
    it("mutate allows in-place modifications", () => {
      const map1 = HashMap.make(["a", 1])
      const map2 = HashMap.mutate(map1, (mutable) => {
        HashMap.set(mutable, "b", 2)
        HashMap.set(mutable, "c", 3)
      })
      // Original should be unchanged
      Assert.strictEquals(HashMap.size(map1), 1)
      // Mutated map should have all entries
      Assert.strictEquals(HashMap.size(map2), 3)
      Assert.some(HashMap.get(map2, "a"), 1)
      Assert.some(HashMap.get(map2, "b"), 2)
      Assert.some(HashMap.get(map2, "c"), 3)
    })

    it("beginMutation creates distinct mutable instance", () => {
      const map1 = HashMap.make(["a", 1])
      const mutable = HashMap.beginMutation(map1)

      // Should be different instances
      Assert.notStrictEquals(map1, mutable)

      // Mutations on mutable should not affect original
      HashMap.set(mutable, "b", 2)
      Assert.strictEquals(HashMap.size(map1), 1)
      Assert.strictEquals(HashMap.size(mutable), 2)

      // endMutation returns same instance
      const immutable = HashMap.endMutation(mutable)
      Assert.strictEquals(mutable, immutable)
    })

    it("mutations are isolated from original", () => {
      const original = HashMap.make(["a", 1], ["b", 2])
      const mutated = HashMap.mutate(original, (m) => {
        HashMap.set(m, "a", 100)
        HashMap.remove(m, "b")
        HashMap.set(m, "c", 3)
      })

      // Original unchanged
      Assert.some(HashMap.get(original, "a"), 1)
      Assert.some(HashMap.get(original, "b"), 2)
      Assert.isFalse(HashMap.has(original, "c"))

      // Mutated has changes
      Assert.some(HashMap.get(mutated, "a"), 100)
      Assert.isFalse(HashMap.has(mutated, "b"))
      Assert.some(HashMap.get(mutated, "c"), 3)
    })
  })

  describe("equality and hashing", () => {
    it("Equal.equals", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.make(["b", 2], ["a", 1]) // Different order
      const map3 = HashMap.make(["a", 1], ["b", 3]) // Different value

      Assert.isTrue(Equal.equals(map1, map2))
      Assert.isFalse(Equal.equals(map1, map3))
    })

    it("Hash.hash", () => {
      const map1 = HashMap.make(["a", 1], ["b", 2])
      const map2 = HashMap.make(["b", 2], ["a", 1]) // Different order

      Assert.strictEquals(Hash.hash(map1), Hash.hash(map2))
    })
  })

  describe("custom hash with Equal objects", () => {
    class Person implements Equal.Equal {
      constructor(readonly name: string, readonly age: number) {}

      [Equal.symbol](that: Equal.Equal): boolean {
        return that instanceof Person &&
          this.name === that.name &&
          this.age === that.age
      }

      [Hash.symbol](): number {
        return Hash.string(this.name) ^ Hash.number(this.age)
      }
    }

    it("should work with Equal objects as keys", () => {
      const person1 = new Person("Alice", 25)
      const person2 = new Person("Alice", 25) // Same data, different instance
      const person3 = new Person("Bob", 30)

      const map = HashMap.make([person1, "value1"], [person3, "value3"])

      // Should find value using structurally equal key
      Assert.some(HashMap.get(map, person2), "value1")
      Assert.isTrue(HashMap.has(map, person2))

      // Should work with set operation
      const map2 = HashMap.set(map, person2, "updated")
      Assert.some(HashMap.get(map2, person1), "updated")
      Assert.strictEquals(HashMap.size(map2), 2) // Should not increase size
    })
  })

  describe("regressions", () => {
    class FixedHashKey implements Equal.Equal {
      constructor(readonly id: string, readonly hash: number) {}

      [Equal.symbol](that: Equal.Equal): boolean {
        return that instanceof FixedHashKey && this.id === that.id
      }

      [Hash.symbol](): number {
        return this.hash
      }
    }

    it("set and remove leave earlier maps unchanged while trie nodes grow and shrink", () => {
      const count = 200
      // maps[n] holds the keys below n
      const maps = [HashMap.empty<number, number>()]
      for (let i = 0; i < count; i++) maps.push(HashMap.set(maps[i], i, i))
      // removed[n] holds the keys from n on
      const removed = [maps[count]]
      for (let i = 0; i < count; i++) removed.push(HashMap.remove(removed[i], i))
      for (let n = 0; n <= count; n++) {
        Assert.strictEquals(HashMap.size(maps[n]), n)
        Assert.strictEquals(HashMap.size(removed[n]), count - n)
        for (let i = 0; i < count; i++) {
          Assert.equals(HashMap.get(maps[n], i), i < n ? Option.some(i) : Option.none())
          Assert.equals(HashMap.get(removed[n], i), i >= n ? Option.some(i) : Option.none())
        }
      }
    })

    it("handles custom hashes that are not 32-bit integers", () => {
      const fractional = new FixedHashKey("fractional", 1.25)
      const other = new FixedHashKey("other", 1.5)
      const large = new FixedHashKey("large", 2 ** 32 + 1)

      let map = HashMap.make([fractional, "a"], [other, "b"])
      map = HashMap.set(map, large, "c")
      Assert.strictEquals(HashMap.size(map), 3)
      Assert.isTrue(HashMap.has(map, other))
      Assert.some(HashMap.get(map, large), "c")
      Assert.some(HashMap.getHash(map, fractional, 1.25), "a")
      Assert.isTrue(HashMap.hasHash(map, large, 2 ** 32 + 1))

      map = HashMap.remove(map, fractional)
      Assert.isFalse(HashMap.has(map, fractional))
      Assert.some(HashMap.get(map, large), "c")
    })

    it("keeps entries addressable when bit 31 is present in indexed leaf insert", () => {
      const bit31Key = new FixedHashKey("bit31", 31)
      const bit30Key = new FixedHashKey("bit30", 30)

      let map = HashMap.empty<FixedHashKey, string>()
      map = HashMap.set(map, bit31Key, "session1")
      map = HashMap.set(map, bit30Key, "session2")

      Assert.strictEquals(HashMap.size(map), 2)
      Assert.some(HashMap.get(map, bit31Key), "session1")
      Assert.some(HashMap.get(map, bit30Key), "session2")
    })

    it("keeps entries addressable when mergeLeaves sees bit 31", () => {
      const collisionA = new FixedHashKey("collisionA", 31)
      const collisionB = new FixedHashKey("collisionB", 31)
      const bit30Key = new FixedHashKey("bit30", 30)

      let map = HashMap.empty<FixedHashKey, string>()
      map = HashMap.set(map, collisionA, "a")
      map = HashMap.set(map, collisionB, "b")
      map = HashMap.set(map, bit30Key, "c")

      Assert.strictEquals(HashMap.size(map), 3)
      Assert.some(HashMap.get(map, collisionA), "a")
      Assert.some(HashMap.get(map, collisionB), "b")
      Assert.some(HashMap.get(map, bit30Key), "c")
    })

    it("keeps all inserted entries addressable across random bit-31-heavy shapes", () => {
      const entriesArbitrary = fc.array(fc.integer({ min: 0, max: 31 }), { minLength: 0, maxLength: 80 }).chain(
        (hashes) => {
          const allHashes = [31, 31, 30, ...hashes]
          return fc.uniqueArray(fc.uuid(), { minLength: allHashes.length, maxLength: allHashes.length }).map((ids) =>
            allHashes.map((hash, i) => ({ id: ids[i], hash }))
          )
        }
      )

      fc.assert(
        fc.property(entriesArbitrary, (entries) => {
          let map = HashMap.empty<FixedHashKey, string>()
          const inserted: Array<readonly [FixedHashKey, string]> = []

          for (const entry of entries) {
            const key = new FixedHashKey(entry.id, entry.hash)
            const value = `value-${entry.id}`
            map = HashMap.set(map, key, value)
            inserted.push([key, value])
          }

          Assert.strictEquals(HashMap.size(map), inserted.length)
          for (const [key, value] of inserted) {
            Assert.isTrue(HashMap.has(map, key))
            Assert.some(HashMap.get(map, key), value)
          }
        }),
        { numRuns: 200 }
      )
    })

    it("set stores a new value that is equal to the current one", () => {
      let valueOperations = 0
      class Versioned implements Equal.Equal {
        constructor(readonly id: string, readonly version: number) {}

        [Equal.symbol](that: Equal.Equal): boolean {
          valueOperations++
          return that instanceof Versioned && this.id === that.id
        }

        [Hash.symbol](): number {
          valueOperations++
          return Hash.string(this.id)
        }
      }

      const collisionA = new FixedHashKey("collisionA", 7)
      const collisionB = new FixedHashKey("collisionB", 7)
      const leaf = HashMap.make(["a", new Versioned("a", 0)])
      const collisions = HashMap.make([collisionA, new Versioned("a", 0)], [collisionB, new Versioned("b", 0)])
      const next = new Versioned("a", 1)

      Assert.strictEquals(HashMap.getUnsafe(HashMap.set(leaf, "a", next), "a"), next)
      Assert.strictEquals(HashMap.getUnsafe(HashMap.set(collisions, collisionA, next), collisionA), next)
      Assert.strictEquals(valueOperations, 0)
    })

    it("set uses Object.is to decide whether to preserve map identity", () => {
      const value = { x: 1 }
      const collisionA = new FixedHashKey("collisionA", 7)
      const collisionB = new FixedHashKey("collisionB", 7)
      for (const stored of [value, NaN, 0]) {
        for (
          const map of [HashMap.make([collisionA, stored]), HashMap.make([collisionA, stored], [collisionB, stored])]
        ) {
          Assert.strictEquals(HashMap.set(map, collisionA, stored), map)
          if (stored === 0) {
            const updated = HashMap.set(map, collisionA, -0)
            Assert.notStrictEquals(updated, map)
            Assert.isTrue(Object.is(HashMap.getUnsafe(updated, collisionA), -0))
          }
        }
      }
    })

    it("finalized nested snapshots ignore later writes to the source batch", () => {
      const source = HashMap.beginMutation(HashMap.empty<string, number>())
      HashMap.set(source, "a", 1)
      HashMap.set(source, "b", 2)
      const snapshot = HashMap.endMutation(HashMap.beginMutation(source))

      HashMap.set(source, "a", 10)
      HashMap.remove(source, "b")

      Assert.strictEquals(HashMap.size(snapshot), 2)
      Assert.some(HashMap.get(snapshot, "a"), 1)
      Assert.some(HashMap.get(snapshot, "b"), 2)
    })
  })

  describe("type guards", () => {
    it("isHashMap", () => {
      const map = HashMap.make(["a", 1])
      const notMap = { a: 1 }

      Assert.isTrue(HashMap.isHashMap(map))
      Assert.isFalse(HashMap.isHashMap(notMap))
      Assert.isFalse(HashMap.isHashMap(null))
      Assert.isFalse(HashMap.isHashMap(undefined))
    })
  })

  describe("stress tests", () => {
    it("handles many inserts, lookups, and removals", () => {
      let map = HashMap.empty<number, string>()

      // Add many entries
      for (let i = 0; i < 1000; i++) {
        map = HashMap.set(map, i, `value${i}`)
      }

      Assert.strictEquals(HashMap.size(map), 1000)

      // Check random entries
      for (let i = 0; i < 100; i++) {
        const key = Math.floor(Math.random() * 1000)
        Assert.some(HashMap.get(map, key), `value${key}`)
      }

      // Remove half the entries
      for (let i = 0; i < 500; i++) {
        map = HashMap.remove(map, i)
      }

      Assert.strictEquals(HashMap.size(map), 500)

      // Verify removals
      for (let i = 0; i < 500; i++) {
        Assert.isFalse(HashMap.has(map, i))
      }
      for (let i = 500; i < 1000; i++) {
        Assert.isTrue(HashMap.has(map, i))
      }
    })

    it("should handle hash collisions", () => {
      // Create objects with same hash but different equality
      class CollidingKey implements Equal.Equal {
        constructor(readonly id: number) {}

        [Equal.symbol](that: Equal.Equal): boolean {
          return that instanceof CollidingKey && this.id === that.id
        }

        [Hash.symbol](): number {
          return 42 // Same hash for all instances
        }
      }

      const key1 = new CollidingKey(1)
      const key2 = new CollidingKey(2)
      const key3 = new CollidingKey(3)

      let map = HashMap.empty<CollidingKey, string>()
      map = HashMap.set(map, key1, "value1")
      map = HashMap.set(map, key2, "value2")
      map = HashMap.set(map, key3, "value3")

      Assert.strictEquals(HashMap.size(map), 3)
      Assert.some(HashMap.get(map, key1), "value1")
      Assert.some(HashMap.get(map, key2), "value2")
      Assert.some(HashMap.get(map, key3), "value3")

      // Remove one
      map = HashMap.remove(map, key2)
      Assert.strictEquals(HashMap.size(map), 2)
      Assert.isTrue(HashMap.has(map, key1))
      Assert.isFalse(HashMap.has(map, key2))
      Assert.isTrue(HashMap.has(map, key3))
    })
  })
})
