import { Option, Schema } from "effect"
import { Query, QueryRecord as QR } from "effect/ui"
import { expect, it } from "tstyche"

const Id = Schema.String.pipe(Schema.brand("Booking"))
const Person = Schema.Struct({ id: Schema.String, name: Schema.String, bio: Schema.String })
const Name = Schema.Struct({ id: Schema.String, name: Schema.String })
const Booking = Schema.Struct({
  key: Id,
  tenant: Schema.String,
  revision: Schema.BigInt,
  room: Schema.optionalKey(Schema.String),
  teacher: Schema.NullOr(Person),
  assistants: Schema.Array(Person),
  substitute: Schema.Option(Person)
})
const Staff = QR.make<typeof Person.Type>()("Person", { id: "id", idSchema: Schema.String })
const Row = QR.make<typeof Booking.Type>()("Booking", {
  id: ["tenant", "key"],
  idSchema: Schema.Tuple([Schema.String, Id]),
  revision: "revision",
  refs: { teacher: Staff, assistants: Staff, substitute: Staff }
})
const card = Schema.Struct({
  key: Id,
  tenant: Schema.String,
  teacher: Schema.NullOr(Name),
  assistants: Schema.Array(Name),
  substitute: Schema.Option(Name)
})
declare const id: typeof Id.Type
declare const booking: typeof Booking.Type

it("preserves the request projection and contextual argument type", () => {
  class Get extends Query.Service<Get>()("Get", {
    args: { key: Id, tenant: Schema.String },
    success: card,
    staleTime: 1000,
    sharing: {
      reuse: ({ tenant, key }) => {
        expect(key).type.toBe<typeof id>()
        return QR.ref(Row, card, [tenant, key])
      }
    }
  }) {}
  expect<Query.Success<typeof Get>>().type.toBe<typeof card.Type>()
  QR.patch(Row, ["tenant", id], {
    room: (previous) => {
      expect(previous).type.toBe<string | undefined>()
      return previous ?? "Main"
    }
  })
  expect(QR.set).type.toBeCallableWith(Row, Booking, booking, { unchangedSince: 1n })
  expect(QR.set).type.not.toBeCallableWith(Row, Booking, booking, { unchangedSince: 1 })
  expect(QR.patch).type.toBeCallableWith(Row, ["tenant", id], {
    room: QR.absent,
    teacher: QR.link(Staff, "1"),
    assistants: [QR.link(Staff, "2")],
    substitute: Option.none()
  })
})

it("rejects missing keys, changed field types and writes outside the contract", () => {
  expect(QR.project).type.not.toBeCallableWith(Row, Schema.Struct({ key: Id }))
  expect(QR.project).type.not.toBeCallableWith(Row, Schema.Struct({ ...card.fields, room: Schema.String }))
  expect(QR.project).type.not.toBeCallableWith(Row, Schema.Struct({ ...card.fields, teacher: Name }))
  expect(QR.project).type.not.toBeCallableWith(
    Row,
    Schema.Struct({
      ...card.fields,
      substitute: Schema.Option(Schema.Struct({ id: Schema.String, name: Schema.Number }))
    })
  )
  expect(QR.patch).type.not.toBeCallableWith(Row, ["tenant", id], { revision: 1n })
  expect(QR.patch).type.not.toBeCallableWith(Row, ["tenant", id], { teacher: QR.absent })
  expect(QR.remove).type.not.toBeCallableWith(Row, [id, "tenant"])
  expect(QR.set).type.not.toBeCallableWith(Row, Booking, { key: id, tenant: "1" })
  expect(QR.onChanged).type.not.toBeCallableWith(Row, ["unknown"], { scope: "query" })
})

it("requires an agreement-checked projection", () => {
  const wrong = Schema.Struct({ id: Schema.String, name: Schema.Number })
  expect(QR.project(Staff, Name)).type.toBe<QR.Projection>()
  expect({ projections: [{ record: Staff, schema: wrong }] }).type.not.toBeAssignableTo<QR.Sharing<{}>>()
  expect({ projections: [{ ...QR.project(Staff, Name), schema: wrong }] }).type.not.toBeAssignableTo<QR.Sharing<{}>>()
})

it("requires checked record descriptors in Command writes and optimistic patches", () => {
  const wrong = Schema.Struct({ id: Schema.String, name: Schema.Number })
  const write = QR.set(Staff, Name, { id: "A", name: "Ana" })
  const patch = QR.patch(Staff, "A", { name: "Ana" })
  expect(write).type.toBeAssignableTo<Query.Write>()
  expect(patch).type.toBeAssignableTo<Query.Patch>()
  expect({ ...write, value: { id: "A", name: 42 } }).type.not.toBeAssignableTo<Query.Write>()
  expect(
    {
      _tag: "RecordWrite",
      kind: "set",
      record: Staff,
      schema: wrong,
      value: { id: "A", name: 42 }
    } as const
  ).type.not.toBeAssignableTo<Query.Write>()
  expect({ ...patch, changes: { name: 42 } }).type.not.toBeAssignableTo<Query.Patch>()
})

it("rejects identity and revision fields in named patch payloads", () => {
  const edited = { id: "U", name: "June" }
  expect(QR.patch).type.not.toBeCallableWith(Staff, "T", edited)
  const moved = { room: "Main", tenant: "other" }
  const rekeyed = { room: "Main", key: id }
  const revised = { room: "Main", revision: 2n }
  expect(QR.patch).type.not.toBeCallableWith(Row, ["tenant", id], moved)
  expect(QR.patch).type.not.toBeCallableWith(Row, ["tenant", id], rekeyed)
  expect(QR.patch).type.not.toBeCallableWith(Row, ["tenant", id], revised)
})
