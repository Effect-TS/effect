import { Effect, Fiber, Layer, Scheduler, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlScheduler } from "effect/ui/html"
import { Collapsible } from "effect/ui/kit"

declare global {
  var settled: Array<boolean>
  var load: () => () => void
}

globalThis.settled = []

const Message = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean } })

const Page = Html.component({
  name: "Page",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ open: false }),
  update: { Toggled: (_, { open }) => ({ open }) },
  view: (h, model) =>
    Collapsible(h, {
      props: { open: model.open },
      onEmit: {
        Toggled: ({ open }) => Message.Toggled({ open }),
        Settled: ({ open }) => {
          globalThis.settled.push(open)
        }
      },
      view: (collapsible) =>
        h.div(
          collapsible.trigger(h.button.attr("id", "trigger")).children("Details"),
          collapsible.panel(h.div.class("panel"))?.children(
            h.p("Standard shipping takes 3 to 5 days."),
            h.p("Express shipping arrives the next day.")
          )
        )
    })
})

const scheduler = HtmlScheduler.make()

// Fibers on the page's scheduler that each run 20ms of synchronous work
// between yields, so a round of them outlasts two frames.
globalThis.load = () => {
  const busy = Effect.sync(() => {
    const end = performance.now() + 20
    while (performance.now() < end) {
      // spin
    }
  })
  const fibers = Array.from({ length: 5 }, () =>
    Effect.runFork(
      Effect.forever(Effect.andThen(busy, Effect.yieldNow)).pipe(
        Effect.provideService(Scheduler.Scheduler, scheduler)
      )
    ))
  return () => fibers.forEach((fiber) => Effect.runFork(Fiber.interrupt(fiber)))
}

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.provide(Layer.succeed(Scheduler.Scheduler, scheduler)),
  Layer.launch,
  Effect.runFork
)
