import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Layer, Redacted, Schema } from "effect"
import { Atom, AtomRegistry } from "effect/reactivity"
import { Component, MessageLog, UiAtom, UiSchema } from "effect/ui"
import { Locator, Scene, Story, TestHost } from "effect/ui/testing"
import { defect } from "./utils/scoped.ts"

const countAtom = Atom.make(0).pipe(Atom.keepAlive)
const Count = UiAtom.share(countAtom, { name: "Count", schema: Schema.Number })

const Message = UiSchema.TaggedEnum({
  Clicked: {},
  Changed: { count: Schema.Number }
})

// Its Model is the last value `onChange` delivered.
const Counter = Component.define({
  name: "Counter",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Number,
  message: Message,
  reads: {
    count: {
      provider: Count,
      onChange: (count) => Message.Changed({ count })
    }
  }
}).make({
  init: () => -1,
  update: {
    Clicked: ($) => $.run(Count.set($.reads.count + 1)),
    Changed: (_, { count }) => count
  },
  view: (h, seen) =>
    h.el("button").on("click", Message.Clicked()).children(
      `${h.props.label}:${h.reads.count}:${seen};`
    )
})

const listeners = (registry: AtomRegistry.AtomRegistry) => registry.getNodes().get(countAtom)?.listeners.size ?? 0

const Reader = Component.define({
  name: "Reader",
  model: Schema.Null,
  message: Message,
  events: Message,
  reads: { count: Count }
}).make({
  init: () => null,
  update: {
    Clicked: ($) => $.run(Count.set($.reads.count + 1)),
    Changed: ($, event) => $.emit(event)
  },
  view: (h) => h.el("p", String(h.reads.count))
})

it.effect("silent shared steps redraw without acknowledging outputs or pending writes", () =>
  Effect.gen(function*() {
    const scene = yield* Scene.make(Reader, {})
    for (const count of [0, 1, 2]) {
      scene.shared(Count, count)
      assert.strictEqual(Locator.textOf(scene.root), String(count))
    }
    const event = Message.Changed({ count: 2 })
    const outputs = Story.start(Reader, {}).shared(Count, 2).send(event)
    outputs.shared(Count, 2)
    assert.throws(() => outputs.shared(Count, 3), /was emitted/)
    outputs.emitted(event).shared(Count, 3)
    const error = yield* defect(Effect.gen(function*() {
      const story = yield* Story.make(Reader, {})
      story.shared(Count, 0).send(Message.Clicked()).shared(Count, 1).shared(Count, 2).expectExact(Count.set(1))
    }))
    assert.match(error, /Story.make:.*\n.*Count.set.*is pending/)
  }))

it.effect("a batched write delivers one change for a thousand readers", () =>
  Effect.gen(function*() {
    const List = Component.define({ name: "List", model: Schema.Null, message: Schema.Never }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.el("div", Array.from({ length: 1000 }, (_, key) => Reader(h, { key: String(key) })))
    })
    const registry = yield* AtomRegistry.AtomRegistry
    const root = yield* TestHost.mount(List, {})
    const initial = root.log()
    assert.lengthOf(initial.filter((entry) => entry._tag === "SharedChanged"), 1)
    assert.strictEqual(Story.fromLog(Reader, initial, { path: "/List/Reader[999]" }).shared?.count, 0)
    const before = initial.length
    Atom.batch(() => {
      registry.set(countAtom, 1)
      registry.set(countAtom, 2)
    })
    yield* TestHost.settle
    assert.strictEqual(root.text(), "2".repeat(1000))
    assert.deepStrictEqual(root.log().slice(before).map((entry) => entry._tag), ["SharedChanged"])
  }).pipe(Effect.provide(TestHost.layer()), Effect.provide(AtomRegistry.layer)))

it.effect("wire logs redact and truncate shared values and replay rejects placeholders", () =>
  Effect.gen(function*() {
    const secret = Atom.make(Redacted.make("private"))
    const text = Atom.make("short")
    const App = Component.define({
      name: "App",
      model: Schema.Null,
      message: Schema.Never,
      reads: {
        token: UiAtom.share(secret, { name: "Secret", schema: Schema.Redacted(Schema.String) }),
        text: UiAtom.share(text, { name: "Text", schema: Schema.String })
      }
    }).make({ init: () => null, update: ($) => $.model, view: (h) => h.text(h.reads.text) })
    const registry = yield* AtomRegistry.AtomRegistry
    const root = yield* TestHost.mount(App, {})
    registry.set(secret, Redacted.make("secret"))
    registry.set(text, "x".repeat(1000))
    yield* TestHost.settle
    const wire = root.log().map(MessageLog.makeEncoder({ maxEntryBytes: 100 }).encode)
    const changes = wire.filter((e) => e._tag === "SharedChanged")
    assert.deepStrictEqual(changes.slice(0, 3).map((e) => e.value), [
      { "~redacted": true },
      "short",
      { "~redacted": true }
    ])
    assert.isTrue(MessageLog.isPlaceholder(changes[3].value))
    assert.throws(() => Story.fromLog(App, wire), /~redacted placeholder/)
  }).pipe(Effect.provide(TestHost.layer()), Effect.provide(AtomRegistry.layer)))

it.effect("a shared Atom records each value a reader displays without onChange", () =>
  Effect.gen(function*() {
    const registry = yield* AtomRegistry.AtomRegistry
    const root = yield* TestHost.mount(Reader, {})
    assert.strictEqual(root.text(), "0")
    for (const count of [1, 2]) {
      registry.set(countAtom, count)
      yield* TestHost.settle
      assert.strictEqual(root.text(), String(count))
    }
    const log = root.log()
    assert.deepStrictEqual(
      log.map((entry) => entry._tag).filter((tag) => tag !== "SessionStarted"),
      ["Mounted", "SharedChanged", "SharedBound", "SharedChanged", "SharedChanged"]
    )
    root.send(Message.Changed({ count: 2 }))
    registry.set(countAtom, 3)
    yield* TestHost.settle
    const decode = Schema.decodeUnknownSync(MessageLog.Wire)
    const wire = root.log().map(MessageLog.makeEncoder().encode).map((entry) =>
      decode(JSON.parse(JSON.stringify(entry)))
    )
    for (const entries of [root.log(), wire]) {
      const final = Story.fromLog(Reader, entries)
      assert.isUndefined(final.divergence)
      assert.strictEqual(final.shared?.count, 3)
      for (const count of [0, 1, 2]) {
        const replay = Story.fromLog(Reader, entries.slice(0, count + 4))
        assert.isUndefined(replay.divergence)
        assert.strictEqual(replay.shared?.count, count)
      }
    }
  }).pipe(Effect.provide(TestHost.layer()), Effect.provide(AtomRegistry.layer)))

it.effect("an Atom shared with UiAtom.share is read and written in the reader's registry", () =>
  Effect.gen(function*() {
    const outer = AtomRegistry.make({ initialValues: [[countAtom, 5]] })
    const inner = AtomRegistry.make({ initialValues: [[countAtom, 1]] })
    const Inner = Component.provide(
      Component.define({
        name: "Inner",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => Counter(h, { key: "b", props: { label: "b" } })
      }),
      Layer.succeed(AtomRegistry.AtomRegistry, inner)
    )
    const App = Component.define({
      name: "App",
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        h.el("div", [
          Counter(h, { key: "a", props: { label: "a" } }),
          Inner(h, { key: "inner" })
        ])
    })
    yield* Effect.gen(function*() {
      const root = yield* TestHost.mount(App, {})
      assert.strictEqual(root.text(), "a:5:-1;b:1:-1;")

      Locator.fire(root.get(Locator.text("b:1:-1;")), "click")
      yield* TestHost.settle
      assert.strictEqual(inner.get(countAtom), 2)
      assert.strictEqual(outer.get(countAtom), 5)
      assert.strictEqual(root.text(), "a:5:-1;b:2:2;")

      outer.set(countAtom, 9)
      yield* TestHost.settle
      assert.strictEqual(root.text(), "a:9:9;b:2:2;")
      assert.deepStrictEqual([listeners(outer), listeners(inner)], [1, 1])

      const log = root.log()
      const start = log.findIndex((entry) => entry._tag === "CommandStarted")
      assert.deepStrictEqual(log.slice(start, start + 3).map((entry) => entry._tag), [
        "CommandStarted",
        "SharedChanged",
        "CommandEnded"
      ])
      const updates = log.filter((entry) => entry._tag === "Update")
      assert.deepStrictEqual(updates.map((entry) => entry.source._tag), ["DomEvent", "Shared", "Shared"])
      const changes = log.slice(start).filter((entry) => entry._tag === "SharedChanged")
      assert.deepStrictEqual(
        updates.slice(1).map((entry) => entry.source._tag === "Shared" && entry.source.seq),
        changes.map((entry) => entry.seq)
      )
      assert.deepStrictEqual(updates.slice(1).map((entry) => entry.causedBy), changes.map((entry) => entry.seq))
      assert.notStrictEqual(changes[0].source, changes[1].source)
      for (const entries of [log, log.map(MessageLog.makeEncoder().encode)]) {
        const replay = Story.fromLog(Counter, entries, {
          path: "/App/Counter[a]"
        })
        assert.isUndefined(replay.divergence)
        assert.strictEqual(replay.model, 9)
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(TestHost.layer()),
      Effect.provide(Layer.succeed(AtomRegistry.AtomRegistry, outer))
    )
    assert.deepStrictEqual([listeners(outer), listeners(inner)], [0, 0])
  }))

it.effect("a reader under a pending Layer reads the registry above until the Layer's own is ready", () =>
  Effect.gen(function*() {
    const outer = AtomRegistry.make({ initialValues: [[countAtom, 5]] })
    const inner = AtomRegistry.make({ initialValues: [[countAtom, 1]] })
    const ready = yield* Deferred.make<void>()
    const App = Component.provide(
      Component.define({
        name: "App",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => Counter(h, { key: "b", props: { label: "b" } })
      }),
      Layer.effect(
        AtomRegistry.AtomRegistry,
        Effect.as(Deferred.await(ready), inner)
      )
    )
    yield* Effect.gen(function*() {
      const root = yield* TestHost.mount(App, {})
      assert.strictEqual(root.text(), "b:5:-1;")
      Locator.fire(root.get(Locator.text("b:5:-1;")), "click")
      yield* Deferred.succeed(ready, undefined)
      yield* TestHost.settle
      // The read moved to the Layer's registry, where the write went.
      assert.deepStrictEqual([outer.get(countAtom), inner.get(countAtom)], [
        5,
        6
      ])
      assert.strictEqual(root.text(), "b:6:6;")
      assert.deepStrictEqual([listeners(outer), listeners(inner)], [0, 1])
    }).pipe(
      Effect.scoped,
      Effect.provide(TestHost.layer()),
      Effect.provide(Layer.succeed(AtomRegistry.AtomRegistry, outer))
    )
  }))

it.effect("a reader that fails to bind shows its fallback and leaves no subscription", () =>
  Effect.gen(function*() {
    const boomAtom = Atom.make((): number => {
      throw new Error("boom")
    })
    const Boom = UiAtom.share(boomAtom, { name: "Boom" })
    assert.notProperty(Boom, "set")
    const Throws = Component.define({
      name: "Throws",
      model: Schema.Null,
      message: Schema.Never,
      reads: { boom: Boom }
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.el("p", String(h.reads.boom))
    })
    const Unowned = Component.define({
      name: "Unowned",
      model: Schema.Null,
      message: Schema.Never,
      reads: {
        count: Count,
        missing: Component.sharedKey({ name: "Missing", schema: Schema.Number })
      }
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.el("p", String(h.reads.count))
    })
    const App = Component.define({
      name: "App",
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        h.el("div", [
          Throws(h, { key: "t", fallback: () => h.el("p", "throws;") }),
          Unowned(h, { key: "u", fallback: () => h.el("p", "unowned;") })
        ])
    })
    const registry = AtomRegistry.make()
    yield* Effect.gen(function*() {
      const root = yield* TestHost.mount(App, {})
      assert.strictEqual(root.text(), "throws;unowned;")
      assert.strictEqual(listeners(registry), 0)
      assert.strictEqual(
        registry.getNodes().get(boomAtom)?.listeners.size ?? 0,
        0
      )
    }).pipe(
      Effect.scoped,
      Effect.provide(TestHost.layer()),
      Effect.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry))
    ) as Effect.Effect<void> // Nothing owns Missing, which the types catch.
  }))

it.effect("a reader whose own keyed Layer changes registry reads and writes the new one", () =>
  Effect.gen(function*() {
    const registries = {
      a: AtomRegistry.make({ initialValues: [[countAtom, 1]] }),
      b: AtomRegistry.make({ initialValues: [[countAtom, 5]] })
    }
    const SwitchMessage = UiSchema.TaggedEnum({ Switched: {}, Clicked: {} })
    const Reader = Component.provide(
      Component.define({
        name: "Reader",
        model: Schema.Literals(["a", "b"]),
        message: SwitchMessage,
        reads: { count: Count }
      }).make({
        init: () => "a" as const,
        update: {
          Switched: () => "b" as const,
          Clicked: ($) => $.run(Count.set(99))
        },
        view: (h, at) =>
          h.el("div", [
            h.el("button").on("click", SwitchMessage.Switched()).children(
              "switch"
            ),
            h.el("button").on("click", SwitchMessage.Clicked()).children(
              `${at}:${h.reads.count}`
            )
          ])
      }),
      {
        key: (_, at) => at,
        layer: (at) => Layer.succeed(AtomRegistry.AtomRegistry, registries[at])
      }
    )
    yield* Effect.gen(function*() {
      const root = yield* TestHost.mount(Reader, {})
      assert.strictEqual(root.text(), "switcha:1")
      Locator.fire(root.get(Locator.text("switch")), "click")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "switchb:5")
      Locator.fire(root.get(Locator.text("b:5")), "click")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "switchb:99")
      assert.deepStrictEqual(
        [listeners(registries.a), listeners(registries.b)],
        [0, 1]
      )
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  }))

const Todo = Schema.Struct({ title: Schema.String, done: Schema.Boolean })
const todoAtom = Atom.family((id: string) => Atom.make({ title: id, done: false }).pipe(Atom.keepAlive))
const Todos = UiAtom.family(todoAtom, { name: "Todo", schema: Todo })

const TodoMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Pinned: { id: Schema.String }
})

const renders: Record<string, number> = {}

// It reads the member its Model pins, else the one its props name. `toggles` shows its Model survives a switch.
const TodoView = Component.define({
  name: "TodoView",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Struct({
    pinned: Schema.NullOr(Schema.String),
    toggles: Schema.Number
  }),
  message: TodoMessage,
  reads: {
    todo: { provider: Todos, select: (model, props) => model.pinned ?? props.id }
  }
}).make({
  init: () => ({ pinned: null, toggles: 0 }),
  update: {
    Toggled: ($) =>
      $.set({ ...$.model, toggles: $.model.toggles + 1 }).run(
        Todos.set($.model.pinned ?? $.props.id, {
          ...$.reads.todo,
          done: !$.reads.todo.done
        })
      ),
    Pinned: ($, { id }) => ({ ...$.model, pinned: id })
  },
  view: (h, model) => {
    renders[h.props.id] = (renders[h.props.id] ?? 0) + 1
    const { title, done } = h.reads.todo
    return h.el("div", [
      h.el("button").on("click", TodoMessage.Toggled()).children(
        `${title}:${done ? "done" : "open"}:${model.toggles};`
      ),
      h.el("button").on("click", TodoMessage.Pinned({ id: "d" })).children(
        `pin ${h.props.id}`
      )
    ])
  }
})

const memberListeners = (registry: AtomRegistry.AtomRegistry) =>
  ["a", "b", "c", "d"].map((id) => registry.getNodes().get(todoAtom(id))?.listeners.size ?? 0)

it.effect("a released member binds afresh even when its value equals the last member's", () =>
  Effect.gen(function*() {
    const registry = yield* AtomRegistry.AtomRegistry
    const root = yield* TestHost.mount(TodoView, { id: "a" })
    const value = { title: "same", done: true }
    registry.set(todoAtom("a"), value)
    registry.set(todoAtom("a"), { ...value })
    registry.set(todoAtom("b"), value)
    root.setProps({ id: "b" })
    yield* TestHost.settle
    registry.set(todoAtom("a"), { title: "fresh", done: false })
    root.setProps({ id: "a" })
    yield* TestHost.settle
    const log = root.log()
    const bindings = log.filter((e) => e._tag === "SharedBound")
    assert.strictEqual(new Set(bindings.map((e) => e.sources.todo)).size, 3)
    const wire = log.map(MessageLog.makeEncoder().encode)
    assert.deepStrictEqual(wire.filter((e) => e._tag === "SharedChanged").map((e) => e.arg), ["a", "a", "b", "a"])
    assert.strictEqual(log.find((e) => e._tag === "SharedReleased")?.source, bindings[0].sources.todo)
    assert.deepStrictEqual(Story.fromLog(TodoView, log).shared?.todo, { title: "fresh", done: false })
  }).pipe(Effect.provide(TestHost.layer()), Effect.provide(AtomRegistry.layer)))

it.effect("a reader of UiAtom.family moves to the member its props or Model pick, without remounting", () =>
  Effect.gen(function*() {
    const AppMessage = UiSchema.TaggedEnum({ Moved: {} })
    const App = Component.define({
      name: "App",
      model: Schema.String,
      message: AppMessage
    }).make({
      init: () => "a",
      update: () => "c",
      view: (h, id) =>
        h.el("div", [
          h.el("button").on("click", AppMessage.Moved()).children("move"),
          TodoView(h, { key: "A", props: { id } }),
          TodoView(h, { key: "B", props: { id: "b" } })
        ])
    })
    const registry = AtomRegistry.make()
    yield* Effect.gen(function*() {
      const root = yield* TestHost.mount(App, {})
      const click = (text: string) => Locator.fire(root.get(Locator.text(text)), "click")
      assert.deepStrictEqual(memberListeners(registry), [1, 1, 0, 0])
      const rendersB = renders.b

      // The parent passes another id.
      click("move")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "movec:open:0;pin cb:open:0;pin b")
      assert.deepStrictEqual(memberListeners(registry), [0, 1, 1, 0])
      assert.strictEqual(renders.b, rendersB)
      click("c:open:0;")
      click("b:open:0;")
      yield* TestHost.settle

      // One of its own messages pins another id in its Model.
      click("pin c")
      yield* TestHost.settle
      assert.strictEqual(root.text(), "moved:open:1;pin cb:done:1;pin b")
      assert.deepStrictEqual(memberListeners(registry), [0, 1, 0, 1])
      click("d:open:1;")
      yield* TestHost.settle
      // A's writes followed its member and left `a` alone.
      assert.deepStrictEqual(
        ["a", "b", "c", "d"].map((id) => registry.get(todoAtom(id)).done),
        [false, true, true, true]
      )

      const log = root.log()
      assert.strictEqual(
        log.filter((entry) => entry._tag === "Mounted" && entry.path === "/App/TodoView[A]").length,
        1
      )
      for (const entries of [log, log.map(MessageLog.makeEncoder().encode)]) {
        const replay = Story.fromLog(TodoView, entries, {
          path: "/App/TodoView[A]"
        })
        assert.isUndefined(replay.divergence)
        assert.deepStrictEqual(replay.model, { pinned: "d", toggles: 2 })
        assert.deepStrictEqual(replay.shared?.todo, { title: "d", done: true })
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(TestHost.layer()),
      Effect.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry))
    )
    assert.deepStrictEqual(memberListeners(registry), [0, 0, 0, 0])
  }))
