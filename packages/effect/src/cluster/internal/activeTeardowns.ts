import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import type * as Scope from "../../Scope.ts"
import type { EntityAddress } from "../EntityAddress.ts"
import type { ShardId } from "../ShardId.ts"

const shardKey = (shardId: ShardId): string => `shard:${shardId.toString()}`

const entityTypeKey = (entityType: string): string => `type:${entityType}`

/**
 * Entity, shard, and entity type teardowns in progress on one `Sharding`
 * instance. Interrupts caused by these teardowns are transient, so persisted
 * requests made from inside them are not cancelled. Entity teardowns are tracked
 * by activation scope, as a new activation can run at the same address while an
 * earlier one is still cleaning up.
 *
 * @internal
 */
export class ActiveTeardowns {
  private readonly counts = new Map<string | Scope.Scope, number>()

  private acquire(key: string | Scope.Scope): void {
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
  }

  private release(key: string | Scope.Scope): void {
    const n = this.counts.get(key)
    if (n === undefined) return
    if (n <= 1) this.counts.delete(key)
    else this.counts.set(key, n - 1)
  }

  private around<A, E, R>(key: string | Scope.Scope, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      this.acquire(key)
      return Effect.ensuring(effect, Effect.sync(() => this.release(key)))
    })
  }

  acquireActivation(activation: Scope.Scope): void {
    this.acquire(activation)
  }

  releaseActivation(activation: Scope.Scope): void {
    this.release(activation)
  }

  acquireEntityType(entityType: string): void {
    this.acquire(entityTypeKey(entityType))
  }

  releaseEntityType(entityType: string): void {
    this.release(entityTypeKey(entityType))
  }

  aroundActivation<A, E, R>(activation: Scope.Scope, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return this.around(activation, effect)
  }

  aroundShard<A, E, R>(shardId: ShardId, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return this.around(shardKey(shardId), effect)
  }

  aroundEntityType<A, E, R>(entityType: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return this.around(entityTypeKey(entityType), effect)
  }

  isActive(address: EntityAddress, activation: Scope.Scope | undefined): boolean {
    return (activation !== undefined && this.counts.has(activation)) ||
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
