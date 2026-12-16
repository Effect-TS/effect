import { describe, it } from "@effect/vitest"
import { Chunk, Equal, Equivalence, Hash, Number, Number as Num, Option, pipe, Result, String as Str } from "effect"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "./utils/structFields.ts"

const gt2 = (n: number): boolean => n > 2

describe("Option", () => {
  it("makeReducer", () => {
    const R = Option.makeReducer(Number.ReducerSum)

    Assert.some(R.combine(Option.some(1), Option.some(2)), 3)
    Assert.some(R.combine(Option.some(1), Option.none()), 1)
    Assert.some(R.combine(Option.none(), Option.some(2)), 2)
    Assert.isNone(R.combine(Option.none(), Option.none()))
  })

  it("makeReducerFailFast", () => {
    const R = Option.makeReducerFailFast(Number.ReducerSum)

    Assert.some(R.combine(Option.some(1), Option.some(2)), 3)
    Assert.isNone(R.combine(Option.some(1), Option.none()))
    Assert.isNone(R.combine(Option.none(), Option.some(2)))
    Assert.isNone(R.combine(Option.none(), Option.none()))

    Assert.isNone(R.combine(Option.none(), R.initialValue))
    Assert.isNone(R.combine(R.initialValue, Option.none()))
    Assert.some(R.combine(Option.some(1), R.initialValue), 1)
    Assert.some(R.combine(R.initialValue, Option.some(1)), 1)
  })

  it("gen", () => {
    const a = Option.gen(function*() {
      const x = yield* Option.some(1)
      const y = yield* Option.some(2)
      return x + y
    })
    const b = Option.gen(function*() {
      return 10
    })
    const c = Option.gen(function*() {
      yield* Option.some(1)
      yield* Option.some(2)
    })
    const d = Option.gen(function*() {
      yield* Option.some(1)
      return yield* Option.some(2)
    })
    const e = Option.gen(function*() {
      yield* Option.some(1)
      yield* Option.none()
      return yield* Option.some(2)
    })
    const f = Option.gen(function*() {
      yield* Option.none()
    })
    const g = Option.gen({ ctx: "testContext" as const }, function*() {
      return yield* Option.some(this.ctx)
    })

    Assert.some(a, 3)
    Assert.some(b, 10)
    Assert.some(c, undefined)
    Assert.some(d, 2)
    Assert.isNone(e)
    Assert.isNone(f)
    Assert.some(g, "testContext")
  })

  it("toString", () => {
    Assert.strictEquals(
      String(Option.none()),
      `none()`
    )
    Assert.strictEquals(
      String(Option.some(1)),
      `some(1)`
    )
    Assert.strictEquals(
      String(Option.some(Chunk.make(1, 2, 3))),
      `some(Chunk([1,2,3]))`
    )
  })

  it("toJSON", () => {
    Assert.equals(Option.none().toJSON(), { _id: "Option", _tag: "None" })
    Assert.equals(Option.some(1).toJSON(), { _id: "Option", _tag: "Some", value: 1 })
  })

  it("inspect", () => {
    if (typeof window !== "undefined") {
      return
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { inspect } = require("node:util")
    Assert.equals(inspect(Option.none()), inspect({ _id: "Option", _tag: "None" }))
    Assert.equals(inspect(Option.some(1)), inspect({ _id: "Option", _tag: "Some", value: 1 }))
  })

  it("verify structural equality", () => {
    Assert.isTrue(Equal.equals(Option.some(1), Option.some(1)))
    Assert.isFalse(Equal.equals(Option.some(1), Option.some(2)))
    Assert.isTrue(Equal.equals(Option.none(), Option.none()))
  })

  it("verify hash equality", () => {
    Assert.strictEquals(Hash.hash(Option.some(1)), Hash.hash(Option.some(1)))
    Assert.strictEquals(Hash.hash(Option.some(1)) === Hash.hash(Option.some(2)), false)
    Assert.strictEquals(Hash.hash(Option.none()), Hash.hash(Option.none()))
  })

  it("getSuccess", () => {
    Assert.some(Option.getSuccess(Result.succeed(1)), 1)
    Assert.isNone(Option.getSuccess(Result.fail("a")))
  })

  it("getFailure", () => {
    Assert.isNone(Option.getFailure(Result.succeed(1)))
    Assert.some(Option.getFailure(Result.fail("a")), "a")
  })

  it("toRefinement", () => {
    const f = (
      s: string | number
    ): Option.Option<string> => (typeof s === "string" ? Option.some(s) : Option.none())
    const isString = Option.toRefinement(f)

    Assert.isTrue(isString("s"))
    Assert.isFalse(isString(1))

    type A = { readonly type: "A" }
    type B = { readonly type: "B" }
    type C = A | B
    const isA = Option.toRefinement<C, A>((c) => (c.type === "A" ? Option.some(c) : Option.none()))

    Assert.isTrue(isA({ type: "A" }))
    Assert.isFalse(isA({ type: "B" }))
  })

  it("isOption", () => {
    Assert.isTrue(pipe(Option.some(1), Option.isOption))
    Assert.isTrue(pipe(Option.none(), Option.isOption))
    Assert.isFalse(pipe(Result.succeed(1), Option.isOption))
  })

  it("firstSomeOf", () => {
    Assert.isNone(Option.firstSomeOf([]))
    Assert.some(Option.firstSomeOf([Option.some(1)]), 1)
    Assert.isNone(Option.firstSomeOf([Option.none()]))
    Assert.some(
      Option.firstSomeOf([Option.none(), Option.none(), Option.none(), Option.none(), Option.some(1)]),
      1
    )
    Assert.isNone(
      Option.firstSomeOf([Option.none(), Option.none(), Option.none(), Option.none()])
    )
  })

  it("orElseResult", () => {
    Assert.some(pipe(Option.some(1), Option.orElseResult(() => Option.some(2))), Result.fail(1))
    Assert.some(pipe(Option.some(1), Option.orElseResult(() => Option.none())), Result.fail(1))
    Assert.some(pipe(Option.none(), Option.orElseResult(() => Option.some(2))), Result.succeed(2))
    Assert.isNone(pipe(Option.none(), Option.orElseResult(() => Option.none())))
  })

  it("orElseSome", () => {
    Assert.some(pipe(Option.some(1), Option.orElseSome(() => 2)), 1)
    Assert.some(pipe(Option.none(), Option.orElseSome(() => 2)), 2)
  })

  it("getOrThrow", () => {
    Assert.strictEquals(pipe(Option.some(1), Option.getOrThrow), 1)
    Assert.strictEquals(
      Assert.throws(() => pipe(Option.none(), Option.getOrThrow), Error).message,
      "getOrThrow called on a None"
    )
  })

  it("getOrThrowWith", () => {
    Assert.strictEquals(pipe(Option.some(1), Option.getOrThrowWith(() => new Error("Unexpected None"))), 1)
    Assert.strictEquals(
      Assert.throws(() => pipe(Option.none(), Option.getOrThrowWith(() => new Error("Unexpected None"))), Error)
        .message,
      "Unexpected None"
    )
  })

  it("unit", () => {
    Assert.some(Option.void, undefined)
  })

  it("product", () => {
    const product = Option.product
    Assert.isNone(product(Option.none(), Option.none()))
    Assert.isNone(product(Option.some(1), Option.none()))
    Assert.isNone(product(Option.none(), Option.some("a")))
    Assert.some(product(Option.some(1), Option.some("a")), [1, "a"])
  })

  it("productMany", () => {
    const productMany = Option.productMany
    Assert.isNone(productMany(Option.none(), []))
    Assert.some(productMany(Option.some(1), []), [1])
    Assert.isNone(productMany(Option.some(1), [Option.none()]))
    Assert.some(productMany(Option.some(1), [Option.some(2)]), [1, 2])
  })

  it("fromIterable", () => {
    Assert.isNone(Option.fromIterable([]))
    Assert.some(Option.fromIterable(["a"]), "a")
  })

  it("map", () => {
    Assert.some(pipe(Option.some(2), Option.map((n) => n * 2)), 4)
    Assert.isNone(pipe(Option.none(), Option.map((n) => n * 2)))
  })

  it("flatMap", () => {
    const f = (n: number) => Option.some(n * 2)
    const g = () => Option.none()
    Assert.some(pipe(Option.some(1), Option.flatMap(f)), 2)
    Assert.isNone(pipe(Option.none(), Option.flatMap(f)))
    Assert.isNone(pipe(Option.some(1), Option.flatMap(g)))
    Assert.isNone(pipe(Option.none(), Option.flatMap(g)))
  })

  it("andThen", () => {
    Assert.some(pipe(Option.some(1), Option.andThen(() => Option.some(2))), 2)
    Assert.some(pipe(Option.some(1), Option.andThen(Option.some(2))), 2)
    Assert.some(pipe(Option.some(1), Option.andThen(2)), 2)
    Assert.some(pipe(Option.some(1), Option.andThen(() => 2)), 2)
    Assert.some(pipe(Option.some(1), Option.andThen((a) => a)), 1)
    Assert.some(Option.andThen(Option.some(1), () => Option.some(2)), 2)
    Assert.some(Option.andThen(Option.some(1), Option.some(2)), 2)
    Assert.some(Option.andThen(Option.some(1), 2), 2)
    Assert.some(Option.andThen(Option.some(1), () => 2), 2)
    Assert.some(Option.andThen(Option.some(1), (a) => a), 1)
  })

  it("orElse", () => {
    const assertOrElse = (
      a: Option.Option<number>,
      b: Option.Option<number>,
      expected: Option.Option<number>
    ) => {
      Assert.equals(pipe(a, Option.orElse(() => b)), expected)
    }
    assertOrElse(Option.some(1), Option.some(2), Option.some(1))
    assertOrElse(Option.some(1), Option.none(), Option.some(1))
    assertOrElse(Option.none(), Option.some(2), Option.some(2))
    assertOrElse(Option.none(), Option.none(), Option.none())
  })

  it("partitionMap", () => {
    const f = (n: number) => (gt2(n) ? Result.succeed(n + 1) : Result.fail(n - 1))
    Assert.equals(pipe(Option.none(), Option.partitionMap(f)), [Option.none(), Option.none()])
    Assert.equals(pipe(Option.some(1), Option.partitionMap(f)), [Option.none(), Option.some(0)])
    Assert.equals(pipe(Option.some(3), Option.partitionMap(f)), [Option.some(4), Option.none()])
  })

  it("filterMap", () => {
    const f = (n: number) => (gt2(n) ? Result.succeed(n + 1) : Result.failVoid)
    Assert.isNone(pipe(Option.none(), Option.filterMap(f)))
    Assert.isNone(pipe(Option.some(1), Option.filterMap(f)))
    Assert.some(pipe(Option.some(3), Option.filterMap(f)), 4)
  })

  it("match", () => {
    const onNone = () => "none"
    const onSome = (s: string) => `some${s.length}`
    const match = Option.match({ onNone, onSome })
    Assert.strictEquals(match(Option.none()), "none")
    Assert.strictEquals(match(Option.some("abc")), "some3")
  })

  it("getOrElse", () => {
    Assert.strictEquals(pipe(Option.some(1), Option.getOrElse(() => 0)), 1)
    Assert.strictEquals(pipe(Option.none(), Option.getOrElse(() => 0)), 0)
  })

  it("getOrNull", () => {
    Assert.isNull(Option.getOrNull(Option.none()))
    Assert.strictEquals(Option.getOrNull(Option.some(1)), 1)
  })

  it("getOrUndefined", () => {
    Assert.isUndefined(Option.getOrUndefined(Option.none()))
    Assert.strictEquals(Option.getOrUndefined(Option.some(1)), 1)
  })

  it("makeOrder", () => {
    const OS = Option.makeOrder(Str.Order)
    Assert.strictEquals(OS(Option.none(), Option.none()), 0)
    Assert.strictEquals(OS(Option.some("a"), Option.none()), 1)
    Assert.strictEquals(OS(Option.none(), Option.some("a")), -1)
    Assert.strictEquals(OS(Option.some("a"), Option.some("a")), 0)
    Assert.strictEquals(OS(Option.some("a"), Option.some("b")), -1)
    Assert.strictEquals(OS(Option.some("b"), Option.some("a")), 1)
  })

  it("flatMapNullishOr", () => {
    interface X {
      readonly a?: {
        readonly b?: {
          readonly c?: {
            readonly d: number
          }
        }
      }
    }
    const x1: X = { a: {} }
    const x2: X = { a: { b: {} } }
    const x3: X = { a: { b: { c: { d: 1 } } } }
    Assert.isNone(
      pipe(
        Option.fromNullishOr(x1.a),
        Option.flatMapNullishOr((x) => x.b),
        Option.flatMapNullishOr((x) => x.c),
        Option.flatMapNullishOr((x) => x.d)
      )
    )
    Assert.isNone(
      pipe(
        Option.fromNullishOr(x2.a),
        Option.flatMapNullishOr((x) => x.b),
        Option.flatMapNullishOr((x) => x.c),
        Option.flatMapNullishOr((x) => x.d)
      )
    )
    Assert.some(
      pipe(
        Option.fromNullishOr(x3.a),
        Option.flatMapNullishOr((x) => x.b),
        Option.flatMapNullishOr((x) => x.c),
        Option.flatMapNullishOr((x) => x.d)
      ),
      1
    )
  })

  it("fromNullishOr", () => {
    Assert.some(Option.fromNullishOr(2), 2)
    Assert.isNone(Option.fromNullishOr(null))
    Assert.isNone(Option.fromNullishOr(undefined))
  })

  it("liftPredicate", () => {
    Assert.isNone(pipe(1, Option.liftPredicate(gt2)))
    Assert.some(pipe(3, Option.liftPredicate(gt2)), 3)
    Assert.isNone(Option.liftPredicate(1, gt2))
    Assert.some(Option.liftPredicate(3, gt2), 3)

    type Direction = "asc" | "desc"
    const isDirection = (s: string): s is Direction => s === "asc" || s === "desc"
    Assert.some(pipe("asc", Option.liftPredicate(isDirection)), "asc")
    Assert.isNone(pipe("foo", Option.liftPredicate(isDirection)))
    Assert.some(Option.liftPredicate("asc", isDirection), "asc")
    Assert.isNone(Option.liftPredicate("foo", isDirection))
  })

  it("containsWith", () => {
    const containsWith = Option.containsWith<number>((self, that) => self % 2 === that % 2)
    Assert.isTrue(pipe(Option.some(2), containsWith(2)))
    Assert.isTrue(pipe(Option.some(4), containsWith(4)))
    Assert.isTrue(pipe(Option.some(1), containsWith(3)))

    Assert.isFalse(pipe(Option.none(), containsWith(2)))
    Assert.isFalse(pipe(Option.some(2), containsWith(1)))
  })

  it("contains", () => {
    Assert.isFalse(pipe(Option.none(), Option.contains(2)))
    Assert.isTrue(pipe(Option.some(2), Option.contains(2)))
    Assert.isFalse(pipe(Option.some(2), Option.contains(1)))
  })

  it("isNone", () => {
    Assert.isTrue(Option.isNone(Option.none()))
    Assert.isFalse(Option.isNone(Option.some(1)))
  })

  it("isSome", () => {
    Assert.isFalse(Option.isSome(Option.none()))
    Assert.isTrue(Option.isSome(Option.some(1)))
  })

  it("exists", () => {
    const predicate = (a: number) => a === 2
    Assert.isFalse(pipe(Option.none(), Option.exists(predicate)))
    Assert.isFalse(pipe(Option.some(1), Option.exists(predicate)))
    Assert.isTrue(pipe(Option.some(2), Option.exists(predicate)))
  })

  it("liftNullishOr", () => {
    const f = Option.liftNullishOr((n: number) => (n > 0 ? n : null))
    Assert.some(f(1), 1)
    Assert.isNone(f(-1))
  })

  it("liftThrowable", () => {
    const parse = Option.liftThrowable(JSON.parse)
    Assert.some(parse("1"), 1)
    Assert.isNone(parse(""))
  })

  it("tap", () => {
    Assert.isNone(Option.tap(Option.none(), () => Option.none()))
    Assert.isNone(Option.tap(Option.some(1), () => Option.none()))
    Assert.isNone(Option.tap(Option.none(), (n) => Option.some(n * 2)))
    Assert.some(Option.tap(Option.some(1), (n) => Option.some(n * 2)), 1)
  })

  it("filter keeps Do notation records only when the predicate passes", () => {
    Assert.some(
      pipe(
        Option.Do,
        Option.bind("x", () => Option.some("a")),
        Option.bind("y", () => Option.some("a")),
        Option.filter(({ x, y }) => x === y)
      ),
      { x: "a", y: "a" }
    )
    Assert.isNone(
      pipe(
        Option.Do,
        Option.bind("x", () => Option.some("a")),
        Option.bind("y", () => Option.some("b")),
        Option.filter(({ x, y }) => x === y)
      )
    )
  })

  it("zipWith", () => {
    Assert.isNone(pipe(Option.none(), Option.zipWith(Option.some(2), (a, b) => a + b)))
    Assert.isNone(pipe(Option.some(1), Option.zipWith(Option.none(), (a, b) => a + b)))
    Assert.some(pipe(Option.some(1), Option.zipWith(Option.some(2), (a, b) => a + b)), 3)
  })

  it("reduceCompact", () => {
    const sumCompact = Option.reduceCompact(0, Num.sum)
    Assert.strictEquals(sumCompact([]), 0)
    Assert.strictEquals(sumCompact([Option.some(2), Option.some(3)]), 5)
    Assert.strictEquals(sumCompact([Option.some(2), Option.none(), Option.some(3)]), 5)
  })

  it("makeEquivalence", () => {
    const isEquivalent = Option.makeEquivalence(Equivalence.strictEqual<number>())
    Assert.isTrue(isEquivalent(Option.none(), Option.none()))
    Assert.isFalse(isEquivalent(Option.none(), Option.some(1)))
    Assert.isFalse(isEquivalent(Option.some(1), Option.none()))
    Assert.isFalse(isEquivalent(Option.some(2), Option.some(1)))
    Assert.isFalse(isEquivalent(Option.some(1), Option.some(2)))
    Assert.isTrue(isEquivalent(Option.some(2), Option.some(2)))
  })

  describe("all", () => {
    it("collects enumerable own symbol fields and propagates their None", () => {
      const key = Symbol("key")

      Assert.some(Option.all(withIgnoredProperties({ a: Option.some(1), [key]: Option.some(2) })), { a: 1, [key]: 2 })
      Assert.isNone(Option.all(withIgnoredProperties({ a: Option.some(1), [key]: Option.none() })))
    })

    it("tuple", () => {
      Assert.some(Option.all([]), [])
      Assert.some(Option.all([Option.some(1), Option.some("hello")]), [1, "hello"])
      Assert.isNone(Option.all([Option.some(1), Option.none()]))
    })

    it("iterable", () => {
      Assert.some(Option.all([]), [])
      Assert.isNone(Option.all([Option.none()]))
      Assert.some(Option.all([Option.some(1), Option.some(2)]), [1, 2])
      Assert.some(Option.all(new Set([Option.some(1), Option.some(2)])), [1, 2])
      Assert.isNone(Option.all([Option.some(1), Option.none()]))
    })

    it("struct", () => {
      Assert.some(
        Option.all({ a: Option.some(1), b: Option.some("hello") }),
        { a: 1, b: "hello" }
      )
      Assert.isNone(Option.all({ a: Option.some(1), b: Option.none() }))
    })
  })

  it(".pipe()", () => {
    Assert.some(Option.some(1).pipe(Option.map((n) => n + 1)), 2)
  })

  it("lift2", () => {
    const f = Option.lift2((a: number, b: number): number => a + b)
    Assert.isNone(f(Option.none(), Option.none()))
    Assert.isNone(f(Option.some(1), Option.none()))
    Assert.isNone(f(Option.none(), Option.some(2)))
    Assert.some(f(Option.some(1), Option.some(2)), 3)
  })

  describe("do notation", () => {
    it("Do", () => {
      Assert.some(Option.Do, {})
    })

    it("bindTo", () => {
      Assert.some(pipe(Option.some(1), Option.bindTo("a")), { a: 1 })
      Assert.isNone(pipe(Option.none(), Option.bindTo("a")))
      Assert.some(
        pipe(
          Option.some(1),
          Option.bindTo("__proto__"),
          Option.bind("x", () => Option.some(2))
        ),
        { x: 2, ["__proto__"]: 1 }
      )
    })

    it("bind", () => {
      Assert.some(pipe(Option.some(1), Option.bindTo("a"), Option.bind("b", ({ a }) => Option.some(a + 1))), {
        a: 1,
        b: 2
      })
      Assert.isNone(
        pipe(Option.some(1), Option.bindTo("a"), Option.bind("b", () => Option.none()))
      )
      Assert.isNone(
        pipe(Option.none(), Option.bindTo("a"), Option.bind("b", () => Option.some(2)))
      )
      Assert.some(
        pipe(
          Option.some(1),
          Option.bindTo("a"),
          Option.bind("__proto__", ({ a }) => Option.some(a + 1)),
          Option.bind("b", ({ a }) => Option.some(a + 1))
        ),
        { a: 1, b: 2, ["__proto__"]: 2 }
      )
    })

    it("let", () => {
      Assert.some(pipe(Option.some(1), Option.bindTo("a"), Option.let("b", ({ a }) => a + 1)), { a: 1, b: 2 })
      Assert.isNone(
        pipe(Option.none(), Option.bindTo("a"), Option.let("b", () => 2))
      )
      Assert.some(
        pipe(
          Option.some(1),
          Option.bindTo("a"),
          Option.let("__proto__", ({ a }) => a + 1),
          Option.let("b", ({ a }) => a + 1)
        ),
        { a: 1, b: 2, ["__proto__"]: 2 }
      )
    })
  })

  it("as", () => {
    Assert.isNone(Option.none().pipe(Option.as("a")))
    Assert.some(Option.some(1).pipe(Option.as("a")), "a")

    Assert.isNone(Option.as(Option.none(), "a"))
    Assert.some(Option.as(Option.some(1), "a"), "a")
  })

  it("asVoid", () => {
    Assert.isNone(Option.none().pipe(Option.asVoid))
    Assert.some(Option.some(1).pipe(Option.asVoid), undefined)
  })

  it("fromUndefinedOr", () => {
    Assert.isNone(Option.fromUndefinedOr(undefined))
    Assert.some(Option.fromUndefinedOr(null), null)
  })

  it("fromNullOr", () => {
    Assert.isNone(Option.fromNullOr(null))
    Assert.some(Option.fromNullOr(undefined), undefined)
  })

  it("flatten", () => {
    Assert.some(Option.flatten(Option.some(Option.some(1))), 1)
    Assert.isNone(Option.flatten(Option.some(Option.none())))
  })

  it("zipLeft", () => {
    Assert.some(Option.zipLeft(Option.some(1), Option.some("a")), 1)
    Assert.isNone(Option.some(1).pipe(Option.zipLeft(Option.none())))
  })

  it("zipRight", () => {
    Assert.some(Option.zipRight(Option.some(1), Option.some("a")), "a")
    Assert.isNone(Option.none().pipe(Option.zipRight(Option.some("a"))))
  })

  it("composeK", () => {
    const half = (n: number): Option.Option<number> => n % 2 === 0 ? Option.some(n / 2) : Option.none()
    const quarter = Option.composeK(half, half)
    Assert.some(quarter(8), 2)
    Assert.isNone(quarter(6))
    Assert.some(pipe(half, Option.composeK(half))(8), 2)
  })

  it("toArray", () => {
    Assert.equals(Option.toArray(Option.some(1)), [1])
    Assert.equals(Option.toArray(Option.none()), [])
  })
})
