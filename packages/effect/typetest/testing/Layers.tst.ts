import { Context, Effect, type Layer, Schema } from "effect"
import { Test, TestProperty, TestServices } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}
class D extends Context.Service<D, { readonly d: number }>()("D") {}
class E extends Context.Service<E, { readonly e: number }>()("E") {}
class F extends Context.Service<F, { readonly f: number }>()("F") {}

declare const layerA: Layer.Layer<A>
declare const layerB: Layer.Layer<B>
declare const layerAFromB: Layer.Layer<A, never, B>
declare const layerAFromBFailing: Layer.Layer<A, string, B>
declare const layerBFromA: Layer.Layer<B, never, A>
declare const layerAFromE: Layer.Layer<A, never, E>
declare const layerBFromAAndF: Layer.Layer<B, never, A | F>
declare const layerCFromB: Layer.Layer<C, never, B>
declare const layerDFromAAndC: Layer.Layer<D, never, A | C>

describe("layer and shared", () => {
  it("keeps services when the property fixture may be absent", () => {
    const values = [Schema.Int] as const
    const body = () => Effect.asVoid(Effect.service(A))
    const conditional = { fixture: Math.random() ? layerAFromB : undefined }
    const annotated: TestProperty.PropertyOptions<typeof values, A> = {}
    expect(Test.prop("p")(values, body)).type.toBe<Test.Spec<A>>()
    expect(Test.prop("p")(values, body, annotated)).type.toBe<Test.Spec<A>>()
    expect(Test.prop("p")(values, body, conditional)).type.toBe<Test.Spec<A | B>>()
    expect(TestProperty.check(values, body, annotated)).type.toBe<Effect.Effect<void, TestProperty.CheckError, A>>()
    expect(TestProperty.check(values, body, conditional)).type.toBe<
      Effect.Effect<void, TestProperty.CheckError, A | B>
    >()
    expect(
      Test.prop("p")(values, function*() {
        yield* A
      }, conditional)
    ).type.toBe<Test.Spec<A | B>>()
    expect(TestProperty.check(values, function*() {
      yield* A
    }, conditional)).type.toBe<Effect.Effect<void, TestProperty.CheckError, A | B>>()
  })

  // U14
  it("removes what a layer provides from R and adds what it needs", () => {
    const onTest = Test.test({ label: "t", layer: layerAFromB })(
      Effect.all([Effect.service(A), Effect.service(C)])
    )
    expect(onTest).type.toBe<Test.Spec<B | C, never>>()

    const failingLayer = Test.test({ label: "t", layer: layerAFromBFailing })(Effect.service(A))
    expect(failingLayer).type.toBe<Test.Spec<B, never>>()

    const onSuite = Test.suite({ label: "s", layer: layerAFromB })([
      Test.test("t")(Effect.all([Effect.service(A), Effect.service(C)]))
    ])
    expect(onSuite).type.toBe<Test.Spec<B | C, never>>()

    const onMadeSuite = Test.dynamic(
      Effect.succeed(
        Test.suite({ label: "d", layer: layerAFromB })([
          Test.test("t")(Effect.all([Effect.service(A), Effect.service(C)]))
        ])
      )
    )
    expect(onMadeSuite).type.toBe<Test.Spec<B | C, never>>()

    const onPropGen = Test.prop({ label: "pg", layer: layerAFromB })(
      [Schema.Int],
      function*() {
        yield* Effect.service(A)
        yield* Effect.service(C)
        return true
      }
    )
    expect(onPropGen).type.toBe<Test.Spec<B | C, never>>()

    const onPropSingleEffect = Test.prop({ label: "ps", layer: layerAFromB })(
      [Schema.Int],
      () => Effect.as(Effect.service(A), true)
    )
    expect(onPropSingleEffect).type.toBe<Test.Spec<B, never>>()

    const isolated = Test.prop("isolated")(
      [Schema.Int],
      () => Effect.as(Effect.all([Effect.service(A), Effect.service(C)]), true),
      { fixture: layerAFromB, exampleCodec: Schema.Tuple([Schema.NumberFromString]) }
    )
    expect(isolated).type.toBe<Test.Spec<B | C, never>>()

    const checked = TestProperty.check([Schema.Int], function*() {
      yield* Effect.service(A)
      yield* Effect.service(C)
    }, { fixture: layerAFromB })
    expect(checked).type.toBe<Effect.Effect<void, TestProperty.CheckError, B | C>>()

    const onPropUnionEffect = Test.prop({ label: "pu", layer: layerAFromB })(
      [Schema.Int],
      () => Effect.as(Effect.all([Effect.service(A), Effect.service(C)]), true)
    )
    expect(onPropUnionEffect).type.toBe<Test.Spec<B | C, never>>()

    // a property that returns a boolean needs nothing, even where a list expects any spec
    const inList = Test.suite("list")([Test.prop("p")([Schema.Int], () => true)])
    expect(inList).type.toBe<Test.Spec<never, never>>()

    const fullyProvided = Test.suite({ label: "full", layer: layerA })([
      Test.test("t")(Effect.service(A))
    ])
    expect(fullyProvided).type.toBe<Test.Spec<never, never>>()
  })

  // U15
  it("provides a suite's layer to its tests only, leaving S untouched", () => {
    const withHook = Test.suite({ label: "s", layer: layerA })([
      Test.beforeEach(Effect.service(A)),
      Test.test("t")(Effect.service(A))
    ])
    expect(withHook).type.toBe<Test.Spec<never, A>>()

    const withDynamic = Test.suite({ label: "s", layer: layerA })([
      Test.dynamic(Effect.map(Effect.service(A), () => Test.test("t")(Effect.service(A))))
    ])
    expect(withDynamic).type.toBe<Test.Spec<never, A>>()

    const withNestedShared = Test.suite({ label: "outer", layer: layerA })([
      Test.suite({ label: "inner", shared: layerBFromA })([
        Test.test("t")(Effect.all([Effect.service(A), Effect.service(B)]))
      ])
    ])
    expect(withNestedShared).type.toBe<Test.Spec<never, A>>()

    const onMadeSuite = Test.dynamic(
      Effect.map(
        Effect.service(A),
        () => Test.suite({ label: "d", layer: layerA })([Test.test("t")(Effect.service(A))])
      )
    )
    expect(onMadeSuite).type.toBe<Test.Spec<never, A>>()
  })

  // U16
  it("provides a suite's shared layer to everything beneath and to its own layer", () => {
    const suite = Test.suite({ label: "s", shared: layerA, layer: layerBFromA })(function*() {
      yield* Test.beforeAll(Effect.service(A))
      yield* Test.afterEach(Effect.service(A))
      yield* Test.test("t")(Effect.all([Effect.service(A), Effect.service(B)]))
      yield* Test.dynamic(Effect.map(Effect.service(A), () => Test.test("dt")(Effect.service(B))))
      yield* Test.suite({ label: "nested", shared: layerBFromA })([
        Test.test("nt")(Effect.service(B))
      ])
    })
    expect(suite).type.toBe<Test.Spec<never, never>>()

    const madeSuite = Test.dynamic(
      Effect.succeed(
        Test.suite({ label: "d", shared: layerA, layer: layerBFromA })([
          Test.test("t")(Effect.all([Effect.service(A), Effect.service(B)]))
        ])
      )
    )
    expect(madeSuite).type.toBe<Test.Spec<never, never>>()
  })

  // U17
  it("adds shared layer needs to S, and layer needs not provided by shared to R", () => {
    const sharedNeeds = Test.suite({ label: "s", shared: layerAFromB })([
      Test.test("t")(Effect.service(A))
    ])
    expect(sharedNeeds).type.toBe<Test.Spec<never, B>>()

    const layerNeeds = Test.suite({ label: "s", layer: layerCFromB })([
      Test.test("t")(Effect.service(C))
    ])
    expect(layerNeeds).type.toBe<Test.Spec<B, never>>()

    const both = Test.suite({ label: "s", shared: layerAFromB, layer: layerDFromAAndC })([
      Test.test("t")(Effect.service(D))
    ])
    expect(both).type.toBe<Test.Spec<C, B>>()

    const sharedAndLayerBothNeedB = Test.suite({ label: "s", shared: layerAFromB, layer: layerCFromB })([
      Test.test("t")(Effect.service(C))
    ])
    expect(sharedAndLayerBothNeedB).type.toBe<Test.Spec<B, B>>()
  })

  // U18
  it("forbids shared as an option of a test or a property test", () => {
    expect<Test.TestOptions>().type.not.toHaveProperty("shared")
    expect(Test.test).type.not.toBeCallableWith({ label: "t", shared: layerA })
    expect(Test.fn).type.not.toBeCallableWith({ label: "t", shared: layerA })
    expect(Test.prop).type.not.toBeCallableWith({ label: "p", shared: layerA })
  })

  // U19
  it("scopes a test's layer to that test only and lets it depend on layers above", () => {
    const testWithLayer = Test.test({ label: "t", layer: layerBFromA })(Effect.service(B))
    expect(testWithLayer).type.toBe<Test.Spec<A, never>>()

    const withSibling = Test.suite("s")([
      testWithLayer,
      Test.test("sibling")(Effect.service(B))
    ])
    expect(withSibling).type.toBe<Test.Spec<A | B, never>>()

    const underSuiteLayer = Test.suite({ label: "s", layer: layerA })([testWithLayer])
    expect(underSuiteLayer).type.toBe<Test.Spec<never, never>>()

    const underSuiteShared = Test.suite({ label: "s", shared: layerA })([testWithLayer])
    expect(underSuiteShared).type.toBe<Test.Spec<never, never>>()

    const propWithLayer = Test.prop({ label: "p", layer: layerBFromA })(
      [Schema.Int],
      () => Effect.as(Effect.service(B), true)
    )
    expect(propWithLayer).type.toBe<Test.Spec<A, never>>()
    expect(Test.suite({ label: "s", layer: layerA })([propWithLayer])).type.toBe<Test.Spec<never, never>>()
  })
})

describe("formula of rulebook §7", () => {
  // U20
  it("discharges services provided by shared from both R and S", () => {
    const spec = Test.suite({ label: "s", shared: layerA, layer: layerB })([
      Test.beforeAll(Effect.service(A)),
      Test.test("t")(Effect.service(A))
    ])
    expect(spec).type.toBe<Test.Spec<never, never>>()
  })

  it("discharges services provided by layer from R only, keeping them in S", () => {
    const spec = Test.suite({ label: "s", shared: layerA, layer: layerB })([
      Test.beforeAll(Effect.service(B)),
      Test.test("t")(Effect.service(B))
    ])
    expect(spec).type.toBe<Test.Spec<never, B>>()
  })

  it("keeps services provided by neither shared nor layer in R and S", () => {
    const spec = Test.suite({ label: "s", shared: layerA, layer: layerB })([
      Test.beforeAll(Effect.service(D)),
      Test.test("t")(Effect.service(C))
    ])
    expect(spec).type.toBe<Test.Spec<C, D>>()
  })

  it("discharges a layer's dependency when shared provides it and keeps it in R otherwise", () => {
    const satisfiedByShared = Test.suite({ label: "s", shared: layerA, layer: layerBFromA })([
      Test.test("t")(Effect.service(B))
    ])
    expect(satisfiedByShared).type.toBe<Test.Spec<never, never>>()

    const notSatisfiedByShared = Test.suite({ label: "s", shared: layerA, layer: layerBFromAAndF })([
      Test.test("t")(Effect.service(B))
    ])
    expect(notSatisfiedByShared).type.toBe<Test.Spec<F, never>>()
  })

  it("does not let layer satisfy what shared needs", () => {
    const spec = Test.suite({ label: "s", shared: layerAFromB, layer: layerB })([
      Test.test("t")(Effect.all([Effect.service(A), Effect.service(B)]))
    ])
    expect(spec).type.toBe<Test.Spec<never, B>>()
  })

  it("holds for all channels together on list suites, block suites and suites around a dynamic spec", () => {
    // Children need R = A | B | C, S = A | B | D.
    // shared: Layer<A, never, E>, layer: Layer<B, never, A | F>.
    // R' = Exclude<Exclude<A | B | C, B> | A | F, A> = C | F
    // S' = Exclude<A | B | D, A> | E = B | D | E
    const listSuite = Test.suite({ label: "list", shared: layerAFromE, layer: layerBFromAAndF })([
      Test.beforeAll(Effect.all([Effect.service(A), Effect.service(B), Effect.service(D)])),
      Test.test("t")(Effect.all([Effect.service(A), Effect.service(B), Effect.service(C)]))
    ])
    expect(listSuite).type.toBe<Test.Spec<C | F, B | D | E>>()

    const blockSuite = Test.suite({ label: "block", shared: layerAFromE, layer: layerBFromAAndF })(function*() {
      yield* Test.beforeAll(Effect.all([Effect.service(A), Effect.service(B), Effect.service(D)]))
      yield* Test.test("t")(Effect.all([Effect.service(A), Effect.service(B), Effect.service(C)]))
    })
    expect(blockSuite).type.toBe<Test.Spec<C | F, B | D | E>>()

    const aroundDynamic = Test.suite({ label: "dynamic", shared: layerAFromE, layer: layerBFromAAndF })([
      Test.dynamic(
        Effect.map(
          Effect.all([Effect.service(A), Effect.service(B), Effect.service(D)]),
          () => Test.test("t")(Effect.all([Effect.service(A), Effect.service(B), Effect.service(C)]))
        )
      )
    ])
    expect(aroundDynamic).type.toBe<Test.Spec<C | F, B | D | E>>()
  })
})

describe("service extraction types", () => {
  // U21
  it("reads R and S with Spec.Services and Spec.SharedServices, and adds hooks with Child.SharedServices", () => {
    expect<Test.Spec.Services<Test.Spec<A, B>>>().type.toBe<A>()
    expect<Test.Spec.SharedServices<Test.Spec<A, B>>>().type.toBe<B>()

    expect<Test.Spec.Services<Test.Case<A, B>>>().type.toBe<A>()
    expect<Test.Spec.SharedServices<Test.Case<A, B>>>().type.toBe<B>()
    expect<Test.Spec.Services<Test.Suite<A, B>>>().type.toBe<A>()
    expect<Test.Spec.Services<Test.Dynamic<A, B>>>().type.toBe<A>()
    expect<Test.Spec.SharedServices<Test.Suite<A, B>>>().type.toBe<B>()
    expect<Test.Spec.SharedServices<Test.Dynamic<A, B>>>().type.toBe<B>()

    expect<Test.Spec.Services<Test.Hook<C>>>().type.toBe<never>()
    expect<Test.Spec.SharedServices<Test.Hook<C>>>().type.toBe<never>()
    expect<Test.Hook.Services<Test.Hook<C>>>().type.toBe<C>()

    expect<Test.Child.Services<Test.Spec<A, B> | Test.Hook<C>>>().type.toBe<A>()
    expect<Test.Child.SharedServices<Test.Spec<A, B> | Test.Hook<C>>>().type.toBe<B | C>()
    expect<Test.Child.SharedServices<Test.Hook<C>>>().type.toBe<C>()
  })

  it("accepts a layer that provides nothing, such as the live services, on every spec", () => {
    expect(Test.test({ label: "t", layer: TestServices.live })(Effect.void)).type.toBe<Test.Spec<never, never>>()
    expect(Test.fn({ label: "f", layer: TestServices.live })(() => {})).type.toBe<Test.Spec<never, never>>()
    expect(Test.suite({ label: "s", layer: TestServices.live })([Test.test("t")(Effect.void)])).type.toBe<
      Test.Spec<never, never>
    >()
    expect(Test.dynamic(Effect.succeed(Test.test({ label: "t", layer: TestServices.live })(Effect.void)))).type
      .toBe<Test.Spec<never, never>>()
    expect(Test.root({ label: "r", layer: TestServices.live })([Test.test("t")(Effect.void)])).type.toBe<Test.Root>()
    expect(
      Test.root({ label: "r", shared: layerA, layer: TestServices.live })(function*() {
        yield* Test.test("t")(Effect.service(A))
      })
    ).type.toBe<Test.Root>()
  })

  it("takes a layer on a plain function test, whose needs it keeps", () => {
    expect(Test.fn({ label: "f", layer: layerAFromB })(() => {})).type.toBe<Test.Spec<B, never>>()
    expect(Test.fn("f")(() => {})).type.toBe<Test.Spec<never, never>>()
  })
})
