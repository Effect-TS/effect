// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { watchHoverArea } from "effect/ui/kit/internal/hoverArea"
import { type Box, pixelAt, type Point, remaining } from "effect/ui/kit/internal/safeArea"
import * as fc from "fast-check"
import { vi } from "vitest"
import { traveller } from "./utils/document.ts"

const within = (box: Box) =>
  fc.record({
    x: fc.double({ min: box.left, max: box.right - 1, noNaN: true }),
    y: fc.double({ min: box.top, max: box.bottom - 1, noNaN: true })
  })

const along = (from: Point, to: Point, moves: number): ReadonlyArray<Point> =>
  Array.makeBy(moves + 1, (i) => ({
    x: Math.floor(from.x + (to.x - from.x) * i / moves),
    y: Math.floor(from.y + (to.y - from.y) * i / moves)
  }))

const inside = (box: Box, { x, y }: Point) => x >= box.left && x < box.right && y >= box.top && y < box.bottom

const size = fc.integer({ min: 10, max: 300 })
const trigger: Box = { left: 500, top: 500, right: 620, bottom: 530 }

// Where a straight path that starts on the trigger was over it last.
const lastOver = (path: ReadonlyArray<Point>) => path.filter((point) => inside(trigger, point)).length - 1

// A popup on each side of the trigger, apart from it or over its edge, and shifted along it but still beside it.
const popups = fc.record({
  side: fc.constantFrom("top", "bottom", "left", "right"),
  width: size,
  height: size,
  gap: fc.integer({ min: -5, max: 30 }),
  shift: fc.double({ min: 0, max: 1, noNaN: true })
}).map(({ gap, height, shift, side, width }): Box => {
  const vertical = side === "top" || side === "bottom"
  const left = vertical
    ? Math.round(trigger.right - 1 - shift * (width + trigger.right - trigger.left - 2)) :
    side === "left"
    ? trigger.left - gap - width :
    trigger.right + gap
  const top = !vertical
    ? Math.round(trigger.bottom - 1 - shift * (height + trigger.bottom - trigger.top - 2)) :
    side === "top"
    ? trigger.top - gap - height :
    trigger.bottom + gap
  return { left, top, right: left + width, bottom: top + height }
})

const mostMoves = 60

const ways = popups.chain((popup) =>
  fc.record({
    popup: fc.constant(popup),
    from: within(trigger),
    to: within(popup),
    moves: fc.integer({ min: 1, max: mostMoves })
  })
)

describe("The way from a trigger to its popup", { concurrent: false }, () => {
  it("leads there along every straight line, on any side, at any pace, and never gets longer", () => {
    fc.assert(fc.property(ways, ({ from, moves, popup, to }) => {
      const path = along(from, to, moves)
      const start = lastOver(path)
      const lengths = path.slice(start + 1).map((point) => remaining(point, pixelAt(path[start]!), trigger, popup))
      const outside = lengths.filter((length) => length !== 0)
      return !lengths.includes(null) &&
        outside.every((length, i) => i === 0 || length! <= outside[i - 1]!)
    }))
  })

  it("ends at once on a line that passes the popup", () => {
    const popup = { left: 620, top: 500, right: 780, bottom: 668 }
    for (const drift of [-12, -1, 0, 1, 12, 24]) {
      // Down five rows beside the popup, as a hand does that drifts to one side.
      const path = along({ x: 560, y: 520 }, { x: 560 + drift, y: 660 }, 24)
      const start = lastOver(path)
      const held = path.slice(start + 1).filter((point) =>
        remaining(point, pixelAt(path[start]!), trigger, popup) !== null
      )
      assert.strictEqual(held.length, 0, `${drift} px of drift`)
    }
  })

  it("holds the popup and what lies under it until the pointer rests, then lets both go, once", () => {
    vi.useFakeTimers()
    const place = <E extends HTMLElement>(element: E, box: Box): E => {
      element.getBoundingClientRect = () => ({ ...box, x: box.left, y: box.top }) as DOMRect
      return document.body.appendChild(element)
    }
    const frame = 16
    // Longer than a whole way, as a slow one comes no nearer for several frames. So only its stop is a rest.
    const rest = 3 * (mostMoves + 1) * frame
    try {
      fc.assert(fc.property(
        ways,
        fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), long: fc.boolean() }),
        ({ from, moves, popup, to }, stop) => {
          const page = place(document.createElement("div"), { left: 0, top: 0, right: 1200, bottom: 1200 })
          const opener = place(document.createElement("button"), trigger)
          const node = place(document.createElement("div"), popup)
          opener.className = "opens"
          // A sibling trigger under the whole way.
          page.className = "opens"
          const controller = new AbortController()
          const reports: Array<boolean> = []
          let entered = 0
          page.addEventListener("pointerenter", () => entered++)
          watchHoverArea(node, controller.signal, {
            triggers: () => ".opens",
            rest: () => rest,
            report: (away) => reports.push(away)
          })
          const move = traveller((x, y) =>
            [node, opener].find((element) => inside(element === node ? popup : trigger, { x, y })) ?? page
          )
          const path = along(from, to, moves)
          const stops = Math.floor(stop.at * (path.length - 1))
          path.slice(0, stops + 1).forEach(({ x, y }) => {
            move(x, y)
            vi.advanceTimersByTime(frame)
          })
          const point = path[stops]!
          const start = lastOver(path.slice(0, stops + 1))
          const crossing = !inside(trigger, point) && !inside(popup, point)
          const waits = crossing && remaining(point, pixelAt(path[start]!), trigger, popup) !== 0
          const before = entered
          vi.advanceTimersByTime(stop.long ? rest + frame : rest / 2)
          const rested = entered
          controller.abort()
          const after = entered
          ;[page, opener, node].forEach((element) => element.remove())
          // The sibling hears of a pointer that rests on it, and of one still on it once nothing is watched.
          return before === 0 && rested === (waits && stop.long ? 1 : 0) && after === (crossing ? 1 : 0) &&
            !reports.includes(true)
        }
      ))
    } finally {
      vi.useRealTimers()
    }
  })

  it("ends when the trigger scrolls away from under a pointer that doesn't move", () => {
    vi.useFakeTimers()
    const opener = document.body.appendChild(document.createElement("button"))
    const node = document.body.appendChild(document.createElement("div"))
    const controller = new AbortController()
    try {
      for (const scrolled of [-40, 400]) {
        const reports: Array<boolean> = []
        const at = (top: number) => ({ left: 500, top, right: 620, bottom: top + 30 }) as DOMRect
        opener.getBoundingClientRect = () => at(500)
        node.getBoundingClientRect = () => at(540)
        const forget = watchHoverArea(node, controller.signal, {
          triggers: () => "button",
          rest: () => 100,
          report: (away) => reports.push(away)
        })
        const send = (type: string) =>
          opener.dispatchEvent(
            new PointerEvent(type, {
              bubbles: type === "pointermove",
              clientX: 560,
              clientY: 510,
              pointerType: "mouse",
              relatedTarget: type === "pointerleave" ? document.body : null
            })
          )
        send("pointermove")
        opener.getBoundingClientRect = () => at(500 - scrolled)
        node.getBoundingClientRect = () => at(540 - scrolled)
        send("pointerleave")
        vi.advanceTimersByTime(200)
        forget()
        assert.deepStrictEqual(reports, [false, true], `${scrolled} px`)
      }
    } finally {
      controller.abort()
      opener.remove()
      node.remove()
      vi.useRealTimers()
    }
  })
})
