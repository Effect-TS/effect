import * as Duration from "../../Duration.ts"
import type { ShardingConfig } from "../ShardingConfig.ts"

/**
 * @internal
 */
export const effectiveInterval = (config: ShardingConfig["Service"]): Duration.Duration =>
  Duration.min(
    Duration.fromInputUnsafe(config.shardLockRefreshInterval),
    Duration.divideUnsafe(Duration.fromInputUnsafe(config.shardLockExpiration), 3)
  )

/**
 * Marks a `RunnerStorage` whose lock operations run on the caller's
 * connection, inside any transaction the caller has open.
 *
 * @internal
 */
export const usesCallerConnection: unique symbol = Symbol.for("effect/cluster/RunnerStorage/usesCallerConnection")
