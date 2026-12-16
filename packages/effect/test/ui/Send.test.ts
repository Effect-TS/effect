import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { Component, MessageLog, UiSchema } from "effect/ui"
import { Locator, Story, TestHost } from "effect/ui/testing"

const provideHost = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(TestHost.layer()))

const LogMessage = UiSchema.TaggedEnum({ Add: { id: Schema.String } })

const Log = Component.define({
  name: "Log",
  model: Schema.Array(Schema.String),
  message: LogMessage,
  shares: { value: ({ model: ids }) => ids, receives: ["Add"] }
}).make({
  init: () => [],
  update: ($, { id }) => [...$.model, id],
  parts: () => ({})
})

const ItemMessage = UiSchema.TaggedEnum({
  Adds: { ids: Schema.NonEmptyArray(Schema.String) }
})

const ItemDef = Component.define({
  name: "Item",
  model: Schema.Number,
  message: ItemMessage,
  reads: { log: Log }
})

const itemView = ItemDef.view((h) =>
  h.el("button").on("click", ItemMessage.Adds({ ids: ["b", "a", "b"] }))
    .children(`log:${h.reads.log.join(",")}`)
)

const Item = ItemDef.make({
  init: () => 0,
  update: ($, { ids: [first, ...rest] }) =>
    rest.reduce(
      (step, id) => step.send(Log, LogMessage.Add({ id })),
      $.set($.model + 1 + rest.length).send(Log, LogMessage.Add({ id: first }))
    ),
  view: itemView
})

const Page = Component.define({
  name: "Page",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => Log(h, { key: "log", view: () => Item(h, { key: "i" }) })
})

const updates = (log: ReadonlyArray<MessageLog.Entry>, path: string) =>
  log.filter((entry): entry is MessageLog.Update => entry._tag === "Update" && entry.path === path)

const mountAndClick = Effect.gen(function*() {
  const root = yield* TestHost.mount(Page, {})
  yield* TestHost.settle
  Locator.fire(root.get(Locator.text("log:", { exact: true })), "click")
  yield* TestHost.settle
  return root
})

describe("$.send to an owner", () => {
  it.effect("delivers several sends in the order they were issued, each logged as a Send", () =>
    provideHost(Effect.gen(function*() {
      const root = yield* mountAndClick
      Assert.strictEquals(root.text(), "log:b,a,b")
      const [sent] = updates(root.log(), "/Page/Log[log]/Item[i]")
      Assert.equals(sent.sends?.map(MessageLog.encodeSend), [
        { owner: "Log", message: { _tag: "Add", id: "b" } },
        { owner: "Log", message: { _tag: "Add", id: "a" } },
        { owner: "Log", message: { _tag: "Add", id: "b" } }
      ])
      Assert.equals(
        updates(root.log(), "/Page/Log[log]").map((
          entry
        ) => [entry.message, entry.source]),
        ["b", "a", "b"].map((id) => [
          { _tag: "Add", id },
          { _tag: "Send", path: "/Page/Log[log]/Item[i]", seq: sent.seq }
        ])
      )
    })))

  it.effect("delivers a send to a shared key to an adopting owner, and drops it without one", () =>
    provideHost(Effect.gen(function*() {
      const KeyLog = Component.sharedKey({
        name: "KeyLog",
        schema: Schema.Array(Schema.String),
        message: LogMessage,
        receives: ["Add"]
      })
      const Owner = Component.define({
        name: "KeyLog",
        model: Schema.Array(Schema.String),
        message: LogMessage,
        shares: {
          key: KeyLog,
          value: ({ model }) => model,
          schema: Schema.Array(Schema.String),
          receives: ["Add"]
        }
      }).make({
        init: () => [],
        update: ($, { id }) => [...$.model, id]
      })
      const Sender = Component.define({
        name: "KeySender",
        props: Schema.Struct({ label: Schema.String, id: Schema.String }),
        model: Schema.Null,
        message: LogMessage,
        reads: { log: { provider: KeyLog, optional: true } }
      }).make({
        init: () => null,
        update: ($, message) => $.send(KeyLog, message),
        view: (h) =>
          h.el("button")
            .on("click", LogMessage.Add({ id: h.props.id }))
            .children(
              `${h.props.label}:${h.reads.log?.join(",") ?? "alone"}`
            )
      })
      const Host = Component.define({
        name: "KeyHost",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          h.el("div", [
            Sender(h, { key: "out", props: { label: "out", id: "x" } }),
            Owner(h, {
              key: "log",
              view: () => Sender(h, { key: "in", props: { label: "in", id: "a" } })
            })
          ])
      })
      const root = yield* TestHost.mount(Host, {})
      yield* TestHost.settle
      Locator.fire(
        root.get(Locator.text("out:alone", { exact: true })),
        "click"
      )
      Locator.fire(root.get(Locator.text("in:", { exact: true })), "click")
      yield* TestHost.settle
      Assert.strictEquals(root.text(), "out:alonein:a")
      const dropped = root.log().filter((
        entry
      ): entry is MessageLog.SendDropped => entry._tag === "SendDropped")
      Assert.equals(dropped.map((entry) => entry.owner), ["KeyLog"])
      const [sent] = updates(root.log(), "/KeyHost/KeyLog[log]/KeySender[in]")
      Assert.equals(sent.sends?.map(MessageLog.encodeSend), [
        { owner: "KeyLog", message: { _tag: "Add", id: "a" } }
      ])
    })))
})

describe("Story and sends", () => {
  it("records what update sent until sent acknowledges it, and given throws rather than discard it", () => {
    const steps = Story.start(Item, {}).send(ItemMessage.Adds({ ids: ["b"] }))
    Assert.equals(
      steps.current.sent.map((send) => [send.owner, send.message]),
      [
        [Log, { _tag: "Add", id: "b" }]
      ]
    )
    // An unacknowledged send blocks the next acting step.
    Assert.match(
      Assert.throws(() => steps.send(ItemMessage.Adds({ ids: ["c"] })), Error).message,
      /Story\.send: earlier work isn't settled or acknowledged:\n {2}- \{"_tag":"Add","id":"b"\} to the provider Log was sent/
    )
    // sent asserts the oldest send, then drops it from the record.
    Assert.match(
      Assert.throws(() => steps.sent(Log, LogMessage.Add({ id: "a" })), Error).message,
      /Story\.sent: expected/
    )
    Assert.strictEquals(steps.sent(Log, LogMessage.Add({ id: "b" })).current.sent.length, 0)
    // The record holds only what isn't acknowledged: the new send, not the earlier one.
    steps.send(ItemMessage.Adds({ ids: ["c"] }))
    Assert.equals(steps.current.sent.map((send) => send.message), [{
      _tag: "Add",
      id: "c"
    }])
    Assert.match(
      Assert.throws(() => steps.given(0), Error).message,
      /Story\.given: given would discard work not settled or acknowledged/
    )
    Assert.strictEquals(
      steps.sent(Log, LogMessage.Add({ id: "c" })).given(0).current.model,
      0
    )
  })

  it.effect("fromLog reports a divergence when a send changes, from entries and from the Wire", () =>
    provideHost(Effect.gen(function*() {
      const log = (yield* mountAndClick).log()
      const wire = log.map(MessageLog.makeEncoder().encode)
      const [sent] = updates(log, "/Page/Log[log]/Item[i]")
      const recorded = ["b", "a", "b"].map((id) => ({
        owner: "Log",
        message: { _tag: "Add", id }
      }))
      Assert.equals(
        (wire.find((frame) => frame.seq === sent.seq) as any).sends,
        recorded
      )
      const Changed = ItemDef.make({
        init: () => 0,
        update: ($, { ids }) => $.set($.model + ids.length).send(Log, LogMessage.Add({ id: "z" })),
        view: itemView
      })
      for (const entries of [log, wire]) {
        Assert.isUndefined(Story.fromLog(Item, entries).divergence)
        const divergence = Story.fromLog(Changed, entries).divergence
        Assert.strictEquals(divergence?.seq, sent.seq)
        Assert.equals(divergence?.recorded.sends, recorded)
        Assert.equals(divergence?.recomputed.sends, [{
          owner: "Log",
          message: { _tag: "Add", id: "z" }
        }])
      }
    })))
})
