import { describe, it } from "@effect/vitest"
import {
  Array as Arr,
  Equal,
  Equivalence,
  Hash,
  Number as Num,
  Option,
  Order,
  type Predicate,
  Result,
  String as Str
} from "effect"
import { identity, pipe } from "effect/Function"
import { Assert } from "effect/testing"
import * as fc from "fast-check"
import { isDeepStrictEqual } from "node:util"

const symA = Symbol.for("a")
const symB = Symbol.for("b")
const symC = Symbol.for("c")

const double = (n: number) => n * 2

class HashCollision implements Equal.Equal {
  constructor(readonly value: number) {}
  [Hash.symbol](): number {
    return 0
  }
  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof HashCollision && this.value === that.value
  }
}

describe("Array", () => {
  const undefinedAsZero = Order.mapInput(Num.Order, (n: number | undefined) => n ?? 0)

  it("isCanonicalArrayIndex", () => {
    Assert.isTrue(Arr.isCanonicalArrayIndex("0"))
    Assert.isTrue(Arr.isCanonicalArrayIndex("4294967294"))
    Assert.isFalse(Arr.isCanonicalArrayIndex("01"))
    Assert.isFalse(Arr.isCanonicalArrayIndex("4294967295"))
  })

  it("of", () => {
    Assert.equals(Arr.of(1), [1])
  })

  it("fromIterable/Array should return the same reference if the iterable is an Array", () => {
    const i = [1, 2, 3]
    Assert.strictEquals(Arr.fromIterable(i), i)
  })

  it("fromIterable/Iterable", () => {
    Assert.equals(Arr.fromIterable(new Set([1, 2, 3])), [1, 2, 3])
  })

  it("ensure", () => {
    Assert.equals(Arr.ensure(1), [1])
    Assert.equals(Arr.ensure(null), [null])
    Assert.equals(Arr.ensure([1]), [1])
    Assert.equals(Arr.ensure([1, 2]), [1, 2])
    Assert.equals(Arr.ensure(new Set([1, 2])), [new Set([1, 2])])
  })

  describe("iterable inputs", () => {
    it("prepend", () => {
      Assert.equals(pipe([1, 2, 3], Arr.prepend(0)), [0, 1, 2, 3])
      Assert.equals(pipe([[2]], Arr.prepend([1])), [[1], [2]])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.prepend(0)), [0, 1, 2, 3])
      Assert.equals(pipe(new Set([[2]]), Arr.prepend([1])), [[1], [2]])
    })

    it("prependAll", () => {
      Assert.equals(pipe([3, 4], Arr.prependAll([1, 2])), [1, 2, 3, 4])

      Assert.equals(pipe([3, 4], Arr.prependAll(new Set([1, 2]))), [1, 2, 3, 4])
      Assert.equals(pipe(new Set([3, 4]), Arr.prependAll([1, 2])), [1, 2, 3, 4])
    })

    it("append", () => {
      Assert.equals(pipe([1, 2, 3], Arr.append(4)), [1, 2, 3, 4])
      Assert.equals(pipe([[1]], Arr.append([2])), [[1], [2]])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.append(4)), [1, 2, 3, 4])
      Assert.equals(pipe(new Set([[1]]), Arr.append([2])), [[1], [2]])
    })

    it("appendAll", () => {
      Assert.equals(pipe([1, 2], Arr.appendAll([3, 4])), [1, 2, 3, 4])

      Assert.equals(pipe([1, 2], Arr.appendAll(new Set([3, 4]))), [1, 2, 3, 4])
      Assert.equals(pipe(new Set([1, 2]), Arr.appendAll([3, 4])), [1, 2, 3, 4])
    })

    it("scan", () => {
      const f = (b: number, a: number) => b - a
      Assert.equals(pipe([1, 2, 3], Arr.scan(10, f)), [10, 9, 7, 4])
      Assert.equals(pipe([0], Arr.scan(10, f)), [10, 10])
      Assert.equals(pipe([], Arr.scan(10, f)), [10])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.scan(10, f)), [10, 9, 7, 4])
      Assert.equals(pipe(new Set([0]), Arr.scan(10, f)), [10, 10])
      Assert.equals(pipe(new Set([]), Arr.scan(10, f)), [10])
    })

    it("scanRight", () => {
      const f = (b: number, a: number) => a - b
      Assert.equals(pipe([1, 2, 3], Arr.scanRight(10, f)), [-8, 9, -7, 10])
      Assert.equals(pipe([0], Arr.scanRight(10, f)), [-10, 10])
      Assert.equals(pipe([], Arr.scanRight(10, f)), [10])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.scanRight(10, f)), [-8, 9, -7, 10])
      Assert.equals(pipe(new Set([0]), Arr.scanRight(10, f)), [-10, 10])
      Assert.equals(pipe(new Set([]), Arr.scanRight(10, f)), [10])
    })

    it("tail", () => {
      Assert.some(Arr.tail([1, 2, 3]), [2, 3])
      Assert.isNone(Arr.tail([]))

      Assert.some(Arr.tail(new Set([1, 2, 3])), [2, 3])
      Assert.isNone(Arr.tail(new Set([])))
    })

    it("init", () => {
      Assert.some(Arr.init([1, 2, 3]), [1, 2])
      Assert.isNone(Arr.init([]))

      Assert.some(Arr.init(new Set([1, 2, 3])), [1, 2])
      Assert.isNone(Arr.init(new Set([])))
    })

    it("take", () => {
      Assert.equals(pipe([1, 2, 3, 4], Arr.take(2)), [1, 2])
      Assert.equals(pipe([1, 2, 3, 4], Arr.take(0)), [])
      Assert.equals(pipe([1, 2, 3, 4], Arr.take(Number.NaN)), [])
      // out of bounds
      Assert.equals(pipe([1, 2, 3, 4], Arr.take(-10)), [])
      Assert.equals(pipe([1, 2, 3, 4], Arr.take(10)), [1, 2, 3, 4])

      Assert.equals(pipe(new Set([1, 2, 3, 4]), Arr.take(2)), [1, 2])
      Assert.equals(pipe(new Set([1, 2, 3, 4]), Arr.take(0)), [])
      // out of bounds
      Assert.equals(pipe(new Set([1, 2, 3, 4]), Arr.take(-10)), [])
      Assert.equals(pipe(new Set([1, 2, 3, 4]), Arr.take(10)), [1, 2, 3, 4])
    })

    it("takeRight", () => {
      Assert.equals(pipe(Arr.empty(), Arr.takeRight(0)), [])
      Assert.equals(pipe([1, 2], Arr.takeRight(0)), [])
      Assert.equals(pipe([1, 2], Arr.takeRight(Number.NaN)), [])
      Assert.equals(pipe([1, 2], Arr.takeRight(1)), [2])
      Assert.equals(pipe([1, 2], Arr.takeRight(2)), [1, 2])
      // out of bound
      Assert.equals(pipe(Arr.empty(), Arr.takeRight(1)), [])
      Assert.equals(pipe(Arr.empty(), Arr.takeRight(-1)), [])
      Assert.equals(pipe([1, 2], Arr.takeRight(3)), [1, 2])
      Assert.equals(pipe([1, 2], Arr.takeRight(-1)), [])

      Assert.equals(pipe(new Set(), Arr.takeRight(0)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.takeRight(0)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.takeRight(1)), [2])
      Assert.equals(pipe(new Set([1, 2]), Arr.takeRight(2)), [1, 2])
      // out of bound
      Assert.equals(pipe(new Set(), Arr.takeRight(1)), [])
      Assert.equals(pipe(new Set(), Arr.takeRight(-1)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.takeRight(3)), [1, 2])
      Assert.equals(pipe(new Set([1, 2]), Arr.takeRight(-1)), [])
    })

    it("takeWhile", () => {
      const f = (n: number) => n % 2 === 0
      Assert.equals(pipe([2, 4, 3, 6], Arr.takeWhile(f)), [2, 4])
      Assert.equals(pipe(Arr.empty(), Arr.takeWhile(f)), [])
      Assert.equals(pipe([1, 2, 4], Arr.takeWhile(f)), [])
      Assert.equals(pipe([2, 4], Arr.takeWhile(f)), [2, 4])

      Assert.equals(pipe(new Set([2, 4, 3, 6]), Arr.takeWhile(f)), [2, 4])
      Assert.equals(pipe(new Set<number>(), Arr.takeWhile(f)), [])
      Assert.equals(pipe(new Set([1, 2, 4]), Arr.takeWhile(f)), [])
      Assert.equals(pipe(new Set([2, 4]), Arr.takeWhile(f)), [2, 4])
    })

    it("takeWhileFilter", () => {
      const f: (n: number, i: number) => Result.Result<number, string> = (n, i) =>
        n + i < 5 ? Result.succeed(n * 10) : Result.fail(`stop: ${n}`)

      Assert.equals(Arr.takeWhileFilter([], f), [])
      Assert.equals(Arr.takeWhileFilter([1, 2, 3], f), [10, 20])
      Assert.equals(pipe([1, 2, 3], Arr.takeWhileFilter(f)), [10, 20])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.takeWhileFilter(f)), [10, 20])
      Assert.equals(pipe([][Symbol.iterator](), Arr.takeWhileFilter(f)), [])
    })

    it("span", () => {
      const f = Arr.span<number>((n) => n % 2 === 1)
      const assertSpan = (
        input: Iterable<number>,
        expectedInit: ReadonlyArray<number>,
        expectedRest: ReadonlyArray<number>
      ) => {
        const [init, rest] = f(input)
        Assert.equals(init, expectedInit)
        Assert.equals(rest, expectedRest)
      }
      assertSpan([1, 3, 2, 4, 5], [1, 3], [2, 4, 5])
      assertSpan(Arr.empty(), Arr.empty(), Arr.empty())
      assertSpan([1, 3], [1, 3], Arr.empty())
      assertSpan([2, 4], Arr.empty(), [2, 4])

      assertSpan(new Set([1, 3, 2, 4, 5]), [1, 3], [2, 4, 5])
      assertSpan(new Set(), Arr.empty(), Arr.empty())
      assertSpan(new Set([1, 3]), [1, 3], Arr.empty())
      assertSpan(new Set([2, 4]), Arr.empty(), [2, 4])

      // iterator input
      assertSpan([1, 3, 2, 4, 5][Symbol.iterator](), [1, 3], [2, 4, 5])
      assertSpan([][Symbol.iterator](), Arr.empty(), Arr.empty())
    })

    it("splitWhere", () => {
      const f = Arr.splitWhere<number>((n) => n % 2 !== 1)
      const assertSplitWhere = (
        input: Iterable<number>,
        expectedInit: ReadonlyArray<number>,
        expectedRest: ReadonlyArray<number>
      ) => {
        const [init, rest] = f(input)
        Assert.equals(init, expectedInit)
        Assert.equals(rest, expectedRest)
      }
      assertSplitWhere([1, 3, 2, 4, 5], [1, 3], [2, 4, 5])
      assertSplitWhere(Arr.empty(), Arr.empty(), Arr.empty())
      assertSplitWhere([1, 3], [1, 3], Arr.empty())
      assertSplitWhere([2, 4], Arr.empty(), [2, 4])

      assertSplitWhere(new Set([1, 3, 2, 4, 5]), [1, 3], [2, 4, 5])
      assertSplitWhere(new Set(), Arr.empty(), Arr.empty())
      assertSplitWhere(new Set([1, 3]), [1, 3], Arr.empty())
      assertSplitWhere(new Set([2, 4]), Arr.empty(), [2, 4])
    })

    it("split", () => {
      Assert.equals(pipe(Arr.empty(), Arr.split(2)), Arr.empty())
      Assert.equals(pipe(Arr.make(1), Arr.split(2)), Arr.make(Arr.make(1)))
      Assert.equals(pipe(Arr.make(1, 2, 3), Arr.split(Number.NaN)), Arr.make(Arr.make(1, 2, 3)))
      Assert.equals(pipe(Arr.make(1, 2), Arr.split(2)), Arr.make(Arr.make(1), Arr.make(2)))
      Assert.equals(pipe(Arr.make(1, 2, 3, 4, 5), Arr.split(2)), Arr.make(Arr.make(1, 2, 3), Arr.make(4, 5)))
      Assert.equals(
        pipe(Arr.make(1, 2, 3, 4, 5), Arr.split(3)),
        Arr.make(Arr.make(1, 2), Arr.make(3, 4), Arr.make(5))
      )
    })

    it("drop", () => {
      Assert.equals(pipe(Arr.empty(), Arr.drop(0)), [])
      Assert.equals(pipe([1, 2], Arr.drop(0)), [1, 2])
      Assert.equals(pipe([1, 2], Arr.drop(Number.NaN)), [1, 2])
      Assert.equals(pipe([1, 2], Arr.drop(1)), [2])
      Assert.equals(pipe([1, 2], Arr.drop(2)), [])
      // out of bound
      Assert.equals(pipe(Arr.empty(), Arr.drop(1)), [])
      Assert.equals(pipe(Arr.empty(), Arr.drop(-1)), [])
      Assert.equals(pipe([1, 2], Arr.drop(3)), [])
      Assert.equals(pipe([1, 2], Arr.drop(-1)), [1, 2])

      Assert.equals(pipe(new Set(), Arr.drop(0)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.drop(0)), [1, 2])
      Assert.equals(pipe(new Set([1, 2]), Arr.drop(1)), [2])
      Assert.equals(pipe(new Set([1, 2]), Arr.drop(2)), [])
      // out of bound
      Assert.equals(pipe(new Set(), Arr.drop(1)), [])
      Assert.equals(pipe(new Set(), Arr.drop(-1)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.drop(3)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.drop(-1)), [1, 2])
    })

    it("dropRight", () => {
      Assert.equals(pipe([], Arr.dropRight(0)), [])
      Assert.equals(pipe([1, 2], Arr.dropRight(0)), [1, 2])
      Assert.equals(pipe([1, 2], Arr.dropRight(Number.NaN)), [1, 2])
      Assert.equals(pipe([1, 2], Arr.dropRight(1)), [1])
      Assert.equals(pipe([1, 2], Arr.dropRight(2)), [])
      // out of bound
      Assert.equals(pipe([], Arr.dropRight(1)), [])
      Assert.equals(pipe([1, 2], Arr.dropRight(3)), [])
      Assert.equals(pipe([], Arr.dropRight(-1)), [])
      Assert.equals(pipe([1, 2], Arr.dropRight(-1)), [1, 2])

      Assert.equals(pipe(new Set(), Arr.dropRight(0)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.dropRight(0)), [1, 2])
      Assert.equals(pipe(new Set([1, 2]), Arr.dropRight(1)), [1])
      Assert.equals(pipe(new Set([1, 2]), Arr.dropRight(2)), [])
      // out of bound
      Assert.equals(pipe(new Set(), Arr.dropRight(1)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.dropRight(3)), [])
      Assert.equals(pipe(new Set(), Arr.dropRight(-1)), [])
      Assert.equals(pipe(new Set([1, 2]), Arr.dropRight(-1)), [1, 2])
    })

    it("dropWhile", () => {
      const f = Arr.dropWhile<number>((n) => n > 0)

      Assert.equals(f([]), [])
      Assert.equals(f([1, 2]), Arr.empty())
      Assert.equals(f([-1, -2]), [-1, -2])
      Assert.equals(f([-1, 2]), [-1, 2])
      Assert.equals(f([1, -2, 3]), [-2, 3])

      Assert.equals(f(new Set<number>()), [])
      Assert.equals(f(new Set([1, 2])), Arr.empty())
      Assert.equals(f(new Set([-1, -2])), [-1, -2])
      Assert.equals(f(new Set([-1, 2])), [-1, 2])
      Assert.equals(f(new Set([1, -2, 3])), [-2, 3])

      // iterator input
      Assert.equals(f([1, -2, 3][Symbol.iterator]()), [-2, 3])
      Assert.equals(f([][Symbol.iterator]()), [])
    })

    it("dropWhileFilter", () => {
      const f: (n: number, i: number) => Result.Result<number, string> = (n, i) =>
        n + i < 5 ? Result.succeed(n * 10) : Result.fail(`stop: ${n}`)

      Assert.equals(Arr.dropWhileFilter([], f), [])
      Assert.equals(Arr.dropWhileFilter([1, 2, 3], f), [3])
      Assert.equals(pipe([1, 2, 3], Arr.dropWhileFilter(f)), [3])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.dropWhileFilter(f)), [3])
      Assert.equals(pipe([][Symbol.iterator](), Arr.dropWhileFilter(f)), [])
    })

    it("findFirstIndex", () => {
      Assert.isNone(pipe([], Arr.findFirstIndex((n) => n % 2 === 0)))
      Assert.some(pipe([1, 2, 3], Arr.findFirstIndex((n) => n % 2 === 0)), 1)
      Assert.some(pipe([1, 2, 3, 1], Arr.findFirstIndex((n) => n % 2 === 0)), 1)

      Assert.isNone(pipe(new Set<number>(), Arr.findFirstIndex((n) => n % 2 === 0)))
      Assert.some(pipe(new Set([1, 2, 3]), Arr.findFirstIndex((n) => n % 2 === 0)), 1)
      Assert.some(pipe(new Set([1, 2, 3, 4]), Arr.findFirstIndex((n) => n % 2 === 0)), 1)
    })

    it("findLastIndex", () => {
      Assert.isNone(pipe([], Arr.findLastIndex((n) => n % 2 === 0)))
      Assert.some(pipe([1, 2, 3], Arr.findLastIndex((n) => n % 2 === 0)), 1)
      Assert.some(pipe([1, 2, 3, 4], Arr.findLastIndex((n) => n % 2 === 0)), 3)

      Assert.isNone(pipe(new Set<number>(), Arr.findLastIndex((n) => n % 2 === 0)))
      Assert.some(pipe(new Set([1, 2, 3]), Arr.findLastIndex((n) => n % 2 === 0)), 1)
      Assert.some(pipe(new Set([1, 2, 3, 4]), Arr.findLastIndex((n) => n % 2 === 0)), 3)
    })

    describe("findFirst", () => {
      it("boolean-returning overloads", () => {
        Assert.isNone(pipe([], Arr.findFirst((n) => n % 2 === 0)))
        Assert.some(pipe([1, 2, 3], Arr.findFirst((n) => n % 2 === 0)), 2)
        Assert.some(pipe([1, 2, 3, 4], Arr.findFirst((n) => n % 2 === 0)), 2)

        Assert.isNone(pipe(new Set<number>(), Arr.findFirst((n) => n % 2 === 0)))
        Assert.some(pipe(new Set([1, 2, 3]), Arr.findFirst((n) => n % 2 === 0)), 2)
        Assert.some(pipe(new Set([1, 2, 3, 4]), Arr.findFirst((n) => n % 2 === 0)), 2)
      })

      it("Option-returning overloads", () => {
        Assert.isNone(
          pipe([], Arr.findFirst((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none()))
        )
        Assert.some(
          pipe([1, 2, 3], Arr.findFirst((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [2, 1]
        )
        Assert.some(
          pipe([1, 2, 3, 4], Arr.findFirst((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [2, 1]
        )

        Assert.isNone(
          pipe(new Set<number>(), Arr.findFirst((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none()))
        )
        Assert.some(
          pipe(new Set([1, 2, 3]), Arr.findFirst((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [2, 1]
        )
        Assert.some(
          pipe(new Set([1, 2, 3, 4]), Arr.findFirst((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [2, 1]
        )
      })
    })

    describe("findFirstWithIndex", () => {
      it("boolean-returning overloads", () => {
        Assert.isNone(pipe([], Arr.findFirstWithIndex((n) => n % 2 === 0)))
        Assert.some(pipe([1, 2, 3], Arr.findFirstWithIndex((n) => n % 2 === 0)), [2, 1])
        Assert.some(pipe([1, 2, 3, 4], Arr.findFirstWithIndex((n) => n % 2 === 0)), [2, 1])

        Assert.isNone(pipe(new Set<number>(), Arr.findFirstWithIndex((n) => n % 2 === 0)))
        Assert.some(pipe(new Set([1, 2, 3]), Arr.findFirstWithIndex((n) => n % 2 === 0)), [2, 1])
        Assert.some(pipe(new Set([1, 2, 3, 4]), Arr.findFirstWithIndex((n) => n % 2 === 0)), [2, 1])
      })

      it("Option-returning overloads", () => {
        Assert.isNone(
          pipe([], Arr.findFirstWithIndex((n) => n % 2 === 0 ? Option.some(n + 1) : Option.none()))
        )
        Assert.some(
          pipe([1, 2, 3], Arr.findFirstWithIndex((n) => n % 2 === 0 ? Option.some(n + 1) : Option.none())),
          [3, 1]
        )
        Assert.some(
          pipe([1, 2, 3, 4], Arr.findFirstWithIndex((n) => n % 2 === 0 ? Option.some(n + 1) : Option.none())),
          [3, 1]
        )

        Assert.isNone(
          pipe(new Set<number>(), Arr.findFirstWithIndex((n) => n % 2 === 0 ? Option.some(n + 1) : Option.none()))
        )
        Assert.some(
          pipe(new Set([1, 2, 3]), Arr.findFirstWithIndex((n) => n % 2 === 0 ? Option.some(n + 1) : Option.none())),
          [3, 1]
        )
        Assert.some(
          pipe(new Set([1, 2, 3, 4]), Arr.findFirstWithIndex((n) => n % 2 === 0 ? Option.some(n + 1) : Option.none())),
          [3, 1]
        )
      })
    })

    describe("findLast", () => {
      it("boolean-returning overloads", () => {
        Assert.isNone(pipe([], Arr.findLast((n) => n % 2 === 0)))
        Assert.some(pipe([1, 2, 3], Arr.findLast((n) => n % 2 === 0)), 2)
        Assert.some(pipe([1, 2, 3, 4], Arr.findLast((n) => n % 2 === 0)), 4)

        Assert.isNone(pipe(new Set<number>(), Arr.findLast((n) => n % 2 === 0)))
        Assert.some(pipe(new Set([1, 2, 3]), Arr.findLast((n) => n % 2 === 0)), 2)
        Assert.some(pipe(new Set([1, 2, 3, 4]), Arr.findLast((n) => n % 2 === 0)), 4)
      })

      it("Option-returning overloads", () => {
        Assert.isNone(
          pipe([], Arr.findLast((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none()))
        )
        Assert.some(
          pipe([1, 2, 3], Arr.findLast((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [2, 1]
        )
        Assert.some(
          pipe([1, 2, 3, 4], Arr.findLast((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [4, 3]
        )

        Assert.isNone(
          pipe(new Set<number>(), Arr.findLast((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none()))
        )
        Assert.some(
          pipe(new Set([1, 2, 3]), Arr.findLast((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [2, 1]
        )
        Assert.some(
          pipe(new Set([1, 2, 3, 4]), Arr.findLast((n, i) => n % 2 === 0 ? Option.some([n, i]) : Option.none())),
          [4, 3]
        )
      })
    })

    it("insertAt", () => {
      Assert.isNone(Arr.insertAt(1, 1)([]))
      Assert.some(Arr.insertAt(0, 1)([]), [1])
      Assert.some(Arr.insertAt(2, 5)([1, 2, 3, 4]), [1, 2, 5, 3, 4])
      // out of bound
      Assert.isNone(Arr.insertAt(-1, 5)([1, 2, 3, 4]))
      Assert.isNone(Arr.insertAt(10, 5)([1, 2, 3, 4]))

      Assert.isNone(Arr.insertAt(1, 1)(new Set([])))
      Assert.some(Arr.insertAt(0, 1)(new Set([])), [1])
      Assert.some(Arr.insertAt(2, 5)(new Set([1, 2, 3, 4])), [1, 2, 5, 3, 4])
      // out of bound
      Assert.isNone(Arr.insertAt(-1, 5)(new Set([1, 2, 3, 4])))
      Assert.isNone(Arr.insertAt(10, 5)(new Set([1, 2, 3, 4])))
    })

    it("replace", () => {
      Assert.some(pipe([1, 2, 3], Arr.replace(1, "a")), [1, "a", 3])
      // out of bound
      Assert.isNone(pipe([], Arr.replace(1, "a")))
      Assert.isNone(pipe([1, 2, 3], Arr.replace(-1, "a")))
      Assert.isNone(pipe([1, 2, 3], Arr.replace(10, "a")))

      Assert.some(pipe(new Set([1, 2, 3]), Arr.replace(1, "a")), [1, "a", 3])
      // out of bound
      Assert.isNone(pipe(new Set([]), Arr.replace(1, "a")))
      Assert.isNone(pipe(new Set([1, 2, 3]), Arr.replace(-1, "a")))
      Assert.isNone(pipe(new Set([1, 2, 3]), Arr.replace(10, "a")))
    })

    it("modify", () => {
      Assert.some(pipe([1, 2, 3], Arr.modify(1, double)), [1, 4, 3])
      // out of bound
      Assert.isNone(pipe([], Arr.modify(1, double)))
      Assert.isNone(pipe([1, 2, 3], Arr.modify(10, double)))

      Assert.some(pipe(new Set([1, 2, 3]), Arr.modify(1, double)), [1, 4, 3])
      // out of bound
      Assert.isNone(pipe(new Set([]), Arr.modify(1, double)))
      Assert.isNone(pipe(new Set([1, 2, 3]), Arr.modify(10, double)))
    })

    it("remove", () => {
      Assert.equals(pipe([1, 2, 3], Arr.remove(0)), [2, 3])
      // out of bound
      Assert.equals(pipe([], Arr.remove(0)), [])
      Assert.equals(pipe([1, 2, 3], Arr.remove(-1)), [1, 2, 3])
      Assert.equals(pipe([1, 2, 3], Arr.remove(10)), [1, 2, 3])

      Assert.equals(pipe(new Set([1, 2, 3]), Arr.remove(0)), [2, 3])
      // out of bound
      Assert.equals(pipe(new Set([]), Arr.remove(0)), [])
      Assert.equals(pipe(new Set([1, 2, 3]), Arr.remove(-1)), [1, 2, 3])
      Assert.equals(pipe(new Set([1, 2, 3]), Arr.remove(10)), [1, 2, 3])
    })

    it("reverse", () => {
      Assert.equals(Arr.reverse([]), [])
      Assert.equals(Arr.reverse([1]), [1])
      Assert.equals(Arr.reverse([1, 2, 3]), [3, 2, 1])

      Assert.equals(Arr.reverse(new Set([])), [])
      Assert.equals(Arr.reverse(new Set([1])), [1])
      Assert.equals(Arr.reverse(new Set([1, 2, 3])), [3, 2, 1])
    })

    it("sort", () => {
      Assert.equals(Arr.sort(Num.Order)([]), [])
      Assert.equals(Arr.sort(Num.Order)([1, 3, 2]), [1, 2, 3])

      Assert.equals(Arr.sort(Num.Order)(new Set<number>()), [])
      Assert.equals(Arr.sort(Num.Order)(new Set([1, 3, 2])), [1, 2, 3])

      Assert.equals(Arr.sort([2, undefined, -1], undefinedAsZero), [-1, undefined, 2])
    })

    it("zip", () => {
      Assert.equals(pipe(new Set([]), Arr.zip(new Set(["a", "b", "c", "d"]))), [])
      Assert.equals(pipe(new Set([1, 2, 3]), Arr.zip(new Set([]))), [])
      Assert.equals(pipe(new Set([1, 2, 3]), Arr.zip(new Set(["a", "b", "c", "d"]))), [
        [1, "a"],
        [2, "b"],
        [3, "c"]
      ])
      Assert.equals(pipe(new Set([1, 2, 3]), Arr.zip(new Set(["a", "b", "c", "d"]))), [
        [1, "a"],
        [2, "b"],
        [3, "c"]
      ])
    })

    it("zipWith", () => {
      Assert.equals(
        pipe(new Set([1, 2, 3]), Arr.zipWith(new Set([]), (n, s) => s + n)),
        []
      )
      Assert.equals(
        pipe(new Set([]), Arr.zipWith(new Set(["a", "b", "c", "d"]), (n, s) => s + n)),
        []
      )
      Assert.equals(
        pipe(new Set([]), Arr.zipWith(new Set([]), (n, s) => s + n)),
        []
      )
      Assert.equals(
        pipe(new Set([1, 2, 3]), Arr.zipWith(new Set(["a", "b", "c", "d"]), (n, s) => s + n)),
        ["a1", "b2", "c3"]
      )
    })

    it("unzip", () => {
      Assert.equals(Arr.unzip(new Set([])), [[], []])
      Assert.equals(
        Arr.unzip(
          new Set(
            [
              [1, "a"],
              [2, "b"],
              [3, "c"]
            ] as const
          )
        ),
        [
          [1, 2, 3],
          ["a", "b", "c"]
        ]
      )
    })

    it("intersperse", () => {
      Assert.equals(pipe([], Arr.intersperse(0)), [])
      Assert.equals(pipe([1], Arr.intersperse(0)), [1])
      Assert.equals(pipe([1, 2, 3], Arr.intersperse(0)), [1, 0, 2, 0, 3])
      Assert.equals(pipe([1, 2], Arr.intersperse(0)), [1, 0, 2])
      Assert.equals(pipe([1, 2, 3, 4], Arr.intersperse(0)), [1, 0, 2, 0, 3, 0, 4])

      Assert.equals(pipe(new Set([]), Arr.intersperse(0)), [])
      Assert.equals(pipe(new Set([1]), Arr.intersperse(0)), [1])
      Assert.equals(pipe(new Set([1, 2, 3]), Arr.intersperse(0)), [1, 0, 2, 0, 3])
      Assert.equals(pipe(new Set([1, 2]), Arr.intersperse(0)), [1, 0, 2])
      Assert.equals(pipe(new Set([1, 2, 3, 4]), Arr.intersperse(0)), [1, 0, 2, 0, 3, 0, 4])
    })

    it("rotate", () => {
      Assert.equals(Arr.rotate(0)(Arr.empty()), Arr.empty())
      Assert.equals(Arr.rotate(1)(Arr.empty()), Arr.empty())
      Assert.equals(Arr.rotate(1)([1]), [1])
      Assert.equals(Arr.rotate(2)([1]), [1])
      Assert.equals(Arr.rotate(-1)([1]), [1])
      Assert.equals(Arr.rotate(-2)([1]), [1])
      Assert.equals(Arr.rotate(2)([1, 2]), [1, 2])
      Assert.equals(Arr.rotate(0)([1, 2]), [1, 2])
      Assert.equals(Arr.rotate(-2)([1, 2]), [1, 2])
      Assert.equals(Arr.rotate(1)([1, 2]), [2, 1])
      Assert.equals(Arr.rotate(1)(new Set([1, 2, 3, 4, 5])), [5, 1, 2, 3, 4])
      Assert.equals(Arr.rotate(2)(new Set([1, 2, 3, 4, 5])), [4, 5, 1, 2, 3])
      Assert.equals(Arr.rotate(-1)(new Set([1, 2, 3, 4, 5])), [2, 3, 4, 5, 1])
      Assert.equals(Arr.rotate(-2)(new Set([1, 2, 3, 4, 5])), [3, 4, 5, 1, 2])
      Assert.equals(
        Arr.rotate(1)((function*() {
          yield* [1, 2, 3]
        })()),
        [3, 1, 2]
      )
      // out of bounds
      Assert.equals(Arr.rotate(7)([1, 2, 3, 4, 5]), [4, 5, 1, 2, 3])
      Assert.equals(Arr.rotate(-7)([1, 2, 3, 4, 5]), [3, 4, 5, 1, 2])
      Assert.equals(Arr.rotate(2.2)([1, 2, 3, 4, 5]), [4, 5, 1, 2, 3])
      Assert.equals(Arr.rotate(-2.2)([1, 2, 3, 4, 5]), [3, 4, 5, 1, 2])
    })

    it("containsWith", () => {
      const contains = Arr.containsWith(Equivalence.strictEqual<number>())
      Assert.isTrue(pipe([1, 2, 3], contains(2)))
      Assert.isFalse(pipe([1, 2, 3], contains(0)))

      Assert.isTrue(pipe(new Set([1, 2, 3]), contains(2)))
      Assert.isFalse(pipe(new Set([1, 2, 3]), contains(0)))
    })

    it("contains", () => {
      const contains = Arr.contains
      Assert.isTrue(pipe([1, 2, 3], contains(2)))
      Assert.isFalse(pipe([1, 2, 3], contains(0)))

      Assert.isTrue(pipe(new Set([1, 2, 3]), contains(2)))
      Assert.isFalse(pipe(new Set([1, 2, 3]), contains(0)))
    })

    it("dedupeWith", () => {
      const dedupe = Arr.dedupeWith(Equivalence.strictEqual<number>())
      Assert.equals(dedupe([]), [])
      Assert.equals(dedupe([-0, -0]), [-0], { equivalence: isDeepStrictEqual })
      Assert.equals(dedupe([0, -0]), [0], { equivalence: isDeepStrictEqual })
      Assert.equals(dedupe([1]), [1])
      Assert.equals(dedupe([2, 1, 2]), [2, 1])
      Assert.equals(dedupe([1, 2, 1]), [1, 2])
      Assert.equals(dedupe([1, 2, 3, 4, 5]), [1, 2, 3, 4, 5])
      Assert.equals(dedupe([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]), [1, 2, 3, 4, 5])
      Assert.equals(dedupe([1, 2, 3, 4, 5, 1, 2, 3, 4, 5]), [1, 2, 3, 4, 5])
    })

    it("dedupeAdjacentWith", () => {
      const dedupeAdjacent = Arr.dedupeAdjacentWith(Equivalence.strictEqual<number>())
      Assert.equals(dedupeAdjacent([]), [])
      Assert.equals(dedupeAdjacent([1, 2, 3]), [1, 2, 3])
      Assert.equals(dedupeAdjacent([1, 2, 2, 3, 3]), [1, 2, 3])
    })

    it("splitAt", () => {
      const assertSplitAt = (
        input: ReadonlyArray<number>,
        index: number,
        expectedInit: ReadonlyArray<number>,
        expectedRest: ReadonlyArray<number>
      ) => {
        const [init, rest] = Arr.splitAt(index)(input)
        Assert.equals(init, expectedInit)
        Assert.equals(rest, expectedRest)
      }
      Assert.equals(Arr.splitAt(1)([1, 2]), [[1], [2]])
      assertSplitAt([1, 2], 2, [1, 2], [])
      Assert.equals(Arr.splitAt(2)([1, 2, 3, 4, 5]), [
        [1, 2],
        [3, 4, 5]
      ])
      Assert.equals(Arr.splitAt(2)(new Set([1, 2, 3, 4, 5])), [
        [1, 2],
        [3, 4, 5]
      ])
      assertSplitAt([], 0, [], [])
      assertSplitAt([1, 2], 0, [], [1, 2])
      assertSplitAt([1, 2], Number.NaN, [], [1, 2])

      // out of bounds
      assertSplitAt([], -1, [], [])
      assertSplitAt([1, 2], -1, [], [1, 2])
      assertSplitAt([1, 2], 3, [1, 2], [])
      assertSplitAt([], 3, [], [])
    })
  })

  it("splitAtNonEmpty", () => {
    Assert.equals(pipe(Arr.make(1, 2, 3, 4), Arr.splitAtNonEmpty(2)), [[1, 2], [3, 4]])
    Assert.equals(pipe(Arr.make(1, 2, 3, 4), Arr.splitAtNonEmpty(10)), [[1, 2, 3, 4], []])
    Assert.equals(pipe(Arr.make(1, 2, 3, 4), Arr.splitAtNonEmpty(Number.NaN)), [[1], [2, 3, 4]])
  })

  describe("getUnsafe", () => {
    it("should throw on index out of bound", () => {
      Assert.strictEquals(Assert.throws(() => pipe([], Arr.getUnsafe(100)), Error).message, "Index out of bounds: 100")
    })
  })

  it("fromNullishOr", () => {
    Assert.equals(Arr.fromNullishOr(undefined), [])
    Assert.equals(Arr.fromNullishOr(null), [])
    Assert.equals(Arr.fromNullishOr(1), [1])
  })

  it("liftNullishOr", () => {
    const f = Arr.liftNullishOr((n: number) => (n > 0 ? n : null))
    Assert.equals(f(1), [1])
    Assert.equals(f(-1), [])
  })

  it("flatMapNullishOr", () => {
    const f = Arr.flatMapNullishOr((n: number) => (n > 0 ? n : null))
    Assert.equals(pipe([], f), [])
    Assert.equals(pipe([1], f), [1])
    Assert.equals(pipe([1, 2], f), [1, 2])
    Assert.equals(pipe([-1], f), [])
    Assert.equals(pipe([-1, 2], f), [2])
  })

  it("liftPredicate", () => {
    const p = (n: number): boolean => n > 2
    const f = Arr.liftPredicate(p)
    Assert.equals(f(1), [])
    Assert.equals(f(3), [3])
  })

  it("liftOption", () => {
    const f = Arr.liftOption((n: number) => (n > 0 ? Option.some(n) : Option.none()))
    Assert.equals(f(1), [1])
    Assert.equals(f(-1), [])
  })

  it("unprepend", () => {
    Assert.equals(Arr.unprepend([0]), [0, []])
    Assert.equals(Arr.unprepend([1, 2, 3, 4]), [1, [2, 3, 4]])
  })

  it("unappend", () => {
    Assert.equals(Arr.unappend([0]), [[], 0])
    Assert.equals(Arr.unappend([1, 2, 3, 4]), [
      Arr.make(1, 2, 3),
      4
    ])
    Assert.equals(Arr.unappend([0]), [[], 0])
    Assert.equals(Arr.unappend([1, 2, 3, 4]), [
      Arr.make(1, 2, 3),
      4
    ])
  })

  it("modifyHeadNonEmpty", () => {
    const f = (s: string) => s + "!"
    Assert.equals(pipe(["a"], Arr.modifyHeadNonEmpty(f)), ["a!"])
    Assert.equals(pipe(["a", "b"], Arr.modifyHeadNonEmpty(f)), ["a!", "b"])
    Assert.equals(pipe(["a", "b", "c"], Arr.modifyHeadNonEmpty(f)), ["a!", "b", "c"])
  })

  it("modifyLastNonEmpty", () => {
    const f = (s: string) => s + "!"
    Assert.equals(pipe(["a"], Arr.modifyLastNonEmpty(f)), ["a!"])
    Assert.equals(pipe(["a", "b"], Arr.modifyLastNonEmpty(f)), ["a", "b!"])
    Assert.equals(pipe(["a", "b", "c"], Arr.modifyLastNonEmpty(f)), ["a", "b", "c!"])
  })

  it("setHeadNonEmpty", () => {
    Assert.equals(pipe(Arr.make("a"), Arr.setHeadNonEmpty("d")), ["d"])
    Assert.equals(pipe(Arr.make("a", "b"), Arr.setHeadNonEmpty("d")), ["d", "b"])
    Assert.equals(pipe(Arr.make("a", "b", "c"), Arr.setHeadNonEmpty("d")), ["d", "b", "c"])
  })

  it("setLastNonEmpty", () => {
    Assert.equals(pipe(Arr.make("a"), Arr.setLastNonEmpty("d")), ["d"])
    Assert.equals(pipe(Arr.make("a", "b"), Arr.setLastNonEmpty("d")), ["a", "d"])
    Assert.equals(pipe(Arr.make("a", "b", "c"), Arr.setLastNonEmpty("d")), ["a", "b", "d"])
  })

  it("liftResult", () => {
    const f = Arr.liftResult((s: string) => s.length > 2 ? Result.succeed(s.length) : Result.fail("e"))
    Assert.equals(f("a"), [])
    Assert.equals(f("aaa"), [3])
  })

  it("headNonEmpty", () => {
    Assert.equals(Arr.headNonEmpty(Arr.make(1, 2)), 1)
  })

  it("tailNonEmpty", () => {
    Assert.equals(Arr.tailNonEmpty(Arr.make(1, 2)), [2])
  })

  it("lastNonEmpty", () => {
    Assert.equals(Arr.lastNonEmpty(Arr.make(1, 2, 3)), 3)
    Assert.equals(Arr.lastNonEmpty([1]), 1)
  })

  it("initNonEmpty", () => {
    Assert.equals(
      Arr.initNonEmpty(Arr.make(1, 2, 3)),
      Arr.make(1, 2)
    )
    Assert.equals(Arr.initNonEmpty([1]), [])
  })

  it("get", () => {
    Assert.some(pipe([1, 2, 3], Arr.get(0)), 1)
    Assert.isNone(pipe([1, 2, 3], Arr.get(3)))
  })

  it("unfold", () => {
    const as = Arr.unfold(5, (n) => (n > 0 ? Option.some([n, n - 1]) : Option.none()))
    Assert.equals(as, [5, 4, 3, 2, 1])
  })

  it("map", () => {
    Assert.equals(
      pipe([1, 2, 3], Arr.map((n) => n * 2)),
      [2, 4, 6]
    )
    Assert.equals(
      pipe(["a", "b"], Arr.map((s, i) => s + i)),
      ["a0", "b1"]
    )
  })

  it("flatMap", () => {
    Assert.equals(
      pipe([1, 2, 3], Arr.flatMap((n) => [n, n + 1])),
      [1, 2, 2, 3, 3, 4]
    )
    const f = Arr.flatMap((n: number, i) => [n + i])
    Assert.equals(pipe([], f), [])
    Assert.equals(pipe([1, 2, 3], f), [1, 3, 5])
  })

  it("extend", () => {
    Assert.equals(pipe([1, 2, 3, 4], Arr.extend(Num.sumAll)), [10, 9, 7, 4])
    Assert.equals(pipe([1, 2, 3, 4], Arr.extend(identity)), [
      [1, 2, 3, 4],
      [2, 3, 4],
      [3, 4],
      [4]
    ])
  })

  it("compact", () => {
    Assert.equals(Arr.getSomes([]), [])
    Assert.equals(Arr.getSomes([Option.some(1), Option.some(2), Option.some(3)]), [
      1,
      2,
      3
    ])
    Assert.equals(Arr.getSomes([Option.some(1), Option.none(), Option.some(3)]), [
      1,
      3
    ])
  })

  it("separate", () => {
    Assert.equals(Arr.separate([]), [[], []])
    Assert.equals(Arr.separate([Result.succeed(1), Result.fail("e"), Result.fail(2), Result.succeed(2)]), [
      [1, 2],
      ["e", 2]
    ])
  })

  it("filter", () => {
    Assert.equals(Arr.filter([1, 2, 3], (n) => n % 2 === 1), [1, 3])
    Assert.equals(Arr.filter([Option.some(3), Option.some(2), Option.some(1)], Option.isSome), [
      Option.some(3),
      Option.some(2),
      Option.some(1)
    ])
    Assert.equals(Arr.filter([Option.some(3), Option.none(), Option.some(1)], Option.isSome), [
      Option.some(3),
      Option.some(1)
    ])
    Assert.equals(Arr.filter(["a", "b", "c"], (_, i) => i % 2 === 0), ["a", "c"])
  })

  it("filterMap", () => {
    const f: (n: number, i: number) => Result.Result<number, string> = (n, i) =>
      n + i < 4 ? Result.succeed(n * 2) : Result.fail(`skip: ${n}`)

    Assert.equals(Arr.filterMap([], f), [])
    Assert.equals(Arr.filterMap([1, 2, 3], f), [2, 4])
    Assert.equals(pipe([1, 2, 3], Arr.filterMap(f)), [2, 4])
    Assert.equals(pipe(new Set([1, 2, 3]), Arr.filterMap(f)), [2, 4])
    Assert.equals(pipe([1, 2, 3][Symbol.iterator](), Arr.filterMap(f)), [2, 4])
  })

  it("partition (identity)", () => {
    Assert.equals(Arr.partition([], identity), [[], []])
    Assert.equals(Arr.partition([Result.succeed(1), Result.fail("a"), Result.succeed(2)], identity), [[1, 2], ["a"]])
  })

  it("partition - transformed outputs", () => {
    Assert.equals(Arr.partition([], (n) => n > 2 ? Result.succeed(n) : Result.fail(n)), [[], []])
    Assert.equals(Arr.partition([1, 3], (n) => n > 2 ? Result.succeed(n) : Result.fail(n)), [[3], [1]])

    Assert.equals(Arr.partition([], (n, i) => n + i > 2 ? Result.succeed(n) : Result.fail(n)), [[], []])
    Assert.equals(Arr.partition([1, 2], (n, i) => n + i > 2 ? Result.succeed(n) : Result.fail(n)), [[2], [1]])
  })

  it("reduce", () => {
    Assert.equals(pipe(["a", "b", "c"], Arr.reduce("", (b, a) => b + a)), "abc")
    Assert.equals(
      pipe(
        ["a", "b"],
        Arr.reduce("", (b, a, i) => b + i + a)
      ),
      "0a1b"
    )
  })

  it("reduceRight", () => {
    const f = (b: string, a: string) => b + a
    Assert.equals(pipe(["a", "b", "c"], Arr.reduceRight("", f)), "cba")
    Assert.equals(pipe([], Arr.reduceRight("", f)), "")
    Assert.equals(
      pipe(
        ["a", "b"],
        Arr.reduceRight("", (b, a, i) => b + i + a)
      ),
      "1b0a"
    )
  })

  it("makeOrder", () => {
    const O = Arr.makeOrder(Str.Order)
    Assert.equals(O([], []), 0)
    Assert.equals(O(["a"], ["a"]), 0)

    Assert.equals(O(["a"], ["b"]), -1)
    Assert.equals(O(["b"], ["a"]), 1)

    Assert.equals(O([], ["a"]), -1)
    Assert.equals(O(["a"], []), 1)
    Assert.equals(O(["a"], ["a", "a"]), -1)
    Assert.equals(O(["b"], ["a", "a"]), 1)

    Assert.equals(O(["a", "a"], ["a", "a"]), 0)
    Assert.equals(O(["a", "b"], ["a", "b"]), 0)

    Assert.equals(O(["a", "b"], ["a", "a"]), 1)
    Assert.equals(O(["a", "a"], ["a", "b"]), -1)

    Assert.equals(O(["b", "a"], ["a", "b"]), 1)
    Assert.equals(O(["a", "a"], ["b", "a"]), -1)
    Assert.equals(O(["a", "b"], ["b", "a"]), -1)
    Assert.equals(O(["b", "a"], ["b", "b"]), -1)
    Assert.equals(O(["b", "b"], ["b", "a"]), 1)
  })

  it("isReadonlyArrayEmpty", () => {
    Assert.isFalse(Arr.isReadonlyArrayEmpty([1, 2, 3]))
    Assert.isTrue(Arr.isReadonlyArrayEmpty([]))
  })

  it("isArrayEmpty", () => {
    Assert.isFalse(Arr.isArrayEmpty([1, 2, 3]))
    Assert.isTrue(Arr.isArrayEmpty([]))
  })

  it("isReadonlyArrayNonEmpty", () => {
    Assert.isTrue(Arr.isReadonlyArrayNonEmpty([1, 2, 3]))
    Assert.isFalse(Arr.isReadonlyArrayNonEmpty([]))
  })

  it("isArrayNonEmpty", () => {
    Assert.isTrue(Arr.isArrayNonEmpty([1, 2, 3]))
    Assert.isFalse(Arr.isArrayNonEmpty([]))
  })

  it("head", () => {
    const as: ReadonlyArray<number> = [1, 2, 3]
    Assert.some(Arr.head(as), 1)
    Assert.isNone(Arr.head([]))
  })

  it("last", () => {
    const as: ReadonlyArray<number> = [1, 2, 3]
    Assert.some(Arr.last(as), 3)
    Assert.isNone(Arr.last([]))
  })

  it("chunksOf", () => {
    Assert.equals(Arr.chunksOf(2)([1, 2, 3, 4, 5]), [
      Arr.make(1, 2),
      [3, 4],
      [5]
    ])
    Assert.equals(Arr.chunksOf(2)([1, 2, 3, 4, 5, 6]), [
      Arr.make(1, 2),
      [3, 4],
      [5, 6]
    ])
    Assert.equals(Arr.chunksOf(1)([1, 2, 3, 4, 5]), [[1], [2], [3], [4], [5]])
    Assert.equals(Arr.chunksOf(5)([1, 2, 3, 4, 5]), [[1, 2, 3, 4, 5]])
    // out of bounds
    Assert.equals(Arr.chunksOf(0)([1, 2, 3, 4, 5]), [[1], [2], [3], [4], [5]])
    Assert.equals(Arr.chunksOf(-1)([1, 2, 3, 4, 5]), [[1], [2], [3], [4], [5]])
    Assert.equals(Arr.chunksOf(Number.NaN)([1, 2, 3]), [[1], [2], [3]])

    const assertSingleChunk = (
      input: Arr.NonEmptyReadonlyArray<number>,
      n: number
    ) => {
      const chunks = Arr.chunksOf(n)(input)
      Assert.strictEquals(chunks.length, 1)
      Assert.equals(Arr.headNonEmpty(chunks), input)
    }
    // n = length
    assertSingleChunk(Arr.make(1, 2), 2)
    // n out of bounds
    assertSingleChunk(Arr.make(1, 2), 3)
  })

  it("window", () => {
    Assert.equals(Arr.window([], 0), [])
    Assert.equals(Arr.window([], 2), [])
    Assert.equals(Arr.window([1, 2, 3, 4, 5], 2), [[1, 2], [2, 3], [3, 4], [4, 5]])
    Assert.equals(Arr.window([1, 2, 3, 4, 5], 3), [[1, 2, 3], [2, 3, 4], [3, 4, 5]])
    Assert.equals(Arr.window([1, 2, 3], 1.5), [[1], [2], [3]])
    Assert.equals(Arr.window([1, 2, 3], Number.NaN), [])

    // n out of bounds
    Assert.equals(Arr.window([1, 2, 3, 4, 5], 6), [])
    Assert.equals(Arr.window([1, 2, 3, 4, 5], 0), [])
    Assert.equals(Arr.window([1, 2, 3, 4, 5], -1), [])
  })

  it("min", () => {
    Assert.equals(Arr.min(Num.Order)([2, 1, 3]), 1)
    Assert.equals(Arr.min(Num.Order)([3]), 3)
  })

  it("max", () => {
    Assert.equals(
      Arr.max(Num.Order)(Arr.make(1, 2, 3)),
      3
    )
    Assert.equals(Arr.max(Num.Order)([1]), 1)
  })

  it("flatten", () => {
    Assert.equals(Arr.flatten([[1], [2], [3]]), [1, 2, 3])
  })

  it("groupWith", () => {
    const groupWith = Arr.groupWith(Equivalence.strictEqual<number>())
    Assert.equals(groupWith([1, 2, 1, 1]), [[1], [2], [1, 1]])
    Assert.equals(groupWith([1, 2, 1, 1, 3]), [[1], [2], [1, 1], [3]])
  })

  it("groupBy", () => {
    Assert.equals(Arr.groupBy((_) => "")([]), {})
    Assert.equals(Arr.groupBy((a) => `${a}`)([1]), { "1": [1] })
    Assert.equals(
      Arr.groupBy((s: string) => `${s.length}`)(["foo", "bar", "foobar"]),
      {
        "3": ["foo", "bar"],
        "6": ["foobar"]
      }
    )
    Assert.equals(Arr.groupBy(["a", "b"], (s) => s === "a" ? symA : s === "b" ? symB : symC), {
      [symA]: ["a"],
      [symB]: ["b"]
    })
    Assert.equals(Arr.groupBy(["a", "b", "c", "d"], (s) => s === "a" ? symA : s === "b" ? symB : symC), {
      [symA]: ["a"],
      [symB]: ["b"],
      [symC]: ["c", "d"]
    })
  })

  it("match", () => {
    const len: <A>(as: ReadonlyArray<A>) => number = Arr.match({
      onEmpty: () => 0,
      onNonEmpty: (as) => 1 + len(as.slice(1))
    })
    Assert.equals(len([1, 2, 3]), 3)
  })

  it("matchLeft", () => {
    const len: <A>(as: ReadonlyArray<A>) => number = Arr.matchLeft({
      onEmpty: () => 0,
      onNonEmpty: (_, tail) => 1 + len(tail)
    })
    Assert.equals(len([1, 2, 3]), 3)
  })

  it("matchRight", () => {
    const len: <A>(as: ReadonlyArray<A>) => number = Arr.matchRight({
      onEmpty: () => 0,
      onNonEmpty: (init, _) => 1 + len(init)
    })
    Assert.equals(len([1, 2, 3]), 3)
  })

  it("sortBy", () => {
    interface X {
      readonly a: string
      readonly b: number
      readonly c: boolean
    }

    const byName = pipe(
      Str.Order,
      Order.mapInput((p: { readonly a: string; readonly b: number }) => p.a)
    )

    const byAge = pipe(
      Num.Order,
      Order.mapInput((p: { readonly a: string; readonly b: number }) => p.b)
    )

    const sortByNameByAge = Arr.sortBy(byName, byAge)

    const xs: Arr.NonEmptyArray<X> = [
      { a: "a", b: 1, c: true },
      { a: "b", b: 3, c: true },
      { a: "c", b: 2, c: true },
      { a: "b", b: 2, c: true }
    ]

    Assert.equals(Arr.sortBy()(xs), xs)
    Assert.equals(Arr.sortBy()([2, undefined, 1]), [2, undefined, 1])
    Assert.equals(
      Arr.sortBy(undefinedAsZero)([2, undefined, -1]),
      [-1, undefined, 2]
    )
    Assert.equals(sortByNameByAge([]), [])
    Assert.equals(sortByNameByAge(xs), [
      { a: "a", b: 1, c: true },
      { a: "b", b: 2, c: true },
      { a: "b", b: 3, c: true },
      { a: "c", b: 2, c: true }
    ])

    Assert.equals(Arr.sortBy()(new Set(xs)), xs)
    Assert.equals(sortByNameByAge(new Set([])), [])
    Assert.equals(sortByNameByAge(new Set(xs)), [
      { a: "a", b: 1, c: true },
      { a: "b", b: 2, c: true },
      { a: "b", b: 3, c: true },
      { a: "c", b: 2, c: true }
    ])

    const sortByAgeByName = Arr.sortBy(byAge, byName)
    Assert.equals(sortByAgeByName(xs), [
      { a: "a", b: 1, c: true },
      { a: "b", b: 2, c: true },
      { a: "c", b: 2, c: true },
      { a: "b", b: 3, c: true }
    ])
  })

  it("copy", () => {
    Assert.equals(pipe([], Arr.copy), [])
    Assert.equals(pipe([1, 2, 3], Arr.copy), [1, 2, 3])
  })

  it("chop", () => {
    Assert.equals(pipe([], Arr.chop((as) => [as[0] * 2, as.slice(1)])), [])
    Assert.equals(pipe([1, 2, 3], Arr.chop((as) => [as[0] * 2, as.slice(1)])), [2, 4, 6])
  })

  it("pad", () => {
    Assert.equals(pipe([], Arr.pad(0, 0)), [])
    Assert.equals(pipe([1, 2, 3], Arr.pad(0, 0)), [])
    Assert.equals(pipe([1, 2, 3], Arr.pad(2, 0)), [1, 2])
    Assert.equals(pipe([1], Arr.pad(1.5, 0)), [1])
    Assert.equals(pipe([1, 2, 3], Arr.pad(6, 0)), [1, 2, 3, 0, 0, 0])
    Assert.equals(pipe([1, 2, 3], Arr.pad(-2, 0)), [])
    Assert.equals(pipe([1, 2, 3], Arr.pad(Number.NaN, 0)), [])
  })

  describe("chunksOf", () => {
    it("should split a `ReadonlyArray` into length-n pieces", () => {
      Assert.equals(Arr.chunksOf(2)([1, 2, 3, 4, 5]), [[1, 2], [3, 4], [5]])
      Assert.equals(Arr.chunksOf(2)([1, 2, 3, 4, 5, 6]), [
        [1, 2],
        [3, 4],
        [5, 6]
      ])
      Assert.equals(Arr.chunksOf(1)([1, 2, 3, 4, 5]), [[1], [2], [3], [4], [5]])
      Assert.equals(Arr.chunksOf(5)([1, 2, 3, 4, 5]), [[1, 2, 3, 4, 5]])
      // out of bounds
      Assert.equals(Arr.chunksOf(0)([1, 2, 3, 4, 5]), [[1], [2], [3], [4], [5]])
      Assert.equals(Arr.chunksOf(-1)([1, 2, 3, 4, 5]), [[1], [2], [3], [4], [5]])

      const assertSingleChunk = (input: ReadonlyArray<number>, n: number) => {
        const chunks = Arr.chunksOf(n)(input)
        Assert.equals(chunks.length, 1)
        Assert.equals(chunks[0], input)
      }
      // n = length
      assertSingleChunk([1, 2], 2)
      // n out of bounds
      assertSingleChunk([1, 2], 3)
    })

    it("returns an empty array if provided an empty array", () => {
      const empty: ReadonlyArray<number> = []
      Assert.equals(Arr.chunksOf(0)(empty), Arr.empty())
      Assert.equals(Arr.chunksOf(0)(Arr.empty()), Arr.empty())
      Assert.equals(Arr.chunksOf(1)(empty), Arr.empty())
      Assert.equals(Arr.chunksOf(1)(Arr.empty()), Arr.empty())
      Assert.equals(Arr.chunksOf(2)(empty), Arr.empty())
      Assert.equals(Arr.chunksOf(2)(Arr.empty()), Arr.empty())
    })

    it("should respect the law: chunksOf(n)(xs).concat(chunksOf(n)(ys)) == chunksOf(n)(xs.concat(ys)))", () => {
      const xs: ReadonlyArray<number> = []
      const ys: ReadonlyArray<number> = [1, 2]
      Assert.equals(
        Arr.chunksOf(2)(xs).concat(Arr.chunksOf(2)(ys)),
        Arr.chunksOf(2)(xs.concat(ys))
      )
      fc.assert(
        fc.property(
          fc.array(fc.integer()).filter((xs) => xs.length % 2 === 0), // Ensures `xs.length` is even
          fc.array(fc.integer()),
          fc.integer({ min: 1, max: 1 }).map((x) => x * 2), // Generates `n` to be even so that it evenly divides `xs`
          (xs, ys, n) => {
            const as = Arr.chunksOf(n)(xs).concat(Arr.chunksOf(n)(ys))
            const bs = Arr.chunksOf(n)(xs.concat(ys))
            Assert.equals(as, bs)
          }
        )
      )
    })
  })

  it("makeBy", () => {
    Assert.equals(Arr.makeBy(5, (n) => n * 2), [0, 2, 4, 6, 8])
    Assert.equals(Arr.makeBy((n) => n * 2)(5), [0, 2, 4, 6, 8])
    Assert.equals(Arr.makeBy(2.2, (n) => n * 2), [0, 2])
    Assert.equals(Arr.makeBy((n) => n * 2)(2.2), [0, 2])
    Assert.equals(Arr.makeBy(Number.NaN, (n) => n), [0])
  })

  it("replicate", () => {
    Assert.equals(Arr.replicate("a", 0), ["a"])
    Assert.equals(Arr.replicate("a", -1), ["a"])
    Assert.equals(Arr.replicate("a", Number.NaN), ["a"])
    Assert.equals(Arr.replicate("a", 3), ["a", "a", "a"])
    Assert.equals(Arr.replicate("a", 2.2), ["a", "a"])
  })

  it("range", () => {
    Assert.equals(Arr.range(0, 0), [0])
    Assert.equals(Arr.range(0, 1), [0, 1])
    Assert.equals(Arr.range(1, 5), [1, 2, 3, 4, 5])
    Assert.equals(Arr.range(10, 15), [10, 11, 12, 13, 14, 15])
    Assert.equals(Arr.range(-1, 0), [-1, 0])
    Assert.equals(Arr.range(-5, -1), [-5, -4, -3, -2, -1])
    // out of bound
    Assert.equals(Arr.range(2, 1), [2])
    Assert.equals(Arr.range(-1, -2), [-1])
  })

  it("unionWith", () => {
    const two: ReadonlyArray<number> = [1, 2]
    Assert.equals(pipe(two, Arr.unionWith([3, 4], Equivalence.strictEqual<number>())), [1, 2, 3, 4])
    Assert.equals(pipe(two, Arr.unionWith([2, 3], Equivalence.strictEqual<number>())), [1, 2, 3])
    Assert.equals(pipe(two, Arr.unionWith([1, 2], Equivalence.strictEqual<number>())), [1, 2])
    Assert.equals(pipe(two, Arr.unionWith(Arr.empty(), Equivalence.strictEqual<number>())), two)
    Assert.equals(pipe(Arr.empty(), Arr.unionWith(two, Equivalence.strictEqual<number>())), two)
    Assert.equals(
      pipe(Arr.empty(), Arr.unionWith(Arr.empty(), Equivalence.strictEqual<number>())),
      Arr.empty()
    )
  })

  it("unionWith compares only self elements with that elements in argument order", () => {
    const isEquivalent = (self: string, that: number) => self.trim() === that.toFixed()
    Assert.equals(Arr.unionWith([" 2 ", " 1 "], [1, 3, 2, 4], isEquivalent), [" 2 ", " 1 ", 3, 4])
  })

  it("unionWith supports one-shot iterables", () => {
    const isEquivalent = (self: string, that: number) => self.trim() === that.toFixed()
    Assert.equals(
      pipe([" 2 ", " 1 "][Symbol.iterator](), Arr.unionWith([1, 3, 2, 4][Symbol.iterator](), isEquivalent)),
      [" 2 ", " 1 ", 3, 4]
    )
  })

  it("unionWith does not call the equivalence when either input is empty", () => {
    const isEquivalent = (_self: string, _that: number) => {
      Assert.fail("The equivalence must not be called for an empty input")
    }
    Assert.equals(Arr.unionWith([], [1, 2], isEquivalent), [1, 2])
    Assert.equals(Arr.unionWith(["1", "2"], [], isEquivalent), ["1", "2"])
    Assert.equals(Arr.unionWith([], [], isEquivalent), [])
  })

  it("unionWith treats holes in self as undefined", () => {
    const self = globalThis.Array<undefined>(1)
    Assert.equals(Arr.unionWith(self, [undefined], Equivalence.strictEqual<undefined>()), [undefined])
  })

  it("intersectionWith", () => {
    const intersectionWith = Arr.intersectionWith(Equivalence.strictEqual<number>())
    Assert.equals(pipe([1, 2], intersectionWith([3, 4])), [])
    Assert.equals(pipe([1, 2], intersectionWith([2, 3])), [2])
    Assert.equals(pipe([1, 2], intersectionWith([1, 2])), [1, 2])
    // iterator input
    Assert.equals(pipe([1, 2], intersectionWith([3, 4][Symbol.iterator]())), [])
    Assert.equals(pipe([1, 2], intersectionWith([2, 3][Symbol.iterator]())), [2])
    Assert.equals(pipe([1, 2], intersectionWith([1, 2][Symbol.iterator]())), [1, 2])
  })

  it("differenceWith", () => {
    const differenceWith = Arr.differenceWith(Equivalence.strictEqual<number>())
    Assert.equals(pipe([1, 2], differenceWith([3, 4])), [1, 2])
    Assert.equals(pipe([1, 2], differenceWith([2, 3])), [1])
    Assert.equals(pipe([1, 2], differenceWith([1, 2])), [])
    // iterator input
    Assert.equals(pipe([1, 2], differenceWith([3, 4][Symbol.iterator]())), [1, 2])
    Assert.equals(pipe([1, 2], differenceWith([2, 3][Symbol.iterator]())), [1])
    Assert.equals(pipe([1, 2], differenceWith([1, 2][Symbol.iterator]())), [])
  })

  it("empty", () => {
    Assert.equals(Arr.empty.length, 0)
  })

  it("every", () => {
    const isPositive: Predicate.Predicate<number> = (n) => n > 0
    Assert.isTrue(Arr.every([1, 2, 3], isPositive))
    Assert.isFalse(Arr.every([1, 2, -3], isPositive))
  })

  it("some", () => {
    const isPositive: Predicate.Predicate<number> = (n) => n > 0
    Assert.isTrue(Arr.some([-1, -2, 3], isPositive))
    Assert.isFalse(Arr.some([-1, -2, -3], isPositive))
  })

  it("length", () => {
    Assert.equals(Arr.length(Arr.empty()), 0)
    Assert.equals(Arr.length([]), 0)
    Assert.equals(Arr.length(["a"]), 1)
  })

  it("fromOption", () => {
    Assert.equals(Arr.fromOption(Option.some("hello")), ["hello"])
    Assert.equals(Arr.fromOption(Option.none()), [])
  })

  it("forEach", () => {
    const log: Array<string> = []
    Arr.forEach(["a", "b", "c"], (a, i) => log.push(`${a}-${i}`))
    Assert.equals(log, ["a-0", "b-1", "c-2"])
  })

  it("sortWith", () => {
    type X = {
      a: string
      b: number
    }
    const arr: ReadonlyArray<X> = [{ a: "a", b: 2 }, { a: "b", b: 1 }]
    Assert.equals(Arr.sortWith(arr, (x) => x.b, Order.Number), [{ a: "b", b: 1 }, { a: "a", b: 2 }])
  })

  it("countBy", () => {
    Assert.equals(Arr.countBy([1, 2, 3, 4, 5], (n) => n % 2 === 0), 2)
    Assert.equals(pipe([1, 2, 3, 4, 5], Arr.countBy((n) => n % 2 === 0)), 2)
  })

  it("isArray", () => {
    Assert.isTrue(Arr.isArray([]))
    Assert.isTrue(Arr.isArray([1, 2, 3]))
    Assert.isFalse(Arr.isArray("hello"))
    Assert.isFalse(Arr.isArray(123))
    Assert.isFalse(Arr.isArray(null))
    Assert.isFalse(Arr.isArray(undefined))
    Assert.isFalse(Arr.isArray({}))
    Assert.isFalse(Arr.isArray(new Set([1, 2])))
  })

  it("fromRecord", () => {
    Assert.equals(Arr.fromRecord({}), [])
    const entries = Arr.fromRecord({ a: 1, b: 2 })
    Assert.equals(entries.length, 2)
    Assert.equals(entries.sort(([a], [b]) => a.localeCompare(b)), [["a", 1], ["b", 2]])
  })

  it("join", () => {
    Assert.equals(Arr.join([], ","), "")
    Assert.equals(Arr.join(["a"], ","), "a")
    Assert.equals(Arr.join(["a", "b", "c"], ", "), "a, b, c")
    Assert.equals(Arr.join(["a", "b", "c"], ""), "abc")
    Assert.equals(pipe(["x", "y"], Arr.join("-")), "x-y")
  })

  it("mapAccum", () => {
    Assert.equals(Arr.mapAccum([1, 2, 3], 0, (acc, n) => [acc + n, acc + n]), [6, [1, 3, 6]])
    Assert.equals(Arr.mapAccum([], 10, (acc, n: number) => [acc + n, n]), [10, []])
    Assert.equals(
      pipe([1, 2, 3], Arr.mapAccum(0, (acc, n) => [acc + n, n * 2])),
      [6, [2, 4, 6]]
    )
    Assert.equals(
      Arr.mapAccum(["a", "b", "c"], "", (acc, s, i) => [acc + s, `${s}${i}`]),
      ["abc", ["a0", "b1", "c2"]]
    )
  })

  it("partition", () => {
    const f: (n: number, i: number) => Result.Result<number, string> = (n, i) =>
      n > 0 ? Result.succeed(n + i) : Result.fail(`negative: ${n}:${i}`)
    Assert.equals(Arr.partition([], f), [[], []])
    Assert.equals(Arr.partition([1, -2, 3, -4], f), [[1, 5], ["negative: -2:1", "negative: -4:3"]])
    Assert.equals(pipe([5, 10], Arr.partition(f)), [[5, 11], []])
    Assert.equals(pipe([-1, -2], Arr.partition(f)), [[], ["negative: -1:0", "negative: -2:1"]])
    Assert.equals(
      pipe(new Set([1, -2, 3, -4]), Arr.partition(f)),
      [[1, 5], ["negative: -2:1", "negative: -4:3"]]
    )
    Assert.equals(pipe([1, -2, 3][Symbol.iterator](), Arr.partition(f)), [[1, 5], ["negative: -2:1"]])
  })

  it("partition with typed pass/fail outputs", () => {
    const items: Array<string | number> = [1, "a", 2, "b"]
    Assert.equals(
      Arr.partition(items, (x) => typeof x === "number" ? Result.succeed(x) : Result.fail(x)),
      [[1, 2], ["a", "b"]]
    )
  })

  it("getFailures", () => {
    Assert.equals(Arr.getFailures([]), [])
    Assert.equals(
      Arr.getFailures([Result.succeed(1), Result.fail("err"), Result.succeed(2)]),
      ["err"]
    )
    Assert.equals(
      Arr.getFailures([Result.fail("a"), Result.fail("b")]),
      ["a", "b"]
    )
    Assert.equals(
      Arr.getFailures([Result.succeed(1), Result.succeed(2)]),
      []
    )
  })

  it("getSuccesses", () => {
    Assert.equals(Arr.getSuccesses([]), [])
    Assert.equals(
      Arr.getSuccesses([Result.succeed(1), Result.fail("err"), Result.succeed(2)]),
      [1, 2]
    )
    Assert.equals(
      Arr.getSuccesses([Result.fail("a"), Result.fail("b")]),
      []
    )
    Assert.equals(
      Arr.getSuccesses([Result.succeed(1), Result.succeed(2)]),
      [1, 2]
    )
  })

  it("dedupe", () => {
    Assert.equals(Arr.dedupe([]), [])
    Assert.equals(Arr.dedupe([1, 2, 1, 3, 2, 4]), [1, 2, 3, 4])
    Assert.equals(Arr.dedupe([1, 2, 3]), [1, 2, 3])
    Assert.equals(Arr.dedupe([1, 1, 1]), [1])
    Assert.equals(Arr.dedupe(["a", "b", "a"]), ["a", "b"])
    Assert.equals(Arr.dedupe([NaN, NaN]), [NaN])
    Assert.equals(Arr.dedupe([0, -0]), [0], { equivalence: isDeepStrictEqual })
    Assert.equals(
      Arr.dedupe([new HashCollision(1), new HashCollision(2), new HashCollision(1)]).map((value) => value.value),
      [1, 2]
    )
    const sparse = globalThis.Array<number>(2)
    sparse[1] = 1
    Assert.equals(Arr.dedupe(sparse), [undefined, 1])
    Assert.equals(Arr.dedupe(globalThis.Array(1)), [undefined])
  })

  it("dedupe does not hash a single value", () => {
    let value: unknown = null
    for (let index = 0; index < 25_000; index++) {
      value = { value }
    }
    const result = Arr.dedupe([value])
    Assert.strictEquals(result.length, 1)
    Assert.strictEquals(result[0], value)
  })

  it("dedupeAdjacent", () => {
    Assert.equals(Arr.dedupeAdjacent([]), [])
    Assert.equals(Arr.dedupeAdjacent([1, 2, 3]), [1, 2, 3])
    Assert.equals(Arr.dedupeAdjacent([1, 1, 2, 2, 3, 3]), [1, 2, 3])
    Assert.equals(Arr.dedupeAdjacent([1, 2, 1]), [1, 2, 1])
    Assert.equals(Arr.dedupeAdjacent([1, 1, 1]), [1])
  })

  it("group", () => {
    Assert.equals(Arr.group([1, 1, 2, 2, 2, 3, 1]), [[1, 1], [2, 2, 2], [3], [1]])
    Assert.equals(Arr.group([1]), [[1]])
    Assert.equals(Arr.group(["a", "a", "b"]), [["a", "a"], ["b"]])
  })

  it("union", () => {
    Assert.equals(Arr.union([1, 2], [2, 3]), [1, 2, 3])
    Assert.equals(Arr.union([], [1, 2]), [1, 2])
    Assert.equals(Arr.union([1, 2], []), [1, 2])
    Assert.equals(Arr.union([], []), [])
    Assert.equals(Arr.union([1, 2], [1, 2]), [1, 2])
    Assert.equals(pipe([1, 2], Arr.union([3, 4])), [1, 2, 3, 4])
    Assert.equals(
      Arr.union(
        [new HashCollision(1), new HashCollision(2)],
        [new HashCollision(1), new HashCollision(3)]
      ).map((value) => value.value),
      [1, 2, 3]
    )
  })

  it("intersection", () => {
    Assert.equals(Arr.intersection([1, 2, 3], [3, 4, 1]), [1, 3])
    Assert.equals(Arr.intersection([1, 2], [3, 4]), [])
    Assert.equals(Arr.intersection([1, 2], [1, 2]), [1, 2])
    Assert.equals(Arr.intersection([], [1, 2]), [])
    Assert.equals(Arr.intersection([1, 2], []), [])
    Assert.equals(pipe([1, 2, 3], Arr.intersection([2, 3, 4])), [2, 3])
    Assert.equals(Arr.intersection([1, 1, 2], [1]), [1, 1])
    Assert.equals(
      Arr.intersection(
        [new HashCollision(1), new HashCollision(2)],
        [new HashCollision(1)]
      ).map((value) => value.value),
      [1]
    )
  })

  it("difference", () => {
    Assert.equals(Arr.difference([1, 2, 3], [2, 3, 4]), [1])
    Assert.equals(Arr.difference([1, 2], [1, 2]), [])
    Assert.equals(Arr.difference([1, 2], []), [1, 2])
    Assert.equals(Arr.difference([], [1, 2]), [])
    Assert.equals(pipe([1, 2, 3], Arr.difference([3])), [1, 2])
    const sparse = globalThis.Array<number>(2)
    sparse[1] = 1
    Assert.equals(Arr.difference(sparse, []), [1])
    Assert.equals(
      Arr.difference(
        [new HashCollision(1), new HashCollision(2)],
        [new HashCollision(1)]
      ).map((value) => value.value),
      [2]
    )
  })

  it("cartesianWith", () => {
    Assert.equals(
      Arr.cartesianWith([1, 2], ["a", "b"], (n, s) => `${n}-${s}`),
      ["1-a", "1-b", "2-a", "2-b"]
    )
    Assert.equals(Arr.cartesianWith([], ["a", "b"], (n: number, s) => `${n}-${s}`), [])
    Assert.equals(Arr.cartesianWith([1, 2], [], (n, s: string) => `${n}-${s}`), [])
    Assert.equals(
      pipe([1], Arr.cartesianWith(["x"], (n, s) => `${n}${s}`)),
      ["1x"]
    )
  })

  it("cartesian", () => {
    Assert.equals(Arr.cartesian([1, 2], ["a", "b"]), [
      [1, "a"],
      [1, "b"],
      [2, "a"],
      [2, "b"]
    ])
    Assert.equals(Arr.cartesian([], ["a"]), [])
    Assert.equals(Arr.cartesian([1], []), [])
    Assert.equals(Arr.cartesian([1], ["a"]), [[1, "a"]])
    Assert.equals(pipe([1, 2], Arr.cartesian(["x"])), [[1, "x"], [2, "x"]])
  })

  it("makeEquivalence", () => {
    const eq = Arr.makeEquivalence(Equivalence.strictEqual<number>())
    Assert.isTrue(eq([], []))
    Assert.isTrue(eq([1, 2, 3], [1, 2, 3]))
    Assert.isFalse(eq([1, 2], [1, 2, 3]))
    Assert.isFalse(eq([1, 2, 3], [1, 2]))
    Assert.isFalse(eq([1, 2, 3], [1, 3, 2]))
    Assert.isFalse(eq([1], [2]))
  })

  it("getReadonlyReducerConcat", () => {
    const reducer = Arr.getReadonlyReducerConcat<number>()
    Assert.equals(reducer.combine([1, 2], [3, 4]), [1, 2, 3, 4])
    Assert.equals(reducer.combine([], [1, 2]), [1, 2])
    Assert.equals(reducer.combine([1, 2], []), [1, 2])
    Assert.equals(reducer.initialValue, [])
  })

  it("makeReducerConcat", () => {
    const reducer = Arr.makeReducerConcat<string>()
    Assert.equals(reducer.combine(["a"], ["b"]), ["a", "b"])
    Assert.equals(reducer.initialValue, [])
  })

  it("makeReducerConcat does not share mutable empty results between calls or reducers", () => {
    const reducer = Arr.makeReducerConcat<number>()
    const xs = reducer.combineAll([])
    try {
      xs.push(99)
      Assert.equals(reducer.combineAll([]), [])
      Assert.equals(reducer.combineAll([[1]]), [1])
      Assert.equals(Arr.makeReducerConcat<string>().combineAll([["ok"]]), ["ok"])
    } finally {
      // Restore the mutated result so a failing regression does not affect other tests.
      xs.length = 0
    }
  })

  it("getReadonlyReducerConcat isolates identities and empty results", () => {
    const reducer = Arr.getReadonlyReducerConcat<number>()
    const first = reducer.combineAll([])
    const second = reducer.combineAll([])
    Assert.strictEquals(reducer.initialValue === Arr.getReadonlyReducerConcat<number>().initialValue, false)
    Assert.strictEquals(reducer.initialValue === Arr.makeReducerConcat<number>().initialValue, false)
    Assert.strictEquals(first === second, false)
    Assert.strictEquals(first === reducer.initialValue, false)
    Assert.strictEquals(second === reducer.initialValue, false)
  })

  it("allocate", () => {
    Assert.equals(Arr.allocate(0).length, 0)
    Assert.equals(Arr.allocate(Number.NaN).length, 0)
    Assert.equals(Arr.allocate(-1).length, 0)
    Assert.equals(Arr.allocate(1.5).length, 1)
    Assert.equals(Arr.allocate(3).length, 3)
  })

  describe("every - edge cases", () => {
    it("returns true for empty array", () => {
      Assert.isTrue(Arr.every([], (_n: number) => false))
    })
    it("with index", () => {
      Assert.isTrue(Arr.every([0, 1, 2], (n, i) => n === i))
      Assert.isFalse(Arr.every([0, 1, 3], (n, i) => n === i))
    })
  })

  describe("some - edge cases", () => {
    it("returns false for empty array", () => {
      Assert.isFalse(Arr.some([], (_n: number) => true))
    })
    it("with index", () => {
      Assert.isTrue(Arr.some([10, 20, 2], (n, i) => n === i))
      Assert.isFalse(Arr.some([10, 20, 30], (n, i) => n === i))
    })
  })

  describe("copy - edge cases", () => {
    it("returns a new reference", () => {
      const original = [1, 2, 3]
      const copied = Arr.copy(original)
      Assert.equals(copied, original)
      Assert.strictEquals(copied !== original, true)
    })
  })

  describe("unfold - edge cases", () => {
    it("returns empty when seed produces Option.none", () => {
      Assert.equals(Arr.unfold(0, () => Option.none()), [])
    })
  })

  it("bindTo", () => {
    Assert.equals(pipe([1, 2, 3], Arr.bindTo("a")), [{ a: 1 }, { a: 2 }, { a: 3 }])
    Assert.equals(pipe([], Arr.bindTo("a")), [])
    Assert.equals(Arr.bindTo([1], "x"), [{ x: 1 }])
  })

  it("Do notation", () => {
    const _do = Arr.Do
    Assert.equals(_do, Arr.of({}))

    const doA = Arr.bind(_do, "a", () => ["a"])
    Assert.equals(doA, Arr.of({ a: "a" }))

    const doAB = Arr.bind(doA, "b", (x) => ["b", x.a + "b"])
    Assert.equals(doAB, [
      { a: "a", b: "b" },
      { a: "a", b: "ab" }
    ])
    const doABC = Arr.let(doAB, "c", (x) => [x.a, x.b, x.a + x.b])
    Assert.equals(doABC, [
      { a: "a", b: "b", c: ["a", "b", "ab"] },
      { a: "a", b: "ab", c: ["a", "ab", "aab"] }
    ])

    const doABCD = Arr.bind(doABC, "d", () => Arr.empty())
    Assert.equals(doABCD, [])

    const doAB__proto__C = pipe(
      Arr.let(doAB, "__proto__", (x) => [x.a, x.b, x.a + x.b]),
      Arr.let("c", (x) => [x.a, x.b, x.a + x.b])
    )
    Assert.equals(doAB__proto__C, [
      { a: "a", b: "b", c: ["a", "b", "ab"], ["__proto__"]: ["a", "b", "ab"] },
      { a: "a", b: "ab", c: ["a", "ab", "aab"], ["__proto__"]: ["a", "ab", "aab"] }
    ])
  })
})
