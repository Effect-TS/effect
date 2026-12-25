import * as Schema from "effect/Schema"
import * as SchemaParser from "effect/SchemaParser"
import assert from "node:assert/strict"
import { assertParserFailure } from "./assertions.ts"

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

const input = (price, validity = "valid") => ({
  id: "order-1",
  customer: { name: "Ada", email: "ada@example.com" },
  metadata: { currency: "EUR", locale: "it", channel: "web" },
  items: Array.from({ length: 6 }, (_, index) => ({
    sku: `item-${index}`,
    quantity: index + 1,
    ...(index % 2 ? { note: "gift" } : {}),
    price: validity === "invalid" && index === 5 ? null : price
  }))
})

const orderCase = (operation, validity) => () => {
  const order = makeOrder()
  const encode = operation === "encode"
  const run = encode ? SchemaParser.encodeUnknownExit(order) : SchemaParser.decodeUnknownExit(order)
  const value = input(encode ? 12.5 : "12.5", validity)
  const expected = input(encode ? "12.5" : 12.5)
  return {
    run: () => run(value),
    validate: (result) => {
      if (validity === "invalid") {
        assertParserFailure(result, ["items", 5, "price"])
      } else {
        assert.equal(result._tag, "Success")
        assert.deepEqual(result.value, expected)
      }
    }
  }
}

export const decodeValid = orderCase("decode", "valid")
export const decodeInvalid = orderCase("decode", "invalid")
export const encodeValid = orderCase("encode", "valid")
export const encodeInvalid = orderCase("encode", "invalid")

export const isValid = () => {
  const is = Schema.is(makeOrder())
  const value = input(12.5)
  const invalid = input(12.5, "invalid")
  return {
    run: () => is(value),
    validate: (result) => {
      assert.equal(result, true)
      assert.equal(is(invalid), false)
    }
  }
}
