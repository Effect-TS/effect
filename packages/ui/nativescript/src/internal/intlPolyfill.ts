/**
 * `Intl.DateTimeFormat` / `Intl.NumberFormat` and `Date#toLocale*String` /
 * `Number#toLocaleString` implemented over an injected native formatting
 * backend, for JS engines built without ICU.
 *
 * Platform-free: the backend is the only thing that touches native APIs.
 */
import {
  canonicalizeLocaleList,
  type DatePatternRequest,
  datePatternRequest,
  type DatePatternToken,
  type DateTimeDefaults,
  type DateTimeRequired,
  fieldsOnlyPattern,
  type NativeNumberOptions,
  nativeNumberOptions,
  PART_SEPARATOR,
  planCompact,
  resolveDateTimeRequest,
  type ResolvedDateTimeRequest,
  type ResolvedNumberFormat,
  resolveLocale,
  resolveNumberFormat,
  resolveTimeZoneId,
  tokenizeDatePattern
} from "./intlMapping.ts"

export interface IntlBackend {
  /** BCP 47 tag of the user's formatting locale. */
  readonly defaultLocale: () => string
  /** IANA id of the device time zone. */
  readonly defaultTimeZone: () => string
  /** Canonical IANA id for `id`, or `undefined` when the platform doesn't know it. */
  readonly canonicalTimeZone: (id: string) => string | undefined
  /** Localized UTS #35 pattern for a skeleton or date/time styles. */
  readonly datePattern: (request: DatePatternRequest, locale: string) => string
  /** `timeZone` is an IANA id, `UTC`, or an offset like `+05:30`. */
  readonly formatDate: (pattern: string, epochMs: number, locale: string, timeZone: string) => string
  /** Finite `value` only; sign display and compact suffixes are handled by the caller. */
  readonly formatNumber: (value: number, options: NativeNumberOptions, locale: string) => string
}

type Locales = string | ReadonlyArray<string> | undefined

/** Marks polyfilled functions so detection treats them as working and reinstalls are skipped. */
const INTL_POLYFILL_MARK: unique symbol = Symbol.for("@effect/ui-nativescript/intl-polyfill")

function mark<T extends object>(value: T): T {
  Object.defineProperty(value, INTL_POLYFILL_MARK, { value: true })
  return value
}

function isMarked(value: unknown): boolean {
  return (
    (typeof value === "function" || (typeof value === "object" && value !== null)) &&
    (value as Record<symbol, unknown>)[INTL_POLYFILL_MARK] === true
  )
}

function toEpochMs(date: unknown): number {
  const value = date === undefined ? Date.now() : Number(date)
  if (!Number.isFinite(value)) throw new RangeError("Invalid time value")
  return Math.trunc(value)
}

// ---------------------------------------------------------------------------
// DateTimeFormat
// ---------------------------------------------------------------------------

interface DateTimeFormatState {
  readonly backend: IntlBackend
  readonly locale: string
  readonly timeZone: string
  readonly request: ResolvedDateTimeRequest
  readonly pattern: string
  tokens?: Array<DatePatternToken>
  boundFormat?: (date?: Date | number) => string
}

const dateStates = new WeakMap<object, DateTimeFormatState>()

function dateState(self: unknown): DateTimeFormatState {
  const state = dateStates.get(self as object)
  if (!state) throw new TypeError("Method called on incompatible receiver")
  return state
}

function hourCycleOf(pattern: string): "h11" | "h12" | "h23" | "h24" | undefined {
  const letter = tokenizeDatePattern(pattern).find((t) => t.kind === "field" && t.type === "hour")
  if (letter?.kind !== "field") return undefined
  return ({ K: "h11", h: "h12", H: "h23", k: "h24" } as const)[letter.pattern[0] as "K" | "h" | "H" | "k"]
}

function createDateTimeFormatClass(backend: IntlBackend) {
  class DateTimeFormatImpl {
    constructor(locales?: Locales, options?: unknown, required?: DateTimeRequired, defaults?: DateTimeDefaults) {
      const locale = resolveLocale(locales, backend.defaultLocale())
      const request = resolveDateTimeRequest(options, required, defaults)
      const timeZone = request.timeZone === undefined
        ? backend.defaultTimeZone()
        : resolveTimeZoneId(request.timeZone, backend.canonicalTimeZone)
      const pattern = backend.datePattern(datePatternRequest(request), locale)
      dateStates.set(this, { backend, locale, timeZone, request, pattern })
    }

    get format(): (date?: Date | number) => string {
      const state = dateState(this)
      state.boundFormat ??= (date?: Date | number) =>
        state.backend.formatDate(state.pattern, toEpochMs(date), state.locale, state.timeZone)
      return state.boundFormat
    }

    formatToParts(date?: Date | number): Array<Intl.DateTimeFormatPart> {
      const state = dateState(this)
      const epochMs = toEpochMs(date)
      const tokens = (state.tokens ??= tokenizeDatePattern(state.pattern))
      const fields = tokens.filter((t) => t.kind === "field")
      let values = state.backend
        .formatDate(fieldsOnlyPattern(tokens), epochMs, state.locale, state.timeZone)
        .split(PART_SEPARATOR)
      if (values.length !== fields.length) {
        values = fields.map((f) => state.backend.formatDate(f.pattern, epochMs, state.locale, state.timeZone))
      }
      let index = 0
      return tokens.map((t) =>
        t.kind === "literal"
          ? { type: "literal", value: t.value }
          : { type: t.type, value: values[index++] ?? "" }
      )
    }

    resolvedOptions(): Intl.ResolvedDateTimeFormatOptions {
      const state = dateState(this)
      const { fields, dateStyle, timeStyle } = state.request
      const hourCycle = fields.hour !== undefined || timeStyle !== undefined ? hourCycleOf(state.pattern) : undefined
      return {
        locale: state.locale,
        calendar: "gregory",
        numberingSystem: "latn",
        timeZone: state.timeZone,
        ...(hourCycle !== undefined ? { hourCycle, hour12: hourCycle === "h11" || hourCycle === "h12" } : {}),
        ...fields,
        ...(dateStyle !== undefined ? { dateStyle } : {}),
        ...(timeStyle !== undefined ? { timeStyle } : {})
      } as Intl.ResolvedDateTimeFormatOptions
    }

    get [Symbol.toStringTag]() {
      return "Intl.DateTimeFormat"
    }
  }

  function DateTimeFormat(locales?: Locales, options?: unknown): Intl.DateTimeFormat {
    return new DateTimeFormatImpl(locales, options) as unknown as Intl.DateTimeFormat
  }
  DateTimeFormat.prototype = DateTimeFormatImpl.prototype
  Object.defineProperty(DateTimeFormatImpl.prototype, "constructor", {
    value: DateTimeFormat,
    writable: true,
    configurable: true
  })
  DateTimeFormat.supportedLocalesOf = (locales?: Locales): Array<string> => canonicalizeLocaleList(locales)

  const create = (locales: Locales, options: unknown, required: DateTimeRequired, defaults: DateTimeDefaults) =>
    new DateTimeFormatImpl(locales, options, required, defaults) as unknown as Intl.DateTimeFormat

  return {
    DateTimeFormat: mark(DateTimeFormat) as unknown as typeof Intl.DateTimeFormat,
    create
  }
}

// ---------------------------------------------------------------------------
// NumberFormat
// ---------------------------------------------------------------------------

interface NumberFormatState {
  readonly backend: IntlBackend
  readonly resolved: ResolvedNumberFormat
  readonly native: NativeNumberOptions
  boundFormat?: (value: number | bigint | string) => string
}

const numberStates = new WeakMap<object, NumberFormatState>()
const separatorCache = new WeakMap<IntlBackend, Map<string, { group: string; decimal: string }>>()

function numberState(self: unknown): NumberFormatState {
  const state = numberStates.get(self as object)
  if (!state) throw new TypeError("Method called on incompatible receiver")
  return state
}

function formatNumberWith(state: NumberFormatState, input: unknown): string {
  const value = Number(input)
  const { backend, resolved } = state
  if (Number.isNaN(value)) return "NaN"
  const negative = value < 0 || Object.is(value, -0)
  const isZero = value === 0
  let signedValue = value
  let prefix = ""
  switch (resolved.signDisplay) {
    case "never":
      signedValue = Math.abs(value)
      break
    case "always":
      if (!negative) prefix = "+"
      break
    case "exceptZero":
      if (isZero) signedValue = 0
      else if (!negative) prefix = "+"
      break
    case "negative":
      if (isZero) signedValue = 0
      break
  }
  if (!Number.isFinite(signedValue)) return `${prefix}${signedValue < 0 ? "-" : ""}∞`
  if (resolved.notation === "compact") {
    const plan = planCompact(signedValue, resolved)
    return prefix + backend.formatNumber(plan.scaled, plan.options, resolved.locale) + plan.suffix
  }
  return prefix + backend.formatNumber(signedValue, state.native, resolved.locale)
}

function separatorsFor(state: NumberFormatState): { group: string; decimal: string } {
  const locale = state.resolved.locale
  let byLocale = separatorCache.get(state.backend)
  if (!byLocale) separatorCache.set(state.backend, byLocale = new Map())
  let cached = byLocale.get(locale)
  if (!cached) {
    const sample = state.backend.formatNumber(
      1234567.5,
      {
        style: "decimal",
        minimumIntegerDigits: 1,
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
        useGrouping: true
      },
      locale
    )
    const nonDigits = sample.replace(/\d/g, "")
    cached = {
      group: nonDigits.length > 1 ? nonDigits[0]! : "",
      decimal: nonDigits[nonDigits.length - 1] ?? "."
    }
    byLocale.set(locale, cached)
  }
  return cached
}

function numberToParts(state: NumberFormatState, formatted: string): Array<Intl.NumberFormatPart> {
  const parts: Array<Intl.NumberFormatPart> = []
  const { group, decimal } = separatorsFor(state)
  const push = (type: Intl.NumberFormatPartTypes, value: string) => {
    const last = parts[parts.length - 1]
    if (last && last.type === type && type !== "integer" && type !== "group") last.value += value
    else parts.push({ type, value })
  }
  if (formatted === "NaN") return [{ type: "nan", value: "NaN" }]
  let seenDecimal = false
  let i = 0
  while (i < formatted.length) {
    const ch = formatted[i]!
    if (/\d/.test(ch)) {
      let end = i + 1
      while (end < formatted.length && /\d/.test(formatted[end]!)) end += 1
      parts.push({ type: seenDecimal ? "fraction" : "integer", value: formatted.slice(i, end) })
      i = end
      continue
    }
    const prevDigit = i > 0 && /\d/.test(formatted[i - 1]!)
    const nextDigit = i + 1 < formatted.length && /\d/.test(formatted[i + 1]!)
    if (ch === decimal && nextDigit && !seenDecimal) {
      seenDecimal = true
      parts.push({ type: "decimal", value: ch })
    } else if (ch === group && prevDigit && nextDigit && !seenDecimal) {
      parts.push({ type: "group", value: ch })
    } else if (ch === "-" || ch === "−") {
      push("minusSign", ch)
    } else if (ch === "+") {
      push("plusSign", ch)
    } else if (ch === "%" || ch === "٪") {
      push("percentSign", ch)
    } else if (ch === "∞") {
      push("infinity", ch)
    } else if (/\s/.test(ch)) {
      push("literal", ch)
    } else {
      const afterNumber = parts.some((p) => p.type === "integer")
      const type: Intl.NumberFormatPartTypes = afterNumber && state.resolved.notation === "compact"
        ? "compact"
        : state.resolved.style === "currency"
        ? "currency"
        : "literal"
      push(type, ch)
    }
    i += 1
  }
  return parts
}

function createNumberFormatClass(backend: IntlBackend) {
  class NumberFormatImpl {
    constructor(locales?: Locales, options?: unknown) {
      const locale = resolveLocale(locales, backend.defaultLocale())
      const resolved = resolveNumberFormat(options, locale)
      numberStates.set(this, { backend, resolved, native: nativeNumberOptions(resolved) })
    }

    get format(): (value: number | bigint | string) => string {
      const state = numberState(this)
      state.boundFormat ??= (value: number | bigint | string) => formatNumberWith(state, value)
      return state.boundFormat
    }

    formatToParts(value: number | bigint | string): Array<Intl.NumberFormatPart> {
      const state = numberState(this)
      return numberToParts(state, formatNumberWith(state, value))
    }

    resolvedOptions(): Intl.ResolvedNumberFormatOptions {
      const { compactRounding: _compactRounding, useGrouping, ...rest } = numberState(this).resolved
      return {
        ...rest,
        numberingSystem: "latn",
        useGrouping: useGrouping ? "auto" : false,
        roundingMode: "halfExpand"
      } as unknown as Intl.ResolvedNumberFormatOptions
    }

    get [Symbol.toStringTag]() {
      return "Intl.NumberFormat"
    }
  }

  function NumberFormat(locales?: Locales, options?: unknown): Intl.NumberFormat {
    return new NumberFormatImpl(locales, options) as unknown as Intl.NumberFormat
  }
  NumberFormat.prototype = NumberFormatImpl.prototype
  Object.defineProperty(NumberFormatImpl.prototype, "constructor", {
    value: NumberFormat,
    writable: true,
    configurable: true
  })
  NumberFormat.supportedLocalesOf = (locales?: Locales): Array<string> => canonicalizeLocaleList(locales)

  return mark(NumberFormat) as unknown as typeof Intl.NumberFormat
}

export interface IntlPolyfill {
  readonly DateTimeFormat: typeof Intl.DateTimeFormat
  readonly NumberFormat: typeof Intl.NumberFormat
  readonly toLocaleDateString: (this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions) => string
  readonly toLocaleTimeString: (this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions) => string
  readonly dateToLocaleString: (this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions) => string
  readonly numberToLocaleString: (this: number, locales?: Locales, options?: Intl.NumberFormatOptions) => string
}

/** Builds the polyfilled constructors and prototype methods over `backend` without installing anything. */
export function createIntlPolyfill(backend: IntlBackend): IntlPolyfill {
  const dates = createDateTimeFormatClass(backend)
  const NumberFormat = createNumberFormatClass(backend)
  const getTime = Date.prototype.getTime
  const numberValueOf = Number.prototype.valueOf

  const dateMethod = (required: DateTimeRequired, defaults: DateTimeDefaults) =>
    mark(function(this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions): string {
      const time = getTime.call(this)
      if (Number.isNaN(time)) return "Invalid Date"
      return dates.create(locales, options, required, defaults).format(time)
    })

  return {
    DateTimeFormat: dates.DateTimeFormat,
    NumberFormat,
    toLocaleDateString: dateMethod("date", "date"),
    toLocaleTimeString: dateMethod("time", "time"),
    dateToLocaleString: dateMethod("any", "all"),
    numberToLocaleString: mark(function(
      this: number,
      locales?: Locales,
      options?: Intl.NumberFormatOptions
    ): string {
      return new NumberFormat(locales, options).format(numberValueOf.call(this))
    })
  }
}

// ---------------------------------------------------------------------------
// Detection + install
// ---------------------------------------------------------------------------

export interface IntlPolyfillTarget {
  readonly globalObject: { Intl?: unknown }
  readonly datePrototype: object
  readonly numberPrototype: object
}

export interface IntlPolyfillReport {
  readonly dateTimeFormat: boolean
  readonly numberFormat: boolean
  readonly dateToLocale: boolean
  readonly numberToLocale: boolean
}

const defaultTarget = (): IntlPolyfillTarget => ({
  globalObject: globalThis as { Intl?: unknown },
  datePrototype: Date.prototype,
  numberPrototype: Number.prototype
})

// Local-time constructor keeps the probe's month stable in every device time zone.
const probeDate = () => new Date(2026, 0, 15, 12, 0, 0)

function attempt(check: () => boolean): boolean {
  try {
    return check()
  } catch {
    return false
  }
}

type AnyFn = (...args: Array<unknown>) => unknown

function intlOf(target: IntlPolyfillTarget): Record<string, unknown> | undefined {
  const intl = target.globalObject.Intl
  return typeof intl === "object" && intl !== null ? (intl as Record<string, unknown>) : undefined
}

export function intlDateTimeFormatWorks(target: IntlPolyfillTarget = defaultTarget()): boolean {
  const ctor = intlOf(target)?.["DateTimeFormat"]
  if (typeof ctor !== "function") return false
  if (isMarked(ctor)) return true
  return attempt(() => {
    const format = new (ctor as typeof Intl.DateTimeFormat)("en-US", { month: "short" })
    return format.format(probeDate()) === "Jan" && typeof format.formatToParts === "function"
  })
}

export function intlNumberFormatWorks(target: IntlPolyfillTarget = defaultTarget()): boolean {
  const ctor = intlOf(target)?.["NumberFormat"]
  if (typeof ctor !== "function") return false
  if (isMarked(ctor)) return true
  return attempt(
    () => new (ctor as typeof Intl.NumberFormat)("en-US", { maximumFractionDigits: 1 }).format(1234.56) === "1,234.6"
  )
}

export function dateToLocaleWorks(target: IntlPolyfillTarget = defaultTarget()): boolean {
  const method = (target.datePrototype as Record<string, unknown>)["toLocaleDateString"]
  if (typeof method !== "function") return false
  if (isMarked(method)) return true
  return attempt(() => (method as AnyFn).call(probeDate(), "en-US", { month: "short" }) === "Jan")
}

export function numberToLocaleWorks(target: IntlPolyfillTarget = defaultTarget()): boolean {
  const method = (target.numberPrototype as Record<string, unknown>)["toLocaleString"]
  if (typeof method !== "function") return false
  if (isMarked(method)) return true
  return attempt(() => (method as AnyFn).call(1234.5, "en-US") === "1,234.5")
}

function defineMethod(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, writable: true, enumerable: false, configurable: true })
}

function installIntlMember(target: IntlPolyfillTarget, name: string, value: unknown): void {
  let intl = intlOf(target)
  if (!intl) {
    intl = {}
    Object.defineProperty(intl, Symbol.toStringTag, { value: "Intl", configurable: true })
    defineMethod(intl, "getCanonicalLocales", (locales?: Locales) => canonicalizeLocaleList(locales))
    defineMethod(target.globalObject, "Intl", intl)
  }
  defineMethod(intl, name, value)
}

/**
 * Installs each polyfill piece whose built-in counterpart fails its probe
 * (or every piece with `force`). A working ICU-backed `Intl` is left untouched.
 */
export function installIntlPolyfillWith(
  backend: IntlBackend,
  options: { readonly target?: IntlPolyfillTarget; readonly force?: boolean } = {}
): IntlPolyfillReport {
  const target = options.target ?? defaultTarget()
  const force = options.force === true
  const report = {
    dateTimeFormat: force || !intlDateTimeFormatWorks(target),
    numberFormat: force || !intlNumberFormatWorks(target),
    dateToLocale: force || !dateToLocaleWorks(target),
    numberToLocale: force || !numberToLocaleWorks(target)
  }
  if (!report.dateTimeFormat && !report.numberFormat && !report.dateToLocale && !report.numberToLocale) {
    return report
  }
  const polyfill = createIntlPolyfill(backend)
  if (report.dateTimeFormat) installIntlMember(target, "DateTimeFormat", polyfill.DateTimeFormat)
  if (report.numberFormat) installIntlMember(target, "NumberFormat", polyfill.NumberFormat)
  if (report.dateToLocale) {
    defineMethod(target.datePrototype, "toLocaleDateString", polyfill.toLocaleDateString)
    defineMethod(target.datePrototype, "toLocaleTimeString", polyfill.toLocaleTimeString)
    defineMethod(target.datePrototype, "toLocaleString", polyfill.dateToLocaleString)
  }
  if (report.numberToLocale) {
    defineMethod(target.numberPrototype, "toLocaleString", polyfill.numberToLocaleString)
  }
  return report
}
