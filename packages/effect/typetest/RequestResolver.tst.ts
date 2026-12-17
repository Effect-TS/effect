import { type Effect, RequestResolver, Schema, type Scope } from "effect"
import { Persistable, type Persistence } from "effect/persistence"
import { expect, it } from "tstyche"

it("persisted accepts requests with declared errors", () => {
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
