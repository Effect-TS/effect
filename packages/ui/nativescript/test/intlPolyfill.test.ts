import {
  type DatePatternRequest,
  parseOffsetTimeZone,
  tokenizeDatePattern
} from "@effect/ui-nativescript/internal/intlMapping"
import {
  createIntlPolyfill,
  dateToLocaleWorks,
  installIntlPolyfillWith,
  type IntlBackend,
  intlDateTimeFormatWorks,
  intlNumberFormatWorks,
  type IntlPolyfillTarget,
  numberToLocaleWorks
} from "@effect/ui-nativescript/internal/intlPolyfill"
import * as DateTime from "effect/DateTime"
import { describe, expect, it } from "vitest"

const RealIntl = globalThis.Intl

const FAKE_LOCAL = "Fake/Local"
const FAKE_ZONES: Record<string, number> = { "Fake/Plus2": 120 }

const SKELETON_PATTERNS: Record<string, string> = {
  EEEMMMd: "EEE, MMM d",
  yMd: "M/d/y",
  jms: "h:mm:ss a",
  yMdjms: "M/d/y, h:mm:ss a",
  jmm: "h:mm a",
  MMM: "MMM",
  GyMdHmsSSSOOOO: "M/d/y G, HH:mm:ss.SSS OOOO"
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const pad = (n: number, width = 2) => String(n).padStart(width, "0")

/** en-US-only formatter for a handful of pattern letters, standing in for NSDateFormatter. */
function fakeFormatDate(pattern: string, epochMs: number, timeZone: string): string {
  const offsetMinutes = timeZone === FAKE_LOCAL
    ? -new Date(epochMs).getTimezoneOffset()
    : timeZone === "UTC"
    ? 0
    : (FAKE_ZONES[timeZone] ?? parseOffsetTimeZone(timeZone) ?? 0)
  const d = new Date(epochMs + offsetMinutes * 60_000)
  const hours = d.getUTCHours()
  const field = (letters: string): string => {
    switch (letters) {
      case "EEE":
        return WEEKDAYS[d.getUTCDay()]!
      case "MMM":
        return MONTHS[d.getUTCMonth()]!
      case "M":
        return String(d.getUTCMonth() + 1)
      case "d":
        return String(d.getUTCDate())
      case "y":
        return String(d.getUTCFullYear())
      case "G":
        return d.getUTCFullYear() > 0 ? "AD" : "BC"
      case "h":
        return String(hours % 12 || 12)
      case "HH":
        return pad(hours)
      case "mm":
        return pad(d.getUTCMinutes())
      case "ss":
        return pad(d.getUTCSeconds())
      case "SSS":
        return pad(d.getUTCMilliseconds(), 3)
      case "a":
        return hours < 12 ? "AM" : "PM"
      case "OOOO": {
        if (offsetMinutes === 0) return "GMT"
        const abs = Math.abs(offsetMinutes)
        return `GMT${offsetMinutes < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
      }
      default:
        throw new Error(`fake backend cannot format ${letters}`)
    }
  }
  return tokenizeDatePattern(pattern)
    .map((t) => (t.kind === "literal" ? t.value : field(t.pattern)))
    .join("")
}

function makeFakeBackend() {
  const calls: Array<string> = []
  const backend: IntlBackend = {
    defaultLocale: () => "en-US",
    defaultTimeZone: () => FAKE_LOCAL,
    canonicalTimeZone: (id) =>
      [FAKE_LOCAL, ...Object.keys(FAKE_ZONES)].find((z) => z.toLowerCase() === id.toLowerCase()),
    datePattern: (request: DatePatternRequest) => {
      calls.push("datePattern")
      if (request.kind === "style") return request.dateStyle === "medium" ? "MMM d, y" : "h:mm a"
      return SKELETON_PATTERNS[request.skeleton] ?? request.skeleton
    },
    formatDate: (pattern, epochMs, _locale, timeZone) => {
      calls.push("formatDate")
      return fakeFormatDate(pattern, epochMs, timeZone)
    },
    formatNumber: (value, options, locale) => {
      calls.push("formatNumber")
      return new RealIntl.NumberFormat(locale, { ...options, roundingMode: "halfExpand" } as Intl.NumberFormatOptions)
        .format(value)
    }
  }
  return { backend, calls }
}

/** A target shaped like the ICU-less V8: no Intl, toLocale* ignore their arguments. */
function makeBrokenTarget(): IntlPolyfillTarget {
  return {
    globalObject: {},
    datePrototype: {
      toLocaleDateString(this: Date) {
        return this.toString()
      }
    },
    numberPrototype: {
      toLocaleString(this: number) {
        return String(this)
      }
    }
  }
}

type DateMethod = (this: Date, locales?: string, options?: Intl.DateTimeFormatOptions) => string
const dateMethod = (target: IntlPolyfillTarget, name: string) =>
  (target.datePrototype as Record<string, DateMethod>)[name]!
const numberMethod = (target: IntlPolyfillTarget) =>
  (target.numberPrototype as Record<string, (this: number, l?: string, o?: Intl.NumberFormatOptions) => string>)[
    "toLocaleString"
  ]!
const intlOf = (target: IntlPolyfillTarget) => target.globalObject.Intl as typeof Intl

const repro = new Date(2026, 10, 28, 17, 16, 56)

describe("feature detection", () => {
  it("treats Node (ICU) as working and installs nothing", () => {
    const { backend, calls } = makeFakeBackend()
    const before = {
      dtf: Intl.DateTimeFormat,
      nf: Intl.NumberFormat,
      toLocaleDateString: Date.prototype.toLocaleDateString,
      toLocaleString: Number.prototype.toLocaleString
    }
    expect(installIntlPolyfillWith(backend)).toEqual({
      dateTimeFormat: false,
      numberFormat: false,
      dateToLocale: false,
      numberToLocale: false
    })
    expect(calls).toEqual([])
    expect(Intl.DateTimeFormat).toBe(before.dtf)
    expect(Intl.NumberFormat).toBe(before.nf)
    expect(Date.prototype.toLocaleDateString).toBe(before.toLocaleDateString)
    expect(Number.prototype.toLocaleString).toBe(before.toLocaleString)
  })

  it("flags an ICU-less runtime as broken", () => {
    const target = makeBrokenTarget()
    expect(intlDateTimeFormatWorks(target)).toBe(false)
    expect(intlNumberFormatWorks(target)).toBe(false)
    expect(dateToLocaleWorks(target)).toBe(false)
    expect(numberToLocaleWorks(target)).toBe(false)
  })

  it("flags a stub Intl whose formatters ignore options", () => {
    const target: IntlPolyfillTarget = {
      ...makeBrokenTarget(),
      globalObject: {
        Intl: {
          DateTimeFormat: class {
            format(d: Date) {
              return d.toString()
            }
          },
          NumberFormat: class {
            format(n: number) {
              return String(n)
            }
          }
        }
      }
    }
    expect(intlDateTimeFormatWorks(target)).toBe(false)
    expect(intlNumberFormatWorks(target)).toBe(false)
  })
})

describe("installIntlPolyfillWith on an ICU-less target", () => {
  it("installs every broken piece without force, then is idempotent", () => {
    const { backend } = makeFakeBackend()
    const target = makeBrokenTarget()
    expect(installIntlPolyfillWith(backend, { target })).toEqual({
      dateTimeFormat: true,
      numberFormat: true,
      dateToLocale: true,
      numberToLocale: true
    })
    const installed = dateMethod(target, "toLocaleDateString")
    expect(installIntlPolyfillWith(backend, { target })).toEqual({
      dateTimeFormat: false,
      numberFormat: false,
      dateToLocale: false,
      numberToLocale: false
    })
    expect(dateMethod(target, "toLocaleDateString")).toBe(installed)
    expect(Object.prototype.toString.call(intlOf(target))).toBe("[object Intl]")
  })

  it("formats the issue repro", () => {
    const { backend } = makeFakeBackend()
    const target = makeBrokenTarget()
    installIntlPolyfillWith(backend, { target })
    expect(
      dateMethod(target, "toLocaleDateString").call(repro, "en-US", {
        weekday: "short",
        month: "short",
        day: "numeric"
      })
    ).toBe("Sat, Nov 28")
    expect(numberMethod(target).call(12345.6, "en-US", { maximumFractionDigits: 1 })).toBe("12,345.6")
  })

  it("applies toLocale* defaults and handles invalid dates", () => {
    const { backend } = makeFakeBackend()
    const target = makeBrokenTarget()
    installIntlPolyfillWith(backend, { target })
    expect(dateMethod(target, "toLocaleDateString").call(repro)).toBe("11/28/2026")
    expect(dateMethod(target, "toLocaleTimeString").call(repro)).toBe("5:16:56 PM")
    expect(dateMethod(target, "toLocaleString").call(repro)).toBe("11/28/2026, 5:16:56 PM")
    expect(dateMethod(target, "toLocaleDateString").call(new Date(Number.NaN))).toBe("Invalid Date")
    expect(() => dateMethod(target, "toLocaleDateString").call({} as Date)).toThrow(TypeError)
    expect(numberMethod(target).call(1234567.891)).toBe("1,234,567.891")
  })
})

describe("polyfilled Intl.DateTimeFormat", () => {
  const { backend } = makeFakeBackend()
  const { DateTimeFormat } = createIntlPolyfill(backend)

  it("formats, splits into parts, and reports resolved options", () => {
    const format = new DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" })
    expect(format.format(repro)).toBe("Sat, Nov 28")
    expect([repro].map(format.format)).toEqual(["Sat, Nov 28"])
    expect(format.formatToParts(repro)).toEqual([
      { type: "weekday", value: "Sat" },
      { type: "literal", value: ", " },
      { type: "month", value: "Nov" },
      { type: "literal", value: " " },
      { type: "day", value: "28" }
    ])
    expect(format.resolvedOptions()).toMatchObject({
      locale: "en-US",
      timeZone: FAKE_LOCAL,
      weekday: "short",
      month: "short",
      day: "numeric"
    })
  })

  it("honors timeZone options and rejects unknown zones", () => {
    const utcNoon = Date.UTC(2026, 10, 28, 12, 0, 0)
    expect(new DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "utc" }).format(utcNoon)).toBe(
      "12:00 PM"
    )
    expect(new DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "+05:30" }).format(utcNoon))
      .toBe(
        "5:30 PM"
      )
    expect(new DateTimeFormat("en-US", { timeZone: "fake/plus2" }).resolvedOptions().timeZone).toBe("Fake/Plus2")
    expect(() => new DateTimeFormat("en-US", { timeZone: "Mars/Olympus" })).toThrow(RangeError)
  })

  it("supports styles, call-without-new, and supportedLocalesOf", () => {
    const callable = DateTimeFormat as unknown as (l: string, o: Intl.DateTimeFormatOptions) => Intl.DateTimeFormat
    const format = callable("en-US", { dateStyle: "medium" })
    expect(format).toBeInstanceOf(DateTimeFormat)
    expect(format.format(repro)).toBe("Nov 28, 2026")
    expect(DateTimeFormat.supportedLocalesOf(["EN-us", "fr"])).toEqual(["en-US", "fr"])
    expect(() => format.format(Number.NaN)).toThrow(RangeError)
  })
})

describe("polyfilled Intl.NumberFormat", () => {
  const { backend } = makeFakeBackend()
  const { NumberFormat } = createIntlPolyfill(backend)

  it("formats decimal, currency, and percent styles", () => {
    expect(new NumberFormat("en-US", { maximumFractionDigits: 1 }).format(12345.67)).toBe("12,345.7")
    expect(new NumberFormat("en-US", { style: "currency", currency: "USD" }).format(-1234.5)).toBe("-$1,234.50")
    expect(new NumberFormat("en-US", { style: "currency", currency: "EUR", currencyDisplay: "code" }).format(3)).toBe(
      "EUR 3.00"
    )
    expect(new NumberFormat("en-US", { style: "percent" }).format(0.256)).toBe("26%")
    expect(new NumberFormat("en-US", { minimumIntegerDigits: 2, useGrouping: false }).format(1234)).toBe("1234")
    expect(new NumberFormat("en-US", { minimumIntegerDigits: 2 }).format(5)).toBe("05")
  })

  it("matches ICU compact notation for common magnitudes", () => {
    const compact = new NumberFormat("en-US", { notation: "compact" })
    const icu = new RealIntl.NumberFormat("en-US", { notation: "compact" })
    for (const value of [0, 5, 12.34, 999, 1234, 12_345, 123_456, 999_999, 1_500_000, -2_340_000, 7.2e9, 3e12]) {
      expect(compact.format(value)).toBe(icu.format(value))
    }
    expect(new NumberFormat("en-US", { notation: "compact", compactDisplay: "long" }).format(2_000_000)).toBe(
      "2 million"
    )
  })

  it("applies signDisplay and non-finite values", () => {
    expect(new NumberFormat("en-US", { signDisplay: "exceptZero" }).format(5)).toBe("+5")
    expect(new NumberFormat("en-US", { signDisplay: "exceptZero" }).format(0)).toBe("0")
    expect(new NumberFormat("en-US", { signDisplay: "always" }).format(-5)).toBe("-5")
    expect(new NumberFormat("en-US", { signDisplay: "never" }).format(-5)).toBe("5")
    expect(new NumberFormat("en-US").format(Number.NaN)).toBe("NaN")
    expect(new NumberFormat("en-US").format(-Infinity)).toBe("-∞")
  })

  it("splits formatted numbers into parts", () => {
    expect(new NumberFormat("en-US", { style: "currency", currency: "USD" }).formatToParts(-1234.5)).toEqual(
      new RealIntl.NumberFormat("en-US", { style: "currency", currency: "USD" }).formatToParts(-1234.5)
    )
    expect(new NumberFormat("en-US", { notation: "compact" }).formatToParts(1234)).toEqual(
      new RealIntl.NumberFormat("en-US", { notation: "compact" }).formatToParts(1234)
    )
  })

  it("reports resolved options", () => {
    expect(new NumberFormat("en-us", { maximumFractionDigits: 1 }).resolvedOptions()).toMatchObject({
      locale: "en-US",
      style: "decimal",
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
      useGrouping: "auto"
    })
  })
})

describe("effect DateTime over the polyfilled Intl", () => {
  it("resolves named-zone offsets and formats through formatToParts", () => {
    const { backend, calls } = makeFakeBackend()
    const polyfill = createIntlPolyfill(backend)
    const intl = { DateTimeFormat: polyfill.DateTimeFormat, NumberFormat: polyfill.NumberFormat }
    const g = globalThis as { Intl: typeof Intl }
    g.Intl = intl as typeof Intl
    try {
      const zone = DateTime.zoneMakeNamedUnsafe("Fake/Plus2")
      const dt = DateTime.makeZonedUnsafe(Date.UTC(2026, 10, 28, 15, 16, 56), { timeZone: zone })
      expect(DateTime.formatIsoZoned(dt)).toBe("2026-11-28T17:16:56.000+02:00[Fake/Plus2]")
      expect(DateTime.format(dt, { locale: "en-US", weekday: "short", month: "short", day: "numeric" })).toBe(
        "Sat, Nov 28"
      )
      const adjusted = DateTime.makeZonedUnsafe(new Date(Date.UTC(2026, 10, 28, 17, 16, 56)), {
        timeZone: zone,
        adjustForTimeZone: true
      })
      expect(DateTime.toEpochMillis(adjusted)).toBe(Date.UTC(2026, 10, 28, 15, 16, 56))
      expect(calls).toContain("formatDate")
    } finally {
      g.Intl = RealIntl
    }
  })
})
