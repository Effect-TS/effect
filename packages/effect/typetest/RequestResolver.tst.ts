import { type Effect, type Request, RequestResolver, Schema, type Scope } from "effect"
import { Persistable, type Persistence } from "effect/persistence"
import { describe, expect, it } from "tstyche"

describe("persisted", () => {
  type Persisted<A extends Request.Any> = Effect.Effect<
    RequestResolver.RequestResolver<A>,
    never,
    Persistence.Persistence | Scope.Scope
  >
  const options = { storeId: "users" }

  class GetUser extends Persistable.Class()("GetUser", {
    primaryKey: () => "user",
    success: Schema.String,
    error: Schema.Literal("NotFound")
  }) {}
  class GetName extends Persistable.Class()("GetName", {
    primaryKey: () => "name",
    success: Schema.String
  }) {}

  it("adds no errors to the request", () => {
    expect<Request.Error<GetUser>>().type.toBe<"NotFound">()
    expect<Request.Error<GetName>>().type.toBe<never>()
  })

  it("accepts requests with declared errors", () => {
    const resolver = RequestResolver.fromFunction<GetUser>(() => "Alice")

    expect(RequestResolver.persisted(resolver, options)).type.toBe<Persisted<GetUser>>()
    expect(resolver.pipe(RequestResolver.persisted(options))).type.toBe<Persisted<GetUser>>()
  })

  it("accepts request unions", () => {
    const resolver = RequestResolver.fromFunction<GetUser | GetName>(() => "Alice")

    expect(RequestResolver.persisted(resolver, options)).type.toBe<Persisted<GetUser | GetName>>()
    expect(resolver.pipe(RequestResolver.persisted(options))).type.toBe<Persisted<GetUser | GetName>>()
  })

  it("accepts generic requests", () => {
    const wrap = <A extends Request.Any & Persistable.Any>(resolver: RequestResolver.RequestResolver<A>) =>
      RequestResolver.persisted(resolver, options)

    expect(wrap(RequestResolver.fromFunction<GetUser>(() => "Alice"))).type.toBe<Persisted<GetUser>>()
  })
})
