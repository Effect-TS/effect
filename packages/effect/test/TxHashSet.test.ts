import { describe, it } from "@effect/vitest"
import { Effect, Equal, Fiber, Hash, HashSet, TxHashSet, TxRef } from "effect"
import { Assert } from "effect/testing"

class TestValue implements Equal.Equal {
  constructor(readonly value: string) {}

  [Equal.symbol](other: unknown): boolean {
    return other instanceof TestValue && this.value === other.value
  }

  [Hash.symbol](): number {
    return Hash.string(this.value)
  }

  toString(): string {
    return `TestValue(${this.value})`
  }
}

describe("TxHashSet", () => {
  describe("constructors", () => {
    it.effect("fromIterable preserves a one-shot iterable across transaction retries", () =>
      Effect.gen(function*() {
        const gate = yield* TxRef.make(false)
        const operation = TxHashSet.fromIterable((function*() {
          yield "a"
          yield "b"
          yield "a"
        })())
        const fiber = yield* Effect.forkChild(
          Effect.tx(Effect.gen(function*() {
            const txSet = yield* operation
            if (!(yield* TxRef.get(gate))) return yield* Effect.txRetry
            return txSet
          })),
          { startImmediately: true }
        )
        yield* TxRef.set(gate, true)
        const txSet = yield* Fiber.join(fiber)
        Assert.equals(Array.from(yield* TxHashSet.toHashSet(txSet)).sort(), ["a", "b"])
      }))

    it.effect("empty creates an empty TxHashSet", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.empty<string>()
        const size = yield* TxHashSet.size(txSet)
        const isEmpty = yield* TxHashSet.isEmpty(txSet)

        Assert.strictEquals(size, 0)
        Assert.strictEquals(isEmpty, true)
      })))

    it.effect("make creates TxHashSet from values", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("a", "b", "c")
        const size = yield* TxHashSet.size(txSet)

        Assert.strictEquals(size, 3)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "a"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "b"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "c"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "d"), false)
      })))

    it.effect("make removes duplicates", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("a", "b", "a", "c", "b")
        const size = yield* TxHashSet.size(txSet)

        Assert.strictEquals(size, 3)
      })))

    it.effect("fromIterable creates TxHashSet from iterable", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.fromIterable(["x", "y", "z", "x", "y"])
        const size = yield* TxHashSet.size(txSet)

        Assert.strictEquals(size, 3)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "x"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "y"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "z"), true)
      })))

    it.effect("fromIterable creates independent sets on each execution", () =>
      Effect.gen(function*() {
        const make = TxHashSet.fromIterable((function*() {
          yield "a"
        })())
        const first = yield* Effect.tx(make)
        yield* Effect.tx(TxHashSet.clear(first))
        const second = yield* Effect.tx(make)

        Assert.strictEquals(yield* Effect.tx(TxHashSet.size(second)), 1)
        Assert.strictEquals(yield* Effect.tx(TxHashSet.has(second, "a")), true)
        Assert.strictEquals(yield* Effect.tx(TxHashSet.size(first)), 0)
      }))

    it.effect("fromHashSet creates TxHashSet from HashSet", () =>
      Effect.tx(Effect.gen(function*() {
        const hashSet = HashSet.make("foo", "bar", "baz")
        const txSet = yield* TxHashSet.fromHashSet(hashSet)
        const size = yield* TxHashSet.size(txSet)

        Assert.strictEquals(size, 3)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "foo"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "bar"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "baz"), true)
      })))
  })

  describe("type guards", () => {
    it.effect("isTxHashSet identifies TxHashSet instances", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make(1, 2, 3)
        const hashSet = HashSet.make(1, 2, 3)
        const array = [1, 2, 3]

        Assert.isTrue(TxHashSet.isTxHashSet(txSet))
        Assert.isFalse(TxHashSet.isTxHashSet(hashSet))
        Assert.isFalse(TxHashSet.isTxHashSet(array))
        Assert.isFalse(TxHashSet.isTxHashSet(null))
        Assert.isFalse(TxHashSet.isTxHashSet(undefined))
      })))
  })

  describe("basic operations", () => {
    it.effect("add adds values to TxHashSet", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("a", "b")

        yield* TxHashSet.add(txSet, "c")
        Assert.strictEquals(yield* TxHashSet.size(txSet), 3)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "c"), true)

        // Adding existing value has no effect
        yield* TxHashSet.add(txSet, "a")
        Assert.strictEquals(yield* TxHashSet.size(txSet), 3)
      })))

    it.effect("remove removes values from TxHashSet", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("a", "b", "c")

        const removed = yield* TxHashSet.remove(txSet, "b")
        Assert.strictEquals(removed, true)
        Assert.strictEquals(yield* TxHashSet.size(txSet), 2)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "b"), false)

        // Removing non-existent value returns false
        const notRemoved = yield* TxHashSet.remove(txSet, "d")
        Assert.strictEquals(notRemoved, false)
        Assert.strictEquals(yield* TxHashSet.size(txSet), 2)
      })))

    it.effect("has checks for value existence", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("apple", "banana", "cherry")

        Assert.strictEquals(yield* TxHashSet.has(txSet, "apple"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "grape"), false)
      })))

    it.effect("size returns correct count", () =>
      Effect.tx(Effect.gen(function*() {
        const empty = yield* TxHashSet.empty<string>()
        Assert.strictEquals(yield* TxHashSet.size(empty), 0)

        const small = yield* TxHashSet.make("a", "b")
        Assert.strictEquals(yield* TxHashSet.size(small), 2)

        const fromIterable = yield* TxHashSet.fromIterable(["x", "y", "z", "x", "y"])
        Assert.strictEquals(yield* TxHashSet.size(fromIterable), 3)
      })))

    it.effect("isEmpty and isNonEmpty check the set", () =>
      Effect.tx(Effect.gen(function*() {
        const empty = yield* TxHashSet.empty<string>()
        Assert.strictEquals(yield* TxHashSet.isEmpty(empty), true)
        Assert.strictEquals(yield* TxHashSet.isNonEmpty(empty), false)

        const nonEmpty = yield* TxHashSet.make("a")
        Assert.strictEquals(yield* TxHashSet.isEmpty(nonEmpty), false)
        Assert.strictEquals(yield* TxHashSet.isNonEmpty(nonEmpty), true)
      })))

    it.effect("clear removes all values", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("a", "b", "c")
        Assert.strictEquals(yield* TxHashSet.size(txSet), 3)

        yield* TxHashSet.clear(txSet)
        Assert.strictEquals(yield* TxHashSet.size(txSet), 0)
        Assert.strictEquals(yield* TxHashSet.isEmpty(txSet), true)
      })))
  })

  describe("set operations", () => {
    it.effect("union combines two sets", () =>
      Effect.tx(Effect.gen(function*() {
        const set1 = yield* TxHashSet.make("a", "b")
        const set2 = yield* TxHashSet.make("b", "c")
        const combined = yield* TxHashSet.union(set1, set2)

        const values = yield* TxHashSet.toHashSet(combined)
        const sortedValues = Array.from(values).sort()
        Assert.equals(sortedValues, ["a", "b", "c"])
        Assert.strictEquals(yield* TxHashSet.size(combined), 3)
      })))

    it.effect("intersection finds common elements", () =>
      Effect.tx(Effect.gen(function*() {
        const set1 = yield* TxHashSet.make("a", "b", "c")
        const set2 = yield* TxHashSet.make("b", "c", "d")
        const common = yield* TxHashSet.intersection(set1, set2)

        const values = yield* TxHashSet.toHashSet(common)
        const sortedValues = Array.from(values).sort()
        Assert.equals(sortedValues, ["b", "c"])
        Assert.strictEquals(yield* TxHashSet.size(common), 2)
      })))

    it.effect("difference finds elements only in first set", () =>
      Effect.tx(Effect.gen(function*() {
        const set1 = yield* TxHashSet.make("a", "b", "c")
        const set2 = yield* TxHashSet.make("b", "d")
        const diff = yield* TxHashSet.difference(set1, set2)

        const values = yield* TxHashSet.toHashSet(diff)
        const sortedValues = Array.from(values).sort()
        Assert.equals(sortedValues, ["a", "c"])
        Assert.strictEquals(yield* TxHashSet.size(diff), 2)
      })))

    it.effect("isSubset checks subset relationship", () =>
      Effect.tx(Effect.gen(function*() {
        const small = yield* TxHashSet.make("a", "b")
        const large = yield* TxHashSet.make("a", "b", "c", "d")
        const other = yield* TxHashSet.make("x", "y")

        Assert.strictEquals(yield* TxHashSet.isSubset(small, large), true)
        Assert.strictEquals(yield* TxHashSet.isSubset(large, small), false)
        Assert.strictEquals(yield* TxHashSet.isSubset(small, other), false)
        Assert.strictEquals(yield* TxHashSet.isSubset(small, small), true)
      })))
  })

  describe("query operations", () => {
    it.effect("some tests if any element satisfies predicate", () =>
      Effect.tx(Effect.gen(function*() {
        const numbers = yield* TxHashSet.make(1, 2, 3, 4, 5)

        Assert.strictEquals(yield* TxHashSet.some(numbers, (n) => n > 3), true)
        Assert.strictEquals(yield* TxHashSet.some(numbers, (n) => n > 10), false)

        const empty = yield* TxHashSet.empty<number>()
        Assert.strictEquals(yield* TxHashSet.some(empty, (n) => n > 0), false)
      })))

    it.effect("every tests if all elements satisfy predicate", () =>
      Effect.tx(Effect.gen(function*() {
        const numbers = yield* TxHashSet.make(2, 4, 6, 8)

        Assert.strictEquals(yield* TxHashSet.every(numbers, (n) => n % 2 === 0), true)
        Assert.strictEquals(yield* TxHashSet.every(numbers, (n) => n > 5), false)

        const empty = yield* TxHashSet.empty<number>()
        Assert.strictEquals(yield* TxHashSet.every(empty, (n) => n > 0), true) // vacuously true
      })))
  })

  describe("functional operations", () => {
    it.effect("map transforms values", () =>
      Effect.tx(Effect.gen(function*() {
        const numbers = yield* TxHashSet.make(1, 2, 3)
        const doubled = yield* TxHashSet.map(numbers, (n) => n * 2)

        const values = yield* TxHashSet.toHashSet(doubled)
        const sortedValues = Array.from(values).sort()
        Assert.equals(sortedValues, [2, 4, 6])
        Assert.strictEquals(yield* TxHashSet.size(doubled), 3)
      })))

    it.effect("map can reduce size with duplicate results", () =>
      Effect.tx(Effect.gen(function*() {
        const strings = yield* TxHashSet.make("apple", "banana", "cherry")
        const lengths = yield* TxHashSet.map(strings, (s) => s.length)

        const values = yield* TxHashSet.toHashSet(lengths)
        const sortedValues = Array.from(values).sort()
        Assert.equals(sortedValues, [5, 6]) // apple=5, banana=6, cherry=6
      })))

    it.effect("filter keeps only matching values", () =>
      Effect.tx(Effect.gen(function*() {
        const numbers = yield* TxHashSet.make(1, 2, 3, 4, 5, 6)
        const evens = yield* TxHashSet.filter(numbers, (n) => n % 2 === 0)

        const values = yield* TxHashSet.toHashSet(evens)
        const sortedValues = Array.from(values).sort()
        Assert.equals(sortedValues, [2, 4, 6])
        Assert.strictEquals(yield* TxHashSet.size(evens), 3)
      })))

    it.effect("reduce accumulates values", () =>
      Effect.tx(Effect.gen(function*() {
        const numbers = yield* TxHashSet.make(1, 2, 3, 4, 5)
        const sum = yield* TxHashSet.reduce(numbers, 0, (acc, n) => acc + n)

        Assert.strictEquals(sum, 15)

        const strings = yield* TxHashSet.make("a", "b", "c")
        const concatenated = yield* TxHashSet.reduce(strings, "", (acc, s) => acc + s)

        // Order may vary, but all letters should be present
        Assert.strictEquals(concatenated.length, 3)
        Assert.isTrue(concatenated.includes("a"))
        Assert.isTrue(concatenated.includes("b"))
        Assert.isTrue(concatenated.includes("c"))
      })))
  })

  describe("conversions", () => {
    it.effect("toHashSet creates immutable snapshot", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("x", "y", "z")
        const hashSet = yield* TxHashSet.toHashSet(txSet)

        Assert.strictEquals(HashSet.size(hashSet), 3)
        Assert.isTrue(HashSet.has(hashSet, "y"))

        // hashSet is a snapshot - modifications to txSet don't affect it
        yield* TxHashSet.add(txSet, "w")
        Assert.strictEquals(HashSet.size(hashSet), 3) // unchanged
        Assert.strictEquals(yield* TxHashSet.size(txSet), 4)
      })))
  })

  describe("custom Equal objects", () => {
    it.effect("works with custom Equal implementations", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make(
          new TestValue("alice"),
          new TestValue("bob"),
          new TestValue("charlie")
        )

        Assert.strictEquals(yield* TxHashSet.size(txSet), 3)
        Assert.strictEquals(yield* TxHashSet.has(txSet, new TestValue("alice")), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, new TestValue("dave")), false)

        // Adding duplicate based on Equal should have no effect
        yield* TxHashSet.add(txSet, new TestValue("alice"))
        Assert.strictEquals(yield* TxHashSet.size(txSet), 3)

        // Removing should work with Equal
        const removed = yield* TxHashSet.remove(txSet, new TestValue("bob"))
        Assert.strictEquals(removed, true)
        Assert.strictEquals(yield* TxHashSet.size(txSet), 2)
        Assert.strictEquals(yield* TxHashSet.has(txSet, new TestValue("bob")), false)
      })))
  })

  describe("transactional behavior", () => {
    it.effect("operations are atomic within transactions", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.make("a", "b", "c")

        const hasCherry = yield* TxHashSet.has(txSet, "c")
        if (hasCherry) {
          yield* TxHashSet.remove(txSet, "c")
          yield* TxHashSet.add(txSet, "orange")
        }
        yield* TxHashSet.add(txSet, "grape")

        Assert.strictEquals(yield* TxHashSet.size(txSet), 4)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "c"), false)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "orange"), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, "grape"), true)
      })))

    it.effect("multiple set operations work together", () =>
      Effect.tx(Effect.gen(function*() {
        const set1 = yield* TxHashSet.make("a", "b", "c")
        const set2 = yield* TxHashSet.make("c", "d", "e")

        yield* TxHashSet.add(set1, "f")
        yield* TxHashSet.remove(set2, "d")

        const intersection = yield* TxHashSet.intersection(set1, set2)
        const commonSize = yield* TxHashSet.size(intersection)

        if (commonSize > 0) {
          yield* TxHashSet.add(set1, "shared")
          yield* TxHashSet.add(set2, "shared")
        }

        Assert.strictEquals(yield* TxHashSet.has(set1, "f"), true)
        Assert.strictEquals(yield* TxHashSet.has(set1, "shared"), true)
        Assert.strictEquals(yield* TxHashSet.has(set2, "d"), false)
        Assert.strictEquals(yield* TxHashSet.has(set2, "shared"), true)
      })))
  })

  describe("stress testing", () => {
    it.effect("handles large number of operations", () =>
      Effect.tx(Effect.gen(function*() {
        const txSet = yield* TxHashSet.empty<number>()

        // Add 1000 numbers
        for (let i = 0; i < 1000; i++) {
          yield* TxHashSet.add(txSet, i)
        }

        Assert.strictEquals(yield* TxHashSet.size(txSet), 1000)

        // Check random elements
        Assert.strictEquals(yield* TxHashSet.has(txSet, 500), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, 999), true)
        Assert.strictEquals(yield* TxHashSet.has(txSet, 1000), false)

        // Remove half the elements
        for (let i = 0; i < 500; i++) {
          yield* TxHashSet.remove(txSet, i)
        }

        Assert.strictEquals(yield* TxHashSet.size(txSet), 500)
        Assert.strictEquals(yield* TxHashSet.has(txSet, 250), false)
        Assert.strictEquals(yield* TxHashSet.has(txSet, 750), true)
      })))

    it.effect("functional operations work with large sets", () =>
      Effect.tx(Effect.gen(function*() {
        const numbers = yield* TxHashSet.fromIterable(Array.from({ length: 100 }, (_, i) => i))

        const evens = yield* TxHashSet.filter(numbers, (n) => n % 2 === 0)
        Assert.strictEquals(yield* TxHashSet.size(evens), 50)

        const doubled = yield* TxHashSet.map(evens, (n) => n * 2)
        Assert.strictEquals(yield* TxHashSet.size(doubled), 50)

        const sum = yield* TxHashSet.reduce(evens, 0, (acc, n) => acc + n)
        Assert.strictEquals(sum, 2450) // sum of even numbers 0 to 98
      })))
  })

  describe("edge cases", () => {
    it.effect("handles empty set operations correctly", () =>
      Effect.tx(Effect.gen(function*() {
        const empty1 = yield* TxHashSet.empty<string>()
        const empty2 = yield* TxHashSet.empty<string>()
        const nonEmpty = yield* TxHashSet.make("a", "b")

        const emptyUnion = yield* TxHashSet.union(empty1, empty2)
        Assert.strictEquals(yield* TxHashSet.size(emptyUnion), 0)

        const nonEmptyUnion = yield* TxHashSet.union(empty1, nonEmpty)
        Assert.strictEquals(yield* TxHashSet.size(nonEmptyUnion), 2)

        const emptyIntersection = yield* TxHashSet.intersection(empty1, nonEmpty)
        Assert.strictEquals(yield* TxHashSet.size(emptyIntersection), 0)

        Assert.strictEquals(yield* TxHashSet.isSubset(empty1, nonEmpty), true)
        Assert.strictEquals(yield* TxHashSet.isSubset(nonEmpty, empty1), false)
      })))

    it.effect("handles single element sets", () =>
      Effect.tx(Effect.gen(function*() {
        const single = yield* TxHashSet.make("only")

        Assert.strictEquals(yield* TxHashSet.size(single), 1)
        Assert.strictEquals(yield* TxHashSet.has(single, "only"), true)
        Assert.strictEquals(yield* TxHashSet.isEmpty(single), false)

        yield* TxHashSet.clear(single)
        Assert.strictEquals(yield* TxHashSet.size(single), 0)
        Assert.strictEquals(yield* TxHashSet.isEmpty(single), true)
      })))
  })
})
