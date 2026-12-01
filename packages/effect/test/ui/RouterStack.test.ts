import { Effect, Schema } from "effect"
import { Route, Router, RouterStack } from "effect/ui"
import { assert, describe, it } from "vitest"

const AppRoute = Route.union({
  Home: Route.make("/"),
  Person: Route.make("/people/:id", { params: { id: Schema.Number } })
})

describe("RouterStack.follow", () => {
  it("keeps the top entry's id for a route on the same page, and never reuses an id", () => {
    const person = (id: number) => AppRoute.Person({ params: { id } })
    const ids = (stack: RouterStack.Stack<typeof AppRoute.Type>) => stack.map((entry) => entry.id)
    let stack: RouterStack.Stack<typeof AppRoute.Type> = [
      { id: 0, route: AppRoute.Home() },
      { id: 1, route: person(1) }
    ]
    stack = RouterStack.follow(AppRoute, stack, {
      index: 1,
      id: 2,
      route: person(2)
    })
    assert.deepStrictEqual(ids(stack), [0, 2])
    stack = RouterStack.follow(AppRoute, stack, {
      index: 1,
      id: 3,
      route: person(2)
    })
    assert.deepStrictEqual(ids(stack), [0, 2])
    // A new entry's id is never one the stack holds.
    stack = RouterStack.follow(AppRoute, stack, {
      index: 2,
      id: 2,
      route: person(2)
    })
    assert.deepStrictEqual(ids(stack), [0, 2, 3])
  })
})

describe("RouterStack.layer", () => {
  it("starts each build at `url`, on a history of its own", async () => {
    const layer = RouterStack.layer({
      routes: AppRoute,
      url: AppRoute.Person.href({ params: { id: 2 } })
    })
    const visit = Effect.gen(function*() {
      const router = yield* Router.Router
      const start = router.location().route
      yield* router.push(AppRoute.Person({ params: { id: 1 } }))
      return start
    }).pipe(Effect.provide(layer), Effect.scoped)
    const start = AppRoute.Person({ params: { id: 2 } })
    assert.deepStrictEqual(await Effect.runPromise(visit), start)
    assert.deepStrictEqual(await Effect.runPromise(visit), start)
  })
})
