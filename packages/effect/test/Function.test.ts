import * as F from "effect/Function"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Function", () => {
  describe("dual", () => {
    it("arity 2 - data-first", () => {
      const sum = F.dual<
        (that: number) => (self: number) => number,
        (self: number, that: number) => number
      >(2, (self: number, that: number) => self + that)
      Assert.strictEquals(sum(2, 3), 5)
    })

    it("arity 2 - data-last", () => {
      const sum = F.dual<
        (that: number) => (self: number) => number,
        (self: number, that: number) => number
      >(2, (self: number, that: number) => self + that)
      Assert.strictEquals(F.pipe(2, sum(3)), 5)
    })

    it("arity 3 - data-first", () => {
      const add3 = F.dual<
        (b: number, c: number) => (a: number) => number,
        (a: number, b: number, c: number) => number
      >(3, (a: number, b: number, c: number) => a + b + c)
      Assert.strictEquals(add3(1, 2, 3), 6)
    })

    it("arity 3 - data-last", () => {
      const add3 = F.dual<
        (b: number, c: number) => (a: number) => number,
        (a: number, b: number, c: number) => number
      >(3, (a: number, b: number, c: number) => a + b + c)
      Assert.strictEquals(F.pipe(1, add3(2, 3)), 6)
    })

    it("arity 4 (default branch) - data-first", () => {
      const add4 = F.dual(4, (a: number, b: number, c: number, d: number) => a + b + c + d)
      Assert.strictEquals(add4(1, 2, 3, 4), 10)
    })

    it("arity 4 (default branch) - data-last", () => {
      const add4 = F.dual(4, (a: number, b: number, c: number, d: number) => a + b + c + d)
      Assert.strictEquals(F.pipe(1, add4(2, 3, 4)), 10)
    })

    it("throws RangeError for arity 0", () => {
      Assert.throws(() => F.dual(0 as any, () => {}), RangeError)
    })

    it("throws RangeError for arity 1", () => {
      Assert.throws(() => F.dual(1 as any, (_a: any) => {}), RangeError)
    })

    it("predicate-based - data-first", () => {
      const sum = F.dual<
        (that: number) => (self: number) => number,
        (self: number, that: number) => number
      >(
        (args) => args.length === 2,
        (self: number, that: number) => self + that
      )
      Assert.strictEquals(sum(2, 3), 5)
    })

    it("predicate-based - data-last", () => {
      const sum = F.dual<
        (that: number) => (self: number) => number,
        (self: number, that: number) => number
      >(
        (args) => args.length === 2,
        (self: number, that: number) => self + that
      )
      Assert.strictEquals(F.pipe(2, sum(3)), 5)
    })

    it("predicate-based - passes the arguments object and forwards the receiver", () => {
      const seen: Array<string> = []
      const dual = F.dual<
        (b: number, c: number) => (self: number) => unknown,
        (self: number, b: number, c: number) => unknown
      >(
        (args) => {
          seen.push(Object.prototype.toString.call(args))
          return args.length === 3
        },
        function(this: unknown, self: number, b: number, c: number) {
          return [this, self, b, c]
        }
      )
      const receiver = { dual }
      Assert.equals(receiver.dual(1, 2, 3), [receiver, 1, 2, 3])
      Assert.equals(F.pipe(1, receiver.dual(2, 3)), [undefined, 1, 2, 3])
      Assert.equals(seen, ["[object Arguments]", "[object Arguments]"])
    })
  })

  describe("apply", () => {
    it("applies a value to a function", () => {
      const len = (s: string) => s.length
      Assert.strictEquals(F.apply("hello")(len), 5)
    })

    it("works with pipe", () => {
      const double = (n: number) => n * 2
      Assert.strictEquals(F.pipe(double, F.apply(3)), 6)
    })
  })

  describe("identity", () => {
    it("returns the same value for primitives", () => {
      Assert.strictEquals(F.identity(5), 5)
      Assert.strictEquals(F.identity("hello"), "hello")
      Assert.isTrue(F.identity(true))
      Assert.isNull(F.identity(null))
      Assert.isUndefined(F.identity(undefined))
    })

    it("returns the same reference for objects", () => {
      const obj = { a: 1 }
      Assert.strictEquals(F.identity(obj), obj)
    })
  })

  describe("satisfies", () => {
    it("returns value unchanged", () => {
      Assert.strictEquals(F.satisfies<number>()(5), 5)
    })
  })

  describe("cast", () => {
    it("returns value unchanged at runtime", () => {
      Assert.strictEquals(F.cast(42), 42)
    })
  })

  describe("constant", () => {
    it("returns the same value every time", () => {
      const c = F.constant(42)
      Assert.strictEquals(c(), 42)
      Assert.strictEquals(c(), 42)
    })

    it("returns reference-equal objects", () => {
      const obj = { a: 1 }
      const c = F.constant(obj)
      Assert.strictEquals(c(), obj)
      Assert.strictEquals(c() === c(), true)
    })
  })

  describe("constTrue", () => {
    it("returns true", () => {
      Assert.isTrue(F.constTrue())
    })
  })

  describe("constFalse", () => {
    it("returns false", () => {
      Assert.isFalse(F.constFalse())
    })
  })

  describe("constNull", () => {
    it("returns null", () => {
      Assert.isNull(F.constNull())
    })
  })

  describe("constUndefined", () => {
    it("returns undefined", () => {
      Assert.isUndefined(F.constUndefined())
    })
  })

  describe("constVoid", () => {
    it("returns undefined", () => {
      Assert.isUndefined(F.constVoid())
    })
  })

  describe("flip", () => {
    it("reverses the order of curried arguments", () => {
      const f = (a: number) => (b: string) => a - b.length
      Assert.strictEquals(F.flip(f)("aaa")(2), -1)
    })
  })

  describe("compose", () => {
    const increment = (n: number) => n + 1
    const double = (n: number) => n * 2

    it("data-first: composes left-to-right", () => {
      Assert.strictEquals(F.compose(increment, double)(2), 6)
    })

    it("data-last: composes with pipe", () => {
      Assert.strictEquals(F.pipe(increment, F.compose(double))(2), 6)
    })
  })

  describe("absurd", () => {
    it("throws an error when called", () => {
      Assert.strictEquals(
        Assert.throws(() => F.absurd(undefined as never), Error).message,
        "Called `absurd` function which should be uncallable"
      )
    })
  })

  describe("tupled", () => {
    it("converts a multi-arg function to accept a tuple", () => {
      const add = (a: number, b: number) => a + b
      const addTupled = F.tupled(add)
      Assert.strictEquals(addTupled([1, 2]), 3)
    })
  })

  describe("untupled", () => {
    it("converts a tuple-accepting function to multi-arg", () => {
      const first = (tuple: [number, string]) => tuple[0]
      const firstUntupled = F.untupled(first)
      Assert.strictEquals(firstUntupled(1, "a"), 1)
    })
  })

  describe("pipe", () => {
    it("returns value with no functions", () => {
      Assert.strictEquals(F.pipe(5), 5)
    })

    it("applies one function", () => {
      Assert.strictEquals(F.pipe(5, (n) => n + 1), 6)
    })

    it("applies two functions", () => {
      Assert.strictEquals(F.pipe(5, (n) => n + 1, (n) => n * 2), 12)
    })

    it("applies a long chain", () => {
      Assert.strictEquals(
        F.pipe(
          1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1,
          (n) => n + 1
        ),
        10
      )
    })

    it("transforms types through the chain", () => {
      const result = F.pipe(
        5,
        (n) => n.toString(),
        (s) => s.length
      )
      Assert.strictEquals(result, 1)
    })
  })

  describe("flow", () => {
    it("single function returns it unchanged", () => {
      const f = (n: number) => n + 1
      Assert.strictEquals(F.flow(f)(1), 2)
    })

    it("composes two functions", () => {
      const len = (s: string) => s.length
      const double = (n: number) => n * 2
      Assert.strictEquals(F.flow(len, double)("aaa"), 6)
    })

    it("composes three functions", () => {
      Assert.strictEquals(
        F.flow(
          (s: string) => s.length,
          (n) => n * 2,
          (n) => n + 1
        )("ab"),
        5
      )
    })

    it("composes up to nine functions", () => {
      const result = F.flow(
        (n: number) => n + 1,
        (n) => n + 1,
        (n) => n + 1,
        (n) => n + 1,
        (n) => n + 1,
        (n) => n + 1,
        (n) => n + 1,
        (n) => n + 1,
        (n) => n + 1
      )(0)
      Assert.strictEquals(result, 9)
    })

    it("first function can accept multiple arguments", () => {
      const f = F.flow(
        (a: number, b: number) => a + b,
        (n) => n * 2
      )
      Assert.strictEquals(f(1, 2), 6)
    })
  })

  describe("hole", () => {
    it("throws when called", () => {
      Assert.throws(() => F.hole<string>())
    })
  })

  describe("SK", () => {
    it("returns the second argument", () => {
      Assert.strictEquals(F.SK(0, "hello"), "hello")
      Assert.strictEquals(F.SK("a", 42), 42)
    })
  })

  describe("memoize", () => {
    it("caches results for the same object reference", () => {
      let callCount = 0
      const f = F.memoize((obj: { n: number }) => {
        callCount++
        return obj.n * 2
      })
      const key = { n: 5 }
      Assert.strictEquals(f(key), 10)
      Assert.strictEquals(f(key), 10)
      Assert.strictEquals(callCount, 1)
    })

    it("recomputes for different object references", () => {
      let callCount = 0
      const f = F.memoize((obj: { n: number }) => {
        callCount++
        return obj.n * 2
      })
      Assert.strictEquals(f({ n: 5 }), 10)
      Assert.strictEquals(f({ n: 5 }), 10)
      Assert.strictEquals(callCount, 2)
    })
  })

  describe("memoizeIdempotent", () => {
    it("caches the output as a fixed point", () => {
      let callCount = 0
      const input = { id: "input" }
      const output = { id: "output" }
      const f = F.memoizeIdempotent((obj: { id: string }) => {
        callCount++
        return obj === input ? output : obj
      })

      Assert.strictEquals(f(input), output)
      Assert.strictEquals(f(output), output)
      Assert.strictEquals(callCount, 1)
    })

    it("caches an input that is already a fixed point", () => {
      let callCount = 0
      const f = F.memoizeIdempotent((obj: object) => {
        callCount++
        return obj
      })
      const input = {}

      Assert.strictEquals(f(input), input)
      Assert.strictEquals(f(input), input)
      Assert.strictEquals(callCount, 1)
    })
  })
})
