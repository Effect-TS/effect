import { assert, describe, it } from "@effect/vitest"
import { BigDecimal, DateTime, Effect, Option, Schema, Stream } from "effect"
import { Xml } from "effect/encoding"
import { Soap, Xsd } from "effect/soap"
import * as XmlSchema from "effect/soap/internal/xmlSchema"

const orders = "urn:example:orders"
const xsi = "http://www.w3.org/2001/XMLSchema-instance"

const parse = (xml: string) =>
  Stream.make(xml).pipe(
    Stream.pipeThroughChannel(Xml.decodeString({ namespaces: "strict" })),
    Stream.pipeThroughChannel(Xml.elements(["*"])),
    Stream.runCollect,
    Effect.map((elements) => elements[0])
  )

const write = (element: Xml.Element) =>
  Stream.fromIterable(Xml.toEvents(element)).pipe(
    Stream.pipeThroughChannel(Xml.encodeString()),
    Stream.mkString
  )

const decodeXml = <S extends Schema.Top>(schema: S, xml: string, options?: Parameters<typeof XmlSchema.decode>[1]) =>
  Effect.flatMap(parse(xml), XmlSchema.decode(schema, options))

const encodeXml = <S extends Schema.Top>(
  schema: S,
  value: S["Type"],
  options?: Parameters<typeof XmlSchema.encode>[1]
) => Effect.flatMap(XmlSchema.encode(schema, options)(value), write)

const roundTrip = Effect.fnUntraced(function*<S extends Schema.Top>(
  schema: S,
  value: S["Type"],
  options?: Parameters<typeof XmlSchema.encode>[1]
) {
  const xml = yield* encodeXml(schema, value, options)
  const decoded = yield* decodeXml(schema, xml)
  return { xml, decoded }
})

const failure = <A, R>(effect: Effect.Effect<A, Schema.SchemaError | Xml.XmlError, R>) =>
  Effect.map(Effect.flip(effect), (error) => error.message)

// The GetOrdersResponse of an orders service

const ID = Schema.Struct({
  type: Schema.String.pipe(Soap.attribute()),
  value: Schema.String.pipe(Soap.text())
})

const Reference = Schema.Struct({
  Label: Schema.optional(Schema.String.pipe(Soap.attribute())),
  ID: Schema.NonEmptyArray(ID)
})

const Kilograms = Xsd.Decimal.check(
  Xsd.isTotalDigits(5),
  Xsd.isFractionDigits(2),
  Schema.isGreaterThanOrEqualToBigDecimal(BigDecimal.fromNumberUnsafe(0))
)

const OrderData = Schema.Struct({
  OrderId: Schema.String,
  Title: Schema.optional(Schema.String),
  DeliveryDate: Xsd.Date,
  EarliestShipDate: Schema.optional(Xsd.Date),
  Priority: Schema.Boolean,
  GiftWrap: Schema.optional(Schema.Boolean),
  Weight: Kilograms,
  CustomerTypeRef: Schema.optional(Reference)
})

class Order extends Schema.Class<Order>("Order")({
  OrderRef: Reference,
  OrderData: OrderData
}) {}

const GetOrdersResponse = Schema.Struct({
  version: Schema.String.pipe(Soap.attribute()),
  Results: Schema.Struct({
    TotalResults: Schema.Number,
    TotalPages: Schema.Number,
    PageResults: Schema.Number,
    Page: Schema.Number
  }),
  ResponseData: Schema.Struct({
    Order: Schema.Array(Order)
  })
}).pipe(Soap.element(orders, "GetOrdersResponse"), Soap.form({ attributes: "qualified" }))

const getOrdersResponse = `<?xml version="1.0" encoding="UTF-8"?>
<o:GetOrdersResponse xmlns:o="${orders}" o:version="2.1">
  <o:Criteria><o:ExcludeClosed>1</o:ExcludeClosed></o:Criteria>
  <o:Results>
    <o:TotalResults>2</o:TotalResults>
    <o:TotalPages>1</o:TotalPages>
    <o:PageResults>2</o:PageResults>
    <o:Page>1</o:Page>
  </o:Results>
  <o:ResponseData>
    <o:Order>
      <o:OrderData>
        <o:OrderId>O-1</o:OrderId>
        <o:Title>Office chairs</o:Title>
        <o:DeliveryDate>2026-11-11-08:00</o:DeliveryDate>
        <o:EarliestShipDate>2026-11-12+01:00</o:EarliestShipDate>
        <o:Priority>1</o:Priority>
        <o:GiftWrap>0</o:GiftWrap>
        <o:Weight> 40.00 </o:Weight>
        <o:CustomerTypeRef o:Label="Regular">
          <o:ID o:type="InternalId">9a1</o:ID>
          <o:ID o:type="CustomerTypeId">Regular</o:ID>
        </o:CustomerTypeRef>
      </o:OrderData>
      <o:OrderRef o:Label="O-1 Office chairs">
        <o:ID o:type="InternalId">3bc</o:ID>
        <o:ID o:type="OrderId">O-1</o:ID>
      </o:OrderRef>
    </o:Order>
    <o:Order>
      <o:OrderRef>
        <o:ID o:type="OrderId">O-2</o:ID>
      </o:OrderRef>
      <o:OrderData>
        <o:OrderId>O-2</o:OrderId>
        <o:DeliveryDate>2026-12-01</o:DeliveryDate>
        <o:Priority>false</o:Priority>
        <o:Weight>20.5</o:Weight>
      </o:OrderData>
    </o:Order>
  </o:ResponseData>
</o:GetOrdersResponse>`

// An order lookup response

const LookupOrderResponse = Schema.Struct({
  customer: Schema.String,
  orderNumber: Schema.String,
  orderDate: Xsd.Date,
  shipped: Schema.Boolean,
  name: Schema.optional(Schema.String),
  address: Schema.optional(Schema.String)
}).pipe(Soap.element(orders, "lookupOrderResponse"))

const lookupOrderResponse = `<ns2:lookupOrderResponse xmlns:ns2="${orders}">
  <ns2:customer>C7</ns2:customer>
  <ns2:orderNumber>100</ns2:orderNumber>
  <ns2:orderDate>2026-11-12+01:00</ns2:orderDate>
  <ns2:shipped>true</ns2:shipped>
  <ns2:name>John Doe</ns2:name>
  <ns2:address>123 Main St
Anytown</ns2:address>
</ns2:lookupOrderResponse>`

describe("XmlSchema", () => {
  describe("annotations", () => {
    it("reads element names through classes and pipes", () => {
      const name = { namespace: orders, localName: "GetOrdersResponse" }
      assert.deepStrictEqual(XmlSchema.elementName(GetOrdersResponse), name)
      class Response extends Schema.Class<Response>("Response")(GetOrdersResponse) {}
      assert.deepStrictEqual(XmlSchema.elementName(Response), name)
      assert.deepStrictEqual(
        XmlSchema.elementName(Order.pipe(Soap.element(orders, "Order"))),
        { namespace: orders, localName: "Order" }
      )
      assert.strictEqual(XmlSchema.elementName(Order), undefined)
      // Annotations survive later checks
      const checked = Schema.String.pipe(Soap.element("", "a"), Schema.check(Schema.isMinLength(1)))
      assert.deepStrictEqual(XmlSchema.elementName(checked), { namespace: "", localName: "a" })
    })

    it("rejects invalid names", () => {
      assert.throws(() => Soap.element(orders, "1st"), /not a valid XML local name/)
      assert.throws(() => Soap.attribute({ name: "a:b" }), /not a valid XML local name/)
      assert.throws(() => Soap.child({ name: "" }), /not a valid XML local name/)
    })
  })

  describe("orders service", () => {
    it.effect("decodes GetOrdersResponse", () =>
      Effect.gen(function*() {
        const response = yield* decodeXml(GetOrdersResponse, getOrdersResponse)
        assert.strictEqual(response.version, "2.1")
        assert.deepStrictEqual(response.Results, {
          TotalResults: 2,
          TotalPages: 1,
          PageResults: 2,
          Page: 1
        })
        const [first, second] = response.ResponseData.Order
        assert.instanceOf(first, Order)
        assert.deepStrictEqual(first.OrderRef, {
          Label: "O-1 Office chairs",
          ID: [{ type: "InternalId", value: "3bc" }, { type: "OrderId", value: "O-1" }]
        })
        const { Weight, ...data } = first.OrderData
        assert.deepStrictEqual(data, {
          OrderId: "O-1",
          Title: "Office chairs",
          DeliveryDate: { year: 2026, month: 11, day: 11, timezoneOffset: -480 },
          EarliestShipDate: { year: 2026, month: 11, day: 12, timezoneOffset: 60 },
          Priority: true,
          GiftWrap: false,
          CustomerTypeRef: {
            Label: "Regular",
            ID: [{ type: "InternalId", value: "9a1" }, { type: "CustomerTypeId", value: "Regular" }]
          }
        })
        assert.strictEqual(BigDecimal.format(Weight), "40")
        assert.strictEqual(Weight.scale, 2)
        assert.deepStrictEqual(second.OrderRef, { ID: [{ type: "OrderId", value: "O-2" }] })
        assert.deepStrictEqual(second.OrderData.DeliveryDate, { year: 2026, month: 12, day: 1 })
        assert.strictEqual(second.OrderData.Priority, false)
        assert.isFalse("EarliestShipDate" in second.OrderData)
      }))

    it.effect("round trips GetOrdersResponse", () =>
      Effect.gen(function*() {
        const response = yield* decodeXml(GetOrdersResponse, getOrdersResponse)
        const { decoded, xml } = yield* roundTrip(GetOrdersResponse, response, { prefixes: { o: orders } })
        assert.deepStrictEqual(decoded.Results, response.Results)
        assert.deepStrictEqual(decoded.ResponseData.Order.map((order) => order.OrderRef), [
          response.ResponseData.Order[0].OrderRef,
          response.ResponseData.Order[1].OrderRef
        ])
        assert.isTrue(xml.startsWith(`<o:GetOrdersResponse xmlns:o="${orders}" o:version="2.1">`))
        assert.include(xml, "<o:DeliveryDate>2026-11-11-08:00</o:DeliveryDate>")
        assert.include(xml, "<o:EarliestShipDate>2026-11-12+01:00</o:EarliestShipDate>")
        assert.include(xml, "<o:DeliveryDate>2026-12-01</o:DeliveryDate>")
        assert.include(xml, "<o:Weight>40.00</o:Weight>")
        assert.include(xml, "<o:Priority>true</o:Priority>")
        // Fields are written in declaration order
        assert.include(
          xml,
          `<o:OrderRef o:Label="O-1 Office chairs"><o:ID o:type="InternalId">3bc</o:ID>`
        )
        assert.isTrue(xml.indexOf("<o:OrderRef") < xml.indexOf("<o:OrderData>"))
      }))

    it.effect("reports decode failures with element and attribute paths", () =>
      Effect.gen(function*() {
        const badBoolean = getOrdersResponse.replace("<o:Priority>false", "<o:Priority>no")
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, badBoolean)),
          `Expected an xs:boolean\n  at ["ResponseData"]["Order"][1]["OrderData"]["Priority"]`
        )
        const missingType = getOrdersResponse.replace(
          `<o:ID o:type="OrderId">O-2</o:ID>`,
          "<o:ID>O-2</o:ID>"
        )
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, missingType)),
          `Missing key\n  at ["ResponseData"]["Order"][1]["OrderRef"]["ID"][0]["@type"]`
        )
        const missingPage = getOrdersResponse.replace("<o:Page>1</o:Page>", "")
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, missingPage)),
          `Missing key\n  at ["Results"]["Page"]`
        )
        const badHours = getOrdersResponse.replace("20.5<", "20.555<")
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, badHours)),
          `Expected a decimal with at most 2 fraction digits\n  at ["ResponseData"]["Order"][1]["OrderData"]["Weight"]`
        )
        const badDate = getOrdersResponse.replace("2026-12-01", "2026-02-30")
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, badDate)),
          `Expected an xs:date\n  at ["ResponseData"]["Order"][1]["OrderData"]["DeliveryDate"]`
        )
        const noReferenceIds = getOrdersResponse.replace(`<o:ID o:type="OrderId">O-2</o:ID>`, "")
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, noReferenceIds)),
          `Missing key\n  at ["ResponseData"]["Order"][1]["OrderRef"]["ID"][0]`
        )
      }))

    it.effect("checks the root element name", () =>
      Effect.gen(function*() {
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, `<o:GetCustomersResponse xmlns:o="${orders}"/>`)),
          `Expected the element {${orders}}GetOrdersResponse, got {${orders}}GetCustomersResponse`
        )
        assert.strictEqual(
          yield* failure(decodeXml(GetOrdersResponse, `<GetOrdersResponse/>`)),
          `Expected the element {${orders}}GetOrdersResponse, got {}GetOrdersResponse`
        )
      }))

    it.effect("fails on elements without namespaces", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ a: Schema.String }).pipe(Soap.element("", "r"))
        const expected = (name: string) =>
          `Expected an element with namespaces, got <${name}> without them: decode with namespaces: "strict"`
        const [plain] = yield* Stream.make("<r><a>1</a></r>").pipe(
          Stream.pipeThroughChannel(Xml.decodeString()),
          Stream.pipeThroughChannel(Xml.elements(["r"])),
          Stream.runCollect
        )
        assert.strictEqual(yield* failure(XmlSchema.decode(schema)(plain)), expected("r"))
        // Descendants are checked too, such as a child built by hand
        const root = yield* parse("<r/>")
        const child: Xml.Element = { name: "a", attributes: {}, children: ["1"] }
        assert.strictEqual(yield* failure(XmlSchema.decode(schema)({ ...root, children: [child] })), expected("a"))
      }))
  })

  describe("order lookup", () => {
    it.effect("decodes lookupOrderResponse", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* decodeXml(LookupOrderResponse, lookupOrderResponse), {
          customer: "C7",
          orderNumber: "100",
          orderDate: { year: 2026, month: 11, day: 12, timezoneOffset: 60 },
          shipped: true,
          name: "John Doe",
          address: "123 Main St\nAnytown"
        })
      }))

    it.effect("round trips lookupOrderResponse with a generated prefix", () =>
      Effect.gen(function*() {
        const value = yield* decodeXml(LookupOrderResponse, lookupOrderResponse)
        const { decoded, xml } = yield* roundTrip(LookupOrderResponse, value)
        assert.deepStrictEqual(decoded, value)
        assert.strictEqual(
          xml,
          `<ns1:lookupOrderResponse xmlns:ns1="${orders}"><ns1:customer>C7</ns1:customer>` +
            `<ns1:orderNumber>100</ns1:orderNumber><ns1:orderDate>2026-11-12+01:00</ns1:orderDate>` +
            `<ns1:shipped>true</ns1:shipped><ns1:name>John Doe</ns1:name>` +
            `<ns1:address>123 Main St&#10;Anytown</ns1:address></ns1:lookupOrderResponse>`.replace("&#10;", "\n")
        )
      }))

    it.effect("decodes an unshipped order without optional fields", () =>
      Effect.gen(function*() {
        const xml = `<lookupOrderResponse xmlns="${orders}"><customer>C7</customer><orderNumber>1</orderNumber>` +
          `<orderDate>2026-11-12Z</orderDate><shipped>false</shipped></lookupOrderResponse>`
        assert.deepStrictEqual(yield* decodeXml(LookupOrderResponse, xml), {
          customer: "C7",
          orderNumber: "1",
          orderDate: { year: 2026, month: 11, day: 12, timezoneOffset: 0 },
          shipped: false
        })
      }))
  })

  describe("structs", () => {
    const urn = "urn:test"

    it.effect("reads fields in any order and ignores unknown elements and attributes", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ a: Schema.String, b: Schema.Number }).pipe(Soap.element(urn, "r"))
        const xml =
          `<t:r xmlns:t="${urn}" t:x="1" y="2"><t:b>2</t:b><t:z>?</t:z>text<t:a>1</t:a><a>no namespace</a></t:r>`
        assert.deepStrictEqual(yield* decodeXml(schema, xml), { a: "1", b: 2 })
        const strict = { parseOptions: { onExcessProperty: "error" } } as const
        assert.strictEqual(yield* failure(decodeXml(schema, xml, strict)), `Unexpected element\n  at ["z"]`)
        assert.strictEqual(
          yield* failure(decodeXml(schema, `<t:r xmlns:t="${urn}"><t:a>1</t:a>text<t:b>2</t:b></t:r>`, strict)),
          "Unexpected text"
        )
        assert.strictEqual(
          yield* failure(decodeXml(schema, `<t:r xmlns:t="${urn}"><t:a>1</t:a><t:b>2</t:b><t:z/></t:r>`, strict)),
          `Unexpected element\n  at ["z"]`
        )
        assert.strictEqual(
          yield* failure(decodeXml(schema, `<t:r xmlns:t="${urn}" y="2"><t:a>1</t:a><t:b>2</t:b></t:r>`, strict)),
          `Unexpected attribute\n  at ["@y"]`
        )
        // Namespace declarations and xsi attributes are never unexpected
        assert.deepStrictEqual(
          yield* decodeXml(
            schema,
            `<t:r xmlns:t="${urn}" xmlns:i="${xsi}" i:type="t:R"><t:a>1</t:a> <t:b>2</t:b></t:r>`,
            strict
          ),
          { a: "1", b: 2 }
        )
      }))

    it.effect("fails on repeated single elements and text where an element is expected", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ a: Schema.String }).pipe(Soap.element("", "r"))
        assert.strictEqual(
          yield* failure(decodeXml(schema, "<r><a>1</a><a>2</a></r>")),
          `Expected the element at most once\n  at ["a"]`
        )
        assert.strictEqual(
          yield* failure(decodeXml(schema, "<r><a>1<b/></a></r>")),
          `Expected text, got the element {}b\n  at ["a"]`
        )
      }))

    it.effect("maps optional, nullable and repeated fields", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({
          optional: Schema.optional(Schema.String),
          optionalKey: Schema.optionalKey(Schema.Number),
          nullable: Schema.NullOr(Schema.String),
          optionalNullable: Schema.optional(Schema.NullOr(Schema.Number)),
          list: Schema.Array(Schema.String),
          optionalList: Schema.optional(Schema.Array(Schema.Number)),
          nullableItems: Schema.Array(Schema.NullOr(Schema.String)),
          nonEmpty: Schema.NonEmptyArray(Schema.Boolean)
        }).pipe(Soap.element(urn, "r"))

        const minimal =
          `<t:r xmlns:t="${urn}" xmlns:xsi="${xsi}"><t:nullable xsi:nil="true"/><t:nonEmpty>1</t:nonEmpty></t:r>`
        assert.deepStrictEqual(yield* decodeXml(schema, minimal), {
          nullable: null,
          list: [],
          nullableItems: [],
          nonEmpty: [true]
        })

        const value: typeof schema.Type = {
          optional: "",
          optionalKey: 1.5,
          nullable: "x",
          optionalNullable: null,
          list: ["a", "b"],
          optionalList: [1, 2],
          nullableItems: ["a", null],
          nonEmpty: [true, false]
        }
        const { decoded, xml } = yield* roundTrip(schema, value, { prefixes: { t: urn } })
        assert.deepStrictEqual(decoded, value)
        assert.strictEqual(
          xml,
          `<t:r xmlns:t="${urn}" xmlns:xsi="${xsi}"><t:optional></t:optional><t:optionalKey>1.5</t:optionalKey>` +
            `<t:nullable>x</t:nullable><t:optionalNullable xsi:nil="true"></t:optionalNullable>` +
            `<t:list>a</t:list><t:list>b</t:list><t:optionalList>1</t:optionalList><t:optionalList>2</t:optionalList>` +
            `<t:nullableItems>a</t:nullableItems><t:nullableItems xsi:nil="true"></t:nullableItems>` +
            `<t:nonEmpty>true</t:nonEmpty><t:nonEmpty>false</t:nonEmpty></t:r>`
        )
        // Absent and undefined optional fields are not written
        assert.strictEqual(
          yield* encodeXml(schema, {
            optional: undefined,
            nullable: null,
            list: [],
            nullableItems: [],
            nonEmpty: [true]
          }, {
            prefixes: { t: urn, i: xsi }
          }),
          `<t:r xmlns:t="${urn}" xmlns:i="${xsi}"><t:nullable i:nil="true"></t:nullable><t:nonEmpty>true</t:nonEmpty></t:r>`
        )
      }))

    it.effect("maps fields that accept undefined and decoding defaults", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({
          undefinedOr: Schema.UndefinedOr(Schema.String),
          nullishOr: Schema.NullishOr(Schema.Number),
          list: Schema.UndefinedOr(Schema.Array(Schema.String)),
          attribute: Schema.UndefinedOr(Schema.String.pipe(Soap.attribute())),
          withDefault: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("default")))
        }).pipe(Soap.element("", "r"))
        const empty = yield* decodeXml(schema, "<r/>")
        assert.deepStrictEqual(Object.keys(empty).sort(), [
          "attribute",
          "list",
          "nullishOr",
          "undefinedOr",
          "withDefault"
        ])
        assert.deepStrictEqual(
          [empty.undefinedOr, empty.nullishOr, empty.list, empty.attribute, empty.withDefault],
          [undefined, undefined, undefined, undefined, "default"]
        )
        assert.deepStrictEqual(
          yield* decodeXml(schema, `<r attribute="a"><list>1</list><withDefault>w</withDefault></r>`),
          { undefinedOr: undefined, nullishOr: undefined, list: ["1"], attribute: "a", withDefault: "w" }
        )
        assert.strictEqual(
          yield* encodeXml(schema, {
            undefinedOr: undefined,
            nullishOr: undefined,
            list: undefined,
            attribute: undefined,
            withDefault: "w"
          }),
          "<r><withDefault>w</withDefault></r>"
        )
      }))

    it.effect("reports every failure with errors: all, and encode failures by key", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({
          a: Schema.String,
          b: Schema.Number.check(Schema.isGreaterThan(0)),
          when: Xsd.Date.pipe(Soap.attribute())
        }).pipe(Soap.element("", "r"))
        assert.strictEqual(
          yield* failure(decodeXml(schema, `<r when="2026-1-1"><b>0</b></r>`, { parseOptions: { errors: "all" } })),
          `Missing key\n  at ["a"]\nExpected a value greater than 0\n  at ["b"]\nExpected an xs:date\n  at ["@when"]`
        )
        assert.strictEqual(
          yield* failure(encodeXml(schema, { a: "", b: 1, when: { year: 2026, month: 2, day: 30 } })),
          `Expected a day that exists in its month\n  at ["when"]`
        )
      }))

    it.effect("handles xsi:nil on elements that are not nullable", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ a: Schema.optional(Schema.String), b: Schema.String }).pipe(
          Soap.element("", "r")
        )
        // An optional element with xsi:nil is absent
        assert.deepStrictEqual(
          yield* decodeXml(schema, `<r xmlns:i="${xsi}"><a i:nil="1"/><b>x</b></r>`),
          { b: "x" }
        )
        assert.strictEqual(
          yield* failure(decodeXml(schema, `<r xmlns:i="${xsi}"><b i:nil="true"/></r>`)),
          `Expected a value, got xsi:nil="true"\n  at ["b"]`
        )
      }))

    it.effect("rejects malformed and contradictory xsi:nil", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ v: Schema.NullOr(Schema.String) }).pipe(Soap.element("", "r"))
        assert.deepStrictEqual(yield* decodeXml(schema, `<r xmlns:i="${xsi}"><v i:nil=" false ">x</v></r>`), {
          v: "x"
        })
        assert.strictEqual(
          yield* failure(decodeXml(schema, `<r xmlns:i="${xsi}"><v i:nil="yes"/></r>`)),
          `Expected xsi:nil to be a boolean, got "yes"\n  at ["v"]`
        )
        for (const content of ["important data", " ", "<w/>"]) {
          assert.strictEqual(
            yield* failure(decodeXml(schema, `<r xmlns:i="${xsi}"><v i:nil="true">${content}</v></r>`)),
            `Expected no content in an element with xsi:nil="true"\n  at ["v"]`,
            content
          )
        }
      }))

    it.effect("maps attributes and text", () =>
      Effect.gen(function*() {
        const Amount = Schema.Struct({
          currency: Schema.String.pipe(Soap.attribute({ name: "CurrencyId" })),
          rate: Schema.optional(Schema.Number.pipe(Soap.attribute({ namespace: urn }))),
          lang: Schema.optional(
            Schema.String.pipe(Soap.attribute({ name: "lang", namespace: "http://www.w3.org/XML/1998/namespace" }))
          ),
          value: Xsd.Decimal.pipe(Soap.text())
        }).pipe(Soap.element(urn, "Amount"))
        const xml = `<t:Amount xmlns:t="${urn}" CurrencyId="EUR" t:rate="1.5" xml:lang="de"> 12.30 </t:Amount>`
        const value = yield* decodeXml(Amount, xml)
        assert.strictEqual(value.currency, "EUR")
        assert.strictEqual(value.rate, 1.5)
        assert.strictEqual(value.lang, "de")
        assert.strictEqual(BigDecimal.format(value.value), "12.3")
        assert.strictEqual(
          yield* encodeXml(Amount, value, { prefixes: { t: urn } }),
          `<t:Amount xmlns:t="${urn}" CurrencyId="EUR" t:rate="1.5" xml:lang="de">12.30</t:Amount>`
        )
        // An empty optional text field is absent
        const Id = Schema.Struct({
          type: Schema.String.pipe(Soap.attribute()),
          value: Schema.optional(Schema.String.pipe(Soap.text()))
        }).pipe(Soap.element("", "ID"))
        assert.deepStrictEqual(yield* decodeXml(Id, `<ID type="InternalId"/>`), { type: "InternalId" })
        assert.strictEqual(yield* encodeXml(Id, { type: "InternalId" }), `<ID type="InternalId"></ID>`)
      }))

    it.effect("qualifies attributes and children with form, inherited by nested structs", () =>
      Effect.gen(function*() {
        const Inner = Schema.Struct({ type: Schema.String.pipe(Soap.attribute()), b: Schema.String })
        const Plain = Schema.Struct({ type: Schema.String.pipe(Soap.attribute()), c: Schema.String }).pipe(
          Soap.form({ attributes: "unqualified" })
        )
        const schema = Schema.Struct({
          version: Schema.String.pipe(Soap.attribute()),
          inner: Inner,
          plain: Plain,
          other: Schema.String.pipe(Soap.child({ name: "Other", namespace: "urn:other" })),
          local: Schema.String.pipe(Soap.child({ namespace: "" }))
        }).pipe(Soap.element(orders, "Root"), Soap.form({ attributes: "qualified" }))
        const value = {
          version: "v1",
          inner: { type: "InternalId", b: "x" },
          plain: { type: "ID", c: "y" },
          other: "o",
          local: "l"
        }
        const { decoded, xml } = yield* roundTrip(schema, value, { prefixes: { o: orders } })
        assert.deepStrictEqual(decoded, value)
        assert.strictEqual(
          xml,
          `<o:Root xmlns:o="${orders}" xmlns:ns1="urn:other" o:version="v1"><o:inner o:type="InternalId"><o:b>x</o:b></o:inner>` +
            `<o:plain type="ID"><o:c>y</o:c></o:plain><ns1:Other>o</ns1:Other><local>l</local></o:Root>`
        )

        const Unqualified = Schema.Struct({ a: Schema.String, nested: Schema.Struct({ b: Schema.String }) }).pipe(
          Soap.element("urn:rpc", "op"),
          Soap.form({ elements: "unqualified" })
        )
        const rpc = yield* roundTrip(Unqualified, { a: "1", nested: { b: "2" } })
        assert.strictEqual(rpc.xml, `<ns1:op xmlns:ns1="urn:rpc"><a>1</a><nested><b>2</b></nested></ns1:op>`)
        assert.deepStrictEqual(rpc.decoded, { a: "1", nested: { b: "2" } })
      }))

    it.effect("uses the namespace of the element when the root has no name", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ a: Schema.String })
        assert.deepStrictEqual(yield* decodeXml(schema, `<x:r xmlns:x="urn:x"><x:a>1</x:a></x:r>`), { a: "1" })
        assert.deepStrictEqual(yield* decodeXml(schema, `<r><a>2</a></r>`), { a: "2" })
        assert.throws(() => XmlSchema.encode(schema), /needs a Soap.element annotation/)
      }))

    it.effect("supplies the tags of tagged classes and structs", () =>
      Effect.gen(function*() {
        class ValidationFault extends Schema.TaggedClass<ValidationFault>()("ValidationFault", {
          ValidationError: Schema.Array(Schema.Struct({
            Message: Schema.optional(Schema.String),
            Path: Schema.optional(Schema.String)
          }))
        }) {}
        const Fault = ValidationFault.pipe(Soap.element(orders, "ValidationFault"))
        const xml = `<o:ValidationFault xmlns:o="${orders}"><o:ValidationError><o:Message>Invalid ID</o:Message>` +
          `<o:Path>/o:GetOrdersRequest[1]</o:Path></o:ValidationError></o:ValidationFault>`
        const fault = yield* decodeXml(Fault, xml)
        assert.instanceOf(fault, ValidationFault)
        assert.strictEqual(fault._tag, "ValidationFault")
        assert.deepStrictEqual(fault.ValidationError, [{
          Message: "Invalid ID",
          Path: "/o:GetOrdersRequest[1]"
        }])
        assert.strictEqual(yield* encodeXml(Fault, fault, { prefixes: { o: orders } }), xml)

        const Tagged = Schema.TaggedStruct("A", { a: Schema.String }).pipe(Soap.element("", "A"))
        assert.deepStrictEqual(yield* decodeXml(Tagged, "<A><a>1</a></A>"), { _tag: "A", a: "1" })
      }))

    it.effect("decodes recursive schemas", () =>
      Effect.gen(function*() {
        interface Category {
          readonly name: string
          readonly children: ReadonlyArray<Category>
        }
        const Category = Schema.Struct({
          name: Schema.String.pipe(Soap.attribute()),
          children: Schema.Array(
            Schema.suspend((): Schema.Codec<Category> => Category).pipe(
              Soap.child({ name: "category" })
            )
          )
        }).pipe(Soap.element(urn, "category"))
        const value: Category = {
          name: "a",
          children: [{ name: "b", children: [{ name: "c", children: [] }] }, { name: "d", children: [] }]
        }
        const { decoded, xml } = yield* roundTrip(Category, value, { prefixes: { "": urn } })
        assert.deepStrictEqual(decoded, value)
        assert.strictEqual(
          xml,
          `<category xmlns="${urn}" name="a"><category name="b"><category name="c"></category></category>` +
            `<category name="d"></category></category>`
        )
        assert.strictEqual(
          yield* failure(
            decodeXml(Category, `<category xmlns="${urn}" name="a"><category><category/></category></category>`)
          ),
          `Missing key\n  at ["category"][0]["@name"]`
        )
      }))
  })

  describe("simple values", () => {
    const leaf = (schema: Schema.Codec<any, any>) => Schema.Struct({ v: schema }).pipe(Soap.element("", "r"))
    const decodeLeaf = (
      schema: Schema.Codec<any, any>,
      text: string
    ): Effect.Effect<any, Schema.SchemaError | Xml.XmlError> =>
      Effect.map(decodeXml(leaf(schema), `<r><v>${text}</v></r>`), (value) => value.v)
    const encodeLeaf = (schema: Schema.Codec<any, any>, value: unknown) =>
      Effect.map(encodeXml(leaf(schema), { v: value }), (xml) => xml.slice("<r><v>".length, -"</v></r>".length))

    it.effect("maps strings and literals as written", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* decodeLeaf(Schema.String, " a  b "), " a  b ")
        assert.strictEqual(yield* decodeLeaf(Schema.Literals(["Active", "Closed"]), "Closed"), "Closed")
        assert.strictEqual(
          yield* failure(decodeLeaf(Schema.Literals(["Active"]), " Active")),
          `Expected "Active"\n  at ["v"]`
        )
        assert.strictEqual(yield* decodeLeaf(Schema.Literal(1), " 1.0 "), 1)
        assert.strictEqual(yield* encodeLeaf(Schema.Literal(1), 1), "1")
        assert.strictEqual(yield* decodeLeaf(Schema.Literal(true), "1"), true)
        assert.strictEqual(yield* decodeLeaf(Schema.Literal(5n), "+5"), 5n)
        assert.strictEqual(yield* decodeLeaf(Schema.TemplateLiteral(["O-", Schema.Number]), "O-1"), "O-1")
        enum Status {
          Open = "open",
          Count = 1
        }
        assert.strictEqual(yield* decodeLeaf(Schema.Enum(Status), "open"), Status.Open)
        assert.strictEqual(yield* decodeLeaf(Schema.Enum(Status), " 1 "), Status.Count)
        assert.strictEqual(yield* encodeLeaf(Schema.Enum(Status), Status.Count), "1")
      }))

    it.effect("maps numbers with the xs:double and xs:decimal lexical forms", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* decodeLeaf(Schema.Number, "\n 1.5e3 \t"), 1500)
        assert.strictEqual(yield* decodeLeaf(Schema.Number, "-.5"), -0.5)
        assert.strictEqual(yield* decodeLeaf(Schema.Number, "1."), 1)
        assert.strictEqual(yield* decodeLeaf(Schema.Number, "INF"), Infinity)
        assert.strictEqual(yield* decodeLeaf(Schema.Number, "-INF"), -Infinity)
        assert.isNaN(yield* decodeLeaf(Schema.Number, "NaN"))
        assert.strictEqual(yield* failure(decodeLeaf(Schema.Number, "Infinity")), `Expected an xs:double\n  at ["v"]`)
        assert.strictEqual(yield* failure(decodeLeaf(Schema.Number, "")), `Expected an xs:double\n  at ["v"]`)
        assert.strictEqual(yield* failure(decodeLeaf(Schema.Number, "0x10")), `Expected an xs:double\n  at ["v"]`)
        assert.strictEqual(yield* encodeLeaf(Schema.Number, Infinity), "INF")
        assert.strictEqual(yield* encodeLeaf(Schema.Number, -Infinity), "-INF")
        assert.strictEqual(yield* encodeLeaf(Schema.Number, NaN), "NaN")
        assert.strictEqual(yield* encodeLeaf(Schema.Number, 1e21), "1000000000000000000000")
        assert.strictEqual(yield* encodeLeaf(Schema.Number, -1.5e-7), "-0.00000015")
        assert.strictEqual(yield* encodeLeaf(Schema.Number, 0.1), "0.1")
        // Checks of the schema still apply
        assert.strictEqual(yield* failure(decodeLeaf(Schema.Int, "1.5")), `Expected an integer\n  at ["v"]`)
      }))

    it.effect("maps booleans and bigints", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* decodeLeaf(Schema.Boolean, "1"), true)
        assert.strictEqual(yield* decodeLeaf(Schema.Boolean, " false "), false)
        assert.strictEqual(yield* failure(decodeLeaf(Schema.Boolean, "yes")), `Expected an xs:boolean\n  at ["v"]`)
        assert.strictEqual(yield* encodeLeaf(Schema.Boolean, false), "false")
        assert.strictEqual(yield* decodeLeaf(Schema.BigInt, "-12345678901234567890"), -12345678901234567890n)
        assert.strictEqual(yield* encodeLeaf(Schema.BigInt, 12345678901234567890n), "12345678901234567890")
        assert.strictEqual(yield* failure(decodeLeaf(Schema.BigInt, "1.0")), `Expected an xs:integer\n  at ["v"]`)
      }))

    it.effect("uses the string of schemas encoded as strings", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* decodeLeaf(Schema.NumberFromString, "12"), 12)
        assert.deepStrictEqual(
          yield* decodeLeaf(Schema.Date, "2026-11-11T08:00:00.000Z"),
          new Date("2026-11-11T08:00:00Z")
        )
        assert.strictEqual(
          yield* encodeLeaf(Schema.DateTimeUtc, DateTime.makeUnsafe("2026-11-11T08:00:00Z")),
          "2026-11-11T08:00:00.000Z"
        )
        assert.deepStrictEqual(yield* decodeLeaf(Schema.Uint8Array, "AQID"), new Uint8Array([1, 2, 3]))
      }))
  })

  describe("choices", () => {
    const urn = "urn:choice"
    class Customer extends Schema.Class<Customer>("Customer")(
      Schema.Struct({ id: Schema.String }).pipe(Soap.child({ name: "CustomerRef" }))
    ) {}
    const Guest = Schema.Struct({ id: Schema.String, source: Schema.optional(Schema.String) }).pipe(
      Soap.element(urn, "GuestRef")
    )
    const Person = Schema.Union([Customer, Guest])

    it.effect("decodes and encodes members by element name", () =>
      Effect.gen(function*() {
        const Choice = Schema.Struct({ before: Schema.String, person: Person }).pipe(Soap.element(urn, "r"))
        const customer = yield* decodeXml(
          Choice,
          `<c:r xmlns:c="${urn}"><c:CustomerRef><c:id>W-1</c:id></c:CustomerRef><c:before>b</c:before></c:r>`
        )
        assert.instanceOf(customer.person, Customer)
        assert.deepStrictEqual({ ...customer.person }, { id: "W-1" })
        const guest = yield* decodeXml(
          Choice,
          `<c:r xmlns:c="${urn}"><c:before>b</c:before><c:GuestRef><c:id>A-1</c:id></c:GuestRef></c:r>`
        )
        assert.deepStrictEqual(guest, { before: "b", person: { id: "A-1" } })
        assert.strictEqual(
          yield* failure(decodeXml(
            Choice,
            `<c:r xmlns:c="${urn}"><c:before>b</c:before><c:GuestRef><c:id>A-1</c:id></c:GuestRef>` +
              `<c:CustomerRef><c:id>W-1</c:id></c:CustomerRef></c:r>`
          )),
          `Expected the element at most once\n  at ["CustomerRef"]`
        )

        const List = Schema.Struct({ people: Schema.Array(Person) }).pipe(Soap.element(urn, "r"))
        const value = {
          people: [new Customer({ id: "W-1" }), { id: "A-2", source: "web" }, new Customer({ id: "W-3" })]
        }
        const { decoded, xml } = yield* roundTrip(List, value, { prefixes: { c: urn } })
        assert.strictEqual(
          xml,
          `<c:r xmlns:c="${urn}"><c:CustomerRef><c:id>W-1</c:id></c:CustomerRef>` +
            `<c:GuestRef><c:id>A-2</c:id><c:source>web</c:source></c:GuestRef>` +
            `<c:CustomerRef><c:id>W-3</c:id></c:CustomerRef></c:r>`
        )
        assert.deepStrictEqual(decoded.people.map((person) => person instanceof Customer), [true, false, true])
        assert.deepStrictEqual(decoded.people.map((person) => person.id), ["W-1", "A-2", "W-3"])
      }))

    it.effect("reports failures inside members with their element names", () =>
      Effect.gen(function*() {
        const Choice = Schema.Struct({ person: Person }).pipe(Soap.element("", "r"))
        assert.strictEqual(
          yield* failure(decodeXml(Choice, `<r><CustomerRef/></r>`)),
          `Missing key\n  at ["CustomerRef"]["id"]`
        )
        assert.strictEqual(yield* failure(decodeXml(Choice, `<r></r>`)), `Missing key\n  at ["person"]`)
        // A namespace on the field is the default for its members
        const OtherNamespace = Schema.Struct({ person: Person.pipe(Soap.child({ namespace: "urn:x" })) }).pipe(
          Soap.element("", "r")
        )
        assert.strictEqual(
          yield* failure(
            decodeXml(OtherNamespace, `<r xmlns:x="urn:x"><x:CustomerRef><x:id/><x:id/></x:CustomerRef></r>`)
          ),
          `Expected the element at most once\n  at ["CustomerRef"]["id"]`
        )
        const List = Schema.Struct({ people: Schema.Array(Person) }).pipe(Soap.element("", "r"))
        assert.strictEqual(
          yield* failure(decodeXml(List, `<r><CustomerRef><id>1</id></CustomerRef><CustomerRef/></r>`)),
          `Missing key\n  at ["people"][1]["id"]`
        )
      }))

    it.effect("maps optional and nested unions", () =>
      Effect.gen(function*() {
        const A = Schema.Struct({ a: Schema.String }).pipe(Soap.child({ name: "A" }))
        const B = Schema.Struct({ b: Schema.String }).pipe(Soap.child({ name: "B" }))
        const C = Schema.Struct({ c: Schema.Number }).pipe(Soap.child({ name: "C" }))
        const Optional = Schema.Struct({ x: Schema.optional(Schema.Union([A, B])) }).pipe(Soap.element("", "r"))
        assert.deepStrictEqual(yield* decodeXml(Optional, "<r/>"), {})
        assert.deepStrictEqual(yield* decodeXml(Optional, "<r><B><b>1</b></B></r>"), { x: { b: "1" } })
        assert.strictEqual(yield* encodeXml(Optional, { x: { b: "2" } }), "<r><B><b>2</b></B></r>")

        const Nested = Schema.Struct({ x: Schema.Union([A, Schema.Union([B, C])]) }).pipe(Soap.element("", "r"))
        assert.deepStrictEqual(yield* decodeXml(Nested, "<r><C><c>3</c></C></r>"), { x: { c: 3 } })
        assert.strictEqual(yield* encodeXml(Nested, { x: { c: 4 } }), "<r><C><c>4</c></C></r>")
        assert.strictEqual(
          yield* failure(decodeXml(Nested, "<r><C><c>q</c></C></r>")),
          `Expected an xs:double\n  at ["C"]["c"]`
        )
      }))

    it("rejects fields whose elements overlap", () => {
      assert.throws(
        () => XmlSchema.decode(Schema.Struct({ person: Person, people: Schema.Array(Person) })),
        /two fields of root map to the element \{\}CustomerRef, at root.people/
      )
    })

    it.effect("decodes and encodes a union as a root", () =>
      Effect.gen(function*() {
        const Body = Schema.Union([
          Schema.Struct({ a: Schema.String }).pipe(Soap.element(urn, "A")),
          Schema.Struct({ b: Schema.Number }).pipe(Soap.element(urn, "B"))
        ])
        assert.deepStrictEqual(yield* decodeXml(Body, `<B xmlns="${urn}"><b>1</b></B>`), { b: 1 })
        assert.strictEqual(
          yield* failure(decodeXml(Body, `<C xmlns="${urn}"/>`)),
          `Expected one of the elements {${urn}}A, {${urn}}B, got {${urn}}C`
        )
        assert.strictEqual(yield* encodeXml(Body, { a: "x" }), `<ns1:A xmlns:ns1="${urn}"><ns1:a>x</ns1:a></ns1:A>`)
        assert.strictEqual(XmlSchema.elementName(Body), undefined)
        assert.throws(() => XmlSchema.decode(Body.pipe(Soap.element(urn, "Body"))), /name the members instead/)
      }))
  })

  describe("Any", () => {
    it.effect("collects the elements no other field reads and writes them back", () =>
      Effect.gen(function*() {
        const Detail = Schema.Struct({
          code: Schema.String,
          extra: Schema.Array(Xsd.Any),
          raw: Schema.optional(Xsd.Any.pipe(Soap.child({ name: "raw" })))
        }).pipe(Soap.element(orders, "Detail"))
        const xml =
          `<env:Envelope xmlns:env="urn:env" xmlns:o="${orders}" xmlns:x="urn:x" xmlns="urn:default"><env:Body>` +
          `<o:Detail><x:first x:a="1"><child/></x:first><o:code>E1</o:code><o:raw><o:keep/></o:raw>` +
          `<o:second>2</o:second></o:Detail></env:Body></env:Envelope>`
        const [element] = yield* Stream.make(xml).pipe(
          Stream.pipeThroughChannel(Xml.decodeString({ namespaces: "strict" })),
          Stream.pipeThroughChannel(Xml.elements(["{urn:env}Envelope", "{urn:env}Body", "*"])),
          Stream.runCollect
        )
        const detail = yield* XmlSchema.decode(Detail)(element)
        assert.strictEqual(detail.code, "E1")
        assert.deepStrictEqual(detail.extra.map((element) => element.name), ["x:first", "o:second"])
        assert.strictEqual(detail.raw?.localName, "raw")

        // Written inside a document that only declares `orders`, the raw elements declare what they use
        const written = yield* encodeXml(Detail, detail, { declared: { o: orders } })
        assert.strictEqual(
          written,
          `<o:Detail><o:code>E1</o:code><x:first xmlns="urn:default" xmlns:env="urn:env" xmlns:x="urn:x" x:a="1">` +
            `<child></child></x:first><o:second xmlns="urn:default" xmlns:env="urn:env" xmlns:x="urn:x">2</o:second>` +
            `<o:raw xmlns="urn:default" xmlns:env="urn:env" xmlns:x="urn:x"><o:keep></o:keep></o:raw></o:Detail>`
        )
        const reparsed = yield* parse(`<root xmlns:o="${orders}">${written}</root>`)
        const again = yield* XmlSchema.decode(Detail)(reparsed.children[0] as Xml.Element)
        assert.deepStrictEqual(again.extra.map((element) => [element.namespace, element.localName]), [
          ["urn:x", "first"],
          [orders, "second"]
        ])
      }))

    it.effect("writes an element named by the schema only under that name", () =>
      Effect.gen(function*() {
        const Detail = Schema.Struct({ raw: Xsd.Any.pipe(Soap.child({ name: "raw" })) }).pipe(
          Soap.element(orders, "Detail")
        )
        const other = yield* parse(`<o:other xmlns:o="${orders}"/>`)
        assert.strictEqual(
          yield* failure(encodeXml(Detail, { raw: other })),
          `Expected the element {${orders}}raw, got {${orders}}other`
        )
        const Named = Xsd.Any.pipe(Soap.element(orders, "raw"))
        assert.strictEqual(
          yield* failure(encodeXml(Named, other)),
          `Expected the element {${orders}}raw, got {${orders}}other`
        )
        const raw = yield* parse(`<o:raw xmlns:o="${orders}"><o:keep/></o:raw>`)
        const { decoded } = yield* roundTrip(Detail, { raw })
        assert.deepStrictEqual([decoded.raw.namespace, decoded.raw.localName], [orders, "raw"])
      }))

    it.effect("fails when a single Any field has more than one element", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({ any: Schema.optional(Xsd.Any) }).pipe(Soap.element("", "r"))
        assert.deepStrictEqual(yield* decodeXml(schema, "<r/>"), {})
        assert.strictEqual((yield* decodeXml(schema, "<r><a/></r>")).any?.name, "a")
        assert.strictEqual(
          yield* failure(decodeXml(schema, "<r><a/><b/></r>")),
          `Expected at most one other element\n  at ["b"]`
        )
      }))
  })

  describe("prefixes", () => {
    const schema = Schema.Struct({
      a: Schema.String,
      b: Schema.optional(Schema.NullOr(Schema.String)),
      local: Schema.optional(Schema.String.pipe(Soap.child({ namespace: "" })))
    }).pipe(Soap.element(orders, "Request"))

    it.effect("uses declared bindings and does not declare them again", () =>
      Effect.gen(function*() {
        const element = yield* XmlSchema.encode(schema, { declared: { o: orders, env: "urn:env" } })({ a: "1" })
        assert.deepStrictEqual({ ...element.attributes }, {})
        assert.strictEqual(element.name, "o:Request")
        assert.deepStrictEqual(Option.getOrUndefined(Xml.resolveQName(element, "env:x")), {
          namespace: "urn:env",
          localName: "x"
        })
        assert.strictEqual(
          yield* encodeXml(schema, { a: "1", b: null }, {
            declared: { soapenv: "urn:env", w: orders },
            prefixes: { o: orders }
          }),
          `<w:Request xmlns:xsi="${xsi}"><w:a>1</w:a><w:b xsi:nil="true"></w:b></w:Request>`
        )
        // Written elements have namespaces, so they decode without being written out
        const nil = yield* XmlSchema.encode(schema, { declared: { soapenv: "urn:env", w: orders } })({
          a: "1",
          b: null
        })
        assert.deepStrictEqual(yield* XmlSchema.decode(schema)(nil), { a: "1", b: null })
      }))

    it.effect("generates prefixes that do not clash", () =>
      Effect.gen(function*() {
        assert.strictEqual(
          yield* encodeXml(schema, { a: "1", b: null }, { declared: { ns1: "urn:env", xsi: "urn:not-xsi" } }),
          `<ns2:Request xmlns:ns2="${orders}" xmlns:ns3="${xsi}"><ns2:a>1</ns2:a><ns2:b ns3:nil="true"></ns2:b></ns2:Request>`
        )
        // A chosen prefix can shadow an unused declared one
        assert.strictEqual(
          yield* encodeXml(schema, { a: "1" }, { declared: { o: "urn:old" }, prefixes: { o: orders } }),
          `<o:Request xmlns:o="${orders}"><o:a>1</o:a></o:Request>`
        )
      }))

    it.effect("uses default namespaces", () =>
      Effect.gen(function*() {
        assert.strictEqual(
          yield* encodeXml(schema, { a: "1" }, { prefixes: { "": orders } }),
          `<Request xmlns="${orders}"><a>1</a></Request>`
        )
        // Elements in no namespace undeclare the default namespace, so the others need a prefix
        assert.strictEqual(
          yield* encodeXml(schema, { a: "1", local: "l" }, { declared: { "": orders }, prefixes: { "": orders } }),
          `<ns1:Request xmlns="" xmlns:ns1="${orders}"><ns1:a>1</ns1:a><local>l</local></ns1:Request>`
        )
        assert.strictEqual(
          yield* encodeXml(schema, { a: "1" }, { declared: { "": orders } }),
          `<Request><a>1</a></Request>`
        )
      }))

    it("rejects invalid prefixes", () => {
      assert.throws(() => XmlSchema.encode(schema, { prefixes: { xmlns: orders } }), /cannot be bound/)
      assert.throws(() => XmlSchema.encode(schema, { prefixes: { xml: orders } }), /cannot be bound/)
      assert.throws(() => XmlSchema.encode(schema, { prefixes: { "a:b": orders } }), /cannot be bound/)
      assert.throws(() => XmlSchema.encode(schema, { prefixes: { a: "" } }), /cannot be bound/)
    })
  })

  describe("unsupported schemas", () => {
    it("throws when the codec is made", () => {
      const root = (fields: Schema.Struct.Fields) => Schema.Struct(fields).pipe(Soap.element("", "r"))
      assert.throws(() => XmlSchema.decode(root({ a: Schema.Record(Schema.String, Schema.String) })), /records/)
      assert.throws(() => XmlSchema.decode(root({ a: Schema.Tuple([Schema.String, Schema.Number]) })), /tuples/)
      assert.throws(() => XmlSchema.decode(root({ a: Schema.Union([Schema.String, Schema.Struct({})]) })), /union/)
      assert.throws(() => XmlSchema.decode(root({ a: Schema.Unknown })), /Xsd.Any/)
      assert.throws(() => XmlSchema.decode(root({ a: Schema.Symbol })), /Symbol/)
      assert.throws(() => XmlSchema.decode(root({ a: Schema.Array(Schema.Array(Schema.String)) })), /arrays of arrays/)
      assert.throws(
        () => XmlSchema.decode(root({ a: Schema.Union([Schema.Struct({ x: Schema.String }), Schema.Struct({})]) })),
        /needs Soap.child\(\{ name \}\) or Soap.element/
      )
      assert.throws(
        () => XmlSchema.decode(root({ a: Schema.Struct({ b: Schema.String }).pipe(Soap.attribute()) })),
        /must be a single simple value, at r.a/
      )
      assert.throws(
        () => XmlSchema.encode(root({ a: Schema.NullOr(Schema.String).pipe(Soap.attribute()) })),
        /an attribute cannot be nullable, make it optional instead, at r.a/
      )
      assert.throws(
        () => XmlSchema.encode(root({ a: Schema.NullOr(Schema.String).pipe(Soap.text()) })),
        /a text field cannot be nullable/
      )
      assert.throws(
        () =>
          XmlSchema.encode(
            root({ a: Schema.Union([Schema.String, Schema.Number, Schema.Null]).pipe(Soap.attribute()) })
          ),
        /an attribute cannot be nullable/
      )
      assert.throws(
        () => XmlSchema.decode(root({ a: Schema.String.pipe(Soap.text()), b: Schema.String })),
        /mixes a text field with child elements/
      )
      assert.throws(() => XmlSchema.decode(root({ "not a name": Schema.String })), /rename it with Soap.child/)
      assert.throws(() => XmlSchema.decode(Schema.Array(Schema.String)), /cannot be an array/)
      assert.throws(
        () => XmlSchema.decode(root({ a: Schema.String, b: Schema.String.pipe(Soap.child({ name: "a" })) })),
        /two fields of r map to the element \{\}a/
      )
      // Errors behind Schema.suspend are found too
      const Lazy = root({ a: Schema.suspend(() => Schema.Record(Schema.String, Schema.String)) })
      assert.throws(() => XmlSchema.encode(Lazy), /records/)
    })
  })
})
