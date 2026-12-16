import { describe, it } from "@effect/vitest"
import type { Predicate } from "effect"
import { Array as Arr, Chunk, Equal, Equivalence, Option, Order, Result } from "effect"
import { identity, pipe } from "effect/Function"
import { Assert } from "effect/testing"
import * as fc from "fast-check"

const assertTuple = <A, B>(
  actual: [Chunk.Chunk<A>, Chunk.Chunk<B>],
  expected: [Chunk.Chunk<A>, Chunk.Chunk<B>]
) => {
  Assert.equals(actual[0], expected[0])
  Assert.equals(actual[1], expected[1])
}

describe("Chunk", () => {
  it("Equal.equals", () => {
    Assert.isTrue(Equal.equals(Chunk.make(0), Chunk.make(0)))
    Assert.isTrue(Equal.equals(Chunk.make(1, 2, 3), Chunk.make(1, 2, 3)))
    Assert.isFalse(Equal.equals(Chunk.make(1, 2, 3), Chunk.make(1, 2)))
    Assert.isFalse(Equal.equals(Chunk.make(1, 2), Chunk.make(1, 2, 3)))
    Assert.isFalse(Equal.equals(Chunk.make(1, 2, 3), Chunk.make(1, "a", 3)))
    Assert.isFalse(Equal.equals(Chunk.make(0), [0]))
  })

  it("toString", () => {
    Assert.strictEquals(
      String(Chunk.make(0, 1, 2)),
      `Chunk([0,1,2])`
    )
    Assert.strictEquals(
      String(Chunk.make(Chunk.make(1, 2, 3))),
      `Chunk([Chunk([1,2,3])])`
    )
  })

  it("toJSON", () => {
    Assert.equals(Chunk.make(0, 1, 2).toJSON(), { _id: "Chunk", values: [0, 1, 2] })
    Assert.equals(Chunk.make(Chunk.make(1, 2, 3)).toJSON(), {
      _id: "Chunk",
      values: [{ _id: "Chunk", values: [1, 2, 3] }]
    })
  })

  it("inspect", () => {
    if (typeof window === "undefined") {
      // oxlint-disable-next-line @typescript-eslint/no-require-imports
      const { inspect } = require("node:util")
      Assert.equals(inspect(Chunk.make(0, 1, 2)), inspect({ _id: "Chunk", values: [0, 1, 2] }))
    }
  })

  it("modify", () => {
    Assert.isNone(pipe(Chunk.empty(), Chunk.modify(0, (n: number) => n * 2)))
    Assert.some(
      pipe(Chunk.make(1, 2, 3), Chunk.modify(0, (n: number) => n * 2)),
      Chunk.make(2, 2, 3)
    )
  })

  it("replace", () => {
    Assert.isNone(pipe(Chunk.empty(), Chunk.replace(0, 2)))
    Assert.some(pipe(Chunk.make(1, 2, 3), Chunk.replace(0, 2)), Chunk.make(2, 2, 3))
  })

  it("remove", () => {
    Assert.equals(pipe(Chunk.empty(), Chunk.remove(0)), Chunk.empty())
    Assert.equals(pipe(Chunk.make(1, 2, 3), Chunk.remove(0)), Chunk.make(2, 3))
  })

  it("chunksOf", () => {
    Assert.equals(pipe(Chunk.empty(), Chunk.chunksOf(2)), Chunk.empty())
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(2)),
      Chunk.make(Chunk.make(1, 2), Chunk.make(3, 4), Chunk.make(5))
    )
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5, 6), Chunk.chunksOf(2)),
      Chunk.make(Chunk.make(1, 2), Chunk.make(3, 4), Chunk.make(5, 6))
    )
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(1)),
      Chunk.make(Chunk.make(1), Chunk.make(2), Chunk.make(3), Chunk.make(4), Chunk.make(5))
    )
    Assert.equals(
      pipe(Chunk.make(1, 2, 3), Chunk.chunksOf(1.5)),
      Chunk.make(Chunk.make(1), Chunk.make(2), Chunk.make(3))
    )
    Assert.equals(pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(5)), Chunk.make(Chunk.make(1, 2, 3, 4, 5)))
    // out of bounds
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(0)),
      Chunk.make(Chunk.make(1), Chunk.make(2), Chunk.make(3), Chunk.make(4), Chunk.make(5))
    )
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(-1)),
      Chunk.make(Chunk.make(1), Chunk.make(2), Chunk.make(3), Chunk.make(4), Chunk.make(5))
    )
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(Number.NaN)),
      Chunk.make(Chunk.make(1), Chunk.make(2), Chunk.make(3), Chunk.make(4), Chunk.make(5))
    )
    Assert.equals(pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.chunksOf(10)), Chunk.make(Chunk.make(1, 2, 3, 4, 5)))
  })

  it(".pipe() method", () => {
    Assert.equals(Chunk.empty().pipe(Chunk.append(1)), Chunk.make(1))
  })

  describe("toArray", () => {
    it("should return an empty array for an empty chunk", () => {
      Assert.equals(Chunk.toArray(Chunk.empty()), [])
    })

    it("should return an array with the elements of the chunk", () => {
      Assert.equals(Chunk.toArray(Chunk.make(1, 2, 3)), [1, 2, 3])
    })

    it("should not affect the original chunk when the array is mutated", () => {
      const chunk = Chunk.make(1, 2, 3)
      const arr = Chunk.toArray(chunk)
      // mutate the array
      arr[1] = 4
      // the chunk should not be affected
      Assert.equals(Chunk.toArray(chunk), [1, 2, 3])
    })
  })

  describe("toReadonlyArray", () => {
    describe("Given an empty Chunk", () => {
      const chunk = Chunk.empty()
      it("should give back an empty readonly array", () => {
        Assert.equals(Chunk.toReadonlyArray(chunk), [])
      })
    })

    describe("Given a large Chunk", () => {
      const len = 100_000
      let chunk = Chunk.empty<number>()
      for (let i = 0; i < len; i++) chunk = Chunk.appendAll(Chunk.of(i), chunk)

      it("gives back a readonly array", () => {
        Assert.doesNotThrow(() => Chunk.toReadonlyArray(chunk))
        Assert.equals(Chunk.toReadonlyArray(chunk), Arr.reverse(Arr.range(0, len - 1)))
      })
    })

    describe(`Given an imbalanced left and right chunk`, () => {
      const len = 1_000
      let rchunk = Chunk.empty<number>()
      let lchunk = Chunk.empty<number>()
      for (let i = 0; i < len; i++) {
        rchunk = Chunk.appendAll(Chunk.of(i), rchunk)
        lchunk = Chunk.appendAll(lchunk, Chunk.of(i))
      }
      it("should have depth of +/- 3", () => {
        Assert.isTrue(rchunk.depth >= lchunk.depth - 3)
        Assert.isTrue(rchunk.depth <= lchunk.depth + 3)
      })
    })
  })

  describe("isChunk", () => {
    describe("Given a chunk", () => {
      const chunk = Chunk.make(0, 1)
      it("should be true", () => {
        Assert.isTrue(Chunk.isChunk(chunk))
      })
    })
    describe("Given an object", () => {
      const object = {}
      it("should be false", () => {
        Assert.isFalse(Chunk.isChunk(object))
      })
    })
  })

  describe("fromIterable", () => {
    describe("Given an iterable", () => {
      const myIterable = {
        [Symbol.iterator]() {
          let i = 0

          return {
            next() {
              i++
              return { value: i, done: i > 5 }
            }
          }
        }
      }

      it("should process it", () => {
        Assert.equals(Chunk.fromIterable(myIterable), Chunk.fromArrayUnsafe([1, 2, 3, 4, 5]))
      })
    })

    it("should return the same reference if the input is a Chunk", () => {
      const expected = Chunk.make(1, 2, 3)
      const actual = Chunk.fromIterable(expected)
      Assert.isTrue(actual === expected)
    })

    it("should copy an array input", () => {
      const source = [1, 2]
      const chunk = Chunk.fromIterable(source)
      source[0] = 9
      source.push(3)
      Assert.equals(Chunk.toArray(chunk), [1, 2])
      Assert.strictEquals(chunk.length, 2)
    })
  })

  describe("get", () => {
    describe("Given a Chunk and an index within the bounds", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2, 3])
      const index = 0

      it("should a Some with the value", () => {
        Assert.some(pipe(chunk, Chunk.get(index)), 1)
      })
    })

    describe("Given a Chunk and an index out of bounds", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2, 3])

      it("should return a None", () => {
        Assert.isNone(pipe(chunk, Chunk.get(4)))
      })
    })

    describe("Given a singleton Chunk and a fractional index in range", () => {
      const chunk = Chunk.make(1)

      it("should return the value at the floored index", () => {
        Assert.some(Chunk.get(chunk, 0.5), 1)
      })
    })

    describe("Given a non-finite index", () => {
      it("should return a None", () => {
        Assert.isNone(Chunk.get(Chunk.empty(), Number.NaN))
        Assert.isNone(Chunk.get(Chunk.make(1), Number.NaN))
        Assert.isNone(Chunk.get(Chunk.make(1, 2, 3), Number.NaN))
      })
    })
  })

  describe("getUnsafe", () => {
    it("returns the element at an in-bounds index", () => {
      Assert.strictEquals(Chunk.getUnsafe(Chunk.make(1), 0), 1)
      Assert.strictEquals(Chunk.getUnsafe(Chunk.fromArrayUnsafe([1, 2, 3]), 1), 2)
      Assert.strictEquals(pipe(Chunk.empty(), Chunk.prepend(2), Chunk.prepend(1), Chunk.getUnsafe(1)), 2)
      Assert.strictEquals(pipe(Chunk.empty(), Chunk.append(1), Chunk.append(2), Chunk.getUnsafe(1)), 2)
      fc.assert(fc.property(fc.array(fc.anything()), fc.array(fc.anything()), (a, b) => {
        const c = [...a, ...b]
        const d = Chunk.appendAll(Chunk.fromArrayUnsafe(b))(Chunk.fromArrayUnsafe(a))
        for (let i = 0; i < c.length; i++) {
          Assert.equals(Chunk.getUnsafe(i)(d), c[i])
        }
      }))
    })

    it("floors a fractional index", () => {
      Assert.strictEquals(Chunk.getUnsafe(Chunk.make(1), 0.5), 1)
    })

    it("throws for an out-of-bounds or non-finite index", () => {
      for (
        const chunk of [Chunk.empty(), Chunk.append(Chunk.empty(), 1), Chunk.make(1), Chunk.fromArrayUnsafe([1, 2])]
      ) {
        Assert.throws(() => pipe(chunk, Chunk.getUnsafe(4)))
      }
      Assert.throws(() => Chunk.getUnsafe(Chunk.make(1, 2), Number.NaN))
      fc.assert(fc.property(fc.array(fc.anything()), fc.array(fc.anything()), (arr1, arr2) => {
        const chunk: Chunk.Chunk<unknown> = Chunk.appendAll(Chunk.fromIterable(arr2))(Chunk.fromArrayUnsafe(arr1))
        Assert.throws(() => pipe(chunk, Chunk.getUnsafe(arr1.length + arr2.length)))
      }))
    })
  })

  it("append", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer()),
        fc.array(fc.integer(), { minLength: 0, maxLength: 120, size: "xlarge" }),
        (a, b) => {
          let chunk = Chunk.fromArrayUnsafe(a)
          b.forEach((e) => {
            chunk = Chunk.append(e)(chunk)
          })
          Assert.equals(Chunk.toReadonlyArray(chunk), [...a, ...b])
        }
      )
    )
  })

  it("prependAll", () => {
    Assert.equals(pipe(Chunk.empty(), Chunk.prependAll(Chunk.make(1))), Chunk.make(1))
    Assert.equals(pipe(Chunk.make(1), Chunk.prependAll(Chunk.empty())), Chunk.make(1))

    Assert.equals(pipe(Chunk.empty(), Chunk.prependAll(Chunk.make(1, 2))), Chunk.make(1, 2))
    Assert.equals(pipe(Chunk.make(1, 2), Chunk.prependAll(Chunk.empty())), Chunk.make(1, 2))

    Assert.equals(pipe(Chunk.make(2, 3), Chunk.prependAll(Chunk.make(1))), Chunk.make(1, 2, 3))
    Assert.equals(pipe(Chunk.make(3), Chunk.prependAll(Chunk.make(1, 2))), Chunk.make(1, 2, 3))
  })

  it("prepend", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer()),
        fc.array(fc.integer(), { minLength: 0, maxLength: 120, size: "xlarge" }),
        (a, b) => {
          let chunk = Chunk.fromArrayUnsafe(a)
          for (let i = b.length - 1; i >= 0; i--) {
            chunk = Chunk.prepend(b[i])(chunk)
          }
          Assert.equals(Chunk.toReadonlyArray(chunk), [...b, ...a])
        }
      )
    )
  })

  describe("count normalization", () => {
    it("normalizes NaN to a zero count", () => {
      const chunk = Chunk.make(1, 2, 3)
      Assert.equals(Chunk.take(chunk, Number.NaN), Chunk.empty())
      Assert.equals(Chunk.drop(chunk, Number.NaN), chunk)
      Assert.equals(Chunk.takeRight(chunk, Number.NaN), Chunk.empty())
      Assert.equals(Chunk.dropRight(chunk, Number.NaN), chunk)
      assertTuple(Chunk.splitAt(chunk, Number.NaN), [Chunk.empty(), chunk])
    })

    it("produces valid chunks for fractional counts", () => {
      const chunk = Chunk.make(1, 2, 3)
      Assert.equals(Chunk.toArray(Chunk.take(chunk, 1.5)), [1])
      Assert.equals(Chunk.toArray(Chunk.drop(chunk, 1.5)), [2, 3])
      Assert.equals(Chunk.toArray(Chunk.takeRight(chunk, 1.5)), [3])
      Assert.equals(Chunk.toArray(Chunk.dropRight(chunk, 1.5)), [1, 2])
    })
  })

  describe("take", () => {
    describe("Given a Chunk with more elements than the amount taken", () => {
      it("should return the subset", () => {
        Assert.equals(pipe(Chunk.fromArrayUnsafe([1, 2, 3]), Chunk.take(2)), Chunk.fromArrayUnsafe([1, 2]))
      })
    })

    describe("Given a Chunk with fewer elements than the amount taken", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2, 3])
      const amount = 5

      it("should return the available subset", () => {
        Assert.equals(pipe(chunk, Chunk.take(amount)), Chunk.fromArrayUnsafe([1, 2, 3]))
      })
    })

    describe("Given a slice Chunk with and an amount", () => {
      const chunk = pipe(Chunk.fromArrayUnsafe([1, 2, 3, 4, 5]), Chunk.take(4))
      const amount = 3

      it("should return the available subset", () => {
        Assert.equals(pipe(chunk, Chunk.take(amount)), Chunk.fromArrayUnsafe([1, 2, 3]))
      })
    })

    describe("Given a singleton Chunk with and an amount > 1", () => {
      const chunk = Chunk.make(1)
      const amount = 2

      it("should return the available subset", () => {
        Assert.equals(pipe(chunk, Chunk.take(amount)), Chunk.fromArrayUnsafe([1]))
      })
    })

    describe("Given a concatenated Chunk and an amount > 1", () => {
      const chunk = pipe(Chunk.of(1), Chunk.appendAll(Chunk.make(2, 3, 4)))
      const amount = 2

      it("should return the available subset", () => {
        Assert.equals(pipe(chunk, Chunk.take(amount), Chunk.toReadonlyArray), [1, 2])
      })
    })

    describe("Given a concatenated Chunk and an amount <= self.left", () => {
      it("should return the available subset", () => {
        const chunk = Chunk.appendAll(Chunk.make(2, 3, 4), Chunk.of(1))
        Assert.equals(pipe(chunk, Chunk.take(2), Chunk.toReadonlyArray), [2, 3])
        Assert.equals(pipe(chunk, Chunk.take(3), Chunk.toReadonlyArray), [2, 3, 4])
      })
    })
  })

  describe("make", () => {
    it("should return a NonEmptyChunk", () => {
      Assert.strictEquals(Chunk.make(0, 1).length, 2)
    })
  })

  describe("singleton", () => {
    it("should return a NonEmptyChunk", () => {
      Assert.strictEquals(Chunk.of(1).length, 1)
    })
    it("should return a ISingleton", () => {
      Assert.strictEquals(Chunk.of(1).backing._tag, "ISingleton")
    })
  })

  describe("drop", () => {
    it("should return self on 0", () => {
      const self = Chunk.make(0, 1)
      Assert.strictEquals(Chunk.drop(0)(self), self)
    })
    it("should drop twice", () => {
      const self = Chunk.make(0, 1, 2, 3)
      Assert.equals(Chunk.toReadonlyArray(Chunk.drop(1)(Chunk.drop(1)(self))), [2, 3])
    })
    it("should handle concatenated chunks", () => {
      const self = pipe(Chunk.make(1), Chunk.appendAll(Chunk.make(2, 3, 4)))
      Assert.equals(pipe(self, Chunk.drop(2), Chunk.toReadonlyArray), [3, 4])
    })
  })

  describe("dropRight", () => {
    describe("Given a Chunk and an amount to drop below the length", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2, 3])
      const toDrop = 1

      it("should remove the given amount of items", () => {
        Assert.equals(pipe(chunk, Chunk.dropRight(toDrop)), Chunk.fromArrayUnsafe([1, 2]))
      })
    })

    describe("Given a Chunk and an amount to drop above the length", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2])
      const toDrop = 3

      it("should return an empty chunk", () => {
        Assert.equals(pipe(chunk, Chunk.dropRight(toDrop)), Chunk.fromArrayUnsafe([]))
      })
    })
  })

  describe("dropWhile", () => {
    describe("Given a Chunk and a criteria that applies to part of the chunk", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2, 3])
      const criteria = (n: number) => n < 3

      it("should return the subset that doesn't pass the criteria", () => {
        Assert.equals(pipe(chunk, Chunk.dropWhile(criteria)), Chunk.fromArrayUnsafe([3]))
      })
    })

    describe("Given a Chunk and a criteria that applies to the whole chunk", () => {
      const chunk = Chunk.fromArrayUnsafe([1, 2, 3])
      const criteria = (n: number) => n < 4

      it("should return an empty chunk", () => {
        Assert.equals(pipe(chunk, Chunk.dropWhile(criteria)), Chunk.fromArrayUnsafe([]))
      })
    })
  })

  describe("concat", () => {
    it("preserves a sliced chunk when appending after a prefix", () => {
      const chunk = pipe(
        Chunk.make(2, 3, 4),
        Chunk.take(2),
        Chunk.prependAll(Chunk.of(1)),
        Chunk.append(5)
      )
      Assert.equals(Chunk.toArray(chunk), [1, 2, 3, 5])
    })

    describe("Given 2 chunks of the same length", () => {
      const chunk1 = Chunk.fromArrayUnsafe([0, 1])
      const chunk2 = Chunk.fromArrayUnsafe([2, 3])

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([0, 1, 2, 3]))
      })
    })

    describe("Given 2 chunks where the first one has more elements than the second one", () => {
      const chunk1 = Chunk.fromArrayUnsafe([1, 2])
      const chunk2 = Chunk.fromArrayUnsafe([3])

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([1, 2, 3]))
      })
    })

    describe("Given 2 chunks where the first one has fewer elements than the second one", () => {
      const chunk1 = Chunk.fromArrayUnsafe([1])
      const chunk2 = Chunk.fromArrayUnsafe([2, 3, 4])

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([1, 2, 3, 4]))
      })
    })

    describe("Given 2 chunks where the first one is appended", () => {
      const chunk1 = pipe(
        Chunk.empty(),
        Chunk.append(1)
      )
      const chunk2 = Chunk.fromArrayUnsafe([2, 3, 4])

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([1, 2, 3, 4]))
      })
    })

    describe("Given 2 chunks where the second one is appended", () => {
      const chunk1 = Chunk.fromArrayUnsafe([1])
      const chunk2 = pipe(
        Chunk.empty(),
        Chunk.prepend(2)
      )

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([1, 2]))
      })
    })

    describe("Given 2 chunks where the first one is empty", () => {
      const chunk1 = Chunk.empty()
      const chunk2 = Chunk.fromArrayUnsafe([1, 2])

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([1, 2]))
      })
    })

    describe("Given 2 chunks where the second one is empty", () => {
      const chunk1 = Chunk.fromArrayUnsafe([1, 2])
      const chunk2 = Chunk.empty()

      it("should concatenate them following order", () => {
        Assert.equals(pipe(chunk1, Chunk.appendAll(chunk2)), Chunk.fromArrayUnsafe([1, 2]))
      })
    })

    describe("Given several chunks concatenated with each", () => {
      const chunk1 = Chunk.empty()
      const chunk2 = Chunk.fromArrayUnsafe([1])
      const chunk3 = Chunk.fromArrayUnsafe([2])
      const chunk4 = Chunk.fromArrayUnsafe([3, 4])
      const chunk5 = Chunk.fromArrayUnsafe([5, 6])

      it("should concatenate them following order", () => {
        Assert.equals(
          pipe(
            chunk1,
            Chunk.appendAll(chunk2),
            Chunk.appendAll(chunk3),
            Chunk.appendAll(chunk4),
            Chunk.appendAll(chunk5)
          ),
          Chunk.fromArrayUnsafe([1, 2, 3, 4, 5, 6])
        )
      })
    })
  })

  it("zip", () => {
    Assert.equals(Chunk.zip(Chunk.empty(), Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.zip(Chunk.make(1), Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.zip(Chunk.empty(), Chunk.make(1)), Chunk.empty())
    Assert.equals(Chunk.toArray(Chunk.zip(Chunk.make(1), Chunk.make(2))), [[1, 2]])
  })

  describe("Given two non-materialized chunks of different sizes", () => {
    it("should zip the chunks together and drop the leftover", () => {
      // Create two non-materialized Chunks
      const left = pipe(Chunk.make(-1, 0, 1), Chunk.drop(1))
      const right = pipe(Chunk.make(1, 0, 0, 1), Chunk.drop(1))
      const zipped = pipe(left, Chunk.zipWith(pipe(right, Chunk.take(left.length)), (a, b) => [a, b]))
      Assert.equals(Array.from(zipped), [[0, 0], [1, 0]])
    })
  })

  it("last", () => {
    Assert.isNone(Chunk.last(Chunk.empty()))
    Assert.some(Chunk.last(Chunk.make(1, 2, 3)), 3)
  })

  it("map", () => {
    Assert.equals(Chunk.map(Chunk.empty(), (n) => n + 1), Chunk.empty())
    Assert.equals(Chunk.map(Chunk.of(1), (n) => n + 1), Chunk.of(2))
    Assert.equals(Chunk.map(Chunk.make(1, 2, 3), (n) => n + 1), Chunk.make(2, 3, 4))
    Assert.equals(Chunk.map(Chunk.make(1, 2, 3), (n, i) => n + i), Chunk.make(1, 3, 5))
  })

  it("mapAccum", () => {
    Assert.equals(Chunk.mapAccum(Chunk.make(1, 2, 3), "-", (s, a) => [s + a, a + 1]), ["-123", Chunk.make(2, 3, 4)])
  })

  it("partition", () => {
    assertTuple(
      Chunk.partition(Chunk.empty<number>(), (n) => n > 2 ? Result.succeed(n) : Result.fail(n)),
      [Chunk.empty(), Chunk.empty()]
    )
    assertTuple(
      Chunk.partition(Chunk.make(1, 3), (n) => n > 2 ? Result.succeed(n) : Result.fail(n)),
      [Chunk.make(3), Chunk.make(1)]
    )

    assertTuple(
      Chunk.partition(
        Chunk.empty<number>(),
        (n, i) => n + i > 2 ? Result.succeed(n + i) : Result.fail(`negative:${n + i}`)
      ),
      [Chunk.empty(), Chunk.empty()]
    )
    assertTuple(
      Chunk.partition(Chunk.make(1, 2), (n, i) => n + i > 2 ? Result.succeed(n + i) : Result.fail(`negative:${n + i}`)),
      [Chunk.make(3), Chunk.make("negative:1")]
    )
  })

  it("partition (identity)", () => {
    assertTuple(Chunk.partition(Chunk.empty(), identity), [Chunk.empty(), Chunk.empty()])
    assertTuple(Chunk.partition(Chunk.make(Result.succeed(1), Result.fail("a"), Result.succeed(2)), identity), [
      Chunk.make(1, 2),
      Chunk.make("a")
    ])
  })

  it("separate", () => {
    assertTuple(Chunk.separate(Chunk.empty()), [Chunk.empty(), Chunk.empty()])
    assertTuple(Chunk.separate(Chunk.make(Result.succeed(1), Result.fail("e"), Result.succeed(2))), [
      Chunk.make(1, 2),
      Chunk.make("e")
    ])
  })

  it("size", () => {
    Assert.strictEquals(Chunk.size(Chunk.empty()), 0)
    Assert.strictEquals(Chunk.size(Chunk.make(1, 2, 3)), 3)
  })

  it("split", () => {
    Assert.equals(pipe(Chunk.empty(), Chunk.split(2)), Chunk.empty())
    Assert.equals(pipe(Chunk.make(1), Chunk.split(2)), Chunk.make(Chunk.make(1)))
    Assert.equals(pipe(Chunk.make(1, 2, 3), Chunk.split(Number.NaN)), Chunk.make(Chunk.make(1, 2, 3)))
    Assert.equals(pipe(Chunk.make(1, 2), Chunk.split(2)), Chunk.make(Chunk.make(1), Chunk.make(2)))
    Assert.equals(pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.split(2)), Chunk.make(Chunk.make(1, 2, 3), Chunk.make(4, 5)))
    Assert.equals(
      pipe(Chunk.make(1, 2, 3, 4, 5), Chunk.split(3)),
      Chunk.make(Chunk.make(1, 2), Chunk.make(3, 4), Chunk.make(5))
    )
  })

  it("tail", () => {
    Assert.isNone(Chunk.tail(Chunk.empty()))
    const tail = Chunk.tail(Chunk.make(1, 2, 3))
    Assert.isSome(tail)
    Assert.equals(tail.value, Chunk.make(2, 3))
  })

  it("filter", () => {
    Assert.equals(Chunk.filter(Chunk.make(1, 2, 3), (n) => n % 2 === 1), Chunk.make(1, 3))
    Assert.equals(
      Chunk.filter(Chunk.make(Option.some(3), Option.some(2), Option.some(1)), Option.isSome),
      Chunk.make(Option.some(3), Option.some(2), Option.some(1)) as any
    )
    Assert.equals(
      Chunk.filter(Chunk.make(Option.some(3), Option.none(), Option.some(1)), Option.isSome),
      Chunk.make(Option.some(3), Option.some(1)) as any
    )
  })

  it("combinators read sparse backing holes as undefined", () => {
    const sparse: Array<number | undefined> = new Array(3)
    sparse[0] = 1
    sparse[2] = 3
    const chunk = Chunk.fromArrayUnsafe(sparse)
    const isUndefined = (a: unknown) => a === undefined
    Assert.equals(Chunk.toArray(Chunk.filter(chunk, isUndefined)), [undefined])
    Assert.equals(
      Chunk.toArray(Chunk.filterMap(chunk, (a) => a === undefined ? Result.succeed("hole") : Result.failVoid)),
      ["hole"]
    )
    Assert.equals(Chunk.toArray(Chunk.zipWith(chunk, chunk, (a, b) => [a, b])), [
      [1, 1],
      [undefined, undefined],
      [3, 3]
    ])
    Assert.some(Chunk.findLastIndex(chunk, isUndefined), 1)
    Assert.isTrue(Chunk.some(chunk, isUndefined))
    Assert.isFalse(Chunk.every(chunk, (a) => a !== undefined))
    Assert.some(Chunk.findLast(chunk, isUndefined), undefined)
    Assert.equals(Chunk.toArray(Chunk.difference(Chunk.make(1, undefined, 2), chunk)), [2])
    Assert.equals(Chunk.toArray(Chunk.difference(chunk, Chunk.make(3))), [1, undefined])
  })

  it("findLast", () => {
    Assert.some(Chunk.findLast(Chunk.make(1, 2, 3, 4), (n) => n % 2 === 1), 3)
    Assert.isNone(Chunk.findLast(Chunk.make(2, 4), (n) => n % 2 === 1))
    Assert.isNone(Chunk.findLast(Chunk.empty<number>(), (n) => n % 2 === 1))
  })

  it("filterMap", () => {
    Assert.equals(
      Chunk.filterMap(Chunk.make(1, 2, 3, 4), (n) => n % 2 === 0 ? Result.succeed(n * 2) : Result.failVoid),
      Chunk.make(4, 8)
    )
    Assert.equals(
      Chunk.filterMap(Chunk.make(1, 2, 3, 4), (n, i) => i % 2 === 0 ? Result.succeed(n + i) : Result.failVoid),
      Chunk.make(1, 5)
    )
  })

  it("filterMapWhile", () => {
    Assert.equals(
      Chunk.filterMapWhile(Chunk.make(1, 3, 4, 5), (n) => n % 2 === 1 ? Result.succeed(n) : Result.failVoid),
      Chunk.make(1, 3)
    )
  })

  it("compact", () => {
    Assert.equals(Chunk.compact(Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.compact(Chunk.make(Option.some(1), Option.some(2), Option.some(3))), Chunk.make(1, 2, 3))
    Assert.equals(Chunk.compact(Chunk.make(Option.some(1), Option.none(), Option.some(3))), Chunk.make(1, 3))
  })

  it("dedupeAdjacent", () => {
    Assert.equals(Chunk.dedupeAdjacent(Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.dedupeAdjacent(Chunk.make(1, 2, 3)), Chunk.make(1, 2, 3))
    Assert.equals(Chunk.dedupeAdjacent(Chunk.make(1, 2, 2, 3, 3)), Chunk.make(1, 2, 3))
  })

  it("flatMap", () => {
    Assert.equals(Chunk.flatMap(Chunk.make(1), (n) => Chunk.make(n, n + 1)), Chunk.make(1, 2))
    Assert.equals(Chunk.flatMap(Chunk.make(1, 2, 3), (n) => Chunk.make(n, n + 1)), Chunk.make(1, 2, 2, 3, 3, 4))
  })

  it("flatMap preserves order and callback indices across chunk backings", () => {
    const indices: Array<number> = []
    const outer = Chunk.drop(Chunk.make(0, 1, 2, 3), 1)
    const result = Chunk.flatMap(outer, (n, i) => {
      indices.push(i)
      return n === 2 ? Chunk.empty() : Chunk.appendAll(Chunk.of(n), Chunk.of(n + 10))
    })
    Assert.equals(Array.from(result), [1, 11, 3, 13])
    Assert.equals(indices, [0, 1, 2])
  })

  it("flatMap and join read the holes of a sparse backing array as undefined", () => {
    const sparse: Array<string> = new Array(3)
    sparse[0] = "a"
    sparse[2] = "c"
    const chunk = Chunk.fromArrayUnsafe(sparse)
    const doubled = Chunk.flatMap(chunk, (a) => Chunk.make(a, a))
    Assert.equals(Array.from(doubled), ["a", "a", undefined, undefined, "c", "c"])
    Assert.strictEquals(Chunk.join(chunk, "-"), "a--c")
  })

  it("union", () => {
    Assert.equals(Chunk.union(Chunk.make(1, 2, 3), Chunk.empty()), Chunk.make(1, 2, 3))
    Assert.equals(Chunk.union(Chunk.empty(), Chunk.make(1, 2, 3)), Chunk.make(1, 2, 3))
    Assert.equals(Chunk.union(Chunk.make(1, 2, 3), Chunk.make(2, 3, 4)), Chunk.make(1, 2, 3, 4))
  })

  it("intersection", () => {
    Assert.equals(Chunk.intersection(Chunk.make(1, 2, 3), Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.intersection(Chunk.empty(), Chunk.make(2, 3, 4)), Chunk.empty())
    Assert.equals(Chunk.intersection(Chunk.make(1, 2, 3), Chunk.make(2, 3, 4)), Chunk.make(2, 3))
  })

  it("isEmpty", () => {
    Assert.isTrue(Chunk.isEmpty(Chunk.empty()))
    Assert.isFalse(Chunk.isEmpty(Chunk.make(1)))
  })

  it("lastUnsafe", () => {
    Assert.strictEquals(Chunk.lastUnsafe(Chunk.make(1)), 1)
    Assert.strictEquals(Chunk.lastUnsafe(Chunk.make(1, 2, 3)), 3)
    Assert.strictEquals(Assert.throws(() => Chunk.lastUnsafe(Chunk.empty()), Error).message, "Index out of bounds: -1")
  })

  it("splitNonEmptyAt", () => {
    assertTuple(Chunk.splitNonEmptyAt(Chunk.make(1, 2, 3, 4), 2), [Chunk.make(1, 2), Chunk.make(3, 4)])
    assertTuple(Chunk.splitNonEmptyAt(Chunk.make(1, 2, 3, 4), 10), [Chunk.make(1, 2, 3, 4), Chunk.empty()])
    assertTuple(Chunk.splitNonEmptyAt(Chunk.make(1, 2, 3, 4), Number.NaN), [Chunk.make(1), Chunk.make(2, 3, 4)])
  })

  it("splitWhere", () => {
    assertTuple(Chunk.splitWhere(Chunk.empty(), (n) => n > 1), [Chunk.empty(), Chunk.empty()])
    assertTuple(Chunk.splitWhere(Chunk.make(1, 2, 3), (n) => n > 1), [Chunk.make(1), Chunk.make(2, 3)])
  })

  it("takeWhile", () => {
    Assert.equals(Chunk.takeWhile(Chunk.empty(), (n) => n <= 2), Chunk.empty())
    Assert.equals(Chunk.takeWhile(Chunk.make(1, 2, 3), (n) => n <= 2), Chunk.make(1, 2))
  })

  it("dedupe", () => {
    Assert.equals(Chunk.dedupe(Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.dedupe(Chunk.make(1, 2, 3)), Chunk.make(1, 2, 3))
    Assert.equals(Chunk.dedupe(Chunk.make(1, 2, 3, 2, 1, 3)), Chunk.make(1, 2, 3))
  })

  it("unzip", () => {
    assertTuple(Chunk.unzip(Chunk.empty()), [Chunk.empty(), Chunk.empty()])
    assertTuple(Chunk.unzip(Chunk.make(["a", 1] as const, ["b", 2] as const)), [
      Chunk.make("a", "b"),
      Chunk.make(1, 2)
    ])
  })

  it("reverse", () => {
    Assert.equals(Chunk.reverse(Chunk.empty()), Chunk.empty())
    Assert.equals(Chunk.reverse(Chunk.make(1, 2, 3)), Chunk.make(3, 2, 1))
    Assert.equals(Chunk.reverse(Chunk.take(Chunk.make(1, 2, 3, 4), 3)), Chunk.make(3, 2, 1))
  })

  it("flatten", () => {
    Assert.equals(Chunk.flatten(Chunk.make(Chunk.make(1), Chunk.make(2), Chunk.make(3))), Chunk.make(1, 2, 3))
  })

  it("makeBy", () => {
    Assert.equals(Chunk.makeBy(5, (n) => n * 2), Chunk.make(0, 2, 4, 6, 8))
    Assert.equals(Chunk.makeBy(2.2, (n) => n * 2), Chunk.make(0, 2))
    Assert.equals(Chunk.makeBy(Number.NaN, (n) => n), Chunk.make(0))
  })

  it("range", () => {
    Assert.equals(Chunk.range(0, 0), Chunk.make(0))
    Assert.equals(Chunk.range(0, 1), Chunk.make(0, 1))
    Assert.equals(Chunk.range(1, 5), Chunk.make(1, 2, 3, 4, 5))
    Assert.equals(Chunk.range(10, 15), Chunk.make(10, 11, 12, 13, 14, 15))
    Assert.equals(Chunk.range(-1, 0), Chunk.make(-1, 0))
    Assert.equals(Chunk.range(-5, -1), Chunk.make(-5, -4, -3, -2, -1))
    // out of bound
    Assert.equals(Chunk.range(2, 1), Chunk.make(2))
    Assert.equals(Chunk.range(-1, -2), Chunk.make(-1))
  })

  it("some", () => {
    const isPositive: Predicate.Predicate<number> = (n) => n > 0
    Assert.isTrue(Chunk.some(Chunk.make(-1, -2, 3), isPositive))
    Assert.isFalse(Chunk.some(Chunk.make(-1, -2, -3), isPositive))
  })

  it("forEach", () => {
    const as: Array<string> = []
    Chunk.forEach(Chunk.make(1, 2, 3, 4), (n, i) => as.push(`${n}-${i}`))
    Assert.equals(as, ["1-0", "2-1", "3-2", "4-3"])
  })

  it("sortWith", () => {
    type X = {
      a: string
      b: number
    }
    const chunk: Chunk.Chunk<X> = Chunk.make({ a: "a", b: 2 }, { a: "b", b: 1 })
    Assert.equals(Chunk.sortWith(chunk, (x) => x.b, Order.Number), Chunk.make({ a: "b", b: 1 }, { a: "a", b: 2 }))
  })

  it("makeEquivalence", () => {
    const equivalence = Chunk.makeEquivalence(Equivalence.strictEqual<number>())
    Assert.isTrue(equivalence(Chunk.empty(), Chunk.empty()))
    Assert.isTrue(equivalence(Chunk.make(1, 2, 3), Chunk.make(1, 2, 3)))
    Assert.isFalse(equivalence(Chunk.make(1, 2, 3), Chunk.make(1, 2)))
    Assert.isFalse(equivalence(Chunk.make(1, 2, 3), Chunk.make(1, 2, 4)))
  })

  it("makeEquivalence is symmetric on a sparse backing array, whose holes read as undefined", () => {
    const equivalence = Chunk.makeEquivalence(Equivalence.strictEqual<number | undefined>())
    const holey: Array<number | undefined> = new Array(2)
    holey[1] = 1
    const sparse = Chunk.fromArrayUnsafe(holey)
    Assert.isFalse(equivalence(sparse, Chunk.make(5, 1)))
    Assert.isFalse(equivalence(Chunk.make(5, 1), sparse))
    Assert.isTrue(equivalence(sparse, Chunk.make(undefined, 1)))
    Assert.isTrue(equivalence(Chunk.make(undefined, 1), sparse))
  })

  it("differenceWith", () => {
    const eq = <E extends { id: number }>(a: E, b: E) => a.id === b.id
    const differenceWith = pipe(eq, Chunk.differenceWith)

    const chunk = Chunk.make({ id: 1 }, { id: 2 }, { id: 3 })

    Assert.equals(differenceWith(chunk, Chunk.make({ id: 1 }, { id: 2 })), Chunk.make({ id: 3 }))
    Assert.equals(differenceWith(Chunk.empty(), chunk), Chunk.empty())
    Assert.equals(differenceWith(chunk, Chunk.empty()), chunk)
    Assert.equals(differenceWith(chunk, chunk), Chunk.empty())
  })

  it("difference", () => {
    const curr = Chunk.make(1, 3, 5, 7, 9)

    Assert.equals(Chunk.difference(curr, Chunk.make(1, 2, 3, 4, 5)), Chunk.make(7, 9))
    Assert.equals(Chunk.difference(Chunk.empty(), curr), Chunk.empty())
    Assert.equals(Chunk.difference(curr, Chunk.empty()), curr)
    Assert.equals(Chunk.difference(curr, curr), Chunk.empty())
  })

  it("fromNonEmptyArrayUnsafe", () => {
    Assert.equals(Chunk.fromNonEmptyArrayUnsafe([1, 2]), Chunk.make(1, 2))
  })

  it("isNonEmpty", () => {
    Assert.isFalse(Chunk.isNonEmpty(Chunk.empty()))
    Assert.isTrue(Chunk.isNonEmpty(Chunk.make(1)))
  })

  it("head", () => {
    Assert.isNone(Chunk.head(Chunk.empty()))
    Assert.some(Chunk.head(Chunk.make(1, 2)), 1)
  })

  it("headUnsafe", () => {
    Assert.strictEquals(Chunk.headUnsafe(Chunk.make(1, 2)), 1)
    Assert.strictEquals(Assert.throws(() => Chunk.headUnsafe(Chunk.empty()), Error).message, "Index out of bounds: 0")
  })

  it("headNonEmpty / lastNonEmpty / tailNonEmpty", () => {
    const chunk = Chunk.make(1, 2, 3)
    Assert.strictEquals(Chunk.headNonEmpty(chunk), 1)
    Assert.strictEquals(Chunk.lastNonEmpty(chunk), 3)
    Assert.equals(Chunk.tailNonEmpty(chunk), Chunk.make(2, 3))
  })

  it("sort", () => {
    const chunk = Chunk.make(3, 1, 2)
    Assert.equals(Chunk.sort(chunk, Order.Number), Chunk.make(1, 2, 3))
    Assert.equals(chunk, Chunk.make(3, 1, 2))
  })

  it("contains", () => {
    Assert.isTrue(Chunk.contains(Chunk.make(1, 2), 2))
    Assert.isFalse(Chunk.contains(Chunk.make(1, 2), 3))
  })

  it("containsWith", () => {
    const containsMod3 = Chunk.containsWith<number>((a, b) => a % 3 === b % 3)
    Assert.isTrue(containsMod3(Chunk.make(1, 2), 4))
    Assert.isFalse(containsMod3(Chunk.make(1, 2), 3))
  })

  it("findFirst", () => {
    Assert.some(Chunk.findFirst(Chunk.make(1, 2, 3, 4), (n) => n > 2), 3)
    Assert.isNone(Chunk.findFirst(Chunk.make(1, 2), (n) => n > 2))
  })

  it("findFirstIndex", () => {
    Assert.some(Chunk.findFirstIndex(Chunk.make(1, 2, 3, 4), (n) => n > 2), 2)
    Assert.isNone(Chunk.findFirstIndex(Chunk.make(1, 2), (n) => n > 2))
  })

  it("reduce", () => {
    Assert.strictEquals(Chunk.reduce(Chunk.make("a", "b"), "", (acc, s, i) => `${acc}${i}${s}`), "0a1b")
  })

  it("reduceRight", () => {
    Assert.strictEquals(Chunk.reduceRight(Chunk.make("a", "b"), "", (acc, s, i) => `${acc}${i}${s}`), "1b0a")
  })
})
