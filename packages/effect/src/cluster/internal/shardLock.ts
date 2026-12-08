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
 * Marks a `RunnerStorage` whose lock refresh runs statements on the SQL
 * client's ordinary connections rather than one reserved for locks. Run by a
 * caller with an open transaction, they run inside it.
 *
 * @internal
 */
export const refreshUsesPool: unique symbol = Symbol.for("effect/cluster/RunnerStorage/refreshUsesPool")
