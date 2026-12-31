import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { Command, Component, MessageLog, Query, QueryEntity } from "effect/ui"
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

const confirmed = { _tag: "Success", writes: [QueryEntity.set(Album, held)] } as const

class Detail extends Query.Service<Detail>()("Detail", {
  args: {},
  success: Album,
  staleTime: "1 minute"
}) {}
class Search extends Query.Service<Search>()("Search", {
  args: { q: Schema.String },
  success: Schema.Array(Card),
  staleTime: "1 minute"
}) {}
class Available extends Query.Service<Available>()("Available", {
  args: {},
  success: Schema.Array(Album),
  staleTime: "1 minute"
}) {}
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
    search: { query: Search, args: () => ({ q: "A" }) },
    other: { query: Search, args: () => ({ q: "B" }) },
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

describe("QueryEntity", () => {
  it.effect("traces rollback and confirmation on each reader, then waits for replacement membership", () => {
    let sold = false
    const layers = Layer.mergeAll(
      Detail.toLayer(() => Effect.succeed(a)),
      Search.toLayer(({ q }) => Effect.succeed([{ id: q.toLowerCase(), copies: q === "A" ? 1 : 2 }])),
      Available.toLayer(() => Effect.as(Effect.sleep(10), [sold ? b : a])),
      Hold.toLayer(Effect.fnUntraced(function*({ fail }) {
        yield* Effect.sleep(10)
        if (fail) return yield* Effect.fail("no")
        sold = true
        return held
      }))
    )
    return Effect.gen(function*() {
      const root = yield* TestHost.mount(Shop, {})
      yield* tick
      root.send("fail")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "0/0/A/ready")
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
      const runs = log.filter((e) => e._tag === "CommandStarted")
      for (const [i, phase] of (["rollback", "write"] as const).entries()) {
        for (const step of ["optimistic", phase]) {
          const changed = log.flatMap((e) =>
            e._tag === "QueryChanged" && e.run?.phase === step &&
              e.run.issued.seq === runs[i].issued.seq && e.run.issued.index === runs[i].issued.index ?
              [e.name] :
              []
          )
          assert.deepStrictEqual([...new Set(changed)].sort(), ["available", "detail", "search"])
        }
      }
      const replay = Story.fromLog(Shop, log)
      assert.isUndefined(replay.divergence)
      assert.strictEqual(replay.model, "done")
    }).pipe(Effect.provide(layers), Effect.provide(TestHost.layer()))
  })

  it.effect("a Story supplies the optimistic and settled values and explicitly acknowledges both outcomes", () =>
    Effect.gen(function*() {
      for (const fail of [true, false]) {
        const story = yield* Story.make(Shop, {})
        story.loaded("detail", a).loaded("available", [a]).loaded("search", [{ id: "a", copies: 1 }]).loaded(
          "other",
          []
        ).send(fail ? "fail" : "hold")
        const patched = Query.applyPatches(story.pending[0].command.optimistic, Detail, {}, a)
        story.loaded("detail", patched, { patched: true })
        if (fail) story.fail(Hold, "no").loaded("detail", a)
        else story.resolve(Hold, held).loaded("detail", held).loaded("available", [b])
        assert.strictEqual(story.model, fail ? "failed" : "done")
        story.expectNone()
      }
    }))

  it("a Story waits for a refetch when a failed query still shows the invalidated record", () => {
    class Saved extends Query.Service<Saved>()("Saved", { success: Album, error: Schema.String, staleTime: 0 }) {}
    class Refresh extends Command.Service<Refresh>()("Refresh", {
      optimistic: () => [hold],
      invalidates: () => [QueryEntity.record(Album, "a")]
    }) {}
    const Page = Component.define({
      name: "Page",
      model: Schema.Struct({}),
      message: Schema.Literal("refresh"),
      queries: { saved: { query: Saved, args: () => ({}) } }
    }).make({
      init: () => ({}),
      update: ($) => $.run(Command.afterRefetch(Refresh.make(), "Infinity")),
      view: (h) => h.text("")
    })
    const story = Story.start(Page, {}).loaded("saved", a).loadFailed("saved", "offline")
    story.send("refresh")
    assert.throws(() => story.loaded("saved", a), /under the optimistic patch/)
    story.resolve(Refresh, Component.noop)
    assert.deepStrictEqual(story.pending.map((run) => run.status), ["awaiting"])
    story.loaded("saved", held).expectNone()
  })

  it("updates a nested class through Option, tuples and nullable fields without touching another tenant", () => {
    class Artist extends Schema.Class<Artist>("Artist")({
      tenant: Schema.String,
      id: Schema.String,
      name: Schema.String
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
    const first = new Artist({ tenant: "1", id: "a", name: "old" })
    const other = new Artist({ tenant: "2", id: "a", name: "old" })
    const rows = [{ artist: first }, { artist: other }, {}, { artist: null }]
    const [one, many] = Query.applyPatches(
      [QueryEntity.patch(artist, ["1", "a"], { name: () => "new" })],
      Credits,
      {},
      [Option.some(first), rows]
    )
    assert.strictEqual(Option.getOrThrow(one).label(), "NEW")
    assert.strictEqual(many[0].artist?.label(), "NEW")
    assert.strictEqual(many[1], rows[1])
    assert.strictEqual(first.name, "old")
  })

  it.effect("attaches to a search settling mid-hold, rebases a rollback and only writes selected fields", () =>
    Effect.gen(function*() {
      const cache = Query.internals(yield* Query.Cache)
      const begin = () => cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] })
      const first = begin()
      yield* Search.get({ q: "a" })
      const second = begin()
      const entry = TestQuery.entry(Search, { q: "a" })
      const read = Effect.map(entry, (e) => AsyncResult.getOrThrow(e!.view))
      assert.deepStrictEqual(yield* read, [{ id: "a", copies: 1 }])
      first.finish({ _tag: "Failure" })
      assert.deepStrictEqual(yield* read, [{ id: "a", copies: 2 }])
      second.finish(confirmed)
      assert.deepStrictEqual(yield* read, [{ id: "a", copies: 0 }])
      assert.isFalse((yield* entry)!.patched)
    }).pipe(
      Effect.provide(Layer.merge(TestQuery.layer(), Search.toLayer(() => Effect.succeed([{ id: "a", copies: 3 }]))))
    ))

  it.effect("rolling back a hold on B does not suppress confirmation of A in the same catalog", () =>
    Effect.gen(function*() {
      yield* Available.get({})
      const cache = Query.internals(yield* Query.Cache)
      const first = cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] })
      const holdB = QueryEntity.patch(Album, "b", { copies: (n) => n - 1 })
      cache.beginRun({ command: "Hold", invalidates: [], optimistic: [holdB] }).finish({ _tag: "Failure" })
      first.finish(confirmed)
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Available.peek({})), [held, b])
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Available.toLayer(() => Effect.succeed([a, b]))))))

  it.effect("an older request write cannot replace a confirmed record", () =>
    Effect.gen(function*() {
      yield* Detail.get({})
      const cache = Query.internals(yield* Query.Cache)
      const older = cache.beginRun({ command: "Save", invalidates: [Detail] })
      older.start()
      cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] }).finish(confirmed)
      older.finish({ _tag: "Success", writes: [Detail.set({}, a)] })
      assert.deepStrictEqual(AsyncResult.getOrThrow((yield* TestQuery.entry(Detail, {}))!.stored), held)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Detail.toLayer(() => Effect.succeed(a))))))

  it.effect("a confirmation replaces a successful hold but keeps a pending hold until rollback", () =>
    Effect.gen(function*() {
      yield* Detail.get({})
      const cache = Query.internals(yield* Query.Cache)
      const begin = () => cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] })
      const read = Effect.map(TestQuery.entry(Detail, {}), (entry) => AsyncResult.getOrThrow(entry!.view))
      begin().finish({ _tag: "Success", writes: [] })
      assert.strictEqual((yield* read).copies, 2)
      const pending = begin()
      const saved = { ...held, copies: 1 }
      begin().finish({ _tag: "Success", writes: [QueryEntity.set(Album, saved)] })
      assert.deepStrictEqual(yield* read, held)
      pending.finish({ _tag: "Failure" })
      assert.deepStrictEqual(yield* read, saved)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Detail.toLayer(() => Effect.succeed({ ...a, copies: 3 }))))))

  it.effect("retires confirmed fields when a pending hold later succeeds without a write", () =>
    Effect.gen(function*() {
      yield* Detail.get({})
      const cache = Query.internals(yield* Query.Cache)
      const pending = cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] })
      cache.beginRun({ command: "Confirm", invalidates: [] }).finish(confirmed)
      yield* Search.get({ q: "a" })
      pending.finish({ _tag: "Success", writes: [] })
      const entry = (yield* TestQuery.entry(Detail, {}))!
      assert.deepStrictEqual(AsyncResult.getOrThrow(entry.view), held)
      assert.isFalse(entry.patched)
      const search = (yield* TestQuery.entry(Search, { q: "a" }))!
      assert.deepStrictEqual(AsyncResult.getOrThrow(search.view), [{ id: "a", copies: 0 }])
    }).pipe(Effect.provide(Layer.mergeAll(
      TestQuery.layer(),
      Detail.toLayer(() => Effect.succeed(a)),
      Search.toLayer(() => Effect.succeed([{ id: "a", copies: 0 }]))
    ))))

  it.effect("an older album write preserves a newer artist rename on both albums", () => {
    const Artist = QueryEntity.make("Artist", {
      schema: Schema.Struct({ id: Schema.String, name: Schema.String }),
      key: "id"
    })
    const Disc = QueryEntity.make("Disc", {
      schema: Schema.Struct({ ...Album.fields, artist: Artist }),
      key: "id"
    })
    class Discs extends Query.Service<Discs>()("Discs", { success: Schema.Array(Disc), staleTime: "1 minute" }) {}
    const artist = { id: "x", name: "Old" }
    const renamed = { ...artist, name: "New" }
    const discs = [a, b].map((album) => ({ ...album, artist }))
    return Effect.gen(function*() {
      yield* Discs.get({})
      const cache = Query.internals(yield* Query.Cache)
      const begin = () => cache.beginRun({ command: "Save", invalidates: [] })
      const older = begin()
      begin().finish({ _tag: "Success", writes: [QueryEntity.set(Artist, renamed)] })
      older.finish({ _tag: "Success", writes: [QueryEntity.set(Disc, { ...held, artist })] })
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Discs.peek({})), [
        { ...held, artist: renamed },
        { ...b, artist: renamed }
      ])
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Discs.toLayer(() => Effect.succeed(discs)))))
  })

  it.effect("only expires cold responses that contain the invalidated record", () =>
    Effect.gen(function*() {
      const request = yield* Effect.all([Search.get({ q: "a" }), Search.get({ q: "b" })], { concurrency: "unbounded" })
        .pipe(Effect.forkScoped({ startImmediately: true }))
      yield* TestClock.adjust(1)
      yield* Query.invalidate(QueryEntity.record(Album, "a"))
      yield* TestClock.adjust(10)
      yield* Fiber.join(request)
      assert.isTrue((yield* TestQuery.entry(Search, { q: "a" }))!.stale)
      assert.isFalse((yield* TestQuery.entry(Search, { q: "b" }))!.stale)
    }).pipe(Effect.provide(Layer.merge(
      TestQuery.layer(),
      Search.toLayer(({ q }) => Effect.as(Effect.sleep(10), [{ id: q, copies: 1 }]))
    ))))

  it.effect("a record write keeps the catalog's original expiry", () =>
    Effect.gen(function*() {
      yield* Available.get({})
      yield* TestClock.adjust("61 seconds")
      const cache = Query.internals(yield* Query.Cache)
      cache.beginRun({ command: "Hold", invalidates: [] }).finish(confirmed)
      const entry = (yield* TestQuery.entry(Available, {}))!
      assert.deepStrictEqual(AsyncResult.getOrThrow(entry.stored), [held, b])
      assert.isTrue(entry.stale)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Available.toLayer(() => Effect.succeed([a, b]))))))

  it.effect("a query registered after a write skips its older hydrated record", () =>
    Effect.gen(function*() {
      const cache = Query.internals(yield* Query.Cache)
      cache.hydrate({ Detail: [["{}", 0, a, 0]] })
      cache.closeWindow()
      cache.beginRun({ command: "Hold", invalidates: [] }).finish(confirmed)
      assert.deepStrictEqual(yield* Detail.get({}), held)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Detail.toLayer(() => Effect.succeed(held))))))

  it.effect("reconciles the opening stream value after an optimistic hold and accepts subsequent updates", () => {
    class Open extends Query.StreamService<Open>()("Open", { success: Album }) {}
    const restocked = { ...a, copies: 5 }
    const stream = Stream.concat(
      Stream.fromEffect(Effect.as(Effect.sleep(1), a)),
      Stream.fromEffect(Effect.as(Effect.sleep(1), restocked))
    )
    return Effect.gen(function*() {
      const cache = Query.internals(yield* Query.Cache)
      const request = yield* Open.get({}).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Open.changes({}).pipe(Stream.runDrain, Effect.forkScoped({ startImmediately: true }))
      cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] }).finish(confirmed)
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(yield* Fiber.join(request), held)
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(AsyncResult.getOrThrow(yield* Open.peek({})), restocked)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Open.toLayer(() => stream))))
  })

  it.effect("optimism, rollback and confirmation update the last success without clearing the failure", () => {
    class Saved extends Query.Service<Saved>()("Saved", { success: Album, error: Schema.String, staleTime: 0 }) {}
    let online = true
    return Effect.gen(function*() {
      yield* Saved.get({})
      online = false
      yield* Effect.flip(Saved.get({}))
      const cache = Query.internals(yield* Query.Cache)
      const begin = () => cache.beginRun({ command: "Hold", invalidates: [], optimistic: [hold] })
      const read = Effect.map(TestQuery.entry(Saved, {}), (entry) => Option.getOrThrow(AsyncResult.value(entry!.view)))
      const pending = begin()
      assert.deepStrictEqual(yield* read, { ...a, copies: 0 })
      pending.finish({ _tag: "Failure" })
      assert.deepStrictEqual(yield* read, a)
      begin().finish(confirmed)
      const result = yield* Saved.peek({})
      assert.isTrue(AsyncResult.isFailure(result))
      assert.deepStrictEqual(Option.getOrThrow(AsyncResult.value(result)), held)
    }).pipe(Effect.provide(Layer.merge(
      TestQuery.layer(),
      Saved.toLayer(() => online ? Effect.succeed(a) : Effect.fail("offline"))
    )))
  })

  it.effect("overlays an older in-flight response and rejects a pre-write history snapshot even after eviction", () =>
    Effect.gen(function*() {
      const cache = Query.internals(yield* Query.Cache)
      const def = Query.defOf(Detail)
      const snapshot = Query.makeSnapshot(def, "detail", { args: {}, argsKey: def.argsKey({}) }, AsyncResult.success(a))
      const request = yield* Detail.get({}).pipe(Effect.forkScoped({ startImmediately: true }))
      const run = cache.beginRun({ command: "Hold", invalidates: [] })
      run.finish(confirmed)
      assert.isFalse(cache.seed(snapshot))
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(yield* Fiber.join(request), held)
      assert.isTrue((yield* TestQuery.entry(Detail, {}))!.stale)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), Detail.toLayer(() => Effect.as(Effect.sleep(1), a))))))

  it.effect("invalidates exact records, refetches uncovered fields and ignores earlier answers", () =>
    Effect.gen(function*() {
      const cache = Query.internals(yield* Query.Cache)
      const detail = TestQuery.entry(Detail, {})
      const cards = TestQuery.entry(Search, { q: "cards" })
      const unrelated = TestQuery.entry(Search, { q: "other" })
      yield* Detail.get({})
      yield* Search.get({ q: "cards" })
      yield* Search.get({ q: "other" })
      const save = () => cache.beginRun({ command: "Save", invalidates: [] })
      const older = save()
      save().finish({ _tag: "Success", writes: [QueryEntity.set(Card, { id: "a", copies: 0 })] })
      assert.isTrue((yield* detail)!.stale)
      assert.isFalse((yield* cards)!.stale)
      assert.deepStrictEqual(AsyncResult.getOrThrow((yield* detail)!.stored), { ...a, copies: 0 })
      yield* Query.invalidate(QueryEntity.record(Album, "a"))
      assert.isTrue((yield* cards)!.stale)
      assert.isFalse((yield* unrelated)!.stale)
      older.finish({ _tag: "Success", writes: [QueryEntity.set(Album, a)] })
      assert.strictEqual(AsyncResult.getOrThrow((yield* detail)!.stored).copies, 0)
    }).pipe(Effect.provide(Layer.mergeAll(
      TestQuery.layer(),
      Detail.toLayer(() => Effect.succeed(a)),
      Search.toLayer(({ q }) => Effect.succeed([{ id: q === "cards" ? "a" : "b", copies: 1 }]))
    ))))

  it.effect("reports a record inside an unsupported wrapper at registration", () => {
    class ById extends Query.Service<ById>()("ById", {
      success: Schema.Record(Schema.String, Album),
      staleTime: 0
    }) {}
    return Effect.gen(function*() {
      yield* ById.get({})
      assert.lengthOf(yield* TestQuery.expectProblem("UnsupportedEntity"), 1)
    }).pipe(Effect.provide(Layer.merge(TestQuery.layer(), ById.toLayer(() => Effect.succeed({ a })))))
  })
})
