import { Arbitrary, Context, Effect, Layer, Schema } from "effect"
import { Test, TestProperty } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}

describe("Test.test", () => {
  it("infers the services of every kind of body, without Scope", () => {
    expect(Test.test("effect")(A.useSync((a) => a.a))).type.toBe<Test.Spec<A>>()
    expect(
      Test.test("generator")(function*() {
        yield* A
        yield* Effect.addFinalizer(() => Effect.void)
      })
    ).type.toBe<Test.Spec<A>>()
    expect(Test.test("another Effect")(B.useSync((b) => b.b))).type.toBe<Test.Spec<B>>()
    expect(Test.test("nothing")(Effect.void)).type.toBe<Test.Spec<never>>()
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
    expect(Test.fn("plain")(() => {})).type.toBe<Test.Spec<never>>()
    expect(Test.fn("async")(async () => 1)).type.toBe<Test.Spec<never>>()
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
    expect(Test.dynamic("effect")(A.useSync(() => Test.test("b")(B.useSync((b) => b.b))))).type.toBe<
      Test.Spec<A | B>
    >()
    expect(
      Test.dynamic("generator")(function*() {
        yield* A
        yield* Effect.addFinalizer(() => Effect.void)
        return Test.suite(function*() {
          yield* Test.test("c")(C.useSync((c) => c.c))
          yield* Test.test("none")(Effect.void)
        })
      })
    ).type.toBe<Test.Spec<A | C>>()
    expect(Test.dynamic("nothing")(Effect.succeed(Test.test("t")(Effect.void)))).type.toBe<Test.Spec<never>>()
    expect(Test.dynamic("failing")(Effect.fail("no fixtures"))).type.toBe<Test.Spec<never>>()
  })

  it("takes the same without a label", () => {
    expect(Test.dynamic(A.useSync(() => Test.test("b")(B.useSync((b) => b.b))))).type.toBe<Test.Spec<A | B>>()
    expect(Test.dynamic(function*() {
      yield* A
      return Test.suite([Test.test("c")(C.useSync((c) => c.c))])
    })).type.toBe<Test.Spec<A | C>>()
  })

  it("needs the services of every spec of an iterable it makes", () => {
    expect(Test.dynamic("array")(Effect.succeed([Test.test("a")(Effect.service(A)), Test.test("b")(Effect.void)])))
      .type.toBe<Test.Spec<A>>()
    expect(Test.dynamic("set")(Effect.succeed(new Set([Test.test("b")(Effect.service(B))])))).type.toBe<
      Test.Spec<B>
    >()
    expect(
      Test.dynamic("generator")(function*() {
        const names = yield* Effect.succeed(["x", "y"])
        return names.map((name) => Test.test(name)(Effect.service(C)))
      })
    ).type.toBe<Test.Spec<C>>()
  })

  it("rejects what does not make a spec or specs", () => {
    expect(Test.dynamic).type.not.toBeCallableWith("d", Effect.succeed(1))
    expect(Test.dynamic).type.not.toBeCallableWith("d", Effect.succeed([1]))
    expect(Test.dynamic).type.not.toBeCallableWith("d", Effect.succeed("specs"))
    expect(Test.dynamic).type.not.toBeCallableWith("d", Test.test("t")(Effect.void))
    expect(Test.dynamic).type.not.toBeCallableWith(function*() {
      yield* Test.test("t")(Effect.void)
      return Test.test("u")(Effect.void)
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
    expect(Test.prop("p")([Schema.Int], ([n]) => n > 0)).type.toBe<Test.Spec<never>>()
    expect(
      Test.prop("p")({ n: Schema.Int }, function*({ n }) {
        yield* B
        return n > 0
      })
    ).type.toBe<Test.Spec<B>>()
  })

  it("rejects a property returning something other than a boolean or nothing", () => {
    expect(TestProperty.check).type.not.toBeCallableWith([Schema.Int], () => 1)
  })
})

describe("Test.suite", () => {
  it("needs the services of all its children", () => {
    expect(Test.suite("s")([Test.test("a")(Effect.service(A)), Test.test("b")(Effect.service(B))])).type.toBe<
      Test.Spec<A | B>
    >()
  })

  it("takes a list of specs or a block, nothing else", () => {
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      return [Test.test("a")(Effect.void)]
    })
    expect(Test.suite).type.not.toBeCallableWith("s", Effect.succeed([Test.test("a")(Effect.void)]))
    expect(Test.suite).type.not.toBeCallableWith("s", () => [Test.test("a")(Effect.void)])
  })
})

describe("Test.suite with a block", () => {
  it("needs the services of the specs it yields", () => {
    expect(
      Test.suite("s")(function*() {
        yield* Test.test("a")(Effect.service(A))
        for (const n of [1, 2]) yield* Test.test(`b ${n}`)(B.useSync((b) => b.b + n))
        yield* Test.suite("nested")(function*() {
          yield* Test.test("c")(Effect.service(C))
        })
      })
    ).type.toBe<Test.Spec<A | B | C>>()
    expect(
      Test.suite("s")(function*() {
        yield* Test.test("a")(Effect.void)
        yield* Test.prop("p")([Schema.Int], ([n]) => n === n)
        yield* Test.suite("list")([Test.test("b")(Effect.void)])
      })
    ).type.toBe<Test.Spec<never>>()
    expect(Test.suite("empty")(function*() {})).type.toBe<Test.Spec<never>>()
  })

  it("takes aspects piped on the suite and on the specs it yields", () => {
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(
      Test.suite("s")(function*() {
        yield* Test.test("a")(Effect.service(A)).pipe(Test.beforeEach(Effect.service(C)))
      })
    ).type.toBe<Test.Spec<A | C>>()
    expect(
      Test.suite("s")(function*() {
        yield* Test.test("a")(Effect.service(A))
      }).pipe(Test.timeout("1 second"), Test.provide(layer))
    ).type.toBe<Test.Spec<B>>()
  })

  it("rejects a block that yields an Effect or returns specs", () => {
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      yield* Effect.void
    })
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      yield* Test.test("a")(Effect.void)
      yield* Effect.service(A)
    })
    expect(Test.suite).type.not.toBeCallableWith("s", function*() {
      yield* Test.test("a")(Effect.void)
      return [Test.test("b")(Effect.void)]
    })
  })

  it("takes the same without a label", () => {
    expect(Test.suite([Test.test("a")(Effect.service(A))])).type.toBe<Test.Spec<A>>()
    expect(Test.suite(function*() {
      yield* Test.test("a")(Effect.service(A))
    })).type.toBe<Test.Spec<A>>()
    expect(Test.suite).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
  })

  it("keeps the services of the list form", () => {
    expect(Test.suite("s")([Test.test("a")(Effect.service(A))])).type.toBe<Test.Spec<A>>()
    expect(Test.suite("empty")([])).type.toBe<Test.Spec<never>>()
  })
})

describe("aspects", () => {
  it("keep the services of the spec", () => {
    const spec = Test.test("a")(Effect.service(A))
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
    expect(Test.test("a")(Effect.service(A)).pipe(Test.aroundEach(Effect.service(B), Effect.void))).type.toBe<
      Test.Spec<A | B>
    >()
    expect(Test.test("a")(Effect.service(A)).pipe(Test.verify(Effect.service(C)))).type.toBe<Test.Spec<A | C>>()
  })
})

describe("layers", () => {
  it("provide replaces what the layer provides with what it needs", () => {
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    const spec = Test.suite("s")([Test.test("a")(Effect.service(A)), Test.test("c")(Effect.service(C))])
    expect(spec.pipe(Test.provide(layer))).type.toBe<Test.Spec<B | C>>()
    expect(Test.provide(layer)(spec)).type.toBe<Test.Spec<B | C>>()
  })
})

describe("Test.register", () => {
  it("takes specs that need no services, and makes the specs of a file", () => {
    expect(Test.register(function*() {
      yield* Test.test("a")(Effect.void)
      yield* Test.suite("s")([Test.test("b")(Effect.service(A))]).pipe(Test.provide(Layer.succeed(A, { a: 1 })))
    })).type.toBe<Test.Registered>()
  })

  it("rejects a spec that still needs a service, and a yielded Effect", () => {
    expect(Test.register).type.not.toBeCallableWith(function*() {
      yield* Test.test("a")(Effect.service(A))
    })
    expect(Test.register).type.not.toBeCallableWith(function*() {
      yield* Effect.void
    })
  })

  it("accepts a property test inside a list", () => {
    expect(Test.suite("s")([Test.prop("p")([Schema.Int], ([n]) => n === n)])).type.toBe<Test.Spec<never>>()
  })
})

describe("declaring with a label or options", () => {
  it("takes a label or options first, then the body", () => {
    expect(Test.test("a")(Effect.service(A))).type.toBe<Test.Spec<A>>()
    expect(Test.test({ label: "a", timeout: "1 second", retries: 2, tags: ["db"] })(Effect.service(A))).type.toBe<
      Test.Spec<A>
    >()
    expect(Test.suite({ label: "s", concurrency: 4 })([Test.test("a")(Effect.service(A))])).type.toBe<Test.Spec<A>>()
    expect(Test.prop({ label: "p", runs: 50 })([Schema.Int], ([n]) => n === n)).type.toBe<Test.Spec<never>>()
    expect(Test.dynamic("d")(Effect.succeed([Test.test("a")(Effect.service(A))]))).type.toBe<Test.Spec<A>>()
  })

  it("requires a label for a test", () => {
    expect(Test.test).type.not.toBeCallableWith({ timeout: "1 second" })
  })

  it("rejects a test whose body is missing", () => {
    Test.suite("s")(function*() {
      // @ts-expect-error must have a '[Symbol.iterator]()' method that returns an iterator
      yield* Test.test("a")
    })
  })
})

describe("items: settings, tags and hooks", () => {
  it("pipe onto a spec, adding only what they need", () => {
    const t = Test.test("t")(Effect.service(A))
    expect(t.pipe(Test.timeout("1 second"), Test.retries(2), Test.tag("db"), Test.live)).type.toBe<Test.Spec<A>>()
    expect(t.pipe(Test.beforeEach(Effect.service(B)), Test.verify(Effect.service(C)))).type.toBe<Test.Spec<A | B | C>>()
  })

  it("are yielded in a block, adding what they need to the suite", () => {
    expect(
      Test.suite("s")(function*() {
        yield* Test.beforeEach(Effect.service(B))
        yield* Test.timeout("5 seconds")
        yield* Test.tag("db")
        yield* Test.test("a")(Effect.service(A))
      })
    ).type.toBe<Test.Spec<A | B>>()
  })

  it("a hook piped before provide is covered by it", () => {
    const layerA = Layer.succeed(A, { a: 1 })
    expect(Test.test("t")(Effect.void).pipe(Test.beforeEach(Effect.service(A)), Test.provide(layerA))).type.toBe<
      Test.Spec<never>
    >()
  })

  it("provide is piped, not yielded", () => {
    Test.suite("s")(function*() {
      // @ts-expect-error must have a '[Symbol.iterator]()' method that returns an iterator
      yield* Test.provide(Layer.succeed(A, { a: 1 }))
    })
  })

  it("register rejects a hook that still needs a service", () => {
    expect(Test.register).type.not.toBeCallableWith(function*() {
      yield* Test.beforeEach(Effect.service(A))
      yield* Test.test("a")(Effect.void)
    })
  })
})
