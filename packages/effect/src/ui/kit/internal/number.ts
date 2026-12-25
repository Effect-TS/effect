import * as BigDecimal from "../../../BigDecimal.ts"
import * as Option from "../../../Option.ts"
import { clamp } from "./range.ts"

export type Locale = string | ReadonlyArray<string> | undefined

export type Format = Intl.NumberFormatOptions & {
  readonly roundingIncrement?: number | undefined
  readonly roundingMode?: string | undefined
  readonly roundingPriority?: string | undefined
  readonly trailingZeroDisplay?: string | undefined
}

export const cached = <A>(
  store: Map<string, A>,
  key: unknown,
  make: () => A
): A => {
  const id = JSON.stringify(key)
  let value = store.get(id)
  if (value === undefined) {
    value = make()
    store.set(id, value)
  }
  return value
}

const formatters = new Map<string, Intl.NumberFormat>()

const formatterOf = (locale: Locale, format?: Format): Intl.NumberFormat =>
  cached(
    formatters,
    { locale, format },
    () =>
      new Intl.NumberFormat(
        locale as string | Array<string> | undefined,
        format
      )
  )

export const formatNumber = (
  value: number | null,
  locale: Locale,
  format?: Format
): string => value === null ? "" : formatterOf(locale, format).format(value)

const charClass = (characters: string, flags?: string): RegExp => new RegExp("[" + characters + "]", flags)

const hanNumerals = "零〇一二三四五六七八九"
const minusSigns = "-−－‒–—﹣"
const plusSigns = "+＋﹢"
const percentSigns = "%٪％﹪"
const permilleSigns = "‰؉"
const apostropheSigns = "'’"
const strayMarks = "，٬" + percentSigns + permilleSigns
const digit = /\p{Nd}/u
const anyNumeral = charClass("\\p{Nd}" + hanNumerals, "u")
const arabicOrPersian = /[٠-٩۰-۹]/
const han = charClass(hanNumerals)
const anyDigit = charClass("\\p{Nd}" + hanNumerals, "gu")
const percent = charClass(percentSigns)
const permille = charClass(permilleSigns)
const strayDot = new RegExp(
  "\\.(?!" + charClass(strayMarks).source + "*\\d)",
  "g"
)
const strayMark = charClass(strayMarks, "g")
const baseSymbols = [".", ",", "．", "，", "٫", "٬"]
const spaceSeparator = /\p{Zs}/u
const apostrophe = charClass(apostropheSigns)
const apostrophes = charClass(apostropheSigns, "g")
const formatControl = /\p{Cf}/u
export const formatControls = /\p{Cf}/gu
const anyMinus = charClass(minusSigns)
const anyPlus = charClass(plusSigns)
const anySign = charClass(minusSigns + plusSigns)
const minuses = charClass(minusSigns, "gu")
const pluses = charClass(plusSigns, "gu")

const isNumeral = (character: string): boolean => anyNumeral.test(character)

// Some locales group from six digits and compact notation abbreviates seven,
// so both sizes are needed to see every separator.
const sampleNumbers = [1111111.1, 11111.1]

const pluralNumbers = [
  0,
  1,
  2,
  3,
  5,
  6,
  7,
  11,
  21,
  100,
  0.02,
  1.01,
  1.5,
  1.49,
  1e6
]

const partsCache = new Map<string, ReadonlyArray<Intl.NumberFormatPart>>()

const partsOf = (
  all: boolean,
  locale: Locale,
  format?: Format
): ReadonlyArray<Intl.NumberFormatPart> =>
  cached(partsCache, { all, locale, format }, () => {
    const formatter = formatterOf(locale, format)
    return (all ? [...sampleNumbers, ...pluralNumbers] : sampleNumbers).flatMap(
      (value) => formatter.formatToParts(value)
    )
  })

const decimalOf = (locale: Locale, numberingSystem?: string): string =>
  formatterOf(locale, { numberingSystem, useGrouping: false })
    .formatToParts(0.1)
    .find((part) => part.type === "decimal")?.value ?? "."

interface LocaleDetails {
  readonly decimal: string
  readonly group?: string | undefined
  readonly currency?: string | undefined
  readonly percentSign?: string | undefined
  readonly unit?: string | undefined
  readonly exponentSeparator?: string | undefined
}

// Persian writes its decimal separator, `٫`, as a slash where a keyboard
// has none, and Microsoft's culture data has a slash for it.
const takesSlash = (locale: Locale): boolean =>
  new Intl.Locale(formatterOf(locale).resolvedOptions().locale).language === "fa"

const localeDetails = (locale: Locale, format?: Format): LocaleDetails => {
  const details: Record<string, string> = {}
  for (const part of partsOf(false, locale, format)) {
    details[part.type] = part.value
  }
  return { ...details, decimal: decimalOf(locale, format?.numberingSystem) }
}

// Unicode encodes the digits of a script in a row from zero, and rows next to
// each other are whole, so the digits before one give its value.
const digitValue = (character: string): number => {
  const code = character.codePointAt(0)!
  let before = 0
  while (digit.test(String.fromCodePoint(code - before - 1))) before++
  return before % 10
}

export const toAsciiDigits = (text: string): string =>
  text.replace(anyDigit, (character) => {
    const han = hanNumerals.indexOf(character)
    // Both zeros come first, so the digit is one less than the index.
    return String(han === -1 ? digitValue(character) : Math.max(han - 1, 0))
  })

interface Reader {
  readonly decimal: string
  readonly localeDecimal: string
  readonly group: string | undefined
  readonly exponent: string | undefined
  readonly labels: ReadonlyArray<string>
}

const readers = new Map<string, Reader>()

const readerOf = (locale: Locale, format?: Format): Reader =>
  cached(readers, { locale, format }, () => {
    const { decimal, exponentSeparator, group } = localeDetails(locale, format)
    return {
      decimal,
      localeDecimal: decimalOf(locale),
      group: group === "" ? undefined : group,
      exponent: exponentSeparator === undefined || exponentSeparator === ""
        ? undefined
        : toAsciiDigits(exponentSeparator),
      // The formatter's own labels go first, while they still match, so a dot
      // inside one isn't read as a separator.
      labels: partsOf(true, locale, format)
        .filter((part) => part.type === "currency" || part.type === "unit")
        .map((part) => part.value.replace(formatControls, ""))
        .sort((a, b) => b.length - a.length)
    }
  })

const shiftDecimal = (value: number, by: number): number => {
  const [coefficient, exponent = "0"] = String(value).split("e")
  return Number(coefficient + "e" + (Number(exponent) + by))
}

export const parseNumber = (
  text: string,
  locale: Locale,
  format?: Format
): number | null => {
  let input = text.replace(formatControls, "").trim()
  let from = locale
  if (from === undefined) {
    if (arabicOrPersian.test(input)) from = "ar"
    else if (han.test(input)) from = "zh"
  }
  const { decimal, exponent, group, labels, localeDecimal } = readerOf(from, format)
  input = input.replace(minuses, "-").replace(pluses, "+")
  let negative = false
  const takeSign = (_match: string, sign: string): string => {
    if (sign !== "+") negative = true
    return ""
  }
  input = input.replace(/^\s*([+-])/, takeSign)
  for (const label of labels) input = input.replaceAll(label, "")
  input = toAsciiDigits(input)
  if (takesSlash(from)) input = input.replaceAll("/", decimal)
  if (exponent !== undefined) input = input.replaceAll(exponent, "e")
  input = input.replace(/(?<![\p{L}\p{M}])([+-])\s*$/u, takeSign)
  if (format?.currencySign === "accounting") {
    input = input.replace(/^\s*(\()/, takeSign)
  }
  if (group !== undefined) {
    input = input.replaceAll(
      spaceSeparator.test(group)
        ? /\p{Zs}/gu
        : apostrophe.test(group)
        ? apostrophes
        : group,
      ""
    )
  }
  input = input.replace(strayDot, "")
  const plain = input
    .replaceAll(decimal, ".")
    .replaceAll(localeDecimal, ".")
    .replace(/[．٫]/g, ".")
    .replace(strayMark, "")
    .trim()
    .replace(/\.(?=[^.]*\.)/g, "")
  if (/^[-+]?Infinity$/i.test(input) || input.includes("∞")) return null
  let parsed = parseFloat((negative ? "-" : "") + plain)
  if (permille.test(input)) parsed = shiftDecimal(parsed, -3)
  else if (
    !(format?.style === "unit" && format.unit === "percent") &&
    (percent.test(input) || format?.style === "percent")
  ) {
    parsed = shiftDecimal(parsed, -2)
  }
  return Number.isFinite(parsed) ? parsed : null
}

const numerals = "[\\p{Nd}" + hanNumerals + "]+"
const marks = "[.,．，٫٬" + apostropheSigns + "\\p{Zs}]"
const anyMark = new RegExp(marks, "gu")
const writtenNumbers = new RegExp(
  "(?:" + numerals + "(?:" + marks + numerals + ")*|(?<![\\p{L}\\p{Nd}])[.,．٫]" + numerals + ")" +
    "(?:[eE][-+]?" + numerals + ")?",
  "gu"
)

// One character for the ways to write a mark.
const markOf = (mark: string): string =>
  spaceSeparator.test(mark) ? " " : apostrophe.test(mark) ? "'" : mark === "．" ? "." : mark === "，" ? "," : mark

// The last group has three digits in every locale, and the ones before it two
// or three.
const isGrouped = ([first = "", ...rest]: ReadonlyArray<string>): boolean =>
  rest.length === 0 || (/^[1-9]\d{0,2}$/.test(first) &&
    rest.every(({ length }, index) => length === 3 || (length === 2 && index < rest.length - 1)))

// Digits with marks between them, read by where the marks are, so a number of
// another locale is read as it was meant. The field's own group decides for a
// single mark that fits both ways, as in `1,234`.
const readWritten = (written: string, ownGroup: string | undefined): Option.Option<BigDecimal.BigDecimal> => {
  const [mantissa = "", power = "0"] = toAsciiDigits(written).split(/e/i)
  const parts = mantissa.split(anyMark)
  const between = Array.from(mantissa.match(anyMark) ?? [], markOf)
  const last = between.at(-1)
  const groups = between.slice(0, -1)
  const alike = groups.every((mark) => mark === groups[0] && mark !== "٫")
  const whole = isGrouped(parts) && alike && (last === undefined || (last !== "٫" && last === (groups[0] ?? last)))
  const fraction = last !== undefined && /[.,٫]/.test(last) && alike && groups[0] !== last &&
    isGrouped(parts.slice(0, -1))
  if (!whole && !fraction) return Option.none()
  const split = fraction && !(whole && ownGroup !== undefined && markOf(ownGroup) === last) ? -1 : parts.length
  return BigDecimal.fromString(parts.slice(0, split).join("") + "." + parts.slice(split).join("") + "e" + power)
}

export interface Typing {
  readonly allowed: string
  // The decimal separator first.
  readonly single: ReadonlyArray<string>
  readonly slash: boolean
}

const typingCache = new Map<string, Typing>()

export const typingOf = (
  locale: Locale,
  format: Format | undefined,
  negative: boolean
): Typing =>
  cached(typingCache, { locale, format, negative }, () => {
    const parts = partsOf(true, locale, format)
    const details = localeDetails(locale, format)
    const allowed = new Set<string>(baseSymbols)
    const add = (characters: Iterable<string>) => {
      for (const character of characters) allowed.add(character)
    }
    allowed.add(
      parts.find((part) => part.type === "decimal")?.value ?? details.decimal
    )
    const slash = takesSlash(locale)
    if (slash) allowed.add("/")
    for (const part of parts) {
      if (
        ["integer", "fraction", "exponentInteger", "compact"].includes(
          part.type
        )
      ) continue
      add(Array.from(part.value))
      if (spaceSeparator.test(part.value)) allowed.add(" ")
    }
    // Either apostrophe is read as the group, so either can be typed.
    if (details.group !== undefined && apostrophe.test(details.group)) {
      add(apostropheSigns)
    }
    const style = format?.style
    if (
      style === "percent" || (style === "unit" && format?.unit === "percent")
    ) add(percentSigns)
    if (
      style === "percent" || (style === "unit" && format?.unit === "permille")
    ) add(permilleSigns)
    add(plusSigns)
    if (negative) {
      add(minusSigns)
      if (format?.currencySign === "accounting") add(["(", ")"])
    }
    return {
      allowed: Array.from(allowed).join(""),
      single: [details.decimal, details.currency, details.percentSign].filter((
        symbol
      ) => symbol !== undefined),
      slash
    }
  })

const allowsCharacter = (
  character: string,
  typing: Pick<Typing, "allowed">
): boolean =>
  isNumeral(character) || anyMinus.test(character) ||
  typing.allowed.includes(character) ||
  formatControl.test(character)

export const allowsText = (
  text: string,
  typing: Pick<Typing, "allowed">
): boolean => Array.from(text).every((character) => allowsCharacter(character, typing))

const signWithin = new RegExp(numerals + "\\s*[" + minusSigns + plusSigns + "]\\s*" + numerals, "u")

const placesIn = (text: string): number => percent.test(text) ? 2 : permille.test(text) ? 3 : 0

// A text put into a number leaves one: no sign between digits, and no second
// decimal separator.
export const staysNumber = (text: string, { single: [decimal = ""] }: Pick<Typing, "single">): boolean =>
  !signWithin.test(text) && text.indexOf(decimal) === text.lastIndexOf(decimal)

// The one number in a text, in marks the field reads, or nothing when the text
// holds none, or several, such as a date.
export const numberIn = (
  text: string,
  locale: Locale,
  format: Format | undefined,
  typing: Pick<Typing, "allowed" | "single">
): string | undefined => {
  const own = localeDetails(locale, { ...format, useGrouping: true })
  let input = text.replace(formatControls, "").trim()
  for (const label of readerOf(locale, format).labels) input = input.replaceAll(label, "")
  input = input.replace(minuses, "-").replace(pluses, "+")
  if (takesSlash(locale)) input = input.replaceAll("/", own.decimal)
  if (own.exponentSeparator !== undefined && own.exponentSeparator !== "") {
    input = input.replaceAll(own.exponentSeparator, "e")
  }
  const [number, another] = input.matchAll(writtenNumbers)
  if (number === undefined || another !== undefined) return undefined
  const [written] = number
  const before = input.slice(0, number.index)
  const after = input.slice(number.index + written.length)
  // The hyphen of a word, as in `A-5`, or the minus of a currency.
  if (/\p{L}-[^\p{L}\s]*$/u.test(before)) return undefined
  const negative = /^-\S|-[^\p{L}\s]*$/u.test(before) || (/^-\s+$/.test(before) && !/\p{L}/u.test(after)) ||
    /^\s*-$/.test(after) || (/^\([^\p{L}]*$/u.test(before) && /^[^\p{L}]*\)$/u.test(after))
  const amount = readWritten(written, own.group)
  if (Option.isNone(amount)) return undefined
  const beside = placesIn(/\S?\s*$/.exec(before)![0] + /^\s*\S?/.exec(after)![0])
  const field = placesIn(own.percentSign ?? own.unit ?? "")
  const scaled = beside === 0 ? amount.value : BigDecimal.make(amount.value.value, amount.value.scale + beside - field)
  const sign = negative ? "-" : ""
  const plain = sign + BigDecimal.format(scaled).replace(".", own.decimal)
  const value = parseNumber(plain, locale, format)
  // As it was written, where the field reads that as the same number.
  return [text.trim(), sign + written].find((own) =>
    allowsText(own, typing) && staysNumber(own, typing) && parseNumber(own, locale, format) === value
  ) ?? plain
}

const navigationKeys = new Set([
  "Backspace",
  "Delete",
  "ArrowLeft",
  "ArrowRight",
  "Tab",
  "Enter",
  "Escape"
])

export interface Keystroke {
  readonly key: string
  readonly text: string
  readonly start: number | null
  readonly end: number | null
  readonly modified: boolean
}

export const allowsKey = (
  { end, key: pressed, modified, start, text: shown }: Keystroke,
  typing: Typing
): boolean => {
  if (modified || navigationKeys.has(pressed) || isNumeral(pressed)) return true
  const [text, key] = typing.slash
    ? [shown, pressed].map((written) => written.replaceAll("/", typing.single[0]!)) as [string, string]
    : [shown, pressed]
  const all = start === 0 && end === text.length
  const selects = (index: number): boolean => start !== null && end !== null && index >= start && index < end
  let allowed = typing.allowed.includes(key)
  for (const detect of [anyMinus, anyPlus]) {
    if (detect.test(key) && detect.test(typing.allowed)) {
      const at = text.search(anySign)
      allowed = at === -1 || all || selects(at)
    }
  }
  for (const symbol of typing.single) {
    if (key === symbol) {
      const at = text.indexOf(symbol)
      allowed = at === -1 || all || selects(at)
    }
  }
  return allowed || key.length > 1
}

const hasRounding = (format?: Format): format is Format =>
  format?.maximumFractionDigits != null ||
  format?.minimumFractionDigits != null ||
  format?.maximumSignificantDigits != null ||
  format?.minimumSignificantDigits != null ||
  format?.roundingIncrement != null ||
  format?.roundingMode != null ||
  format?.roundingPriority != null

const withoutFloatNoise = (value: number): number => {
  if (!Number.isFinite(value)) return value
  const precise = parseFloat(value.toPrecision(15))
  // Capped, so large values keep their real fraction digits.
  return Math.abs(precise - value) <=
      Math.min(Number.EPSILON * Math.max(1, Math.abs(value)), 1e-10)
    ? precise
    : value
}

const roundedTo = (value: number, format: Format): number => {
  if (!Number.isFinite(value)) return value
  const formatter = formatterOf("en-US", {
    ...format,
    signDisplay: "auto",
    currencySign: "standard",
    notation: format.notation === "compact" ? "standard" : format.notation,
    useGrouping: false
  })
  const text = formatter.format(value)
  const parsed = parseNumber(text, "en-US", format)
  return parsed !== null && formatter.format(parsed) === text ? parsed : value
}

export const rounded = (value: number, format?: Format): number =>
  hasRounding(format) ? roundedTo(value, format) : value

const decimal = (value: number): BigDecimal.BigDecimal =>
  // The consumer's own arithmetic can leave noise, as `0.1 + 0.2` does.
  BigDecimal.fromNumberUnsafe(withoutFloatNoise(value))

// `amount` steps of `size` from `from`, added as decimals. On a grid the
// result is the last tick on the way, or the nearest one.
export const stepped = (
  from: number,
  amount: number,
  size: number,
  grid?: { readonly base: number; readonly nearest: boolean } | undefined
): number => {
  if (!Number.isFinite(from)) return from
  const step = decimal(Math.sign(amount) * size)
  const asked = BigDecimal.sum(decimal(from), BigDecimal.multiply(decimal(amount), decimal(size)))
  if (grid === undefined || BigDecimal.sign(step) === 0) return BigDecimal.toNumberUnsafe(asked)
  const target = grid.nearest ? BigDecimal.sum(asked, BigDecimal.multiply(step, decimal(0.5))) : asked
  const past = BigDecimal.remainderUnsafe(BigDecimal.subtract(target, decimal(grid.base)), step)
  const tick = BigDecimal.subtract(target, past)
  // The remainder has the sign of the distance from the base, so on the far
  // side of the base the tick found is one step too far.
  return BigDecimal.toNumberUnsafe(
    BigDecimal.sign(past) * BigDecimal.sign(step) < 0 ? BigDecimal.subtract(tick, step) : tick
  )
}

export interface Range {
  readonly min: number | undefined
  readonly max: number | undefined
  readonly format: Format | undefined
}

export const lowest = (range: Range): number => range.min ?? Number.MIN_SAFE_INTEGER
export const highest = (range: Range): number => range.max ?? Number.MAX_SAFE_INTEGER

export const validated = (value: number, range: Range, clamps: boolean): number => {
  const within = (value: number): number => clamps ? clamp(value, lowest(range), highest(range)) : value
  // Clamped before rounding and again after it, as rounding can push a value
  // back out of a fractional bound.
  return within(rounded(within(value), range.format))
}
