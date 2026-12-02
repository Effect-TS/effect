import { type Effect, Schema } from "effect"
import type { Entity, Envelope } from "effect/cluster"
import { Rpc } from "effect/rpc"
import { describe, expect, it } from "tstyche"

const AddItem = Rpc.make("AddItem", { success: Schema.String })
const Watch = Rpc.make("Watch", { success: Schema.Number, stream: true })

describe("Entity", () => {
  it("accepts a single-RPC request in Replier.withParentSpan", () => {
    const replier = {} as Entity.Replier<typeof AddItem | typeof Watch>
    const request = {} as Envelope.Request<typeof AddItem>
    const effect = {} as Effect.Effect<string, Error, "dep">

    expect(effect.pipe(replier.withParentSpan(request))).type.toBe<Effect.Effect<string, Error, "dep">>()
  })
})
