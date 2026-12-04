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
  it("needs the services of the spec it makes, and once those of the Effect or generator function", () => {
    expect(Test.dynamic("effect")(A.useSync(() => Test.test("b")(B.useSync((b) => b.b))))).type.toBe<
      Test.Spec<B, A>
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
    ).type.toBe<Test.Spec<C, A>>()
    expect(Test.dynamic("nothing")(Effect.succeed(Test.test("t")(Effect.void)))).type.toBe<Test.Spec<never>>()
    expect(Test.dynamic("failing")(Effect.fail("no fixtures"))).type.toBe<Test.Spec<never>>()
  })

  it("takes the same without a label", () => {
    expect(Test.dynamic(A.useSync(() => Test.test("b")(B.useSync((b) => b.b))))).type.toBe<Test.Spec<B, A>>()
    expect(Test.dynamic(function*() {
      yield* A
      return Test.suite([Test.test("c")(C.useSync((c) => c.c))])
    })).type.toBe<Test.Spec<C, A>>()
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

  it("takes hooks among its specs, and needs what they need", () => {
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(
      Test.suite("s")(function*() {
        yield* Test.beforeEach(Effect.service(C))
        yield* Test.test("a")(Effect.service(A))
      })
    ).type.toBe<Test.Spec<A, C>>()
    expect(
      Test.suite({ label: "s", timeout: "1 second", layer })(function*() {
        yield* Test.test("a")(Effect.service(A))
      })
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

describe("options", () => {
  it("keep the services of the spec", () => {
    expect(
      Test.test({
        label: "a",
        timeout: "1 second",
        retries: 2,
        repeats: 3,
        failing: true,
        ignore: Effect.succeed(false),
        tags: ["slow"],
        seed: 1
      })(Effect.service(A))
    ).type.toBe<Test.Spec<A>>()
  })

  it("a layer removes what it provides from what the spec needs, and adds what it needs", () => {
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(
      Test.suite({ label: "s", layer })([Test.test("a")(Effect.service(A)), Test.test("c")(Effect.service(C))])
    ).type.toBe<Test.Spec<B | C>>()
    expect(Test.test({ label: "a", layer })(Effect.service(A))).type.toBe<Test.Spec<B>>()
    expect(Test.dynamic({ label: "d", layer })(Effect.succeed([Test.test("a")(Effect.service(A))]))).type.toBe<
      Test.Spec<B>
    >()
    expect(
      Test.prop({ label: "p", layer })([Schema.Int], function*() {
        yield* A
      })
    ).type.toBe<Test.Spec<B>>()
  })

  it("a suite's layer provides for its tests only: not for hooks, dynamic suites or shared layers", () => {
    const layer = Layer.succeed(A, { a: 1 })
    expect(Test.suite({ label: "s", layer })([Test.beforeEach(Effect.service(A))])).type.toBe<
      Test.Spec<never, A>
    >()
    expect(Test.suite({ label: "s", layer })([Test.beforeAll(Effect.service(A))])).type.toBe<
      Test.Spec<never, A>
    >()
    expect(Test.suite({ label: "s", layer })([Test.suite("inner")([Test.afterEach(Effect.service(A))])])).type
      .toBe<Test.Spec<never, A>>()
    expect(Test.dynamic({ label: "d", layer })(Effect.as(Effect.service(A), []))).type.toBe<Test.Spec<never, A>>()
    expect(
      Test.suite({ label: "s", layer })([
        Test.suite({ label: "inner", shared: Layer.effect(B, A.useSync(({ a }) => ({ b: a }))) })([
          Test.test("t")(Effect.service(B))
        ])
      ])
    ).type.toBe<Test.Spec<never, A>>()
  })

  it("a suite's shared layer provides for everything beneath, its own layer included", () => {
    const shared = Layer.succeed(A, { a: 1 })
    expect(
      Test.suite({ label: "s", shared })([
        Test.aroundAll(Effect.service(A), Effect.void),
        Test.aroundEach(Effect.service(A), Effect.void),
        Test.test("t")(Effect.service(A)),
        Test.suite({ label: "inner", shared: Layer.effect(B, A.useSync(({ a }) => ({ b: a }))) })([
          Test.test("u")(Effect.service(B))
        ])
      ])
    ).type.toBe<Test.Spec<never>>()
    expect(Test.dynamic({ label: "d", shared })(Effect.as(Effect.service(A), []))).type.toBe<Test.Spec<never>>()
    expect(
      Test.suite({ label: "s", shared, layer: Layer.effect(B, A.useSync(({ a }) => ({ b: a }))) })([
        Test.test("t")(Effect.service(B))
      ])
    ).type.toBe<Test.Spec<never>>()
  })

  it("a shared layer adds what it needs to what is needed once, and in every run when a layer needs it", () => {
    const shared = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(Test.suite({ label: "s", shared })([Test.test("t")(Effect.service(A))])).type.toBe<
      Test.Spec<never, B>
    >()
    expect(Test.suite({ label: "s", layer: shared })([Test.test("t")(Effect.service(A))])).type.toBe<
      Test.Spec<B, never>
    >()
  })

  it("a test has no shared layer", () => {
    expect(Test.test).type.not.toBeCallableWith({ label: "a", shared: Layer.succeed(A, { a: 1 }) })
    expect(Test.prop).type.not.toBeCallableWith({ label: "a", shared: Layer.succeed(A, { a: 1 }) })
  })

  it("a test's layer provides for the test only, not for the hooks of its suite", () => {
    const layer = Layer.succeed(A, { a: 1 })
    expect(
      Test.suite("s")([Test.beforeEach(Effect.service(A)), Test.test({ label: "a", layer })(Effect.service(A))])
    ).type.toBe<Test.Spec<never, A>>()
  })

  it("a test's layer can need what the layer of a suite above it provides", () => {
    const outer = Layer.succeed(B, { b: 1 })
    const inner = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(
      Test.suite({ label: "s", layer: outer })([Test.test({ label: "a", layer: inner })(Effect.service(A))])
    ).type.toBe<Test.Spec<never>>()
  })

  it("the root's layer provides for the tests of the whole file", () => {
    expect(
      Test.root({ layer: Layer.succeed(A, { a: 1 }) })(function*() {
        yield* Test.test("a")(Effect.service(A))
        yield* Test.suite("s")([Test.test("b")(Effect.service(A))])
      })
    ).type.toBe<Test.Root>()
    expect(Test.root({ layer: Layer.succeed(A, { a: 1 }) })).type.not.toBeCallableWith(function*() {
      yield* Test.beforeEach(Effect.service(A))
      yield* Test.test("a")(Effect.service(A))
    })
    expect(Test.root({ layer: Layer.succeed(A, { a: 1 }) })).type.not.toBeCallableWith(function*() {
      yield* Test.test("b")(Effect.service(B))
    })
    expect(Test.root).type.not.toBeCallableWith({ layer: Layer.effect(A, B.useSync((b) => ({ a: b.b }))) })
  })

  it("the root's shared layer provides for the whole file, and for the root's layer", () => {
    const shared = Layer.succeed(B, { b: 1 })
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(
      Test.root({ shared, layer })(function*() {
        yield* Test.beforeAll(Effect.service(B))
        yield* Test.beforeEach(Effect.service(B))
        yield* Test.test("a")(Effect.service(A))
        yield* Test.dynamic("d")(Effect.as(Effect.service(B), [Test.test("b")(Effect.service(A))]))
      })
    ).type.toBe<Test.Root>()
    expect(Test.root({ shared, layer })([Test.beforeAll(Effect.service(B)), Test.test("a")(Effect.service(A))])).type
      .toBe<Test.Root>()
    expect(Test.root).type.not.toBeCallableWith({ shared: layer })
  })

  it("the root rejects what a suite runs itself and needs a service only its layer provides", () => {
    const shared = Layer.succeed(B, { b: 1 })
    const layer = Layer.effect(A, B.useSync((b) => ({ a: b.b })))
    expect(Test.root({ shared, layer })).type.not.toBeCallableWith(function*() {
      yield* Test.beforeAll(Effect.service(A))
      yield* Test.test("a")(Effect.service(A))
    })
    expect(Test.root({ shared, layer })).type.not.toBeCallableWith(function*() {
      yield* Test.afterEach(Effect.service(A))
      yield* Test.test("a")(Effect.service(A))
    })
    expect(Test.root({ shared, layer })).type.not.toBeCallableWith([
      Test.dynamic("d")(Effect.as(Effect.service(A), []))
    ])
    expect(Test.root({ layer: Layer.succeed(A, { a: 1 }) })).type.not.toBeCallableWith([
      Test.suite({ label: "s", shared: Layer.effect(B, A.useSync(({ a }) => ({ b: a }))) })([
        Test.test("t")(Effect.service(B))
      ])
    ])
  })

  it("an ignore Effect needs no services", () => {
    expect(Test.test).type.not.toBeCallableWith({ label: "a", ignore: Effect.service(A) })
  })
})

describe("Test.root", () => {
  it("takes specs that need no services, in a block or a list, and makes the root of a file", () => {
    expect(Test.root(function*() {
      yield* Test.test("a")(Effect.void)
      yield* Test.suite({ label: "s", layer: Layer.succeed(A, { a: 1 }) })([Test.test("b")(Effect.service(A))])
    })).type.toBe<Test.Root>()
    expect(Test.root([Test.test("a")(Effect.void)])).type.toBe<Test.Root>()
    expect(Test.root("file")([Test.test("a")(Effect.void)])).type.toBe<Test.Root>()
    expect(Test.root({ label: "file", layer: Layer.succeed(A, { a: 1 }) })([Test.test("a")(Effect.service(A))])).type
      .toBe<Test.Root>()
    expect(Test.root).type.not.toBeCallableWith([Test.test("a")(Effect.service(A))])
  })

  it("rejects a spec that still needs a service, and a yielded Effect", () => {
    expect(Test.root).type.not.toBeCallableWith(function*() {
      yield* Test.test("a")(Effect.service(A))
    })
    expect(Test.root).type.not.toBeCallableWith(function*() {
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

describe("hooks", () => {
  it("go in the list of a suite, adding what they need", () => {
    const t = Test.test("t")(Effect.service(A))
    expect(Test.suite([Test.beforeEach(Effect.service(B)), t, Test.afterEach(Effect.service(C))])).type.toBe<
      Test.Spec<A, B | C>
    >()
    expect(Test.suite([t, Test.aroundAll(Effect.service(B), Effect.void)])).type.toBe<Test.Spec<A, B>>()
  })

  it("do not pipe onto a spec", () => {
    const t = Test.test("t")(Effect.void)
    // @ts-expect-error is not assignable to parameter of type
    t.pipe(Test.beforeEach(Effect.void))
  })

  it("take a generator function as a test body does, inferring what it needs", () => {
    expect(Test.beforeEach(function*() {
      yield* A
      yield* Effect.addFinalizer(() => Effect.void)
    })).type.toBe<Test.Hook<A>>()
    expect(Test.aroundAll(function*() {
      yield* B
    }, Effect.service(C))).type.toBe<Test.Hook<B | C>>()
    expect(Test.afterEach(function*() {})).type.toBe<Test.Hook<never>>()
  })

  it("are yielded in a block, and the suite's shared layer covers them", () => {
    expect(
      Test.suite({ label: "s", shared: Layer.succeed(B, { b: 1 }) })(function*() {
        yield* Test.beforeEach(Effect.service(B))
        yield* Test.beforeAll(Effect.service(C))
        yield* Test.test("a")(Effect.service(A))
      })
    ).type.toBe<Test.Spec<A, C>>()
  })

  it("the shared layer of a suite's options covers the hooks of its list, its layer does not", () => {
    const layerA = Layer.succeed(A, { a: 1 })
    expect(
      Test.suite({ label: "s", shared: layerA })([Test.beforeEach(Effect.service(A)), Test.test("t")(Effect.void)])
    ).type.toBe<Test.Spec<never>>()
    expect(
      Test.suite({ label: "s", layer: layerA })([Test.beforeEach(Effect.service(A)), Test.test("t")(Effect.void)])
    ).type.toBe<Test.Spec<never, A>>()
  })

  it("the root rejects a hook that still needs a service", () => {
    expect(Test.root).type.not.toBeCallableWith(function*() {
      yield* Test.beforeEach(Effect.service(A))
      yield* Test.test("a")(Effect.void)
    })
  })
})
