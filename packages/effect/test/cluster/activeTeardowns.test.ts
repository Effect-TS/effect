import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { EntityAddress, EntityId, EntityType, ShardId } from "effect/cluster"
import { ActiveTeardowns } from "effect/cluster/internal/activeTeardowns"

const address = EntityAddress.make({
  shardId: ShardId.make("active-teardown-unit", 1),
  entityType: EntityType.make("ActiveTeardownUnit"),
  entityId: EntityId.make("1")
})

it("releases entity keys so membership returns to baseline", () => {
  const teardowns = new ActiveTeardowns()
  teardowns.acquireEntity(address)
  assert.isTrue(teardowns.isActive(address))
  teardowns.releaseEntity(address)
  assert.isFalse(teardowns.isActive(address))
})

it("refcounts overlapping acquires", () => {
  const teardowns = new ActiveTeardowns()
  teardowns.acquireEntity(address)
  teardowns.acquireEntity(address)
  teardowns.releaseEntity(address)
  assert.isTrue(teardowns.isActive(address))
  teardowns.releaseEntity(address)
  assert.isFalse(teardowns.isActive(address))
})

it("keeps teardowns separate between instances", () => {
  const teardowns = new ActiveTeardowns()
  teardowns.acquireEntityType(address.entityType)
  assert.isFalse(new ActiveTeardowns().isActive(address))
  teardowns.releaseEntityType(address.entityType)
})

it.effect("aroundEntityType restores the key after the effect", () =>
  Effect.gen(function*() {
    const teardowns = new ActiveTeardowns()
    yield* teardowns.aroundEntityType(
      "ActiveTeardownUnit",
      Effect.sync(() => {
        assert.isTrue(teardowns.isActive(address))
      })
    )
    assert.isFalse(teardowns.isActive(address))
  }))
