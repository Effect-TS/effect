/**
 * @title Sharing records across queries and Commands
 *
 * Keep pagination and counts on the server while readers share projected fields.
 */
// The domain and transports are shared with the server. They have no UI dependencies.
import { Context, Effect, Option, Schema } from "effect"
import { HttpApi, type HttpApiClient, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from "effect/rpc"

export const ClassId = Schema.String.pipe(Schema.brand("ClassId"))
export const InstructorId = Schema.String.pipe(Schema.brand("InstructorId"))
export const InstructorRef = Schema.Struct({ id: InstructorId, name: Schema.String })
export const InstructorProfile = Schema.Struct({
  ...InstructorRef.fields,
  bio: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String)
})
export const ClassRow = Schema.Struct({
  id: ClassId,
  title: Schema.String,
  seatsLeft: Schema.Int,
  instructor: InstructorRef
})
export const ClassCard = Schema.Struct({ ...ClassRow.fields, startsAt: Schema.String })
export const ScheduleSlot = Schema.Struct({
  ...ClassCard.fields,
  room: Schema.optionalKey(Schema.String),
  version: Schema.Int,
  assistant: Schema.NullOr(InstructorRef)
})
export class ClassDetail extends Schema.Class<ClassDetail>("ClassDetail")({
  ...ScheduleSlot.fields,
  description: Schema.String,
  capacity: Schema.Int,
  waitlist: Schema.Option(Schema.Int),
  tags: Schema.Array(Schema.String),
  instructor: InstructorProfile
}) {}
export const SeatCount = Schema.Struct({ id: ClassId, seatsLeft: Schema.Int, version: Schema.Int })
export const Schedule = Schema.Struct({ slots: Schema.Array(ScheduleSlot) })
export const SearchPage = Schema.Struct({ classes: Schema.Array(ClassRow) })
export const OpenPage = Schema.Struct({ ...SearchPage.fields, next: Schema.NullOr(Schema.String) })
export class Missing extends Schema.TaggedError<Missing>()("Missing", {}) {}
export class Full extends Schema.TaggedError<Full>()("Full", {}) {}
const byId = { id: ClassId }
export const ClassRpcs = RpcGroup.make(
  Rpc.make("GetSchedule", { payload: { week: Schema.String }, success: Schedule }),
  Rpc.make("SearchClasses", { payload: { topic: Schema.String }, success: SearchPage }),
  Rpc.make("ListOpenClasses", { payload: { after: Schema.optional(Schema.String) }, success: OpenPage }),
  Rpc.make("CountOpenClasses", { success: Schema.Int }),
  Rpc.make("GetClass", { payload: byId, success: ClassDetail, error: Missing }),
  Rpc.make("GetClassCard", { payload: byId, success: ClassCard, error: Missing }),
  Rpc.make("WatchSeats", { payload: { week: Schema.String }, success: Schema.Array(SeatCount), stream: true }),
  Rpc.make("ReserveSeat", { payload: byId, success: SeatCount, error: Full }),
  Rpc.make("RenameInstructor", { payload: InstructorRef.fields, success: InstructorRef }),
  Rpc.make("CreateClass", { payload: { title: Schema.String, startsAt: Schema.String }, success: ClassDetail }),
  Rpc.make("CancelClass", { payload: byId })
)
export const StaffApi = HttpApi.make("StaffApi").add(
  HttpApiGroup.make("instructors").add(
    HttpApiEndpoint.get("get", "/instructors/:id", { params: { id: InstructorId }, success: InstructorProfile })
  )
)

// Keep each authenticated client in its own Query.Cache. The field contract is erased.
// Only occurrences of an explicitly selected schema share data.
import { AsyncResult } from "effect/reactivity"
import { Command, Query, QueryRecord as QR, UiHttpApi, UiRpc, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

export class ClassesClient
  extends Context.Service<ClassesClient, RpcClient.FromGroup<typeof ClassRpcs, RpcClientError.RpcClientError>>()(
    "ClassesClient"
  )
{}
export class StaffClient extends Context.Service<StaffClient, HttpApiClient.ForApi<typeof StaffApi>>()("StaffClient") {}

export const Instructor = QR.make<typeof InstructorProfile.Type>()("Instructor", {
  id: "id",
  idSchema: InstructorId
})
export const Class = QR.make<typeof ClassDetail.Type>()("Class", {
  id: "id",
  idSchema: ClassId,
  revision: "version",
  refs: { instructor: Instructor, assistant: Instructor }
})
const rpc = { group: ClassRpcs, client: ClassesClient }
const rows = QR.project(Class, ClassRow)
// Ask the server about membership only when the open boundary changes, even for empty pages.
const openChanges = [
  QR.onChanged(Class, ["seatsLeft"], {
    scope: "query",
    when: (before, after) =>
      before === undefined || after === undefined ||
      (before.seatsLeft > 0) !== (after.seatsLeft > 0)
  }),
  QR.onCreated(Class),
  QR.onRemoved(Class)
]

// GetClassCard can reuse fresh schedule fields without calling the RPC. GetClass still
// needs description and capacity. Its response can update the title everywhere.
export class GetSchedule extends UiRpc.QueryService<GetSchedule>()("classes/GetSchedule", {
  ...rpc,
  tag: "GetSchedule",
  staleTime: "1 minute",
  sharing: { projections: [QR.project(Class, ScheduleSlot)] }
}) {}
export class SearchClasses extends UiRpc.QueryService<SearchClasses>()("classes/SearchClasses", {
  ...rpc,
  tag: "SearchClasses",
  staleTime: "30 seconds",
  sharing: { projections: [rows] }
}) {}
export class ListOpenClasses extends UiRpc.InfiniteService<ListOpenClasses>()("classes/ListOpenClasses", {
  ...rpc,
  tag: "ListOpenClasses",
  cursor: Schema.String,
  staleTime: "1 minute",
  request: (_, cursor) => ({ payload: { after: Option.getOrUndefined(cursor) } }),
  items: (page) => page.classes,
  key: (row) => row.id,
  next: (last) => Option.fromNullishOr(last.next),
  sharing: { projections: [rows], refetchOn: openChanges }
}) {}
export class CountOpenClasses extends UiRpc.QueryService<CountOpenClasses>()("classes/CountOpenClasses", {
  ...rpc,
  tag: "CountOpenClasses",
  staleTime: "1 minute",
  sharing: { refetchOn: openChanges }
}) {}
export class GetClassCard extends UiRpc.QueryService<GetClassCard>()("classes/GetClassCard", {
  ...rpc,
  tag: "GetClassCard",
  staleTime: "1 minute",
  sharing: { reuse: ({ id }) => QR.ref(Class, ClassCard, id) }
}) {}
export class GetClass extends UiRpc.QueryService<GetClass>()("classes/GetClass", {
  ...rpc,
  tag: "GetClass",
  staleTime: "1 minute",
  sharing: { reuse: ({ id }) => QR.ref(Class, ClassDetail, id) }
}) {}
export class WatchSeats extends UiRpc.StreamService<WatchSeats>()("classes/WatchSeats", {
  ...rpc,
  tag: "WatchSeats",
  sharing: { projections: [QR.project(Class, SeatCount)] }
}) {}
export class GetInstructor extends UiHttpApi.QueryService<GetInstructor>()("staff/GetInstructor", {
  api: StaffApi,
  client: StaffClient,
  group: "instructors",
  endpoint: "get",
  staleTime: "5 minutes",
  sharing: { reuse: ({ params }) => QR.ref(Instructor, InstructorProfile, params.id) }
}) {}

class Teaching extends Context.Service<Teaching, {
  classesOf: (id: typeof InstructorId.Type) => Effect.Effect<ReadonlyArray<typeof ClassRow.Type>>
}>()("Teaching") {}
export class ListTeaching extends Query.Service<ListTeaching>()("classes/ListTeaching", {
  args: { instructorId: InstructorId },
  success: Schema.Array(ClassRow),
  staleTime: "30 seconds",
  sharing: { projections: [rows] }
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const teaching = yield* Teaching
    return ({ instructorId }) => teaching.classesOf(instructorId)
  }))
}

// A reservation changes only seats and increments the version exactly once.
// Omit unchangedSince if your backend cannot certify that all other fields stayed the same.
// A failed run removes its own prediction. With one seat left, all readers immediately
// show zero. Confirmation refetches the watched page and count to discover new rows.
export class ReserveSeat extends UiRpc.CommandService<ReserveSeat>()("classes/ReserveSeat", {
  ...rpc,
  tag: "ReserveSeat",
  mode: "concurrent",
  optimistic: ({ id }) => [QR.patch(Class, id, { seatsLeft: (n) => Math.max(0, n - 1) })],
  writes: (seats) => [QR.set(Class, SeatCount, seats, { unchangedSince: seats.version - 1 })]
}) {}
export class RenameInstructor extends UiRpc.CommandService<RenameInstructor>()("staff/RenameInstructor", {
  ...rpc,
  tag: "RenameInstructor",
  optimistic: ({ id, name }) => [QR.patch(Instructor, id, { name })],
  writes: (instructor) => [QR.set(Instructor, InstructorRef, instructor)]
}) {}
export class CancelClass extends UiRpc.CommandService<CancelClass>()("classes/CancelClass", {
  ...rpc,
  tag: "CancelClass",
  optimistic: ({ id }) => [QR.remove(Class, id)]
}) {}
export class CreateClass extends UiRpc.CommandService<CreateClass>()("classes/CreateClass", {
  ...rpc,
  tag: "CreateClass",
  writes: (detail) => [QR.created(Class, ClassDetail, detail)]
}) {}

// Add searches here without changing ReserveSeat. The Command acknowledgement
// waits up to five seconds for watched refetches and only updates the notice.
const Msg = UiSchema.TaggedEnum({ Reserve: {}, Reserved: {}, Failed: {} })
export const Board = Html.component({
  name: "Board",
  props: Schema.Struct({ week: Schema.String, id: ClassId }),
  message: Msg,
  model: Schema.Struct({ notice: Schema.String }),
  queries: {
    schedule: { query: GetSchedule, args: ({ props }) => ({ week: props.week }) },
    searches: { queryMany: SearchClasses, args: () => [{ topic: "yoga" }, { topic: "beginner" }] },
    open: { query: ListOpenClasses, args: () => ({}) },
    count: { query: CountOpenClasses, args: () => ({}) },
    card: { query: GetClassCard, args: ({ props }) => ({ id: props.id }) },
    detail: { query: GetClass, args: ({ props }) => ({ id: props.id }) },
    seats: { query: WatchSeats, args: ({ props }) => ({ week: props.week }) }
  }
}).make({
  init: () => ({ notice: "" }),
  update: {
    Reserve: ($) =>
      $.run(
        ReserveSeat.make({ id: $.props.id }).pipe(
          Command.match({ onSuccess: () => Msg.Reserved(), onFailure: () => Msg.Failed() }),
          Command.afterRefetch("5 seconds")
        )
      ),
    Reserved: ($) => $.evolve({ notice: "Reserved" }),
    Failed: ($) => $.evolve({ notice: "Reservation failed" })
  },
  view: (h, model) => {
    const q = h.queries
    const row = (r: typeof ClassRow.Type) => h.p(r.title, " · ", r.instructor.name, " · ", String(r.seatsLeft))
    return h.div(
      AsyncResult.isSuccess(q.schedule) ? q.schedule.value.slots.map(row) : null,
      q.searches.flatMap(({ result }) => AsyncResult.isSuccess(result) ? result.value.classes.map(row) : []),
      AsyncResult.isSuccess(q.card) ? row(q.card.value) : null,
      AsyncResult.isSuccess(q.detail) ? h.section(row(q.detail.value), q.detail.value.description) : null,
      AsyncResult.isSuccess(q.open) ? q.open.value.items.map(row) : null,
      AsyncResult.isSuccess(q.seats) ? q.seats.value.map((r) => h.p(r.id, " · ", String(r.seatsLeft))) : null,
      AsyncResult.isSuccess(q.count) ? h.p(String(q.count.value)) : null,
      h.button.on("click", Msg.Reserve()).children("Reserve"),
      model.notice
    )
  }
})
