/**
 * Pure ECMA-402 option resolution for the native-backed `Intl` polyfill:
 * locale tags, `DateTimeFormat` options -> UTS #35 skeletons, date pattern
 * tokenizing, and `NumberFormat` options -> native number formatter config.
 *
 * Nothing in this module touches a platform API, so it runs under Node.
 */

// ---------------------------------------------------------------------------
// Locales
// ---------------------------------------------------------------------------

const SUBTAG = /^[A-Za-z0-9]{1,8}$/
const LANGUAGE = /^(?:[A-Za-z]{2,3}|[A-Za-z]{5,8})$/

/** Canonical casing for a BCP 47 tag (`EN_us` -> `en-US`); throws `RangeError` if malformed. */
export function canonicalizeLocaleTag(tag: string): string {
  const parts = String(tag).split(/[-_]/)
  const [language, ...rest] = parts
  if (language === undefined || !LANGUAGE.test(language) || !rest.every((p) => SUBTAG.test(p))) {
    throw new RangeError(`Incorrect locale information provided: ${tag}`)
  }
  const out = [language.toLowerCase()]
  let inExtension = false
  for (const part of rest) {
    if (part.length === 1) inExtension = true
    if (inExtension) out.push(part.toLowerCase())
    else if (part.length === 4 && /^[A-Za-z]+$/.test(part)) {
      out.push(part[0]!.toUpperCase() + part.slice(1).toLowerCase())
    } else if (part.length === 2 || /^\d{3}$/.test(part)) out.push(part.toUpperCase())
    else out.push(part.toLowerCase())
  }
  return out.join("-")
}

/** `Intl.getCanonicalLocales` semantics: canonicalized, de-duplicated, order kept. */
export function canonicalizeLocaleList(
  locales: string | ReadonlyArray<string> | undefined
): Array<string> {
  if (locales === undefined) return []
  const list = typeof locales === "string" ? [locales] : Array.from(locales, String)
  const seen = new Set<string>()
  for (const tag of list) seen.add(canonicalizeLocaleTag(tag))
  return [...seen]
}

/** First requested locale, or `fallback` (already a BCP 47 tag) when none was requested. */
export function resolveLocale(
  locales: string | ReadonlyArray<string> | undefined,
  fallback: string
): string {
  return canonicalizeLocaleList(locales)[0] ?? fallback
}

/** Drops `-u-`/`-x-` style extensions native locale constructors don't accept. */
export function stripLocaleExtensions(tag: string): string {
  const parts = tag.split("-")
  const singleton = parts.findIndex((p, i) => i > 0 && p.length === 1)
  return (singleton === -1 ? parts : parts.slice(0, singleton)).join("-")
}

/** `en_US@rg=gbzzzz` / `zh-Hans_CN` (Apple, ICU ids) -> `en-US` / `zh-Hans-CN`. */
export function platformLocaleToTag(identifier: string): string {
  const base = identifier.split("@")[0] ?? ""
  try {
    return canonicalizeLocaleTag(base)
  } catch {
    return "en-US"
  }
}

/** `zh-Hans-CN-u-nu-latn` -> `zh_Hans_CN` for `NSLocale` identifiers. */
export function tagToAppleLocaleIdentifier(tag: string): string {
  return stripLocaleExtensions(tag).replace(/-/g, "_")
}

// ---------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------

const OFFSET_ZONE = /^([+-])(\d{2}):?(\d{2})$/

/** Minutes east of UTC for an ECMA-402 offset zone (`+05:30`), else `undefined`. */
export function parseOffsetTimeZone(timeZone: string): number | undefined {
  const match = OFFSET_ZONE.exec(timeZone)
  if (match === null) return undefined
  const hours = Number(match[2])
  const minutes = Number(match[3])
  if (hours > 23 || minutes > 59) return undefined
  return (match[1] === "-" ? -1 : 1) * (hours * 60 + minutes)
}

export function formatOffsetTimeZone(minutes: number): string {
  const abs = Math.abs(minutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, "0")
  const mm = String(abs % 60).padStart(2, "0")
  return `${minutes < 0 ? "-" : "+"}${hh}:${mm}`
}

const UTC_ALIASES = new Set(["utc", "etc/utc", "gmt", "etc/gmt", "etc/universal", "etc/zulu", "universal", "zulu"])

/**
 * Normalizes a requested zone without a time zone database: offsets and UTC
 * aliases resolve here; named zones are delegated to `canonicalNamed`, which
 * returns `undefined` for unknown ids.
 */
export function resolveTimeZoneId(
  timeZone: string,
  canonicalNamed: (id: string) => string | undefined
): string {
  const offset = parseOffsetTimeZone(timeZone)
  if (offset !== undefined) return formatOffsetTimeZone(offset)
  if (UTC_ALIASES.has(timeZone.toLowerCase())) return "UTC"
  const named = canonicalNamed(timeZone)
  if (named === undefined) throw new RangeError(`Invalid time zone specified: ${timeZone}`)
  return named
}

// ---------------------------------------------------------------------------
// DateTimeFormat options -> skeleton
// ---------------------------------------------------------------------------

export type TextWidth = "narrow" | "short" | "long"
export type NumericWidth = "numeric" | "2-digit"
export type DateTimeStyle = "full" | "long" | "medium" | "short"
export type HourCycle = "h11" | "h12" | "h23" | "h24"
export type TimeZoneNameWidth =
  | "short"
  | "long"
  | "shortOffset"
  | "longOffset"
  | "shortGeneric"
  | "longGeneric"

export interface DateTimeFields {
  weekday?: TextWidth
  era?: TextWidth
  year?: NumericWidth
  month?: NumericWidth | TextWidth
  day?: NumericWidth
  dayPeriod?: TextWidth
  hour?: NumericWidth
  minute?: NumericWidth
  second?: NumericWidth
  fractionalSecondDigits?: 1 | 2 | 3
  timeZoneName?: TimeZoneNameWidth
}

export interface ResolvedDateTimeRequest {
  readonly fields: DateTimeFields
  readonly dateStyle?: DateTimeStyle
  readonly timeStyle?: DateTimeStyle
  readonly hourCycle?: HourCycle
  readonly timeZone?: string
}

/** Which date/time components `Date#toLocale*String` requires and defaults to (ECMA-402 ToDateTimeOptions). */
export type DateTimeRequired = "date" | "time" | "any"
export type DateTimeDefaults = "date" | "time" | "all"

const TEXT: ReadonlyArray<TextWidth> = ["narrow", "short", "long"]
const NUMERIC: ReadonlyArray<NumericWidth> = ["numeric", "2-digit"]
const STYLES: ReadonlyArray<DateTimeStyle> = ["full", "long", "medium", "short"]

const FIELD_VALUES: { readonly [K in keyof DateTimeFields]-?: ReadonlyArray<unknown> } = {
  weekday: TEXT,
  era: TEXT,
  year: NUMERIC,
  month: [...NUMERIC, ...TEXT],
  day: NUMERIC,
  dayPeriod: TEXT,
  hour: NUMERIC,
  minute: NUMERIC,
  second: NUMERIC,
  fractionalSecondDigits: [1, 2, 3],
  timeZoneName: ["short", "long", "shortOffset", "longOffset", "shortGeneric", "longGeneric"]
}

const FIELD_KEYS = Object.keys(FIELD_VALUES) as Array<keyof DateTimeFields>
const DATE_KEYS: ReadonlyArray<keyof DateTimeFields> = ["weekday", "year", "month", "day"]
const TIME_KEYS: ReadonlyArray<keyof DateTimeFields> = [
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecondDigits"
]

function readOption<T>(
  options: Record<string, unknown>,
  key: string,
  allowed: ReadonlyArray<T>
): T | undefined {
  const raw = options[key]
  if (raw === undefined) return undefined
  const value = (typeof allowed[0] === "number" ? Number(raw) : String(raw)) as T
  if (!allowed.includes(value)) {
    throw new RangeError(`Value ${String(raw)} out of range for Intl options property ${key}`)
  }
  return value
}

function toOptionsRecord(options: unknown): Record<string, unknown> {
  if (options === undefined) return {}
  if (options === null) throw new TypeError("Cannot convert null to object")
  return Object(options) as Record<string, unknown>
}

export function resolveDateTimeRequest(
  options: unknown,
  required: DateTimeRequired = "any",
  defaults: DateTimeDefaults = "date"
): ResolvedDateTimeRequest {
  const record = toOptionsRecord(options)
  const fields: DateTimeFields = {}
  for (const key of FIELD_KEYS) {
    const value = readOption(record, key, FIELD_VALUES[key])
    if (value !== undefined) (fields as Record<string, unknown>)[key] = value
  }

  const hour12 = record["hour12"]
  let hourCycle = readOption<HourCycle>(record, "hourCycle", ["h11", "h12", "h23", "h24"])
  if (hour12 !== undefined) hourCycle = hour12 ? "h12" : "h23"

  const dateStyle = readOption(record, "dateStyle", STYLES)
  const timeStyle = readOption(record, "timeStyle", STYLES)
  const timeZone = record["timeZone"] === undefined ? undefined : String(record["timeZone"])

  const base = {
    ...(hourCycle !== undefined ? { hourCycle } : {}),
    ...(timeZone !== undefined ? { timeZone } : {})
  }

  if (dateStyle !== undefined || timeStyle !== undefined) {
    const conflict = FIELD_KEYS.find((key) => fields[key] !== undefined)
    if (conflict !== undefined) {
      throw new TypeError(`Can't set option ${conflict} when dateStyle or timeStyle is used`)
    }
    if (required === "date" && dateStyle === undefined) {
      throw new TypeError("Invalid option : timeStyle without dateStyle for a date-only format")
    }
    if (required === "time" && timeStyle === undefined) {
      throw new TypeError("Invalid option : dateStyle without timeStyle for a time-only format")
    }
    return {
      fields,
      ...base,
      ...(dateStyle !== undefined ? { dateStyle } : {}),
      ...(timeStyle !== undefined ? { timeStyle } : {})
    }
  }

  const checked = required === "date"
    ? DATE_KEYS
    : required === "time"
    ? TIME_KEYS
    : FIELD_KEYS.filter((k) => k !== "era" && k !== "timeZoneName")
  if (checked.every((key) => fields[key] === undefined)) {
    if (defaults === "date" || defaults === "all") {
      fields.year = "numeric"
      fields.month = "numeric"
      fields.day = "numeric"
    }
    if (defaults === "time" || defaults === "all") {
      fields.hour = "numeric"
      fields.minute = "numeric"
      fields.second = "numeric"
    }
  }
  return { fields, ...base }
}

const TEXT_LETTERS: Record<TextWidth, number> = { short: 1, long: 4, narrow: 5 }

function repeat(letter: string, count: number): string {
  return letter.repeat(count)
}

const HOUR_LETTER: Record<HourCycle, string> = { h11: "K", h12: "h", h23: "H", h24: "k" }

const ZONE_LETTERS: Record<TimeZoneNameWidth, string> = {
  short: "z",
  long: "zzzz",
  shortOffset: "O",
  longOffset: "OOOO",
  shortGeneric: "v",
  longGeneric: "vvvv"
}

/**
 * UTS #35 skeleton for the requested fields, e.g.
 * `{ weekday: 'short', month: 'short', day: 'numeric' }` -> `EEEMMMd`.
 * `j` asks the locale for its preferred hour cycle.
 */
export function dateTimeSkeleton(fields: DateTimeFields, hourCycle?: HourCycle): string {
  let out = ""
  if (fields.era) out += repeat("G", TEXT_LETTERS[fields.era])
  if (fields.weekday) out += repeat("E", fields.weekday === "short" ? 3 : TEXT_LETTERS[fields.weekday])
  if (fields.year) out += fields.year === "2-digit" ? "yy" : "y"
  if (fields.month) {
    out += fields.month === "numeric"
      ? "M"
      : fields.month === "2-digit"
      ? "MM"
      : repeat("M", fields.month === "short" ? 3 : TEXT_LETTERS[fields.month])
  }
  if (fields.day) out += fields.day === "2-digit" ? "dd" : "d"
  if (fields.dayPeriod) out += repeat("B", TEXT_LETTERS[fields.dayPeriod])
  if (fields.hour) {
    const letter = hourCycle ? HOUR_LETTER[hourCycle] : "j"
    out += fields.hour === "2-digit" ? letter + letter : letter
  }
  if (fields.minute) out += fields.minute === "2-digit" ? "mm" : "m"
  if (fields.second) out += fields.second === "2-digit" ? "ss" : "s"
  if (fields.fractionalSecondDigits) out += repeat("S", fields.fractionalSecondDigits)
  if (fields.timeZoneName) out += ZONE_LETTERS[fields.timeZoneName]
  return out
}

/** What the backend is asked for: a skeleton to localize, or date/time styles. */
export type DatePatternRequest =
  | { readonly kind: "skeleton"; readonly skeleton: string }
  | { readonly kind: "style"; readonly dateStyle?: DateTimeStyle; readonly timeStyle?: DateTimeStyle }

export function datePatternRequest(request: ResolvedDateTimeRequest): DatePatternRequest {
  if (request.dateStyle !== undefined || request.timeStyle !== undefined) {
    return {
      kind: "style",
      ...(request.dateStyle !== undefined ? { dateStyle: request.dateStyle } : {}),
      ...(request.timeStyle !== undefined ? { timeStyle: request.timeStyle } : {})
    }
  }
  return { kind: "skeleton", skeleton: dateTimeSkeleton(request.fields, request.hourCycle) }
}

// ---------------------------------------------------------------------------
// Date patterns -> parts
// ---------------------------------------------------------------------------

export type DatePatternToken =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "field"; readonly pattern: string; readonly type: Intl.DateTimeFormatPartTypes }

const PART_TYPES: Record<string, Intl.DateTimeFormatPartTypes> = {
  G: "era",
  y: "year",
  Y: "year",
  u: "year",
  U: "year",
  r: "year",
  M: "month",
  L: "month",
  d: "day",
  E: "weekday",
  e: "weekday",
  c: "weekday",
  a: "dayPeriod",
  b: "dayPeriod",
  B: "dayPeriod",
  h: "hour",
  H: "hour",
  K: "hour",
  k: "hour",
  m: "minute",
  s: "second",
  S: "fractionalSecond",
  z: "timeZoneName",
  Z: "timeZoneName",
  O: "timeZoneName",
  v: "timeZoneName",
  V: "timeZoneName",
  X: "timeZoneName",
  x: "timeZoneName"
}

/** `Intl` part type for a pattern letter; letters `Intl` has no part for (quarter, week) read as literals. */
export function datePartType(letter: string): Intl.DateTimeFormatPartTypes {
  return PART_TYPES[letter] ?? "literal"
}

/** Splits a UTS #35 pattern (`EEE, MMM d 'at' h:mm a`) into field and literal tokens. */
export function tokenizeDatePattern(pattern: string): Array<DatePatternToken> {
  const tokens: Array<DatePatternToken> = []
  let literal = ""
  const flush = () => {
    if (literal) tokens.push({ kind: "literal", value: literal })
    literal = ""
  }
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]!
    if (ch === "'") {
      if (pattern[i + 1] === "'") {
        literal += "'"
        i += 2
        continue
      }
      i += 1
      while (i < pattern.length) {
        if (pattern[i] === "'") {
          if (pattern[i + 1] === "'") {
            literal += "'"
            i += 2
            continue
          }
          i += 1
          break
        }
        literal += pattern[i]
        i += 1
      }
      continue
    }
    if (/[A-Za-z]/.test(ch)) {
      let end = i + 1
      while (pattern[end] === ch) end += 1
      flush()
      tokens.push({ kind: "field", pattern: pattern.slice(i, end), type: datePartType(ch) })
      i = end
      continue
    }
    literal += ch
    i += 1
  }
  flush()
  return tokens
}

/** Private-use separator inserted between fields so one native call yields every part. */
export const PART_SEPARATOR = ""

/** Pattern containing only the field tokens, joined by a quoted `PART_SEPARATOR`. */
export function fieldsOnlyPattern(tokens: ReadonlyArray<DatePatternToken>): string {
  return tokens
    .flatMap((t) => (t.kind === "field" ? [t.pattern] : []))
    .join(`'${PART_SEPARATOR}'`)
}

// ---------------------------------------------------------------------------
// NumberFormat options -> native config
// ---------------------------------------------------------------------------

export type NumberStyle = "decimal" | "percent" | "currency"
export type CurrencyDisplay = "symbol" | "narrowSymbol" | "code" | "name"
export type SignDisplay = "auto" | "never" | "always" | "exceptZero" | "negative"
export type CompactDisplay = "short" | "long"

/** What a native number formatter must be configured with. Signs and compact suffixes are applied in JS. */
export interface NativeNumberOptions {
  readonly style: NumberStyle
  readonly currency?: string
  readonly currencyDisplay?: CurrencyDisplay
  readonly minimumIntegerDigits: number
  readonly minimumFractionDigits?: number
  readonly maximumFractionDigits?: number
  readonly minimumSignificantDigits?: number
  readonly maximumSignificantDigits?: number
  readonly useGrouping: boolean
}

export interface ResolvedNumberFormat extends NativeNumberOptions {
  readonly locale: string
  readonly notation: "standard" | "compact"
  readonly compactDisplay?: CompactDisplay
  readonly signDisplay: SignDisplay
  /** `true` when compact notation uses ECMA-402's implicit "2 significant digits, integers kept" rounding. */
  readonly compactRounding: boolean
}

/** ISO 4217 minor units that differ from the default of 2. */
const CURRENCY_DIGITS: Record<string, number> = {
  BHD: 3,
  BIF: 0,
  CLF: 4,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  IQD: 3,
  ISK: 0,
  JOD: 3,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  PYG: 0,
  RWF: 0,
  TND: 3,
  UGX: 0,
  UYI: 0,
  UYW: 4,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0
}

export function currencyDigits(code: string): number {
  return CURRENCY_DIGITS[code.toUpperCase()] ?? 2
}

function readDigits(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number
): number | undefined {
  const raw = record[key]
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${key} value is out of range.`)
  }
  return Math.floor(value)
}

export function resolveNumberFormat(options: unknown, locale: string): ResolvedNumberFormat {
  const record = toOptionsRecord(options)
  const style = readOption<NumberStyle>(record, "style", ["decimal", "percent", "currency"]) ?? "decimal"
  const rawCurrency = record["currency"]
  let currency: string | undefined
  if (rawCurrency !== undefined) {
    currency = String(rawCurrency)
    if (!/^[A-Za-z]{3}$/.test(currency)) throw new RangeError(`Invalid currency code : ${currency}`)
    currency = currency.toUpperCase()
  }
  if (style === "currency" && currency === undefined) {
    throw new TypeError("Currency code is required with currency style.")
  }
  const currencyDisplay =
    readOption<CurrencyDisplay>(record, "currencyDisplay", ["symbol", "narrowSymbol", "code", "name"]) ??
      "symbol"
  // scientific/engineering are accepted but rendered as standard notation.
  const notation = readOption(record, "notation", ["standard", "compact", "scientific", "engineering"])
  const compact = notation === "compact"
  const compactDisplay = readOption<CompactDisplay>(record, "compactDisplay", ["short", "long"]) ?? "short"
  const signDisplay =
    readOption<SignDisplay>(record, "signDisplay", ["auto", "never", "always", "exceptZero", "negative"]) ??
      "auto"

  const rawGrouping = record["useGrouping"]
  const useGrouping = rawGrouping === undefined || (Boolean(rawGrouping) && rawGrouping !== "false")

  const minimumIntegerDigits = readDigits(record, "minimumIntegerDigits", 1, 21) ?? 1
  const mnsd = readDigits(record, "minimumSignificantDigits", 1, 21)
  const mxsd = readDigits(record, "maximumSignificantDigits", 1, 21)
  const mnfd = readDigits(record, "minimumFractionDigits", 0, 100)
  const mxfd = readDigits(record, "maximumFractionDigits", 0, 100)

  const base = {
    locale,
    style,
    ...(style === "currency" && currency !== undefined ? { currency, currencyDisplay } : {}),
    minimumIntegerDigits,
    useGrouping,
    notation: compact ? ("compact" as const) : ("standard" as const),
    ...(compact ? { compactDisplay } : {}),
    signDisplay
  }

  if (mnsd !== undefined || mxsd !== undefined) {
    const minimumSignificantDigits = mnsd ?? 1
    const maximumSignificantDigits = mxsd ?? 21
    if (minimumSignificantDigits > maximumSignificantDigits) {
      throw new RangeError("maximumSignificantDigits value is out of range.")
    }
    return { ...base, minimumSignificantDigits, maximumSignificantDigits, compactRounding: false }
  }

  if (compact && mnfd === undefined && mxfd === undefined) {
    return { ...base, minimumFractionDigits: 0, maximumFractionDigits: 0, compactRounding: true }
  }

  const cd = style === "currency" && currency !== undefined ? currencyDigits(currency) : 0
  const mnfdDefault = style === "currency" ? cd : 0
  const mxfdDefault = style === "currency" ? cd : style === "percent" ? 0 : 3
  let minimumFractionDigits: number
  let maximumFractionDigits: number
  if (mnfd !== undefined && mxfd !== undefined) {
    if (mnfd > mxfd) throw new RangeError("maximumFractionDigits value is out of range.")
    minimumFractionDigits = mnfd
    maximumFractionDigits = mxfd
  } else if (mnfd !== undefined) {
    minimumFractionDigits = mnfd
    maximumFractionDigits = Math.max(mxfdDefault, mnfd)
  } else if (mxfd !== undefined) {
    maximumFractionDigits = mxfd
    minimumFractionDigits = Math.min(mnfdDefault, mxfd)
  } else {
    minimumFractionDigits = mnfdDefault
    maximumFractionDigits = mxfdDefault
  }
  return { ...base, minimumFractionDigits, maximumFractionDigits, compactRounding: false }
}

export function nativeNumberOptions(resolved: ResolvedNumberFormat): NativeNumberOptions {
  return {
    style: resolved.style,
    ...(resolved.currency !== undefined ? { currency: resolved.currency } : {}),
    ...(resolved.currencyDisplay !== undefined ? { currencyDisplay: resolved.currencyDisplay } : {}),
    minimumIntegerDigits: resolved.minimumIntegerDigits,
    ...(resolved.minimumSignificantDigits !== undefined
      ? {
        minimumSignificantDigits: resolved.minimumSignificantDigits,
        maximumSignificantDigits: resolved.maximumSignificantDigits!
      }
      : {
        minimumFractionDigits: resolved.minimumFractionDigits!,
        maximumFractionDigits: resolved.maximumFractionDigits!
      }),
    useGrouping: resolved.useGrouping
  }
}

// ---------------------------------------------------------------------------
// Compact notation
// ---------------------------------------------------------------------------

/** English CLDR compact suffixes; native formatters on Apple have no compact style to localize them. */
const COMPACT_SUFFIXES: Record<CompactDisplay, ReadonlyArray<string>> = {
  short: ["", "K", "M", "B", "T"],
  long: ["", " thousand", " million", " billion", " trillion"]
}

export interface CompactPlan {
  readonly scaled: number
  readonly suffix: string
  readonly options: NativeNumberOptions
}

function implicitCompactDigits(abs: number): { maximumFractionDigits: number } | { maximumSignificantDigits: number } {
  return abs >= 10 ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: 2 }
}

function roundForCompact(abs: number, resolved: ResolvedNumberFormat): number {
  if (resolved.compactRounding) {
    const digits = implicitCompactDigits(abs)
    return "maximumFractionDigits" in digits ? Math.round(abs) : Number(abs.toPrecision(2))
  }
  if (resolved.maximumSignificantDigits !== undefined) {
    return Number(abs.toPrecision(resolved.maximumSignificantDigits))
  }
  const factor = 10 ** (resolved.maximumFractionDigits ?? 0)
  return Math.round(abs * factor) / factor
}

/** Scales `value` to thousands/millions/... and picks the native digit options for the scaled value. */
export function planCompact(value: number, resolved: ResolvedNumberFormat): CompactPlan {
  const suffixes = COMPACT_SUFFIXES[resolved.compactDisplay ?? "short"]
  const abs = Math.abs(value)
  let exponent = abs >= 1000 ? Math.min(Math.floor(Math.log10(abs) / 3), suffixes.length - 1) : 0
  let scaledAbs = abs / 10 ** (exponent * 3)
  if (roundForCompact(scaledAbs, resolved) >= 1000 && exponent < suffixes.length - 1) {
    exponent += 1
    scaledAbs = abs / 10 ** (exponent * 3)
  }
  const base = nativeNumberOptions(resolved)
  let options: NativeNumberOptions = base
  if (resolved.compactRounding) {
    const digits = implicitCompactDigits(roundForCompact(scaledAbs, resolved))
    const { minimumFractionDigits: _min, maximumFractionDigits: _max, ...rest } = base
    options = "maximumFractionDigits" in digits
      ? { ...rest, minimumFractionDigits: 0, maximumFractionDigits: 0 }
      : { ...rest, minimumSignificantDigits: 1, maximumSignificantDigits: 2 }
  }
  return {
    scaled: value < 0 ? -scaledAbs : scaledAbs,
    suffix: suffixes[exponent] ?? "",
    options
  }
}
