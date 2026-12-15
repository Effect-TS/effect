import { Context, Effect, Exit, pipe } from "effect"
import { Spy } from "effect/testing"
import { describe, expect, it } from "tstyche"

const add = Spy.make((a: number, b: string) => a + b.length)

class Store extends Context.Service<Store, { readonly get: (key: string) => Effect.Effect<string> }>()("Store") {}

describe("Spy", () => {
  it("infers arguments and results from the original function", () => {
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

  it("keeps Effect channels", () => {
    const read: Effect.Effect<string, string, Store> = Effect.fail("missing")
    expect(Spy.effect(read)).type.toBe<Effect.Effect<string, string, Store>>()
    expect(Spy.runs(Spy.effect(read))).type.toBe<ReadonlyArray<Spy.Run<string, string>>>()
  })

  it("infers predicate inputs and returns records without requiring the observed service", () => {
    const read: Effect.Effect<number, string, Store> = Effect.fail("missing")
    expect(pipe(add, Spy.awaitCalls(2))).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitCalls(add, 2)).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitCall(add, ([n, s]) => n === s.length)).type.toBe<
      Effect.Effect<Spy.Call<readonly [a: number, b: string], number>>
    >()
    expect(Spy.awaitRuns(read, 1)).type.toBe<Effect.Effect<void>>()
    expect(Spy.awaitExit(read, Exit.isFailure)).type.toBe<Effect.Effect<Exit.Failure<number, string>>>()
    expect(read.pipe(Spy.awaitExit(Exit.isSuccess))).type.toBe<Effect.Effect<Exit.Success<number, string>>>()
    const nextExit = Spy.awaitExit(() => true)
    expect(nextExit(read)).type.toBe<Effect.Effect<Exit.Exit<number, string>>>()
    expect(nextExit(Spy.effect(Effect.succeed(1)))).type.toBe<Effect.Effect<Exit.Exit<number, never>>>()
    const numeric = Spy.awaitExit((exit: Exit.Exit<number, string>) => Exit.isSuccess(exit) && exit.value > 0)
    expect(numeric).type.not.toBeCallableWith(Effect.succeed("invalid"))
    expect(numeric).type.not.toBeCallableWith(Effect.fail(42))
    expect(read.pipe(Spy.awaitExit((exit) => {
      expect(exit).type.toBe<Exit.Exit<number, string>>()
      return true
    }))).type.toBe<Effect.Effect<Exit.Exit<number, string>>>()
    const waitForFailure = Spy.awaitExit(Exit.isFailure)
    expect(waitForFailure(read)).type.toBe<Effect.Effect<Exit.Failure<number, string>>>()
    expect(read.pipe(Spy.awaitRuns(1))).type.toBe<Effect.Effect<void>>()
    expect(Spy.clear).type.toBeCallableWith(read)
    expect(Spy.clear).type.toBeCallableWith(add)
    expect(Spy.awaitCall).type.not.toBeCallableWith(add, ([n]: [string]) => n === "a")
    expect(Spy.awaitRuns).type.not.toBeCallableWith(add, 1)
    expect(Spy.awaitCalls).type.not.toBeCallableWith(read, 1)
  })

  it("infers matcher inputs from the spy and narrows matching arguments", () => {
    const isFirst = (args: readonly [number, string]): args is readonly [1, string] => args[0] === 1
    expect(Spy.awaitCall(add, isFirst)).type.toBe<Effect.Effect<Spy.Call<readonly [1, string], number>>>()
    const send = Spy.make<[value: number | string]>()
    const text = ([s]: readonly [string]) => s.trim() === ""
    const empty = (args: readonly [string]): args is readonly [""] => args[0].trim() === ""
    expect(Spy.awaitCall).type.not.toBeCallableWith(text)
    expect(Spy.awaitCall).type.not.toBeCallableWith(send, text)
    expect(Spy.awaitCall).type.not.toBeCallableWith(send, empty)
    expect(Spy.awaitCall(send, ([value]) => {
      expect(value).type.toBe<number | string>()
      return value === 1
    })).type.toBe<Effect.Effect<Spy.Call<readonly [value: number | string], void>>>()
  })

  it("rejects constructors and mismatched history readers", () => {
    expect(Spy.make).type.not.toBeCallableWith(Map)
    expect(Spy.calls).type.not.toBeCallableWith(Effect.succeed(1))
    expect(Spy.args).type.not.toBeCallableWith(Effect.succeed(1))
    expect(Spy.runs).type.not.toBeCallableWith(add)
  })
})
