import { describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Persistable } from "effect/persistence"
import { Assert } from "effect/testing"

describe("Persistable", () => {
  it("caches exitSchema by schema descriptor across fresh requests", () => {
    const success = Schema.Struct({ id: Schema.Number, name: Schema.String })
    const error = Schema.String

    class GetUser extends Persistable.Class<{ payload: { id: number } }>()("GetUser", {
      primaryKey: (req) => `GetUser:${req.id}`,
      success,
      error
    }) {}

    class OtherRequest extends Persistable.Class<{ payload: { id: number } }>()("OtherRequest", {
      primaryKey: (req) => `OtherRequest:${req.id}`,
      success,
      error
    }) {}

    Assert.strictEquals(
      Persistable.exitSchema(new GetUser({ id: 1 })),
      Persistable.exitSchema(new GetUser({ id: 2 }))
    )
    Assert.notStrictEquals(
      Persistable.exitSchema(new GetUser({ id: 1 })),
      Persistable.exitSchema(new OtherRequest({ id: 1 }))
    )
  })
})
