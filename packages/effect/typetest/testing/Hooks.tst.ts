import { Context, Effect, type Layer, pipe, type Scope } from "effect"
import { Test } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}

declare const layerA: Layer.Layer<A>

type ShapeA = { readonly a: number }

describe("Test hooks", () => {
  // U22
  it("types each hook as Hook<S, A> of its bodies' services without Scope and what before returns", () => {
    expect(Test.beforeEach(Effect.void)).type.toBe<Test.Hook<never, void>>()
    expect(Test.beforeEach(Effect.service(A))).type.toBe<Test.Hook<A, ShapeA>>()
    expect(
      Test.beforeEach(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A, void>>()

    expect(Test.afterEach(Effect.service(A))).type.toBe<Test.Hook<A, void>>()
    expect(
      Test.afterEach(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A, void>>()

    expect(Test.beforeAll(Effect.service(A))).type.toBe<Test.Hook<A, ShapeA>>()
    expect(
      Test.beforeAll(function*() {
        return yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A, ShapeA>>()

    expect(Test.afterAll(Effect.service(A))).type.toBe<Test.Hook<A, void>>()
    expect(
      Test.afterAll(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A, void>>()

    expect(Test.aroundEach(Effect.service(A), Effect.service(B))).type.toBe<Test.Hook<A | B, ShapeA>>()
    expect(
      Test.aroundEach(
        function*() {
          return (yield* Effect.service(A)).a
        },
        function*() {
          yield* Effect.service(B)
        }
      )
    ).type.toBe<Test.Hook<A | B, number>>()

    expect(
      Test.aroundAll(Effect.service(A), function*() {
        yield* Effect.service(B)
      })
    ).type.toBe<Test.Hook<A | B, ShapeA>>()

    expect(
      Test.beforeEach(Effect.acquireRelease(Effect.service(A), () => Effect.void))
    ).type.toBe<Test.Hook<A, ShapeA>>()
    expect(
      Test.beforeAll(function*() {
        yield* Effect.acquireRelease(Effect.service(A), () => Effect.void)
        yield* Effect.scope
      })
    ).type.toBe<Test.Hook<A, void>>()
    expect(
      Test.aroundAll(Effect.acquireRelease(Effect.service(A), () => Effect.void), Effect.scope)
    ).type.toBe<Test.Hook<A, ShapeA>>()
    expect(Test.beforeEach(Effect.scope)).type.toBe<Test.Hook<never, Scope.Scope>>()
    expect(Test.beforeEach(function*() {})).type.toBe<Test.Hook<never, void>>()
  })

  it("reads what before returns through value, or what yield* on the hook gives back in a block", () => {
    expect(Test.beforeAll(Effect.succeed(1)).value).type.toBe<Effect.Effect<number>>()
    expect(Test.beforeEach(Effect.service(A)).value).type.toBe<Effect.Effect<ShapeA>>()
    expect(Test.afterAll(Effect.succeed(1)).value).type.toBe<Effect.Effect<void>>()

    Test.suite("s")(function*() {
      const all = yield* Test.beforeAll(Effect.succeed(1))
      expect(all).type.toBe<Effect.Effect<number>>()

      const each = yield* Test.beforeEach(function*() {
        return "dir"
      })
      expect(each).type.toBe<Effect.Effect<string>>()

      const around = yield* Test.aroundEach(Effect.succeed(true), Effect.void)
      expect(around).type.toBe<Effect.Effect<boolean>>()

      // a hook whose value is void gives nothing back, so it is a statement
      const after = yield* Test.afterEach(Effect.void)
      expect(after).type.toBe<void>()
    })
  })

  it("extracts what a hook body succeeds with", () => {
    expect<Test.HookSuccess<Effect.Effect<number, string, A>>>().type.toBe<number>()
    expect<Test.HookSuccess<() => Generator<Effect.Effect<number>, string, never>>>().type.toBe<string>()
  })

  it("accepts a hook with a value as a child of a list, of a block and of a root", () => {
    const hook = Test.beforeAll(Effect.succeed(1))
    expect(hook).type.toBeAssignableTo<Test.Child>()
    expect(hook).type.toBeAssignableTo<Test.Hook>()

    expect(Test.suite("list")([hook, Test.test("t")(hook.value)])).type.toBe<Test.Spec<never, never>>()

    expect(
      Test.suite("block")(function*() {
        const value = yield* Test.beforeEach(Effect.service(A))
        yield* Test.test("t")(value)
      })
    ).type.toBe<Test.Spec<never, A>>()

    expect(
      Test.root(function*() {
        const value = yield* Test.beforeAll(Effect.succeed(1))
        yield* Test.test("t")(value)
      })
    ).type.toBe<Test.Root>()
    expect(Test.root([hook, Test.test("t")(hook.value)])).type.toBe<Test.Root>()
  })

  it("extracts the services of a hook with a value", () => {
    expect<Test.Hook.Services<Test.Hook<A, number>>>().type.toBe<A>()
    expect<Test.Hook.Services<ReturnType<typeof Test.beforeEach<Effect.Effect<string, never, B>>>>>().type.toBe<B>()
  })

  // U23
  it("propagates a hook's needs into S of its suite, from a list and from a block", () => {
    const listSuite = Test.suite("list")([
      Test.beforeEach(Effect.service(A)),
      Test.afterAll(Effect.service(B)),
      Test.test("t")(Effect.service(C))
    ])
    expect(listSuite).type.toBe<Test.Spec<C, A | B>>()

    const unlabeledList = Test.suite([
      Test.aroundEach(Effect.service(A), Effect.service(B)),
      Test.test("t")(Effect.void)
    ])
    expect(unlabeledList).type.toBe<Test.Spec<never, A | B>>()

    const blockSuite = Test.suite("block")(function*() {
      yield* Test.beforeEach(Effect.service(A))
      yield* Test.afterAll(Effect.service(B))
      yield* Test.test("t")(Effect.service(C))
    })
    expect(blockSuite).type.toBe<Test.Spec<C, A | B>>()

    const unlabeledBlock = Test.suite(function*() {
      yield* Test.aroundAll(Effect.service(A), Effect.service(B))
      yield* Test.test("t")(Effect.void)
    })
    expect(unlabeledBlock).type.toBe<Test.Spec<never, A | B>>()

    const nested = Test.suite("outer")([
      Test.suite("inner")([
        Test.beforeAll(Effect.service(A)),
        Test.test("t")(Effect.service(C))
      ])
    ])
    expect(nested).type.toBe<Test.Spec<C, A>>()
  })

  // U24
  it("lets a suite's shared layer cover its hooks, but never its layer", () => {
    const sharedList = Test.suite({ label: "s", shared: layerA })([
      Test.beforeAll(Effect.service(A)),
      Test.beforeEach(Effect.service(A)),
      Test.afterEach(Effect.service(A)),
      Test.afterAll(Effect.service(A)),
      Test.test("t")(Effect.void)
    ])
    expect(sharedList).type.toBe<Test.Spec<never, never>>()

    const sharedBlock = Test.suite({ label: "s", shared: layerA })(function*() {
      yield* Test.beforeEach(Effect.service(A))
      yield* Test.test("t")(Effect.void)
    })
    expect(sharedBlock).type.toBe<Test.Spec<never, never>>()

    const outerShared = Test.suite({ label: "outer", shared: layerA })([
      Test.suite("inner")([
        Test.beforeEach(Effect.service(A)),
        Test.test("t")(Effect.void)
      ])
    ])
    expect(outerShared).type.toBe<Test.Spec<never, never>>()

    const layerList = Test.suite({ label: "s", layer: layerA })([
      Test.beforeEach(Effect.service(A)),
      Test.test("t")(Effect.service(A))
    ])
    expect(layerList).type.toBe<Test.Spec<never, A>>()

    const layerBlock = Test.suite({ label: "s", layer: layerA })(function*() {
      yield* Test.beforeAll(Effect.service(A))
      yield* Test.test("t")(Effect.service(A))
    })
    expect(layerBlock).type.toBe<Test.Spec<never, A>>()

    const outerLayer = Test.suite({ label: "outer", layer: layerA })([
      Test.suite("inner")([
        Test.afterEach(Effect.service(A)),
        Test.test("t")(Effect.service(A))
      ])
    ])
    expect(outerLayer).type.toBe<Test.Spec<never, A>>()
  })

  // U25
  it("cannot be piped onto a spec and cannot be given to a test", () => {
    const spec = Test.test("t")(Effect.void)
    const suite = Test.suite("s")([spec])
    const hook = Test.beforeEach(Effect.void)

    expect(spec.pipe).type.not.toBeCallableWith(hook)
    expect(spec.pipe).type.not.toBeCallableWith(Test.beforeAll(Effect.void))
    expect(spec.pipe).type.not.toBeCallableWith(Test.aroundEach(Effect.void, Effect.void))
    expect(suite.pipe).type.not.toBeCallableWith(hook)
    expect(pipe).type.not.toBeCallableWith(spec, hook)

    expect<Test.TestOptions>().type.not.toHaveProperty("hooks")
    expect(Test.test).type.not.toBeCallableWith({ label: "t", hooks: [hook] })
    expect(Test.test("t")).type.not.toBeCallableWith(hook)
    expect(Test.test("t")).type.not.toBeCallableWith(function*() {
      yield* hook
    })
  })

  // U26
  it("covers a dynamic maker's needs with a shared layer above only, never with a layer", () => {
    const outerShared = Test.suite({ label: "s", shared: layerA })([
      Test.dynamic(Effect.map(Effect.service(A), () => Test.test("t")(Effect.void)))
    ])
    expect(outerShared).type.toBe<Test.Spec<never, never>>()

    const outerLayer = Test.suite({ label: "s", layer: layerA })([
      Test.dynamic(Effect.map(Effect.service(A), () => Test.test("t")(Effect.service(A))))
    ])
    expect(outerLayer).type.toBe<Test.Spec<never, A>>()

    const genOuterShared = Test.suite({ label: "s", shared: layerA })([
      Test.dynamic(function*() {
        yield* Effect.service(A)
        return Test.test("t")(Effect.void)
      })
    ])
    expect(genOuterShared).type.toBe<Test.Spec<never, never>>()

    const genOuterLayer = Test.suite({ label: "s", layer: layerA })([
      Test.dynamic(function*() {
        yield* Effect.service(A)
        return Test.test("t")(Effect.service(A))
      })
    ])
    expect(genOuterLayer).type.toBe<Test.Spec<never, A>>()
  })

  it("never covers a dynamic maker's needs with the layers of what it makes", () => {
    const madeShared = Test.dynamic(
      Effect.map(Effect.service(A), () => Test.suite({ label: "made", shared: layerA })([Test.test("t")(Effect.void)]))
    )
    expect(madeShared).type.toBe<Test.Spec<never, A>>()
  })
})
