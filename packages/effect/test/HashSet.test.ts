import { Equal, Hash, HashSet } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("HashSet", () => {
  describe("constructors", () => {
    it("empty creates an empty set", () => {
      const set = HashSet.empty<string>()
      Assert.strictEquals(HashSet.size(set), 0)
      Assert.isTrue(HashSet.isEmpty(set))
    })

    it("make creates a set from distinct values", () => {
      const set = HashSet.make("a", "b", "c")
      Assert.strictEquals(HashSet.size(set), 3)
      Assert.isTrue(HashSet.has(set, "a"))
      Assert.isTrue(HashSet.has(set, "b"))
      Assert.isTrue(HashSet.has(set, "c"))
      Assert.isFalse(HashSet.has(set, "d"))
    })

    it("make removes duplicate values", () => {
      const set = HashSet.make("a", "b", "a", "c", "b")
      Assert.strictEquals(HashSet.size(set), 3)
      Assert.isTrue(HashSet.has(set, "a"))
      Assert.isTrue(HashSet.has(set, "b"))
      Assert.isTrue(HashSet.has(set, "c"))
    })

    it("fromIterable removes duplicate values from an iterable", () => {
      const set = HashSet.fromIterable(["a", "b", "c", "b", "a"])
      Assert.strictEquals(HashSet.size(set), 3)
      Assert.isTrue(HashSet.has(set, "a"))
      Assert.isTrue(HashSet.has(set, "b"))
      Assert.isTrue(HashSet.has(set, "c"))
    })
  })

  describe("basic operations", () => {
    it("add returns a new set without mutating the original", () => {
      const original = HashSet.make("a", "b")
      const updated = HashSet.add(original, "c")

      // Original unchanged
      Assert.strictEquals(HashSet.size(original), 2)
      Assert.isFalse(HashSet.has(original, "c"))

      // Updated has new element
      Assert.strictEquals(HashSet.size(updated), 3)
      Assert.isTrue(HashSet.has(updated, "c"))
      Assert.isTrue(HashSet.has(updated, "a"))
      Assert.isTrue(HashSet.has(updated, "b"))
    })

    it("add returns the same set when the value already exists", () => {
      const original = HashSet.make("a", "b")
      const same = HashSet.add(original, "a")

      Assert.strictEquals(HashSet.size(same), 2)
      Assert.strictEquals(same, original) // Should return same reference
    })

    it("remove returns a new set without mutating the original", () => {
      const original = HashSet.make("a", "b", "c")
      const updated = HashSet.remove(original, "b")

      // Original unchanged
      Assert.strictEquals(HashSet.size(original), 3)
      Assert.isTrue(HashSet.has(original, "b"))

      // Updated has element removed
      Assert.strictEquals(HashSet.size(updated), 2)
      Assert.isFalse(HashSet.has(updated, "b"))
      Assert.isTrue(HashSet.has(updated, "a"))
      Assert.isTrue(HashSet.has(updated, "c"))
    })

    it("remove returns the same set when the value is absent", () => {
      const original = HashSet.make("a", "b")
      const same = HashSet.remove(original, "c")

      Assert.strictEquals(HashSet.size(same), 2)
      Assert.strictEquals(same, original) // Should return same reference
    })

    it("has checks membership for present and absent values", () => {
      const set = HashSet.make("a", "b", "c")

      Assert.isTrue(HashSet.has(set, "a"))
      Assert.isTrue(HashSet.has(set, "b"))
      Assert.isTrue(HashSet.has(set, "c"))
      Assert.isFalse(HashSet.has(set, "d"))
    })

    it("size and isEmpty reflect set cardinality", () => {
      const empty = HashSet.empty<string>()
      Assert.strictEquals(HashSet.size(empty), 0)
      Assert.isTrue(HashSet.isEmpty(empty))

      const single = HashSet.make("a")
      Assert.strictEquals(HashSet.size(single), 1)
      Assert.isFalse(HashSet.isEmpty(single))

      const multiple = HashSet.make("a", "b", "c")
      Assert.strictEquals(HashSet.size(multiple), 3)
      Assert.isFalse(HashSet.isEmpty(multiple))
    })
  })

  describe("set operations", () => {
    it("union keeps values from both sets", () => {
      const set1 = HashSet.make("a", "b")
      const set2 = HashSet.make("b", "c")
      const result = HashSet.union(set1, set2)

      Assert.strictEquals(HashSet.size(result), 3)
      Assert.isTrue(HashSet.has(result, "a"))
      Assert.isTrue(HashSet.has(result, "b"))
      Assert.isTrue(HashSet.has(result, "c"))
    })

    it("intersection keeps only values present in both sets", () => {
      const set1 = HashSet.make("a", "b", "c")
      const set2 = HashSet.make("b", "c", "d")
      const result = HashSet.intersection(set1, set2)

      Assert.strictEquals(HashSet.size(result), 2)
      Assert.isTrue(HashSet.has(result, "b"))
      Assert.isTrue(HashSet.has(result, "c"))
      Assert.isFalse(HashSet.has(result, "a"))
      Assert.isFalse(HashSet.has(result, "d"))
    })

    it("difference removes values found in the second set", () => {
      const set1 = HashSet.make("a", "b", "c")
      const set2 = HashSet.make("b", "d")
      const result = HashSet.difference(set1, set2)

      Assert.strictEquals(HashSet.size(result), 2)
      Assert.isTrue(HashSet.has(result, "a"))
      Assert.isTrue(HashSet.has(result, "c"))
      Assert.isFalse(HashSet.has(result, "b"))
    })

    it("isSubset checks whether all values exist in another set", () => {
      const small = HashSet.make("a", "b")
      const large = HashSet.make("a", "b", "c", "d")
      const other = HashSet.make("x", "y")

      Assert.isTrue(HashSet.isSubset(small, large))
      Assert.isFalse(HashSet.isSubset(large, small))
      Assert.isFalse(HashSet.isSubset(small, other))
      Assert.isTrue(HashSet.isSubset(small, small))
    })
  })

  describe("functional operations", () => {
    it("map transforms every value", () => {
      const numbers = HashSet.make(1, 2, 3)
      const doubled = HashSet.map(numbers, (n) => n * 2)

      Assert.strictEquals(HashSet.size(doubled), 3)
      Assert.isTrue(HashSet.has(doubled, 2))
      Assert.isTrue(HashSet.has(doubled, 4))
      Assert.isTrue(HashSet.has(doubled, 6))
    })

    it("map removes duplicate transformed values", () => {
      const strings = HashSet.make("apple", "banana", "cherry")
      const lengths = HashSet.map(strings, (s) => s.length)

      Assert.strictEquals(HashSet.size(lengths), 2) // 5 and 6 (apple=5, banana=6, cherry=6)
      Assert.isTrue(HashSet.has(lengths, 5))
      Assert.isTrue(HashSet.has(lengths, 6))
    })

    it("filter keeps values that satisfy the predicate", () => {
      const numbers = HashSet.make(1, 2, 3, 4, 5, 6)
      const evens = HashSet.filter(numbers, (n) => n % 2 === 0)

      Assert.strictEquals(HashSet.size(evens), 3)
      Assert.isTrue(HashSet.has(evens, 2))
      Assert.isTrue(HashSet.has(evens, 4))
      Assert.isTrue(HashSet.has(evens, 6))
      Assert.isFalse(HashSet.has(evens, 1))
    })

    it("some returns true when any value satisfies the predicate", () => {
      const numbers = HashSet.make(1, 2, 3, 4, 5)

      Assert.isTrue(HashSet.some(numbers, (n) => n > 3))
      Assert.isFalse(HashSet.some(numbers, (n) => n > 10))

      const empty = HashSet.empty<number>()
      Assert.isFalse(HashSet.some(empty, (n) => n > 0))
    })

    it("every returns true when all values satisfy the predicate", () => {
      const evens = HashSet.make(2, 4, 6, 8)

      Assert.isTrue(HashSet.every(evens, (n) => n % 2 === 0))
      Assert.isFalse(HashSet.every(evens, (n) => n > 5))

      const empty = HashSet.empty<number>()
      Assert.isTrue(HashSet.every(empty, (n) => n > 0)) // vacuously true
    })

    it("reduce folds every value into an accumulator", () => {
      const numbers = HashSet.make(1, 2, 3, 4, 5)
      const sum = HashSet.reduce(numbers, 0, (acc, n) => acc + n)

      Assert.strictEquals(sum, 15)

      const empty = HashSet.empty<number>()
      const zeroSum = HashSet.reduce(empty, 0, (acc, n) => acc + n)
      Assert.strictEquals(zeroSum, 0)
    })
  })

  describe("iteration", () => {
    it("Symbol.iterator iterates over the set values", () => {
      const set = HashSet.make("a", "b", "c")
      const values = Array.from(set).sort()

      Assert.equals(values, ["a", "b", "c"])
    })

    it("supports for...of iteration", () => {
      const set = HashSet.make("x", "y", "z")
      const collected = []

      for (const value of set) {
        collected.push(value)
      }

      Assert.equals(collected.sort(), ["x", "y", "z"])
    })
  })

  describe("equality and hashing", () => {
    it("structural equality ignores insertion order", () => {
      const set1 = HashSet.make("a", "b", "c")
      const set2 = HashSet.make("c", "b", "a") // Different order
      const set3 = HashSet.make("a", "b", "d") // Different content

      Assert.isTrue(Equal.equals(set1, set2))
      Assert.isFalse(Equal.equals(set1, set3))
    })

    it("hash is consistent for sets with the same values", () => {
      const set1 = HashSet.make("a", "b", "c")
      const set2 = HashSet.make("c", "b", "a") // Same content, different order

      Assert.strictEquals(Hash.hash(set1), Hash.hash(set2))
    })
  })

  describe("custom Equal objects", () => {
    class Person implements Equal.Equal {
      constructor(readonly id: string, readonly name: string) {}

      [Equal.symbol](other: unknown): boolean {
        return other instanceof Person && this.id === other.id
      }

      [Hash.symbol](): number {
        return Hash.string(this.id)
      }
    }

    it("uses Equal and Hash implementations for membership and uniqueness", () => {
      const alice1 = new Person("1", "Alice")
      const alice2 = new Person("1", "Alice") // Same ID
      const bob = new Person("2", "Bob")

      const people = HashSet.make(alice1, bob)

      Assert.isTrue(HashSet.has(people, alice2)) // Should find by ID
      Assert.strictEquals(HashSet.size(people), 2)

      const withDuplicate = HashSet.add(people, alice2)
      Assert.strictEquals(HashSet.size(withDuplicate), 2) // Should not add duplicate
    })
  })

  describe("type guards", () => {
    it("isHashSet identifies HashSet values", () => {
      const set = HashSet.make("a", "b", "c")
      const array = ["a", "b", "c"]
      const object = { a: 1, b: 2 }

      Assert.isTrue(HashSet.isHashSet(set))
      Assert.isFalse(HashSet.isHashSet(array))
      Assert.isFalse(HashSet.isHashSet(object))
      Assert.isFalse(HashSet.isHashSet(null))
      Assert.isFalse(HashSet.isHashSet(undefined))
    })
  })
})
