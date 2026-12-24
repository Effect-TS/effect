import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Persistable } from "effect/persistence"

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

    assert.strictEqual(
      Persistable.exitSchema(new GetUser({ id: 1 })),
      Persistable.exitSchema(new GetUser({ id: 2 }))
    )
    assert.notStrictEqual(
      Persistable.exitSchema(new GetUser({ id: 1 })),
      Persistable.exitSchema(new OtherRequest({ id: 1 }))
    )
  })
})
