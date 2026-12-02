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
  it("needs the services of the Effect or generator function and of the specs it makes", () => {
    expect(Test.dynamic("effect", A.useSync(() => [Test.test("b", B.useSync((b) => b.b))]))).type.toBe<
      Test.Spec<A | B>
    >()
    expect(Test.dynamic("generator", function*() {
      yield* A
      yield* Effect.addFinalizer(() => Effect.void)
      return [Test.test("c", C.useSync((c) => c.c)), Test.test("none", Effect.void)]
    })).type.toBe<Test.Spec<A | C>>()
    expect(Test.dynamic("nothing", Effect.succeed([Test.test("t", Effect.void)]))).type.toBe<Test.Spec<never>>()
  })

  it("rejects what does not make a list of specs", () => {
    expect(Test.dynamic).type.not.toBeCallableWith("d", Effect.succeed(1))
    expect(Test.dynamic).type.not.toBeCallableWith("d", [Test.test("t", Effect.void)])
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
  })

  it("takes only a list of specs", () => {
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      return [Test.test("a", Effect.void)]
    })
    expect(Test.suite).type.not.toBeCallableWith("s", Effect.succeed([Test.test("a", Effect.void)]))
    expect(Test.suite).type.not.toBeCallableWith("s", () => [Test.test("a", Effect.void)])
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
