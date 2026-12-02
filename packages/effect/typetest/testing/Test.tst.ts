import { Arbitrary, Context, Effect, Layer, Schema } from "effect"
import { Test, TestProperty } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}

describe("Test.test", () => {
  it("infers the services of every kind of body, without Scope", () => {
    expect(Test.test("effect", A.useSync((a) => a.a))).type.toBe<Test.Spec<A>>()
    expect(Test.test("generator", function*() {
      yield* A
      yield* Effect.addFinalizer(() => Effect.void)
    })).type.toBe<Test.Spec<A>>()
    expect(Test.test("another Effect", B.useSync((b) => b.b))).type.toBe<Test.Spec<B>>()
    expect(Test.test("nothing", Effect.void)).type.toBe<Test.Spec<never>>()
  })

  it("rejects a body that is neither an Effect nor a generator function", () => {
    expect(Test.test).type.not.toBeCallableWith("t", 1)
    expect(Test.test).type.not.toBeCallableWith("t", () => {})
    expect(Test.test).type.not.toBeCallableWith("t", async () => {})
    expect(Test.test).type.not.toBeCallableWith("t", () => Effect.void)
  })
})

describe("Test.fn", () => {
  it("creates a test from a plain or async function, needing nothing", () => {
    expect(Test.fn("plain", () => {})).type.toBe<Test.Spec<never>>()
    expect(Test.fn("async", async () => 1)).type.toBe<Test.Spec<never>>()
  })

  it("rejects a function returning an Effect, and a generator function", () => {
    expect(Test.fn).type.not.toBeCallableWith("t", () => Effect.void)
    expect(Test.fn).type.not.toBeCallableWith("t", function*() {
      yield* Effect.void
    })
  })
})

describe("Test.dynamic", () => {
  it("needs the services of the Effect or generator function and of the spec it makes", () => {
    expect(Test.dynamic("effect", A.useSync(() => Test.test("b", B.useSync((b) => b.b))))).type.toBe<
      Test.Spec<A | B>
    >()
    expect(Test.dynamic("generator", function*() {
      yield* A
      yield* Effect.addFinalizer(() => Effect.void)
      return yield* Test.suite(function*() {
        yield* Test.test("c", C.useSync((c) => c.c))
        yield* Test.test("none", Effect.void)
      })
    })).type.toBe<Test.Spec<A | C>>()
    expect(Test.dynamic("nothing", Effect.succeed(Test.test("t", Effect.void)))).type.toBe<Test.Spec<never>>()
    expect(Test.dynamic("failing", Effect.fail("no fixtures"))).type.toBe<Test.Spec<never>>()
  })

  it("takes the same without a label", () => {
    expect(Test.dynamic(A.useSync(() => Test.test("b", B.useSync((b) => b.b))))).type.toBe<Test.Spec<A | B>>()
    expect(Test.dynamic(function*() {
      yield* A
      return Test.suite([Test.test("c", C.useSync((c) => c.c))])
    })).type.toBe<Test.Spec<A | C>>()
  })

  it("rejects what does not make a spec", () => {
    expect(Test.dynamic).type.not.toBeCallableWith("d", Effect.succeed(1))
    expect(Test.dynamic).type.not.toBeCallableWith("d", Effect.succeed([Test.test("t", Effect.void)]))
    expect(Test.dynamic).type.not.toBeCallableWith("d", Test.test("t", Effect.void))
    expect(Test.dynamic).type.not.toBeCallableWith(function*() {
      yield* Test.test("t", Effect.void)
      return Test.test("u", Effect.void)
    })
  })
})

describe("TestProperty.check and Test.prop", () => {
  it("draws values of the shape of the arbitraries", () => {
    TestProperty.check([Schema.Int, Arbitrary.schema(Schema.String)], (values) => {
      expect(values).type.toBe<[number, string]>()
    })
    TestProperty.check({ n: Schema.Int, s: Arbitrary.schema(Schema.String) }, (values) => {
      expect(values).type.toBe<{ n: number; s: string }>()
    })
  })

  it("infers the services of an Effect or generator function property", () => {
    expect(TestProperty.check([Schema.Int], ([n]) => A.useSync((a) => a.a === n))).type.toBe<
      Effect.Effect<void, TestProperty.CheckError, A>
    >()
    expect(TestProperty.check([Schema.Int], function*([n]) {
      const a = yield* A
      return a.a === n
    })).type.toBe<Effect.Effect<void, TestProperty.CheckError, A>>()
    expect(Test.prop("p", [Schema.Int], ([n]) => n > 0)).type.toBe<Test.Spec<never>>()
    expect(Test.prop("p", { n: Schema.Int }, function*({ n }) {
      yield* B
      return n > 0
    })).type.toBe<Test.Spec<B>>()
  })

  it("rejects a property returning something other than a boolean or nothing", () => {
    expect(TestProperty.check).type.not.toBeCallableWith([Schema.Int], () => 1)
  })
})

describe("Test.suite", () => {
  it("needs the services of all its children", () => {
    expect(Test.suite("s", [Test.test("a", Effect.service(A)), Test.test("b", Effect.service(B))])).type.toBe<
      Test.Spec<A | B>
    >()
    expect(Test.suite("empty", [])).type.toBe<Test.Spec<never>>()
    expect(Test.suite([Test.test("a", Effect.service(A))])).type.toBe<Test.Spec<A>>()
  })

  it("takes a list of specs or a block, nothing else", () => {
    expect(Test.suite).type.not.toBeCallableWith("s", Effect.succeed([Test.test("a", Effect.void)]))
    expect(Test.suite).type.not.toBeCallableWith("s", () => [Test.test("a", Effect.void)])
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      return [Test.test("a", Effect.void)]
    })
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      yield 1
    })
  })
})

describe("Test.suite with a block", () => {
  it("is an Effect that builds a spec of the services of the specs it yields", () => {
    expect(Test.suite("s", function*() {
      yield* Test.test("a", Effect.service(A))
      for (const n of [1, 2]) yield* Test.test(`b ${n}`, B.useSync((b) => b.b + n))
      yield* Test.suite("list", [Test.test("p", Effect.void)])
      yield* Test.suite("nested", function*() {
        yield* Test.test("c", Effect.service(C))
      })
    })).type.toBe<Effect.Effect<Test.Spec<A | B | C>>>()
    expect(Test.suite(function*() {})).type.toBe<Effect.Effect<Test.Spec<never>>>()
  })

  it("keeps what building needs apart from what its tests need", () => {
    const built = Test.suite("s", function*() {
      const a = yield* A
      yield* Test.test(`uses ${a.a}`, Effect.service(B))
      yield* Effect.fail("cannot load" as const)
    })
    expect(built).type.toBe<Effect.Effect<Test.Spec<B>, "cannot load", A>>()
    expect(built.pipe(Effect.provide(Layer.succeed(A, { a: 1 })))).type.toBe<
      Effect.Effect<Test.Spec<B>, "cannot load">
    >()
    expect(built.pipe(Test.provide(Layer.succeed(B, { b: 1 })))).type.toBe<
      Effect.Effect<Test.Spec<never>, "cannot load", A>
    >()
  })

  it("gives the block back what it yields", () => {
    Test.suite("s", function*() {
      const spec = yield* Test.test("a", Effect.service(A))
      expect(spec).type.toBe<Test.Spec<A>>()
      const nested = yield* Test.suite("n", function*() {
        yield* Test.test("b", Effect.service(B))
      })
      expect(nested).type.toBe<Test.Spec<B>>()
      const value = yield* Effect.succeed(1)
      expect(value).type.toBe<number>()
    })
  })

  it("takes aspects on the Effect, which apply to the spec it builds", () => {
    const built = Test.suite("s", function*() {
      yield* Test.test("a", Effect.service(A))
    })
    expect(built.pipe(Test.timeout("1 second"), Test.beforeEach(Effect.service(C)))).type.toBe<
      Effect.Effect<Test.Spec<A | C>>
    >()
    expect(Test.timeout("1 second")(Test.test("a", Effect.service(A)))).type.toBe<Test.Spec<A>>()
  })
})

describe("aspects", () => {
  it("keep the services of the spec", () => {
    const spec = Test.test("a", Effect.service(A))
    expect(
      spec.pipe(
        Test.timeout("1 second"),
        Test.retries(2),
        Test.repeats(3),
        Test.failing(),
        Test.ignore,
        Test.tag("slow"),
        Test.concurrent(4),
        Test.sequential
      )
    ).type.toBe<Test.Spec<A>>()
  })

  it("add the services they need themselves", () => {
    expect(Test.test("a", Effect.service(A)).pipe(Test.aroundEach(Effect.service(B), Effect.void))).type.toBe<
      Test.Spec<A | B>
    >()
    expect(Test.test("a", Effect.service(A)).pipe(Test.beforeAll(Effect.service(C)))).type.toBe<Test.Spec<A | C>>()
  })
})

describe("layers", () => {
  it("provide and provideShared replace what the layer provides with what it needs", () => {
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    const spec = Test.suite("s", [Test.test("a", Effect.service(A)), Test.test("c", Effect.service(C))])
    expect(spec.pipe(Test.provide(layer))).type.toBe<Test.Spec<B | C>>()
    expect(spec.pipe(Test.provideShared(layer))).type.toBe<Test.Spec<B | C>>()
    expect(Test.provide(spec, layer)).type.toBe<Test.Spec<B | C>>()
  })
})

describe("Test.register", () => {
  it("takes specs and suites that need no services, and makes the specs of a file", () => {
    expect(Test.register(function*() {
      yield* Test.test("a", Effect.void)
      yield* Test.suite("s", [Test.test("b", Effect.service(A))]).pipe(Test.provide(Layer.succeed(A, { a: 1 })))
      yield* Test.suite("built", function*() {
        const a = yield* A
        yield* Test.test(`c ${a.a}`, Effect.service(B))
      }).pipe(Effect.provide(Layer.succeed(A, { a: 1 })), Test.provide(Layer.succeed(B, { b: 1 })))
    })).type.toBe<Test.Registered>()
  })

  it("rejects what still needs a service, to build or to run", () => {
    expect(Test.register).type.not.toBeCallableWith(function*() {
      yield* Test.test("a", Effect.service(A))
    })
    expect(Test.register).type.not.toBeCallableWith(function*() {
      yield* Test.suite("s", function*() {
        yield* Test.test("a", Effect.service(A))
      })
    })
    expect(Test.register).type.not.toBeCallableWith(function*() {
      yield* A
    })
  })

  it("accepts a property test inside a list", () => {
    expect(Test.suite("s", [Test.prop("p", [Schema.Int], ([n]) => n === n)])).type.toBe<Test.Spec<never>>()
  })
})
