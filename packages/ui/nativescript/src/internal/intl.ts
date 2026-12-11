/**
 * Native-backed `Intl` polyfill for NativeScript's iOS/macOS and Android V8
 * runtimes, which are built without ICU (no `Intl`; `toLocale*String` ignore
 * their arguments). Apple formats through `NSDateFormatter` /
 * `NSNumberFormatter`, Android through `android.icu` (API 24+).
 *
 * Off-device (Node, browsers) `installIntlPolyfill` does nothing.
 */
import {
  type DatePatternRequest,
  type DateTimeStyle,
  type NativeNumberOptions,
  parseOffsetTimeZone,
  platformLocaleToTag,
  stripLocaleExtensions,
  tagToAppleLocaleIdentifier
} from "./intlMapping.ts"
import { installIntlPolyfillWith, type IntlBackend } from "./intlPolyfill.ts"
import {
  androidRuntime,
  apple,
  type IcuNumberFormatLike,
  type IcuSimpleDateFormatLike,
  isAndroid,
  isApple,
  type JavaLocaleLike,
  type NSDateFormatterLike,
  type NSLocaleLike,
  type NSNumberFormatterLike,
  type NSTimeZoneLike
} from "./platform.ts"

export {
  createIntlPolyfill,
  installIntlPolyfillWith,
  type IntlBackend,
  type IntlPolyfillReport,
  type IntlPolyfillTarget
} from "./intlPolyfill.ts"

const MAX_CACHED_FORMATTERS = 256

/** Formatter creation costs milliseconds natively, so instances are reused per configuration. */
function cached<V>(cache: Map<string, V>, key: string, create: () => V): V {
  let value = cache.get(key)
  if (value === undefined) {
    if (cache.size >= MAX_CACHED_FORMATTERS) cache.clear()
    value = create()
    cache.set(key, value)
  }
  return value
}

function numberKey(options: NativeNumberOptions, locale: string): string {
  return `${locale}|${JSON.stringify(options)}`
}

// ---------------------------------------------------------------------------
// Apple (iOS / macOS)
// ---------------------------------------------------------------------------

const APPLE_DATE_STYLE: Record<DateTimeStyle, number> = { short: 1, medium: 2, long: 3, full: 4 }
const APPLE_NUMBER_STYLE = { decimal: 1, currency: 2, percent: 3, currencyISOCode: 8, currencyPlural: 9 } as const
const APPLE_ROUND_HALF_UP = 6

function createAppleIntlBackend(): IntlBackend {
  const { NSDateFormatter, NSLocale, NSNumber, NSNumberFormatter, NSTimeZone } = apple()
  const locales = new Map<string, NSLocaleLike>()
  const zones = new Map<string, NSTimeZoneLike>()
  const patterns = new Map<string, string>()
  const dateFormatters = new Map<string, NSDateFormatterLike>()
  const numberFormatters = new Map<string, NSNumberFormatterLike>()
  let lastIdentifier: string | undefined
  let lastTag: string | undefined

  const defaultLocale = () => {
    const id = NSLocale.currentLocale.localeIdentifier
    if (id !== lastIdentifier || lastTag === undefined) {
      lastIdentifier = id
      lastTag = platformLocaleToTag(id)
    }
    return lastTag
  }

  // The current locale carries the user's overrides (24-hour clock, region),
  // which an identifier-built NSLocale drops.
  const nsLocale = (tag: string): NSLocaleLike =>
    tag === defaultLocale()
      ? NSLocale.currentLocale
      : cached(locales, tag, () => NSLocale.localeWithLocaleIdentifier(tagToAppleLocaleIdentifier(tag)))

  const nsTimeZone = (id: string): NSTimeZoneLike =>
    cached(zones, id, () => {
      const offset = parseOffsetTimeZone(id)
      const zone = offset !== undefined
        ? NSTimeZone.timeZoneForSecondsFromGMT(offset * 60)
        : NSTimeZone.timeZoneWithName(id)
      return zone ?? NSTimeZone.timeZoneWithName("UTC")!
    })

  return {
    defaultLocale,
    defaultTimeZone: () => NSTimeZone.localTimeZone.name,
    canonicalTimeZone: (id) => NSTimeZone.timeZoneWithName(id)?.name ?? undefined,
    datePattern: (request: DatePatternRequest, locale: string) =>
      cached(patterns, `${locale}|${JSON.stringify(request)}`, () => {
        if (request.kind === "skeleton") {
          return NSDateFormatter.dateFormatFromTemplateOptionsLocale(request.skeleton, 0, nsLocale(locale)) ??
            request.skeleton
        }
        const formatter = NSDateFormatter.new()
        formatter.locale = nsLocale(locale)
        formatter.dateStyle = request.dateStyle ? APPLE_DATE_STYLE[request.dateStyle] : 0
        formatter.timeStyle = request.timeStyle ? APPLE_DATE_STYLE[request.timeStyle] : 0
        return formatter.dateFormat
      }),
    formatDate: (pattern, epochMs, locale, timeZone) => {
      const formatter = cached(dateFormatters, `${locale}|${timeZone}|${pattern}`, () => {
        const f = NSDateFormatter.new()
        f.locale = nsLocale(locale)
        f.timeZone = nsTimeZone(timeZone)
        f.dateFormat = pattern
        return f
      })
      return formatter.stringFromDate(new Date(epochMs))
    },
    formatNumber: (value, options, locale) => {
      const formatter = cached(numberFormatters, numberKey(options, locale), () => {
        const f = NSNumberFormatter.new()
        f.locale = nsLocale(locale)
        f.numberStyle = options.style === "currency"
          ? options.currencyDisplay === "code"
            ? APPLE_NUMBER_STYLE.currencyISOCode
            : options.currencyDisplay === "name"
            ? APPLE_NUMBER_STYLE.currencyPlural
            : APPLE_NUMBER_STYLE.currency
          : APPLE_NUMBER_STYLE[options.style]
        // Currency must precede digit settings: assigning it resets fraction digits.
        if (options.currency !== undefined) f.currencyCode = options.currency
        f.roundingMode = APPLE_ROUND_HALF_UP
        f.usesGroupingSeparator = options.useGrouping
        f.minimumIntegerDigits = options.minimumIntegerDigits
        if (options.maximumSignificantDigits !== undefined) {
          f.usesSignificantDigits = true
          f.maximumSignificantDigits = options.maximumSignificantDigits
          f.minimumSignificantDigits = options.minimumSignificantDigits ?? 1
        } else {
          f.usesSignificantDigits = false
          f.maximumFractionDigits = options.maximumFractionDigits ?? 3
          f.minimumFractionDigits = options.minimumFractionDigits ?? 0
        }
        return f
      })
      return formatter.stringFromNumber(NSNumber.numberWithDouble(value)) ?? String(value)
    }
  }
}

// ---------------------------------------------------------------------------
// Android
// ---------------------------------------------------------------------------

const ANDROID_DATE_STYLE: Record<DateTimeStyle, number> = { full: 0, long: 1, medium: 2, short: 3 }
const ANDROID_DATE_STYLE_NONE = -1
const ANDROID_NUMBER_STYLE = { decimal: 0, currency: 1, percent: 2, currencyISOCode: 5, currencyPlural: 6 } as const
const ANDROID_ROUND_HALF_UP = 4

function createAndroidIntlBackend(): IntlBackend {
  const { android, java } = androidRuntime()
  const icu = android.icu
  const locales = new Map<string, JavaLocaleLike>()
  const generators = new Map<string, { getBestPattern(skeleton: string): string }>()
  const patterns = new Map<string, string>()
  const dateFormatters = new Map<string, IcuSimpleDateFormatLike>()
  const numberFormatters = new Map<string, IcuNumberFormatLike>()
  let defaultTag: string | undefined

  const defaultLocale = () => (defaultTag ??= platformLocaleToTag(java.util.Locale.getDefault().toLanguageTag()))

  const javaLocale = (tag: string): JavaLocaleLike =>
    tag === defaultLocale()
      ? java.util.Locale.getDefault()
      : cached(locales, tag, () => java.util.Locale.forLanguageTag(stripLocaleExtensions(tag)))

  const icuTimeZone = (id: string) => {
    const offset = parseOffsetTimeZone(id)
    if (offset === undefined) return icu.util.TimeZone.getTimeZone(id)
    const abs = Math.abs(offset)
    const hh = String(Math.floor(abs / 60)).padStart(2, "0")
    const mm = String(abs % 60).padStart(2, "0")
    return icu.util.TimeZone.getTimeZone(`GMT${offset < 0 ? "-" : "+"}${hh}:${mm}`)
  }

  return {
    defaultLocale,
    defaultTimeZone: () => icu.util.TimeZone.getDefault().getID(),
    canonicalTimeZone: (id) => icu.util.TimeZone.getCanonicalID(id) || undefined,
    datePattern: (request, locale) =>
      cached(patterns, `${locale}|${JSON.stringify(request)}`, () => {
        if (request.kind === "skeleton") {
          const generator = cached(generators, locale, () =>
            icu.text.DateTimePatternGenerator.getInstance(javaLocale(locale)))
          return generator.getBestPattern(request.skeleton)
        }
        const format = icu.text.DateFormat.getDateTimeInstance(
          request.dateStyle ? ANDROID_DATE_STYLE[request.dateStyle] : ANDROID_DATE_STYLE_NONE,
          request.timeStyle ? ANDROID_DATE_STYLE[request.timeStyle] : ANDROID_DATE_STYLE_NONE,
          javaLocale(locale)
        )
        return format instanceof icu.text.SimpleDateFormat ? format.toPattern() : "yMd jms"
      }),
    formatDate: (pattern, epochMs, locale, timeZone) => {
      const formatter = cached(dateFormatters, `${locale}|${timeZone}|${pattern}`, () => {
        const f = new icu.text.SimpleDateFormat(pattern, javaLocale(locale))
        f.setTimeZone(icuTimeZone(timeZone))
        return f
      })
      return formatter.format(new java.util.Date(epochMs))
    },
    formatNumber: (value, options, locale) => {
      const formatter = cached(numberFormatters, numberKey(options, locale), () => {
        const style = options.style === "currency"
          ? options.currencyDisplay === "code"
            ? ANDROID_NUMBER_STYLE.currencyISOCode
            : options.currencyDisplay === "name"
            ? ANDROID_NUMBER_STYLE.currencyPlural
            : ANDROID_NUMBER_STYLE.currency
          : ANDROID_NUMBER_STYLE[options.style]
        const f = icu.text.NumberFormat.getInstance(javaLocale(locale), style)
        // Currency must precede digit settings: assigning it resets fraction digits.
        if (options.currency !== undefined) f.setCurrency(icu.util.Currency.getInstance(options.currency))
        f.setRoundingMode(ANDROID_ROUND_HALF_UP)
        f.setGroupingUsed(options.useGrouping)
        f.setMinimumIntegerDigits(options.minimumIntegerDigits)
        if (options.maximumSignificantDigits !== undefined && f instanceof icu.text.DecimalFormat) {
          f.setSignificantDigitsUsed(true)
          f.setMaximumSignificantDigits(options.maximumSignificantDigits)
          f.setMinimumSignificantDigits(options.minimumSignificantDigits ?? 1)
        } else {
          f.setMaximumFractionDigits(options.maximumFractionDigits ?? 3)
          f.setMinimumFractionDigits(options.minimumFractionDigits ?? 0)
        }
        return f
      })
      return formatter.format(value)
    }
  }
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

function createNativeIntlBackend(): IntlBackend | undefined {
  if (isApple()) return createAppleIntlBackend()
  if (isAndroid()) return createAndroidIntlBackend()
  return undefined
}

let installed = false

/**
 * Polyfills `Intl.DateTimeFormat`, `Intl.NumberFormat`, `Date#toLocale*String`
 * and `Number#toLocaleString` with native formatters when the JS engine can't
 * format locale-aware output itself. Idempotent; each piece is installed only
 * if its built-in fails a feature probe, so a working ICU `Intl` is untouched.
 */
export function installIntlPolyfill(): void {
  if (installed) return
  installed = true
  const backend = createNativeIntlBackend()
  if (backend === undefined) return
  try {
    installIntlPolyfillWith(backend)
  } catch (error) {
    // oxlint-disable-next-line no-console
    console.warn("[@effect/ui-nativescript] Intl polyfill install failed:", error)
  }
}
