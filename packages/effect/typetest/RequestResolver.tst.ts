import { type Effect, RequestResolver, Schema, type Scope } from "effect"
import { Persistable, type Persistence } from "effect/persistence"
import { describe, expect, it } from "tstyche"

describe("persisted", () => {
  it("accepts requests with declared errors", () => {
    class GetUser extends Persistable.Class()("GetUser", {
      primaryKey: () => "user",
      success: Schema.String,
      error: Schema.Literal("NotFound")
    }) {}

    const resolver = RequestResolver.fromFunction<GetUser>(() => "Alice")
    const options = { storeId: "users" }
    type Cached = Effect.Effect<typeof resolver, never, Persistence.Persistence | Scope.Scope>

    expect(RequestResolver.persisted(resolver, options)).type.toBe<Cached>()
    expect(resolver.pipe(RequestResolver.persisted(options))).type.toBe<Cached>()
  })

  it("rejects requests that cannot fail with persistence errors", () => {
    class GetUser extends Persistable.Class<{ payload: {}; requestError: never }>()("GetUser", {
      primaryKey: () => "user",
      success: Schema.String
    }) {}

    const resolver = RequestResolver.fromFunction<GetUser>(() => "Alice")
    const options = { storeId: "users" }

    // @ts-expect-error The request error must include PersistenceError and SchemaError
    RequestResolver.persisted(resolver, options)
    // @ts-expect-error The request error must include PersistenceError and SchemaError
    resolver.pipe(RequestResolver.persisted(options))
  })
})
