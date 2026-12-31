import { assert, it } from "@effect/vitest"
import { Effect, Scope } from "effect"
import { EntityAddress, EntityId, EntityType, ShardId } from "effect/cluster"
import { ActiveTeardowns } from "effect/cluster/internal/activeTeardowns"

const address = EntityAddress.make({
  shardId: ShardId.make("active-teardown-unit", 1),
  entityType: EntityType.make("ActiveTeardownUnit"),
  entityId: EntityId.make("1")
})

it("tracks one activation, not others at the same address", () => {
  const teardowns = new ActiveTeardowns()
  const activation = Scope.makeUnsafe()
  teardowns.acquireActivation(activation)
  assert.isTrue(teardowns.isActive(address, activation))
  assert.isFalse(teardowns.isActive(address, Scope.makeUnsafe()))
  assert.isFalse(teardowns.isActive(address, undefined))
  teardowns.releaseActivation(activation)
  assert.isFalse(teardowns.isActive(address, activation))
})

it("refcounts overlapping acquires", () => {
  const teardowns = new ActiveTeardowns()
  const activation = Scope.makeUnsafe()
  teardowns.acquireActivation(activation)
  teardowns.acquireActivation(activation)
  teardowns.releaseActivation(activation)
  assert.isTrue(teardowns.isActive(address, activation))
  teardowns.releaseActivation(activation)
  assert.isFalse(teardowns.isActive(address, activation))
})

it.effect("aroundEntityType restores the key after the effect", () =>
  Effect.gen(function*() {
    const teardowns = new ActiveTeardowns()
    yield* teardowns.aroundEntityType(
      "ActiveTeardownUnit",
      Effect.sync(() => {
        assert.isTrue(teardowns.isActive(address, undefined))
      })
    )
    assert.isFalse(teardowns.isActive(address, undefined))
  }))
