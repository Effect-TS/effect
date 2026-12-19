import type { Option } from "effect"
import { DateTime, Schema } from "effect"
import type { Xml } from "effect/encoding"
import { Xsd } from "effect/soap"
import { describe, expect, it } from "tstyche"

describe("Xsd", () => {
  it("value schemas", () => {
    expect<typeof Xsd.Date.Type>().type.toBeAssignableTo<Xsd.DateValue>()
    expect<Xsd.DateValue>().type.toBeAssignableTo<typeof Xsd.Date.Type>()
    expect<typeof Xsd.DateTime.Type>().type.toBeAssignableTo<Xsd.DateTimeValue>()
    expect<Xsd.TimeValue>().type.toBeAssignableTo<typeof Xsd.Time.Type>()
    expect<typeof Xsd.Decimal.Encoded>().type.toBe<string>()
    expect<typeof Xsd.Long.Type>().type.toBe<bigint>()
    expect<typeof Xsd.Int.Type>().type.toBe<number>()
    expect<typeof Xsd.Base64Binary.Type>().type.toBe<Uint8Array<ArrayBufferLike>>()
    expect<typeof Xsd.Any.Type>().type.toBe<Xml.Element>()

    // Construction checks the fields of dates
    const Shipment = Schema.Struct({ date: Xsd.Date })
    expect(Shipment.make).type.toBeCallableWith({ date: { year: 2026, month: 11, day: 11 } })
    expect(Shipment.make).type.not.toBeCallableWith({ date: "2026-11-11" })

    expect(Xsd.toDateTime({ year: 2026, month: 11, day: 11 })).type.toBe<Option.Option<DateTime.Zoned>>()
    expect(Xsd.fromDateTime(DateTime.nowUnsafe())).type.toBe<Xsd.DateTimeValue>()
    expect(Xsd.toDateTime).type.not.toBeCallableWith({ hour: 1, minute: 0, second: 0 })
  })
})
