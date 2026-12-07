import { Context, Effect, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import { describe, expect, it } from "tstyche"

class Clock extends Context.Service<Clock, { readonly now: number }>()("Clock") {}

describe("Mount.make", () => {
  it("takes beforeCommit only for a body that requires no services", () => {
    expect(Mount.make).type.not.toBeCallableWith(
      "Timed",
      { args: {}, beforeCommit: true },
      () =>
        Effect.gen(function*() {
          yield* Clock
          return Component.noop
        })
    )
    expect(Mount.make).type.toBeCallableWith(
      "Timed",
      { args: {} },
      () =>
        Effect.gen(function*() {
          yield* Clock
          return Component.noop
        })
    )
  })
})

describe("Mount.node", () => {
  it("issues a mount that takes no args, which Mount.run still runs", () => {
    const Mark = Mount.node("Mark", (_node: { readonly id: string }) => Effect.succeed(0))
    expect(Mark).type.toBeCallableWith()
    expect(Mark).type.not.toBeCallableWith({ color: "red" })
    expect(Mount.run).type.toBeCallableWith(Mark, {
      node: { id: "a" },
      args: {},
      send: (result: number) => Effect.log(result)
    })
  })
})

describe("Mount.run", () => {
  it("types args, changes and results by the mount's definition", () => {
    const Track = Mount.make("Track", { args: { n: Schema.Number } }, () => Effect.succeed<string | number>(0))
    expect(Mount.run).type.toBeCallableWith(Track, {
      node: null,
      args: { n: 0 },
      changes: Stream.make({ n: 1 }),
      send: (result: string | number) => Effect.log(result)
    })
    expect(Mount.run).type.not.toBeCallableWith(Track, {
      node: null,
      args: { n: 0 },
      changes: Stream.make({ n: "1" }),
      send: (result: string | number) => Effect.log(result)
    })
    expect(Mount.run).type.not.toBeCallableWith(Track, {
      node: null,
      args: { n: 0 },
      send: (result: number) => Effect.log(result.toFixed())
    })
  })
})
