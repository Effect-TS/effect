// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { Mount, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Swipe } from "effect/ui/kit"
import { byId, container, tick } from "./utils/document.ts"

const Message = UiSchema.TaggedEnum({
  Swiped: { event: Swipe.Event },
  Changed: {
    directions: Schema.Array(Swipe.Direction),
    distance: Schema.Number
  },
  Dropped: {}
})

const Page = Html.component({
  name: "Page",
  model: Schema.Struct({
    directions: Schema.Array(Swipe.Direction),
    distance: Schema.Number,
    mounted: Schema.Boolean,
    log: Schema.Array(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({
    directions: ["left", "right"],
    distance: 100,
    mounted: true,
    log: []
  }),
  update: {
    Swiped: ($, { event }) => ({
      ...$.model,
      log: [
        ...$.model.log,
        event._tag === "Dismissed" ? "Dismissed:" + event.direction : event._tag
      ]
    }),
    Changed: ($, { directions, distance }) => ({
      ...$.model,
      directions,
      distance
    }),
    Dropped: ($) => ({ ...$.model, mounted: false })
  },
  view: (h, model) => {
    const row = h.div.attr("id", "row").style({ touchAction: "manipulation" })
    return h.div(
      model.mounted
        ? row.onMount(
          Swipe.TrackSwipe({
            directions: model.directions,
            distance: model.distance
          }).pipe(Mount.map((event) => Message.Swiped({ event })))
        )
        : row
    )
  }
})

// A body with fixed args calls `trackSwipe` without the Stream of changes.
Swipe.trackSwipe satisfies (
  node: HTMLElement,
  args: Swipe.TrackSwipeArgs
) => unknown

let time = 100
const pointer = (type: string, x: number, y: number, buttons = 1) => {
  time += 16
  const event = new PointerEvent(type, {
    clientX: x,
    clientY: y,
    pointerId: 1,
    button: 0,
    buttons,
    pointerType: "touch",
    isPrimary: true,
    bubbles: true,
    cancelable: true,
    composed: true
  })
  Object.defineProperty(event, "timeStamp", { value: time })
  byId("row").dispatchEvent(event)
}

// Drags slowly, in 20 steps 16ms apart, and holds the pointer down.
const drag = (x: number, y: number) => {
  pointer("pointerdown", 0, 0)
  for (let i = 1; i <= 20; i++) pointer("pointermove", x * i / 20, y * i / 20)
}

const release = (x: number, y: number) => pointer("pointerup", x, y, 0)

describe("Swipe in a document", { concurrent: false }, () => {
  it.effect("TrackSwipe follows a drag on its node, dismisses past distance, cancels a cut swipe, and keeps a dismissal's movement after it ends", () =>
    Effect.gen(function*() {
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Page, {}, app)
      yield* tick
      const log = () => root.model()!.log
      const row = byId("row")
      const style = (name: string) => row.style.getPropertyValue(name)
      Assert.strictEquals(style("touch-action"), "pan-y")

      // 60px, slowly: short of the 100px distance, so it goes back.
      drag(-60, 0)
      yield* tick
      Assert.equals(log(), ["Started"])
      Assert.strictEquals(style("--swipe-movement-x"), "-60px")
      Assert.strictEquals(style("transition"), "none")
      release(-60, 0)
      yield* tick
      Assert.equals(log(), ["Started", "Cancelled"])
      Assert.strictEquals(style("--swipe-movement-x"), "")
      Assert.strictEquals(style("transition"), "")

      // Past the distance: the movement stays for the exit.
      drag(-120, 0)
      release(-120, 0)
      yield* tick
      Assert.equals(log().slice(2), ["Started", "Dismissed:left"])
      Assert.strictEquals(style("--swipe-movement-x"), "-120px")
      Assert.strictEquals(row.getAttribute("data-swipe-direction"), "left")

      // The next swipe clears what the dismissal left. New args cut it off.
      drag(20, 0)
      yield* tick
      Assert.isNull(row.getAttribute("data-swipe-direction"))
      root.send(Message.Changed({ directions: ["up"], distance: 8 }))
      yield* tick
      release(20, 0)
      yield* tick
      Assert.equals(log().slice(4), ["Started", "Cancelled"])
      Assert.strictEquals(style("--swipe-movement-x"), "")
      Assert.strictEquals(style("touch-action"), "pan-x")

      // A slow 8px reaches a distance of 8, under the 10px a fast release
      // needs. Dropping the mount after it puts back touch-action only.
      drag(0, -8)
      release(0, -8)
      yield* tick
      root.send(Message.Dropped())
      yield* tick
      Assert.equals(log().slice(6), ["Started", "Dismissed:up"])
      Assert.strictEquals(style("touch-action"), "manipulation")
      Assert.strictEquals(style("--swipe-movement-y"), "-8px")
      Assert.strictEquals(row.getAttribute("data-swipe-direction"), "up")
    }))
})
