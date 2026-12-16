import { describe, it } from "@effect/vitest"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import { KeyValueStore } from "effect/persistence"
import { Assert } from "effect/testing"
import { Command, Component, Query, UiSchema } from "effect/ui"
import * as schedule from "effect/ui/internal/schedule"
import { SaveTodo, Search, TodoItemMessage, Upload } from "./fixtures/components.ts"

const noSpan: Command.SpanContext = {
  traceId: "00000000000000000000000000000000",
  spanId: "0000000000000000",
  sampled: false
}

const todo = { id: "t1", title: "buy milk", done: false }

class Ticks extends Command.Service<Ticks>()(
  "Ticks",
  {
    args: { n: Schema.Number },
    success: Schema.Number,
    stream: true,
    invalidates: () => []
  }
) {
  static readonly layer = this.toLayer(({ n }) => Stream.fromIterable(Array.from({ length: n }, (_, i) => i)))
}

class SaveFailed extends Schema.TaggedError<SaveFailed>()("SaveFailed", {
  reason: Schema.String
}) {}

class Save extends Command.Service<Save>()(
  "Save",
  {
    args: { title: Schema.String },
    success: Schema.String,
    error: SaveFailed,
    invalidates: () => []
  }
) {
  static readonly layer = this.toLayer(({ title }) =>
    title === ""
      ? Effect.fail(new SaveFailed({ reason: "empty" }))
      : Effect.succeed(title)
  )
}

const failingKv = Layer.succeed(
  KeyValueStore.KeyValueStore,
  KeyValueStore.makeStringOnly({
    get: () =>
      Effect.fail(
        new KeyValueStore.KeyValueStoreError({
          message: "disk full",
          method: "get",
          key: ""
        })
      ),
    set: () =>
      Effect.fail(
        new KeyValueStore.KeyValueStoreError({
          message: "disk full",
          method: "set",
          key: ""
        })
      ),
    remove: () =>
      Effect.fail(
        new KeyValueStore.KeyValueStoreError({
          message: "disk full",
          method: "remove",
          key: ""
        })
      ),
    clear: Effect.void,
    size: Effect.succeed(0),
    keys: Effect.succeed([])
  })
)

describe("Command", () => {
  describe("Service", () => {
    it("is a Context.Service whose key is the Command's name", () => {
      Assert.strictEquals(SaveTodo.key, "todos/SaveTodo")
      Assert.strictEquals(Command.nameOf(SaveTodo), "todos/SaveTodo")
      Assert.isTrue(Command.isDefinition(SaveTodo))
      Assert.isFalse(SaveTodo.stream)
      Assert.strictEquals(SaveTodo.mode, "concurrent")
    })

    it("make issues a Command carrying the name and arguments", () => {
      const command = SaveTodo.make(todo)
      Assert.isTrue(Command.isCommand(command))
      Assert.strictEquals(command._tag, "Effect")
      Assert.strictEquals(command.name, "todos/SaveTodo")
      Assert.equals(command.args, todo)
      Assert.strictEquals(command.groupKey, undefined)
    })

    it("defaults omitted invalidates to no targets and exposes success and error Schemas", () => {
      class NoInvalidation extends Command.Service<NoInvalidation>()(
        "NoInvalidation",
        { args: {}, success: Schema.Void }
      ) {}
      Assert.equals(NoInvalidation.make().invalidates, [])
      Assert.strictEquals(NoInvalidation.success, Schema.Void)
      Assert.strictEquals(NoInvalidation.error, Schema.Never)
      Assert.strictEquals(Save.success, Schema.String)
      Assert.strictEquals(Save.error, SaveFailed)
    })

    it("computes invalidates and optimistic from the args at issue, and writes from the success", () => {
      class Rename extends Command.Service<Rename>()(
        "Rename",
        {
          args: { id: Schema.String, name: Schema.String },
          success: Schema.String,
          invalidates: ({ id }) => [Query.Tag(`user:${id}`)],
          optimistic: ({ id, name }) => [{ id, name }] as any,
          writes: (success, { id }) => [{ id, success }] as any
        }
      ) {}
      const command = Rename.make({ id: "u1", name: "ada" })
      Assert.equals(command.invalidates, [Query.Tag("user:u1")])
      Assert.equals(command.optimistic as unknown, [{
        id: "u1",
        name: "ada"
      }])
      Assert.equals(command.writes?.("ADA") as unknown, [{
        id: "u1",
        success: "ADA"
      }])
    })

    it.effect("the implementation is tested against a fake of what it uses", () =>
      Effect.gen(function*() {
        const kv = yield* KeyValueStore.KeyValueStore
        const message = yield* SaveTodo.make(todo).effect
        Assert.equals(message, TodoItemMessage.Saved())
        Assert.strictEquals(yield* kv.get("todo/t1"), JSON.stringify(todo))
      }).pipe(
        Effect.provide(
          SaveTodo.layer.pipe(Layer.provideMerge(KeyValueStore.layerMemory))
        )
      ))

    it.effect("the implementation owns the error policy", () =>
      Effect.gen(function*() {
        const message = yield* SaveTodo.make(todo).effect
        Assert.equals(
          message,
          TodoItemMessage.SaveFailed({ reason: "disk full" })
        )
      }).pipe(Effect.provide(SaveTodo.layer.pipe(Layer.provide(failingKv)))))

    it.effect("a fake is toLayer or Layer.succeed", () =>
      Effect.gen(function*() {
        Assert.equals(
          yield* SaveTodo.make(todo).effect.pipe(
            Effect.provide(
              SaveTodo.toLayer(() => Effect.succeed(TodoItemMessage.SaveFailed({ reason: "mocked" })))
            )
          ),
          TodoItemMessage.SaveFailed({ reason: "mocked" })
        )
        Assert.equals(
          yield* SaveTodo.make(todo).effect.pipe(
            Effect.provide(
              Layer.succeed(
                SaveTodo,
                () => Effect.succeed(TodoItemMessage.Saved())
              )
            )
          ),
          TodoItemMessage.Saved()
        )
      }))

    it.effect("a stream service runs its Stream", () =>
      Effect.gen(function*() {
        const items = yield* Stream.runCollect(Ticks.make({ n: 3 }).stream)
        Assert.equals(items, [0, 1, 2])
        Assert.isTrue(Ticks.stream)
        Assert.strictEquals(Ticks.make({ n: 3 })._tag, "Stream")
      }).pipe(Effect.provide(Ticks.layer)))
  })

  describe("match", () => {
    it("a body with a typed error issues an Unmatched Command", () => {
      Assert.isTrue(Command.isUnmatched(Save.make({ title: "milk" })))
      Assert.isFalse(Command.isUnmatched(Search.make({ text: "x" })))
    })

    it.effect("maps both channels to messages", () =>
      Effect.gen(function*() {
        const matched = (title: string) =>
          Save.make({ title }).pipe(Command.match({
            onSuccess: (saved) => `saved ${saved}`,
            onFailure: (error) => `failed ${error.reason}`
          }))
        Assert.isFalse(Command.isUnmatched(matched("milk")))
        Assert.strictEquals(yield* matched("milk").effect, "saved milk")
        Assert.strictEquals(yield* matched("").effect, "failed empty")
        Assert.strictEquals(
          matched("").reject?.(new SaveFailed({ reason: "x" }), noSpan),
          "failed x"
        )
      }).pipe(Effect.provide(Save.layer)))

    it.effect("a defect isn't mapped", () =>
      Effect.gen(function*() {
        const exit = yield* Effect.exit(
          Save.make({ title: "milk" }).pipe(
            Command.match({ onSuccess: () => "ok", onFailure: () => "failed" })
          ).effect
        )
        Assert.isTrue(Exit.hasDies(exit))
      }).pipe(Effect.provide(Layer.succeed(Save, () => Effect.die("boom")))))

    it.effect("map after match maps both channels", () =>
      Effect.gen(function*() {
        const command = Save.make({ title: "" }).pipe(
          Command.match({
            onSuccess: () => "ok",
            onFailure: (error) => error.reason
          }),
          Command.map((message) => message.length)
        )
        Assert.strictEquals(yield* command.effect, 5)
      }).pipe(Effect.provide(Save.layer)))
  })

  describe("make", () => {
    it("returns a factory whose Commands carry the options", () => {
      Assert.strictEquals(Search.name, "Search")
      Assert.strictEquals(Search.mode, "switch")
      const command = Search.make({ text: "x" })
      Assert.strictEquals(command._tag, "Effect")
      Assert.equals([
        command.name,
        command.args,
        command.mode,
        command.groupKey
      ], [
        "Search",
        { text: "x" },
        "switch",
        undefined
      ])
      Assert.equals(Effect.runSync(command.effect), {
        _tag: "Results",
        items: ["x"]
      })
    })

    it("make issues when detached from the definition", () => {
      const { make } = Search
      Assert.equals(make({ text: "y" }).args, { text: "y" })
    })

    it("a Command with no args takes none", () => {
      const Ping = Command.make(
        "Ping",
        { args: {} },
        () => Effect.succeed("pong")
      )
      Assert.equals(Ping.make().args, {})
      Assert.strictEquals(Effect.runSync(Ping.make().effect), "pong")
    })

    it("derives the group key from the group fields", () => {
      const command = Upload.make({ name: "photo.png" })
      Assert.strictEquals(command._tag, "Stream")
      Assert.strictEquals(command.groupKey, `{"name":"photo.png"}`)
      Assert.isTrue(Upload.stream)
    })

    it("the group key is the canonical JSON of the encoded group fields", () => {
      const Page = Command.make(
        "Page",
        {
          args: {
            tab: Schema.String,
            page: Schema.NumberFromString,
            note: Schema.String
          },
          group: ["tab", "page"]
        },
        () => Effect.void
      )
      const a = Page.make({ page: 2, tab: "all", note: "a" })
      const b = Page.make({ note: "b", tab: "all", page: 2 })
      Assert.strictEquals(a.groupKey, `{"page":"2","tab":"all"}`)
      Assert.strictEquals(a.groupKey, b.groupKey)
      Assert.notStrictEquals(
        Page.make({ page: 3, tab: "all", note: "a" }).groupKey,
        a.groupKey
      )
    })

    it("a File outside the group doesn't take part in the group key", () => {
      const UploadFile = Command.make(
        "UploadFile",
        {
          args: { folder: Schema.String, file: Schema.instanceOf(File) },
          group: ["folder"]
        },
        ({ file }) => Effect.succeed(file.name)
      )
      const command = UploadFile.make({
        folder: "photos",
        file: new File(["x"], "me.png")
      })
      Assert.strictEquals(command.groupKey, `{"folder":"photos"}`)
      Assert.strictEquals(Effect.runSync(command.effect), "me.png")
    })

    it("a group field must be one of the args", () => {
      Assert.match(
        Assert.throws(() =>
          Command.make("Bad", {
            args: { a: Schema.String },
            group: ["b" as any]
          }, () => Effect.void), Error).message,
        /group field "b"/
      )
    })

    it("the work field of the other kind is undefined", () => {
      Assert.strictEquals(Upload.make({ name: "photo.png" }).effect, undefined)
      Assert.strictEquals(Search.make({ text: "x" }).stream, undefined)
      Assert.strictEquals(
        Command.map(Upload.make({ name: "photo.png" }), () => 1).effect,
        undefined
      )
    })
  })

  describe("map", () => {
    it("keeps the name, arguments and options, and maps the result", () => {
      const mapped = Search.make({ text: "x" }).pipe(
        Command.map((message) => (message as { readonly _tag: string })._tag)
      )
      Assert.strictEquals(mapped._tag, "Effect")
      if (mapped._tag !== "Effect") return
      Assert.equals([mapped.name, mapped.args, mapped.mode], [
        "Search",
        { text: "x" },
        "switch"
      ])
      Assert.strictEquals(Effect.runSync(mapped.effect), "Results")
      Assert.strictEquals(
        mapped.resolve({ _tag: "Results", items: [] }, noSpan),
        "Results"
      )
    })

    it("leaves an Interrupt unchanged", () => {
      const interrupt = Command.interrupt(Upload, { name: "photo.png" })
      Assert.equals([
        interrupt._tag,
        interrupt.name,
        interrupt.groupKey
      ], [
        "Interrupt",
        "Upload",
        `{"name":"photo.png"}`
      ])
      Assert.strictEquals(Command.interrupt(Upload).groupKey, undefined)
      Assert.strictEquals(Command.map(interrupt, () => 1), interrupt)
    })
  })

  describe("as", () => {
    it.effect("replaces effect and stream messages while keeping the issued Command", () =>
      Effect.gen(function*() {
        const message = { _tag: "Done" }
        const original = Search.make({ text: "x" })
        const mapped = original.pipe(Command.as(message))
        Assert.strictEquals(yield* mapped.effect, message)
        Assert.strictEquals(
          mapped.resolve({ _tag: "Results", items: [] }, noSpan),
          message
        )
        Assert.equals([mapped.name, mapped.args, mapped.mode], [
          "Search",
          { text: "x" },
          "switch"
        ])
        const stream = Command.as(Ticks.make({ n: 2 }), message)
        Assert.equals(yield* Stream.runCollect(stream.stream), [
          message,
          message
        ])
        const matched = Save.make({ title: "" }).pipe(
          Command.match({ onSuccess: () => "ok", onFailure: () => "failed" }),
          Command.as(message)
        )
        Assert.strictEquals(yield* matched.effect, message)
        Assert.strictEquals(
          matched.reject?.(new SaveFailed({ reason: "empty" }), noSpan),
          message
        )
        const interrupt = Command.interrupt(Ticks)
        Assert.strictEquals(Command.as(interrupt, message), interrupt)
      }).pipe(Effect.provide(Ticks.layer), Effect.provide(Save.layer)))
  })

  describe("asNoop", () => {
    it.effect("replaces every result with Component.noop, keeping the issued Command", () =>
      Effect.gen(function*() {
        const silent = Search.make({ text: "x" }).pipe(Command.asNoop)
        Assert.equals([silent.name, silent.args, silent.mode], [
          "Search",
          { text: "x" },
          "switch"
        ])
        Assert.strictEquals(yield* silent.effect, Component.noop)
        Assert.strictEquals(
          silent.resolve({ _tag: "Results", items: [] }, noSpan),
          Component.noop
        )
        const stream = Command.asNoop(Ticks.make({ n: 2 }))
        Assert.equals(yield* Stream.runCollect(stream.stream), [
          Component.noop,
          Component.noop
        ])
        const matched = Save.make({ title: "" }).pipe(
          Command.match({ onSuccess: () => "ok", onFailure: () => "failed" }),
          Command.asNoop
        )
        Assert.strictEquals(
          matched.reject?.(new SaveFailed({ reason: "empty" }), noSpan),
          Component.noop
        )
        const interrupt = Command.interrupt(Ticks)
        Assert.strictEquals(Command.asNoop(interrupt), interrupt)
      }).pipe(Effect.provide(Ticks.layer), Effect.provide(Save.layer)))

    it("Component.noop is a frozen object holding only its type id, and isNoop checks the type id", () => {
      Assert.equals(Object.entries(Component.noop), [[
        "~effect/ui/Component/Noop",
        "~effect/ui/Component/Noop"
      ]])
      Assert.isTrue(Object.isFrozen(Component.noop))
      Assert.isTrue(Component.isNoop(Component.noop))
      // A copy from another copy of effect is a different object with the same type id.
      Assert.isTrue(
        Component.isNoop({
          "~effect/ui/Component/Noop": "~effect/ui/Component/Noop"
        })
      )
      Assert.isFalse(Component.isNoop({ "~effect/ui/Component/Noop": true }))
      Assert.isFalse(Component.isNoop(Symbol.for("~effect/ui/Component/Noop")))
      Assert.isFalse(Component.isNoop(undefined))
      Assert.isFalse(Component.isNoop({ _tag: "Done" }))
    })
  })

  describe("schedule", () => {
    const Message = UiSchema.TaggedEnum({ Done: {} })
    const done = () => Effect.succeed(Message.Done())
    const concurrent = Command.make("C", { args: {} }, done)
    const switching = Command.make("S", { args: {}, mode: "switch" }, done)
    const queueing = Command.make("Q", {
      args: { key: Schema.String },
      mode: "queue",
      group: ["key"]
    }, done)
    const q = (key: string) => queueing.make({ key })
    const entry = (
      command: Command.Issued<any, any, any, "Effect">,
      status: schedule.Status = "running"
    ): schedule.Entry<string> => ({
      name: command.name,
      key: command.groupKey,
      mode: command.mode,
      status,
      value: `${command.name}:${command.groupKey ?? ""}:${status}`
    })

    it("concurrent starts alongside the group", () => {
      Assert.equals(
        schedule.schedule([entry(concurrent.make())], concurrent.make()),
        {
          action: "start",
          interrupt: []
        }
      )
    })

    it("switch interrupts the group, not other Commands, and waits for the fibers it cut", () => {
      const other = entry(concurrent.make())
      const decision = schedule.schedule(
        [entry(switching.make()), other, entry(switching.make(), "queued")],
        switching.make()
      )
      Assert.strictEquals(decision.action, "queue")
      Assert.equals(decision.interrupt.map((e) => e.value), [
        "S::running",
        "S::queued"
      ])
      Assert.equals(schedule.schedule([other], switching.make()), {
        action: "start",
        interrupt: []
      })
    })

    it("a stopping run holds its group until its fiber exits, and isn't interrupted again", () => {
      const stopping = entry(q("a"), "stopping")
      Assert.strictEquals(schedule.schedule([stopping], q("a")).action, "queue")
      Assert.equals(
        schedule.schedule(
          [entry(switching.make(), "stopping")],
          switching.make()
        ),
        {
          action: "queue",
          interrupt: []
        }
      )
      Assert.equals(
        schedule.schedule([stopping], Command.interrupt(queueing)).interrupt,
        []
      )
      const queued = entry(q("a"), "queued")
      Assert.isUndefined(schedule.next([stopping, queued], queued))
      Assert.strictEquals(schedule.next([queued], queued), queued)
    })

    it("queue waits per group, and the oldest queued run starts when the running one ends", () => {
      const a = entry(q("a"))
      Assert.strictEquals(schedule.schedule([a], q("a")).action, "queue")
      Assert.strictEquals(schedule.schedule([a], q("b")).action, "start")
      const queued1 = entry(q("a"), "queued")
      const queued2 = { ...entry(q("a"), "queued"), value: "second" }
      Assert.strictEquals(schedule.next([queued1, queued2], a), queued1)
      Assert.isUndefined(schedule.next([a, queued1], { ...a, value: "another" }))
    })

    it("an interrupt stops nothing new and interrupts by name, or by name and group", () => {
      const a = entry(q("a"))
      const b = entry(q("b"))
      Assert.equals(
        schedule.schedule([a, b], Command.interrupt(queueing)).interrupt,
        [a, b]
      )
      Assert.equals(
        schedule.schedule([a, b], Command.interrupt(queueing, { key: "b" })),
        {
          action: "none",
          interrupt: [b]
        }
      )
    })
  })
})
