import { PgliteClient } from "@effect/sql-pglite"
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Latch, Layer, Logger, Option, Schema } from "effect"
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
      `writes the heartbeat on a one-shard refresh but not on a transactional lock check (shardLockDisableAdvisory: ${shardLockDisableAdvisory})`,
      () =>
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const storage = yield* RunnerStorage.RunnerStorage
          const address = RunnerAddress.make("localhost", 1234)
          const shards = [ShardId.make("default", 1)]
          yield* storage.register(Runner.make({ address, groups: ["default"], weight: 1 }), true)
          assert.deepStrictEqual(yield* storage.acquire(address, shards), shards)
          const stale = new Date("2000-01-01T00:00:00Z")
          const resetHeartbeat = sql`UPDATE cluster_runners SET last_heartbeat = ${stale}`
          const heartbeatWritten = Effect.map(
            sql<{ readonly last_heartbeat: Date }>`SELECT last_heartbeat FROM cluster_runners`,
            ([row]) => row.last_heartbeat.getTime() > stale.getTime()
          )

          yield* resetHeartbeat
          assert.deepStrictEqual(yield* storage.refresh(address, shards), shards)
          assert.isTrue(yield* heartbeatWritten)

          yield* resetHeartbeat
          assert.deepStrictEqual(
            yield* sql.withTransaction(storage.refresh(address, shards, { heartbeat: false })),
            shards
          )
          assert.isFalse(yield* heartbeatWritten)
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.provide(SqlRunnerStorage.layer.pipe(
            Layer.provideMerge(PgliteClient.layer()),
            Layer.provide(ShardingConfig.layer({ shardLockDisableAdvisory }))
          ))
        ),
      { timeout: 30_000 }
    )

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
    "checks a transactional reply's lock while a lock refresh waits for the client",
    () =>
      Effect.gen(function*() {
        let handlerEntered = false
        const refreshWaiting = Latch.makeUnsafe()
        const runnerStorage = Layer.effect(
          RunnerStorage.RunnerStorage,
          RunnerStorage.RunnerStorage.useSync((storage) => ({
            ...storage,
            refresh: (address, shardIds, options) =>
              Effect.suspend(() => {
                if (handlerEntered && options?.heartbeat !== false) refreshWaiting.openUnsafe()
                return storage.refresh(address, shardIds, options)
              })
          }))
        ).pipe(Layer.provide(SqlRunnerStorage.layer))
        const TxEntity = Entity.make("TxEntity", [
          Rpc.make("Run", { success: Schema.String })
        ]).annotateRpcs(ClusterSchema.Persisted, true).annotateRpcs(ClusterSchema.WithTransaction, true)
        // The reply's transaction holds PGlite's only connection, which the
        // periodic refresh is now waiting for.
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
            shardLockRefreshInterval: 3000,
            entityMessagePollInterval: 100,
            entityTerminationTimeout: 0
          })),
          Layer.provide(Logger.layer([logger]))
        )

        yield* Effect.gen(function*() {
          const makeClient = yield* TxEntity.client
          assert.strictEqual(yield* makeClient("1").Run(), "done")
          assert.deepStrictEqual(errors, [])
        }).pipe(Effect.provide(layer))
      }),
    { timeout: 30_000 }
  )

  it.live(
    "orders pool-only release after a delayed acquire whose lease write is gated inside storage",
    () =>
      Effect.gen(function*() {
        const writeStarted = Deferred.makeUnsafe<void>()
        const writeGate = Latch.makeUnsafe(false)
        let gatedOnce = false
        let writesExecuted = 0

        const gatedClient = Layer.effect(
          SqlClient.SqlClient,
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            const wrap = (base: SqlClient.SqlClient): SqlClient.SqlClient => {
              let proxy: SqlClient.SqlClient
              proxy = new Proxy(base, {
                apply(target, thisArg, args) {
                  const statement = Reflect.apply(target, thisArg, args)
                  if (statement && typeof statement.compile === "function") {
                    const [query] = statement.compile()
                    if (!gatedOnce && query.includes("INSERT INTO") && query.includes("locks")) {
                      gatedOnce = true
                      return Effect.uninterruptible(
                        Deferred.succeed(writeStarted, void 0).pipe(
                          Effect.andThen(writeGate.await),
                          Effect.andThen(Effect.sync(() => {
                            writesExecuted++
                          })),
                          Effect.andThen(statement)
                        )
                      )
                    }
                  }
                  return statement
                },
                get(target, property, receiver) {
                  if (property === "withoutTransforms") {
                    return () => wrap(target.withoutTransforms())
                  }
                  return Reflect.get(target, property, receiver)
                }
              })
              return proxy
            }
            return wrap(sql)
          })
        ).pipe(Layer.provide(PgliteClient.layer()))

        const addressA = RunnerAddress.make("localhost", 1234)
        const addressB = RunnerAddress.make("localhost", 5678)
        const shard = ShardId.make("default", 1)

        yield* Effect.gen(function*() {
          const storage = yield* RunnerStorage.RunnerStorage
          yield* storage.register(Runner.make({ address: addressA, groups: ["default"], weight: 1 }), true)
          yield* storage.register(Runner.make({ address: addressB, groups: ["default"], weight: 1 }), true)

          // Start acquire; its lease INSERT blocks uninterruptibly on writeGate
          // before acquiring PGlite's connection, so a concurrent release can
          // reach the database immediately if storage does not order them.
          const acquireFiber = yield* storage.acquire(addressA, [shard]).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Deferred.await(writeStarted)

          // Acquire hits its 200 ms deadline and exits while the lease write is still gated.
          const acquireExit = yield* Fiber.await(acquireFiber)
          assert.isTrue(Exit.isFailure(acquireExit))

          // Start release while the delayed lease write is still gated; it must
          // not complete before the delayed write has run and been undone.
          const releaseFiber = yield* storage.release(addressA, shard).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Effect.sleep(50)
          assert.strictEqual(releaseFiber.pollUnsafe(), undefined)

          // Unblock the delayed write so it commits the lease row, then verify
          // release completes after it and a peer can acquire the shard immediately.
          yield* writeGate.open
          yield* Fiber.join(releaseFiber)
          assert.strictEqual(writesExecuted, 1)
          assert.deepStrictEqual(yield* storage.acquire(addressB, [shard]), [shard])
        }).pipe(
          Effect.ensuring(writeGate.open),
          Effect.timeout("10 seconds"),
          Effect.provide(SqlRunnerStorage.layer.pipe(
            Layer.provide(gatedClient),
            Layer.provide(ShardingConfig.layer({
              shardLockExpiration: 3000,
              shardLockRefreshInterval: 200
            }))
          ))
        )
      }),
    { timeout: 30_000 }
  )
})
