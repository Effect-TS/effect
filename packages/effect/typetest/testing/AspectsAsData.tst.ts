// Type prototype of the aspects-as-data model (.scratch/aspects-as-data/DESIGN.md).
// Declarations only: it checks the types, nothing runs.
import { Context, type Duration, Effect, Layer, type Pipeable, type Scope, type Types } from "effect"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}

declare namespace P {
  const TypeId: unique symbol
  const ItemTypeId: unique symbol

  interface Overrides {
    readonly timeout?: Duration.Duration
    readonly retries?: number
    readonly repeats?: number
    readonly failing?: boolean
    readonly ignore?: boolean
    readonly live?: boolean
  }

  interface Config {
    readonly settings: Overrides
    readonly layers: ReadonlyArray<Layer.Layer<any, any, any>>
    readonly hooks: ReadonlyArray<unknown>
    readonly tags: ReadonlyArray<string>
  }

  interface Proto<out R> extends Pipeable.Pipeable {
    readonly [TypeId]: { readonly _R: Types.Covariant<R> }
    readonly config: Config
    [Symbol.iterator](): Iterator<Spec<R>, Spec<R>>
  }
  interface Suite<out R> extends Proto<R> {
    readonly _tag: "Suite"
    readonly label: string | undefined
    readonly children: ReadonlyArray<Spec<any>>
  }
  interface Test<out R> extends Proto<R> {
    readonly _tag: "Test"
    readonly label: string
  }
  interface Dynamic<out R> extends Proto<R> {
    readonly _tag: "Dynamic"
    readonly label: string | undefined
  }
  type Spec<R = never> = Suite<R> | Test<R> | Dynamic<R>
  type Services<S> = S extends Proto<infer R> ? R : never

  // A config writer: callable on a spec (pipe), and yieldable in a block. It only
  // adds requirements (`RReq`), so a union of yields types it.
  interface Item<out RReq = never> {
    <R>(self: Spec<R>): Spec<R | RReq>
    readonly [ItemTypeId]: { readonly _R: Types.Covariant<RReq> }
    [Symbol.iterator](): Iterator<Item<RReq>, void>
  }
  type ItemServices<I> = I extends Item<infer R> ? R : never

  type Yieldable = Spec<any> | Item<any>
  type EffServices<Eff> = [Eff] extends [never] ? never
    : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R
    : never

  // constructors
  function test<A, E, R>(label: string, body: Effect.Effect<A, E, R>): Spec<Exclude<R, Scope.Scope>>
  function test<Eff extends Effect.Effect<any, any, any>, AEff>(
    label: string,
    body: () => Generator<Eff, AEff, never>
  ): Spec<Exclude<EffServices<Eff>, Scope.Scope>>

  function suite<const S extends ReadonlyArray<Spec<any>>>(label: string, children: S): Spec<Services<S[number]>>
  function suite<Y extends Yieldable>(
    label: string,
    block: () => Generator<Y, void, never>
  ): Spec<Services<Y> | ItemServices<Y>>

  function register<Y extends Spec<never> | Item<never>>(block: () => Generator<Y, void, never>): Spec<never>

  // settings, tags: add nothing
  function timeout(duration: Duration.Input): Item
  function retries(count: number): Item
  function failing(expected?: boolean): Item
  function tag(...tags: ReadonlyArray<string>): Item
  const live: Item

  // hooks: add what they need
  function beforeEach<R0>(effect: Effect.Effect<unknown, unknown, R0>): Item<Exclude<R0, Scope.Scope>>
  function afterEach<R0>(effect: Effect.Effect<unknown, never, R0>): Item<Exclude<R0, Scope.Scope>>
  function verify<R0>(effect: Effect.Effect<unknown, unknown, R0>): Item<Exclude<R0, Scope.Scope>>
  function when<R0 = never>(condition: boolean | Effect.Effect<boolean, unknown, R0>): Item<R0>

  // layers: remove what they provide; piped only, not yieldable
  function provide<ROut, E, RIn>(
    layer: Layer.Layer<ROut, E, RIn>
  ): <R>(self: Spec<R>) => Spec<Exclude<R, ROut> | RIn>
}

const layerA = Layer.succeed(A, { a: 1 })
const layerBFromA = Layer.effect(B, A.useSync((a) => ({ b: a.a })))

describe("settings, tags and hooks as pipeable items", () => {
  it("keep or add the services of the spec", () => {
    const t = P.test("t", Effect.service(A))
    expect(t.pipe(P.timeout("1 second"), P.retries(2), P.tag("db"))).type.toBe<P.Spec<A>>()
    expect(t.pipe(P.beforeEach(Effect.service(B)), P.verify(Effect.service(C)))).type.toBe<P.Spec<A | B | C>>()
    expect(t.pipe(P.failing(), P.live, P.when(true))).type.toBe<P.Spec<A>>()
  })

  it("a custom aspect is a composition of items", () => {
    const integration = <R>(self: P.Spec<R>) => self.pipe(P.tag("db"), P.timeout("1 minute"), P.provide(layerA))
    expect(integration(P.test("t", Effect.service(A)))).type.toBe<P.Spec<never>>()
  })
})

describe("provide", () => {
  it("removes what the layer provides and adds what it needs", () => {
    const t = P.test("t", Effect.service(B))
    expect(t.pipe(P.provide(layerBFromA))).type.toBe<P.Spec<A>>()
    expect(t.pipe(P.provide(layerBFromA), P.provide(layerA))).type.toBe<P.Spec<never>>()
  })

  it("a hook piped before provide is covered by it; after it, not (stricter than the runtime)", () => {
    const t = P.test("t", Effect.void)
    expect(t.pipe(P.beforeEach(Effect.service(A)), P.provide(layerA))).type.toBe<P.Spec<never>>()
    expect(t.pipe(P.provide(layerA), P.beforeEach(Effect.service(A)))).type.toBe<P.Spec<A>>()
  })
})

describe("suite blocks", () => {
  it("yield specs and items; services are the union of what they need", () => {
    expect(P.suite("s", function*() {
      yield* P.beforeEach(Effect.service(B))
      yield* P.timeout("5 seconds")
      yield* P.tag("db")
      yield* P.test("a", Effect.service(A))
      yield* P.suite("nested", function*() {
        yield* P.afterEach(Effect.service(C))
        yield* P.test("b", Effect.void)
      })
    })).type.toBe<P.Spec<A | B | C>>()
  })

  it("a spec yielded gives the spec back", () => {
    P.suite("s", function*() {
      const spec = yield* P.test("a", Effect.service(A))
      expect(spec).type.toBe<P.Spec<A>>()
    })
  })

  it("provide is piped on the suite, removing what its block needs", () => {
    expect(
      P.suite("s", function*() {
        yield* P.beforeEach(Effect.service(A))
        yield* P.test("a", Effect.service(A))
      }).pipe(P.provide(layerA))
    ).type.toBe<P.Spec<never>>()
  })

  it("rejects yielding provide, an Effect, or anything else", () => {
    // provide is a plain function, not an iterable: yielding it is an error in the block itself
    P.suite("s", function*() {
      // @ts-expect-error must have a '[Symbol.iterator]()' method that returns an iterator
      yield* P.provide(layerA)
    })
    expect(P.suite).type.not.toBeCallableWith("s", function*() {
      yield* Effect.void
    })
    expect(P.suite).type.not.toBeCallableWith("s", function*() {
      yield 1
    })
  })
})

describe("register", () => {
  it("takes specs and items that need nothing", () => {
    expect(P.register(function*() {
      yield* P.timeout("1 minute")
      yield* P.test("a", Effect.void)
      yield* P.suite("s", [P.test("b", Effect.service(A))]).pipe(P.provide(layerA))
    })).type.toBe<P.Spec<never>>()
  })

  it("rejects a spec or a hook that still needs a service", () => {
    expect(P.register).type.not.toBeCallableWith(function*() {
      yield* P.test("a", Effect.service(A))
    })
    expect(P.register).type.not.toBeCallableWith(function*() {
      yield* P.beforeEach(Effect.service(A))
      yield* P.test("a", Effect.void)
    })
  })
})
