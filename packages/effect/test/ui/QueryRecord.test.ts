import { assert, describe, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer, Option, Redacted, Schema, Stream } from "effect"
import { HttpApi, type HttpApiClient, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { KeyValueStore } from "effect/persistence"
import { AsyncResult } from "effect/reactivity"
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from "effect/rpc"
import { TestClock } from "effect/testing"
import {
  Component,
  MessageLog,
  Query,
  QueryPersistence,
  QueryRecord as QR,
  Router,
  UiHttpApi,
  UiRpc,
  UiSchema
} from "effect/ui"
import { Story, TestHost, TestQuery } from "effect/ui/testing"
import { AppRoute } from "./fixtures/router.ts"

const Staff = Schema.Struct({ id: Schema.String, name: Schema.String })
const Instructor = QR.make<typeof Staff.Type>()("Instructor", { id: "id", idSchema: Schema.String })
const Card = Schema.Struct({ id: Schema.String, title: Schema.String, seats: Schema.Number })
const Availability = Schema.Struct({ id: Schema.String, seats: Schema.Number, version: Schema.Int })
class Detail extends Schema.Class<Detail>("Detail")({
  ...Card.fields,
  version: Schema.Int,
  teacher: Staff,
  room: Schema.optionalKey(Schema.String),
  assistant: Schema.NullOr(Staff),
  mentor: Schema.Option(Staff)
}) {}
const Course = QR.make<typeof Detail.Type>()("Course", {
  id: "id",
  idSchema: Schema.String,
  revision: "version",
  refs: { teacher: Instructor, assistant: Instructor, mentor: Instructor }
})
const tutor = { id: "T", name: "Ana" }
const a = new Detail({
  id: "A",
  title: "Piano",
  seats: 2,
  teacher: tutor,
  assistant: null,
  mentor: Option.none(),
  version: 1
})
const b = new Detail({ ...a, id: "B", teacher: { id: "U", name: "Joe" } })
const schedule = QR.project(Course, Detail)
const cards = QR.project(Course, Card)
const changes = [
  QR.onChanged(Course, ["seats"], { scope: "query", when: (x, y) => !x || !y || (x.seats > 0) !== (y.seats > 0) }),
  QR.onCreated(Course),
  QR.onRemoved(Course)
]
class Lookup extends Query.Service<Lookup>()("Lookup", {
  success: Staff,
  sharing: { projections: [QR.project(Instructor, Staff)] },
  staleTime: 1000
}) {}
class Schedule extends Query.Service<Schedule>()("Schedule", {
  success: Schema.Array(Detail),
  staleTime: 1000,
  sharing: { projections: [schedule] }
}) {}
class Search extends Query.Service<Search>()("Search", {
  args: { topic: Schema.String },
  success: Schema.Array(Card),
  staleTime: 1000,
  sharing: { projections: [cards] }
}) {}
class VersionedSeats extends Query.Service<VersionedSeats>()("Seats", {
  success: Availability,
  staleTime: 1000,
  sharing: { projections: [QR.project(Course, Availability)] }
}) {}
class GetCard extends Query.Service<GetCard>()("Card", {
  args: { id: Schema.String },
  success: Card,
  staleTime: 1000,
  sharing: { reuse: ({ id }) => QR.ref(Course, Card, id) }
}) {}
class GetDetail extends Query.Service<GetDetail>()("Detail", {
  args: { id: Schema.String },
  success: Detail,
  staleTime: 1000,
  sharing: { reuse: ({ id }) => QR.ref(Course, Detail, id) }
}) {}
class Open extends Query.InfiniteService<Open>()("Open", {
  page: Schema.Array(Card),
  cursor: Schema.String,
  items: (page) => page,
  key: (item) => item.id,
  next: () => Option.none<string>(),
  staleTime: 1000,
  sharing: { projections: [cards], refetchOn: changes }
}) {}
class Count extends Query.Service<Count>()("Count", {
  success: Schema.Number,
  staleTime: 1000,
  sharing: { refetchOn: changes }
}) {}
class Plain extends Query.Service<Plain>()("Plain", { success: Card, staleTime: 1000 }) {}
const services = Layer.mergeAll(
  TestQuery.layer(),
  Schedule.toLayer(() => Effect.succeed([a, b])),
  Search.toLayer(({ topic }) => Effect.succeed([topic === "new reader" ? new Detail({ ...a, seats: 1 }) : a])),
  GetCard.toLayer(() => Effect.succeed(a)),
  GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, title: "Jazz", version: 2 }))),
  Plain.toLayer(() => Effect.succeed(a))
)
const id = { id: "A" }
const reserve = QR.patch(Course, "A", { seats: (n) => n - 1 })
const confirm = (seats: number, version = 2) =>
  QR.set(Course, Availability, { ...id, seats, version }, { unchangedSince: version - 1 })
const issue = Effect.fnUntraced(function*(...optimistic: Array<Query.Patch>) {
  const run = Query.internals(yield* Query.Cache).beginRun({
    command: "Save",
    optimistic,
    invalidates: [],
    afterRefetch: true
  })
  run.start()
  return {
    success: (...writes: Array<Query.Write>) => run.finish({ _tag: "Success", writes }),
    failure: () => run.finish({ _tag: "Failure" }),
    outstanding: run.outstanding,
    awaited: run.awaited
  }
})
const view = Effect.fnUntraced(function*<R extends Query.Query.Any>(query: R, args: Query.Args<R>) {
  const result = (yield* TestQuery.entry(query, args))!.view
  assert.isTrue(AsyncResult.isSuccess(result))
  return (result as AsyncResult.Success<Query.Success<R>>).value
})
const watch = Effect.fnUntraced(function*<R extends Query.Query.Any>(query: R, args: Query.Args<R>) {
  const cache = Query.internals(yield* Query.Cache)
  const seen: Array<unknown> = []
  const fetcher = yield* (query as any) as Effect.Effect<(args: any) => Effect.Effect<any, any>>
  const handle = cache.watch(Query.defOf(query), args, fetcher, (r) => seen.push(r), undefined, { patched: true })
  yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
  return seen
})

describe("QueryRecord", () => {
  it.effect("masks actual query results, refreshes in both directions and keeps the request clock", () =>
    Effect.gen(function*() {
      const rows = yield* Schedule.get({})
      const card = yield* GetCard.get(id)
      assert.deepStrictEqual(Object.keys(card), ["id", "title", "seats"])
      assert.lengthOf(yield* TestQuery.fetches, 1)
      yield* Plain.get({})
      yield* Search.get({ topic: "music" })
      yield* Search.get({ topic: "piano" })
      yield* TestClock.adjust(900)
      yield* Query.invalidate(GetDetail)
      const detail = yield* GetDetail.get(id)
      assert.instanceOf(detail, Detail)
      assert.strictEqual(detail.title, "Jazz")
      for (const topic of ["music", "piano"]) {
        const [row] = yield* view(Search, { topic })
        assert.strictEqual(row.title, "Jazz")
        assert.deepStrictEqual(Object.keys(row), ["id", "title", "seats"])
      }
      assert.strictEqual((yield* view(Schedule, {}))[1], rows[1])
      assert.strictEqual((yield* view(Plain, {})).title, "Piano")
      yield* TestClock.adjust(101)
      assert.isTrue((yield* TestQuery.entry(Schedule, {}))!.stale)
    }).pipe(Effect.provide(services)))

  it.effect("fetches an incomplete projection and distinguishes absent, nullable and Option fields", () =>
    Effect.gen(function*() {
      yield* Search.get({ topic: "music" })
      const detail = yield* GetDetail.get(id)
      assert.lengthOf(yield* TestQuery.fetches, 2)
      assert.isFalse(Object.hasOwn(detail, "room"))
      assert.isNull(detail.assistant)
      assert.isTrue(Option.isNone(detail.mentor))
      const run = yield* issue(QR.patch(Course, "A", { room: "studio", mentor: Option.some(QR.link(Instructor, "T")) }))
      assert.deepStrictEqual((yield* view(GetDetail, id)).mentor, Option.some(tutor))
      run.failure()
      assert.isFalse(Object.hasOwn(yield* view(GetDetail, id), "room"))
    }).pipe(Effect.provide(services)))

  for (const successFirst of [true, false]) {
    it.effect("replays outstanding predictions, success first = " + successFirst, () =>
      Effect.gen(function*() {
        yield* Schedule.get({})
        const first = yield* issue(reserve)
        const second = yield* issue(reserve)
        yield* GetCard.get(id)
        assert.strictEqual((yield* view(GetCard, id)).seats, 0)
        const succeed = () => first.success(confirm(1))
        if (successFirst) succeed()
        else second.failure()
        assert.strictEqual((yield* view(GetCard, id)).seats, successFirst ? 0 : 1)
        if (successFirst) second.failure()
        else succeed()
        assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
        assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
        yield* QR.observe(Course, Detail, a)
        assert.strictEqual((yield* view(GetCard, id)).seats, 1)
        assert.lengthOf(yield* TestQuery.fetches, 1)
      }).pipe(Effect.provide(services)))
  }
  it.effect("unproven mixed revisions display but cannot satisfy fresh reuse", () =>
    Effect.gen(function*() {
      yield* Schedule.get({})
      ;(yield* issue()).success(QR.set(Course, Availability, { ...id, seats: 1, version: 2 }))
      assert.isTrue((yield* TestQuery.entry(Schedule, {}))!.stale)
      assert.lengthOf(yield* TestQuery.fetches, 1)
      yield* GetCard.get(id)
      assert.lengthOf(yield* TestQuery.fetches, 2)
    }).pipe(Effect.provide(services)))

  it.effect("propagates a nested rename only to readers of the name", () =>
    Effect.gen(function*() {
      const rows = yield* Schedule.get({})
      yield* GetCard.get(id)
      const cards = yield* watch(GetCard, id)
      const schedules = yield* watch(Schedule, {})
      ;(yield* issue()).success(QR.set(Instructor, Staff, { ...tutor, name: "May" }))
      const next = yield* view(Schedule, {})
      assert.strictEqual(next[0].teacher.name, "May")
      assert.instanceOf(next[0], Detail)
      assert.strictEqual(next[1], rows[1])
      assert.lengthOf(cards, 0)
      assert.lengthOf(schedules, 1)
    }).pipe(Effect.provide(services)))

  it.effect("coordinates server-owned membership and counts on a boundary and creation", () => {
    let open: ReadonlyArray<Detail> = [a]
    return Effect.gen(function*() {
      yield* Schedule.get({})
      yield* Open.get({})
      yield* Count.get({})
      yield* watch(Open, {})
      yield* watch(Count, {})
      ;(yield* issue(reserve)).success(confirm(1))
      assert.lengthOf(yield* TestQuery.fetches, 3)
      yield* Search.get({ topic: "new reader" })
      open = [new Detail({ ...b, id: "unseen" })]
      const run = yield* issue(reserve)
      assert.strictEqual((yield* view(Search, { topic: "new reader" }))[0].seats, 0)
      run.success(confirm(0, 3))
      assert.lengthOf(run.awaited()!, 2)
      assert.strictEqual((yield* Open.get({}))[0][0].id, "unseen")
      assert.strictEqual(yield* Count.get({}), 1)
      open = []
      ;(yield* issue()).success(QR.removed(Course, "unseen"))
      assert.deepStrictEqual(yield* Open.get({}), [[]])
      assert.strictEqual(yield* Count.get({}), 0)
      open = [new Detail({ ...a, id: "C" })]
      ;(yield* issue()).success(QR.created(Course, Detail, open[0]))
      assert.strictEqual((yield* Open.get({}))[0][0].id, "C")
      assert.strictEqual(yield* Count.get({}), 1)
    }).pipe(
      Effect.provide(Layer.mergeAll(
        services,
        Open.toLayer(() => Effect.sync(() => open)),
        Count.toLayer(() => Effect.sync(() => open.length))
      ))
    )
  })

  it.effect("a pending deletion uses the nearest safe boundary and rolls back over intervening changes", () =>
    Effect.gen(function*() {
      yield* Schedule.get({})
      yield* GetDetail.get(id)
      const run = yield* issue(QR.remove(Instructor, "T"))
      assert.lengthOf(yield* view(Schedule, {}), 1)
      assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
      ;(yield* issue()).success(confirm(1))
      run.failure()
      assert.strictEqual((yield* view(GetDetail, id)).seats, 1)
      const remove = yield* issue(QR.remove(Course, "A"))
      remove.success()
      assert.lengthOf(yield* view(Schedule, {}), 1)
      assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
      yield* QR.observe(Course, Detail, a)
      assert.isTrue(Option.isNone(yield* QR.peek(Course, Detail, "A")))
    }).pipe(Effect.provide(services)))
})
it.effect("keeps a successful void change through an overlapping response", () =>
  Effect.gen(function*() {
    const started = yield* Deferred.make<void>()
    const done = yield* Deferred.make<void>()
    class Slow extends Query.Service<Slow>()("Slow", {
      success: Schema.Array(Card),
      staleTime: 1000,
      sharing: { projections: [cards] }
    }) {}
    yield* Schedule.get({})
    const fiber = yield* Slow.get({}).pipe(
      Effect.provide(Slow.toLayer(() =>
        Effect.gen(function*() {
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(done)
          return [a]
        })
      )),
      Effect.forkScoped
    )
    yield* Deferred.await(started)
    const reservation = yield* issue(reserve)
    yield* QR.observe(Course, Availability, { ...id, seats: 0, version: 2 })
    reservation.success()
    yield* Deferred.succeed(done, undefined)
    assert.strictEqual((yield* Fiber.join(fiber))[0].seats, 1)
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.seats, row.version], [1, 1])
    assert.isTrue((yield* TestQuery.entry(Schedule, {}))!.stale)
  }).pipe(Effect.provide(services)))

it.effect("uses a stream element as an ordered observation", () =>
  Effect.gen(function*() {
    class Live extends Query.StreamService<Live>()("Live", {
      success: Availability,
      sharing: { projections: [QR.project(Course, Availability)] }
    }) {}
    yield* Schedule.get({})
    yield* Live.get({}).pipe(Effect.provide(Live.toLayer(() => Stream.make({ ...id, seats: 1, version: 2 }))))
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
  }).pipe(Effect.provide(services)))

const makeCache = (settleOnce = false) =>
  Query.makeCache({
    idleMs: 10,
    visibility: Query.makeSignal(true),
    connectivity: Query.makeSignal(true),
    report: () => {},
    settleOnce
  })

it.effect("isolates SSR requests and prevents hydration and history seeds crossing a deletion after eviction", () =>
  Effect.gen(function*() {
    const def = Query.defOf(Schedule)
    const render = Effect.fnUntraced(function*(row: Detail) {
      const cache = yield* makeCache(true)
      yield* cache.get(def, {}, () => Effect.succeed([row]), undefined)
      return JSON.parse(JSON.stringify(cache.dehydrate()))
    })
    const [first, second] = yield* Effect.all([render(a), render(new Detail({ ...a, title: "Private" }))], {
      concurrency: "unbounded"
    })
    assert.notInclude(JSON.stringify(first), "Private")
    assert.include(JSON.stringify(second), "Private")
    const client = yield* makeCache()
    client.hydrate(first)
    client.register(def)
    client.closeWindow()
    assert.strictEqual(
      (yield* client.get(Query.defOf(GetCard), id, () => Effect.die("miss"), undefined)).title,
      "Piano"
    )
    const snapshot = Query.makeSnapshot(
      def,
      "schedule",
      { args: {}, argsKey: def.argsKey({}) },
      AsyncResult.success([a])
    )
    const data = Query.snapshotData(snapshot)!
    data.lineage = client.lineage
    assert.isTrue(client.canRestore(data))
    assert.isFalse((yield* makeCache()).canRestore(data))
    client.beginRun({ command: "Cancel", invalidates: [] }).finish({
      _tag: "Success",
      writes: [QR.removed(Course, "A")]
    })
    yield* TestClock.adjust(20)
    assert.isFalse(client.seed(snapshot))
    client.hydrate(first)
    client.register(def)
    assert.strictEqual(client.peek(def, {})._tag, "Initial")
  }))

it.effect("restores a consumed generation once and leaves no stale copy after deletion", () =>
  Effect.gen(function*() {
    class Saved extends Query.Service<Saved>()("Saved", {
      success: Schema.Array(Detail),
      persist: true,
      sharing: { projections: [schedule] },
      staleTime: 1000
    }) {}
    const store = yield* KeyValueStore.KeyValueStore
    const withCache = <A, E>(body: Effect.Effect<A, E, Query.Cache | Saved>) =>
      body.pipe(
        Effect.provide(Layer.merge(
          Saved.toLayer(() => Effect.succeed([a])),
          Query.layer().pipe(
            Layer.provide(QueryPersistence.layerKvs({ prefix: "tenant", maxAge: 10000 })),
            Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore, store))
          )
        ))
      )
    yield* withCache(Saved.get({}))
    yield* withCache(Effect.gen(function*() {
      assert.strictEqual((yield* Saved.peek({}))._tag, "Success")
      ;(yield* issue()).success(QR.removed(Course, "A"))
    }))
    assert.strictEqual((yield* withCache(Saved.peek({})))._tag, "Initial")
  }).pipe(Effect.provide(KeyValueStore.layerMemory)))

it.effect("replays cache-derived optimistic, rollback and confirmed values without component messages", () => {
  const Board = Component.define({
    name: "Board",
    model: Schema.Struct({}),
    props: Schema.Struct({}),
    message: UiSchema.TaggedEnum({ Tick: {} }),
    queries: { schedule: { query: Schedule, args: () => ({}) } }
  }).make({ init: () => ({}), update: ($) => $.model, view: (h) => h.el("p", h.queries.schedule._tag) })
  return Effect.gen(function*() {
    const cache = yield* Query.Cache
    const root = yield* TestHost.mount(Component.provide(Board, Layer.succeed(Query.Cache, cache)), {})
    yield* TestHost.settle
    const first = yield* issue(reserve)
    yield* TestHost.settle
    first.failure()
    yield* TestHost.settle
    ;(yield* issue()).success(confirm(1))
    yield* TestHost.settle
    const log = root.log()
    const frames: Array<number> = []
    const encoder = MessageLog.makeEncoder()
    for (let i = 0; i < log.length; i++) {
      const change = log[i]
      if (change._tag !== "QueryChanged") continue
      assert.isDefined(change.record)
      const replay = Story.fromLog(Board, log.slice(0, i + 1).map(encoder.encode))
      assert.isUndefined(replay.divergence)
      const result = replay.queries().schedule
      if (AsyncResult.isSuccess(result)) frames.push(result.value[0].seats)
    }
    assert.isFalse(log.some((e) => e._tag === "Update"))
    assert.deepStrictEqual(frames, [2, 1, 2, 1])
  }).pipe(
    Effect.provide(Layer.merge(Query.layer(), Schedule.toLayer(() => Effect.succeed([a])))),
    Effect.provide(TestHost.layer())
  )
})
it.effect("reuses a schedule through the actual RPC and HTTP success codecs", () =>
  Effect.gen(function*() {
    const group = RpcGroup.make(Rpc.make("Card", { payload: { id: Schema.String }, success: Card }))
    class RpcService
      extends Context.Service<RpcService, RpcClient.FromGroup<typeof group, RpcClientError.RpcClientError>>()(
        "RpcService"
      )
    {}
    class FromRpc extends UiRpc.QueryService<FromRpc>()("FromRpc", {
      group,
      client: RpcService,
      tag: "Card",
      staleTime: 1000,
      sharing: { reuse: ({ id }) => QR.ref(Course, Card, id) }
    }) {}
    const api = HttpApi.make("Api").add(
      HttpApiGroup.make("courses").add(HttpApiEndpoint.get("card", "/courses/:id", {
        params: { id: Schema.String },
        success: Card
      }))
    )
    class HttpService extends Context.Service<HttpService, HttpApiClient.ForApi<typeof api>>()("HttpService") {}
    class FromHttp extends UiHttpApi.QueryService<FromHttp>()("FromHttp", {
      api,
      client: HttpService,
      group: "courses",
      endpoint: "card",
      staleTime: 1000,
      sharing: { reuse: ({ params }) => QR.ref(Course, Card, params.id) }
    }) {}
    yield* Schedule.get({})
    const cache = Query.internals(yield* Query.Cache)
    const miss = () => Effect.die("unexpected transport call")
    const rpc = yield* cache.get(Query.defOf(FromRpc), id, miss, undefined)
    const http = yield* cache.get(Query.defOf(FromHttp), { params: id }, miss, undefined)
    assert.deepStrictEqual(rpc, { ...id, title: "Piano", seats: 2 })
    assert.deepStrictEqual(http, rpc)
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

class Protected extends Query.Service<Protected>()("Protected", {
  args: { id: Schema.String },
  success: Card,
  error: Schema.String,
  staleTime: 1000,
  idleTimeToLive: 1,
  sharing: { reuse: ({ id }) => QR.ref(Course, Card, id) }
}) {}

it.effect("fences denied reuse after eviction while another projection remains warm", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const cache = Query.internals(yield* Query.Cache)
    const def = Query.defOf(Protected)
    let calls = 0
    const deny = Effect.fnUntraced(function*() {
      calls++
      yield* Query.clearSuccess
      return yield* Effect.fail("denied")
    })
    const read = cache.get(def, id, deny, undefined)
    yield* read
    yield* Protected.invalidate(id)
    assert.strictEqual(yield* Effect.flip(read), "denied")
    yield* TestClock.adjust(10)
    assert.strictEqual(yield* Effect.flip(read), "denied")
    assert.strictEqual(calls, 2)
  }).pipe(Effect.provide(services)))

it.effect("rejects unused lookalikes and keeps redacted successes out of hydration", () =>
  Effect.gen(function*() {
    const Secret = Schema.Struct({ id: Schema.String, secret: Schema.Redacted(Schema.String) })
    const Profile = QR.make<typeof Secret.Type>()("Profile", { id: "id", idSchema: Schema.String })
    class Private extends Query.Service<Private>()("Private", {
      success: Secret,
      staleTime: 1000,
      sharing: { projections: [QR.project(Profile, Secret)] }
    }) {}
    class Bad extends Query.Service<Bad>()("Bad", {
      success: Schema.Struct(Card.fields),
      staleTime: 1000,
      sharing: { projections: [cards] }
    }) {}
    const cache = Query.internals(yield* Query.Cache)
    yield* cache.get(Query.defOf(Private), {}, () => Effect.succeed({ ...id, secret: Redacted.make("pin") }), undefined)
    assert.deepStrictEqual(cache.dehydrate(), {})
    const exit = yield* Effect.exit(cache.get(Query.defOf(Bad), {}, () => Effect.succeed(a), undefined))
    assert.strictEqual(exit._tag, "Failure")
    yield* TestQuery.expectProblem("InvalidSharing")
  }).pipe(Effect.provide(services)))

it.effect("settles a request write and a record prediction in one publication", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* GetCard.get(id)
    const seen = yield* watch(GetCard, id)
    const run = Query.internals(yield* Query.Cache).beginRun({
      command: "Replace",
      invalidates: [Schedule],
      optimistic: [reserve]
    })
    run.start()
    run.finish({ _tag: "Success", writes: [Schedule.set({}, [new Detail({ ...a, seats: 0, version: 2 })])] })
    assert.strictEqual((yield* view(GetCard, id)).seats, 0)
    assert.lengthOf(seen, 2)
  }).pipe(Effect.provide(services)))

it.effect("never renders deleted rows on Router Back after the list expires", () => {
  class Saved extends Query.Service<Saved>()("Saved", {
    success: Schema.Array(Card),
    staleTime: 1000,
    idleTimeToLive: 1,
    sharing: { projections: [cards] }
  }) {}
  const Board = Component.define({
    name: "Board",
    model: Schema.Null,
    message: Schema.Never,
    queries: { rows: { query: Saved, args: () => ({}) } }
  }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.el("p", AsyncResult.isSuccess(h.queries.rows) ? h.queries.rows.value[0]?.title ?? "empty" : "loading")
  })
  let cache: Query.Cache["Service"]
  const Shell = Component.define({ name: "Shell", model: AppRoute, message: AppRoute }).make({
    init: () => AppRoute.Home(),
    update: (_, route) => route,
    subscriptions: ({ model }) => [Router.subscription(AppRoute, model, (route) => route)],
    view: (h, route) => route._tag === "Home" ? Board(h, { key: "/" }) : h.el("p", "detail")
  }).pipe(Component.provide(Layer.effectDiscard(Query.Cache.useSync((c) => (cache = c)))))
  let calls = 0
  return Effect.gen(function*() {
    const router = yield* Router.Router
    const root = yield* TestHost.mount(Shell, {})
    yield* TestHost.settle
    assert.strictEqual(root.text(), "Piano")
    yield* router.navigate("/people/1")
    yield* TestHost.settle
    yield* TestClock.adjust(5)
    assert.isUndefined(root.entry(Saved, {}))
    Query.internals(cache).beginRun({ command: "Delete", invalidates: [] }).finish({
      _tag: "Success",
      writes: [QR.removed(Course, "A")]
    })
    const start = root.frames().length
    yield* router.back
    yield* TestHost.settle
    assert.strictEqual(root.frames()[start], "loading")
    assert.notInclude(root.frames().slice(start), "Piano")
    assert.strictEqual(root.text(), "empty")
    assert.strictEqual(calls, 2)
  }).pipe(
    Effect.provide(Layer.merge(
      Router.memory({ routes: AppRoute, restore: true }),
      Saved.toLayer(() => Effect.succeed(++calls === 1 ? [a] : []))
    )),
    Effect.provide(TestHost.layer())
  )
})

it.effect("equal observations preserve both requests without certifying a versioned join", () =>
  Effect.gen(function*() {
    const args = { topic: "first" }
    yield* Search.get(args)
    const seen = yield* watch(Search, args)
    yield* Search.get({ topic: "second" })
    yield* Search.get(args)
    assert.lengthOf(seen, 0)
    assert.lengthOf(yield* TestQuery.fetches, 2)
    yield* GetCard.get(id)
    assert.lengthOf(yield* TestQuery.fetches, 3)
  }).pipe(Effect.provide(services)))

it.effect("rollback revalidates the supplying request independently of compatible card reuse", () =>
  Effect.gen(function*() {
    const run = yield* issue(reserve)
    yield* Schedule.get({})
    run.failure()
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 2)
    yield* GetCard.get(id)
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

it.effect("an unseeded prediction uses the arriving base once and settles with the authoritative projection", () =>
  Effect.gen(function*() {
    const run = yield* issue(reserve)
    yield* Schedule.get({})
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    run.success(confirm(1))
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    yield* Schedule.get({})
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

it.effect("does not expose a prior shared generation if sealing its replacement fails", () =>
  Effect.gen(function*() {
    class Saved extends Query.Service<Saved>()("Saved", {
      success: Schema.Array(Detail),
      persist: true,
      sharing: { projections: [schedule] },
      staleTime: 1000
    }) {}
    const memory = yield* KeyValueStore.KeyValueStore
    const session = (store: KeyValueStore.KeyValueStore, row: Detail) =>
      Layer.merge(
        Saved.toLayer(() => Effect.succeed([row])),
        Query.layer().pipe(
          Layer.provide(QueryPersistence.layerKvs({ prefix: "school", maxAge: 10000 })),
          Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore, store))
        )
      )
    yield* Effect.provide(Saved.get({}), session(memory, a))
    assert.lengthOf(yield* memory.keys, 1)
    const failure = Effect.fail(new KeyValueStore.KeyValueStoreError({ method: "set", message: "unavailable" }))
    yield* Effect.provide(Saved.get({}), session({ ...memory, set: () => failure }, b))
    assert.deepStrictEqual(yield* memory.keys, [])
    assert.strictEqual((yield* Effect.provide(Saved.peek({}), session(memory, a)))._tag, "Initial")
  }).pipe(Effect.provide(KeyValueStore.layerMemory)))

it.effect("appends a page without resubmitting the first and walks both cursors when membership changes", () => {
  const calls: Array<number> = []
  let available = [a, b]
  class Pages extends Query.InfiniteService<Pages>()("Pages", {
    page: Schema.Array(Card),
    cursor: Schema.Number,
    items: (page) => page,
    key: (row) => row.id,
    next: (_, pages) => pages.length === 1 ? Option.some(1) : Option.none(),
    staleTime: 1000,
    sharing: { projections: [cards], refetchOn: changes }
  }) {}
  return Effect.gen(function*() {
    yield* Pages.get({})
    yield* watch(Pages, {})
    ;(yield* issue(reserve)).success(confirm(1))
    const result = yield* Pages.loadMore({})
    assert.deepStrictEqual(result.pages.map(([row]) => row.seats), [1, 2])
    assert.deepStrictEqual(calls, [0, 1])
    available = [b, new Detail({ ...a, id: "C" })]
    ;(yield* issue(reserve)).success(confirm(0, 3))
    assert.deepStrictEqual((yield* Pages.get({})).map(([row]) => row.id), ["B", "C"])
    assert.deepStrictEqual(calls, [0, 1, 0, 1])
  }).pipe(Effect.provide(Layer.merge(
    TestQuery.layer(),
    Pages.toLayer((_, cursor) => {
      const index = Option.getOrElse(cursor, () => 0)
      calls.push(index)
      return Effect.succeed([available[index]])
    })
  )))
})

it.effect("retains the latest issued unversioned Command through an equal read and a stale observation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const older = yield* issue()
    const newer = yield* issue()
    newer.success(QR.set(Instructor, Staff, { ...tutor, name: "Newer" }))
    yield* Lookup.get({}).pipe(Effect.provide(Lookup.toLayer(() => Effect.succeed({ ...tutor, name: "Newer" }))))
    yield* QR.observe(Instructor, Staff, tutor)
    assert.strictEqual((yield* view(Schedule, {}))[0].teacher.name, "Newer")
    older.success(QR.set(Instructor, Staff, { ...tutor, name: "Older" }))
    assert.strictEqual((yield* view(Schedule, {}))[0].teacher.name, "Newer")
  }).pipe(Effect.provide(services)))

it.effect("masks caller-only reads of a shared query", () =>
  Effect.gen(function*() {
    const cache = Query.internals(yield* Query.Cache)
    const run = cache.beginRun({ command: "invalidate-search", invalidates: [Search] })
    run.start()
    const args = { topic: "music" }
    const values = yield* cache.get(Query.defOf(Search), args, () => Effect.succeed([a]), run)
    assert.deepStrictEqual(Object.keys(values[0]), ["id", "title", "seats"])
    assert.strictEqual(cache.peek(Query.defOf(Search), args)._tag, "Initial")
    run.finish({ _tag: "Stopped" })
    yield* Search.get(args)
    const pending = yield* issue(Search.patch(args, (rows) => rows))
    yield* TestClock.adjust(1001)
    const [row] = yield* Search.get(args)
    assert.deepStrictEqual(Object.keys(row), ["id", "title", "seats"])
    pending.failure()
  }).pipe(Effect.provide(services)))

it.effect("hides optimistically deleted rows in a Failure's previous result", () =>
  Effect.gen(function*() {
    class Flaky extends Query.Service<Flaky>()("Flaky", {
      success: Card,
      error: Schema.String,
      sharing: { projections: [cards] },
      staleTime: 1
    }) {}
    const cache = Query.internals(yield* Query.Cache)
    yield* cache.get(Query.defOf(Flaky), {}, () => Effect.succeed(a), undefined)
    yield* TestClock.adjust(10)
    yield* Effect.flip(cache.get(Query.defOf(Flaky), {}, () => Effect.fail("offline"), undefined))
    const run = yield* issue(QR.remove(Course, "A"))
    const previous = Effect.gen(function*() {
      const result = (yield* TestQuery.entry(Flaky, {}))!.view
      if (result._tag !== "Failure") return assert.fail("Expected the offline failure")
      return Option.getOrUndefined(result.previousSuccess)?.value
    })
    assert.isUndefined(yield* previous)
    run.failure()
    assert.strictEqual((yield* previous)?.title, "Piano")
  }).pipe(Effect.provide(services)))

it.effect("returns a new server generation to a post-delete read", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    ;(yield* issue()).success(QR.removed(Course, "A"))
    const cache = Query.internals(yield* Query.Cache)
    const stale = yield* Effect.exit(cache.get(Query.defOf(GetDetail), id, () => Effect.succeed(a), undefined))
    assert.strictEqual(stale._tag, "Failure")
    assert.strictEqual((yield* GetDetail.get(id)).title, "Jazz")
    assert.strictEqual((yield* GetCard.get(id)).title, "Jazz")
    assert.deepStrictEqual((yield* view(Schedule, {})).map((row) => row.id), ["B"])
  }).pipe(Effect.provide(services)))

it.effect("fetches an incompatible new single-record query during SSR", () =>
  Effect.gen(function*() {
    const server = yield* makeCache(true)
    yield* server.get(Query.defOf(Schedule), {}, () => Effect.succeed([a]), undefined)
    yield* server.get(Query.defOf(VersionedSeats), {}, () => Effect.succeed({ ...id, seats: 0, version: 2 }), undefined)
    let calls = 0
    const actual = yield* server.get(Query.defOf(GetCard), id, () =>
      Effect.sync(() => {
        calls++
        return { ...id, seats: 0, title: a.title }
      }), undefined)
    assert.deepStrictEqual([calls, actual.title], [1, a.title])
    assert.strictEqual(
      yield* server.get(Query.defOf(GetCard), id, () => Effect.die("unexpected refetch"), undefined),
      actual
    )
  }))

it.effect("publishes request and record predictions from one run together", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* GetCard.get(id)
    const seen = yield* watch(GetCard, id)
    const run = yield* issue(GetCard.patch(id, (v) => ({ ...v, title: "Pending" })), reserve)
    assert.lengthOf(seen, 1)
    assert.deepStrictEqual((seen[0] as AsyncResult.Success<typeof Card.Type>).value, {
      ...id,
      title: "Pending",
      seats: 1
    })
    run.failure()
  }).pipe(Effect.provide(services)))

it.effect("carries the server clearSuccess reuse fence into hydration", () =>
  Effect.gen(function*() {
    const server = yield* makeCache(true)
    const def = Query.defOf(Protected)
    const deny = () => Effect.andThen(Query.clearSuccess, Effect.fail("denied"))
    yield* Effect.flip(server.get(def, id, deny, undefined))
    yield* server.get(Query.defOf(Schedule), {}, () => Effect.succeed([a]), undefined)
    const client = yield* makeCache()
    client.hydrate(JSON.parse(JSON.stringify(server.dehydrate())))
    client.register(Query.defOf(Schedule))
    client.register(def)
    client.closeWindow()
    yield* TestClock.adjust(2)
    assert.strictEqual(client.peek(def, id)._tag, "Initial")
    assert.strictEqual(yield* Effect.flip(client.get(def, id, deny, undefined)), "denied")
    yield* client.get(def, id, () => Effect.succeed(a), undefined)
    yield* TestClock.adjust(2)
    const reused = yield* client.get(def, id, () => Effect.die("unexpected fetch"), undefined)
    assert.strictEqual(reused.title, "Piano")
  }))

it.effect("retains unrelated row identity on a later rename after deleting the first list member", () =>
  Effect.gen(function*() {
    const cache = Query.internals(yield* Query.Cache)
    const c = new Detail({ ...a, id: "C", teacher: { id: "V", name: "Sue" } })
    const initial = yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed([a, b, c]), undefined)
    ;(yield* issue()).success(QR.removed(Course, "A"))
    const survivors = yield* view(Schedule, {})
    assert.deepStrictEqual(survivors.map((r) => r.id), ["B", "C"])
    assert.strictEqual(survivors[1], initial[2])
    ;(yield* issue()).success(QR.set(Instructor, Staff, { id: "U", name: "May" }))
    const renamed = yield* view(Schedule, {})
    assert.strictEqual(renamed[0].teacher.name, "May")
    assert.strictEqual(renamed[1], survivors[1])
    ;(yield* issue()).success(QR.removed(Course, "B"))
    assert.strictEqual((yield* view(Schedule, {}))[0], initial[2])
  }).pipe(Effect.provide(services)))

it.effect("keeps a later authorized fetch eligible for reuse after an older SSR denial arrives", () =>
  Effect.gen(function*() {
    const def = Query.defOf(Protected)
    const server = yield* makeCache(true)
    yield* Effect.flip(server.get(def, id, () => Effect.andThen(Query.clearSuccess, Effect.fail("denied")), undefined))
    const tuple = server.dehydrate()[def.name][0]
    const client = yield* makeCache()
    client.hydrate({})
    client.closeWindow()
    yield* client.get(def, id, () => Effect.succeed(a), undefined)
    yield* client.get(Query.defOf(Schedule), {}, () => Effect.succeed([a]), undefined)
    client.hydrateLate(def.name, tuple)
    yield* TestClock.adjust(2)
    client.hydrateLate(def.name, tuple)
    const value = yield* client.get(def, id, () => Effect.die("unexpected fetch"), undefined)
    assert.strictEqual(value.title, a.title)
  }))

it.effect("rejects a read started before eviction compacted the record revision fences", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache()
    const def = Query.defOf(GetDetail)
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<Detail>()
    const slow = () => Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response))
    const reader = yield* cache.get(def, id, slow, undefined).pipe(Effect.forkScoped)
    yield* Deferred.await(started)
    // The cache can no longer prove whether A was among the evicted identities.
    const rows = Array.from({ length: 1025 }, (_, i) => new Detail({ ...b, id: String(i) }))
    yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed(rows), undefined)
    yield* TestClock.adjust(20)
    yield* Deferred.succeed(response, a)
    assert.strictEqual((yield* Fiber.await(reader))._tag, "Failure")
    assert.strictEqual(cache.peek(def, id)._tag, "Initial")
    assert.strictEqual((yield* cache.get(def, id, () => Effect.succeed(a), undefined)).id, "A")
  }))

it.effect("keeps the deleted revision out of detail after the tombstone table compacts", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache()
    const detail = Query.defOf(GetDetail)
    yield* cache.get(detail, id, () => Effect.succeed(a), undefined)
    cache.beginRun({ command: "Cancel", invalidates: [] }).finish({
      _tag: "Success",
      writes: [QR.removed(Course, "A")]
    })
    const rows = Array.from({ length: 1025 }, (_, i) => new Detail({ ...b, id: String(i) }))
    yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed(rows), undefined)
    yield* TestClock.adjust(20)
    const result = yield* Effect.exit(cache.get(detail, id, () => Effect.succeed(a), undefined))
    assert.strictEqual(result._tag, "Failure")
    const newer = new Detail({ ...a, version: 2 })
    assert.strictEqual((yield* cache.get(detail, id, () => Effect.succeed(newer), undefined)).version, 2)
  }))

it.effect("keeps a caller-only result issued before deletion out of the next generation", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache()
    const detail = Query.defOf(GetDetail)
    yield* cache.get(detail, id, () => Effect.succeed(a), undefined)
    const refresh = cache.beginRun({ command: "Inspect", invalidates: [GetDetail] })
    refresh.start()
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<Detail>()
    const read = yield* cache.get(detail, id, () =>
      Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response)), refresh).pipe(Effect.forkScoped)
    yield* Deferred.await(started)
    cache.beginRun({ command: "Cancel", invalidates: [] }).finish({
      _tag: "Success",
      writes: [QR.removed(Course, "A")]
    })
    cache.beginRun({ command: "Create", invalidates: [] }).finish({
      _tag: "Success",
      writes: [QR.created(Course, Detail, new Detail({ ...a, title: "New class", version: 2 }))]
    })
    yield* Deferred.succeed(response, a)
    const exit = yield* Fiber.await(read)
    refresh.finish({ _tag: "Stopped" })
    assert.strictEqual(exit._tag, "Failure")
  }))

it.effect("checks revision compatibility again on a previously bound SSR card", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache(true)
    yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed([a]), undefined)
    const card = Query.defOf(GetCard)
    const fromSchedule = yield* cache.get(card, id, () => Effect.die("unexpected first fetch"), undefined)
    assert.strictEqual(fromSchedule.title, "Piano")
    yield* cache.get(Query.defOf(VersionedSeats), {}, () => Effect.succeed({ ...id, seats: 0, version: 2 }), undefined)
    let calls = 0
    const next = yield* cache.get(card, id, () =>
      Effect.sync(() => {
        calls++
        return { ...id, seats: 0, title: "Jazz" }
      }), undefined)
    assert.deepStrictEqual([calls, next.title, next.seats], [1, "Jazz", 0])
    assert.strictEqual(yield* cache.get(card, id, () => Effect.die("unexpected refetch"), undefined), next)
  }))

for (const predictRename of [false, true]) {
  it.effect(
    "preserves unrelated rows across a nested change and rollback, predict rename = " + predictRename,
    () =>
      Effect.gen(function*() {
        yield* Schedule.get({})
        const run = yield* issue(reserve)
        const before = yield* view(Schedule, {})
        const rename = predictRename ? yield* issue(QR.patch(Instructor, "U", { name: "May" })) : yield* issue()
        const pending = yield* view(Schedule, {})
        rename.success(QR.set(Instructor, Staff, { id: "U", name: "May" }))
        const after = yield* view(Schedule, {})
        assert.strictEqual(after[1].teacher.name, "May")
        assert.strictEqual(after[0].seats, 1)
        assert.strictEqual(after[0], before[0])
        if (predictRename) assert.strictEqual(after[1], pending[1])
        run.failure()
        const restored = yield* view(Schedule, {})
        assert.strictEqual(restored[0].seats, 2)
        assert.strictEqual(restored[1], after[1])
      }).pipe(Effect.provide(services))
  )
}

it.effect("keeps a confirmed reservation ahead of an unversioned read across corroboration and eviction", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache()
    const detail = Query.defOf(GetDetail)
    yield* cache.get(detail, id, () => Effect.succeed(a), undefined)
    const search = Query.defOf(Search)
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<ReadonlyArray<typeof Card.Type>>()
    const args = { topic: "music" }
    const read = yield* cache.get(
      search,
      args,
      () => Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response)),
      undefined
    ).pipe(Effect.forkScoped)
    yield* Deferred.await(started)
    cache.beginRun({ command: "Reserve", invalidates: [] }).finish({
      _tag: "Success",
      writes: [confirm(1)]
    })
    const confirmed = new Detail({ ...a, version: 2, seats: 1 })
    yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed([confirmed]), undefined)
    yield* TestClock.adjust(20)
    assert.strictEqual(cache.peek(detail, id)._tag, "Initial")
    yield* Deferred.succeed(response, [{ ...id, title: a.title, seats: 2 }])
    const exit = yield* Fiber.await(read)
    assert.strictEqual(exit._tag, "Success")
    if (exit._tag === "Success") assert.deepStrictEqual(exit.value, [])
  }))

it.effect("notifies a mounted watcher when a late SSR denial clears a reused success", () =>
  Effect.gen(function*() {
    const def = Query.defOf(Protected)
    const server = yield* makeCache(true)
    yield* Effect.flip(server.get(def, id, () => Effect.andThen(Query.clearSuccess, Effect.fail("denied")), undefined))
    const client = yield* makeCache()
    client.hydrate({})
    client.closeWindow()
    yield* client.get(Query.defOf(Schedule), {}, () => Effect.succeed([a]), undefined)
    const seen: Array<string> = []
    const handle = client.watch(def, id, () => Effect.die("unexpected fetch"), (r) => seen.push(r._tag), undefined)
    yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
    assert.strictEqual(handle.current()._tag, "Success")
    client.hydrateLate(def.name, server.dehydrate()[def.name][0])
    assert.strictEqual(handle.current()._tag, "Initial")
    assert.deepStrictEqual(seen, ["Initial"])
  }))

it.effect("keeps unrelated keys readable when many deleted keys compact into the same bucket", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache()
    cache.beginRun({ command: "Cancel", invalidates: [] }).finish({
      _tag: "Success",
      writes: Array.from({ length: 1025 }, (_, i) => QR.removed(Course, String(i)))
    })
    // These IDs share a bucket with several of the deletions.
    const rows = ["144", "203", "10000", "20000"].map((id) => new Detail({ ...a, id }))
    const result = yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed(rows), undefined)
    assert.deepStrictEqual(result, rows.slice(2))
  }))

it.effect("orders an equal unversioned Command result against an older Command", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const seen = yield* watch(Schedule, {})
    const older = yield* issue()
    const newer = yield* issue()
    newer.success(QR.set(Course, Card, { ...id, title: a.title, seats: 2 }))
    older.success(QR.set(Course, Card, { ...id, title: a.title, seats: 1 }))
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 2)
    assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
    assert.lengthOf(seen, 0)
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

it.effect("awaits the server count when a void reservation conflicts with a newer confirmation", () => {
  let remaining = 2
  let countReads = 0
  return Effect.gen(function*() {
    yield* Schedule.get({})
    yield* Count.get({})
    yield* watch(Count, {})
    const older = yield* issue(reserve)
    const newer = yield* issue(reserve)
    remaining = 1
    newer.success(confirm(remaining))
    remaining = 0
    assert.deepStrictEqual(newer.awaited(), [])
    older.success()
    assert.deepStrictEqual(older.awaited()!.map((entry) => entry.query), ["Count"])
    assert.strictEqual(yield* Count.get({}), 0)
    assert.strictEqual(countReads, 2)
    const card = yield* GetCard.get(id).pipe(
      Effect.provide(GetCard.toLayer(() => Effect.succeed({ ...a, seats: remaining })))
    )
    assert.strictEqual(card.seats, 0)
  }).pipe(Effect.provide(Layer.merge(
    services,
    Count.toLayer(() =>
      Effect.sync(() => {
        countReads++
        return remaining > 0 ? 1 : 0
      })
    )
  )))
})

it.effect("expires an identity-only lookup with the supplying request", () => {
  const Identity = Schema.Struct({ id: Schema.String })
  class LookupId extends Query.Service<LookupId>()("LookupId", {
    args: { id: Schema.String },
    success: Identity,
    staleTime: 10000,
    sharing: { reuse: ({ id }) => QR.ref(Course, Identity, id) }
  }) {}
  let calls = 0
  return Effect.gen(function*() {
    yield* Schedule.get({})
    yield* LookupId.get(id)
    assert.strictEqual(calls, 0)
    yield* TestClock.adjust(500)
    ;(yield* issue()).success(QR.set(Course, Card, a))
    yield* TestClock.adjust(501)
    yield* LookupId.get(id)
    assert.strictEqual(calls, 1)
  }).pipe(Effect.provide(Layer.merge(
    services,
    LookupId.toLayer(() =>
      Effect.sync(() => {
        calls++
        return id
      })
    )
  )))
})

it.effect("releases an observed title on rollback while a seat change is still pending", () => {
  const Class = QR.make<typeof Card.Type>()("UnversionedClass", { id: "id", idSchema: Schema.String })
  const sharing = { projections: [QR.project(Class, Card)] }
  class ScheduleCards extends Query.Service<ScheduleCards>()("ScheduleCards", {
    success: Schema.Array(Card),
    staleTime: 1000,
    sharing
  }) {}
  class TitleSearch extends Query.Service<TitleSearch>()("TitleSearch", {
    success: Schema.Array(Card),
    staleTime: 1000,
    sharing
  }) {}
  const seats = Schema.Struct({ id: Schema.String, seats: Schema.Number })
  return Effect.gen(function*() {
    yield* ScheduleCards.get({})
    const rename = yield* issue(QR.patch(Class, "A", { title: "Predicted" }))
    const reservation = yield* issue(QR.patch(Class, "A", { seats: (n) => n - 1 }))
    yield* TitleSearch.get({})
    assert.strictEqual((yield* view(ScheduleCards, {}))[0].title, "Predicted")
    rename.failure()
    const [pending] = yield* view(ScheduleCards, {})
    assert.strictEqual(pending.title, "Server title")
    assert.strictEqual(pending.seats, 1)
    reservation.success(QR.set(Class, seats, { ...id, seats: 1 }))
    const [row] = yield* view(ScheduleCards, {})
    assert.strictEqual(row.seats, 1)
    assert.strictEqual(row.title, "Server title")
  }).pipe(Effect.provide(Layer.mergeAll(
    TestQuery.layer(),
    ScheduleCards.toLayer(() => Effect.succeed([a])),
    TitleSearch.toLayer(() => Effect.succeed([{ ...a, title: "Server title" }]))
  )))
})

it.effect("holds a shared revision until both observed fields can be reconciled", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const rename = yield* issue(QR.patch(Course, "A", { title: "Predicted" }))
    const reservation = yield* issue(reserve)
    yield* Query.invalidate(GetDetail)
    yield* GetDetail.get(id).pipe(
      Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, title: "Jazz", seats: 1, version: 2 }))))
    )
    rename.failure()
    const [pending] = yield* view(Schedule, {})
    assert.strictEqual(pending.title, "Jazz")
    assert.strictEqual(pending.seats, 1)
    assert.strictEqual(pending.version, 1)
    reservation.failure()
    const [resolved] = yield* view(Schedule, {})
    assert.strictEqual(resolved.title, "Jazz")
    assert.strictEqual(resolved.seats, 1)
    assert.strictEqual(resolved.version, 2)
    assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
  }).pipe(Effect.provide(services)))

it.effect("preserves the highest observed revision when two responses wait on one pending field", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const reservation = yield* issue(reserve)
    yield* QR.observe(Course, Availability, { ...id, seats: 0, version: 3 })
    yield* QR.observe(Course, Availability, { ...id, seats: 1, version: 2 })
    reservation.failure()
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.seats, row.version], [0, 3])
  }).pipe(Effect.provide(services)))

it.effect("a newer query revision survives an older Command confirmation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const reservation = yield* issue(reserve)
    yield* VersionedSeats.get({}).pipe(
      Effect.provide(VersionedSeats.toLayer(() => Effect.succeed({ ...id, seats: 0, version: 3 })))
    )
    reservation.success(confirm(1, 2))
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.seats, row.version], [0, 3])
    assert.strictEqual((yield* view(VersionedSeats, {})).seats, 0)
  }).pipe(Effect.provide(services)))

it.effect("an unchanged late response cannot shorten a fresh schedule's identity evidence", () =>
  Effect.gen(function*() {
    class Slow extends Query.Service<Slow>()("Slow", {
      success: Schema.Array(Card),
      staleTime: 0,
      sharing: { projections: [cards] }
    }) {}
    const cache = yield* makeCache()
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<ReadonlyArray<typeof Card.Type>>()
    const read = yield* cache.get(
      Query.defOf(Slow),
      {},
      () => Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response)),
      undefined
    ).pipe(Effect.forkScoped)
    yield* Deferred.await(started)
    yield* cache.get(Query.defOf(Schedule), {}, () => Effect.succeed([a]), undefined)
    yield* Deferred.succeed(response, [a])
    yield* Fiber.join(read)
    let calls = 0
    const card = yield* cache.get(Query.defOf(GetCard), id, () =>
      Effect.sync(() => {
        calls++
        return a
      }), undefined)
    assert.strictEqual(card.title, a.title)
    assert.strictEqual(calls, 0)
  }))

for (const newestFirst of [false, true]) {
  it.effect(`retains unchanged seats with a held title when v4 arrives ${newestFirst ? "first" : "last"}`, () =>
    Effect.gen(function*() {
      yield* Schedule.get({})
      const changes = yield* issue(reserve, QR.patch(Course, "A", { title: "Predicted" }))
      const older = QR.observe(Course, Availability, { ...id, seats: 0, version: 3 })
      const newer = QR.observe(Course, Detail, new Detail({ ...a, title: "Jazz", version: 4 }))
      yield* (newestFirst ? newer : older)
      yield* (newestFirst ? older : newer)
      changes.failure()
      const [row] = yield* view(Schedule, {})
      assert.deepStrictEqual([row.seats, row.title, row.version], [2, "Jazz", 4])
    }).pipe(Effect.provide(services)))
}

it.effect("retains an eligible post-write read when a stale observation arrives during a pending rename", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const confirmed = yield* issue()
    confirmed.success(QR.set(Instructor, Staff, { ...tutor, name: "May" }))
    const rename = yield* issue(QR.patch(Instructor, "T", { name: "Predicted" }))
    yield* Lookup.get({}).pipe(Effect.provide(Lookup.toLayer(() => Effect.succeed({ ...tutor, name: "June" }))))
    yield* QR.observe(Instructor, Staff, tutor)
    rename.failure()
    assert.strictEqual((yield* view(Schedule, {}))[0].teacher.name, "June")
  }).pipe(Effect.provide(services)))

it.effect("diagnoses an unsupported placement even when the projection also has a supported placement", () =>
  Effect.gen(function*() {
    class Mixed extends Query.Service<Mixed>()("Mixed", {
      success: Schema.Struct({ primary: Card, selected: Schema.Union([Card, Schema.String]) }),
      staleTime: 1000,
      sharing: { projections: [cards] }
    }) {}
    const cache = Query.internals(yield* Query.Cache)
    const read = () => Effect.succeed({ primary: a, selected: a })
    const result = yield* Effect.exit(cache.get(Query.defOf(Mixed), {}, read, undefined))
    assert.strictEqual(result._tag, "Failure")
    const [problem] = yield* TestQuery.expectProblem("InvalidSharing")
    assert.include(problem.message, "$.selected")
  }).pipe(Effect.provide(services)))

it.effect("keeps the newest title when revisions arrive out of order during a reservation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const reservation = yield* issue(reserve)
    yield* QR.observe(Course, Detail, new Detail({ ...a, version: 4, seats: 0, title: "Newest" }))
    yield* QR.observe(Course, Card, { ...id, seats: 0, title: "Newest" })
    yield* QR.observe(Course, Detail, new Detail({ ...a, version: 3, seats: 1, title: "Older" }))
    const [pending] = yield* view(Schedule, {})
    assert.strictEqual(pending.title, "Newest")
    reservation.failure()
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.version, row.seats, row.title], [4, 0, "Newest"])
    assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
  }).pipe(Effect.provide(services)))

it.effect("admits a delayed v2 detail title after v2 availability advanced the floor", () =>
  Effect.gen(function*() {
    const cache = yield* makeCache()
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<Detail>()
    const read = yield* cache.get(Query.defOf(GetDetail), id, () =>
      Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response)), undefined).pipe(Effect.forkScoped)
    yield* Deferred.await(started)
    yield* cache.get(Query.defOf(Schedule), {}, () =>
      Effect.succeed([a]), undefined)
    yield* cache.get(Query.defOf(VersionedSeats), {}, () =>
      Effect.succeed({ ...id, seats: 1, version: 2 }), undefined)
    yield* Deferred.succeed(response, new Detail({ ...a, seats: 1, version: 2, title: "Jazz" }))
    const actual = yield* Fiber.join(read)
    assert.deepStrictEqual([actual.version, actual.seats, actual.title], [2, 1, "Jazz"])
  }))

it("rejects hidden identity and revision fields before installing a patch", () => {
  const definition = QR.make<{ tenant: string; id: string; version: number; title: string }>()("Course", {
    id: ["tenant", "id"],
    idSchema: Schema.Tuple([Schema.String, Schema.String]),
    revision: "version"
  })
  for (const field of ["tenant", "id", "version"]) {
    const changes = { title: "Jazz", [field]: "other" }
    assert.throws(() => QR.patch(definition, ["tenant", "A"], changes), TypeError, field)
  }
})

it.effect("retains a new instructor learned during an optimistic deletion when deletion fails", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const deletion = yield* issue(QR.remove(Course, "A"))
    const teacher = { id: "V", name: "June" }
    yield* Query.invalidate(GetDetail)
    yield* GetDetail.get(id).pipe(
      Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, teacher, version: 2 }))))
    )
    assert.deepStrictEqual((yield* view(Schedule, {})).map((row) => row.id), ["B"])
    deletion.failure()
    const rows = yield* view(Schedule, {})
    assert.deepStrictEqual(rows.map((row) => row.id), ["A", "B"])
    assert.deepStrictEqual(rows[0].teacher, teacher)
    assert.strictEqual(rows[0].version, 2)
  }).pipe(Effect.provide(services)))

it.effect("releases nested records when a pending observation is replaced or deletion succeeds", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const deletion = yield* issue(QR.remove(Course, "A"))
    const observe = (id: string, version: number) =>
      QR.observe(Course, Detail, new Detail({ ...a, teacher: { id, name: "June" }, version }))
    yield* observe("V", 2)
    yield* observe("W", 3)
    assert.isTrue(Option.isNone(yield* QR.peek(Instructor, Staff, "V")))
    assert.isTrue(Option.isSome(yield* QR.peek(Instructor, Staff, "W")))
    deletion.success()
    assert.isTrue(Option.isNone(yield* QR.peek(Instructor, Staff, "W")))
  }).pipe(Effect.provide(services)))

it.effect("requires recreation to exceed the revision observed during deletion", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const deletion = yield* issue(QR.remove(Course, "A"))
    yield* VersionedSeats.get({}).pipe(
      Effect.provide(VersionedSeats.toLayer(() => Effect.succeed({ ...id, seats: 0, version: 4 })))
    )
    deletion.success()
    assert.isTrue(Option.isNone(yield* QR.peek(Course, Detail, "A")))
    const read = (version: number) =>
      GetDetail.get(id).pipe(
        Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, version }))))
      )
    assert.strictEqual((yield* Effect.exit(read(2)))._tag, "Failure")
    assert.strictEqual((yield* Effect.exit(read(4)))._tag, "Failure")
    assert.isTrue(Option.isNone(yield* QR.peek(Course, Detail, "A")))
    assert.strictEqual((yield* read(5)).version, 5)
  }).pipe(Effect.provide(services)))

it.effect("keeps a void reservation ahead of a delayed response to an earlier rename", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const rename = yield* issue(QR.patch(Course, "A", { title: "Jazz" }))
    const reservation = yield* issue(reserve)
    reservation.success()
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    rename.success(QR.set(Course, Detail, new Detail({ ...a, title: "Jazz", version: 2 })))
    const [row] = yield* view(Schedule, {})
    assert.strictEqual(row.title, "Jazz")
    assert.strictEqual(row.seats, 1)
    assert.isTrue((yield* TestQuery.entry(Schedule, {}))!.stale)
    yield* GetDetail.get(id).pipe(
      Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...row, seats: 0, version: 3 }))))
    )
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 0)
    assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
  }).pipe(Effect.provide(services)))

it.effect("allows reuse after an identical non-authoritative observation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const seen = yield* watch(Schedule, {})
    yield* QR.observe(Course, Availability, { ...id, seats: 2, version: 1 })
    assert.lengthOf(seen, 0)
    yield* GetCard.get(id)
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

it.effect("reconciles a newer revision after its supplying request expires", () =>
  Effect.gen(function*() {
    class Short extends Query.Service<Short>()("Short", {
      success: Availability,
      staleTime: 1000,
      idleTimeToLive: 1,
      sharing: { projections: [QR.project(Course, Availability)] }
    }) {}
    yield* Schedule.get({})
    const reservation = yield* issue(reserve)
    yield* Short.get({}).pipe(
      Effect.provide(Short.toLayer(() => Effect.succeed({ ...id, seats: 0, version: 3 })))
    )
    yield* TestClock.adjust(10)
    assert.strictEqual((yield* Short.peek({}))._tag, "Initial")
    reservation.success(confirm(1, 2))
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.seats, row.version], [0, 3])
  }).pipe(Effect.provide(services)))

for (const returned of [false, true]) {
  it.effect(
    "an earlier rename cannot undo a reservation without a comparable revision, returned card = " + returned,
    () =>
      Effect.gen(function*() {
        yield* Schedule.get({})
        const reservation = yield* issue(reserve)
        if (returned) reservation.success(QR.set(Course, Card, { ...id, title: a.title, seats: 1 }))
        else reservation.success()
        yield* QR.observe(Course, Detail, new Detail({ ...a, version: 2, title: "Earlier rename" }))
        const [row] = yield* view(Schedule, {})
        assert.strictEqual(row.seats, 1)
        assert.isTrue((yield* TestQuery.entry(Schedule, {}))!.stale)
      }).pipe(Effect.provide(services))
  )
}

it.effect("rejects a read started before a void reservation settled on an empty cache", () =>
  Effect.gen(function*() {
    const reservation = yield* issue(reserve)
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<Detail>()
    const reader = yield* GetDetail.get(id).pipe(
      Effect.provide(
        GetDetail.toLayer(() => Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response)))
      ),
      Effect.forkScoped
    )
    yield* Deferred.await(started)
    reservation.success()
    yield* Deferred.succeed(response, a)
    assert.strictEqual((yield* Fiber.await(reader))._tag, "Failure")
    const current = yield* GetDetail.get(id).pipe(
      Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, seats: 1, version: 2 }))))
    )
    assert.strictEqual(current.seats, 1)
    assert.lengthOf(yield* TestQuery.fetches, 2)
  }).pipe(Effect.provide(services)))

it.effect("keeps a missing seat count unresolved without discarding a cached title", () =>
  Effect.gen(function*() {
    const Title = Schema.Struct({ id: Schema.String, title: Schema.String })
    class Titles extends Query.Service<Titles>()("Titles", {
      staleTime: 1000,
      success: Title,
      sharing: { projections: [QR.project(Course, Title)] }
    }) {}
    yield* Titles.get({}).pipe(Effect.provide(Titles.toLayer(() => Effect.succeed(a))))
    const reservation = yield* issue(reserve)
    reservation.success()
    yield* QR.observe(Course, Detail, new Detail({ ...a, title: "Earlier rename", version: 2 }))
    assert.strictEqual((yield* view(Titles, {})).title, "Earlier rename")
    assert.isTrue(Option.isNone(yield* QR.peek(Course, Card, "A")))
    const current = yield* GetDetail.get(id).pipe(
      Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, seats: 1, version: 3 }))))
    )
    assert.strictEqual(current.seats, 1)
    assert.isFalse((yield* TestQuery.entry(GetDetail, id))!.stale)
  }).pipe(Effect.provide(services)))

it.effect("revalidates a mounted detail when its first response predates a void success", () =>
  Effect.gen(function*() {
    const reservation = yield* issue(reserve)
    const started = yield* Deferred.make<void>()
    const response = yield* Deferred.make<Detail>()
    let calls = 0
    const cache = Query.internals(yield* Query.Cache)
    const handle = cache.watch(
      Query.defOf(GetDetail),
      id,
      () =>
        ++calls === 1
          ? Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response))
          : Effect.succeed(new Detail({ ...a, seats: 1, version: 2 })),
      () => {},
      undefined
    )
    yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
    yield* Deferred.await(started)
    reservation.success()
    yield* Deferred.succeed(response, a)
    yield* TestClock.adjust(1)
    assert.strictEqual(calls, 2)
    assert.strictEqual((yield* view(GetDetail, id)).seats, 1)
  }).pipe(Effect.provide(services)))

it.effect("retains an unregistered SSR denial through unrelated tag invalidation", () =>
  Effect.gen(function*() {
    const server = yield* makeCache(true)
    const def = Query.defOf(Protected)
    const deny = () => Effect.andThen(Query.clearSuccess, Effect.fail("denied"))
    yield* Effect.flip(server.get(def, id, deny, undefined))
    yield* server.get(Query.defOf(Schedule), {}, () => Effect.succeed([a, b]), undefined)
    const client = yield* makeCache()
    client.hydrate(JSON.parse(JSON.stringify(server.dehydrate())))
    client.register(Query.defOf(Schedule))
    client.closeWindow()
    client.beginRun({ command: "Edit", invalidates: [Query.Tag("Unrelated")] }).finish({
      _tag: "Success",
      writes: []
    })
    const other = yield* client.get(def, { id: "B" }, () => Effect.die("unexpected fetch"), undefined)
    assert.strictEqual(other.id, "B")
    assert.strictEqual(yield* Effect.flip(client.get(def, id, deny, undefined)), "denied")
  }))

it.effect("allows reuse again after a successful post-invalidation fetch expires from memory", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    let calls = 0
    const read = Protected.get(id).pipe(
      Effect.provide(Protected.toLayer(() =>
        Effect.sync(() => {
          calls++
          return a
        })
      ))
    )
    yield* read
    assert.strictEqual(calls, 0)
    yield* Protected.invalidate(id)
    yield* read
    assert.strictEqual(calls, 1)
    yield* Schedule.invalidate()
    yield* Schedule.get({})
    yield* TestClock.adjust(10)
    assert.strictEqual((yield* Protected.peek(id))._tag, "Initial")
    yield* read
    assert.strictEqual(calls, 1)

    // The earlier fetch cannot satisfy a newer invalidation, even after a failed retry.
    yield* TestClock.adjust(10)
    yield* Protected.invalidate()
    const cache = Query.internals(yield* Query.Cache)
    const failed = cache.get(Query.defOf(Protected), id, () => Effect.fail("offline"), undefined)
    assert.strictEqual(yield* Effect.flip(failed), "offline")
    yield* TestClock.adjust(10)
    yield* read
    assert.strictEqual(calls, 2)
  }).pipe(Effect.provide(services)))

for (const confirming of [false, true]) {
  it.effect(`keeps equal overlapping searches on their own deadlines, confirmation = ${confirming}`, () =>
    Effect.gen(function*() {
      const started = yield* Deferred.make<void>()
      const response = yield* Deferred.make<ReadonlyArray<typeof Card.Type>>()
      const slow = { topic: "slow" }
      const fast = { topic: "fast" }
      const read = yield* Search.get(slow).pipe(
        Effect.provide(
          Search.toLayer(() => Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(response)))
        ),
        Effect.forkScoped
      )
      yield* Deferred.await(started)
      yield* Search.get(fast)
      yield* TestClock.adjust(250)
      if (confirming) (yield* issue()).success(QR.set(Course, Card, a))
      yield* TestClock.adjust(250)
      yield* Deferred.succeed(response, [a])
      yield* Fiber.join(read)
      yield* Search.get(fast)
      yield* Search.get(slow)
      assert.lengthOf(yield* TestQuery.fetches, 2)
      yield* TestClock.adjust(501)
      yield* Search.get(slow)
      assert.lengthOf(yield* TestQuery.fetches, 2)
      yield* Search.get(fast)
      assert.lengthOf(yield* TestQuery.fetches, 3)
    }).pipe(Effect.provide(services)))
}

it.effect("revalidates seats first learned during a reservation that fails", () =>
  Effect.gen(function*() {
    let current = a
    const read = Schedule.get({}).pipe(Effect.provide(Schedule.toLayer(() => Effect.sync(() => [current]))))
    const reservation = yield* issue(reserve)
    yield* read
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    current = new Detail({ ...a, seats: 0, version: 2 })
    reservation.failure()
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 2)
    assert.strictEqual((yield* read)[0].seats, 0)
    assert.lengthOf(yield* TestQuery.fetches, 2)
  }).pipe(Effect.provide(services)))

it.effect("revalidates a mounted provisional source once after the last reservation settles", () =>
  Effect.gen(function*() {
    const first = yield* issue(reserve)
    const second = yield* issue(reserve)
    yield* Schedule.get({})
    yield* watch(Schedule, {})
    first.failure()
    yield* TestClock.adjust(1)
    assert.lengthOf(yield* TestQuery.fetches, 1)
    second.failure()
    yield* TestClock.adjust(1)
    assert.lengthOf(yield* TestQuery.fetches, 2)
    yield* Schedule.get({})
    assert.lengthOf(yield* TestQuery.fetches, 2)
  }).pipe(Effect.provide(services)))

for (const cold of [false, true]) {
  it.effect(`keeps a mounted detail Initial until deletion settles, cold = ${cold}`, () =>
    Effect.gen(function*() {
      if (!cold) yield* Schedule.get({})
      yield* TestClock.adjust(1001)
      const removing = yield* issue(QR.remove(Course, "A"))
      const cache = Query.internals(yield* Query.Cache)
      let calls = 0
      const handle = cache.watch(
        Query.defOf(Protected),
        id,
        () => {
          calls++
          return Effect.fail("missing")
        },
        () => {},
        undefined,
        { patched: true }
      )
      yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
      yield* TestClock.adjust(1)
      const pending = [handle.patchedView().result._tag, calls]
      removing.success()
      assert.deepStrictEqual(removing.awaited()?.map((entry) => entry.query), ["Protected"])
      yield* TestClock.adjust(1)
      assert.deepStrictEqual([pending, [handle.patchedView().result._tag, calls]], [["Initial", 0], ["Failure", 1]])
    }).pipe(Effect.provide(services)))
}

it.effect("resumes a cold detail only after the last pending deletion rolls back", () =>
  Effect.gen(function*() {
    const first = yield* issue(QR.remove(Course, "A"))
    const second = yield* issue(QR.remove(Course, "A"))
    yield* watch(GetDetail, id)
    first.failure()
    yield* TestClock.adjust(1)
    assert.lengthOf(yield* TestQuery.fetches, 0)
    second.failure()
    yield* TestClock.adjust(1)
    assert.lengthOf(yield* TestQuery.fetches, 1)
    assert.strictEqual((yield* view(GetDetail, id)).title, "Jazz")
  }).pipe(Effect.provide(services)))

it.effect("suspends an expired detail while a required instructor is being deleted", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* TestClock.adjust(1001)
    const removing = yield* issue(QR.remove(Instructor, "T"))
    yield* watch(GetDetail, id)
    yield* TestClock.adjust(1)
    assert.lengthOf(yield* TestQuery.fetches, 1)
    assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
    removing.failure()
    yield* TestClock.adjust(1)
    assert.lengthOf(yield* TestQuery.fetches, 2)
    assert.strictEqual((yield* view(GetDetail, id)).title, "Jazz")
  }).pipe(Effect.provide(services)))

const runningDetail = Effect.fnUntraced(function*(first: Effect.Effect<typeof Card.Type, string>) {
  const started = yield* Deferred.make<void>()
  let calls = 0
  const cache = Query.internals(yield* Query.Cache)
  const handle = cache.watch(
    Query.defOf(Protected),
    id,
    () => ++calls === 1 ? Effect.andThen(Deferred.succeed(started, undefined), first) : Effect.fail("missing"),
    () => {},
    undefined,
    { patched: true }
  )
  yield* Effect.addFinalizer(() => Effect.sync(handle.unregister))
  yield* Deferred.await(started)
  return () => [handle.patchedView().result._tag, calls]
})

for (const optimistic of [false, true]) {
  it.effect(`revalidates a detail first fetched before deletion, optimistic = ${optimistic}`, () =>
    Effect.gen(function*() {
      const response = yield* Deferred.make<typeof Card.Type>()
      const state = yield* runningDetail(Deferred.await(response))
      const deletion = optimistic ? yield* issue(QR.remove(Course, "A")) : yield* issue()
      if (optimistic) deletion.success()
      else deletion.success(QR.removed(Course, "A"))
      assert.deepStrictEqual(deletion.outstanding().map((entry) => entry.query), ["Protected"])
      yield* Deferred.succeed(response, a)
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(state(), ["Failure", 2])
      assert.deepStrictEqual(deletion.outstanding(), [])
    }).pipe(Effect.provide(services)))
}

it.effect("suspends a running watch and resumes the cold request on rollback", () =>
  Effect.gen(function*() {
    const response = yield* Deferred.make<void>()
    const state = yield* runningDetail(Effect.andThen(Deferred.await(response), Effect.fail("offline")))
    const deletion = yield* issue(QR.remove(Course, "A"))
    yield* Deferred.succeed(response, undefined)
    yield* TestClock.adjust(1)
    assert.deepStrictEqual(state(), ["Initial", 1])
    deletion.failure()
    yield* TestClock.adjust(1)
    assert.deepStrictEqual(state(), ["Failure", 2])
  }).pipe(Effect.provide(services)))

it.effect("defers an invalidation that would restart a running watch during deletion", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* TestClock.adjust(1001)
    const state = yield* runningDetail(Effect.never)
    const deletion = yield* issue(QR.remove(Course, "A"))
    yield* Protected.invalidate(id)
    yield* TestClock.adjust(1)
    assert.deepStrictEqual(state(), ["Initial", 1])
    deletion.success()
    yield* TestClock.adjust(1)
    assert.deepStrictEqual(state(), ["Failure", 2])
  }).pipe(Effect.provide(services)))

it.effect("does not restart a settled removal when an overlapping deletion fails", () =>
  Effect.gen(function*() {
    const state = yield* runningDetail(Effect.never)
    const first = yield* issue(QR.remove(Course, "A"))
    const second = yield* issue(QR.remove(Course, "A"))
    second.success()
    yield* TestClock.adjust(1)
    assert.deepStrictEqual(state(), ["Failure", 2])
    first.failure()
    yield* TestClock.adjust(1)
    assert.deepStrictEqual(state(), ["Failure", 2])
  }).pipe(Effect.provide(services)))

it.effect("keeps a request patch from restoring a deleted generation", () =>
  Effect.gen(function*() {
    const original = yield* Schedule.get({})
    const draft = original.map((row) => row.id === "A" ? new Detail({ ...row, title: "Edited" }) : row)
    const saving = yield* issue(Schedule.patch({}, () => draft))
    ;(yield* issue()).success(QR.removed(Course, "A"))
    assert.deepStrictEqual((yield* view(Schedule, {})).map((row) => row.title), ["Piano"])
    ;(yield* issue()).success(QR.created(Course, Detail, new Detail({ ...a, version: 2, title: "New" })))
    assert.deepStrictEqual((yield* view(Schedule, {})).map((row) => row.title), ["Piano"])
    saving.failure()
  }).pipe(Effect.provide(services)))

for (const settleFirst of [true, false]) {
  it.effect(`does not retarget an assignment after instructor recreation, settleFirst = ${settleFirst}`, () =>
    Effect.gen(function*() {
      yield* Schedule.get({})
      const link = QR.link(Instructor, "U")
      const assign = QR.patch(Course, "A", { assistant: link, mentor: () => Option.some(link) })
      const assigning = yield* issue(assign)
      assert.strictEqual((yield* view(Schedule, {}))[0].assistant?.name, "Joe")
      if (settleFirst) assigning.success()
      ;(yield* issue()).success(QR.removed(Instructor, "U"))
      assert.isNull((yield* view(Schedule, {}))[0].assistant)
      const replacement = { id: "U", name: "New" }
      ;(yield* issue()).success(QR.created(Instructor, Staff, replacement))
      yield* Lookup.get({}).pipe(Effect.provide(Lookup.toLayer(() => Effect.succeed(replacement))))
      ;(yield* issue()).success(confirm(1))
      assert.isNull((yield* view(Schedule, {}))[0].assistant)
      if (!settleFirst) assigning.success()
      const [row] = yield* view(Schedule, {})
      assert.isNull(row.assistant)
      assert.deepStrictEqual(row.mentor, Option.none())
      const reassigned = yield* issue(assign)
      assert.deepStrictEqual((yield* view(Schedule, {}))[0].assistant, replacement)
      reassigned.failure()
      assert.isNull((yield* view(Schedule, {}))[0].assistant)
    }).pipe(Effect.provide(services)))
}

it.effect("keeps a new assignment visible through an older request title patch", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const editing = yield* issue(
      Schedule.patch({}, (rows) => rows.map((row) => new Detail({ ...row, title: "Edited" })))
    )
    ;(yield* issue()).success(QR.removed(Instructor, "U"))
    const replacement = { id: "U", name: "New" }
    ;(yield* issue()).success(QR.created(Instructor, Staff, replacement))
    yield* Lookup.get({}).pipe(Effect.provide(Lookup.toLayer(() => Effect.succeed(replacement))))
    const assigning = yield* issue(QR.patch(Course, "A", { assistant: QR.link(Instructor, "U") }))
    const [row] = yield* view(Schedule, {})
    assert.strictEqual(row.title, "Edited")
    assert.deepStrictEqual(row.assistant, replacement)
    assigning.failure()
    editing.failure()
  }).pipe(Effect.provide(services)))

it.effect("publishes deletion to a watched detail whose request patch introduces the reference", () =>
  Effect.gen(function*() {
    yield* GetDetail.get(id)
    const seen = yield* watch(GetDetail, id)
    const editing = yield* issue(GetDetail.patch(id, (d) => new Detail({ ...d, assistant: b.teacher })))
    const deleting = yield* issue(QR.remove(Instructor, "U"))
    deleting.failure()
    ;(yield* issue()).success(QR.removed(Instructor, "U"))
    assert.deepStrictEqual(
      seen.map((result) => (result as AsyncResult.Success<Detail>).value.assistant),
      [b.teacher, null, b.teacher, null]
    )
    assert.lengthOf(yield* TestQuery.fetches, 1)
    editing.failure()
  }).pipe(Effect.provide(services)))

it.effect("applies request patches only to visible successes during optimistic deletion", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* GetDetail.get(id)
    const other = { id: "B" }
    yield* GetDetail.get(other)
    const deleting = yield* issue(QR.remove(Course, "A"))
    const edit = (d: Detail) => new Detail({ ...d, title: d.title + "!" })
    const editing = yield* issue(GetDetail.patch(id, edit), GetDetail.patchAll(edit))
    assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
    assert.strictEqual((yield* view(GetDetail, other)).title, "Piano!")
    deleting.failure()
    assert.strictEqual((yield* view(GetDetail, id)).title, "Piano")
    editing.failure()
  }).pipe(Effect.provide(services)))

it.effect("masks undeclared fields between request patches in the same Command", () =>
  Effect.gen(function*() {
    yield* GetCard.get(id)
    const editing = yield* issue(
      GetCard.patch(id, () => a),
      GetCard.patch(id, (card) => {
        assert.deepStrictEqual(Object.keys(card), ["id", "title", "seats"])
        return { ...card, title: "Edited" }
      })
    )
    assert.strictEqual((yield* view(GetCard, id)).title, "Edited")
    editing.failure()
  }).pipe(Effect.provide(services)))

it.effect("masks deleted references between request patches in the same Command", () =>
  Effect.gen(function*() {
    yield* GetDetail.get(id)
    const removing = yield* issue(QR.remove(Instructor, "U"))
    const editing = yield* issue(
      GetDetail.patch(id, (d) => new Detail({ ...d, assistant: b.teacher })),
      GetDetail.patch(id, (d) => {
        assert.isNull(d.assistant)
        return new Detail({ ...d, title: "Edited" })
      })
    )
    assert.strictEqual((yield* view(GetDetail, id)).title, "Edited")
    editing.failure()
    removing.failure()
  }).pipe(Effect.provide(services)))

it.effect("skips later request patches when a required reference hides the draft", () =>
  Effect.gen(function*() {
    yield* GetDetail.get(id)
    const removing = yield* issue(QR.remove(Instructor, "U"))
    const editing = yield* issue(
      GetDetail.patch(id, (d) => new Detail({ ...d, teacher: b.teacher })),
      GetDetail.patch(id, (d) => new Detail({ ...d, seats: 0 })),
      GetDetail.patchAll((d) => new Detail({ ...d, title: "Edited" }))
    )
    const entry = (yield* TestQuery.entry(GetDetail, id))!
    assert.strictEqual(entry.view._tag, "Initial")
    assert.strictEqual(entry.patches.live, 1)
    removing.failure()
    assert.strictEqual((yield* view(GetDetail, id)).title, "Jazz")
    editing.failure()
  }).pipe(Effect.provide(services)))

it.effect("applies all request patches to the shared prediction from the same Command", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* GetDetail.get(id)
    const removing = yield* issue(QR.remove(Instructor, "U"))
    const seen = yield* watch(GetDetail, id)
    const editing = yield* issue(
      QR.patch(Course, "A", { room: "Main" }),
      GetDetail.patch(id, (d) => new Detail({ ...d, teacher: d.room === "Main" ? tutor : b.teacher })),
      GetDetail.patch(id, (d) => new Detail({ ...d, title: "Edited" }))
    )
    const result = yield* view(GetDetail, id)
    assert.deepStrictEqual([result.room, result.teacher, result.title], ["Main", tutor, "Edited"])
    assert.lengthOf(seen, 1)
    assert.deepStrictEqual((seen[0] as AsyncResult.Success<Detail>).value, result)
    editing.failure()
    removing.failure()
  }).pipe(Effect.provide(services)))

it.effect("discards a mixed Command when a request patch rejects the shared prediction", () =>
  Effect.gen(function*() {
    yield* GetDetail.get(id)
    const seen = yield* watch(GetDetail, id)
    const exit = yield* Effect.exit(issue(
      GetDetail.patch(id, (d) => {
        if (d.seats === 1) throw new Error("rejected")
        return d
      }),
      reserve
    ))
    assert.strictEqual(exit._tag, "Failure")
    assert.isEmpty(seen)
    const next = yield* issue(reserve)
    assert.strictEqual((yield* view(GetDetail, id)).seats, 1)
    next.failure()
    assert.strictEqual((yield* view(GetDetail, id)).seats, 2)
  }).pipe(Effect.provide(services)))
