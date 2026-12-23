import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import type { EntityAddress } from "../EntityAddress.ts"
import type { ShardId } from "../ShardId.ts"

const entityKey = (address: EntityAddress): string =>
  `entity:${address.entityType}:${address.entityId}:${address.shardId.toString()}`

const shardKey = (shardId: ShardId): string => `shard:${shardId.toString()}`

const entityTypeKey = (entityType: string): string => `type:${entityType}`

/**
 * Entity, shard, and entity type teardowns in progress on one `Sharding`
 * instance. Interrupts caused by these teardowns are transient, so persisted
 * requests made from inside them are not cancelled.
 *
 * @internal
 */
export class ActiveTeardowns {
  private readonly counts = new Map<string, number>()

  private acquire(key: string): void {
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
  }

  private release(key: string): void {
    const n = this.counts.get(key)
    if (n === undefined) return
    if (n <= 1) this.counts.delete(key)
    else this.counts.set(key, n - 1)
  }

  private around<A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      this.acquire(key)
      return Effect.ensuring(effect, Effect.sync(() => this.release(key)))
    })
  }

  acquireEntity(address: EntityAddress): void {
    this.acquire(entityKey(address))
  }

  releaseEntity(address: EntityAddress): void {
    this.release(entityKey(address))
  }

  acquireEntityType(entityType: string): void {
    this.acquire(entityTypeKey(entityType))
  }

  releaseEntityType(entityType: string): void {
    this.release(entityTypeKey(entityType))
  }

  aroundEntity<A, E, R>(address: EntityAddress, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return this.around(entityKey(address), effect)
  }

  aroundShard<A, E, R>(shardId: ShardId, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return this.around(shardKey(shardId), effect)
  }

  aroundEntityType<A, E, R>(entityType: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return this.around(entityTypeKey(entityType), effect)
  }

  isActive(address: EntityAddress): boolean {
    return this.counts.has(entityKey(address)) ||
      this.counts.has(shardKey(address.shardId)) ||
      this.counts.has(entityTypeKey(address.entityType))
  }

  isShardActive(shardId: ShardId): boolean {
    return this.counts.has(shardKey(shardId))
  }
}

/**
 * Supplies the teardowns tracked by a `Sharding` instance. Each instance
 * creates its own when this is absent.
 *
 * @internal
 */
export const CurrentActiveTeardowns = Context.Service<ActiveTeardowns>("effect/cluster/ActiveTeardowns")
