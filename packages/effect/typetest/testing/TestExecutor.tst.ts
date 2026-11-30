import { Context, Effect, Layer, type Stream } from "effect"
import { Test, TestExecutor, TestLoader } from "effect/testing"
import { describe, expect, it } from "tstyche"

class A extends Context.Service<A, { readonly a: number }>()("A") {}
class B extends Context.Service<B, { readonly b: number }>()("B") {}

describe("running", () => {
  it("run and stream need the services of the spec", () => {
    const spec = Test.suite("s", [Test.test("a", Effect.service(A)), Test.test("b", Effect.service(B))])
    expect(TestExecutor.run(spec)).type.toBe<Effect.Effect<TestExecutor.Summary, never, A | B>>()
    expect(TestExecutor.stream(spec)).type.toBe<Stream.Stream<TestExecutor.Event, never, A | B>>()
    expect(TestExecutor.run(Test.test("c", () => {}))).type.toBe<Effect.Effect<TestExecutor.Summary>>()
  })

  it("specs given by name need the services of all of them", () => {
    const specs = { a: Test.test("a", Effect.service(A)), b: Test.suite("b", [Test.test("b", Effect.service(B))]) }
    expect(TestExecutor.run(specs)).type.toBe<Effect.Effect<TestExecutor.Summary, never, A | B>>()
    expect(TestExecutor.stream(specs)).type.toBe<Stream.Stream<TestExecutor.Event, never, A | B>>()
    expect(TestExecutor.run(TestLoader.fromModule({}))).type.toBe<Effect.Effect<TestExecutor.Summary>>()
  })

  it("the services of tests and setup are any layers that can't fail and need nothing", () => {
    const spec = Test.test("a", () => {})
    expect(TestExecutor.run(spec, { testServices: Test.testServices, setupServices: Test.setupServices })).type
      .toBe<Effect.Effect<TestExecutor.Summary>>()
    expect(TestExecutor.stream(spec, { testServices: Layer.succeed(A, { a: 1 }) })).type
      .toBe<Stream.Stream<TestExecutor.Event>>()
    expect(TestExecutor.run).type.not.toBeCallableWith(spec, { testServices: Layer.effect(A, Effect.fail("no")) })
    expect(TestExecutor.run).type.not.toBeCallableWith(spec, {
      setupServices: Layer.effect(A, Effect.map(Effect.service(B), ({ b }) => ({ a: b })))
    })
  })
})
