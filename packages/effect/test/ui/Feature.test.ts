import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Schema, Scope } from "effect"
import { Assert } from "effect/testing"
import { Feature } from "effect/ui"
import { SaveTodo, Todo, TodoItem, TodoItemEvents, TodoItemMessage } from "./fixtures/components.ts"

class Todos extends Feature.Service<Todos>()("Todos", {
  props: Schema.Struct({ todo: Todo }),
  events: TodoItemEvents
}) {}

describe("Feature", () => {
  it("is a Context.Service carrying the contract's Schemas", () => {
    Assert.strictEquals(Todos.key, "feature/Todos")
    Assert.strictEquals(Todos[Feature.TypeId].name, "Todos")
    Assert.strictEquals(Todos.events, TodoItemEvents)
    Assert.isTrue(Feature.isService(Todos))
    Assert.isFalse(Feature.isService(TodoItem))
  })

  it("defaults events to Schema.Never", () => {
    class Quiet extends Feature.Service<Quiet>()("Quiet", { props: Schema.Struct({}) }) {}
    Assert.strictEquals(Quiet.events, Schema.Never)
  })

  it.effect("layer closes the implementation's requirements with the build site's Context, minus Scope", () =>
    Effect.gen(function*() {
      const fake = Layer.succeed(
        SaveTodo,
        () => Effect.succeed(TodoItemMessage.Saved())
      )
      const layer = Todos.toLayer(TodoItem).pipe(Layer.provide(fake))
      const context = yield* Layer.build(layer)
      const todos = Context.get(context, Todos)
      Assert.strictEquals<unknown>(todos.component, TodoItem)
      Assert.isSome(Context.getOption(todos.context, SaveTodo))
      Assert.isNone(Context.getOption(todos.context, Scope.Scope))
    }).pipe(Effect.scoped))
})
