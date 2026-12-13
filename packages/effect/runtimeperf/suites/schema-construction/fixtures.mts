import * as Chunk from "effect/Chunk"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import assert from "node:assert/strict"

export const defaultCaseNames = [
  "literal",
  "struct-2",
  "struct-32",
  "struct-256",
  "nested",
  "composed",
  "encoded",
  "union-8",
  "struct-ready-32",
  "struct-ready-256"
]

export const caseNames = [
  ...defaultCaseNames,
  "union-ready-2",
  "array",
  "tuple-2",
  "object-2",
  "instance-of",
  "option",
  "result",
  "readonly-map",
  "page",
  "optional-key",
  "to-type",
  "checked",
  "checked-changing",
  "checked-custom",
  "chained-number",
  "annotated-string",
  "checked-conversion",
  "annotated-item",
  "array-rebuild",
  "annotate-struct",
  "annotate-union",
  "annotated-message",
  "shipment",
  "shipment-ready",
  "transformed"
]

function quantity() {
  return Schema.Number.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThan(9)).annotate({ title: "Quantity" })
}

function displayName() {
  return Schema.String.check(Schema.isMinLength(1)).annotate({ title: "Display name" })
}

function shipmentFields() {
  const contact = Schema.Struct({ name: Schema.String, email: Schema.String })
  const address = Schema.Struct({ city: Schema.String, postalCode: Schema.String })
  return {
    sender: contact,
    recipient: contact,
    origin: address,
    destination: address,
    dimensions: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]),
    tracking: Schema.Struct({ carrier: Schema.String, code: Schema.String })
  }
}

export function fixture(name: string) {
  if (name === "literal") {
    return {
      build: (index: number) => Schema.Literal(index),
      input: (index: number) => index,
      output: (index: number) => index,
      invalid: null
    }
  }
  if (name === "union-ready-2") {
    const members = [Schema.String, Schema.Number] as const
    const value = (index: number) => index % 2 === 0 ? "text" : index
    return { build: () => Schema.Union(members), input: value, output: value, invalid: false }
  }
  if (name === "array") {
    const value = (index: number) => [index]
    return { build: () => Schema.Array(Schema.Number), input: value, output: value, invalid: ["text"] }
  }
  if (name === "tuple-2") {
    const elements = [Schema.String, Schema.Number] as const
    const value = (index: number) => ["text", index]
    return { build: () => Schema.Tuple(elements), input: value, output: value, invalid: ["text"] }
  }
  if (name === "optional-key") {
    const value = (index: number) => index
    return { build: () => Schema.optionalKey(Schema.Number), input: value, output: value, invalid: null }
  }
  if (name === "to-type") {
    const value = (index: number) => index
    return { build: () => Schema.toType(Schema.NumberFromString), input: value, output: value, invalid: "1" }
  }
  if (name === "object-2") {
    const value = (index: number) => ({ name: "Ada", age: index })
    return {
      build: () => Schema.Struct({ name: Schema.String, age: Schema.Number }),
      input: value,
      output: value,
      invalid: { name: "Ada", age: "0" }
    }
  }
  if (name === "instance-of") {
    const value = (index: number) => new Date(index)
    return {
      build: () => Schema.instanceOf(Date),
      input: value,
      output: value,
      invalid: 0
    }
  }
  if (name === "option") {
    return {
      build: () => Schema.Option(Schema.FiniteFromString),
      input: (index: number) => Option.some(String(index)),
      output: (index: number) => Option.some(index),
      invalid: Option.some("bad")
    }
  }
  if (name === "result") {
    return {
      build: () => Schema.Result(Schema.FiniteFromString, Schema.String),
      input: (index: number) => Result.succeed(String(index)),
      output: (index: number) => Result.succeed(index),
      invalid: Result.succeed("bad")
    }
  }
  if (name === "readonly-map") {
    return {
      build: () => Schema.ReadonlyMap(Schema.String, Schema.FiniteFromString),
      input: (index: number) => new Map([["count", String(index)]]),
      output: (index: number) => new Map([["count", index]]),
      invalid: new Map([["count", "bad"]])
    }
  }
  if (name === "page") {
    const page = (id: number | string) =>
      Result.succeed({
        rows: Chunk.make({ id, name: "Ada" }, { id, name: "Eve" }),
        cursor: Option.some("next")
      })
    return {
      build: () =>
        Schema.Result(
          Schema.Struct({
            rows: Schema.Chunk(Schema.Struct({ id: Schema.FiniteFromString, name: Schema.String })),
            cursor: Schema.Option(Schema.String)
          }),
          Schema.String
        ),
      input: (index: number) => page(String(index)),
      output: page,
      invalid: page("bad")
    }
  }
  if (name === "checked") {
    const value = (index: number) => index
    return {
      build: () => Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
      input: value,
      output: value,
      invalid: -1
    }
  }
  if (name === "checked-changing") {
    let minimum = 0
    const value = () => Number.MAX_SAFE_INTEGER
    return {
      build: () => Schema.Number.check(Schema.isGreaterThanOrEqualTo(minimum++)),
      input: value,
      output: value,
      invalid: -1
    }
  }
  if (name === "checked-custom") {
    const value = (index: number) => index
    return {
      build: () => Schema.Number.check(Schema.isGreaterThanOrEqualTo(0, { expected: "non-negative" })),
      input: value,
      output: value,
      invalid: -1
    }
  }
  if (name === "chained-number") {
    const value = () => 3
    return { build: quantity, input: value, output: value, invalid: 9 }
  }
  if (name === "annotated-string") {
    const value = () => "Ada"
    return { build: displayName, input: value, output: value, invalid: "" }
  }
  if (name === "checked-conversion") {
    return {
      build: () =>
        Schema.String.pipe(Schema.decodeTo(Schema.Number, SchemaTransformation.numberFromString))
          .check(Schema.isGreaterThan(0)).annotate({ title: "Amount" }),
      input: () => "3",
      output: () => 3,
      invalid: "-1"
    }
  }
  if (name === "annotated-item") {
    const value = () => ({ quantity: 2, name: "Ada" })
    return {
      build: () =>
        Schema.Struct({
          quantity: quantity(),
          name: displayName(),
          active: Schema.optionalKey(Schema.Boolean)
        }).annotate({ title: "Item" }),
      input: value,
      output: value,
      invalid: { quantity: 10, name: "" }
    }
  }
  if (name === "array-rebuild") {
    const array = Schema.Array(Schema.Number)
    const value = (index: number) => [index]
    return {
      build: () => array.rebuild(array.ast),
      input: value,
      output: value,
      invalid: ["text"]
    }
  }
  if (name === "annotate-struct") {
    const schema = Schema.Struct({ id: Schema.Number, label: Schema.String })
    const value = (index: number) => ({ id: index, label: "Ada" })
    return {
      build: () => schema.annotate({ title: "Item" }),
      input: value,
      output: value,
      invalid: { id: "1", label: "Ada" }
    }
  }
  if (name === "annotate-union") {
    const schema = Schema.Union([Schema.Number, Schema.String])
    const value = (index: number) => index % 2 === 0 ? "Ada" : index
    return {
      build: () => schema.annotate({ title: "Id" }),
      input: value,
      output: value,
      invalid: false
    }
  }
  if (name === "annotated-message") {
    const value = (index: number) => ({ id: index, label: "Ada", position: [index, 0] })
    return {
      build: () =>
        Schema.Struct({
          id: Schema.Union([Schema.Number, Schema.String]).annotate({ title: "Id" }),
          label: Schema.String.annotate({ description: "Display name" }),
          position: Schema.Tuple([Schema.Number, Schema.Number]).annotate({ title: "Position" })
        }).annotate({ title: "Message" }),
      input: value,
      output: value,
      invalid: { id: 1, label: "Ada", position: [1] }
    }
  }
  if (name === "shipment" || name === "shipment-ready") {
    const fields = name === "shipment-ready" ? shipmentFields() : undefined
    const value = (index: number) => ({
      sender: { name: "Ada", email: "ada@example.com" },
      recipient: { name: "Lin", email: "lin@example.com" },
      origin: { city: "Rome", postalCode: "00100" },
      destination: { city: "Milan", postalCode: "20100" },
      dimensions: [10, 20, 30],
      tracking: { carrier: "Post", code: String(index) }
    })
    return {
      build: () => Schema.Struct(fields ?? shipmentFields()),
      input: value,
      output: value,
      invalid: { ...value(0), dimensions: [10, 20] }
    }
  }
  if (name === "transformed") {
    return {
      build: () => Schema.String.pipe(Schema.decodeTo(Schema.Number, SchemaTransformation.numberFromString)),
      input: (index: number) => String(index),
      output: (index: number) => index,
      invalid: null
    }
  }
  if (name.startsWith("struct-")) {
    const ready = name.startsWith("struct-ready-")
    const size = Number(name.slice(ready ? "struct-ready-".length : "struct-".length))
    assert.ok([2, 32, 256].includes(size))
    const keys = Array.from({ length: size }, (_, index) => `field${index}`)
    const value = Object.fromEntries(keys.map((key) => [key, "value"]))
    if (ready) {
      const fields = Object.fromEntries(keys.map((key) => [key, Schema.String]))
      return {
        build: () => Schema.Struct(fields),
        input: () => value,
        output: () => value,
        invalid: {}
      }
    }
    return {
      build: () => Schema.Struct(Object.fromEntries(keys.map((key) => [key, Schema.String]))),
      input: () => value,
      output: () => value,
      invalid: {}
    }
  }
  if (name === "nested") {
    const value = (index: number) => ({
      endpoint: index,
      payload: { name: "Ada", count: 1, location: { country: "IT", city: "Rome" } }
    })
    return {
      build: (index: number) =>
        Schema.Struct({
          endpoint: Schema.Literal(index),
          payload: Schema.Struct({
            name: Schema.String,
            count: Schema.Number,
            location: Schema.Struct({ country: Schema.Literal("IT"), city: Schema.String })
          })
        }),
      input: value,
      output: value,
      invalid: {}
    }
  }
  if (name === "composed") {
    const value = (index: number) => ({
      endpoint: index,
      name: "Ada",
      items: [{ sku: "A", quantity: 1 }],
      status: "open"
    })
    return {
      build: (index: number) =>
        Schema.Struct({
          endpoint: Schema.Literal(index),
          name: Schema.String.check(Schema.isMinLength(1)),
          items: Schema.Array(Schema.Struct({
            sku: Schema.String.check(Schema.isMinLength(1)),
            quantity: Schema.Number.check(Schema.isGreaterThanOrEqualTo(1))
          })),
          note: Schema.optionalKey(Schema.String),
          status: Schema.Literals(["open", "closed"])
        }),
      input: value,
      output: value,
      invalid: { endpoint: 0, name: "", items: [{ sku: "", quantity: 0 }], status: "unknown" }
    }
  }
  if (name === "encoded") {
    return {
      build: (index: number) => {
        const amount = Schema.String.pipe(Schema.decodeTo(
          Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
          SchemaTransformation.numberFromString
        ))
        return Schema.Struct({
          endpoint: Schema.Literal(index),
          amount,
          values: Schema.Array(amount),
          note: Schema.optionalKey(Schema.String)
        })
      },
      input: (index: number) => ({ endpoint: index, amount: "1", values: ["2"] }),
      output: (index: number) => ({ endpoint: index, amount: 1, values: [2] }),
      invalid: { endpoint: 0, amount: "-1", values: ["-2"] }
    }
  }
  if (name === "union-8") {
    const value = (index: number) => ({ kind: index * 8 + 7, value: "Ada" })
    return {
      build: (index: number) =>
        Schema.Union(Array.from({ length: 8 }, (_, member) =>
          Schema.Struct({
            kind: Schema.Literal(index * 8 + member),
            value: Schema.String
          }))),
      input: value,
      output: value,
      invalid: { kind: -1, value: "Ada" }
    }
  }
  throw new Error(`Unknown fixture: ${name}`)
}

type Fixture = ReturnType<typeof fixture>

function validateSchema(test: Fixture, schema: ReturnType<Fixture["build"]>, index: number) {
  const input = test.input(index)
  const output = test.output(index)
  assert.deepEqual(Schema.decodeUnknownSync(schema)(input), output)
  assert.deepEqual(Schema.encodeUnknownSync(schema)(output), input)
  assert.deepEqual(schema.make(output as never), output)
  assert.throws(() => Schema.decodeUnknownSync(schema)(test.invalid), Schema.isSchemaError)
}

export function validate(name: string) {
  const test = fixture(name)
  for (const index of [0, 1, 999]) {
    validateSchema(test, test.build(index), index)
  }
}

const benchmark = (name: string) => () => {
  const test = fixture(name)
  return {
    run: () => test.build(0),
    validate: (schema: ReturnType<Fixture["build"]>) => validateSchema(test, schema, 0)
  }
}

export const literal = benchmark("literal")
export const unionReady2 = benchmark("union-ready-2")
export const array = benchmark("array")
export const tuple2 = benchmark("tuple-2")
export const optionalKey = benchmark("optional-key")
export const toType = benchmark("to-type")
export const object2 = benchmark("object-2")
export const instanceOf = benchmark("instance-of")
export const option = benchmark("option")
export const result = benchmark("result")
export const readonlyMap = benchmark("readonly-map")
export const page = benchmark("page")
export const checked = benchmark("checked")
export const checkedChanging = benchmark("checked-changing")
export const checkedCustom = benchmark("checked-custom")
export const chainedNumber = benchmark("chained-number")
export const annotatedString = benchmark("annotated-string")
export const checkedConversion = benchmark("checked-conversion")
export const annotatedItem = benchmark("annotated-item")
export const arrayRebuild = benchmark("array-rebuild")
export const annotateStruct = benchmark("annotate-struct")
export const annotateUnion = benchmark("annotate-union")
export const annotatedMessage = benchmark("annotated-message")
export const shipment = benchmark("shipment")
export const shipmentReady = benchmark("shipment-ready")
export const transformed = benchmark("transformed")
export const composed = benchmark("composed")
export const union8 = benchmark("union-8")
