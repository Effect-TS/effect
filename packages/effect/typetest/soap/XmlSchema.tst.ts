import type { BigDecimal } from "effect"
import { Context, Effect, Schema, SchemaGetter } from "effect"
import type { Xml } from "effect/encoding"
import { Soap, Xsd } from "effect/soap"
import { describe, expect, it } from "tstyche"
// Cross-project imports cannot use .ts with rewriteRelativeImportExtensions (TS2878).
// oxlint-disable-next-line effect/no-js-extension-imports
import * as XmlSchema from "../../src/soap/internal/xmlSchema.js"

describe("XmlSchema", () => {
  it("annotations keep the schema type", () => {
    expect(Schema.String.pipe(Soap.attribute())).type.toBe<Schema.String>()
    expect(Schema.String.pipe(Soap.text())).type.toBe<Schema.String>()
    expect(Schema.Number.pipe(Soap.child({ name: "N" }))).type.toBe<Schema.Number>()

    const struct = Schema.Struct({ a: Schema.String })
    expect(struct.pipe(Soap.element("urn:a", "a"), Soap.form({ attributes: "qualified" }))).type.toBe<
      typeof struct
    >()
    expect(XmlSchema.elementName).type.toBeCallableWith(struct)
    expect(Soap.form).type.not.toBeCallableWith({ elements: "partial" })
  })

  it("decode and encode use the schema's types and services", () => {
    const schema = Schema.Struct({
      date: Xsd.Date,
      amount: Schema.optional(Xsd.Decimal),
      raw: Schema.Array(Xsd.Any)
    })
    expect(XmlSchema.decode(schema)).type.toBe<
      (element: Xml.Element) => Effect.Effect<
        {
          readonly date: {
            readonly year: number
            readonly month: number
            readonly day: number
            readonly timezoneOffset?: number | undefined
          }
          readonly raw: ReadonlyArray<Xml.Element>
          readonly amount?: BigDecimal.BigDecimal | undefined
        },
        Schema.SchemaError,
        never
      >
    >()
    expect(XmlSchema.encode(schema, { prefixes: { a: "urn:a" } })).type.toBe<
      (value: typeof schema.Type) => Effect.Effect<Xml.Element, Schema.SchemaError, never>
    >()

    class Magic extends Context.Service<Magic, number>()("Magic") {}
    const withServices = Schema.Number.pipe(Schema.decode({
      decode: SchemaGetter.transformEffect((n: number) =>
        Effect.gen(function*() {
          return n * (yield* Magic)
        })
      ),
      encode: SchemaGetter.passthrough()
    }))
    expect(XmlSchema.decode(withServices)).type.toBe<
      (element: Xml.Element) => Effect.Effect<number, Schema.SchemaError, Magic>
    >()
  })
})
