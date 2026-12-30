import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"

const Leaf = Html.component({
  name: "Leaf",
  props: Schema.Struct({ id: Schema.Finite }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  subscriptions: ($) => [
    Subscription.make("idle", $.props.id, () =>
      Stream.never.pipe(Stream.ensuring(Effect.yieldNow)))
  ],
  view: (h) => h.p.children(`leaf ${h.props.id}`)
})

const Message = UiSchema.TaggedEnum({
  Show: { count: Schema.Finite },
  Close: {}
})

const Window = Html.component({
  name: "Window",
  model: Schema.Struct({ count: Schema.Finite }),
  message: Message
}).make({
  init: () => ({ count: 0 }),
  update: ($, message) =>
    Message.$match(message, {
      Show: ({ count }) => $.evolve({ count }),
      Close: () => $.evolve({ count: 0 })
    }),
  view: (h, model) =>
    h.div.children(
      h.button.on("click", Message.Close()).children("close"),
      h.div.children(
        Array.from({ length: model.count }, (_, id) => Leaf(h, { key: `${id}`, props: { id } }))
      )
    )
})

describe("closing", () => {
  it.effect("closes many components without quadratic fiber polling", () =>
    Effect.gen(function*() {
      const fiberProto = Object.getPrototypeOf(Effect.runFork(Effect.void)) as {
        pollUnsafe: () => unknown
      }
      const originalPoll = fiberProto.pollUnsafe
      let polls = 0
      fiberProto.pollUnsafe = function() {
        polls++
        return originalPoll.call(this)
      }
      try {
        const count = 400
        const play = yield* HtmlPlay.make(Window, {})
        play.root.send(Message.Show({ count }))
        yield* TestHost.settle
        polls = 0
        yield* play.click(Locator.text("close"))
        // Quadratic polling would check n * (n + 1) / 2 = 80,200 times here.
        assert.isBelow(polls, count * 20)
      } finally {
        fiberProto.pollUnsafe = originalPoll
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})
