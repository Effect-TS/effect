import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import * as Exit from "effect/Exit"
import * as LayerRef from "effect/LayerRef"
import * as Scope from "effect/Scope"
import { Assert } from "effect/testing"

class Resource extends Context.Service<Resource, { readonly id: number }>()("LayerRefTest/Resource") {}

const makeLayer = (acquired: Array<number>, released: Array<number>) =>
  Layer.effect(Resource)(
    Effect.acquireRelease(
      Effect.sync(() => {
        const id = acquired.length + 1
        acquired.push(id)
        return { id }
      }),
      (resource) =>
        Effect.sync(() => {
          released.push(resource.id)
        })
    )
  )

describe("LayerRef", () => {
  it.effect("make lazily acquires and releases resources", () =>
    Effect.gen(function*() {
      const acquired: Array<number> = []
      const released: Array<number> = []
      const refScope = yield* Scope.make()
      const ref = yield* LayerRef.make(makeLayer(acquired, released)).pipe(Scope.provide(refScope))

      Assert.equals(acquired, [])
      Assert.equals(released, [])

      const context = yield* Effect.scoped(ref.contextEffect)
      Assert.strictEquals(Context.get(context, Resource).id, 1)
      Assert.equals(acquired, [1])
      Assert.equals(released, [1])

      const contextFromLayer = yield* Effect.scoped(Layer.build(ref.get))
      Assert.strictEquals(Context.get(contextFromLayer, Resource).id, 2)
      Assert.equals(acquired, [1, 2])
      Assert.equals(released, [1, 2])

      yield* Scope.close(refScope, Exit.void)
      Assert.equals(released, [1, 2])
    }))

  it.effect("invalidate releases an idle resource and acquires a fresh one", () =>
    Effect.gen(function*() {
      const acquired: Array<number> = []
      const released: Array<number> = []
      const refScope = yield* Scope.make()
      const ref = yield* LayerRef.make(makeLayer(acquired, released), {
        idleTimeToLive: "1 minute"
      }).pipe(Scope.provide(refScope))

      const context = yield* Effect.scoped(ref.contextEffect)
      Assert.strictEquals(Context.get(context, Resource).id, 1)
      Assert.equals(acquired, [1])
      Assert.equals(released, [])

      const cachedContext = yield* Effect.scoped(ref.contextEffect)
      Assert.strictEquals(Context.get(cachedContext, Resource).id, 1)
      Assert.equals(acquired, [1])
      Assert.equals(released, [])

      yield* ref.invalidate
      Assert.equals(released, [1])

      const freshContext = yield* Effect.scoped(ref.contextEffect)
      Assert.strictEquals(Context.get(freshContext, Resource).id, 2)
      Assert.equals(acquired, [1, 2])
      Assert.equals(released, [1])

      yield* Scope.close(refScope, Exit.void)
      Assert.equals(released, [1, 2])
    }))

  it.live("invalidate rebuilds while an earlier borrower holds its context", () =>
    Effect.gen(function*() {
      const acquired: Array<number> = []
      const released: Array<number> = []
      const layer = makeLayer(acquired, released)
      const ref = yield* LayerRef.make(layer)

      const ids = yield* Effect.gen(function*() {
        const provided = yield* Resource
        const borrowerScope = yield* Scope.make()
        const borrowed = yield* ref.contextEffect.pipe(Scope.provide(borrowerScope))

        yield* ref.invalidate
        const fresh = yield* Effect.scoped(ref.contextEffect)
        Assert.equals(released, [3])

        yield* Scope.close(borrowerScope, Exit.void)
        Assert.equals(released, [3, 2])
        return [provided.id, Context.get(borrowed, Resource).id, Context.get(fresh, Resource).id]
      }).pipe(Effect.provide(layer))

      Assert.equals(ids, [1, 2, 3])
      Assert.equals(released, [3, 2, 1])
    }))

  it.effect("invalidate shares parent-memoized dependencies across rebuilds", () =>
    Effect.gen(function*() {
      let sharedBuilds = 0
      const acquired: Array<number> = []
      const released: Array<number> = []
      class Shared extends Context.Service<Shared, number>()("LayerRefTest/Shared") {}
      const sharedLayer = Layer.effect(Shared)(Effect.sync(() => ++sharedBuilds))

      class ResourceRef extends LayerRef.Service<ResourceRef>()("LayerRefTest/SharedDepRef", {
        layer: makeLayer(acquired, released).pipe(Layer.provide(sharedLayer)),
        dependencies: [sharedLayer]
      }) {}

      yield* Effect.gen(function*() {
        const borrowerScope = yield* Scope.make()
        const first = yield* ResourceRef.contextEffect.pipe(Scope.provide(borrowerScope))
        yield* ResourceRef.invalidate
        const second = yield* Effect.scoped(ResourceRef.contextEffect)
        Assert.strictEquals(Context.get(first, Resource).id, 1)
        Assert.strictEquals(Context.get(second, Resource).id, 2)
        Assert.strictEquals(sharedBuilds, 1)
        yield* Scope.close(borrowerScope, Exit.void)
      }).pipe(Effect.provide(ResourceRef.layer))
    }))

  it.effect("preload acquires the resource when the LayerRef is created", () =>
    Effect.gen(function*() {
      const acquired: Array<number> = []
      const released: Array<number> = []
      const refScope = yield* Scope.make()
      const ref = yield* LayerRef.make(makeLayer(acquired, released), {
        idleTimeToLive: "1 minute",
        preload: true
      }).pipe(Scope.provide(refScope))

      Assert.equals(acquired, [1])
      Assert.equals(released, [])

      const context = yield* Effect.scoped(ref.contextEffect)
      Assert.strictEquals(Context.get(context, Resource).id, 1)
      Assert.equals(acquired, [1])
      Assert.equals(released, [])

      yield* Scope.close(refScope, Exit.void)
      Assert.equals(released, [1])
    }))

  it.effect("Service exposes layer, get, contextEffect, and invalidate", () =>
    Effect.gen(function*() {
      const acquired: Array<number> = []
      const released: Array<number> = []

      class ResourceRef extends LayerRef.Service<ResourceRef>()("LayerRefTest/ResourceRef", {
        layer: makeLayer(acquired, released),
        idleTimeToLive: "1 minute"
      }) {}

      yield* Effect.gen(function*() {
        const context = yield* Effect.scoped(ResourceRef.contextEffect)
        Assert.strictEquals(Context.get(context, Resource).id, 1)

        const contextFromLayer = yield* Effect.scoped(Layer.build(ResourceRef.get))
        Assert.strictEquals(Context.get(contextFromLayer, Resource).id, 1)
        Assert.equals(acquired, [1])
        Assert.equals(released, [])

        yield* ResourceRef.invalidate
        Assert.equals(released, [1])

        const freshContext = yield* Effect.scoped(ResourceRef.contextEffect)
        Assert.strictEquals(Context.get(freshContext, Resource).id, 2)
        Assert.equals(acquired, [1, 2])
      }).pipe(Effect.provide(ResourceRef.layer))

      Assert.equals(released, [1, 2])
    }))
})
