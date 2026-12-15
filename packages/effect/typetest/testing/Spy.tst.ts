import { Context, Effect, Exit, type Layer, pipe } from "effect"
import { Spy } from "effect/testing"
import { describe, expect, it } from "tstyche"

const add = Spy.make((a: number, b: string) => a + b.length)

class Store extends Context.Service<Store, { readonly get: (key: string) => Effect.Effect<string> }>()("Store") {}

describe("Spy", () => {
  it("infers arguments and results from the original function", () => {
    expect(Spy.isSpy).type.toBe<(value: unknown) => boolean>()
    expect(add).type.toBe<(a: number, b: string) => number>()
    expect(Spy.calls(add)).type.toBe<ReadonlyArray<Spy.Call<readonly [a: number, b: string], number>>>()
    expect(Spy.args(add)).type.toBe<ReadonlyArray<readonly [a: number, b: string]>>()
    expect(Spy.calls(add)[0]?.args).type.toBe<readonly [a: number, b: string] | undefined>()
    expect(Spy.awaitCall).type.not.toBeCallableWith(add, (args: [number, string]) => args.reverse().length > 0)
    expect(Spy.make<[value: number]>()).type.toBe<(value: number) => void>()
    const identity = <A>(value: A): A => value
    const spied = Spy.make(identity)
    expect(spied).type.toBe<typeof identity>()
    expect(Spy.args(spied)).type.toBe<ReadonlyArray<readonly [value: unknown]>>()
    function convert(value: string): number
    function convert(value: number): string
    function convert(value: string | number) {
      return typeof value === "string" ? value.length : String(value)
    }
    const overloaded = Spy.make(convert)
    expect(overloaded("a")).type.toBe<number>()
    expect(overloaded(1)).type.toBe<string>()
    const method = function(this: { n: number }, i: number) {
      return this.n + i
    }
    expect(Spy.make(method)).type.toBe<typeof method>()
  })

  it("keeps service types and Effect channels", () => {
    const service = { get: (key: string) => Effect.succeed(key), name: "store", size: Effect.succeed(1), Store }
    expect(Spy.wrap(service, ["get"])).type.toBe<typeof service>()
    expect(Spy.layer(Store, ["get"])).type.toBe<Layer.Layer<Store, never, Store>>()
    expect(Spy.wrap).type.not.toBeCallableWith(service)
    expect(Spy.layer).type.not.toBeCallableWith(Store)
    expect(Spy.wrap).type.not.toBeCallableWith(service, ["missing"])
    expect(Spy.wrap).type.not.toBeCallableWith(service, ["name"])
    expect(Spy.wrap).type.not.toBeCallableWith(service, ["size"])
    expect(Spy.wrap).type.not.toBeCallableWith(service, ["Store"])
    expect(Spy.wrap).type.not.toBeCallableWith({ Item: Map }, ["Item"])
    expect(Spy.layer).type.not.toBeCallableWith(Store, ["missing"])
    const read: Effect.Effect<string, string, Store> = Effect.fail("missing")
    expect(Spy.effect(read)).type.toBe<Effect.Effect<string, string, Store>>()
    expect(Spy.runs(Spy.effect(read))).type.toBe<ReadonlyArray<Spy.Run<string, string>>>()
  })

  it("infers predicate inputs and returns records without requiring the observed service", () => {
    const read: Effect.Effect<number, string, Store> = Effect.fail("missing")
    expect(Spy.awaitCalls(add, 2)).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitCall(add, ([n, s]) => n === s.length)).type.toBe<
      Effect.Effect<Spy.Call<readonly [a: number, b: string], number>>
    >()
    expect(Spy.awaitRuns(read, 1)).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitExit(read, Exit.isFailure)).type.toBe<Effect.Effect<Exit.Failure<number, string>>>()
    expect(read.pipe(Spy.awaitExit(Exit.isSuccess))).type.toBe<Effect.Effect<Exit.Success<number, string>>>()
    expect(read.pipe(Spy.awaitExit(() => true))).type.toBe<Effect.Effect<Exit.Exit<number, string>>>()
    const waitForFailure = Spy.awaitExit(Exit.isFailure)
    expect(waitForFailure(read)).type.toBe<Effect.Effect<Exit.Failure<number, string>>>()
    expect(read.pipe(Spy.awaitRuns(1))).type.toBe<Effect.Effect<void>>()
    expect(Spy.clear).type.toBeCallableWith(read)
    expect(Spy.clear).type.toBeCallableWith(add)
    expect(Spy.awaitCall).type.not.toBeCallableWith(add, ([n]: [string]) => n === "a")
    expect(Spy.awaitRuns).type.not.toBeCallableWith(add, 1)
    expect(Spy.awaitCalls).type.not.toBeCallableWith(read, 1)
  })

  it("preserves argument refinements and return types in both forms", () => {
    const isFirst = (args: readonly [number, string]): args is readonly [1, string] => args[0] === 1
    const waitForFirst = Spy.awaitCall(isFirst)
    expect(waitForFirst(add)).type.toBe<Effect.Effect<Spy.Call<readonly [1, string], number>>>()
    expect(Spy.awaitCall(add, isFirst)).type.toBe<Effect.Effect<Spy.Call<readonly [1, string], number>>>()
    expect(pipe(add, Spy.awaitCall(isFirst))).type.toBe<Effect.Effect<Spy.Call<readonly [1, string], number>>>()
    expect(pipe(add, Spy.awaitCall(([n, s]) => n === s.length))).type.toBe<
      Effect.Effect<Spy.Call<readonly [number, string], number>>
    >()
    expect(pipe(add, Spy.awaitCalls(2))).type.toBe<Effect.Effect<void>>()
  })

  it("requires curried matchers to accept every argument tuple of the spy", () => {
    const send = Spy.make<[value: number | string]>()
    const text = Spy.awaitCall(([s]: readonly [string]) => s.trim() === "")
    expect(text).type.not.toBeCallableWith(send)
    const empty = Spy.awaitCall((args: readonly [string]): args is readonly [""] => args[0].trim() === "")
    expect(empty).type.not.toBeCallableWith(send)
    const either = Spy.awaitCall(([value]: readonly [number | string]) => value === 1)
    expect(either(Spy.make<[number]>())).type.toBe<Effect.Effect<Spy.Call<readonly [number], void>>>()
  })

  it("rejects constructors and mismatched history readers", () => {
    expect(Spy.make).type.not.toBeCallableWith(Map)
    expect(Spy.calls).type.not.toBeCallableWith(Effect.succeed(1))
    expect(Spy.args).type.not.toBeCallableWith(Effect.succeed(1))
    expect(Spy.runs).type.not.toBeCallableWith(add)
  })
})
