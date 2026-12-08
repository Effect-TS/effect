import { PgliteClient } from "@effect/sql-pglite"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Latch, Layer, Logger, Option, Schema } from "effect"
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

  it.live(
    "confirms transactional replies inline and rolled-back ones via the shared refresh",
    () =>
      Effect.gen(function*() {
        let handlerEntered = false
        const refreshWaiting = Latch.makeUnsafe()
        let holdNextRefresh = false
        const refreshHeld = Latch.makeUnsafe()
        const refreshGate = Latch.makeUnsafe(true)
        const failEntered = Latch.makeUnsafe()
        let active = 0
        let maxActive = 0
        const runnerStorage = Layer.effect(
          RunnerStorage.RunnerStorage,
          RunnerStorage.RunnerStorage.useSync((storage) => ({
            ...storage,
            refresh: (address, shardIds) =>
              Effect.suspend(() => {
                if (handlerEntered) refreshWaiting.openUnsafe()
                if (holdNextRefresh) {
                  holdNextRefresh = false
                  refreshHeld.openUnsafe()
                }
                maxActive = Math.max(maxActive, ++active)
                return Effect.ensuring(
                  Effect.andThen(refreshGate.await, storage.refresh(address, shardIds)),
                  Effect.sync(() => {
                    active--
                  })
                )
              })
          }))
        ).pipe(Layer.provide(SqlRunnerStorage.layer))
        const TxEntity = Entity.make("TxEntity", [
          Rpc.make("Run", { success: Schema.String }),
          Rpc.make("Fail", { error: Schema.String })
        ]).annotateRpcs(ClusterSchema.Persisted, true).annotateRpcs(ClusterSchema.WithTransaction, true)
        const entity = TxEntity.toLayer({
          Run: () =>
            Effect.suspend(() => {
              handlerEntered = true
              return Effect.as(refreshWaiting.await, "done")
            }),
          Fail: () => Effect.andThen(failEntered.open, Effect.fail("failed"))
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
            shardLockRefreshInterval: 3000,
            entityMessagePollInterval: 100,
            entityTerminationTimeout: 0
          })),
          Layer.provide(Logger.layer([logger]))
        )

        yield* Effect.gen(function*() {
          const makeClient = yield* TxEntity.client
          assert.strictEqual(yield* makeClient("1").Run(), "done")
          handlerEntered = false

          // Rolled-back replies release the connection and must wait for the shared refresh.
          refreshGate.closeUnsafe()
          holdNextRefresh = true
          yield* refreshHeld.await
          maxActive = active
          const failed = yield* makeClient("1").Fail().pipe(Effect.exit, Effect.forkScoped)
          yield* failEntered.await
          yield* Effect.sleep(100)
          const pendingWhileHeld = failed.pollUnsafe() === undefined
          const maxActiveWhileHeld = maxActive

          yield* refreshGate.open
          const exit = yield* Fiber.join(failed)
          assert.isTrue(pendingWhileHeld)
          assert.strictEqual(maxActiveWhileHeld, 1)
          assert.isTrue(Exit.isFailure(exit))
          assert.deepStrictEqual(errors, [])
        }).pipe(
          Effect.ensuring(refreshGate.open),
          Effect.provide(layer)
        )
      }),
    { timeout: 30_000 }
  )
})
