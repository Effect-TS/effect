// @vitest-environment happy-dom
import { assert, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer, Option, Redacted, Schema, Stream } from "effect"
import { HttpApi, type HttpApiClient, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { KeyValueStore } from "effect/persistence"
import { AsyncResult } from "effect/reactivity"
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from "effect/rpc"
import { TestClock } from "effect/testing"
import {
  Command,
  Component,
  MessageLog,
  Query,
  QueryPersistence,
  QueryRecord as QR,
  Router,
  UiHttpApi,
  UiRpc
} from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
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
  idleTimeToLive: 1,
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
  cursor: Schema.Number,
  items: (page) => page,
  key: (item) => item.id,
  next: (page, pages) => page.length > 0 && pages.length === 1 ? Option.some(1) : Option.none(),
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
  TestHost.layer(),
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

// Run each edit from a separate component so only the cache can update readers.
const edit = Effect.fnUntraced(function*(optimistic: Array<Query.Patch>, invalidates: Array<Query.Target> = []) {
  const cache = yield* Query.Cache
  const response = yield* Deferred.make<void, string>()
  let writes: ReadonlyArray<Query.Write> = []
  class Save extends Command.Service<Save>()("Save", {
    success: Schema.Void,
    error: Schema.String,
    optimistic: () => optimistic,
    invalidates: () => invalidates,
    writes: () => writes
  }) {}
  const Editor = Component.define({ name: "Editor", model: Schema.String, message: Schema.String }).make({
    init: ($) =>
      $.set("pending").run(
        Save.make().pipe(
          Command.match({ onSuccess: () => "saved", onFailure: () => "failed" }),
          Command.afterRefetch("Infinity")
        )
      ),
    update: (_, status) => status,
    view: (h, status) => h.el("p", status)
  }).pipe(Component.provide([Layer.succeed(Query.Cache, cache), Save.toLayer(() => Deferred.await(response))]))
  const root = yield* TestHost.mount(Editor, {})
  yield* TestHost.settle
  return {
    status: root.model,
    success: Effect.fnUntraced(function*(...result: Array<Query.Write>) {
      writes = result
      yield* Deferred.succeed(response, undefined)
      yield* TestHost.settle
    }),
    failure: Effect.andThen(Deferred.fail(response, "conflict"), TestHost.settle)
  }
})

const issue = (...patches: Array<Query.Patch>) => edit(patches)
const write = (...writes: Array<Query.Write>) => Effect.flatMap(issue(), (run) => run.success(...writes))

const view = Effect.fnUntraced(function*<R extends Query.Query.Any>(query: R, args: Query.Args<R>) {
  const result = (yield* TestQuery.entry(query, args))!.view
  if (!AsyncResult.isSuccess(result)) return assert.fail("Expected a successful query")
  return result.value
})

it.effect("reuses fresh schedule fields and propagates detail changes without extending freshness", () =>
  Effect.gen(function*() {
    const rows = yield* Schedule.get({})
    assert.deepStrictEqual(yield* GetDetail.get(id), a)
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
    assert.strictEqual((yield* view(Schedule, {}))[0].title, "Jazz")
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
    yield* run.failure
    assert.isFalse(Object.hasOwn(yield* view(GetDetail, id), "room"))
  }).pipe(Effect.provide(services)))

for (const successFirst of [true, false]) {
  it.effect(
    "rolls back only the failed reservation when " + (successFirst ? "success" : "failure") + " arrives first",
    () =>
      Effect.gen(function*() {
        yield* Schedule.get({})
        const first = yield* issue(reserve)
        const second = yield* issue(reserve)
        yield* GetCard.get(id)
        assert.strictEqual((yield* view(GetCard, id)).seats, 0)
        const succeed = first.success(confirm(1))
        yield* (successFirst ? succeed : second.failure)
        assert.strictEqual((yield* view(GetCard, id)).seats, successFirst ? 0 : 1)
        yield* (successFirst ? second.failure : succeed)
        assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
        assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
        yield* QR.observe(Course, Detail, a)
        assert.strictEqual((yield* view(GetCard, id)).seats, 1)
        assert.lengthOf(yield* TestQuery.fetches, 1)
      }).pipe(Effect.provide(services))
  )
}

it.effect("displays a partial stream update but fetches before reusing mixed revisions", () =>
  Effect.gen(function*() {
    class Live extends Query.StreamService<Live>()("Live", {
      success: Availability,
      sharing: { projections: [QR.project(Course, Availability)] }
    }) {}
    yield* Schedule.get({})
    yield* Live.get({}).pipe(Effect.provide(Live.toLayer(() => Stream.make({ ...id, seats: 1, version: 2 }))))
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    assert.isTrue((yield* TestQuery.entry(Schedule, {}))!.stale)
    yield* GetCard.get(id)
    assert.deepStrictEqual((yield* TestQuery.fetches).map((f) => f.query), ["Schedule", "Live", "Card"])
  }).pipe(Effect.provide(services)))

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

    const miss = () => Effect.die("unexpected transport call")
    const rpc = yield* FromRpc.get(id).pipe(Effect.provide(FromRpc.toLayer(miss)))
    const http = yield* FromHttp.get({ params: id }).pipe(Effect.provide(FromHttp.toLayer(miss)))
    assert.deepStrictEqual(rpc, { ...id, title: "Piano", seats: 2 })
    assert.deepStrictEqual(http, rpc)
  }).pipe(Effect.provide(services)))

const Board = Component.define({
  name: "Board",
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    schedule: { query: Schedule, args: () => ({}) },
    card: { query: GetCard, args: () => id }
  }
}).make({
  init: () => null,
  update: () => null,
  view: (h) => h.el("p", h.queries.schedule._tag, h.queries.card._tag)
})

const board = Effect.gen(function*() {
  const cache = yield* Query.Cache
  yield* Schedule.get({})
  const root = yield* TestHost.mount(Component.provide(Board, Layer.succeed(Query.Cache, cache)), {})
  yield* TestHost.settle
  return root
})

it.effect("renames a shared instructor without notifying cards or rebuilding unrelated rows", () =>
  Effect.gen(function*() {
    const c = new Detail({ ...a, id: "C" })
    const rows = yield* Schedule.get({}).pipe(Effect.provide(Schedule.toLayer(() => Effect.succeed([a, b, c]))))
    const root = yield* board
    const start = root.log().length
    yield* QR.observe(Course, Availability, { ...id, seats: 2, version: 1 })
    yield* write(QR.set(Instructor, Staff, { ...tutor, name: "May" }))
    const next = yield* view(Schedule, {})
    assert.deepStrictEqual(next.map((row) => row.teacher.name), ["May", "Joe", "May"])
    assert.strictEqual(next[1], rows[1])
    assert.instanceOf(next[0], Detail)
    assert.deepStrictEqual(root.log().slice(start).filter((e) => e._tag === "QueryChanged").map((e) => e.name), [
      "schedule"
    ])
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

it.effect("replays optimistic, rollback and confirmed values from a live cache without component messages", () =>
  Effect.gen(function*() {
    const root = yield* board
    const first = yield* issue(reserve)
    yield* first.failure
    yield* write(confirm(1))
    const log = root.log()
    const frames: Array<number> = []
    const encoder = MessageLog.makeEncoder()
    for (let i = 0; i < log.length; i++) {
      const change = log[i]
      if (change._tag !== "QueryChanged" || change.name !== "schedule") continue
      assert.isDefined(change.record)
      const replay = Story.fromLog(Board, log.slice(0, i + 1).map(encoder.encode))
      assert.isUndefined(replay.divergence)
      const result = replay.queries().schedule
      if (AsyncResult.isSuccess(result)) frames.push(result.value[0].seats)
    }
    assert.isFalse(log.some((e) => e._tag === "Update"))
    assert.deepStrictEqual(frames, [2, 1, 2, 1])
  }).pipe(Effect.provide(services)))

it.effect("refetches open pages and waits for the count only when membership changes", () =>
  Effect.gen(function*() {
    const cache = yield* Query.Cache
    const count = yield* Deferred.make<number>()
    let open = [a, b]
    const pages = Open.toLayer((_, cursor) => {
      const index = Option.getOrElse(cursor, () => 0)
      return Effect.succeed(open.slice(index, index + 1))
    })
    const List = Component.define({
      name: "List",
      model: Schema.Null,
      message: Schema.Never,
      queries: { open: { query: Open, args: () => ({}) }, count: { query: Count, args: () => ({}) } }
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => h.el("p", AsyncResult.isSuccess(h.queries.count) ? String(h.queries.count.value) : "loading")
    }).pipe(Component.provide([
      Layer.succeed(Query.Cache, cache),
      pages,
      Count.toLayer(() => open[0] === b ? Deferred.await(count) : Effect.succeed(open.length))
    ]))
    yield* Schedule.get({})
    const root = yield* TestHost.mount(List, {})
    yield* TestHost.settle
    const first = yield* issue(reserve)
    yield* first.success(confirm(1))
    assert.lengthOf(yield* TestQuery.fetches, 3)
    const loaded = yield* Open.loadMore({}).pipe(Effect.provide(pages))
    assert.deepStrictEqual(loaded.pages.map(([row]) => row.seats), [1, 2])
    const args = { topic: "new reader" }
    yield* Search.get(args)
    yield* GetDetail.get(id)
    const last = yield* issue(reserve)
    assert.strictEqual((yield* view(Search, args))[0].seats, 0)
    assert.strictEqual((yield* view(GetDetail, id)).seats, 0)
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 0)
    open = [b, new Detail({ ...a, id: "C" })]
    yield* last.success(confirm(0, 3))
    assert.strictEqual(last.status(), "pending")
    assert.deepStrictEqual((yield* view(Open, {})).flat().map((row) => row.id), ["B", "C"])
    yield* Deferred.succeed(count, 2)
    yield* TestHost.settle
    assert.strictEqual(last.status(), "saved")
    open = []
    yield* write(QR.removed(Course, "B"), QR.removed(Course, "C"))
    assert.strictEqual(root.text(), "0")
    open = [new Detail({ ...a, id: "D" })]
    yield* write(QR.created(Course, Detail, open[0]))
    assert.strictEqual(root.text(), "1")
    assert.strictEqual((yield* view(Open, {}))[0][0].id, "D")
  }).pipe(Effect.provide(services)))

it.effect("a member-scoped rule refetches only the requests holding the changed record", () =>
  Effect.gen(function*() {
    const calls: Array<string> = []
    class Roster extends Query.Service<Roster>()("Roster", {
      args: { id: Schema.String },
      success: Schema.Array(Card),
      staleTime: 1000,
      sharing: { projections: [cards], refetchOn: [QR.onChanged(Course, ["seats"], { scope: "members" })] }
    }) {}
    const roster = Roster.toLayer(({ id }) => {
      calls.push(id)
      return Effect.succeed([id === "A" ? a : b])
    })
    yield* Effect.gen(function*() {
      yield* Roster.get({ id: "A" })
      yield* Roster.get({ id: "B" })
      yield* write(confirm(1))
      yield* Roster.get({ id: "A" })
      yield* Roster.get({ id: "B" })
    }).pipe(Effect.provide(roster))
    assert.deepStrictEqual(calls, ["A", "B", "A"])
  }).pipe(Effect.provide(services)))

it.effect("a pending deletion uses the nearest safe boundary and rolls back over intervening changes", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* GetDetail.get(id)
    yield* Search.get({ topic: "music" })
    const run = yield* issue(QR.remove(Instructor, "T"))
    assert.lengthOf(yield* view(Schedule, {}), 1)
    assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
    yield* write(confirm(1))
    yield* run.failure
    assert.strictEqual((yield* view(GetDetail, id)).seats, 1)
    const remove = yield* issue(QR.remove(Course, "A"))
    assert.isEmpty(yield* view(Search, { topic: "music" }))
    yield* remove.success()
    assert.lengthOf(yield* view(Schedule, {}), 1)
    assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
    yield* QR.observe(Course, Detail, a)
    assert.isTrue(Option.isNone(yield* QR.peek(Course, Detail, "A")))
  }).pipe(Effect.provide(services)))

it.effect("releases nested records on deletion and requires a newer revision for recreation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const deletion = yield* issue(QR.remove(Course, "A"))
    const observe = (id: string, version: number) =>
      QR.observe(Course, Detail, new Detail({ ...a, teacher: { id, name: "June" }, version }))
    yield* observe("V", 2)
    yield* observe("W", 3)
    assert.isTrue(Option.isNone(yield* QR.peek(Instructor, Staff, "V")))
    assert.isTrue(Option.isSome(yield* QR.peek(Instructor, Staff, "W")))
    yield* deletion.success()
    assert.isTrue(Option.isNone(yield* QR.peek(Instructor, Staff, "W")))
    const read = (version: number) =>
      GetDetail.get(id).pipe(Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, version })))))
    assert.strictEqual((yield* Effect.exit(read(3)))._tag, "Failure")
    assert.strictEqual((yield* read(4)).version, 4)
    assert.deepStrictEqual((yield* view(Schedule, {})).map((row) => row.id), ["B"])
  }).pipe(Effect.provide(services)))

for (const settleFirst of [true, false]) {
  it.effect(`does not retarget an assignment after instructor recreation, settleFirst = ${settleFirst}`, () =>
    Effect.gen(function*() {
      yield* Schedule.get({})
      const link = QR.link(Instructor, "U")
      const assign = QR.patch(Course, "A", { assistant: link, mentor: () => Option.some(link) })
      const assigning = yield* issue(assign)
      assert.strictEqual((yield* view(Schedule, {}))[0].assistant?.name, "Joe")
      if (settleFirst) yield* assigning.success()
      yield* write(QR.removed(Instructor, "U"))
      assert.isNull((yield* view(Schedule, {}))[0].assistant)
      const replacement = { id: "U", name: "New" }
      yield* write(QR.created(Instructor, Staff, replacement))
      yield* Lookup.get({}).pipe(Effect.provide(Lookup.toLayer(() => Effect.succeed(replacement))))
      yield* write(confirm(1))
      assert.isNull((yield* view(Schedule, {}))[0].assistant)
      if (!settleFirst) yield* assigning.success()
      const [row] = yield* view(Schedule, {})
      assert.isNull(row.assistant)
      assert.deepStrictEqual(row.mentor, Option.none())
      const reassigned = yield* issue(assign)
      assert.deepStrictEqual((yield* view(Schedule, {}))[0].assistant, replacement)
      yield* reassigned.failure
      assert.isNull((yield* view(Schedule, {}))[0].assistant)
    }).pipe(Effect.provide(services)))
}

class Protected extends Query.Service<Protected>()("Protected", {
  args: { id: Schema.String },
  success: Card,
  error: Schema.String,
  staleTime: 1000,
  idleTimeToLive: 1,
  sharing: { reuse: ({ id }) => QR.ref(Course, Card, id) }
}) {}

it.effect("defers a mounted detail during deletion and acknowledges only after it revalidates", () =>
  Effect.gen(function*() {
    const cache = yield* Query.Cache
    const response = yield* Deferred.make<typeof Card.Type, string>()
    const Page = Component.define({
      name: "Page",
      model: Schema.Null,
      message: Schema.Never,
      queries: { detail: { query: Protected, args: () => id } }
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => h.el("p", h.queries.detail._tag)
    }).pipe(Component.provide([Layer.succeed(Query.Cache, cache), Protected.toLayer(() => Deferred.await(response))]))
    const first = yield* issue(QR.remove(Course, "A"))
    const second = yield* issue(QR.remove(Course, "A"))
    const root = yield* TestHost.mount(Page, {})
    yield* first.failure
    yield* Protected.invalidate(id)
    yield* TestHost.settle
    assert.strictEqual(root.text(), "Initial")
    assert.isEmpty(yield* TestQuery.fetches)
    yield* second.success()
    assert.strictEqual(second.status(), "pending")
    yield* Deferred.fail(response, "missing")
    yield* TestHost.settle
    assert.strictEqual(root.text(), "Failure")
    assert.strictEqual(second.status(), "saved")
    assert.lengthOf(yield* TestQuery.fetches, 1)
  }).pipe(Effect.provide(services)))

it.effect("holds a shared revision until both observed fields can be reconciled", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const rename = yield* issue(QR.patch(Course, "A", { title: "Predicted" }))
    const reservation = yield* issue(reserve)
    yield* Query.invalidate(GetDetail)
    yield* GetDetail.get(id).pipe(
      Effect.provide(GetDetail.toLayer(() => Effect.succeed(new Detail({ ...a, title: "Jazz", seats: 1, version: 2 }))))
    )
    yield* rename.failure
    const [pending] = yield* view(Schedule, {})
    assert.strictEqual(pending.title, "Jazz")
    assert.strictEqual(pending.seats, 1)
    assert.strictEqual(pending.version, 1)
    yield* reservation.failure
    const [resolved] = yield* view(Schedule, {})
    assert.strictEqual(resolved.title, "Jazz")
    assert.strictEqual(resolved.seats, 1)
    assert.strictEqual(resolved.version, 2)
    assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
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
    yield* reservation.failure
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.version, row.seats, row.title], [4, 0, "Newest"])
    assert.isFalse((yield* TestQuery.entry(Schedule, {}))!.stale)
  }).pipe(Effect.provide(services)))

it.effect("keeps a void reservation ahead of a delayed response to an earlier rename", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const rename = yield* issue(QR.patch(Course, "A", { title: "Jazz" }))
    const reservation = yield* issue(reserve)
    yield* reservation.success()
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    yield* rename.success(QR.set(Course, Detail, new Detail({ ...a, title: "Jazz", version: 2 })))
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

it.effect("a newer query revision survives eviction and an older Command confirmation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const reservation = yield* issue(reserve)
    yield* VersionedSeats.get({}).pipe(
      Effect.provide(VersionedSeats.toLayer(() => Effect.succeed({ ...id, seats: 0, version: 3 })))
    )
    yield* TestClock.adjust(10)
    assert.isUndefined(yield* TestQuery.entry(VersionedSeats, {}))
    yield* reservation.success(confirm(1, 2))
    const [row] = yield* view(Schedule, {})
    assert.deepStrictEqual([row.seats, row.version], [0, 3])
  }).pipe(Effect.provide(services)))

it.effect("retains the latest issued unversioned Command through an equal read and a stale observation", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const older = yield* issue()
    const newer = yield* issue()
    yield* newer.success(QR.set(Instructor, Staff, { ...tutor, name: "Newer" }))
    yield* Lookup.get({}).pipe(Effect.provide(Lookup.toLayer(() => Effect.succeed({ ...tutor, name: "Newer" }))))
    yield* QR.observe(Instructor, Staff, tutor)
    assert.strictEqual((yield* view(Schedule, {}))[0].teacher.name, "Newer")
    yield* older.success(QR.set(Instructor, Staff, { ...tutor, name: "Older" }))
    assert.strictEqual((yield* view(Schedule, {}))[0].teacher.name, "Newer")
  }).pipe(Effect.provide(services)))

it.effect("revalidates seats first learned during a reservation that fails", () =>
  Effect.gen(function*() {
    let current = a
    const read = Schedule.get({}).pipe(Effect.provide(Schedule.toLayer(() => Effect.sync(() => [current]))))
    const reservation = yield* issue(reserve)
    yield* read
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 1)
    current = new Detail({ ...a, seats: 0, version: 2 })
    yield* reservation.failure
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 2)
    yield* GetCard.get(id)
    assert.strictEqual((yield* read)[0].seats, 0)
    assert.lengthOf(yield* TestQuery.fetches, 2)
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
      if (confirming) yield* write(QR.set(Course, Card, a))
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

it.effect("diagnoses an unsupported placement even when the projection also has a supported placement", () =>
  Effect.gen(function*() {
    class Mixed extends Query.Service<Mixed>()("Mixed", {
      success: Schema.Struct({ primary: Card, selected: Schema.Union([Card, Schema.String]) }),
      staleTime: 1000,
      sharing: { projections: [cards] }
    }) {}
    const read = Mixed.get({}).pipe(Effect.provide(Mixed.toLayer(() => Effect.succeed({ primary: a, selected: a }))))
    assert.strictEqual((yield* Effect.exit(read))._tag, "Failure")
    const [problem] = yield* TestQuery.expectProblem("InvalidSharing")
    assert.include(problem.message, "$.selected")
  }).pipe(Effect.provide(services)))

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

  class Cancel extends Command.Service<Cancel>()("Cancel", {
    writes: () => [QR.removed(Course, "A")]
  }) {}
  const Shell = Component.define({ name: "Shell", model: AppRoute, message: AppRoute }).make({
    init: () => AppRoute.Home(),
    update: ($, route) => route._tag === "Home" ? route : $.set(route).run(Cancel.make()),
    subscriptions: ({ model }) => [Router.subscription(AppRoute, model, (route) => route)],
    view: (h, route) => route._tag === "Home" ? Board(h, { key: "/" }) : h.el("p", "detail")
  }).pipe(Component.provide(Cancel.toLayer(() => Effect.as(Effect.sleep(3), Component.noop))))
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

class Saved extends Query.Service<Saved>()("Saved", {
  success: Schema.Array(Detail),
  persist: true,
  sharing: { projections: [schedule] },
  staleTime: 1000
}) {}

it.effect("a new session restores every shared request the last one held", () =>
  Effect.gen(function*() {
    class Other extends Query.Service<Other>()("Other", {
      success: Detail,
      persist: true,
      sharing: { projections: [schedule] },
      staleTime: 1000
    }) {}
    const session = Layer.mergeAll(
      TestHost.layer(),
      Saved.toLayer(() => Effect.succeed([a])),
      Other.toLayer(() => Effect.succeed(b)),
      Query.layer().pipe(Layer.provide(QueryPersistence.layerKvs({ prefix: "school", maxAge: 10000 })))
    )
    yield* Effect.andThen(Saved.get({}), Other.get({})).pipe(Effect.provide(session))
    const restored = yield* Effect.all([Saved.peek({}), Other.peek({})]).pipe(Effect.provide(session))
    assert.deepStrictEqual(restored.map((result) => result._tag), ["Success", "Success"])
  }).pipe(Effect.provide(KeyValueStore.layerMemory)))

it.effect("a new session cannot restore deleted data even if the next persistence write fails", () =>
  Effect.gen(function*() {
    const memory = yield* KeyValueStore.KeyValueStore
    const session = (store = memory) =>
      Layer.mergeAll(
        TestHost.layer(),
        Saved.toLayer(() => Effect.succeed([a])),
        Query.layer().pipe(
          Layer.provide(QueryPersistence.layerKvs({ prefix: "school", maxAge: 10000 })),
          Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore, store))
        )
      )
    yield* Effect.provide(Saved.get({}), session())
    const failure = Effect.fail(new KeyValueStore.KeyValueStoreError({ method: "set", message: "unavailable" }))
    yield* Effect.gen(function*() {
      assert.strictEqual((yield* Saved.peek({}))._tag, "Success")
      yield* write(QR.removed(Course, "A"))
    }).pipe(Effect.provide(session({ ...memory, set: () => failure })))
    assert.strictEqual((yield* Effect.provide(Saved.peek({}), session()))._tag, "Initial")
  }).pipe(Effect.provide(KeyValueStore.layerMemory)))

it.effect("isolates server requests, hydrates the schedule and refetches only the redacted profile", () =>
  Effect.gen(function*() {
    const Secret = Schema.Struct({ id: Schema.String, secret: Schema.Redacted(Schema.String) })
    const Profile = QR.make<typeof Secret.Type>()("Profile", { id: "id", idSchema: Schema.String })
    class Private extends Query.Service<Private>()("Private", {
      success: Secret,
      staleTime: 1000,
      sharing: { projections: [QR.project(Profile, Secret)] }
    }) {}
    const Page = Html.component({
      name: "Page",
      model: Schema.Null,
      message: Schema.Never,
      queries: { schedule: { query: Schedule, args: () => ({}) }, profile: { query: Private, args: () => ({}) } }
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => h.p(AsyncResult.isSuccess(h.queries.schedule) ? h.queries.schedule.value[0].title : "loading")
    })
    const render = (title: string) =>
      ssr(Page, {}).pipe(Effect.provide(Layer.merge(
        Schedule.toLayer(() => Effect.succeed([new Detail({ ...a, title })])),
        Private.toLayer(() => Effect.succeed({ ...id, secret: Redacted.make("secret-pin") }))
      )))
    const first = yield* render("First tenant")
    const second = yield* render("Second tenant")
    yield* TestHost.settle
    assert.deepStrictEqual(first.root.frames(), ["First tenant"])
    assert.deepStrictEqual(second.root.frames(), ["Second tenant"])
    const wire = HtmlServer.serializeState(second.state)
    assert.notInclude(wire, "First tenant")
    assert.notInclude(wire, "secret-pin")
    assert.deepStrictEqual(second.root.fetches().map((f) => f.query), ["Private"])
  }).pipe(Effect.provide(TestHost.layer())))

it.effect("does not reuse a denied detail after eviction until a new fetch authorizes it", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    const denied = Protected.get(id).pipe(
      Effect.provide(Protected.toLayer(() => Effect.andThen(Query.clearSuccess, Effect.fail("denied"))))
    )
    assert.strictEqual((yield* denied).title, "Piano")
    yield* Protected.invalidate(id)
    assert.strictEqual(yield* Effect.flip(denied), "denied")
    yield* TestClock.adjust(10)
    assert.strictEqual(yield* Effect.flip(denied), "denied")
    yield* Protected.get(id).pipe(Effect.provide(Protected.toLayer(() => Effect.succeed(a))))
    yield* TestClock.adjust(10)
    assert.strictEqual((yield* denied).title, "Piano")
  }).pipe(Effect.provide(services)))

it.effect("publishes a mixed Command once and masks fields between request patches", () =>
  Effect.gen(function*() {
    const root = yield* board
    const start = root.log().length
    const editing = yield* edit([
      GetCard.patch(id, (card) => ({ ...a, seats: card.seats })),
      reserve,
      GetCard.patch(id, (card) => ({ ...card, title: "teacher" in card ? "leaked" : "Edited" }))
    ], [GetCard])
    assert.deepStrictEqual(yield* view(GetCard, id), { ...id, seats: 1, title: "Edited" })
    assert.lengthOf(root.log().slice(start).filter((e) => e._tag === "QueryChanged" && e.name === "card"), 1)
    yield* editing.success(GetCard.set(id, { ...id, seats: 0, title: "Piano" }))
    assert.strictEqual((yield* view(Schedule, {}))[0].seats, 0)
    assert.deepStrictEqual(yield* view(GetCard, id), { ...id, seats: 0, title: "Piano" })
  }).pipe(Effect.provide(services)))

it.effect("a rejected request patch discards the whole mixed Command without notifying readers", () =>
  Effect.gen(function*() {
    const root = yield* board
    const start = root.log().length
    const rejected = yield* Effect.exit(Effect.scoped(issue(
      GetCard.patch(id, (d) => {
        if (d.seats === 1) throw new Error("rejected")
        return d
      }),
      reserve
    )))
    if (rejected._tag !== "Failure") return assert.fail("Expected the request patch to reject the Command")
    assert.include(String(rejected.cause), "rejected")
    assert.isEmpty(root.log().slice(start).filter((e) => e._tag === "QueryChanged"))
    const next = yield* issue(reserve)
    assert.strictEqual((yield* view(GetCard, id)).seats, 1)
    yield* next.failure
    assert.strictEqual((yield* view(GetCard, id)).seats, 2)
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
    assert.strictEqual((yield* TestQuery.entry(GetDetail, id))!.view._tag, "Initial")
    yield* removing.failure
    const restored = yield* view(GetDetail, id)
    assert.deepStrictEqual([restored.seats, restored.title], [2, "Jazz"])
    yield* editing.failure
  }).pipe(Effect.provide(services)))

it.effect("request patches see shared changes and masked references in the same Command", () =>
  Effect.gen(function*() {
    yield* Schedule.get({})
    yield* GetDetail.get(id)
    const removing = yield* issue(QR.remove(Instructor, "U"))
    const editing = yield* issue(
      GetDetail.patch(id, (d) =>
        new Detail({ ...d, teacher: d.room === "Main" ? tutor : b.teacher, assistant: b.teacher })),
      QR.patch(Course, "A", { room: "Main" }),
      GetDetail.patch(id, (d) =>
        new Detail({ ...d, title: d.assistant?.name ?? "Edited" }))
    )
    const result = yield* view(GetDetail, id)
    assert.deepStrictEqual([result.room, result.teacher, result.title], ["Main", tutor, "Edited"])
    yield* editing.failure
    yield* removing.failure
  }).pipe(Effect.provide(services)))
