import { assert, describe, it } from "@effect/vitest"
import { DateTime, Effect, Layer, Schema } from "effect"
import type { Component, Mount, View } from "effect/ui"
import { UiSchema, View as V } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay, HtmlScene, TestHtmlHost } from "effect/ui/html/testing"
import { Calendar, CalendarEvents, type CalendarProps, DirectionProvider } from "effect/ui/kit"
import { Locator, Story, TestHost } from "effect/ui/testing"

type Parts = Component.Headless.Parts<typeof Calendar>
type H = View.Helper<never, CalendarProps> & View.Tags<Html.Elements, never>

const utc = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso + "T00:00:00Z")
const iso = (date: DateTime.Utc): string => DateTime.formatIsoDateUtc(date)

const consumer = <B extends { attr(name: string, value: string): B }>(
  builder: B,
  attrs: Record<string, string>
) =>
  Object.entries(attrs).reduce(
    (b, [name, value]) => b.attr(name, value),
    builder
  )

const ownedDay = {
  type: "submit",
  tabindex: "4",
  disabled: "",
  "aria-label": "Custom day",
  "aria-disabled": "true",
  "aria-current": "step",
  "data-selected": "x",
  "data-today": "x",
  "data-outside-month": "x",
  "data-unavailable": "x",
  "data-disabled": "x",
  "data-focused": "x"
}

const standIn = {
  elements: Html,
  view: (calendar: Parts, h: H) => {
    const [month] = calendar.months
    return calendar.root(
      consumer(h.div.class("root"), {
        "data-disabled": "x",
        "data-readonly": "x",
        "data-keep": "yes"
      })
    ).children(
      month.heading(
        consumer(h.h2.class("heading"), {
          id: "mine",
          "aria-live": "assertive",
          "data-disabled": "x",
          "data-readonly": "x"
        })
      ).children(month.title),
      calendar.previous(
        consumer(h.button.class("prev"), {
          type: "submit",
          disabled: "",
          "aria-disabled": "true",
          "data-disabled": "x"
        })
      ).children("‹"),
      calendar.next(
        consumer(h.button.class("next"), {
          type: "submit",
          disabled: "",
          "aria-disabled": "true",
          "data-disabled": "x"
        })
      ).children("›"),
      month.grid(
        consumer(h.table.class("grid"), {
          role: "presentation",
          "aria-labelledby": "elsewhere",
          "aria-disabled": "true",
          "aria-readonly": "true",
          "data-disabled": "x",
          "data-readonly": "x"
        })
      ).children(
        h.thead(
          h.tr(
            ...calendar.weekdays.map((weekday, index) =>
              calendar.weekday({
                element: consumer(h.th.class("weekday-" + index), {
                  scope: "row",
                  abbr: "Wrong"
                }),
                index
              }).children(weekday.short)
            )
          )
        ),
        h.tbody(
          ...month.weeks.map((week) =>
            h.tr(
              ...week.map((date) => {
                const key = iso(date)
                return month.cell({
                  element: consumer(h.td.class("cell-" + key), {
                    role: "cell",
                    "aria-selected": "mixed"
                  }),
                  date
                }).children(
                  month.day({
                    element: consumer(
                      h.button.class("day-" + key).attr("data-custom", key),
                      ownedDay
                    ),
                    date
                  }).children(String(DateTime.getPartUtc(date, "day")))
                )
              })
            )
          )
        )
      )
    )
  }
}

const loc = (name: string) => Locator.attr("class", name)
const dayLoc = (date: string) => loc("day-" + date)
const cellLoc = (date: string) => loc("cell-" + date)

const baseProps = (extra: Partial<CalendarProps> = {}): CalendarProps => ({
  value: utc("2026-11-15"),
  month: utc("2026-11-01"),
  today: utc("2026-11-26"),
  locale: "en-US",
  ...extra
})

type Issued = Mount.Issued<unknown, never, never, unknown>
type Rendered = { readonly get: (locator: Locator.Locator) => Locator.Node }
const mountOf = (scene: Rendered, locator: Locator.Locator): Issued =>
  (scene.get(locator) as unknown as View.Element<unknown>).owned?.find((
    layer
  ) => layer.mount !== undefined)?.mount as unknown as Issued

const makeScene = (initial: CalendarProps = baseProps()) =>
  HtmlScene.make(Calendar, initial, standIn).pipe(
    Effect.map((scene) => {
      scene.expectMount(mountOf(scene, loc("root")))
      return scene
    })
  )

type Scene = Effect.Success<ReturnType<typeof makeScene>>

const owns = (
  scene: Scene,
  locator: Locator.Locator,
  expected: Record<string, string | undefined>
) => {
  const attrs = scene.get(locator).attrs ?? {}
  for (const [name, value] of Object.entries(expected)) {
    assert.strictEqual(attrs[name], value, name)
  }
}

const focused = (scene: Scene): ReadonlyArray<string> =>
  scene.current.pending.map(({ command }) => {
    scene.resolve(command as never, { found: true } as never)
    return (command.args as { readonly ref: { readonly key: string } }).ref.key
      .replace(/^CalendarDay\[(.*)\]$/, "$1")
  })

const syncMonth = (scene: Scene, next: CalendarProps) => {
  scene.props(next)
  const sub = scene.subscriptions.find((key) => key.startsWith("syncedMonth"))
  if (sub !== undefined) {
    scene.subscription(sub, { _tag: "SyncedMonth" } as never)
  }
  // A focused day parks focus on the root before its month goes.
  const park = scene.current.pending.find(({ command }) =>
    (command.args as { readonly ref: { readonly key: string } }).ref.key ===
      "CalendarRoot"
  )
  if (park !== undefined) {
    scene.resolve(park.command as never, { found: true } as never)
  }
  return scene
}

describe("Calendar", () => {
  it.effect("parts carry roles, ARIA, data attributes, part values, and override consumer-owned attributes", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene(
        baseProps({
          min: utc("2026-11-05"),
          max: utc("2026-11-28"),
          unavailable: [utc("2026-11-18")],
          firstDayOfWeek: 1
        })
      )

      scene.parts((calendar) => {
        const [month] = calendar.months
        assert.strictEqual(calendar.months.length, 1)
        assert.strictEqual(iso(month.month), "2026-11-01")
        assert.strictEqual(month.title, "November 2026")
        assert.strictEqual(calendar.weekdays.length, 7)
        assert.strictEqual(calendar.weekdays[0]!.long, "Monday")
        assert.strictEqual(calendar.weekdays[6]!.long, "Sunday")
        // Nov 2026 starting Monday: Oct 26 .. Dec 6 (6 weeks)
        assert.strictEqual(month.weeks.length, 6)
        assert.strictEqual(iso(month.weeks[0]![0]!), "2026-10-26")
        assert.strictEqual(iso(month.weeks[5]![6]!), "2026-12-06")
      })

      const headingId = scene.get(loc("heading")).attrs!.id!
      assert.notStrictEqual(headingId, "mine")

      owns(scene, loc("root"), {
        class: "root",
        "data-keep": "yes",
        "data-disabled": undefined,
        "data-readonly": undefined
      })
      owns(scene, loc("heading"), {
        class: "heading",
        id: headingId,
        "aria-live": "polite",
        "data-disabled": undefined,
        "data-readonly": undefined
      })
      // min is Nov 5 and max is Nov 28, so both previous and next are disabled
      owns(scene, loc("prev"), {
        type: "button",
        disabled: "",
        "aria-disabled": undefined,
        "aria-label": "Previous month",
        "data-disabled": ""
      })
      owns(scene, loc("next"), {
        type: "button",
        disabled: "",
        "aria-disabled": undefined,
        "aria-label": "Next month",
        "data-disabled": ""
      })
      owns(scene, loc("grid"), {
        role: "grid",
        "aria-labelledby": "elsewhere " + headingId,
        "aria-disabled": undefined,
        "aria-readonly": undefined,
        "data-disabled": undefined,
        "data-readonly": undefined
      })
      owns(scene, loc("weekday-0"), { scope: "col", abbr: "Monday" })
      owns(scene, loc("weekday-6"), { scope: "col", abbr: "Sunday" })

      owns(scene, cellLoc("2026-11-15"), {
        role: "gridcell",
        "aria-selected": "true"
      })
      owns(scene, dayLoc("2026-11-15"), {
        type: "button",
        tabindex: "0",
        disabled: undefined,
        "aria-label": "Sunday, November 15, 2026",
        "aria-disabled": undefined,
        "aria-current": undefined,
        "data-selected": "",
        "data-today": undefined,
        "data-outside-month": undefined,
        "data-unavailable": undefined,
        "data-disabled": undefined,
        "data-focused": undefined,
        "data-custom": "2026-11-15"
      })

      owns(scene, cellLoc("2026-11-26"), {
        role: "gridcell",
        "aria-selected": "false"
      })
      owns(scene, dayLoc("2026-11-26"), {
        tabindex: "-1",
        "aria-current": "date",
        "data-today": "",
        "data-selected": undefined
      })

      owns(scene, dayLoc("2026-10-26"), {
        disabled: "",
        tabindex: "-1",
        "aria-disabled": undefined,
        "data-outside-month": "",
        "data-disabled": ""
      })

      owns(scene, dayLoc("2026-11-29"), {
        disabled: "",
        tabindex: "-1",
        "data-disabled": "",
        "data-outside-month": undefined
      })

      owns(scene, dayLoc("2026-11-18"), {
        disabled: undefined,
        "aria-disabled": "true",
        "data-unavailable": "",
        "data-disabled": undefined
      })

      scene.focus(dayLoc("2026-11-20"))
      owns(scene, dayLoc("2026-11-20"), { "data-focused": "", tabindex: "0" })
      owns(scene, dayLoc("2026-11-15"), {
        "data-focused": undefined,
        tabindex: "-1"
      })
      // Blurring keeps the roving tab stop on the last focused day, not `value`
      scene.blur(dayLoc("2026-11-20"))
      owns(scene, dayLoc("2026-11-20"), {
        "data-focused": undefined,
        tabindex: "0"
      })
      owns(scene, dayLoc("2026-11-15"), { tabindex: "-1" })
      // An accepted non-focusing pick becomes the tab stop once focus leaves
      scene.focus(dayLoc("2026-11-20"))
      scene.click(dayLoc("2026-11-21")).emitted(
        CalendarEvents.Picked({ date: utc("2026-11-21") })
      )
      scene.props(
        baseProps({
          value: utc("2026-11-21"),
          min: utc("2026-11-05"),
          max: utc("2026-11-28"),
          firstDayOfWeek: 1
        })
      )
      owns(scene, dayLoc("2026-11-20"), { "data-focused": "", tabindex: "0" })
      scene.blur(dayLoc("2026-11-20"))
      owns(scene, dayLoc("2026-11-21"), { tabindex: "0" })
      owns(scene, dayLoc("2026-11-20"), { tabindex: "-1" })

      // Default firstDayOfWeek comes from the locale, including a `-u-fw-` override
      const us = yield* makeScene(baseProps({ locale: "en-US" }))
      us.parts((cal) => assert.strictEqual(cal.weekdays[0]!.long, "Sunday"))
      const fw = yield* makeScene(baseProps({ locale: "en-US-u-fw-mon" }))
      fw.parts((cal) => assert.strictEqual(cal.weekdays[0]!.long, "Monday"))
      // Labels use the grid's Gregorian months, in the locale's digits
      const fa = yield* makeScene(baseProps({ locale: "fa-IR" }))
      fa.parts((cal) => assert.include(cal.months[0].title, "۲۰۲۶"))
      // Japanese dates write the day as "26日"; a zoned date keeps its own day
      const ja = yield* makeScene(baseProps({ locale: "ja-JP" }))
      const zoned = DateTime.makeZonedUnsafe("2026-11-27T02:00:00Z", { timeZone: "America/Los_Angeles" })
      ja.parts((cal) => assert.strictEqual(cal.dayNumber(zoned), "26"))

      const h = V.makeHelper<never, {}, Html.Elements>({}, Html)
      const p = Story.parts(Calendar, {
        model: {
          focusedDay: null,
          focused: false,
          shownMonth: utc("2026-11-01"),
          shownMonths: 1,
          pendingFocus: null,
          pickedDay: null,
          rtl: false
        },
        props: baseProps()
      })
      assert.throws(() => p.weekday({ element: h.th, index: 7 }))
      assert.throws(() => p.weekday({ element: h.th, index: -1 }))
      assert.throws(() => p.months[0].day({ element: h.div as never, date: utc("2026-11-15") }))
      assert.throws(() => p.previous(h.div as never))
      assert.throws(() => p.months[0].grid(h.div as never))
    }))

  it.effect("emits Picked and RequestedMonth, and moves focus on month change", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene(
        baseProps({
          value: null,
          month: utc("2026-01-15"),
          today: utc("2026-01-10"),
          min: utc("2025-12-31"),
          max: utc("2026-02-01")
        })
      )

      // Initial tab stop is today when value is null
      owns(scene, dayLoc("2026-01-10"), { tabindex: "0" })

      scene.click(dayLoc("2026-01-31")).emitted(
        CalendarEvents.Picked({ date: utc("2026-01-31") })
      )

      scene.click(loc("prev")).emitted(
        CalendarEvents.RequestedMonth({ month: utc("2025-12-01") })
      )
      scene.click(loc("next")).emitted(
        CalendarEvents.RequestedMonth({ month: utc("2026-02-01") })
      )

      // Preserve the day of the month, clamping to February's last day.
      scene.focus(dayLoc("2026-01-31"))
      syncMonth(
        scene,
        baseProps({
          value: null,
          month: utc("2026-02-01"),
          today: utc("2026-01-10")
        })
      )
      owns(scene, dayLoc("2026-02-28"), { tabindex: "0" })
      assert.deepStrictEqual(focused(scene), ["2026-02-28"])

      // Changing month to one containing value moves focus stop to value
      syncMonth(
        scene,
        baseProps({
          value: utc("2026-03-12"),
          month: utc("2026-03-01"),
          today: utc("2026-01-10")
        })
      )
      owns(scene, dayLoc("2026-03-12"), { tabindex: "0" })
      assert.deepStrictEqual(focused(scene), ["2026-03-12"])

      // A focused trailing day moves to the new month's value, like any other day.
      syncMonth(
        scene.focus(dayLoc("2026-04-01")),
        baseProps({
          value: utc("2026-04-20"),
          month: utc("2026-04-01"),
          today: utc("2026-01-10")
        })
      )
      assert.deepStrictEqual(focused(scene), ["2026-04-20"])
    }))

  it.effect("handles every APG grid key, RTL swap, cross-month requests (accepted and refused), and min/max clamping", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene(
        baseProps({
          value: null,
          month: utc("2026-11-01"),
          today: utc("2026-11-15"),
          firstDayOfWeek: 0
        })
      )

      scene.focus(dayLoc("2026-11-15"))

      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-15"), "ArrowRight")
            .expectDefaultPrevented()
        ),
        ["2026-11-16"]
      )
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-16"), "ArrowLeft")
            .expectDefaultPrevented()
        ),
        ["2026-11-15"]
      )
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-15"), "ArrowDown")
            .expectDefaultPrevented()
        ),
        ["2026-11-22"]
      )
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-22"), "ArrowUp")
            .expectDefaultPrevented()
        ),
        ["2026-11-15"]
      )

      scene.focus(dayLoc("2026-11-18"))
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-18"), "Home").expectDefaultPrevented()
        ),
        ["2026-11-15"]
      )
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-18"), "End").expectDefaultPrevented()
        ),
        ["2026-11-21"]
      )

      scene.focus(dayLoc("2026-11-15"))
      scene.keydown(dayLoc("2026-11-15"), "ArrowRight", { alt: true })
        .expectIgnored().expectDefaultPrevented(false)
      scene.keydown(dayLoc("2026-11-15"), "Enter")
        .expectIgnored().expectDefaultPrevented(false)

      scene.shared(DirectionProvider, { direction: "rtl" })
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-15"), "ArrowLeft")
            .expectDefaultPrevented()
        ),
        ["2026-11-16"]
      )
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayLoc("2026-11-16"), "ArrowRight")
            .expectDefaultPrevented()
        ),
        ["2026-11-15"]
      )
      scene.shared(DirectionProvider, { direction: "ltr" })

      // Leaving shown month: consumer refuses -> focus stays in shown month
      scene.focus(dayLoc("2026-11-30"))
      scene.keydown(dayLoc("2026-11-30"), "ArrowRight")
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-12-01") }))
      assert.deepStrictEqual(focused(scene), [])
      owns(scene, dayLoc("2026-11-30"), { tabindex: "0", "data-focused": "" })

      // PageDown -> consumer accepts -> focus lands on target day in Dec
      scene.keydown(dayLoc("2026-11-30"), "PageDown")
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-12-01") }))
      syncMonth(
        scene,
        baseProps({
          value: null,
          month: utc("2026-12-01"),
          today: utc("2026-11-15"),
          firstDayOfWeek: 0
        })
      )
      assert.deepStrictEqual(focused(scene), ["2026-12-30"])
      owns(scene, dayLoc("2026-12-30"), { tabindex: "0" })

      scene.keydown(dayLoc("2026-12-30"), "PageUp")
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-11-01") }))
      scene.keydown(dayLoc("2026-12-30"), "PageUp", { shift: true })
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2025-12-01") }))
      scene.keydown(dayLoc("2026-12-30"), "PageDown", { shift: true })
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2027-12-01") }))

      // Min/max clamping keeps focus within bounds without leaving month
      const bounded = yield* makeScene(
        baseProps({
          value: null,
          month: utc("2026-11-01"),
          today: utc("2026-11-15"),
          min: utc("2026-11-10"),
          max: utc("2026-11-20")
        })
      )
      bounded.focus(dayLoc("2026-11-15"))
      assert.deepStrictEqual(
        focused(bounded.keydown(dayLoc("2026-11-15"), "ArrowDown")),
        ["2026-11-20"]
      )
      bounded.keydown(dayLoc("2026-11-20"), "ArrowRight")
      assert.deepStrictEqual(bounded.current.emitted, [])
      assert.deepStrictEqual(focused(bounded), [])
      assert.deepStrictEqual(
        focused(bounded.keydown(dayLoc("2026-11-20"), "PageUp")),
        ["2026-11-10"]
      )
      assert.deepStrictEqual(bounded.current.emitted, [])

      // With no day of the shown month in range, a rendered day in range is the tab stop
      const later = yield* makeScene(
        baseProps({ value: null, firstDayOfWeek: 0, min: utc("2026-12-01") })
      )
      owns(later, dayLoc("2026-12-01"), { tabindex: "0" })
    }))

  it.effect("unavailable days stay focusable and reachable by arrow keys, and never emit Picked", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene(
        baseProps({
          value: null,
          today: utc("2026-11-15"),
          unavailable: [utc("2026-11-16")]
        })
      )

      scene.focus(dayLoc("2026-11-15"))
      assert.deepStrictEqual(
        focused(scene.keydown(dayLoc("2026-11-15"), "ArrowRight")),
        ["2026-11-16"]
      )
      scene.focus(dayLoc("2026-11-16"))
      owns(scene, dayLoc("2026-11-16"), { tabindex: "0", "data-focused": "" })

      scene.click(dayLoc("2026-11-16")).expectDefaultPrevented()
      assert.deepStrictEqual(scene.current.emitted, [])
    }))

  it.effect("initial grid tab stop skips unavailable days unless selected or all unavailable", () =>
    Effect.gen(function*() {
      const june = Array.from({ length: 30 }, (_, i) => utc(`2025-06-${String(i + 1).padStart(2, "0")}`))
      const weekends = june.filter((date) => {
        const day = DateTime.getPartUtc(date, "weekDay")
        return day === 0 || day === 6
      })
      const juneProps = (extra: Partial<CalendarProps> = {}) =>
        baseProps({
          value: null,
          month: utc("2025-06-01"),
          min: utc("2025-06-01"),
          today: utc("2025-05-15"),
          unavailable: weekends,
          ...extra
        })

      const scene = yield* makeScene(juneProps())
      owns(scene, dayLoc("2025-06-02"), { tabindex: "0", "aria-disabled": undefined })
      owns(scene, dayLoc("2025-06-01"), { tabindex: "-1", "aria-disabled": "true" })
      scene.focus(dayLoc("2025-06-02"))
      scene.fire(dayLoc("2025-06-02"), "click", { pointerType: "" })
        .emitted(CalendarEvents.Picked({ date: utc("2025-06-02") }))

      // Nearest earlier day when no available day follows
      const tail = yield* makeScene(
        juneProps({ today: utc("2025-06-29"), unavailable: [...weekends, utc("2025-06-30")] })
      )
      owns(tail, dayLoc("2025-06-27"), { tabindex: "0" })

      // Selected value stays the tab stop
      const selected = yield* makeScene(juneProps({ value: utc("2025-06-01") }))
      owns(selected, dayLoc("2025-06-01"), { tabindex: "0", "aria-disabled": "true" })

      // All-unavailable month keeps the fallback tab stop
      const blocked = yield* makeScene(juneProps({ unavailable: june }))
      owns(blocked, dayLoc("2025-06-01"), { tabindex: "0", "aria-disabled": "true" })
    }))

  it.effect("disabled suppresses all interactions, disables buttons natively, and clears focus state", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene(baseProps({ disabled: false }))
      scene.focus(dayLoc("2026-11-15"))
      owns(scene, dayLoc("2026-11-15"), { "data-focused": "" })

      scene.props(baseProps({ disabled: true }))
      owns(scene, loc("root"), { "data-disabled": "" })
      owns(scene, loc("grid"), {
        "aria-disabled": "true",
        "data-disabled": ""
      })
      owns(scene, loc("prev"), { disabled: "", "data-disabled": "" })
      owns(scene, loc("next"), { disabled: "", "data-disabled": "" })
      owns(scene, dayLoc("2026-11-15"), {
        disabled: "",
        tabindex: "-1",
        "data-disabled": "",
        "data-focused": undefined
      })

      scene.fire(dayLoc("2026-11-15"), "click")
      assert.deepStrictEqual(scene.current.emitted, [])
      scene.fire(loc("prev"), "click")
      assert.deepStrictEqual(scene.current.emitted, [])
      scene.fire(loc("next"), "click")
      assert.deepStrictEqual(scene.current.emitted, [])
      scene.fire(dayLoc("2026-11-15"), "focus")
      scene.keydown(dayLoc("2026-11-15"), "ArrowRight").expectIgnored()
      assert.deepStrictEqual(scene.current.emitted, [])
      assert.deepStrictEqual(scene.current.pending, [])

      // Re-enabling after disabledWhileFocused keeps data-focused cleared
      const sub = scene.subscriptions.find((key) => key.startsWith("disabledWhileFocused"))
      if (sub !== undefined) {
        scene.subscription(sub, { _tag: "BlurredDay" } as never)
      }
      scene.props(baseProps({ disabled: false }))
      owns(scene, dayLoc("2026-11-15"), { "data-focused": undefined })
    }))

  it.effect("read-only allows navigation and month requests but suppresses Picked", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene(baseProps({ readOnly: true }))

      owns(scene, loc("root"), { "data-readonly": "" })
      owns(scene, loc("grid"), {
        "aria-readonly": "true",
        "data-readonly": ""
      })

      scene.focus(dayLoc("2026-11-15"))
      assert.deepStrictEqual(
        focused(scene.keydown(dayLoc("2026-11-15"), "ArrowRight")),
        ["2026-11-16"]
      )
      scene.click(loc("next")).emitted(
        CalendarEvents.RequestedMonth({ month: utc("2026-12-01") })
      )

      scene.click(dayLoc("2026-11-16"))
      assert.deepStrictEqual(scene.current.emitted, [])
    }))

  it.effect("Zoned value and today whose UTC day differs from their local day show their local day", () =>
    Effect.gen(function*() {
      // 2026-11-26T02:00:00Z is Nov 25 in America/Los_Angeles (UTC-8)
      const zonedValue = DateTime.makeZonedUnsafe("2026-11-26T02:00:00Z", {
        timeZone: "America/Los_Angeles"
      })
      // 2026-11-26T22:00:00Z is Nov 27 in Pacific/Auckland (UTC+13)
      const zonedToday = DateTime.makeZonedUnsafe("2026-11-26T22:00:00Z", {
        timeZone: "Pacific/Auckland"
      })
      const scene = yield* makeScene({
        value: zonedValue,
        month: zonedValue,
        today: zonedToday,
        locale: "en-US"
      })

      owns(scene, cellLoc("2026-11-25"), { "aria-selected": "true" })
      owns(scene, cellLoc("2026-11-26"), { "aria-selected": "false" })
      owns(scene, dayLoc("2026-11-26"), { "data-today": undefined })
      owns(scene, dayLoc("2026-11-27"), { "data-today": "" })

      scene.click(dayLoc("2026-11-25")).emitted(
        CalendarEvents.Picked({ date: utc("2026-11-25") })
      )
    }))

  it.effect("calendar: \"persian\" shows and navigates Jalali months over the same UTC dates", () =>
    Effect.gen(function*() {
      const persian = (extra: Partial<CalendarProps> = {}) =>
        baseProps({ calendar: "persian", locale: "fa-IR", value: null, ...extra })

      // 30 Esfand 1403, the last day of a leap year
      const scene = yield* makeScene(persian({ month: utc("2025-03-20"), today: utc("2025-03-20") }))
      scene.parts(({ dayNumber, months: [month] }) => {
        assert.strictEqual(iso(month.month), "2025-02-19")
        assert.strictEqual(month.title, "۱۴۰۳ اسفند")
        assert.strictEqual(dayNumber(utc("2025-03-20")), "۳۰")
      })
      owns(scene, dayLoc("2025-03-20"), {
        "aria-label": "۱۴۰۳ اسفند ۳۰, پنجشنبه",
        "data-outside-month": undefined
      })
      owns(scene, dayLoc("2025-03-21"), { "data-outside-month": "" })

      const requests = (month: string) => CalendarEvents.RequestedMonth({ month: utc(month) })
      scene.click(loc("next")).emitted(requests("2025-03-21"))
      scene.focus(dayLoc("2025-03-20"))
      scene.keydown(dayLoc("2025-03-20"), "PageUp").emitted(requests("2025-01-20"))
      // Esfand 1404 has 29 days
      scene.keydown(dayLoc("2025-03-20"), "PageDown", { shift: true }).emitted(requests("2026-02-20"))
      syncMonth(scene, persian({ month: utc("2026-02-20") }))
      assert.deepStrictEqual(focused(scene), ["2026-03-20"])

      // Bounds inside Esfand 1404 (Feb 20 to Mar 20)
      scene.props(persian({ month: utc("2026-03-01"), min: utc("2026-02-25"), max: utc("2026-03-15") }))
      owns(scene, loc("prev"), { disabled: "" })
      owns(scene, loc("next"), { disabled: "" })
    }))

  it.effect("shows multiple consecutive months with one tab stop, disabled duplicate outside days, and cross-grid keyboard navigation", () =>
    Effect.gen(function*() {
      const dayIn = (monthIndex: number, date: string) => loc(`day-${monthIndex}-${date}`)
      const scene = yield* HtmlScene.make(
        Calendar,
        baseProps({
          value: utc("2026-11-15"),
          month: utc("2026-11-01"),
          today: utc("2026-11-26"),
          months: 2,
          firstDayOfWeek: 1
        }),
        {
          elements: Html,
          view: (calendar: Parts, h: H) =>
            calendar.root(h.div.class("root")).children(
              calendar.previous(h.button.class("prev")).children("‹"),
              calendar.next(h.button.class("next")).children("›"),
              ...calendar.months.map((month, monthIndex) =>
                h.section(
                  month.heading(h.h2.class("heading-" + monthIndex)).children(
                    month.title
                  ),
                  month.grid(h.table.class("grid-" + monthIndex)).children(
                    h.tbody(
                      ...month.weeks.map((week) =>
                        h.tr(
                          ...week.map((date) => {
                            const key = iso(date)
                            return month.cell({ element: h.td, date }).children(
                              month.day({
                                element: h.button.class(
                                  `day-${monthIndex}-${key}`
                                ),
                                date
                              }).children(
                                String(DateTime.getPartUtc(date, "day"))
                              )
                            )
                          })
                        )
                      )
                    )
                  )
                )
              )
            )
        }
      ).pipe(
        Effect.map((scene) => {
          scene.expectMount(mountOf(scene, loc("root")))
          return scene
        })
      )

      scene.parts((calendar) =>
        assert.deepStrictEqual(
          calendar.months.map((month) => month.title),
          ["November 2026", "December 2026"]
        )
      )

      const heading1 = scene.get(loc("heading-1")).attrs!.id!
      assert.notStrictEqual(scene.get(loc("heading-0")).attrs!.id, heading1)
      owns(scene, loc("grid-1"), { "aria-labelledby": heading1 })

      // One roving tab stop across both grids
      assert.strictEqual(scene.all(Locator.attr("tabindex", "0")).length, 1)
      owns(scene, dayIn(0, "2026-11-15"), { tabindex: "0" })
      owns(scene, dayIn(0, "2026-10-26"), {
        disabled: undefined,
        "data-outside-month": ""
      })

      // ArrowRight from the last day of month 0 focuses month 1 with no RequestedMonth
      scene.focus(dayIn(0, "2026-11-30"))
      assert.deepStrictEqual(
        focused(
          scene.keydown(dayIn(0, "2026-11-30"), "ArrowRight")
            .expectDefaultPrevented()
        ),
        ["2026-12-01"]
      )
      assert.deepStrictEqual(scene.current.emitted, [])
      scene.focus(dayIn(1, "2026-12-01"))
      // Its copy in November's grid is disabled and never the focused day
      owns(scene, dayIn(0, "2026-12-01"), {
        disabled: "",
        "data-outside-month": "",
        tabindex: "-1",
        "data-focused": undefined
      })

      // Leaving the end of the window shifts the first month minimally so target is last shown
      scene.focus(dayIn(1, "2026-12-31"))
      scene.keydown(dayIn(1, "2026-12-31"), "ArrowRight")
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-12-01") }))
      const december = (extra: Partial<CalendarProps> = {}) =>
        baseProps({
          value: null,
          month: utc("2026-12-01"),
          today: utc("2026-11-26"),
          months: 2,
          firstDayOfWeek: 1,
          ...extra
        })
      syncMonth(scene, december())
      assert.deepStrictEqual(focused(scene), ["2027-01-01"])

      // Leaving the start of the window puts the target's month first
      scene.focus(dayIn(0, "2026-12-01"))
      scene.keydown(dayIn(0, "2026-12-01"), "ArrowLeft")
        .expectDefaultPrevented()
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-11-01") }))

      // Next steps by 1 month and disables against the window's last month
      scene.click(loc("next")).emitted(
        CalendarEvents.RequestedMonth({ month: utc("2027-01-01") })
      )
      scene.props(december({ max: utc("2027-01-31") }))
      owns(scene, loc("next"), { disabled: "", "data-disabled": "" })

      // Changing `months` keeps focus on a day still in its grid...
      scene.focus(dayIn(0, "2026-12-20"))
      syncMonth(scene, december({ months: 1 }))
      assert.deepStrictEqual(focused(scene), [])
      // ...and moves a trailing day to its own month's grid
      scene.focus(dayIn(0, "2027-01-01"))
      syncMonth(scene, december())
      assert.deepStrictEqual(focused(scene), ["2027-01-01"])
      owns(scene, dayIn(1, "2027-01-01"), { tabindex: "0" })

      // Keys before a window change mounts shift only if the new window lacks
      // the target, and move focus at once only if the mounted one is kept
      const november = (extra: Partial<CalendarProps> = {}) => december({ month: utc("2026-11-01"), ...extra })
      scene.focus(dayIn(0, "2026-12-01"))
      scene.keydown(dayIn(0, "2026-12-01"), "ArrowLeft")
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-11-01") }))
      scene.props(november())
      scene.keydown(dayIn(0, "2026-12-01"), "ArrowRight")
      assert.deepStrictEqual(scene.current.emitted, [])
      assert.deepStrictEqual(focused(syncMonth(scene, november())), [
        "2026-12-01"
      ])

      scene.focus(dayIn(0, "2026-11-30"))
      scene.props(november({ months: 1 }))
      scene.keydown(dayIn(0, "2026-11-30"), "ArrowRight")
        .emitted(CalendarEvents.RequestedMonth({ month: utc("2026-12-01") }))
      assert.deepStrictEqual(
        focused(syncMonth(scene, november({ months: 1 }))),
        []
      )

      scene.props(november())
      // Enter before sync picks the focused day while no key moved away from it
      scene.fire(dayIn(0, "2026-11-30"), "click", { pointerType: "" })
        .emitted(CalendarEvents.Picked({ date: utc("2026-11-30") }))
      scene.keydown(dayIn(0, "2026-11-30"), "ArrowRight")
      scene.keydown(dayIn(0, "2026-11-30"), "ArrowRight")
      // ...and nothing once a key has
      scene.fire(dayIn(0, "2026-11-30"), "click", { pointerType: "" })
      assert.deepStrictEqual(scene.current.emitted, [])
      assert.deepStrictEqual(focused(syncMonth(scene, november())), [
        "2026-12-02"
      ])
    }))

  it.effect("keeps focus inside the calendar when previous or next reaches min or max", () =>
    Effect.gen(function*() {
      const Message = UiSchema.TaggedEnum({
        Picked: { date: Schema.DateTimeUtc },
        RequestedMonth: { month: Schema.DateTimeUtc }
      })

      const BoundedCalendar = Html.component({
        name: "BoundedCalendar",
        model: Schema.Struct({
          month: Schema.DateTimeUtc,
          picked: Schema.NullOr(Schema.DateTimeUtc)
        }),
        message: Message
      }).make({
        init: () => ({ month: utc("2026-11-01"), picked: null }),
        update: {
          Picked: ($, { date }) => $.evolve({ picked: date }),
          RequestedMonth: ($, { month }) => $.evolve({ month })
        },
        view: (h, model) =>
          h.div(
            h.output.class("picked").children(
              model.picked === null ? "" : iso(model.picked)
            ),
            Calendar(h, {
              props: {
                value: model.picked,
                month: model.month,
                today: utc("2026-11-26"),
                min: utc("2026-10-10"),
                max: utc("2026-12-20"),
                locale: "en-US"
              },
              onEmit: {
                Picked: ({ date }) => Message.Picked({ date }),
                RequestedMonth: ({ month }) => Message.RequestedMonth({ month })
              },
              view: (calendar) => {
                const [month] = calendar.months
                return calendar.root(h.div.class("root")).children(
                  month.heading(h.h2.class("heading")).children(month.title),
                  calendar.previous(h.button.class("prev")).children("Prev"),
                  calendar.next(h.button.class("next")).children("Next"),
                  month.grid(h.table).children(
                    h.tbody(
                      ...month.weeks.map((week) =>
                        h.tr(
                          ...week.map((date) => {
                            const key = iso(date)
                            return month.cell({ element: h.td, date }).children(
                              month.day({
                                element: h.button.class("day-" + key),
                                date
                              }).children(calendar.dayNumber(date))
                            )
                          })
                        )
                      )
                    )
                  )
                )
              }
            })
          )
      })

      const play = yield* HtmlPlay.make(BoundedCalendar, {})
      const host = yield* TestHtmlHost.TestHtmlHost

      const activeInCalendar = () => {
        const root = play.root.get(loc("root"))
        const active = host.activeElement()
        for (let current = active; current !== undefined; current = current.parent) {
          if (current === root) return active
        }
        return undefined
      }

      yield* play.focus(loc("next"))
      yield* play.click(loc("next"))
      yield* play.expect(loc("heading")).toHaveText("December 2026")
      const atMax = activeInCalendar()
      assert.isDefined(atMax)
      if (atMax.tag === "button") {
        yield* play.click(loc(atMax.attrs.class!))
        yield* play.expect(loc("heading")).toHaveText("December 2026")
        yield* play.expect(loc("picked")).toHaveText("")
        assert.isDefined(activeInCalendar())
      }

      yield* play.focus(loc("prev"))
      yield* play.click(loc("prev"))
      yield* play.expect(loc("heading")).toHaveText("November 2026")
      yield* play.click(loc("prev"))
      yield* play.expect(loc("heading")).toHaveText("October 2026")
      const atMin = activeInCalendar()
      assert.isDefined(atMin)
      if (atMin.tag === "button") {
        yield* play.click(loc(atMin.attrs.class!))
        yield* play.expect(loc("heading")).toHaveText("October 2026")
        yield* play.expect(loc("picked")).toHaveText("")
        assert.isDefined(activeInCalendar())
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(TestHost.layer(), TestHtmlHost.layer()))
    ))
})
