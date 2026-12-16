import { describe, it } from "@effect/vitest"
import * as Equal from "effect/Equal"
import { pipe } from "effect/Function"
import * as Hash from "effect/Hash"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { Assert } from "effect/testing"
import * as Trie from "effect/Trie"

describe("Trie", () => {
  it("equality rejects tries with different numbers of entries after a hash collision", () => {
    // Makes the "a" entry collide with the empty trie.
    const value = {
      [Hash.symbol]: () => -1520130700
    }
    const empty = Trie.empty<typeof value>()
    const nonEmpty = Trie.make(["a", value])

    Assert.strictEquals(Hash.hash(empty), Hash.hash(nonEmpty))
    Assert.isFalse(Equal.equals(empty, nonEmpty), "tries with different sizes must not be equal")
  })

  it("toString renders entries in iteration order", () => {
    const trie = pipe(
      Trie.empty<number>(),
      Trie.insert("a", 0),
      Trie.insert("b", 1)
    )

    Assert.strictEquals(
      String(trie),
      `Trie([["a",0],["b",1]])`
    )
  })

  it("toJSON renders tagged entries", () => {
    const trie = pipe(
      Trie.empty<number>(),
      Trie.insert("a", 0),
      Trie.insert("b", 1)
    )

    Assert.equals(trie.toJSON(), { _id: "Trie", values: [["a", 0], ["b", 1]] })
  })

  it("inspect renders the JSON representation", () => {
    if (typeof window !== "undefined") {
      return
    }
    // oxlint-disable-next-line @typescript-eslint/no-require-imports
    const { inspect } = require("node:util")

    const trie = pipe(
      Trie.empty<number>(),
      Trie.insert("a", 0),
      Trie.insert("b", 1)
    )

    Assert.equals(inspect(trie), inspect({ _id: "Trie", values: [["a", 0], ["b", 1]] }))
  })

  it("iterates no entries for an empty trie", () => {
    const trie = Trie.empty<string>()

    Assert.strictEquals(Trie.size(trie), 0)
    Assert.equals(Array.from(trie), [])
  })

  it("insert returns new tries and orders entries by key", () => {
    const trie1 = Trie.empty<number>().pipe(
      Trie.insert("call", 0)
    )

    const trie2 = trie1.pipe(Trie.insert("me", 1))
    const trie3 = trie2.pipe(Trie.insert("mind", 2))
    const trie4 = trie3.pipe(Trie.insert("mid", 3))

    Assert.equals(Array.from(trie1), [["call", 0]])
    Assert.equals(Array.from(trie2), [["call", 0], ["me", 1]])
    Assert.equals(Array.from(trie3), [["call", 0], ["me", 1], ["mind", 2]])
    Assert.equals(Array.from(trie4), [["call", 0], ["me", 1], ["mid", 3], ["mind", 2]])
  })

  it("insert replaces a key without mutating or growing the original", () => {
    const before = Trie.make(["a", 1])
    const after = Trie.insert(before, "a", 2)

    Assert.equals(
      [Array.from(before), Trie.size(before), Array.from(after), Trie.size(after)],
      [[["a", 1]], 1, [["a", 2]], 1],
      "replacement must be immutable and preserve size"
    )
  })

  it("stores the empty string key like any other key", () => {
    const base = Trie.make(["a", 2])
    const withEmpty = Trie.insert(base, "", 1)
    const removed = Trie.remove(withEmpty, "")

    Assert.equals(
      [Trie.size(withEmpty), Trie.has(withEmpty, ""), Array.from(withEmpty)],
      [2, true, [["", 1], ["a", 2]]]
    )
    Assert.equals(Array.from(Trie.make(["a", 2], ["", 1])), [["", 1], ["a", 2]])
    Assert.equals(
      [Array.from(base), Array.from(removed), Trie.size(removed)],
      [[["a", 2]], [["a", 2]], 1],
      "inserting and removing the empty key must not mutate other tries"
    )
  })

  it("fromIterable preserves an empty iterable", () => {
    const iterable: Array<[string, number]> = []
    const trie = Trie.fromIterable(iterable)
    Assert.equals(Array.from(trie), iterable)
  })

  it("make builds a trie from entry pairs", () => {
    const trie = Trie.make(["ca", 0], ["me", 1])
    Assert.equals(Array.from(trie), [["ca", 0], ["me", 1]])
    Assert.isTrue(Equal.equals(Trie.fromIterable([["ca", 0], ["me", 1]]), trie))
  })

  it("fromIterable builds the same trie as make", () => {
    const iterable: Array<[string, number]> = [["ca", 0], ["me", 1]]
    const trie = Trie.fromIterable(iterable)
    Assert.equals(Array.from(trie), iterable)
    Assert.isTrue(Equal.equals(Trie.make(["ca", 0], ["me", 1]), trie))
  })

  it("fromIterable orders entries by key", () => {
    const iterable: Array<readonly [string, number]> = [["call", 0], ["me", 1], ["mind", 2], ["mid", 3]]
    const trie = Trie.fromIterable(iterable)
    Assert.equals(Array.from(trie), [["call", 0], ["me", 1], ["mid", 3], ["mind", 2]])
  })

  it("fromIterable preserves already sorted entries", () => {
    const iterable: Array<[string, number]> = [["a", 0], ["b", 1]]
    const trie = Trie.fromIterable(iterable)
    Assert.equals(Array.from(trie), iterable)
  })

  it("fromIterable accepts a single entry", () => {
    const iterable: Array<[string, number]> = [["a", 0]]
    const trie = Trie.fromIterable(iterable)
    Assert.equals(Array.from(trie), iterable)
  })

  it("fromIterable orders keys when one key is a prefix", () => {
    const iterable: Array<[string, number]> = [["shells", 0], ["she", 1]]
    const trie = Trie.fromIterable(iterable)
    Assert.equals(Array.from(trie), [["she", 1], ["shells", 0]])
  })

  it("size counts stored keys", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("a", 0),
      Trie.insert("b", 1)
    )

    Assert.strictEquals(Trie.size(trie), 2)
  })

  it("isEmpty distinguishes empty and populated tries", () => {
    const trie = Trie.empty<number>()
    const trie1 = trie.pipe(Trie.insert("ma", 0))
    Assert.isTrue(Trie.isEmpty(trie))
    Assert.isFalse(Trie.isEmpty(trie1))
  })

  it("get returns Some only for exact keys", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1),
      Trie.insert("mind", 2),
      Trie.insert("mid", 3)
    )
    Assert.some(Trie.get(trie, "call"), 0)
    Assert.some(Trie.get(trie, "me"), 1)
    Assert.some(Trie.get(trie, "mind"), 2)
    Assert.some(Trie.get(trie, "mid"), 3)
    Assert.isNone(Trie.get(trie, "cale"))
    Assert.isNone(Trie.get(trie, "ma"))
    Assert.isNone(Trie.get(trie, "midn"))
    Assert.isNone(Trie.get(trie, "mea"))
  })

  it("stores undefined values", () => {
    const trie = Trie.make(["a", undefined])

    Assert.strictEquals(Trie.size(trie), 1)
    Assert.isTrue(Option.isSome(Trie.get(trie, "a")), "an inserted undefined value must remain present")
    Assert.equals(Array.from(trie), [["a", undefined]])
  })

  it("get distinguishes complete keys from prefixes", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    Assert.isNone(Trie.get(trie, "sell"))
    Assert.some(Trie.get(trie, "sells"), 1)
    Assert.isNone(Trie.get(trie, "shell"))
    Assert.some(Trie.get(trie, "she"), 2)
  })

  it("has returns true only for exact keys", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1),
      Trie.insert("mind", 2),
      Trie.insert("mid", 3)
    )
    Assert.isTrue(Trie.has(trie, "call"))
    Assert.isTrue(Trie.has(trie, "me"))
    Assert.isTrue(Trie.has(trie, "mind"))
    Assert.isTrue(Trie.has(trie, "mid"))
    Assert.isFalse(Trie.has(trie, "cale"))
    Assert.isFalse(Trie.has(trie, "ma"))
    Assert.isFalse(Trie.has(trie, "midn"))
    Assert.isFalse(Trie.has(trie, "mea"))
  })

  it("getUnsafe returns the value or throws when the key is missing", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1)
    )
    Assert.throws(() => Trie.getUnsafe(trie, "mae"))
  })

  it("remove deletes a key without mutating the original trie", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1),
      Trie.insert("mind", 2),
      Trie.insert("mid", 3)
    )

    const trie1 = trie.pipe(Trie.remove("call"))
    const trie2 = trie1.pipe(Trie.remove("mea"))

    Assert.some(Trie.get(trie, "call"), 0)
    Assert.isNone(Trie.get(trie1, "call"))
    Assert.isNone(Trie.get(trie2, "call"))

    Assert.equals(Array.from(trie), [["call", 0], ["me", 1], ["mid", 3], ["mind", 2]])
    Assert.equals(Array.from(trie1), [["me", 1], ["mid", 3], ["mind", 2]])
    Assert.equals(Array.from(trie2), [["me", 1], ["mid", 3], ["mind", 2]])
  })

  it("remove preserves a valued prefix", () => {
    const trie = Trie.make(["ab", 1], ["abc", 2]).pipe(Trie.remove("abc"))

    Assert.equals(Array.from(trie), [["ab", 1]], "valued prefix should remain after removing its extension")
  })

  it("keys returns keys in sorted order", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("cab", 0),
      Trie.insert("abc", 1),
      Trie.insert("bca", 2)
    )

    const result = Array.from(Trie.keys(trie))
    Assert.equals(result, ["abc", "bca", "cab"])
  })

  it("entries stays exhausted while the trie remains reusable", () => {
    const trie = Trie.make(["app", 1])
    const iterator = Trie.entries(trie)

    Assert.equals(Array.from(iterator), [["app", 1]])
    Assert.equals(Array.from(iterator), [])
    Assert.equals(Array.from(trie), [["app", 1]])
    Assert.equals(Array.from(trie), [["app", 1]])
  })

  it("keys orders nested prefixes alphabetically", () => {
    const trie = Trie.make(
      ["abc", 0],
      ["bac", 0],
      ["b", 0],
      ["ca", 0],
      ["cac", 0],
      ["c", 0],
      ["abb", 0],
      ["ba", 0],
      ["a", 0],
      ["bca", 0],
      ["cab", 0],
      ["dca", 0],
      ["ab", 0],
      ["adc", 0]
    )

    const result = Array.from(Trie.keys(trie))
    Assert.equals(result, [
      "a",
      "ab",
      "abb",
      "abc",
      "adc",
      "b",
      "ba",
      "bac",
      "bca",
      "c",
      "ca",
      "cab",
      "cac",
      "dca"
    ])
  })

  it("values follow key iteration order", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1),
      Trie.insert("and", 2)
    )

    const result = Array.from(Trie.values(trie))
    Assert.equals(result, [2, 0, 1])
  })

  it("entries iterates key-value pairs in sorted order", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1)
    )

    const result = Array.from(Trie.entries(trie))
    Assert.equals(result, [["call", 0], ["me", 1]])
  })

  it("toEntries returns a sorted entry array", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("call", 0),
      Trie.insert("me", 1)
    )

    const result = Trie.toEntries(trie)
    Assert.equals(result, [["call", 0], ["me", 1]])
  })

  it("keysWithPrefix returns matching keys in sorted order", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("she", 0),
      Trie.insert("shells", 1),
      Trie.insert("sea", 2),
      Trie.insert("sells", 3),
      Trie.insert("by", 4),
      Trie.insert("the", 5),
      Trie.insert("sea", 6),
      Trie.insert("shore", 7)
    )

    const result = Array.from(Trie.keysWithPrefix(trie, "she"))
    Assert.equals(result, ["she", "shells"])
  })

  it("valuesWithPrefix returns matching values in key order", () => {
    const trie = pipe(
      Trie.empty<number>(),
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("sea", 2),
      Trie.insert("she", 3)
    )

    const result = Array.from(Trie.valuesWithPrefix(trie, "she"))
    Assert.equals(result, [3, 0])
  })

  it("valuesWithPrefix resumes iteration with matching values", () => {
    const trie = Trie.make(["app", 1], ["apple", 2], ["banana", 3])
    const iterator = Trie.valuesWithPrefix(trie, "app")

    Assert.equals(iterator.next(), { done: false, value: 1 })
    Assert.equals(Array.from(iterator), [2])
    Assert.equals(Array.from(iterator), [])
  })

  it("entriesWithPrefix returns matching entries in key order", () => {
    const trie = pipe(
      Trie.empty<number>(),
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("sea", 2),
      Trie.insert("she", 3)
    )

    const result = Array.from(Trie.entriesWithPrefix(trie, "she"))
    Assert.equals(result, [["she", 3], ["shells", 0]])
  })

  it("toEntriesWithPrefix preserves prefix boundaries and UTF-16 order", () => {
    const trie = Trie.make(["a\uE000", 2], ["a😀", 1], ["a", undefined], ["", 0])
    const matches: Array<[string, number | undefined]> = [["a", undefined], ["a😀", 1], ["a\uE000", 2]]

    Assert.equals(Trie.toEntriesWithPrefix(trie, "a"), matches)
    Assert.equals(Trie.toEntriesWithPrefix(trie, "a\uD83D"), [["a😀", 1]])
    Assert.equals(Trie.toEntriesWithPrefix(trie, ""), [["", 0], ...matches])
    Assert.equals(Trie.toEntriesWithPrefix(trie, "ab"), [])
    Assert.equals(Trie.toEntriesWithPrefix(Trie.empty(), "a"), [])
  })

  it("longestPrefixOf returns the longest stored key that prefixes the input", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    Assert.isNone(Trie.longestPrefixOf(trie, "sell"))
    Assert.some(Trie.longestPrefixOf(trie, "sells"), ["sells", 1])
    Assert.some(Trie.longestPrefixOf(trie, "shell"), ["she", 2])
    Assert.some(Trie.longestPrefixOf(trie, "shellsort"), ["shells", 0])
  })

  it("longestPrefixOf falls back to a stored empty key", () => {
    const trie = Trie.make(["", 1], ["a", 2])

    Assert.some(Trie.longestPrefixOf(trie, "xyz"), ["", 1])
    Assert.some(Trie.longestPrefixOf(trie, ""), ["", 1])
    Assert.some(Trie.longestPrefixOf(trie, "ab"), ["a", 2])
  })

  it("longestPrefixOf ignores valued sibling nodes that do not match the input", () => {
    const trie = Trie.make(["a", 1], ["b", 2])

    Assert.isTrue(
      Option.isNone(Trie.longestPrefixOf(trie, "c")),
      "a non-matching sibling must not be reported as a prefix"
    )
  })

  it("map transforms values and can use keys", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    const trieMapV = Trie.empty<number>().pipe(
      Trie.insert("shells", 1),
      Trie.insert("sells", 2),
      Trie.insert("she", 3)
    )

    const trieMapK = Trie.empty<number>().pipe(
      Trie.insert("shells", 6),
      Trie.insert("sells", 5),
      Trie.insert("she", 3)
    )

    Assert.isTrue(Equal.equals(Trie.map(trie, (v) => v + 1), trieMapV))
    Assert.isTrue(Equal.equals(Trie.map(trie, (_, k) => k.length), trieMapK))
  })

  it("filter keeps entries by value or key", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    const trieMapV = Trie.empty<number>().pipe(
      Trie.insert("she", 2)
    )

    const trieMapK = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1)
    )

    Assert.isTrue(Equal.equals(Trie.filter(trie, (v) => v > 1), trieMapV))
    Assert.isTrue(Equal.equals(Trie.filter(trie, (_, k) => k.length > 3), trieMapK))
  })

  it("filterMap keeps Result successes and can use keys", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    const trieMapV = Trie.empty<number>().pipe(
      Trie.insert("she", 2)
    )

    const trieMapK = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1)
    )

    Assert.isTrue(Equal.equals(Trie.filterMap(trie, (v) => v > 1 ? Result.succeed(v) : Result.failVoid), trieMapV))
    Assert.isTrue(
      Equal.equals(Trie.filterMap(trie, (v, k) => k.length > 3 ? Result.succeed(v) : Result.failVoid), trieMapK)
    )
  })

  it("compact keeps Some values", () => {
    const trie = Trie.empty<Option.Option<number>>().pipe(
      Trie.insert("shells", Option.some(0)),
      Trie.insert("sells", Option.none()),
      Trie.insert("she", Option.some(2))
    )

    const trieMapV = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("she", 2)
    )

    Assert.isTrue(Equal.equals(Trie.compact(trie), trieMapV))
  })

  it("modify updates an existing key and ignores a missing key", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    Assert.some(trie.pipe(Trie.modify("she", (v) => v + 10), Trie.get("she")), 12)
    Assert.isTrue(Equal.equals(trie.pipe(Trie.modify("me", (v) => v)), trie))
  })

  it("removeMany deletes all matching keys", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    Assert.isTrue(
      Equal.equals(trie.pipe(Trie.removeMany(["she", "sells"])), Trie.empty<number>().pipe(Trie.insert("shells", 0)))
    )
  })

  it("insertMany inserts all entries", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    const trieInsert = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insertMany(
        [["sells", 1], ["she", 2]]
      )
    )

    Assert.isTrue(Equal.equals(trie, trieInsert))
  })

  it("reduce visits entries in key order", () => {
    const trie = Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2)
    )

    Assert.strictEquals(
      trie.pipe(
        Trie.reduce(0, (acc, n) => acc + n)
      ),
      3
    )
    Assert.strictEquals(
      trie.pipe(
        Trie.reduce(10, (acc, n) => acc + n)
      ),
      13
    )
    Assert.strictEquals(
      trie.pipe(
        Trie.reduce("", (acc, _, key) => acc + key)
      ),
      "sellssheshells"
    )
  })

  it("forEach", () => {
    let value = 0

    Trie.empty<number>().pipe(
      Trie.insert("shells", 0),
      Trie.insert("sells", 1),
      Trie.insert("she", 2),
      Trie.forEach((n, key) => {
        value += n + key.length
      })
    )

    Assert.strictEquals(value, 17)
  })

  it("Equal compares tries by entries", () => {
    Assert.isTrue(Equal.equals(Trie.empty<number>(), Trie.empty<number>()))
    Assert.isTrue(Equal.equals(
      Trie.make(["call", 0], ["me", 1]),
      Trie.make(["call", 0], ["me", 1])
    ))
  })
})
