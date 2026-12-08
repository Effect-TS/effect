import { PgliteClient } from "@effect/sql-pglite"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Latch, Layer, Logger, Option, Schema } from "effect"
import {
  ClusterSchema,
  Entity,
  Runner,
  RunnerAddress,
  RunnerHealth,
  Runners,
  RunnerStorage,
  ShardId,
  Sharding,
  ShardingConfig,
  SqlMessageStorage,
  SqlRunnerStorage
} from "effect/cluster"
import { Digest } from "effect/crypto"
import { Rpc } from "effect/rpc"
import { SqlClient } from "effect/sql"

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

          assert.deepStrictEqual(yield* storage.getRunners, [])
          yield* storage.register(runner, true)
          assert.deepStrictEqual(yield* storage.getRunners, [[runner, true]])
          assert.deepStrictEqual(yield* storage.acquire(address, shards), shards)
          assert.deepStrictEqual(yield* storage.refresh(address, shards), shards)
          assert.deepStrictEqual(yield* sql`SELECT 2 AS n`, [{ n: 2 }])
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

  it.live("confirms a transactional reply while a lock refresh waits for the connection", () =>
    Effect.gen(function*() {
      // The handler's transaction holds PGlite's only connection, so a lock
      // refresh that starts meanwhile waits for it to commit.
      let handlerEntered = false
      const refreshWaiting = Latch.makeUnsafe()
      const runnerStorage = Layer.effect(
        RunnerStorage.RunnerStorage,
        RunnerStorage.RunnerStorage.useSync((storage) => ({
          ...storage,
          refresh: (address, shardIds) =>
            Effect.suspend(() => {
              if (handlerEntered) refreshWaiting.openUnsafe()
              return storage.refresh(address, shardIds)
            })
        }))
      ).pipe(Layer.provide(SqlRunnerStorage.layer))
      const TxEntity = Entity.make("TxEntity", [
        Rpc.make("Run", { success: Schema.String })
          .annotate(ClusterSchema.Persisted, true)
          .annotate(ClusterSchema.WithTransaction, true)
      ])
      const entity = TxEntity.toLayer({
        Run: () =>
          Effect.suspend(() => {
            handlerEntered = true
            return Effect.as(refreshWaiting.await, "done")
          })
      })
      const errors: Array<unknown> = []
      const logger = Logger.make<unknown, void>((options) => {
        if (options.logLevel === "Error") errors.push(options.message)
      })
      const layer = entity.pipe(
        Layer.provideMerge(Sharding.layer),
        Layer.provide([runnerStorage, RunnerHealth.layerNoop, Runners.layerNoop]),
        Layer.provide(SqlMessageStorage.layer),
        Layer.provide([PgliteClient.layer(), Digest.layerWebCrypto]),
        Layer.provide(ShardingConfig.layer({
          runnerAddress: Option.some(RunnerAddress.make("localhost", 1234)),
          shardsPerGroup: 1,
          // long enough for PGlite statements on a busy CI machine
          shardLockRefreshInterval: 3000,
          entityMessagePollInterval: 100,
          entityTerminationTimeout: 0
        })),
        Layer.provide(Logger.layer([logger]))
      )

      yield* Effect.gen(function*() {
        const makeClient = yield* TxEntity.client
        assert.strictEqual(yield* makeClient("1").Run(), "done")
        // the refresh was not left to time out
        assert.deepStrictEqual(errors, [])
      }).pipe(Effect.provide(layer))
    }), { timeout: 30_000 })
})
