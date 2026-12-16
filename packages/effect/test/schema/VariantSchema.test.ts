import { describe, it } from "@effect/vitest"
import { DateTime, Effect, Schema } from "effect"
import { Model, VariantSchema } from "effect/schema"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "../utils/structFields.ts"

describe("VariantSchema", () => {
  it("extracts enumerable symbol fields across variants and ignores hidden or inherited definitions", () => {
    const shared = Symbol("shared")
    const variant = Symbol("variant")
    const Test = VariantSchema.make({ variants: ["a", "b"], defaultVariant: "a" })
    const fields = Test.Struct(withIgnoredProperties({
      name: Schema.String,
      [shared]: Schema.Number,
      [variant]: Test.Field({ a: Schema.Number, b: Schema.String })
    }))
    const first = { name: "value", [shared]: 1, [variant]: 2 }
    const second = { name: "value", [shared]: 1, [variant]: "two" }

    Assert.equals(Schema.decodeUnknownSync(Test.extract(fields, "a"))(first), first)
    Assert.equals(Schema.decodeUnknownSync(Test.extract(fields, "b"))(second), second)
    Assert.isFalse(Schema.is(Test.extract(fields, "a"))(second))
    Assert.isFalse(Schema.is(Test.extract(fields, "b"))(first))
  })

  it("FieldOnly and FieldExcept select fields from key arrays", () => {
    const Test = VariantSchema.make({
      variants: ["a", "b", "c"],
      defaultVariant: "a"
    })
    const struct = Test.Struct({
      common: Schema.String,
      onlyB: Test.FieldOnly(["b"])(Schema.Number),
      exceptC: Test.FieldExcept(["c"])(Schema.Boolean)
    })

    Assert.equals(Object.keys(Test.extract(struct, "a").fields), ["common", "exceptC"])
    Assert.equals(Object.keys(Test.extract(struct, "b").fields), ["common", "onlyB", "exceptC"])
    Assert.equals(Object.keys(Test.extract(struct, "c").fields), ["common"])
  })

  it("Class preserves class and variant schema behavior", () => {
    const Test = VariantSchema.make({
      variants: ["a", "b"],
      defaultVariant: "a"
    })
    class User extends Test.Class<User>("User")({
      id: Test.FieldOnly(["a"])(Schema.Number),
      name: Schema.String
    }) {}

    const user = User.make({ id: 1, name: "Alice" })

    Assert.isTrue(user instanceof User)
    Assert.equals(user, new User({ id: 1, name: "Alice" }))
    Assert.equals(Schema.decodeSync(User)({ id: 1, name: "Alice" }), user)
    Assert.equals(Schema.decodeSync(User.b)({ name: "Alice" }), { name: "Alice" })
    Assert.equals(Object.keys(User.fields), ["id", "name"])
  })

  it("includes plain variant structs in the default union", () => {
    const Test = VariantSchema.make({ variants: ["a", "b"], defaultVariant: "a" })
    const first = Test.Struct({ value: Schema.String })
    const second = Test.Struct({ value: Schema.Number })
    const union = Test.Union([first, second])

    Assert.strictEquals(union.members.length, 2)
    Assert.equals(Schema.decodeUnknownSync(union)({ value: "foo" }), { value: "foo" })
    Assert.equals(Schema.decodeUnknownSync(union)({ value: 42 }), { value: 42 })
  })

  it("omits undefined fields accepted by VariantSchema.Struct", () => {
    const Test = VariantSchema.make({ variants: ["a"], defaultVariant: "a" })
    const struct = Test.Struct({ value: Schema.String, skipped: undefined })

    Assert.equals(Object.keys(Test.extract(struct, "a").fields), ["value"])
  })

  it("omits undefined fields selected by VariantSchema.Field", () => {
    const Test = VariantSchema.make({ variants: ["a"], defaultVariant: "a" })
    const struct = Test.Struct({ value: Schema.String, skipped: Test.Field({ a: undefined }) })

    Assert.equals(Object.keys(Test.extract(struct, "a").fields), ["value"])
  })

  it("does not collide the __default variant with the default-schema cache entry", () => {
    const Test = VariantSchema.make({ variants: ["a", "__default"], defaultVariant: "a" })
    const defaultFirst = Test.Struct({
      value: Test.Field({ a: Schema.String, __default: Schema.Number })
    })

    Test.extract(defaultFirst, "a")

    Assert.strictEquals(Test.extract(defaultFirst, "__default").fields.value, Schema.Number)

    const namedFirst = Test.Struct({
      value: Test.Field({ a: Schema.String, __default: Schema.Number })
    })

    Test.extract(namedFirst, "__default")

    Assert.strictEquals(Test.extract(namedFirst, "a").fields.value, Schema.String)
  })
})

describe("Model", () => {
  it("preserves classes when extracting the default variant", () => {
    class Person extends Model.Class<Person>("Person")({
      name: Schema.String
    }) {}

    const person = Schema.decodeSync(Model.extract(Person, "select"))({ name: "Alex" })

    Assert.isTrue(person instanceof Person)
  })

  it("Class.extend preserves inherited members and variants", () => {
    class Person extends Model.Class<Person>("Person")({
      id: Model.GeneratedByDb(Schema.Number),
      name: Schema.String
    }) {
      get upperName() {
        return this.name.toUpperCase()
      }
    }
    const base: Schema.Class<
      Person,
      Schema.Struct<{ readonly id: Schema.Number; readonly name: Schema.String }>,
      {}
    > = Person
    Assert.isTrue(Schema.isSchema(base))
    Model.extract(Person, "json")
    class PersonWithPosts extends Person.extend<PersonWithPosts>("PersonWithPosts")({
      posts: Model.FieldOnly(["select", "json"])(Schema.Array(Schema.String))
    }) {}

    const person = Schema.decodeSync(PersonWithPosts)({ id: 1, name: "Alex", posts: ["Hello"] })

    Assert.isTrue(person instanceof PersonWithPosts)
    Assert.isTrue(person instanceof Person)
    Assert.strictEquals(person.upperName, "ALEX")
    Assert.equals(person.posts, ["Hello"])
    Assert.equals(Object.keys(PersonWithPosts.select.fields), ["id", "name", "posts"])
    Assert.equals(Object.keys(PersonWithPosts.insert.fields), ["name"])
    Assert.equals(Object.keys(Model.extract(PersonWithPosts, "json").fields), ["id", "name", "posts"])
    Assert.equals(Schema.decodeSync(PersonWithPosts.json)({ id: 1, name: "Alex", posts: [] }), {
      id: 1,
      name: "Alex",
      posts: []
    })
  })

  it("FieldOption preserves omitted variants", () => {
    const field = Model.FieldOption(Model.Field({ select: Schema.String, json: undefined }))
    Assert.strictEquals(field.schemas.json, undefined)
  })

  it("FieldOnly includes fields only in listed variants", () => {
    const InsertOnly = Model.Struct({
      value: Model.FieldOnly(["insert"])(Schema.String)
    })

    Assert.equals(Object.keys(Model.extract(InsertOnly, "insert").fields), ["value"])
    Assert.equals(Object.keys(Model.extract(InsertOnly, "select").fields), [])
  })

  it("BooleanSqlite encodes database bits and JSON booleans across variants", () => {
    const User = Model.Struct({
      active: Model.BooleanSqlite
    })

    const select = Model.extract(User, "select")
    const json = Model.extract(User, "json")
    const encodeSelect = Schema.encodeSync(select)
    const decodeSelect = Schema.decodeSync(select)
    const encodeJson = Schema.encodeSync(json)
    const decodeJson = Schema.decodeSync(json)

    Assert.equals(encodeSelect({ active: true }), { active: 1 })
    Assert.equals(decodeSelect({ active: 0 }), { active: false })
    Assert.equals(encodeJson({ active: true }), { active: true })
    Assert.equals(decodeJson({ active: false }), { active: false })
  })

  it.effect("UuidV7Insert generates strictly increasing ids", () =>
    Effect.gen(function*() {
      const insert = Model.extract(
        Model.Struct({ id: Model.UuidV7Insert(Schema.String.pipe(Schema.brand("Id"))) }),
        "insert"
      )
      const ids: Array<string> = []
      for (let i = 0; i < 2000; i++) ids.push((yield* insert.makeEffect({})).id)
      Assert.isTrue(ids.every((id, i) => i === 0 || ids[i - 1] < id))
    }))

  it.effect("Overrideable defaults are constructor-only and accept explicit overrides", () =>
    Effect.gen(function*() {
      const User = Model.Struct({
        createdAt: Model.DateTimeInsertFromNumber
      })

      const insert = Model.extract(User, "insert")

      const now = yield* DateTime.now
      const user = yield* insert.makeEffect({})
      Assert.equals(user.createdAt, now)

      yield* Schema.encodeEffect(insert)({
        createdAt: Model.Override(now)
      })

      const error = yield* Schema.decodeUnknownEffect(insert)({}).pipe(
        Effect.flip
      )
      Assert.includes(error.message, "createdAt")
    }))
})
