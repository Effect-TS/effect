import { Context, Effect, Exit } from "effect"
import { Spy } from "effect/testing"
import { describe, expect, it } from "tstyche"

class Store extends Context.Service<Store, {
  readonly load: (id: string) => Effect.Effect<number, string>
}>()("Store") {}

declare const read: Effect.Effect<number, string, Store>

describe("Spy", () => {
  it("preserves the function type", () => {
    const identity = <A>(value: A): A => value
    const spiedIdentity = Spy.make(identity)
    expect(spiedIdentity).type.toBe<typeof identity>()
    expect(Spy.make<[value: number]>()).type.toBe<(value: number) => void>()

    const succeed = <A>(value: A) => Effect.succeed(value)
    const spiedSucceed = Spy.effect(succeed)
    expect(spiedSucceed).type.toBe<typeof succeed>()
  })

  it("infers histories from functions and Effects", () => {
    const add = Spy.make((a: number, b: string) => a + b.length)
    expect(Spy.calls(add)).type.toBe<ReadonlyArray<Spy.Call<readonly [a: number, b: string], number>>>()
    expect(Spy.args(add)).type.toBe<ReadonlyArray<readonly [a: number, b: string]>>()
    expect(Spy.runs).type.not.toBeCallableWith(add)

    const load = Spy.effect((_id: string) => read)
    expect(Spy.runs(load)).type.toBe<ReadonlyArray<Spy.Run<readonly [_id: string], number, string>>>()

    const spied = Spy.effect(read)
    expect(spied).type.toBe<Effect.Effect<number, string, Store>>()
    expect(Spy.runs(spied)).type.toBe<ReadonlyArray<Spy.Run<[], number, string>>>()
    expect(Spy.calls).type.not.toBeCallableWith(spied)
  })

  it("infers predicate inputs and narrows with refinements", () => {
    const send = Spy.make<[value: number | string]>()
    expect(Spy.awaitCall(send, ([value]) => {
      expect(value).type.toBe<number | string>()
      return value === 1
    })).type.toBe<Effect.Effect<Spy.Call<readonly [value: number | string], void>>>()
    const isText = (args: readonly [number | string]): args is readonly [string] => typeof args[0] === "string"
    expect(Spy.awaitCall(send, isText)).type.toBe<Effect.Effect<Spy.Call<readonly [string], void>>>()

    const load = Spy.effect((_id: string) => read)
    expect(Spy.awaitExit(load, (exit) => {
      expect(exit).type.toBe<Exit.Exit<number, string>>()
      return true
    })).type.toBe<Effect.Effect<Exit.Exit<number, string>>>()
    expect(Spy.awaitExit(load, Exit.isFailure)).type.toBe<Effect.Effect<Exit.Failure<number, string>>>()
    expect(Spy.awaitExit(Spy.effect(read), Exit.isSuccess)).type.toBe<Effect.Effect<Exit.Success<number, string>>>()
  })

  it("infers arguments from the service", () => {
    Store.of({
      load: Spy.effect((id) => {
        expect(id).type.toBe<string>()
        return Effect.succeed(id.length)
      })
    })
  })
})
