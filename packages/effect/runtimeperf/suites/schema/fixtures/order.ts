import * as Cause from "effect/Cause"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import * as SchemaParser from "effect/SchemaParser"
import assert from "node:assert/strict"

const makeOrder = () =>
  Schema.Struct({
    id: Schema.NonEmptyString,
    customer: Schema.Struct({ name: Schema.String, email: Schema.String }),
    metadata: Schema.Record(Schema.String, Schema.String),
    items: Schema.Array(Schema.Struct({
      sku: Schema.String,
      quantity: Schema.Int,
      note: Schema.optionalKey(Schema.String),
      price: Schema.FiniteFromString
    }))
  })

const input = (encode, invalid) => ({
  id: "order-1",
  customer: { name: "Ada", email: "ada@example.com" },
  metadata: { currency: "EUR", locale: "it", channel: "web" },
  items: Array.from({ length: 6 }, (_, index) => ({
    sku: `item-${index}`,
    quantity: index + 1,
    ...(index % 2 ? { note: "gift" } : {}),
    price: invalid && index === 5 ? null : encode ? 12.5 : "12.5"
  }))
})

const orderCase = (encode, invalid) => () => {
  const order = makeOrder()
  const run = encode ? SchemaParser.encodeUnknownExit(order) : SchemaParser.decodeUnknownExit(order)
  const value = input(encode, invalid)
  const expected = input(!encode, false)
  return {
    run: () => run(value),
    validate: (result) => {
      assert.equal(result._tag, invalid ? "Failure" : "Success")
      if (invalid) {
        const issue = Cause.squash(result.cause)
        assert(SchemaIssue.isIssue(issue))
        const error = SchemaIssue.makeFormatterStandardSchemaV1()(issue)
        assert.deepEqual(error.issues[0].path, ["items", 5, "price"])
      } else {
        assert.deepEqual(result.value, expected)
      }
    }
  }
}

export const decodeValid = orderCase(false, false)
export const decodeInvalid = orderCase(false, true)
export const encodeValid = orderCase(true, false)
export const encodeInvalid = orderCase(true, true)

export const isValid = () => {
  const is = Schema.is(makeOrder())
  const value = input(true, false)
  const invalid = input(true, true)
  return {
    run: () => is(value),
    validate: (result) => {
      assert.equal(result, true)
      assert.equal(is(invalid), false)
    }
  }
}
