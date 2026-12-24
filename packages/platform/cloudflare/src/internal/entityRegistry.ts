/** @internal */
import type * as Entity from "effect/cluster/Entity"
import type * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type { LayerOptions } from "../CloudflareCluster.ts"

import type { Registry } from "./registry.ts"

export interface EntityRegistration {
  readonly entity: Entity.Entity<any, any>
  readonly build: Effect.Effect<Record<string, (request: any) => any>, never, never>
  readonly options: {
    readonly concurrency?: number | "unbounded" | undefined
    readonly disableFatalDefects?: boolean | undefined
    readonly defectRetryPolicy?: unknown
    readonly spanAttributes?: Record<string, string> | undefined
  } | undefined
  readonly context: Context.Context<never>
  /** Interval of the keep-alive heartbeat alarm, in milliseconds. */
  readonly keepAliveHeartbeat: number
  readonly durableObjectSqlClient?: LayerOptions["durableObjectSqlClient"]
}

/**
 * Default interval of the keep-alive heartbeat alarm.
 *
 * @internal
 */
export const defaultKeepAliveHeartbeatMillis = 30_000

/**
 * The heartbeat interval of an entity type. An alarm can wake an object whose
 * type a deploy removed, so a missing registration falls back to the default.
 *
 * @internal
 */
export const keepAliveHeartbeatMillis = (entities: Registry<EntityRegistration>, entityType: string): number =>
  entities.get(entityType)?.keepAliveHeartbeat ?? defaultKeepAliveHeartbeatMillis
