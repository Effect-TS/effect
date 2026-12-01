import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Redacted, Schema, Stream } from "effect"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Story } from "effect/ui/testing"

// The host `@effect/machine`'s `UiMachine` builds from public exports: its
// Actions run silently and in order on one queued `Command.Service` lane, and
// each invocation is a Subscription keyed on the epoch and idempotency key,
// whose handler is a service.

const Action = Schema.Union([
  Schema.TaggedStruct("Charge", { card: Schema.Redacted(Schema.String) }),
  Schema.TaggedStruct("Notify", {})
])

class Actions extends Command.Service<Actions>()("~machine/checkout/actions", {
  args: { action: Action },
  mode: "queue"
}) {}

class Invoke extends Context.Service<Invoke, (key: string) => Effect.Effect<string>>()("test/Invoke") {}

const Message = UiSchema.TaggedEnum({
  Paid: {},
  Invoked: { result: Schema.String }
})

const Checkout = Component.define({
  name: "Checkout",
  model: Schema.Struct({
    epoch: Schema.Number,
    key: Schema.String,
    result: Schema.NullOr(Schema.String)
  }),
  message: Message
}).make({
  init: ($) =>
    $.set({ epoch: 0, key: "k1", result: null }).run(
      Actions.make({ action: { _tag: "Notify" } }).pipe(Command.skipOnRestore)
    ),
  update: ($, message) =>
    Message.match(message, {
      Paid: () => $.run(Actions.make({ action: { _tag: "Charge", card: Redacted.make("4242") } })),
      Invoked: ({ result }) => $.evolve({ result })
    }),
  subscriptions: ({ model }) => [
    model.result === null &&
    Subscription.make(
      "~machine/checkout",
      [model.epoch, model.key],
      ([, key]) =>
        Stream.fromEffect(Effect.gen(function*() {
          const invoke = yield* Invoke
          return Message.Invoked({ result: yield* invoke(key) })
        }))
    )
  ],
  view: (h, model) => h.text(model.result ?? "")
})

describe("machine host", () => {
  it.effect("runs a silent queued Service lane and a keyed invocation built from public exports", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Checkout, {})
      story.send(Message.Paid())
      assert.deepStrictEqual(
        story.pending.map(({ command, status }) => [command.skipOnRestore, status]),
        [[true, "running"], [undefined, "queued"]]
      )
      story.resolve(Actions, Component.noop).resolve(Actions, Component.noop)
        .subscription(
          Subscription.keyOf("~machine/checkout", [0, "k1"]),
          Message.Invoked({ result: "ok" })
        )
      assert.strictEqual(story.model.result, "ok")
    }))
})
