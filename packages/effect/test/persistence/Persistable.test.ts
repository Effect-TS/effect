import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Schema } from "effect"
import { Persistable } from "effect/persistence"

describe("Persistable", () => {
  it.effect("caches exitSchema by schema descriptor across fresh requests", () =>
    Effect.gen(function*() {
      class GetUser extends Persistable.Class<{ payload: { id: number } }>()("GetUser", {
        primaryKey: (req) => `GetUser:${req.id}`,
        success: Schema.Struct({ id: Schema.Number, name: Schema.String }),
        error: Schema.String
      }) {}

      class OtherRequest extends Persistable.Class<{ payload: { id: number } }>()("OtherRequest", {
        primaryKey: (req) => `OtherRequest:${req.id}`,
        success: Schema.Struct({ id: Schema.Number, name: Schema.String }),
        error: Schema.String
      }) {}

      const req1 = new GetUser({ id: 1 })
      const req2 = new GetUser({ id: 2 })
      const other = new OtherRequest({ id: 1 })

      assert.strictEqual(Persistable.exitSchema(req1), Persistable.exitSchema(req2))
      assert.notStrictEqual(Persistable.exitSchema(req1), Persistable.exitSchema(other))

      const exit = Exit.succeed({ id: 1, name: "Ada" })
      const encoded = yield* Persistable.serializeExit(req1, exit)
      assert.deepStrictEqual(yield* Persistable.deserializeExit(req2, encoded), exit)
    }))
})
