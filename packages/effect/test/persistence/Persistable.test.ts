import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { Persistable } from "effect/persistence"

class User extends Persistable.Class<{ payload: { id: number } }>()("User", {
  primaryKey: (user) => String(user.id),
  success: Schema.Struct({ name: Schema.String })
}) {}

describe("Persistable", () => {
  it("exitSchema is shared by every request of a class", () => {
    assert.strictEqual(
      Persistable.exitSchema(new User({ id: 1 })),
      Persistable.exitSchema(new User({ id: 2 }))
    )
  })
})
