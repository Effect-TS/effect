import * as DateTime from "../../../DateTime.ts"
import * as Schema from "../../../Schema.ts"
import * as Command from "../../Command.ts"
import * as Html from "../../html/Html.ts"
import * as Renderer from "../../Renderer.ts"
import { FocusWithin } from "./focus.ts"
import { cached, formatNumber, type Locale } from "./number.ts"

export const CalendarDate = Schema.Union([
  Schema.DateTimeUtc,
  Schema.DateTimeZoned
])

export const CalendarLocale = Schema.Union([
  Schema.String,
  Schema.Array(Schema.String)
])

export const CalendarSystem = Schema.Literals(["gregory", "persian"])

// `undefined` is `"gregory"`.
export type CalendarSystem = typeof CalendarSystem.Type | undefined

const CalendarWeekdayNumber = Schema.Literals([0, 1, 2, 3, 4, 5, 6])

export type CalendarWeekdayNumber = typeof CalendarWeekdayNumber.Type

export interface CalendarWeekdayName {
  readonly short: string
  readonly long: string
}

export const CalendarGridKey = Schema.Literals([
  "previousDay",
  "nextDay",
  "previousWeek",
  "nextWeek",
  "startOfWeek",
  "endOfWeek",
  "previousMonth",
  "nextMonth",
  "previousYear",
  "nextYear"
])

export type CalendarGridKey = typeof CalendarGridKey.Type

export const CalendarGridPropsFields = {
  month: CalendarDate,
  today: CalendarDate,
  min: Schema.optional(CalendarDate),
  max: Schema.optional(CalendarDate),
  unavailable: Schema.optional(Schema.Array(CalendarDate)),
  months: Schema.optional(Schema.Number),
  firstDayOfWeek: Schema.optional(CalendarWeekdayNumber),
  locale: Schema.optional(CalendarLocale),
  disabled: Schema.optional(Schema.Boolean),
  readOnly: Schema.optional(Schema.Boolean)
} as const

export const CalendarGridModel = Schema.Struct({
  focusedDay: Schema.NullOr(Schema.DateTimeUtc),
  focused: Schema.Boolean,
  shownMonth: Schema.DateTimeUtc,
  shownMonths: Schema.Number,
  shownCalendar: Schema.optional(CalendarSystem),
  pendingFocus: Schema.NullOr(Schema.DateTimeUtc),
  pickedDay: Schema.NullOr(Schema.DateTimeUtc),
  // The root's CSS `direction` is right-to-left.
  rtl: Schema.Boolean
})

export type CalendarGridModel = typeof CalendarGridModel.Type

type CalendarGridPhase =
  & Pick<CalendarGridModel, "focusedDay" | "focused" | "pendingFocus">
  & { readonly shouldFocus: boolean }

export const CalendarRootRef = Renderer.ref("CalendarRoot")
export const CalendarDayRef = Html.ref("CalendarDay", "button")

const dayMillis = 86_400_000

export const toDay = (date: DateTime.DateTime): DateTime.Utc =>
  DateTime.isUtc(date) && date.epochMilliseconds % dayMillis === 0
    ? date
    : DateTime.removeTime(date)

export const normalizeOptional = (
  date: DateTime.DateTime | null | undefined
): DateTime.Utc | null => date == null ? null : toDay(date)

const addDays = (date: DateTime.Utc, days: number): DateTime.Utc => DateTime.add(date, { days })

const dayOfMonth = (date: DateTime.Utc, calendar: CalendarSystem): number =>
  calendar === "persian"
    ? Number(DateTime.formatIntl(date, formatterOf("en", { calendar, day: "numeric" })))
    : DateTime.getPartUtc(date, "day")

export const startOfMonth = (
  date: DateTime.DateTime,
  calendar?: CalendarSystem
): DateTime.Utc => {
  const day = toDay(date)
  return addDays(day, 1 - dayOfMonth(day, calendar))
}

// The day of the month is kept, or clamped to the last one.
export const addMonths = (
  date: DateTime.Utc,
  months: number,
  calendar: CalendarSystem
): DateTime.Utc => {
  if (calendar !== "persian") return DateTime.add(date, { months })
  // Mean-length months from the middle of this one end near the middle of the
  // target, whatever the lengths in between.
  const middle = addDays(startOfMonth(date, calendar), 15 + Math.round(months * 30.43685))
  return withDayOf(middle, date, calendar)
}

// The day of `month`'s month with `day`'s day number, or its last day.
const withDayOf = (
  month: DateTime.Utc,
  day: DateTime.Utc,
  calendar: CalendarSystem
): DateTime.Utc => {
  const monthStart = startOfMonth(month, calendar)
  const date = addDays(monthStart, dayOfMonth(day, calendar) - 1)
  const start = startOfMonth(date, calendar)
  return sameDay(start, monthStart) ? date : addDays(start, -1)
}

export const monthCount = (months: number | undefined): number => Math.max(1, Math.floor(months ?? 1)) || 1

export const dateKey = (date: DateTime.Utc): string => DateTime.formatIsoDateUtc(date)

export const sameDay = (a: DateTime.Utc, b: DateTime.Utc): boolean => DateTime.Equivalence(a, b)

export const isOutOfRange = (
  date: DateTime.Utc,
  min: DateTime.Utc | null,
  max: DateTime.Utc | null
): boolean =>
  (min !== null && DateTime.isLessThan(date, min)) ||
  (max !== null && DateTime.isGreaterThan(date, max))

// Whole months, from the first day of the first to the last day of the last.
export interface CalendarWindow {
  readonly monthStart: DateTime.Utc
  readonly monthEnd: DateTime.Utc
}

export const windowOf = (
  monthStart: DateTime.Utc,
  months: number,
  calendar?: CalendarSystem
): CalendarWindow => ({
  monthStart,
  monthEnd: addDays(addMonths(monthStart, months, calendar), -1)
})

export const inWindow = (
  window: CalendarWindow,
  date: DateTime.Utc
): boolean => !isOutOfRange(date, window.monthStart, window.monthEnd)

// A day of another shown month that this grid renders as a disabled copy.
export const isCopy = (
  window: CalendarWindow,
  grid: CalendarWindow,
  date: DateTime.Utc
): boolean => !inWindow(grid, date) && inWindow(window, date)

const clampDate = (
  date: DateTime.Utc,
  min: DateTime.Utc | null,
  max: DateTime.Utc | null
): DateTime.Utc => {
  const lower = min === null ? date : DateTime.max(date, min)
  return max === null ? lower : DateTime.min(lower, max)
}

export const canStepMonth = (
  { max, min, monthEnd, monthStart }: FocusContext,
  months: -1 | 1
): boolean =>
  months < 0
    ? min === null || DateTime.isGreaterThan(monthStart, min)
    : max === null || DateTime.isLessThan(monthEnd, max)

export const focusDay = (date: DateTime.Utc) =>
  FocusWithin.make({
    ref: CalendarDayRef.at(dateKey(date)),
    within: CalendarRootRef
  }).pipe(
    Command.asNoop
  )

interface LocaleWithWeekInfo extends Intl.Locale {
  readonly getWeekInfo?: (() => { readonly firstDay: number }) | undefined
  readonly weekInfo?: { readonly firstDay: number } | undefined
}

const formatters = new Map<string, Intl.DateTimeFormat>()

export const formatterOf = (
  locale: Locale,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat =>
  cached(
    formatters,
    { locale, options },
    () =>
      new Intl.DateTimeFormat(
        locale as string | Array<string> | undefined,
        // Labels follow the grid's calendar, not the locale's default one.
        { ...options, calendar: options.calendar ?? "gregory", timeZone: "UTC" }
      )
  )

const weekStarts = new Map<string, CalendarWeekdayNumber>()

export const firstDayOfWeek = (locale: Locale): CalendarWeekdayNumber =>
  cached(weekStarts, { locale }, () => {
    try {
      // `supportedLocalesOf` keeps a `-u-fw-` override that a resolved locale
      // drops.
      const loc = new Intl.Locale(
        Intl.DateTimeFormat.supportedLocalesOf(
          locale as string | Array<string> | undefined
        )[0] ?? formatterOf(locale, {}).resolvedOptions().locale
      ) as LocaleWithWeekInfo
      const info = typeof loc.getWeekInfo === "function"
        ? loc.getWeekInfo()
        : loc.weekInfo
      const firstDay = info?.firstDay
      if (typeof firstDay === "number" && firstDay >= 1 && firstDay <= 7) {
        return (firstDay % 7) as CalendarWeekdayNumber
      }
    } catch {
      // Fall back to Monday when Intl.Locale week info is unavailable.
    }
    return 1
  })

const startOfWeek = (
  date: DateTime.Utc,
  weekStartsOn: CalendarWeekdayNumber
): DateTime.Utc => DateTime.startOf(date, "week", { weekStartsOn })

const endOfWeek = (
  date: DateTime.Utc,
  weekStartsOn: CalendarWeekdayNumber
): DateTime.Utc => DateTime.removeTime(DateTime.endOf(date, "week", { weekStartsOn }))

export const weeksOfMonth = (
  { monthEnd, monthStart }: CalendarWindow,
  weekStartsOn: CalendarWeekdayNumber
): ReadonlyArray<ReadonlyArray<DateTime.Utc>> => {
  const last = endOfWeek(monthEnd, weekStartsOn)
  const weeks: Array<Array<DateTime.Utc>> = []
  let day = startOfWeek(monthStart, weekStartsOn)
  while (DateTime.isLessThanOrEqualTo(day, last)) {
    const week: Array<DateTime.Utc> = []
    for (let i = 0; i < 7; i++) {
      week.push(day)
      day = addDays(day, 1)
    }
    weeks.push(week)
  }
  return weeks
}

// 2023-01-01 is a Sunday in UTC (weekDay === 0).
const referenceSunday = DateTime.makeUnsafe("2023-01-01T00:00:00Z")

const weekdays = new Map<string, ReadonlyArray<CalendarWeekdayName>>()

export const weekdayNames = (
  locale: Locale,
  weekStartsOn: CalendarWeekdayNumber
): ReadonlyArray<CalendarWeekdayName> =>
  cached(weekdays, { locale, weekStartsOn }, () => {
    const shortFmt = formatterOf(locale, { weekday: "short" })
    const longFmt = formatterOf(locale, { weekday: "long" })
    return Array.from({ length: 7 }, (_, i) => {
      const day = DateTime.add(referenceSunday, {
        days: (weekStartsOn + i) % 7
      })
      return {
        short: DateTime.formatIntl(day, shortFmt),
        long: DateTime.formatIntl(day, longFmt)
      }
    })
  })

export const formatMonthTitle = (
  monthStart: DateTime.Utc,
  locale: Locale,
  calendar: CalendarSystem
): string =>
  DateTime.formatIntl(
    monthStart,
    formatterOf(locale, { calendar, month: "long", year: "numeric" })
  )

// A date format would add a suffix in some locales, such as "21日".
export const formatDayNumber = (
  date: DateTime.DateTime,
  locale: Locale,
  calendar: CalendarSystem
): string => formatNumber(dayOfMonth(toDay(date), calendar), locale)

export const fullDateFormatter = (
  locale: Locale,
  calendar: CalendarSystem
): Intl.DateTimeFormat =>
  formatterOf(locale, {
    calendar,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric"
  })

export const gridKeyOf = (
  key: string,
  shift: boolean,
  rtl: boolean
): CalendarGridKey | undefined => {
  if (key === "PageUp") return shift ? "previousYear" : "previousMonth"
  if (key === "PageDown") return shift ? "nextYear" : "nextMonth"
  if (shift) return undefined
  if (key === "ArrowLeft") return rtl ? "nextDay" : "previousDay"
  if (key === "ArrowRight") return rtl ? "previousDay" : "nextDay"
  if (key === "ArrowUp") return "previousWeek"
  if (key === "ArrowDown") return "nextWeek"
  if (key === "Home") return "startOfWeek"
  if (key === "End") return "endOfWeek"
  return undefined
}

const steps: Record<
  Exclude<CalendarGridKey, "startOfWeek" | "endOfWeek">,
  { readonly days: number } | { readonly months: number }
> = {
  previousDay: { days: -1 },
  nextDay: { days: 1 },
  previousWeek: { days: -7 },
  nextWeek: { days: 7 },
  previousMonth: { months: -1 },
  nextMonth: { months: 1 },
  previousYear: { months: -12 },
  nextYear: { months: 12 }
}

const step = (
  date: DateTime.Utc,
  by: typeof steps[keyof typeof steps],
  calendar: CalendarSystem
): DateTime.Utc => "days" in by ? addDays(date, by.days) : addMonths(date, by.months, calendar)

export const moveDate = (
  date: DateTime.Utc,
  move: CalendarGridKey,
  { calendar, max, min, weekStartsOn }: FocusContext
): DateTime.Utc => {
  const raw = move === "startOfWeek"
    ? startOfWeek(date, weekStartsOn)
    : move === "endOfWeek"
    ? endOfWeek(date, weekStartsOn)
    : step(date, steps[move], calendar)
  const clamped = clampDate(raw, min, max)
  // An empty range (`min` after `max`) has no day to move to.
  return isOutOfRange(clamped, min, max) ? date : clamped
}

const neverUnavailable = () => false

export const makeUnavailable = (
  dates: ReadonlyArray<DateTime.DateTime> | undefined
): (date: DateTime.Utc) => boolean => {
  if (dates === undefined || dates.length === 0) return neverUnavailable
  const days = new Set(dates.map((date) => toDay(date).epochMilliseconds))
  return (date) => days.has(date.epochMilliseconds)
}

interface FocusContext extends CalendarWindow {
  readonly months: number
  readonly calendar: CalendarSystem
  readonly weekStartsOn: CalendarWeekdayNumber
  readonly preferred: DateTime.Utc | null
  readonly today: DateTime.Utc
  readonly min: DateTime.Utc | null
  readonly max: DateTime.Utc | null
  readonly unavailable: (date: DateTime.Utc) => boolean
}

const shown = (
  context: FocusContext,
  date: DateTime.Utc | null
): DateTime.Utc | null =>
  date !== null &&
    inWindow(context, date) &&
    !isOutOfRange(date, context.min, context.max)
    ? date
    : null

const clampedShown = (
  context: FocusContext,
  date: DateTime.Utc
): DateTime.Utc | null => shown(context, clampDate(date, context.min, context.max))

const focusInWindow = (
  context: FocusContext,
  previousFocusedDay: DateTime.Utc | null
): DateTime.Utc | null =>
  shown(context, context.preferred) ??
    (previousFocusedDay === null ? null : clampedShown(
      context,
      withDayOf(
        clampDate(previousFocusedDay, context.monthStart, context.monthEnd),
        previousFocusedDay,
        context.calendar
      )
    )) ??
    shown(context, context.today) ??
    clampedShown(context, context.monthStart)

const rendered = (
  context: FocusContext,
  date: DateTime.Utc | null
): DateTime.Utc | null =>
  date !== null &&
    !isOutOfRange(
      date,
      startOfWeek(context.monthStart, context.weekStartsOn),
      endOfWeek(context.monthEnd, context.weekStartsOn)
    ) &&
    !isOutOfRange(date, context.min, context.max)
    ? date
    : null

// Fall back to a rendered outside day when no shown month has a day in range.
const focusInGrid = (
  context: FocusContext,
  previousFocusedDay: DateTime.Utc | null
): DateTime.Utc | null =>
  focusInWindow(context, previousFocusedDay) ??
    rendered(context, clampDate(context.monthStart, context.min, context.max))

export const syncMonthPhase = (
  model: CalendarGridModel,
  context: FocusContext
): CalendarGridPhase => {
  const sameStart = sameDay(model.shownMonth, context.monthStart)
  if (sameStart && model.shownMonths === context.months) {
    return {
      focusedDay: model.focusedDay,
      focused: model.focused,
      pendingFocus: model.pendingFocus,
      shouldFocus: false
    }
  }
  if (model.pendingFocus !== null && inWindow(context, model.pendingFocus)) {
    const target = clampedShown(context, model.pendingFocus) ??
      focusInGrid(context, model.focusedDay)
    return {
      focusedDay: target,
      focused: model.focused && target !== null,
      pendingFocus: null,
      shouldFocus: target !== null
    }
  }
  const day = model.focusedDay
  // Only `months` changed, and both windows show the day in the same grid:
  // the grid of an outside day is the nearest shown month's.
  const kept = day !== null &&
    sameStart &&
    rendered(context, day) !== null &&
    DateTime.isLessThan(
      day,
      addMonths(
        context.monthStart,
        Math.min(model.shownMonths, context.months),
        context.calendar
      )
    )
  // If the button was removed, prefer the same day when only `months` changed.
  const focusedDay = day === null || kept
    ? day
    : (sameStart ? shown(context, day) : null) ?? focusInGrid(context, day)
  const focused = model.focused && focusedDay !== null
  return {
    focusedDay,
    focused,
    pendingFocus: null,
    shouldFocus: focused && !kept
  }
}

// The first available shown day after `from`, else the last one before it.
const nearestAvailable = (
  context: FocusContext,
  from: DateTime.Utc
): DateTime.Utc | null => {
  let before: DateTime.Utc | null = null
  for (
    let day = context.monthStart;
    DateTime.isLessThanOrEqualTo(day, context.monthEnd);
    day = addDays(day, 1)
  ) {
    if (isOutOfRange(day, context.min, context.max) || context.unavailable(day)) continue
    if (DateTime.isGreaterThan(day, from)) return day
    before = day
  }
  return before
}

export const tabStopOf = (
  focusedDay: DateTime.Utc | null,
  picked: DateTime.Utc | null,
  focused: boolean,
  context: FocusContext
): DateTime.Utc | null => {
  const isPreferred = (day: DateTime.Utc) => context.preferred !== null && sameDay(day, context.preferred)
  const stop = rendered(
    context,
    !focused && picked !== null && isPreferred(picked) ? picked : focusedDay
  ) ?? focusInGrid(context, focusedDay)
  return stop === null || focused || !context.unavailable(stop) || isPreferred(stop)
    ? stop
    : nearestAvailable(context, stop) ?? stop
}
