import { Effect, Latch, Layer, Schema } from "effect"
import { Command, Component, Query } from "effect/ui"
import { TestHost } from "effect/ui/testing"

// Queue the edit so it can be stopped before reaching the server or released to confirm the patch.
export const holdPatch = Effect.fnUntraced(
  function*(patch: Query.Patch, invalidates: ReadonlyArray<Query.Target> = []) {
    const cache = yield* Query.Cache
    const gate = yield* Latch.make()
    class Edit extends Command.Service<Edit>()("Edit", {
      mode: "queue",
      args: { edit: Schema.Boolean },
      optimistic: ({ edit }) => edit ? [patch] : [],
      invalidates: ({ edit }) => edit ? invalidates : []
    }) {}
    const Editor = Component.define({ name: "Editor", model: Schema.Null, message: Schema.Null }).make({
      init: ($) => $.set(null).run(Edit.make({ edit: false })).run(Edit.make({ edit: true })),
      update: ($) => $.run(Command.interrupt(Edit)),
      view: (h) => h.el("div")
    }).pipe(Component.provide([
      Layer.succeed(Query.Cache, cache),
      Edit.toLayer(() => Effect.as(gate.await, Component.noop))
    ]))
    const host = yield* Layer.build(TestHost.layer())
    const settle = Effect.provideContext(TestHost.settle, host)
    const root = yield* TestHost.mount(Editor, {}).pipe(Effect.provideContext(host))
    yield* settle
    return {
      succeed: Effect.andThen(gate.open, settle),
      stop: Effect.andThen(Effect.sync(() => root.send(null)), settle)
    }
  }
)
