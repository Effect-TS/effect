import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Option, Schema, Stream } from "effect"
import { KeyValueStore } from "effect/persistence"
import { AsyncResult } from "effect/reactivity"
import { TestClock } from "effect/testing"
import {
  Command,
  Component,
  MessageLog,
  Query,
  QueryEntity,
  QueryPersistence,
  Renderer,
  Route,
  Router
} from "effect/ui"
import { Story, TestHost, TestQuery } from "effect/ui/testing"

const Album = QueryEntity.make("Album", {
  schema: Schema.Struct({ id: Schema.String, title: Schema.String, copies: Schema.Number }),
  key: "id"
})
const Card = QueryEntity.pick(Album, "copies")
const a = { id: "a", title: "A", copies: 1 }
const b = { id: "b", title: "B", copies: 2 }
const held = { ...a, copies: 0, title: "Confirmed" }
const hold = QueryEntity.patch(Album, "a", { copies: (n) => n - 1 })
const albumA = QueryEntity.record(Album, "a")
const confirmed = QueryEntity.set(Album, held)

class Detail extends Query.Service<Detail>()("Detail", {
  success: Album,
  error: Schema.String,
  persist: true,
  staleTime: "1 minute"
}) {}
class Search extends Query.Service<Search>()("Search", {
  args: { q: Schema.String },
  success: Schema.Array(Card),
  staleTime: "1 minute"
}) {}
class Available extends Query.Service<Available>()("Available", {
  success: Schema.Array(Album),
  staleTime: "1 minute"
}) {}
class Catalog extends Query.Service<Catalog>()("Catalog", {
  args: { page: Schema.Number },
  success: Schema.Array(Album),
  error: Schema.String,
  staleTime: "1 minute",
  clearOnInvalidate: true,
  persist: true
}) {}
const detailLayer = Detail.toLayer(() => Effect.succeed(a))
const searchLayer = Search.toLayer(({ q }) => Effect.succeed([{ id: q, copies: q === "a" ? 1 : 2 }]))
const first = { page: 1 }
const second = { page: 2 }
const persistence = QueryPersistence.layerKvs({ prefix: "shop", maxAge: "7 days" })
const session = Query.layer().pipe(Layer.provide(persistence))

class Hold extends Command.Service<Hold>()("Hold", {
  args: { fail: Schema.Boolean },
  success: Album,
  error: Schema.String,
  optimistic: () => [hold],
  writes: (album) => [QueryEntity.set(Album, album)],
  invalidates: () => [Available]
}) {}

const Shop = Component.define({
  name: "Shop",
  model: Schema.String,
  message: Schema.Literals(["hold", "fail", "done", "failed"]),
  queries: {
    detail: { query: Detail, args: () => ({}) },
    search: { query: Search, args: () => ({ q: "a" }) },
    other: { query: Search, args: () => ({ q: "b" }) },
    available: { query: Available, args: () => ({}) }
  }
}).make({
  init: () => "ready",
  update: ($, message) =>
    message === "done" || message === "failed" ?
      message :
      $.run(
        Hold.make({ fail: message === "fail" }).pipe(
          Command.match({ onSuccess: () => "done" as const, onFailure: () => "failed" as const }),
          Command.afterRefetch("Infinity")
        )
      ),
  view: (h, model) => {
    const { detail, search, available } = h.queries
    return h.text(
      AsyncResult.isSuccess(detail) && AsyncResult.isSuccess(search) && AsyncResult.isSuccess(available)
        ? [detail.value.copies, search.value[0].copies, available.value[0].title, model].join("/")
        : "loading"
    )
  }
})

const tick = TestHost.settle.pipe(Effect.andThen(TestClock.adjust(10)), Effect.andThen(TestHost.settle))

// Issue a real Command against the same cache that TestQuery observes.
const cacheLayer = TestQuery.layer().pipe(Layer.provideMerge(TestHost.layer()))
const save = Effect.fnUntraced(function*(options: {
  readonly write?: Query.Write
  readonly optimistic?: ReadonlyArray<Query.Patch>
  readonly invalidates?: Query.Target
  readonly delay?: number
  readonly fail?: boolean
}) {
  class Save extends Command.Service<Save>()("Save", {
    error: Schema.String,
    optimistic: () => options.optimistic ?? [],
    invalidates: () => options.invalidates ? [options.invalidates] : [],
    writes: () => options.write ? [options.write] : []
  }) {}
  const ignore = () => Component.noop
  const Editor = Component.define({ name: "Editor", model: Schema.Null, message: Schema.Never }).make({
    init: ($) => $.set(null).run(Save.make().pipe(Command.match({ onFailure: ignore, onSuccess: ignore }))),
    update: {},
    view: (h) => h.text("")
  })
  const response = options.fail ? Effect.fail("offline") : Effect.void
  yield* TestHost.mount(Component.provide(Editor, Layer.succeed(Query.Cache, yield* Query.Cache)), {}).pipe(
    Effect.provide(Save.toLayer(() => options.delay ? Effect.delay(response, options.delay) : response))
  )
  yield* TestHost.settle
})

describe("QueryEntity", () => {
  it.effect("traces rollback and confirmation on each reader, then waits for replacement membership", () => {
    let sold = false
    const layers = Layer.mergeAll(
      detailLayer,
      searchLayer,
      Available.toLayer(() => Effect.as(Effect.sleep(10), [sold ? b : a])),
      Hold.toLayer(Effect.fnUntraced(function*({ fail }) {
        yield* Effect.sleep(10)
        if (fail) return yield* Effect.fail("no")
        sold = true
        return held
      }))
    )
    return Effect.gen(function*() {
      const shop = Component.provide(Shop, Layer.succeed(Query.Cache, yield* Query.Cache))
      const root = yield* TestHost.mount(shop, {})
      yield* tick
      root.send("fail")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "0/0/A/ready")
      // A reader that mounts mid-hold is told which Command patched its first result.
      const late = yield* TestHost.mount(shop, {})
      yield* TestHost.settle
      const observed = late.log().flatMap((e) =>
        e._tag === "QueryChanged" && e.run?.phase === "optimistic" ? [e.run.issued] : []
      )
      yield* tick
      assert.strictEqual(root.text(), "1/1/A/failed")
      yield* tick
      root.send("hold")
      yield* tick
      assert.strictEqual(root.text(), "0/0/Confirmed/failed")
      yield* tick
      assert.strictEqual(root.text(), "0/0/B/done")
      const encoder = MessageLog.makeEncoder()
      const log = root.log().map((entry) => Schema.decodeUnknownSync(MessageLog.Wire)(encoder.encode(entry)))
      const [failed, succeeded] = log.filter((e) => e._tag === "CommandStarted")
      const failure = { ...failed.issued, session: failed.session }
      const success = { ...succeeded.issued, session: succeeded.session }
      assert.includeDeepMembers(observed, [failure])
      const changed = log.flatMap((e) =>
        e._tag === "QueryChanged" && e.run ? [[e.name, e.run.phase, e.run.issued]] : []
      )
      for (const name of ["available", "detail", "search"]) {
        assert.includeDeepMembers(changed, [
          [name, "optimistic", failure],
          [name, "rollback", failure],
          [name, "optimistic", success],
          [name, "write", success]
        ])
      }
      assert.isFalse(changed.some(([name]) => name === "other"))
      const replay = Story.fromLog(Shop, log)
      assert.isUndefined(replay.divergence)
      assert.strictEqual(replay.model, "done")
    }).pipe(Effect.provide(layers), Effect.provide(cacheLayer))
  })

  it("a Story rolls back a failed hold and waits for the invalidated record on retry", () => {
    class Reserve extends Command.Service<Reserve>()("Reserve", {
      error: Schema.String,
      optimistic: () => [hold],
      invalidates: () => [albumA]
    }) {}
    const Page = Component.define({
      name: "Page",
      model: Schema.String,
      message: Schema.Literals(["hold", "done", "failed"]),
      queries: { detail: { query: Detail, args: () => ({}) } }
    }).make({
      init: () => "ready",
      update: ($, message) =>
        message === "hold" ?
          $.run(
            Reserve.make().pipe(
              Command.match({ onSuccess: () => "done" as const, onFailure: () => "failed" as const }),
              Command.afterRefetch("Infinity")
            )
          ) :
          message,
      view: (h) => h.text("")
    })
    const story = Story.start(Page, {}).loaded("detail", a).send("hold")
    story.loaded("detail", { ...a, copies: 0 }, { patched: true }).fail(Reserve, "offline").loaded("detail", a)
    assert.strictEqual(story.model, "failed")
    story.loadFailed("detail", "offline").send("hold")
    assert.throws(() => story.loaded("detail", a), /under the optimistic patch/)
    story.resolve(Reserve, Component.noop)
    assert.strictEqual(story.model, "failed")
    story.loaded("detail", held).expectNone()
    assert.strictEqual(story.model, "done")
  })

  it("updates a nested class through Option, tuples and nullable fields without touching another tenant", () => {
    class Artist extends Schema.Class<Artist>("Artist")({
      tenant: Schema.String,
      id: Schema.String,
      name: Schema.String,
      plays: Schema.optionalKey(Schema.Number).pipe(Schema.withConstructorDefault(Effect.succeed(7)))
    }) {
      label() {
        return this.name.toUpperCase()
      }
    }
    const artist = QueryEntity.make("Artist", { schema: Artist, key: ["tenant", "id"] })
    class Credits extends Query.Service<Credits>()("Credits", {
      success: Schema.Tuple([
        Schema.Option(artist),
        Schema.Array(Schema.Struct({ artist: Schema.optional(Schema.NullOr(artist)) }))
      ]),
      staleTime: 0
    }) {}
    const first = Schema.decodeUnknownSync(Artist)({ tenant: "1", id: "a", name: "old" })
    const other = new Artist({ tenant: "2", id: "a", name: "old" })
    const rows = [{ artist: first }, { artist: other }, {}, { artist: null }]
    const [one, many] = Query.applyPatches(
      [QueryEntity.patch(artist, ["1", "a"], { name: () => "new" })],
      Credits,
      {},
      [Option.some(first), rows]
    )
    assert.strictEqual(Option.getOrThrow(one).label(), "NEW")
    assert.isFalse("plays" in Option.getOrThrow(one))
    assert.strictEqual(many[0].artist?.label(), "NEW")
    assert.strictEqual(many[1], rows[1])
    assert.strictEqual(first.name, "old")
  })

  it.effect("a late search sees repeated patches and rolls them back together after another hold succeeds", () =>
    Effect.gen(function*() {
      const args = { q: "a" }
      const cards = Effect.map(TestQuery.entry(Search, args), (entry) => AsyncResult.getOrThrow(entry!.view))
      yield* save({ optimistic: [hold, hold], fail: true, delay: 20 })
      yield* Search.get(args)
      assert.deepStrictEqual(yield* cards, [{ id: "a", copies: 2 }])
      yield* save({ optimistic: [hold], write: QueryEntity.set(Album, { ...held, copies: 2 }), delay: 10 })
      assert.deepStrictEqual(yield* cards, [{ id: "a", copies: 1 }])
      yield* tick
      assert.deepStrictEqual(yield* cards, [{ id: "a", copies: 0 }])
      yield* tick
      assert.deepStrictEqual(yield* cards, [{ id: "a", copies: 2 }])
    }).pipe(Effect.provide(Layer.merge(cacheLayer, Search.toLayer(() => Effect.succeed([{ id: "a", copies: 4 }]))))))

  it.effect("a confirmation supersedes successful holds even when one finishes later without a write", () =>
    Effect.gen(function*() {
      yield* Detail.get({})
      const read = Effect.map(TestQuery.entry(Detail, {}), (entry) => AsyncResult.getOrThrow(entry!.view))
      yield* save({ optimistic: [hold] })
      assert.strictEqual((yield* read).copies, 2)
      yield* save({ optimistic: [hold], delay: 10 })
      const saved = { ...held, copies: 1 }
      yield* save({ write: QueryEntity.set(Album, saved) })
      assert.deepStrictEqual(yield* read, held)
      yield* Search.get({ q: "a" })
      yield* tick
      assert.deepStrictEqual(yield* read, saved)
      assert.isFalse((yield* TestQuery.entry(Search, { q: "a" }))!.patched)
    }).pipe(Effect.provide(Layer.mergeAll(
      cacheLayer,
      Detail.toLayer(() => Effect.succeed({ ...a, copies: 3 })),
      searchLayer
    ))))

  it.effect("rolling back B leaves A's confirmation and the catalog's original expiry intact", () =>
    Effect.gen(function*() {
      yield* Available.get({})
      yield* TestClock.adjust("61 seconds")
      yield* save({ optimistic: [hold], write: confirmed, delay: 10 })
      yield* save({ optimistic: [QueryEntity.patch(Album, "b", { copies: (n) => n - 1 })], fail: true })
      yield* tick
      const entry = (yield* TestQuery.entry(Available, {}))!
      assert.deepStrictEqual(AsyncResult.getOrThrow(entry.stored), [held, b])
      assert.isTrue(entry.stale)
    }).pipe(Effect.provide(Layer.merge(cacheLayer, Available.toLayer(() => Effect.succeed([a, b]))))))

  it.effect("an older album write preserves a newer artist rename on both albums", () => {
    // A schema check on either side of the annotation must preserve identity.
    const named = Schema.makeFilter((artist: { readonly name: string }) => artist.name.length > 0)
    const Artist = QueryEntity.make("Artist", {
      schema: Schema.Struct({ id: Schema.String, name: Schema.String }).check(named),
      key: "id"
    })
    const Disc = QueryEntity.make("Disc", {
      schema: Schema.Struct({ ...Album.fields, artist: Artist.check(named) }),
      key: "id"
    })
    class Discs extends Query.Service<Discs>()("Discs", { success: Schema.Array(Disc), staleTime: "1 minute" }) {}
    const artist = { id: "x", name: "Old" }
    const renamed = { ...artist, name: "New" }
    const discs = [a, b].map((album) => ({ ...album, artist }))
    return Effect.gen(function*() {
      yield* Discs.get({})
      yield* save({ write: QueryEntity.set(Disc, { ...held, artist }), delay: 10 })
      yield* save({ write: QueryEntity.set(Artist, renamed) })
      yield* tick
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Discs.peek({})), [
        { ...held, artist: renamed },
        { ...b, artist: renamed }
      ])
    }).pipe(Effect.provide(Layer.merge(cacheLayer, Discs.toLayer(() => Effect.succeed(discs)))))
  })

  it.effect("record invalidation expires only matching results, including searches still loading", () =>
    Effect.gen(function*() {
      const matching = { q: "a" }
      const other = { q: "b" }
      yield* Detail.get({})
      yield* Search.prefetch(matching)
      yield* Search.prefetch(other)
      yield* Query.invalidate(albumA)
      yield* TestClock.adjust(10)
      assert.isTrue((yield* TestQuery.entry(Detail, {}))!.stale)
      assert.isTrue((yield* TestQuery.entry(Search, matching))!.stale)
      assert.isFalse((yield* TestQuery.entry(Search, other))!.stale)
    }).pipe(Effect.provide(Layer.mergeAll(
      TestQuery.layer(),
      detailLayer,
      Search.toLayer(({ q }) => Effect.as(Effect.sleep(10), [{ id: q, copies: 1 }]))
    ))))

  it.effect("record invalidation clears only matching persisted pages across reloads", () =>
    Effect.gen(function*() {
      yield* Effect.all([Catalog.get(first), Catalog.get(second), Detail.get({})]).pipe(Effect.provide(session))
      yield* Query.invalidate(albumA).pipe(Effect.provide(session))
      yield* Effect.gen(function*() {
        assert.deepStrictEqual(yield* Catalog.peek(first), AsyncResult.initial())
        assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Catalog.peek(second)), [b])
        assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Detail.peek({})), a)
      }).pipe(Effect.provide(session))
    }).pipe(
      Effect.provide(Catalog.toLayer(({ page }) => Effect.succeed([page === 1 ? a : b]))),
      Effect.provide(detailLayer),
      Effect.provide(KeyValueStore.layerMemory)
    ))

  it.effect("a write clears obsolete hydration and invalidation clears a different persisted copy", () =>
    Effect.gen(function*() {
      const Page = Component.define({ name: "Page", model: Schema.Null, message: Schema.Never }).make({
        init: () => null,
        update: {},
        view: (h) => h.text("")
      })
      const prefetch = Layer.effectDiscard(Effect.all([Catalog.prefetch(first), Detail.prefetch({})]))
      const { state } = yield* Renderer.prerender(Component.provide(Page, prefetch), {}).pipe(
        Effect.provide(Catalog.toLayer(() => Effect.succeed([b]))),
        Effect.provide(detailLayer)
      )
      yield* Catalog.get(first).pipe(Effect.provide(session))
      const hydrated = Layer.effect(
        Query.Cache,
        Effect.gen(function*() {
          let cache: Query.Cache["Service"]
          const client = Component.provide(Page, Layer.effectDiscard(Query.Cache.useSync((c) => (cache = c))))
          const { host } = yield* TestHost.TestHost
          const root = yield* Renderer.hydrate(client, { props: {}, container: host.createElement("root", {}), state })
          yield* TestHost.settle
          yield* root.adopted
          return cache!
        })
      ).pipe(Layer.provide(persistence))
      yield* Effect.gen(function*() {
        assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Catalog.peek(first)), [b])
        yield* save({ write: confirmed })
        assert.deepStrictEqual(yield* Detail.peek({}), AsyncResult.initial())
        yield* Query.invalidate(albumA)
        assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Catalog.peek(first)), [b])
      }).pipe(Effect.provide(hydrated), Effect.provide(TestHost.layer()))
      assert.deepStrictEqual(yield* Catalog.peek(first).pipe(Effect.provide(session)), AsyncResult.initial())
    }).pipe(
      Effect.provide(Catalog.toLayer(() => Effect.succeed([a]))),
      Effect.provide(KeyValueStore.layerMemory)
    ))

  it.effect("a write during refetch cannot restore a cleared page, even after a failed refresh", () => {
    let online = true
    return Effect.gen(function*() {
      yield* Effect.gen(function*() {
        yield* Catalog.get(first)
        yield* Catalog.get(second)
        online = false
        yield* TestClock.adjust("1 minute")
        yield* Effect.flip(Catalog.get(first))
        yield* Catalog.changes(second).pipe(Stream.runDrain, Effect.forkScoped({ startImmediately: true }))
        yield* Query.invalidate(albumA)
        yield* save({ write: QueryEntity.set(Album, { ...b, title: "Renamed" }) })
      }).pipe(Effect.scoped, Effect.provide(session))
      yield* Effect.gen(function*() {
        assert.deepStrictEqual(yield* Catalog.peek(first), AsyncResult.initial())
        assert.deepStrictEqual(yield* Catalog.peek(second), AsyncResult.initial())
      }).pipe(Effect.provide(session))
    }).pipe(
      Effect.provide(
        Catalog.toLayer(({ page }) =>
          online ? Effect.succeed([a, b]) : page === 1 ? Effect.fail("offline") : Effect.never
        )
      ),
      Effect.provide(KeyValueStore.layerMemory),
      Effect.provide(TestHost.layer())
    )
  })

  it.effect("reconciles the opening stream value after an optimistic hold and accepts subsequent updates", () => {
    class Open extends Query.StreamService<Open>()("Open", { success: Album }) {}
    const restocked = { ...a, copies: 5 }
    const stream = Stream.concat(
      Stream.fromEffect(Effect.as(Effect.sleep(1), a)),
      Stream.fromEffect(Effect.as(Effect.sleep(1), restocked))
    )
    return Effect.gen(function*() {
      const request = yield* Open.get({}).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Open.changes({}).pipe(Stream.runDrain, Effect.forkScoped({ startImmediately: true }))
      yield* save({ optimistic: [hold], write: confirmed })
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(yield* Fiber.join(request), held)
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Open.peek({})), restocked)
    }).pipe(Effect.provide(Layer.merge(cacheLayer, Open.toLayer(() => stream))))
  })

  it.effect("optimism, rollback and confirmation update the last success without clearing the failure", () => {
    let online = true
    return Effect.gen(function*() {
      yield* Detail.get({})
      online = false
      yield* TestClock.adjust("1 minute")
      yield* Effect.flip(Detail.get({}))
      const read = Effect.map(TestQuery.entry(Detail, {}), (entry) => Option.getOrThrow(AsyncResult.value(entry!.view)))
      yield* save({ optimistic: [hold], fail: true, delay: 10 })
      assert.deepStrictEqual(yield* read, { ...a, copies: 0 })
      yield* tick
      assert.deepStrictEqual(yield* read, a)
      yield* save({ write: confirmed })
      const result = yield* Detail.peek({})
      assert.isTrue(AsyncResult.isFailure(result))
      assert.deepStrictEqual(Option.getOrThrow(AsyncResult.value(result)), held)
    }).pipe(Effect.provide(Layer.merge(
      cacheLayer,
      Detail.toLayer(() => online ? Effect.succeed(a) : Effect.fail("offline"))
    )))
  })

  it.effect("Back skips an evicted album snapshot and a late response respects the intervening write", () => {
    const routes = Route.union({ Shop: Route.make("/"), Home: Route.make("/home") })
    const history = Router.memoryHistory("/")
    const App = Component.define({ name: "App", model: routes, message: routes }).make({
      init: () => routes.Shop(),
      update: (_, route) => route,
      subscriptions: ({ model }) => [Router.subscription(routes, model, (route) => route)],
      view: (h, route) => route._tag === "Shop" ? Shop(h, { key: "shop" }) : h.text("home")
    })
    return Effect.gen(function*() {
      const app = Component.provide(App, Layer.succeed(Query.Cache, yield* Query.Cache))
      const root = yield* TestHost.mount(app, {})
      yield* tick
      assert.strictEqual(root.text(), "1/1/A/ready")
      yield* (yield* Router.Router).navigate("/home")
      yield* TestHost.settle
      yield* TestClock.adjust("5 minutes")
      assert.isUndefined(yield* TestQuery.entry(Detail, {}))
      const request = yield* Detail.get({}).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* save({ write: confirmed })
      history.go(-1)
      yield* TestHost.settle
      assert.strictEqual(root.text(), "loading")
      yield* tick
      assert.deepStrictEqual(yield* Fiber.join(request), held)
      assert.isTrue((yield* TestQuery.entry(Detail, {}))!.stale)
    }).pipe(
      Effect.provide(Layer.mergeAll(
        Router.make({ routes, history }),
        Detail.toLayer(() => Effect.as(Effect.sleep(10), a)),
        searchLayer,
        Available.toLayer(() => Effect.succeed([a])),
        Hold.toLayer(() => Effect.never)
      )),
      Effect.provide(cacheLayer)
    )
  })

  it.effect("a partial write leaves only the larger selection stale and survives older answers", () =>
    Effect.gen(function*() {
      const args = { q: "a" }
      yield* Detail.get({})
      yield* Search.get(args)
      yield* save({ write: Detail.set({}, a), invalidates: Detail, delay: 10 })
      yield* save({ write: QueryEntity.set(Album, a), delay: 10 })
      yield* save({ write: QueryEntity.set(Card, { id: "a", copies: 0 }) })
      assert.isTrue((yield* TestQuery.entry(Detail, {}))!.stale)
      assert.isFalse((yield* TestQuery.entry(Search, args))!.stale)
      yield* tick
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Detail.peek({})), { ...a, copies: 0 })
    }).pipe(Effect.provide(Layer.mergeAll(cacheLayer, detailLayer, searchLayer))))

  it.effect("reports a record inside an unsupported wrapper at registration", () => {
    class ById extends Query.Service<ById>()("ById", {
      success: Schema.Record(Schema.String, Album),
      staleTime: 0
    }) {}
    return Effect.gen(function*() {
      yield* ById.get({})
      yield* TestQuery.expectProblem("UnsupportedEntity")
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), ById.toLayer(() => Effect.succeed({ a })))))
  })

  it.effect("applies a record patch to a copy introduced by the preceding request patch", () =>
    Effect.gen(function*() {
      yield* Available.get({})
      const insert = Available.patch({}, (rows) => [a, ...rows])
      const optimistic = [insert, hold]
      yield* save({ optimistic, delay: 10 })
      const expected = Query.applyPatches(optimistic, Available, {}, [b])
      assert.strictEqual(expected[0].copies, 0)
      assert.deepStrictEqual(AsyncResult.getOrThrow((yield* TestQuery.entry(Available, {}))!.view), expected)
    }).pipe(Effect.provide(Layer.merge(cacheLayer, Available.toLayer(() => Effect.succeed([b]))))))

  it.effect("replays request and record patches in order when an earlier removal rolls back", () =>
    Effect.gen(function*() {
      yield* Available.get({})
      yield* Catalog.get(first)
      yield* save({
        optimistic: [Available.patch({}, () => []), Catalog.patch(first, () => [])],
        fail: true,
        delay: 10
      })
      const replace = Available.patch({}, (rows) => rows.map((row) => row.id === "b" ? a : row))
      yield* save({ optimistic: [replace, hold], delay: 20 })
      const visible = Effect.map(TestQuery.entry(Available, {}), (entry) => AsyncResult.getOrThrow(entry!.view))
      assert.deepStrictEqual(yield* visible, [])
      yield* tick
      const expected = [{ ...a, copies: 0 }]
      assert.deepStrictEqual(yield* visible, expected)
      // The pending hold also keeps the idle catalog alive across invalidation.
      const catalog = yield* TestQuery.entry(Catalog, first)
      assert.isDefined(catalog)
      assert.deepStrictEqual(AsyncResult.getOrThrow(catalog.view), expected)
    }).pipe(Effect.provide(Layer.mergeAll(
      cacheLayer,
      Available.toLayer(() => Effect.succeed([b])),
      Catalog.toLayer(() => Effect.succeed([a]))
    ))))

  it.effect("skips a record patch between removal and reinsertion of the same album", () =>
    Effect.gen(function*() {
      yield* Available.get({})
      const optimistic = [
        Available.patch({}, (rows) => rows.filter((row) => row.id !== "a")),
        hold,
        Available.patch({}, (rows) => [a, ...rows])
      ]
      yield* save({ optimistic, delay: 10 })
      const expected = Query.applyPatches(optimistic, Available, {}, [a, b])
      assert.strictEqual(expected[0].copies, 1)
      assert.deepStrictEqual(AsyncResult.getOrThrow((yield* TestQuery.entry(Available, {}))!.view), expected)
    }).pipe(Effect.provide(Layer.merge(cacheLayer, Available.toLayer(() => Effect.succeed([a, b]))))))

  it.effect("independent entities with the same name can complete writes out of order", () => {
    const Other = QueryEntity.make("Album", {
      schema: Schema.Struct({ id: Schema.String, genre: Schema.String }),
      key: "id"
    })
    class OtherQuery extends Query.Service<OtherQuery>()("OtherQuery", { success: Other, staleTime: "1 minute" }) {}
    return Effect.gen(function*() {
      yield* Detail.get({})
      yield* OtherQuery.get({})
      yield* save({ write: confirmed, delay: 10 })
      yield* save({ write: QueryEntity.set(Other, { id: "a", genre: "new" }) })
      yield* tick
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Detail.peek({})), held)
    }).pipe(
      Effect.provide(Layer.mergeAll(
        cacheLayer,
        detailLayer,
        OtherQuery.toLayer(() => Effect.succeed({ id: "a", genre: "old" }))
      ))
    )
  })
})
