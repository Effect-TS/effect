import type { Cause, Queue } from "effect"
import { Context, Deferred, Effect, Schema, Stream } from "effect"
import type * as Layer from "effect/Layer"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcMiddleware from "effect/rpc/RpcMiddleware"
import { describe, expect, it } from "tstyche"

class Db extends Context.Service<Db, {
  readonly value: string
}>()("Db") {}

class Metrics extends Context.Service<Metrics, {
  readonly value: string
}>()("Metrics") {}

const GetUser = Rpc.make("GetUser", { success: Schema.String })
const UpdateUser = Rpc.make("UpdateUser", { success: Schema.String })
const Group = RpcGroup.make(GetUser, UpdateUser)

class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {}) {}
class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}
class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {}) {}
class Unknown extends Schema.TaggedError<Unknown>()("Unknown", {}) {}
class ClientFailure extends Schema.TaggedError<ClientFailure>()("ClientFailure", {}) {}

class CurrentUser extends Context.Service<CurrentUser, {
  readonly id: string
}>()("CurrentUser") {}

class Session extends RpcMiddleware.Service<Session, {
  provides: CurrentUser
  requires: Metrics
}>()("Session") {}

const Profile = Rpc.make("Profile", { success: Schema.String }).middleware(Session)
const Feed = Rpc.make("Feed", { success: Schema.String, stream: true })
const SessionGroup = RpcGroup.make(Profile, Feed)

class Authn extends RpcMiddleware.Service<Authn, { clientError: ClientFailure }>()("Authn", { error: Unauthorized }) {}
class Authz extends RpcMiddleware.Service<Authz>()("Authz", { error: Forbidden }) {}

const Find = Rpc.make("Find", { success: Schema.String, error: NotFound })
const Events = Rpc.make("Events", { success: Schema.String, error: NotFound, stream: true })
const GuardedGroup = RpcGroup.make(Find, Events).middleware(Authn).middleware(Authz)

type GuardedError = NotFound | Unauthorized | Forbidden
declare const find: Effect.Effect<string, GuardedError>
declare const events: Stream.Stream<string, GuardedError>
declare const feedQueue: Effect.Effect<Queue.Dequeue<string, Cause.Done>>
declare const eventsQueue: Effect.Effect<Queue.Dequeue<string, GuardedError | Cause.Done>, GuardedError>

describe("RpcGroup", () => {
  it("toLayer includes handler dependencies in layer services", () => {
    const layer = Group.toLayer({
      GetUser: () => Db.use((db) => Effect.succeed(db.value)),
      UpdateUser: () => Db.use((db) => Effect.succeed(db.value))
    })

    type HasExpectedServices = [Layer.Services<typeof layer>] extends [Db] ?
      ([Db] extends [Layer.Services<typeof layer>] ? true : false) :
      false

    expect<HasExpectedServices>().type.toBe<true>()
  })

  it("toLayer includes handler dependencies from effect-built handlers", () => {
    const layer = Group.toLayer(Effect.succeed({
      GetUser: () => Db.use((db) => Effect.succeed(db.value)),
      UpdateUser: () => Db.use((db) => Effect.succeed(db.value))
    }))

    type HasExpectedServices = [Layer.Services<typeof layer>] extends [Db] ?
      ([Db] extends [Layer.Services<typeof layer>] ? true : false) :
      false

    expect<HasExpectedServices>().type.toBe<true>()
  })

  it("toLayerHandler includes handler dependencies in layer services", () => {
    const layer = Group.toLayerHandler("GetUser", () => Metrics.use((metrics) => Effect.succeed(metrics.value)))

    type HasExpectedServices = [Layer.Services<typeof layer>] extends [Metrics] ?
      ([Metrics] extends [Layer.Services<typeof layer>] ? true : false) :
      false

    expect<HasExpectedServices>().type.toBe<true>()
  })

  describe("handler services", () => {
    it("removes services provided by middleware only from the rpc it applies to", () => {
      const layer = SessionGroup.toLayer({
        Profile: () => CurrentUser.use((user) => Db.use((db) => Effect.succeed(user.id + db.value))),
        Feed: () => Stream.fromEffect(CurrentUser.use((user) => Effect.succeed(user.id)))
      })

      expect<Layer.Services<typeof layer>>().type.toBe<Db | Metrics | CurrentUser>()
    })

    it("applies group middleware services to every handler", () => {
      const layer = RpcGroup.make(Rpc.make("Account", { success: Schema.String }), Feed).middleware(Session).toLayer({
        Account: () => CurrentUser.use((user) => Db.use((db) => Effect.succeed(user.id + db.value))),
        Feed: () => Stream.fromEffect(CurrentUser.use((user) => Effect.succeed(user.id)))
      })

      expect<Layer.Services<typeof layer>>().type.toBe<Db | Metrics>()
    })

    it("includes services of streaming handlers", () => {
      const fromStream = SessionGroup.toLayer({
        Profile: () => Effect.succeed("profile"),
        Feed: () => Stream.fromEffect(Db.use((db) => Effect.succeed(db.value)))
      })
      const fromQueue = SessionGroup.toLayer({
        Profile: () => Effect.succeed("profile"),
        Feed: () => Db.use(() => feedQueue)
      })

      expect<Layer.Services<typeof fromStream>>().type.toBe<Metrics | Db>()
      expect<Layer.Services<typeof fromQueue>>().type.toBe<Metrics | Db>()
    })

    it("removes Scope from handler services", () => {
      const layer = SessionGroup.toLayer({
        Profile: () => Effect.as(Effect.scope, "profile"),
        Feed: () => Stream.fromEffect(Effect.as(Effect.scope, "feed"))
      })

      expect<Layer.Services<typeof layer>>().type.toBe<Metrics>()
    })

    it("toLayerHandler removes services provided by middleware", () => {
      const layer = SessionGroup.toLayerHandler("Profile", () => CurrentUser.use((user) => Effect.succeed(user.id)))

      expect<Layer.Services<typeof layer>>().type.toBe<Metrics>()
    })

    it("toLayerHandler includes handler dependencies for a union of tags", () => {
      const tag = "Ping" as "Ping" | "Pong"
      const layer = RpcGroup.make(Rpc.make("Ping"), Rpc.make("Pong"))
        .toLayerHandler(tag, () => Db.use(() => Effect.void))
      const guardedLayer = RpcGroup.make(Rpc.make("Ping"), Rpc.make("Pong").middleware(Session))
        .toLayerHandler(tag, () => CurrentUser.use(() => Effect.void))

      expect<Layer.Services<typeof layer>>().type.toBe<Db>()
      expect<Layer.Services<typeof guardedLayer>>().type.toBe<CurrentUser | Metrics>()
    })

    it("keeps the exported service types assignable for generic callers", () => {
      const toLayer = <R extends Rpc.Any, Handlers extends RpcGroup.HandlersFrom<R>>(
        group: RpcGroup.RpcGroup<R>,
        handlers: Handlers
      ): Layer.Layer<Rpc.ToHandler<R>, never, RpcGroup.HandlersServices<R, Handlers>> =>
        group.toLayer<Handlers, never, never>(handlers)
      const toLayerHandler = <
        R extends Rpc.Any,
        const Tag extends R["_tag"],
        Handler extends RpcGroup.HandlerFrom<R, Tag>
      >(
        group: RpcGroup.RpcGroup<R>,
        tag: Tag,
        handler: Handler
      ): Layer.Layer<Rpc.Handler<Tag>, never, RpcGroup.HandlerServices<R, Tag, Handler>> =>
        group.toLayerHandler<Tag, Handler, never, never>(tag, handler)

      const layer = toLayer(SessionGroup, {
        Profile: () => CurrentUser.use((user) => Effect.succeed(user.id)),
        Feed: () => Stream.make("feed")
      })
      const handlerLayer = toLayerHandler(SessionGroup, "Profile", () => Db.use((db) => Effect.succeed(db.value)))

      expect<Layer.Services<typeof layer>>().type.toBe<Metrics>()
      expect<Layer.Services<typeof handlerLayer>>().type.toBe<Db | Metrics>()
    })

    it("keeps middleware requirements for generic groups", <R extends Rpc.Any>() => {
      type Handlers = { readonly Ping: () => Effect.Effect<void> }

      expect<Layer.Layer<Rpc.ToHandler<R>, never, RpcGroup.HandlersServices<R, Handlers>>>().type.not
        .toBeAssignableTo<Layer.Layer<Rpc.ToHandler<R>>>()
    })

    it("keeps middleware requirements of known rpcs next to a generic rpc", () => {
      const layer = RpcGroup.make(Profile).toLayer({ Profile: () => Effect.succeed("profile") })
      const register = <Tag extends string>(
        _extra: Rpc.Rpc<Tag>
      ): Layer.Layer<
        Rpc.Handler<"Profile">,
        never,
        RpcGroup.HandlersServices<typeof Profile | Rpc.Rpc<Tag>, { readonly Profile: () => Effect.Effect<string> }>
      > => layer
      const registerGuarded = <Tag extends string>(
        _extra: Rpc.Rpc<Tag, Schema.Void, Schema.Void, Schema.Never, typeof Session>
      ): Layer.Layer<
        Rpc.Handler<"Profile">,
        never,
        RpcGroup.HandlersServices<
          typeof Profile | Rpc.Rpc<Tag, Schema.Void, Schema.Void, Schema.Never, typeof Session>,
          { readonly Profile: () => Effect.Effect<string> }
        >
      > => layer

      expect(register).type.not.toRaiseError()
      expect(registerGuarded).type.not.toRaiseError()
    })

    it("keeps services of known rpcs next to generic middleware", () => {
      const ping = <M extends RpcMiddleware.AnyService>(
        mw: M
      ): Layer.Layer<Rpc.Handler<"Ping">, never, Db> =>
        RpcGroup.make(Rpc.make("Ping"), Rpc.make("Other").middleware(mw))
          .toLayerHandler("Ping", () => Db.use(() => Effect.void))
      const guarded = <M extends RpcMiddleware.AnyService>(
        mw: M
      ): Layer.Layer<Rpc.Handler<"Ping">, never, RpcMiddleware.Requires<M["Identifier"]>> =>
        RpcGroup.make(Rpc.make("Ping").middleware(mw)).toLayer({ Ping: () => Effect.void })

      expect(ping).type.not.toRaiseError()
      expect(guarded).type.not.toRaiseError()
    })

    it("HandlerServices resolves requirements for a generic rpc", () => {
      type Handler = () => Effect.Effect<void, never, Db>
      const run = <Tag extends string>(
        _rpc: Rpc.Rpc<Tag>,
        handler: Handler
      ): Effect.Effect<void, never, RpcGroup.HandlerServices<Rpc.Rpc<Tag>, Tag, Handler>> => handler()

      expect(run(Rpc.make("Ping"), () => Db.use(() => Effect.void))).type.toBe<Effect.Effect<void, never, Db>>()
    })
  })

  it("omit removes an rpc", () => {
    const group = Group.omit("GetUser")
    type Tags = RpcGroup.Rpcs<typeof group>["_tag"]
    expect<Tags>().type.toBe<"UpdateUser">()
  })

  describe("handler errors", () => {
    it("toLayer accepts handlers failing with rpc and middleware errors", () => {
      expect(GuardedGroup.toLayer).type.toBeCallableWith({ Find: () => find, Events: () => events })
      expect(GuardedGroup.toLayer).type.toBeCallableWith({
        Find: () => Deferred.make<string, NotFound>(),
        Events: () => eventsQueue
      })
    })

    it("toLayer rejects errors not declared by the rpc or its server middleware", () => {
      expect(GuardedGroup.toLayer).type.not.toBeCallableWith({
        Find: () => Effect.fail(new Unknown()),
        Events: () => events
      })
      expect(GuardedGroup.toLayer).type.not.toBeCallableWith({
        Find: () => Effect.fail(new ClientFailure()),
        Events: () => events
      })
      expect(RpcGroup.make(Find).toLayer).type.not.toBeCallableWith({
        Find: () => Effect.fail(new Unauthorized())
      })
    })
  })
})
