import { Context, Effect, Exit, type Layer } from "effect"
import { Spy } from "effect/testing"
import { describe, expect, it } from "tstyche"

const add = Spy.make((a: number, b: string) => a + b.length)

class Store extends Context.Service<Store, { readonly get: (key: string) => Effect.Effect<string> }>()("Store") {}

describe("Spy", () => {
  it("infers arguments and results from the original function", () => {
    expect(add).type.toBe<(a: number, b: string) => number>()
    expect(Spy.calls(add)).type.toBe<ReadonlyArray<Spy.Call<[a: number, b: string], number>>>()
    expect(Spy.args(add)).type.toBe<ReadonlyArray<[a: number, b: string]>>()
    expect(Spy.make<[value: number]>()).type.toBe<(value: number) => void>()
    const identity = <A>(value: A): A => value
    const spied = Spy.make(identity)
    expect(spied).type.toBe<typeof identity>()
    const method = function(this: { n: number }, i: number) {
      return this.n + i
    }
    expect(Spy.make(method)).type.toBe<typeof method>()
  })

  it("keeps service types and Effect channels", () => {
    const service = { get: (key: string) => Effect.succeed(key) }
    expect(Spy.wrap(service)).type.toBe<typeof service>()
    expect(Spy.layer(Store)).type.toBe<Layer.Layer<Store, never, Store>>()
    const read: Effect.Effect<string, string, Store> = Effect.fail("missing")
    expect(Spy.effect(read)).type.toBe<Effect.Effect<string, string, Store>>()
    expect(Spy.runs(Spy.effect(read))).type.toBe<ReadonlyArray<Spy.Run<string, string>>>()
  })

  it("infers predicate inputs and returns records without requiring the observed service", () => {
    const read: Effect.Effect<number, string, Store> = Effect.fail("missing")
    expect(Spy.awaitCalls(add, 2)).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitCall(add, ([n, s]) => n === s.length)).type.toBe<
      Effect.Effect<Spy.Call<[a: number, b: string], number>>
    >()
    expect(Spy.awaitRuns(read, 1)).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitExit(read, Exit.isFailure)).type.toBe<Effect.Effect<Exit.Exit<number, string>>>()
    expect(Spy.clear).type.toBeCallableWith(read)
    expect(Spy.clear).type.toBeCallableWith(add)
    expect(Spy.awaitCall).type.not.toBeCallableWith(add, ([n]: [string]) => n === "a")
    expect(Spy.awaitRuns).type.not.toBeCallableWith(add, 1)
    expect(Spy.awaitCalls).type.not.toBeCallableWith(read, 1)
  })

  it("rejects constructors and mismatched history readers", () => {
    expect(Spy.make).type.not.toBeCallableWith(Map)
    expect(Spy.calls).type.not.toBeCallableWith(Effect.succeed(1))
    expect(Spy.args).type.not.toBeCallableWith(Effect.succeed(1))
    expect(Spy.runs).type.not.toBeCallableWith(add)
  })
})
