import { Context, Effect, type Layer, type Stream } from "effect"
import { Test, type TestEvent, TestExecutor, TestServices } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}
class C extends Context.Service<C, { readonly c: number }>()("C") {}

declare const layerA: Layer.Layer<A>
declare const failingLayer: Layer.Layer<never, string, never>
declare const dependentLayer: Layer.Layer<never, never, A>
declare const failingDependentLayer: Layer.Layer<B, string, A>

describe("TestExecutor", () => {
  // U34
  it("requires both R and S of the specs in run and stream", () => {
    const none = Test.test("none")(Effect.void)
    expect(TestExecutor.run(none)).type.toBe<Effect.Effect<TestExecutor.Summary, never, never>>()
    expect(TestExecutor.stream(none)).type.toBe<Stream.Stream<TestEvent.Event, never, never>>()

    const onlyR = Test.test("r")(Effect.service(A))
    expect(TestExecutor.run(onlyR)).type.toBe<Effect.Effect<TestExecutor.Summary, never, A>>()
    expect(TestExecutor.stream(onlyR)).type.toBe<Stream.Stream<TestEvent.Event, never, A>>()

    const onlyS = Test.suite("s")([Test.beforeAll(Effect.service(B)), Test.test("t")(Effect.void)])
    expect(TestExecutor.run(onlyS)).type.toBe<Effect.Effect<TestExecutor.Summary, never, B>>()
    expect(TestExecutor.stream(onlyS)).type.toBe<Stream.Stream<TestEvent.Event, never, B>>()

    const both = Test.suite("both")([Test.beforeAll(Effect.service(B)), Test.test("t")(Effect.service(A))])
    expect(TestExecutor.run(both)).type.toBe<Effect.Effect<TestExecutor.Summary, never, A | B>>()
    expect(TestExecutor.stream(both)).type.toBe<Stream.Stream<TestEvent.Event, never, A | B>>()

    const dynamic = Test.dynamic("dyn")(
      Effect.map(Effect.service(B), () => Test.test("t")(Effect.service(A)))
    )
    expect(TestExecutor.run(dynamic)).type.toBe<Effect.Effect<TestExecutor.Summary, never, A | B>>()
    expect(TestExecutor.stream(dynamic)).type.toBe<Stream.Stream<TestEvent.Event, never, A | B>>()

    const root = Test.root([Test.test("t")(Effect.void)])
    expect(TestExecutor.run(root)).type.toBe<Effect.Effect<TestExecutor.Summary, never, never>>()
    expect(TestExecutor.stream(root)).type.toBe<Stream.Stream<TestEvent.Event, never, never>>()

    expect<TestExecutor.SpecsServices<Test.Spec<A, B>>>().type.toBe<A | B>()
  })

  // U35
  it("requires the combined services of specs given by name", () => {
    const byName = {
      first: Test.test("a")(Effect.service(A)),
      second: Test.suite("s")([
        Test.beforeAll(Effect.service(B)),
        Test.test("c")(Effect.service(C))
      ])
    }
    expect(TestExecutor.run(byName)).type.toBe<Effect.Effect<TestExecutor.Summary, never, A | B | C>>()
    expect(TestExecutor.stream(byName)).type.toBe<Stream.Stream<TestEvent.Event, never, A | B | C>>()
    expect<TestExecutor.SpecsServices<typeof byName>>().type.toBe<A | B | C>()

    const selfContained = {
      first: Test.test("a")(Effect.void),
      second: Test.suite("s")([Test.test("b")(Effect.void)])
    }
    expect(TestExecutor.run(selfContained)).type.toBe<Effect.Effect<TestExecutor.Summary, never, never>>()
    expect(TestExecutor.stream(selfContained)).type.toBe<Stream.Stream<TestEvent.Event, never, never>>()

    expect(TestExecutor.run({})).type.toBe<Effect.Effect<TestExecutor.Summary, never, never>>()
    expect(TestExecutor.stream({})).type.toBe<Stream.Stream<TestEvent.Event, never, never>>()

    expect(TestExecutor.run).type.not.toBeCallableWith({ bad: Effect.void })
    expect(TestExecutor.stream).type.not.toBeCallableWith({ bad: Test.beforeEach(Effect.void) })
  })

  // U36
  it("requires the services run option to be an infallible layer with no requirements", () => {
    const spec = Test.test("t")(Effect.void)

    expect(TestExecutor.run).type.toBeCallableWith(spec, { services: TestServices.layer })
    expect(TestExecutor.run).type.toBeCallableWith(spec, { services: TestServices.live })
    expect(TestExecutor.run).type.toBeCallableWith(spec, { services: layerA })
    expect(TestExecutor.stream).type.toBeCallableWith(spec, { services: TestServices.layer })
    expect(TestExecutor.stream).type.toBeCallableWith(spec, { services: TestServices.live })

    expect(TestExecutor.run).type.not.toBeCallableWith(spec, { services: failingLayer })
    expect(TestExecutor.run).type.not.toBeCallableWith(spec, { services: dependentLayer })
    expect(TestExecutor.run).type.not.toBeCallableWith(spec, { services: failingDependentLayer })

    expect(TestExecutor.stream).type.not.toBeCallableWith(spec, { services: failingLayer })
    expect(TestExecutor.stream).type.not.toBeCallableWith(spec, { services: dependentLayer })
    expect(TestExecutor.stream).type.not.toBeCallableWith(spec, { services: failingDependentLayer })

    expect<TestExecutor.ServicesOptions>().type.toBe<{ readonly services?: Layer.Layer<never> | undefined }>()
  })
})
