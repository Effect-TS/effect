import { Context, Effect, Exit } from "effect"
import { Spy } from "effect/testing"
import { describe, expect, it } from "tstyche"

class Store extends Context.Service<Store, {
  readonly load: (id: string) => Effect.Effect<number, string>
}>()("Store") {}

declare const read: Effect.Effect<number, string, Store>

describe("Spy", () => {
  it("preserves generic functions and infers contextual service arguments", () => {
    const id = <A>(value: A): A => value
    const ok = <A>(value: A) => Effect.succeed(value)
    const spiedId = Spy.make(id)
    const spiedOk = Spy.effect(ok)
    expect(spiedId).type.toBe<typeof id>()
    expect(spiedOk).type.toBe<typeof ok>()

    Store.of({
      load: Spy.effect((key) => {
        expect(key).type.toBe<string>()
        return Effect.succeed(key.length)
      })
    })
  })

  it("infers histories and rejects mismatched spy kinds", () => {
    const add = Spy.make((a: number, b: string) => a + b.length)
    expect(Spy.runs).type.not.toBeCallableWith(add)

    const load = Spy.effect((_id: string) => read)
    expect(Spy.runs(load)).type.toBe<ReadonlyArray<Spy.Run<readonly [_id: string], number, string>>>()

    const spied = Spy.effect(read)
    expect(Spy.runs(spied)).type.toBe<ReadonlyArray<Spy.Run<[], number, string>>>()
    expect(Spy.calls).type.not.toBeCallableWith(spied)
  })

  it("infers predicates and narrows refinements", () => {
    const send = Spy.make<[value: number | string]>()
    const isText = (args: readonly [number | string]): args is readonly [string] => typeof args[0] === "string"
    expect(Spy.awaitCall(send, ([value]) => {
      expect(value).type.toBe<number | string>()
      return value === 1
    })).type.toBe<Effect.Effect<Spy.Call<readonly [value: number | string], void>>>()
    expect(Spy.awaitCall(send, isText)).type.toBe<Effect.Effect<Spy.Call<readonly [string], void>>>()

    const load = Spy.effect((_id: string) => read)
    expect(Spy.awaitExit(load, (exit) => {
      expect(exit).type.toBe<Exit.Exit<number, string>>()
      return true
    })).type.toBe<Effect.Effect<Exit.Exit<number, string>>>()
    expect(Spy.awaitExit(Spy.effect(read), Exit.isFailure)).type.toBe<Effect.Effect<Exit.Failure<number, string>>>()
  })
})
