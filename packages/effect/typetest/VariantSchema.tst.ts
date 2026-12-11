import { type Brand, type DateTime, Schema } from "effect"
import { Model, VariantSchema } from "effect/schema"
import { describe, expect, it } from "tstyche"

describe("VariantSchema", () => {
  it("validates symbol fields and accepts object type aliases", () => {
    const Test = VariantSchema.make({ variants: ["a", "b"], defaultVariant: "a" })
    const key = Symbol()
    type Fields = {
      name: Schema.String
      [key]: Schema.Number
    }
    const fields: Fields = { name: Schema.String, [key]: Schema.Number }
    const struct = Test.Struct(fields)
    const extracted = Test.extract(struct, "a")
    expect<Schema.Schema.Type<typeof extracted>>().type.toBe<{ readonly name: string; readonly [key]: number }>()

    class User extends Test.Class<User>("User")(fields) {}
    expect(User).type.toBeConstructableWith({ name: "Alice", [key]: 1 })
    expect(Test.Class<{}>("Invalid")).type.not.toBeCallableWith({ [key]: 42 })
    expect(User.extend<{}>("Invalid")).type.not.toBeCallableWith({ [key]: 42 })
    expect(Test.Struct).type.not.toBeCallableWith({ [key]: 42 })
    expect(Test.Struct).type.not.toBeCallableWith(42)
    expect(Test.Struct).type.not.toBeCallableWith("value")
    expect(Test.Struct).type.not.toBeCallableWith([Schema.Number])
    expect(Test.Class<{}>("Invalid")).type.not.toBeCallableWith(42)
    expect(Test.Class<{}>("Invalid")).type.not.toBeCallableWith([Schema.Number])
    expect(User.extend<{}>("Invalid")).type.not.toBeCallableWith(42)
    expect(User.extend<{}>("Invalid")).type.not.toBeCallableWith([Schema.Number])
    expect(Test.Struct).type.not.toBeCallableWith({ name: Schema.String, [key]: 42 })

    type IndexedFields = {
      [key: string]: Schema.String
    }
    const indexed: IndexedFields = { name: Schema.String }
    expect(Test.Struct).type.toBeCallableWith(indexed)
    expect(Test.Class<{}>("Indexed")).type.toBeCallableWith(indexed)
    expect(User.extend<{}>("Indexed")).type.toBeCallableWith(indexed)

    const extra = Symbol()
    type ExtraFields = {
      [extra]: Schema.Boolean
    }
    const extraFields: ExtraFields = { [extra]: Schema.Boolean }
    class Extended extends User.extend<Extended>("Extended")(extraFields) {}
    expect(Extended).type.toBeConstructableWith({ name: "Alice", [key]: 1, [extra]: true })
    expect<Schema.Schema.Type<typeof Extended.a>>().type.toBe<
      { readonly name: string; readonly [key]: number; readonly [extra]: boolean }
    >()
    class ExtendedWithSchema extends User.extend<ExtendedWithSchema>("ExtendedWithSchema")(
      Schema.Struct({ [extra]: Schema.Boolean })
    ) {}
    expect<Schema.Schema.Type<typeof ExtendedWithSchema.b>>().type.toBe<
      { readonly name: string; readonly [key]: number; readonly [extra]: boolean }
    >()

    const Other = VariantSchema.make({ variants: ["other"], defaultVariant: "other" })
    expect(Test.Struct).type.not.toBeCallableWith({ [key]: Other.Field({ other: Schema.String }) })
    const nested = Test.Struct({ [key]: Test.FieldOnly(["a"])(Schema.Number) })
    const parent = Test.extract(Test.Struct({ nested }), "a")
    expect<Schema.Schema.Type<typeof parent>>().type.toBe<{ readonly nested: { readonly [key]: number } }>()
  })

  it("FieldOnly and FieldExcept take key arrays", () => {
    const Test = VariantSchema.make({
      variants: ["a", "b"],
      defaultVariant: "a"
    })

    expect(Test.FieldOnly).type.toBeCallableWith(["a"] as const)
    expect(Test.FieldExcept).type.toBeCallableWith(["b"] as const)
    expect(Test.FieldOnly).type.not.toBeCallableWith("a")
    expect(Test.FieldExcept).type.not.toBeCallableWith("b")
  })

  it("Union takes members as an array", () => {
    const Test = VariantSchema.make({
      variants: ["a", "b"],
      defaultVariant: "a"
    })
    const first = Test.Struct({
      value: Test.FieldOnly(["a", "b"])(Schema.String)
    })
    const second = Test.Struct({
      value: Test.FieldOnly(["a", "b"])(Schema.Number)
    })
    const union = Test.Union([first, second])

    expect(Test.Union).type.toBeCallableWith([first, second])
    expect(Test.Union).type.not.toBeCallableWith(first, second)
    expect<Schema.Schema.Type<typeof union>>().type.toBe<
      { readonly value: string } | { readonly value: number }
    >()
  })

  it("extracts nested Union fields per variant in Struct and Class", () => {
    const Variants = VariantSchema.make({
      variants: ["read", "create"],
      defaultVariant: "read"
    })
    const Pending = Variants.Struct({
      status: Schema.Literal("pending"),
      createdAt: Variants.Field({ read: Schema.Number, create: Schema.Literal("SERVER_TIMESTAMP") })
    })
    const Done = Variants.Struct({
      status: Schema.Literal("done")
    })
    const State = Variants.Union([Pending, Done])
    const Job = Variants.Struct({ state: State })
    const read = Variants.extract(Job, "read")
    const create = Variants.extract(Job, "create")

    expect(create.fields.state).type.toBe<typeof State.create>()
    expect<Schema.Schema.Type<typeof read>>().type.toBe<{
      readonly state:
        | { readonly status: "pending"; readonly createdAt: number }
        | { readonly status: "done" }
    }>()
    expect<Schema.Schema.Type<typeof create>>().type.toBe<{
      readonly state:
        | { readonly status: "pending"; readonly createdAt: "SERVER_TIMESTAMP" }
        | { readonly status: "done" }
    }>()

    class PendingClass extends Variants.Class<PendingClass>("PendingClass")({
      status: Schema.Literal("pending"),
      createdAt: Variants.Field({ read: Schema.Number, create: Schema.Literal("SERVER_TIMESTAMP") })
    }) {}
    class DoneClass extends Variants.Class<DoneClass>("DoneClass")({
      status: Schema.Literal("done")
    }) {}
    const ClassState = Variants.Union([PendingClass, DoneClass])
    class JobClass extends Variants.Class<JobClass>("JobClass")({
      state: ClassState
    }) {}

    expect<Schema.Schema.Type<typeof JobClass>["state"]>().type.toBe<PendingClass | DoneClass>()
    expect(JobClass.create.fields.state).type.toBe<typeof ClassState.create>()
    expect<Schema.Schema.Type<typeof JobClass.create>>().type.toBe<{
      readonly state:
        | { readonly status: "pending"; readonly createdAt: "SERVER_TIMESTAMP" }
        | { readonly status: "done" }
    }>()
    expect<Schema.Schema.Type<typeof JobClass.read>>().type.toBe<{
      readonly state:
        | { readonly status: "pending"; readonly createdAt: number }
        | { readonly status: "done" }
    }>()

    const StructWithClassUnion = Variants.Struct({ state: ClassState })
    const readStructWithClass = Variants.extract(StructWithClassUnion, "read")
    expect<Schema.Schema.Type<typeof readStructWithClass>>().type.toBe<{
      readonly state: PendingClass | DoneClass
    }>()
  })

  it("Class preserves constructor and variant schema types", () => {
    const Test = VariantSchema.make({
      variants: ["a", "b"],
      defaultVariant: "a"
    })
    class User extends Test.Class<User>("User")({
      id: Test.FieldOnly(["a"])(Schema.Number),
      name: Schema.String
    }) {}

    expect(User).type.toBeConstructableWith({ id: 1, name: "Alice" })
    expect(User).type.not.toBeConstructableWith({ name: "Alice" })
    expect(User.make({ id: 1, name: "Alice" })).type.toBe<User>()
    expect<Schema.Schema.Type<typeof User>>().type.toBe<User>()
    expect<Schema.Codec.Encoded<typeof User>>().type.toBe<
      { readonly id: number; readonly name: string }
    >()
    expect<Schema.Schema.Type<typeof User.a>>().type.toBe<
      { readonly id: number; readonly name: string }
    >()
    expect<Schema.Schema.Type<typeof User.b>>().type.toBe<{ readonly name: string }>()
  })
})

describe("Model", () => {
  it("re-exports array based variant APIs", () => {
    const first = Model.Struct({
      value: Schema.String
    })
    const second = Model.Struct({
      value: Schema.Number
    })

    expect(Model.FieldOnly).type.toBeCallableWith(["insert"] as const)
    expect(Model.FieldExcept).type.toBeCallableWith(["insert"] as const)
    expect(Model.Union).type.toBeCallableWith([first, second])
    expect(Model.Union).type.not.toBeCallableWith(first, second)
  })

  it("BooleanSqlite uses bit encoding for database variants", () => {
    const User = Model.Struct({
      active: Model.BooleanSqlite
    })
    const select = Model.extract(User, "select")
    const json = Model.extract(User, "json")

    expect<Schema.Codec.Encoded<typeof select>>().type.toBe<{ readonly active: 0 | 1 }>()
    expect<Schema.Codec.Encoded<typeof json>>().type.toBe<{ readonly active: boolean }>()
  })

  it("Overrideable fields are only optional for the constructor", () => {
    const User = Model.Struct({
      createdAt: Model.DateTimeInsertFromNumber
    })
    const select = Model.extract(User, "select")
    const insert = Model.extract(User, "insert")

    expect<Schema.Schema.Type<typeof select>>().type.toBe<{ readonly createdAt: DateTime.Utc }>()
    expect<Schema.Schema.Type<typeof insert>>().type.toBe<
      { readonly createdAt: DateTime.Utc & Brand.Brand<"Override"> }
    >()
    expect<Schema.Struct.MakeIn<typeof insert.fields>>().type.toBe<
      { readonly createdAt?: DateTime.Utc & Brand.Brand<"Override"> | undefined }
    >()
  })

  it("extracts nested Model.Union fields per variant in Model.Class", () => {
    class Pending extends Model.Class<Pending>("Pending")({
      status: Schema.Literal("pending"),
      id: Model.GeneratedByDb(Schema.Number)
    }) {}
    class Done extends Model.Class<Done>("Done")({
      status: Schema.Literal("done")
    }) {}
    const State = Model.Union([Pending, Done])
    class Job extends Model.Class<Job>("Job")({
      id: Model.GeneratedByDb(Schema.Number),
      state: State
    }) {}

    expect<Schema.Schema.Type<typeof Job>["state"]>().type.toBe<Pending | Done>()
    expect(Job.insert.fields.state).type.toBe<typeof State.insert>()
    expect<Schema.Schema.Type<typeof Job.insert>>().type.toBe<{
      readonly state: { readonly status: "pending" } | { readonly status: "done" }
    }>()
  })
})
