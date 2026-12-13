import { Data, Effect, Exit, Request, RequestResolver, Schema } from "effect"
import type { Scope } from "effect"
import { Persistable, type Persistence } from "effect/persistence"
import { describe, expect, it } from "tstyche"

class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {}) {}

class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {}) {}

class UnpersistedError extends Data.TaggedError("UnpersistedError")<{}> {}

class GetUser extends Persistable.Class<{ payload: { id: string } }>()("GetUser", {
  primaryKey: ({ id }) => id,
  success: Schema.String,
  error: NotFound
}) {}

class GetPost extends Persistable.Class<{ payload: { id: string } }>()("GetPost", {
  primaryKey: ({ id }) => id,
  success: Schema.Number,
  error: Forbidden
}) {}

class GetName extends Persistable.Class()("GetName", {
  primaryKey: () => "name",
  success: Schema.String
}) {}

class ExtraErrorRequest extends Persistable.Class<{
  payload: { id: string }
  requestError: Persistence.PersistenceError | Schema.SchemaError | UnpersistedError
}>()("ExtraErrorRequest", {
  primaryKey: ({ id }) => id,
  success: Schema.String,
  error: NotFound
}) {}

class CrossMemberErrorRequest extends Persistable.Class<{
  payload: { id: string }
  requestError: Persistence.PersistenceError | Schema.SchemaError | Forbidden
}>()("CrossMemberErrorRequest", {
  primaryKey: ({ id }) => id,
  success: Schema.String,
  error: NotFound
}) {}

class PlainRequest extends Request.Class<{ id: string }, string, NotFound> {}

declare const mixedResolver: RequestResolver.RequestResolver<GetUser | GetPost>
declare const mismatchedUnionResolver: RequestResolver.RequestResolver<CrossMemberErrorRequest | GetPost>
declare const nameResolver: RequestResolver.RequestResolver<GetName>
declare const extraErrorResolver: RequestResolver.RequestResolver<ExtraErrorRequest>
declare const plainResolver: RequestResolver.RequestResolver<PlainRequest>

describe("RequestResolver.persisted", () => {
  it("accepts Persistable requests with an error schema", () => {
    const resolver = RequestResolver.make<GetUser>((entries) =>
      Effect.sync(() => {
        for (const entry of entries) {
          entry.completeUnsafe(Exit.fail(new NotFound()))
        }
      })
    )

    expect(RequestResolver.persisted(resolver, { storeId: "users" })).type.toBe<
      Effect.Effect<RequestResolver.RequestResolver<GetUser>, never, Persistence.Persistence | Scope.Scope>
    >()

    expect(resolver.pipe(RequestResolver.persisted({ storeId: "users" }))).type.toBe<
      Effect.Effect<RequestResolver.RequestResolver<GetUser>, never, Persistence.Persistence | Scope.Scope>
    >()

    expect(
      resolver.pipe(
        RequestResolver.persisted({
          storeId: "users",
          timeToLive: (exit, request) => {
            expect(exit).type.toBe<Request.Result<GetUser>>()
            expect(request).type.toBe<GetUser>()
            return "1 minute"
          },
          staleWhileRevalidate: (exit, request) => {
            expect(exit).type.toBe<Request.Result<GetUser>>()
            expect(request).type.toBe<GetUser>()
            return false
          }
        })
      )
    ).type.toBe<
      Effect.Effect<RequestResolver.RequestResolver<GetUser>, never, Persistence.Persistence | Scope.Scope>
    >()
  })

  it("accepts unions of Persistable requests with different error schemas", () => {
    expect(RequestResolver.persisted(mixedResolver, { storeId: "mixed" })).type.toBe<
      Effect.Effect<RequestResolver.RequestResolver<GetUser | GetPost>, never, Persistence.Persistence | Scope.Scope>
    >()

    expect(mixedResolver.pipe(RequestResolver.persisted({ storeId: "mixed" }))).type.toBe<
      Effect.Effect<RequestResolver.RequestResolver<GetUser | GetPost>, never, Persistence.Persistence | Scope.Scope>
    >()
  })

  it("accepts Persistable requests without an error schema", () => {
    expect(RequestResolver.persisted(nameResolver, { storeId: "names" })).type.toBe<
      Effect.Effect<RequestResolver.RequestResolver<GetName>, never, Persistence.Persistence | Scope.Scope>
    >()
  })

  it("rejects non-Persistable requests and unpersisted request errors", () => {
    expect(RequestResolver.persisted).type.not.toBeCallableWith(plainResolver, { storeId: "plain" })
    expect(RequestResolver.persisted).type.not.toBeCallableWith(extraErrorResolver, { storeId: "extra" })
    expect(RequestResolver.persisted).type.not.toBeCallableWith(mismatchedUnionResolver, { storeId: "mismatched" })
    const persistMismatched = RequestResolver.persisted<CrossMemberErrorRequest | GetPost>({ storeId: "mismatched" })
    expect(persistMismatched).type.not.toBeCallableWith(mismatchedUnionResolver)
  })
})
