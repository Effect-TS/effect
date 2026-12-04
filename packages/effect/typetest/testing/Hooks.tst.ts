import { Context, Effect, type Layer, pipe } from "effect"
import { Test } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}

declare const layerA: Layer.Layer<A>

describe("Test hooks", () => {
  // U22
  it("types each hook as Hook<S> of its bodies' services without Scope, for Effects and generators", () => {
    expect(Test.beforeEach(Effect.void)).type.toBe<Test.Hook<never>>()
    expect(Test.beforeEach(Effect.service(A))).type.toBe<Test.Hook<A>>()
    expect(
      Test.beforeEach(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A>>()

    expect(Test.afterEach(Effect.service(A))).type.toBe<Test.Hook<A>>()
    expect(
      Test.afterEach(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A>>()

    expect(Test.beforeAll(Effect.service(A))).type.toBe<Test.Hook<A>>()
    expect(
      Test.beforeAll(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A>>()

    expect(Test.afterAll(Effect.service(A))).type.toBe<Test.Hook<A>>()
    expect(
      Test.afterAll(function*() {
        yield* Effect.service(A)
      })
    ).type.toBe<Test.Hook<A>>()

    expect(Test.aroundEach(Effect.service(A), Effect.service(B))).type.toBe<Test.Hook<A | B>>()
    expect(
      Test.aroundEach(
        function*() {
          yield* Effect.service(A)
        },
        function*() {
          yield* Effect.service(B)
        }
      )
    ).type.toBe<Test.Hook<A | B>>()

    expect(
      Test.aroundAll(Effect.service(A), function*() {
        yield* Effect.service(B)
      })
    ).type.toBe<Test.Hook<A | B>>()

    expect(
      Test.beforeEach(Effect.acquireRelease(Effect.service(A), () => Effect.void))
    ).type.toBe<Test.Hook<A>>()
    expect(
      Test.beforeAll(function*() {
        yield* Effect.acquireRelease(Effect.service(A), () => Effect.void)
        yield* Effect.scope
      })
    ).type.toBe<Test.Hook<A>>()
    expect(
      Test.aroundAll(Effect.acquireRelease(Effect.service(A), () => Effect.void), Effect.scope)
    ).type.toBe<Test.Hook<A>>()
    expect(Test.beforeEach(Effect.scope)).type.toBe<Test.Hook<never>>()
    expect(Test.beforeEach(function*() {})).type.toBe<Test.Hook<never>>()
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
  it("covers a dynamic maker's needs with shared only, never with layer", () => {
    const ownShared = Test.dynamic({ label: "d", shared: layerA })(
      Effect.map(Effect.service(A), () => Test.test("t")(Effect.void))
    )
    expect(ownShared).type.toBe<Test.Spec<never, never>>()

    const ownLayer = Test.dynamic({ label: "d", layer: layerA })(
      Effect.map(Effect.service(A), () => Test.test("t")(Effect.service(A)))
    )
    expect(ownLayer).type.toBe<Test.Spec<never, A>>()

    const outerShared = Test.suite({ label: "s", shared: layerA })([
      Test.dynamic("d")(Effect.map(Effect.service(A), () => Test.test("t")(Effect.void)))
    ])
    expect(outerShared).type.toBe<Test.Spec<never, never>>()

    const outerLayer = Test.suite({ label: "s", layer: layerA })([
      Test.dynamic("d")(Effect.map(Effect.service(A), () => Test.test("t")(Effect.service(A))))
    ])
    expect(outerLayer).type.toBe<Test.Spec<never, A>>()

    const genOwnShared = Test.dynamic({ label: "d", shared: layerA })(function*() {
      yield* Effect.service(A)
      return Test.test("t")(Effect.void)
    })
    expect(genOwnShared).type.toBe<Test.Spec<never, never>>()

    const genOwnLayer = Test.dynamic({ label: "d", layer: layerA })(function*() {
      yield* Effect.service(A)
      return Test.test("t")(Effect.service(A))
    })
    expect(genOwnLayer).type.toBe<Test.Spec<never, A>>()
  })
})
