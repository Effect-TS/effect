import { describe, it } from "@effect/vitest"
import { Context, Effect, Exit, Schema, Scope, Stream } from "effect"
import { Assert } from "effect/testing"
import { Component, Subscription, UiSchema } from "effect/ui"
import { TestHost } from "effect/ui/testing"

describe("Subscription", () => {
  it("a Subscription without deps is keyed by its name", () => {
    Assert.strictEquals(Subscription.make("tick", Stream.empty).key, "tick")
  })

  it("a name can't pass for a name with deps", () => {
    Assert.strictEquals(
      Subscription.make("page:null", Stream.empty).key,
      "page::null"
    )
    Assert.strictEquals(
      Subscription.make("page", null, () => Stream.empty).key,
      "page:null"
    )
    Assert.strictEquals(
      Subscription.make("a:b", "c", () => Stream.empty).key,
      "a::b:\"c\""
    )
  })

  it("numbers JSON can't tell apart keep distinct keys", () => {
    const key = (dep: Subscription.Dep) => Subscription.make("page", dep, () => Stream.empty).key
    const keys = [
      key(NaN),
      key(Infinity),
      key(-Infinity),
      key(null),
      key(0),
      key(-0),
      key("null")
    ]
    Assert.strictEquals(new Set(keys).size, keys.length)
    Assert.strictEquals(key(NaN), "page:NaN")
    Assert.strictEquals(key(-0), "page:-0")
    Assert.strictEquals(key(0), "page:0")
  })

  it("deps join the key without colliding", () => {
    const key = (deps: Subscription.Deps) => Subscription.make("room", deps, () => Stream.empty).key
    Assert.strictEquals(key("42"), "room:\"42\"")
    Assert.strictEquals(key(42), "room:42")
    Assert.notStrictEquals(key("1"), key(1))
    Assert.notStrictEquals(key(["a,b", "c"]), key(["a", "b,c"]))
    Assert.notStrictEquals(key([true, null]), key(["true", "null"]))
    Assert.strictEquals(key([1, "x"]), Subscription.keyOf("room", [1, "x"]))
  })

  it("keeps the name and deps its key was built from", () => {
    const room = Subscription.make("room", "42", () => Stream.empty)
    Assert.equals([room.name, room.deps, room.key], [
      "room",
      ["42"],
      "room:\"42\""
    ])
    // A single dep and a one-element tuple share a key, so they share their deps.
    Assert.equals(
      Subscription.make("room", ["42"], () => Stream.empty).deps,
      ["42"]
    )
    Assert.equals(
      Subscription.make("cell", [1, true], () => Stream.empty).deps,
      [1, true]
    )
    // No deps isn't an empty tuple of them: the keys differ too.
    Assert.isUndefined(Subscription.make("tick", Stream.empty).deps)
    Assert.equals(
      Subscription.make("tick", [], () => Stream.empty).deps,
      []
    )
    // The key escapes the name, and the name is kept as given.
    Assert.strictEquals(
      Subscription.make("page:null", Stream.empty).name,
      "page:null"
    )
  })

  it.effect("builds lazily with only its deps each time the Stream runs", () =>
    Effect.gen(function*() {
      const seen: Array<unknown> = []
      const subscription = Subscription.make("room", ["a", 1], (deps) => {
        seen.push(deps)
        return Stream.empty
      })
      Assert.equals(seen, [])
      yield* Stream.runDrain(subscription.stream)
      yield* Stream.runDrain(subscription.stream)
      Assert.equals(seen, [["a", 1], ["a", 1]])
    }))

  it.effect("direct delivers latest state, runs accepted synchronously, and detaches on stop", () =>
    Effect.gen(function*() {
      let fire: ((value: number) => void) | undefined
      let detached = false
      const accepted: Array<number> = []
      const Message = UiSchema.TaggedEnum({
        Got: { value: Schema.Number },
        Stop: {}
      })

      const Direct = Component.define({
        name: "DirectSub",
        model: Schema.Struct({
          count: Schema.Number,
          active: Schema.Boolean
        }),
        message: Message
      }).make({
        init: () => ({ count: 1, active: true }),
        update: {
          Got: ($, { value }) => $.evolve({ count: (n) => n + value }),
          Stop: ($) => $.evolve({ active: false })
        },
        subscriptions: ({ model }) => [
          model.active && Subscription.direct<number, typeof Message.Type>(
            "direct",
            undefined,
            model.count,
            (_ctx, { emit, enter }) => {
              fire = (value) =>
                enter((latest) =>
                  emit(Message.Got({ value: value * latest }), () => {
                    accepted.push(latest)
                  })
                )
              return () => {
                detached = true
                fire = undefined
              }
            }
          )
        ],
        view: (h, model) => h.text(String(model.count))
      })

      const root = yield* TestHost.mount(Direct, {})
      yield* TestHost.settle

      fire!(2)
      Assert.equals(accepted, [1])
      yield* TestHost.settle
      Assert.strictEquals(root.model()?.count, 3)

      fire!(2)
      Assert.equals(accepted, [1, 3])
      yield* TestHost.settle
      Assert.strictEquals(root.model()?.count, 9)

      root.send(Message.Stop())
      yield* TestHost.settle
      Assert.isTrue(detached)
      Assert.isUndefined(fire)
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("a direct Subscription that stops itself in attach closes its attachment and scope without starting, even if close throws", () =>
    Effect.gen(function*() {
      const events: Array<string> = []
      const SelfStop = Component.define({
        name: "SelfStop",
        model: Schema.Boolean,
        message: Schema.Boolean
      }).make({
        init: () => true,
        update: (_, active) => active,
        subscriptions: ({ model }) => [
          model && Subscription.direct<null, boolean, Scope.Scope>("direct", undefined, null, (context, { emit }) => {
            events.push("attach")
            Effect.runSync(Scope.addFinalizer(
              Context.get(context, Scope.Scope),
              Effect.andThen(Effect.yieldNow, Effect.sync(() => events.push("finalize")))
            ))
            emit(false)
            return {
              close: () => {
                events.push("close")
                throw new Error("close failed")
              },
              start: () => events.push("start")
            }
          })
        ],
        view: (h, active) => h.text(String(active))
      })

      const exit = yield* Effect.exit(TestHost.mount(SelfStop, {}))
      yield* TestHost.settle
      Assert.isTrue(Exit.hasDies(exit))
      Assert.equals(events, ["attach", "close", "finalize"])
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("settle waits for a Promise-backed Subscription to emit", () =>
    Effect.gen(function*() {
      const Message = UiSchema.TaggedEnum({
        Got: { value: Schema.String }
      })

      const AsyncSub = Component.define({
        name: "AsyncSub",
        model: Schema.String,
        message: Message
      }).make({
        init: () => "waiting",
        update: {
          Got: (_, { value }) => value
        },
        subscriptions: () => [
          Subscription.make(
            "native",
            Stream.fromEffect(
              Effect.promise(() => Promise.resolve("ready"))
            ).pipe(Stream.map((value) => Message.Got({ value })))
          )
        ],
        view: (h, model) => h.text(model)
      })

      const root = yield* TestHost.mount(AsyncSub, {})
      yield* TestHost.settle
      Assert.strictEquals(root.model(), "ready")
    }).pipe(Effect.provide(TestHost.layer())))
})
