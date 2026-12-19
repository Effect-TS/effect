import {
  canonicalizeLocaleList,
  canonicalizeLocaleTag,
  currencyDigits,
  datePatternRequest,
  dateTimeSkeleton,
  fieldsOnlyPattern,
  parseOffsetTimeZone,
  PART_SEPARATOR,
  planCompact,
  platformLocaleToTag,
  resolveDateTimeRequest,
  resolveNumberFormat,
  resolveTimeZoneId,
  tagToAppleLocaleIdentifier,
  tokenizeDatePattern
} from "@effect/ui-nativescript/internal/intlMapping"
import { describe, expect, it } from "vitest"

const skeletonFor = (
  options: Intl.DateTimeFormatOptions,
  required?: "date" | "time" | "any",
  defaults?: "date" | "time" | "all"
) => {
  const request = resolveDateTimeRequest(options, required, defaults)
  return dateTimeSkeleton(request.fields, request.hourCycle)
}

describe("DateTimeFormat options -> skeleton", () => {
  it("maps the weekday/month/day repro options", () => {
    expect(skeletonFor({ weekday: "short", month: "short", day: "numeric" })).toBe("EEEMMMd")
  })

  it("maps text and numeric widths", () => {
    expect(skeletonFor({ weekday: "long", month: "long", year: "numeric", day: "2-digit" })).toBe("EEEEyMMMMdd")
    expect(skeletonFor({ month: "narrow" })).toBe("MMMMM")
    expect(skeletonFor({ month: "2-digit", year: "2-digit" })).toBe("yyMM")
    expect(skeletonFor({ era: "short", year: "numeric" })).toBe("Gy")
  })

  it("uses the locale hour cycle unless hour12/hourCycle is given", () => {
    expect(skeletonFor({ hour: "numeric", minute: "2-digit" })).toBe("jmm")
    expect(skeletonFor({ hour: "numeric", minute: "numeric", hour12: false })).toBe("Hm")
    expect(skeletonFor({ hour: "numeric", hour12: true })).toBe("h")
    expect(skeletonFor({ hour: "2-digit", hourCycle: "h11" })).toBe("KK")
    expect(skeletonFor({ hour: "numeric", hourCycle: "h24", hour12: false })).toBe("H")
  })

  it("maps seconds, fractional seconds, and zone names", () => {
    expect(skeletonFor({ second: "2-digit", fractionalSecondDigits: 3 })).toBe("ssSSS")
    expect(skeletonFor({ hour: "numeric", timeZoneName: "longOffset" })).toBe("jOOOO")
    expect(skeletonFor({ hour: "numeric", timeZoneName: "short" })).toBe("jz")
    expect(skeletonFor({ hour: "numeric", timeZoneName: "longGeneric" })).toBe("jvvvv")
  })

  it("builds effect's zone-offset skeleton", () => {
    expect(
      skeletonFor({
        day: "numeric",
        month: "numeric",
        year: "numeric",
        era: "short",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
        timeZoneName: "longOffset",
        fractionalSecondDigits: 3,
        hourCycle: "h23"
      })
    ).toBe("GyMdHmsSSSOOOO")
  })

  it("applies ToDateTimeOptions defaults per entry point", () => {
    expect(skeletonFor({})).toBe("yMd")
    expect(skeletonFor({}, "date", "date")).toBe("yMd")
    expect(skeletonFor({}, "time", "time")).toBe("jms")
    expect(skeletonFor({}, "any", "all")).toBe("yMdjms")
    expect(skeletonFor({ hour: "numeric" }, "date", "date")).toBe("yMdj")
    expect(skeletonFor({ month: "short" }, "time", "time")).toBe("MMMjms")
    expect(skeletonFor({ timeZoneName: "short" })).toBe("yMdz")
  })

  it("passes date/time styles through instead of a skeleton", () => {
    expect(datePatternRequest(resolveDateTimeRequest({ dateStyle: "medium" }))).toEqual({
      kind: "style",
      dateStyle: "medium"
    })
    expect(datePatternRequest(resolveDateTimeRequest({ month: "short" }))).toEqual({
      kind: "skeleton",
      skeleton: "MMM"
    })
  })

  it("rejects invalid combinations and values", () => {
    expect(() => resolveDateTimeRequest({ dateStyle: "short", month: "short" })).toThrow(TypeError)
    expect(() => resolveDateTimeRequest({ timeStyle: "short" }, "date", "date")).toThrow(TypeError)
    expect(() => resolveDateTimeRequest({ month: "tiny" } as never)).toThrow(RangeError)
    expect(() => resolveDateTimeRequest(null)).toThrow(TypeError)
  })

  it("keeps the requested time zone for later resolution", () => {
    expect(resolveDateTimeRequest({ timeZone: "Asia/Tokyo" }).timeZone).toBe("Asia/Tokyo")
  })
})

describe("date pattern tokenizer", () => {
  it("splits fields and literals, honoring quotes", () => {
    expect(tokenizeDatePattern("EEE, MMM d 'at' h:mm a")).toEqual([
      { kind: "field", pattern: "EEE", type: "weekday" },
      { kind: "literal", value: ", " },
      { kind: "field", pattern: "MMM", type: "month" },
      { kind: "literal", value: " " },
      { kind: "field", pattern: "d", type: "day" },
      { kind: "literal", value: " at " },
      { kind: "field", pattern: "h", type: "hour" },
      { kind: "literal", value: ":" },
      { kind: "field", pattern: "mm", type: "minute" },
      { kind: "literal", value: " " },
      { kind: "field", pattern: "a", type: "dayPeriod" }
    ])
  })

  it("unescapes doubled quotes inside and outside quoted text", () => {
    expect(tokenizeDatePattern("h 'o''clock' ''")).toEqual([
      { kind: "field", pattern: "h", type: "hour" },
      { kind: "literal", value: " o'clock '" }
    ])
  })

  it("maps zone and fractional letters to Intl part types", () => {
    expect(tokenizeDatePattern("ss.SSS OOOO").map((t) => (t.kind === "field" ? t.type : t.value))).toEqual([
      "second",
      ".",
      "fractionalSecond",
      " ",
      "timeZoneName"
    ])
  })

  it("joins only fields with a quoted separator", () => {
    const tokens = tokenizeDatePattern("EEE, MMM d")
    expect(fieldsOnlyPattern(tokens)).toBe(`EEE'${PART_SEPARATOR}'MMM'${PART_SEPARATOR}'d`)
  })
})

describe("locales", () => {
  it("canonicalizes casing and separators", () => {
    expect(canonicalizeLocaleTag("EN_us")).toBe("en-US")
    expect(canonicalizeLocaleTag("zh-hant-tw")).toBe("zh-Hant-TW")
    expect(canonicalizeLocaleTag("es-419")).toBe("es-419")
    expect(canonicalizeLocaleTag("en-US-u-HC-h23")).toBe("en-US-u-hc-h23")
    expect(() => canonicalizeLocaleTag("not a locale")).toThrow(RangeError)
  })

  it("de-duplicates locale lists", () => {
    expect(canonicalizeLocaleList(["en-us", "EN-US", "fr"])).toEqual(["en-US", "fr"])
    expect(canonicalizeLocaleList(undefined)).toEqual([])
  })

  it("converts between platform identifiers and BCP 47 tags", () => {
    expect(platformLocaleToTag("en_US@rg=gbzzzz")).toBe("en-US")
    expect(platformLocaleToTag("zh-Hans_CN")).toBe("zh-Hans-CN")
    expect(tagToAppleLocaleIdentifier("zh-Hans-CN-u-nu-latn")).toBe("zh_Hans_CN")
  })
})

describe("time zones", () => {
  it("parses offset zones", () => {
    expect(parseOffsetTimeZone("+05:30")).toBe(330)
    expect(parseOffsetTimeZone("-0800")).toBe(-480)
    expect(parseOffsetTimeZone("America/New_York")).toBeUndefined()
  })

  it("resolves UTC aliases and offsets locally and delegates named zones", () => {
    const known = (id: string) => (id === "Asia/Tokyo" ? id : undefined)
    expect(resolveTimeZoneId("utc", known)).toBe("UTC")
    expect(resolveTimeZoneId("Etc/GMT", known)).toBe("UTC")
    expect(resolveTimeZoneId("+0530", known)).toBe("+05:30")
    expect(resolveTimeZoneId("Asia/Tokyo", known)).toBe("Asia/Tokyo")
    expect(() => resolveTimeZoneId("Mars/Olympus", known)).toThrow(RangeError)
  })
})

describe("NumberFormat options -> native config", () => {
  it("resolves decimal fraction digits per ECMA-402 defaults", () => {
    expect(resolveNumberFormat({}, "en-US")).toMatchObject({ minimumFractionDigits: 0, maximumFractionDigits: 3 })
    expect(resolveNumberFormat({ maximumFractionDigits: 1 }, "en-US")).toMatchObject({
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
      useGrouping: true
    })
    expect(resolveNumberFormat({ minimumFractionDigits: 5 }, "en-US")).toMatchObject({
      minimumFractionDigits: 5,
      maximumFractionDigits: 5
    })
    expect(() => resolveNumberFormat({ minimumFractionDigits: 3, maximumFractionDigits: 1 }, "en-US")).toThrow(
      RangeError
    )
  })

  it("resolves currency and percent defaults", () => {
    expect(resolveNumberFormat({ style: "currency", currency: "usd" }, "en-US")).toMatchObject({
      currency: "USD",
      currencyDisplay: "symbol",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
    expect(resolveNumberFormat({ style: "currency", currency: "JPY" }, "ja-JP")).toMatchObject({
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    })
    expect(resolveNumberFormat({ style: "percent" }, "en-US")).toMatchObject({
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    })
    expect(() => resolveNumberFormat({ style: "currency" }, "en-US")).toThrow(TypeError)
    expect(currencyDigits("kwd")).toBe(3)
  })

  it("prefers significant digits when given", () => {
    const resolved = resolveNumberFormat({ maximumSignificantDigits: 3 }, "en-US")
    expect(resolved).toMatchObject({ minimumSignificantDigits: 1, maximumSignificantDigits: 3 })
    expect(resolved.minimumFractionDigits).toBeUndefined()
  })

  it("reads useGrouping, notation, and signDisplay", () => {
    expect(resolveNumberFormat({ useGrouping: false }, "en-US").useGrouping).toBe(false)
    expect(resolveNumberFormat({ notation: "compact" }, "en-US")).toMatchObject({
      notation: "compact",
      compactDisplay: "short",
      compactRounding: true
    })
    expect(resolveNumberFormat({ signDisplay: "exceptZero" }, "en-US").signDisplay).toBe("exceptZero")
  })
})

describe("compact notation plan", () => {
  const compact = resolveNumberFormat({ notation: "compact" }, "en-US")

  it("keeps 2 significant digits below 10 and integers above", () => {
    expect(planCompact(1234, compact)).toMatchObject({
      scaled: 1.234,
      suffix: "K",
      options: { maximumSignificantDigits: 2 }
    })
    expect(planCompact(12345, compact)).toMatchObject({
      scaled: 12.345,
      suffix: "K",
      options: { maximumFractionDigits: 0 }
    })
    expect(planCompact(1_500_000, compact)).toMatchObject({ scaled: 1.5, suffix: "M" })
    expect(planCompact(999, compact)).toMatchObject({ scaled: 999, suffix: "" })
  })

  it("carries into the next suffix when rounding reaches 1000", () => {
    expect(planCompact(999_999, compact).suffix).toBe("M")
  })

  it("keeps the sign and supports long display", () => {
    const long = resolveNumberFormat({ notation: "compact", compactDisplay: "long" }, "en-US")
    expect(planCompact(-2_000_000, long)).toMatchObject({ scaled: -2, suffix: " million" })
  })
})
