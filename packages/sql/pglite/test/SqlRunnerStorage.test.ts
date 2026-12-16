import { PgliteClient } from "@effect/sql-pglite"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Runner, RunnerAddress, RunnerStorage, ShardId, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import { SqlClient } from "effect/sql"
import { Assert } from "effect/testing"

describe("SqlRunnerStorage", () => {
  for (const shardLockDisableAdvisory of [false, true]) {
    it.live(
      `does not starve the shared PGlite connection (shardLockDisableAdvisory: ${shardLockDisableAdvisory})`,
      () =>
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const storage = yield* RunnerStorage.RunnerStorage
          const address = RunnerAddress.make("localhost", 1234)
          const runner = Runner.make({ address, groups: ["default"], weight: 1 })
          const shards = [ShardId.make("default", 1)]

          Assert.equals(yield* storage.getRunners, [])
          yield* storage.register(runner, true)
          Assert.equals(yield* storage.getRunners, [[runner, true]])
          Assert.equals(yield* storage.acquire(address, shards), shards)
          Assert.equals(yield* storage.refresh(address, shards), shards)
          Assert.equals(yield* sql`SELECT 2 AS n`, [{ n: 2 }])
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.provide(SqlRunnerStorage.layer.pipe(
            Layer.provideMerge(PgliteClient.layer()),
            Layer.provide(ShardingConfig.layer({ shardLockDisableAdvisory }))
          ))
        ),
      { timeout: 30_000 }
    )
  }
})
