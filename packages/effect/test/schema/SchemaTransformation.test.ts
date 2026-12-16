import { Cause, Exit, Schema, SchemaGetter, SchemaTransformation } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("SchemaTransformation", () => {
  it.each(["abc", "1.5", "1e3"])("bigintFromString rejects %j with a typed failure", (input) => {
    const schema = Schema.Struct({
      value: Schema.String.pipe(Schema.decodeTo(Schema.BigInt, SchemaTransformation.bigintFromString))
    })

    const exit = Schema.decodeUnknownExit(schema)({ value: input })

    Assert.ok(Exit.isFailure(exit))
    Assert.isFalse(Cause.hasDies(exit.cause))
    Assert.isTrue(Cause.hasFails(exit.cause))
  })

  it("snakeToCamel round-trips unless a segment starts with a digit", () => {
    const schema = Schema.String.pipe(Schema.decodeTo(Schema.String, SchemaTransformation.snakeToCamel()))
    const roundTrip = (input: string) => Schema.encodeSync(schema)(Schema.decodeSync(schema)(input))

    Assert.strictEquals(roundTrip("my_field_name"), "my_field_name")
    Assert.strictEquals(Schema.decodeSync(schema)("foo_2_bar"), "foo2Bar")
    Assert.strictEquals(roundTrip("foo_2_bar"), "foo2_bar")
  })

  it("isTransformation", () => {
    Assert.isTrue(SchemaTransformation.isTransformation(SchemaTransformation.passthrough()))
    Assert.isFalse(SchemaTransformation.isTransformation({ "~effect/SchemaTransformation/Transformation": false }))
  })

  it("pipe", () => {
    const transformation = SchemaTransformation.passthrough<string>()
    const middleware = new SchemaTransformation.Middleware<string, string, never, never, never, never>(
      (effect) => effect,
      (effect) => effect
    )

    Assert.strictEquals(transformation.pipe((self) => self), transformation)
    Assert.strictEquals(middleware.pipe((self) => self), middleware)
  })

  it("makeTransformation preserves an existing transformation", () => {
    const transformation = SchemaTransformation.makeTransformation({
      decode: SchemaGetter.transform(Number),
      encode: SchemaGetter.transform(String)
    })

    Assert.strictEquals(SchemaTransformation.makeTransformation(transformation), transformation)
  })
})
