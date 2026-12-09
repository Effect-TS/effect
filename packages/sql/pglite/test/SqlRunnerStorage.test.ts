import { PgliteClient } from "@effect/sql-pglite"
import { assert, describe, it } from "@effect/vitest"
import {
  Context,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  HashRing,
  Latch,
  Layer,
  Logger,
  Option,
  Schema,
  Scope
} from "effect"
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
import { SqlClient, SqlError } from "effect/sql"

// Each test boots an in-process PGlite WASM instance against live lock
// deadlines, so keep them from blocking each other on the event loop.
describe("SqlRunnerStorage", { concurrent: false }, () => {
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
        const lockWrite = gateFirstLockInsert()
        const gatedClient = Layer.effect(
          SqlClient.SqlClient,
          Effect.gen(function*() {
            return interceptStatements(yield* SqlClient.SqlClient, lockWrite.intercept)
          })
        ).pipe(Layer.provide(PgliteClient.layer()))

        const addressA = RunnerAddress.make("localhost", 1234)
        const addressB = RunnerAddress.make("localhost", 5678)
        const shard = ShardId.make("default", 1)

        yield* Effect.gen(function*() {
          const storage = yield* RunnerStorage.RunnerStorage
          yield* storage.register(Runner.make({ address: addressA, groups: ["default"], weight: 1 }), true)
          yield* storage.register(Runner.make({ address: addressB, groups: ["default"], weight: 1 }), true)

          // The lease INSERT blocks before it takes PGlite's connection, so a
          // release that storage did not order would reach the database first.
          const acquireFiber = yield* storage.acquire(addressA, [shard]).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Deferred.await(lockWrite.started)
          // The acquire fails at its 500 ms deadline with the write still gated.
          assert.isTrue(Exit.isFailure(yield* Fiber.await(acquireFiber)))

          const releaseFiber = yield* storage.release(addressA, shard).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Effect.sleep(100)
          assert.strictEqual(releaseFiber.pollUnsafe(), undefined)

          // The release follows the delayed write, so a peer can take the shard.
          yield* lockWrite.gate.open
          yield* Fiber.join(releaseFiber)
          assert.strictEqual(lockWrite.writes(), 1)
          assert.deepStrictEqual(yield* storage.acquire(addressB, [shard]), [shard])
        }).pipe(
          Effect.ensuring(lockWrite.gate.open),
          Effect.timeout("10 seconds"),
          Effect.provide(SqlRunnerStorage.layer.pipe(
            Layer.provide(gatedClient),
            Layer.provide(ShardingConfig.layer({
              shardLockExpiration: 3000,
              shardLockRefreshInterval: 500
            }))
          ))
        )
      }),
    { timeout: 30_000 }
  )

  it.live(
    "withdraws a runner whose SQL lease write stays gated past expiration and recovers once it clears",
    () =>
      Effect.gen(function*() {
        const lockWrite = gateFirstLockInsert()
        let heartbeatsWhileGated = 0
        let failRefreshes = false
        const refreshUnhealthy = Deferred.makeUnsafe<void>()
        const refreshRecovered = Deferred.makeUnsafe<void>()

        const baseClient = yield* migratedClient
        // While the lease write is gated, runner A's heartbeats are counted, or
        // fail on demand.
        const clientA = interceptStatements(baseClient, (query, statement) => {
          const gated = lockWrite.intercept(query, statement)
          if (gated) return gated
          if (
            !Deferred.isDoneUnsafe(lockWrite.started) ||
            Latch.isOpen(lockWrite.gate) ||
            !query.trimStart().startsWith("UPDATE ") ||
            !query.includes("runners")
          ) {
            return undefined
          }
          return Effect.suspend(() =>
            failRefreshes
              ? Effect.fail(
                new SqlError.SqlError({
                  reason: new SqlError.ConnectionError({ cause: new Error("transient refresh failure") })
                })
              )
              : Effect.tap(statement, () =>
                Effect.sync(() => {
                  heartbeatsWhileGated++
                }))
          )
        })

        const loggerA = Logger.make<unknown, void>((options) => {
          const message = Array.isArray(options.message) ? options.message[0] : options.message
          if (message === "Shard lock storage is unhealthy") {
            Deferred.doneUnsafe(refreshUnhealthy, Exit.void)
          } else if (message === "Shard lock storage has recovered") {
            Deferred.doneUnsafe(refreshRecovered, Exit.void)
          }
        })

        const shard = ShardId.make("default", 1)
        const registeredA = isRegistered(baseClient, "localhost:1234")

        yield* Effect.gen(function*() {
          const ctxA = yield* Layer.build(pingRunner(1234, 1, clientA).pipe(Layer.provide(Logger.layer([loggerA]))))
          const shardingA = Context.get(ctxA, Sharding.Sharding)
          yield* Deferred.await(lockWrite.started)

          const scopeB = yield* Scope.make()
          yield* Effect.addFinalizer(() => Scope.close(scopeB, Exit.void))
          const ctxB = yield* Layer.buildWithScope(pingRunner(5678, 1, baseClient), scopeB)
          const shardingB = Context.get(ctxB, Sharding.Sharding)

          // The gate stays closed across several expirations while A's heartbeats succeed.
          yield* eventually(
            Effect.sync(() => shardingB.hasShardId(shard)),
            "peer B did not take over while A's lease write stayed gated",
            6000
          )
          assert.isAbove(heartbeatsWhileGated, 0, "expected runner A heartbeats to keep succeeding")
          assert.isFalse(shardingA.hasShardId(shard))
          assert.isFalse(yield* registeredA)

          const makeClientB = yield* PingEntity.client.pipe(Effect.provide(ctxB))
          assert.strictEqual(yield* makeClientB("1").Ping(), "pong")

          // One periodic refresh fails through all its retries, closing A's
          // health latch, and the next succeeds with the gate still closed.
          failRefreshes = true
          yield* Deferred.await(refreshUnhealthy).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die("runner A refresh did not transition to unhealthy")
            })
          )
          failRefreshes = false
          yield* Deferred.await(refreshRecovered).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die("runner A refresh did not recover")
            })
          )

          // A stays unregistered and B keeps serving.
          const heartbeatsAfterRecovery = heartbeatsWhileGated
          yield* Effect.sleep(600)
          assert.isAbove(heartbeatsWhileGated, heartbeatsAfterRecovery)
          assert.isFalse(
            yield* registeredA,
            "runner A re-registered after refresh recovery while its lease write was still gated"
          )
          assert.isTrue(shardingB.hasShardId(shard))
          assert.strictEqual(yield* makeClientB("1").Ping(), "pong")

          // With the gate open, A re-registers and takes over once B stops.
          yield* lockWrite.gate.open
          yield* eventually(registeredA, "runner A did not re-register after gate opened")
          yield* Scope.close(scopeB, Exit.void)
          yield* eventually(
            Effect.sync(() => shardingA.hasShardId(shard)),
            "runner A did not acquire shard after peer B stopped"
          )
          const makeClientA = yield* PingEntity.client.pipe(Effect.provide(ctxA))
          assert.strictEqual(yield* makeClientA("1").Ping(), "pong")
        }).pipe(
          Effect.ensuring(lockWrite.gate.open),
          Effect.scoped
        )
      }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
    { timeout: 45_000 }
  )

  it.live(
    "keeps a withdrawn runner ineligible across probes while a second shard in the failed batch remains blocked",
    () =>
      Effect.gen(function*() {
        const shardsPerGroup = 6
        const addressA = RunnerAddress.make("localhost", 1234)
        const addressB = RunnerAddress.make("localhost", 5678)
        const ring = HashRing.make<RunnerAddress.RunnerAddress>()
        HashRing.add(ring, addressA, { weight: 1 })
        HashRing.add(ring, addressB, { weight: 1 })
        const shardsForA = HashRing.getShards(ring, shardsPerGroup)!.flatMap((addr, i) =>
          Equal.equals(addr, addressA) ? [ShardId.make("default", i + 1)] : []
        )
        assert.isAtLeast(shardsForA.length, 2)
        const [shardX, shardY] = shardsForA
        const hasBoth = (shards: ReadonlyArray<ShardId.ShardId>) =>
          shards.some((s) => Equal.equals(s, shardX)) && shards.some((s) => Equal.equals(s, shardY))

        const shardYKey = shardY.toString()
        const lockWriteY = gateFirstLockInsert((query) => query.includes(shardYKey))
        const baseClient = yield* migratedClient
        const registeredA = isRegistered(baseClient, "localhost:1234")

        yield* Effect.gen(function*() {
          // Leave a lease write for shard Y gated in storage. With both runners
          // active, A is assigned X before Y, so its batch times out on Y while
          // X is unblocked.
          const storageACtx = yield* Layer.build(
            SqlRunnerStorage.layerStorage({}).pipe(
              Layer.provide(
                Layer.succeed(SqlClient.SqlClient, interceptStatements(baseClient, lockWriteY.intercept))
              ),
              Layer.provide(clusterConfig(1234, shardsPerGroup))
            )
          )
          const storageA = Context.get(storageACtx, RunnerStorage.RunnerStorage)
          const blockedY = yield* storageA.acquire(addressA, [shardY]).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Deferred.await(lockWriteY.started)
          assert.isTrue(Exit.isFailure(yield* Fiber.await(blockedY)))

          const batchFailed = Deferred.makeUnsafe<void>()
          let recordProbes = false
          const probes: Array<ReadonlyArray<ShardId.ShardId>> = []
          const observedStorageA = RunnerStorage.RunnerStorage.of({
            ...storageA,
            acquire: (address, shardIds) => {
              const requested = Array.from(shardIds)
              const isProbe = recordProbes
              if (isProbe) probes.push(requested)
              return storageA.acquire(address, requested).pipe(
                Effect.tap(() => {
                  if (isProbe) recordProbes = false
                  return Effect.void
                }),
                Effect.tapError(() => hasBoth(requested) ? Deferred.succeed(batchFailed, void 0) : Effect.void)
              )
            }
          })

          const ctxA = yield* Layer.build(
            pingRunner(
              1234,
              shardsPerGroup,
              baseClient,
              Layer.succeed(RunnerStorage.RunnerStorage, observedStorageA)
            )
          )
          const shardingA = Context.get(ctxA, Sharding.Sharding)
          const scopeB = yield* Scope.make()
          yield* Effect.addFinalizer(() => Scope.close(scopeB, Exit.void))
          const ctxB = yield* Layer.buildWithScope(pingRunner(5678, shardsPerGroup, baseClient), scopeB)
          const shardingB = Context.get(ctxB, Sharding.Sharding)

          yield* Deferred.await(batchFailed).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die("runner A never failed on a batch with X and Y")
            })
          )

          // A withdraws and B takes both X and Y.
          yield* eventually(
            Effect.sync(() => shardingB.hasShardId(shardX) && shardingB.hasShardId(shardY)),
            "peer B did not take both shards",
            6000
          )
          assert.isFalse(yield* registeredA, "runner A did not withdraw")
          recordProbes = true

          // A stays withdrawn across several probe intervals while Y is gated.
          // Probing X alone must not re-admit it.
          for (let i = 0; i < 15; i++) {
            yield* Effect.sleep(100)
            assert.isFalse(yield* registeredA, "runner A re-registered while shard Y was still blocked")
          }
          assert.isTrue(shardingB.hasShardId(shardX) && shardingB.hasShardId(shardY))

          // With Y's gate open, A re-registers, and serves once B stops.
          yield* lockWriteY.gate.open
          yield* eventually(registeredA, "runner A did not re-register after shard Y recovered")
          assert.isAbove(probes.length, 0, "runner A never ran a recovery probe")
          for (const probe of probes) {
            assert.isTrue(hasBoth(probe), `expected recovery probe to request both ${shardX} and ${shardY}`)
          }

          yield* Scope.close(scopeB, Exit.void)
          yield* eventually(
            Effect.sync(() => shardingA.hasShardId(shardX) && shardingA.hasShardId(shardY)),
            "runner A did not acquire both shards after peer B stopped"
          )
          const makeClientA = yield* PingEntity.client.pipe(Effect.provide(ctxA))
          assert.strictEqual(yield* makeClientA("1").Ping(), "pong")
        }).pipe(
          Effect.ensuring(lockWriteY.gate.open),
          Effect.scoped
        )
      }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
    { timeout: 45_000 }
  )
})

// Replaces each statement `intercept` returns an effect for, given its SQL.
const interceptStatements = (
  base: SqlClient.SqlClient,
  intercept: (
    query: string,
    statement: Effect.Effect<unknown, SqlError.SqlError>
  ) => Effect.Effect<unknown, SqlError.SqlError> | undefined
): SqlClient.SqlClient =>
  new Proxy(base, {
    apply(target, thisArg, args) {
      const statement = Reflect.apply(target, thisArg, args)
      if (statement && typeof statement.compile === "function") {
        return intercept(statement.compile()[0], statement) ?? statement
      }
      return statement
    },
    get(target, property, receiver) {
      if (property === "withoutTransforms") {
        return () => interceptStatements(target.withoutTransforms(), intercept)
      }
      return Reflect.get(target, property, receiver)
    }
  })

// Holds the first lock INSERT that `match` accepts until `gate` opens,
// ignoring interruption.
const gateFirstLockInsert = (match: (query: string) => boolean = () => true) => {
  const started = Deferred.makeUnsafe<void>()
  const gate = Latch.makeUnsafe(false)
  let gated = false
  let writes = 0
  return {
    started,
    gate,
    // gated writes that went on to run
    writes: () => writes,
    intercept: (query: string, statement: Effect.Effect<unknown, SqlError.SqlError>) => {
      if (gated || !query.includes("INSERT INTO") || !query.includes("locks") || !match(query)) return undefined
      gated = true
      return Effect.uninterruptible(
        Deferred.succeed(started, void 0).pipe(
          Effect.andThen(gate.await),
          Effect.andThen(Effect.sync(() => {
            writes++
          })),
          Effect.andThen(statement)
        )
      )
    }
  }
}

// A PGlite client with the cluster tables, shared by a test's runners.
const migratedClient = Effect.gen(function*() {
  const client = Context.get(yield* Layer.build(PgliteClient.layer()), SqlClient.SqlClient)
  yield* Layer.build(
    Layer.mergeAll(SqlRunnerStorage.layerMigrations({}), SqlMessageStorage.layerMigrations({})).pipe(
      Layer.provide(Layer.succeed(SqlClient.SqlClient, client))
    )
  )
  return client
})

const isRegistered = (client: SqlClient.SqlClient, address: string) =>
  Effect.map(
    client<{ readonly address: string }>`SELECT address FROM cluster_runners WHERE address = ${address}`,
    (rows) => rows.length > 0
  )

const eventually = Effect.fnUntraced(function*<E>(
  condition: Effect.Effect<boolean, E>,
  message: string,
  millis = 5000
) {
  const deadline = Date.now() + millis
  while (!(yield* condition) && Date.now() < deadline) {
    yield* Effect.sleep(50)
  }
  assert.isTrue(yield* condition, message)
})

const PingEntity = Entity.make("PingEntity", [
  Rpc.make("Ping", { success: Schema.String })
])

const clusterConfig = (port: number, shardsPerGroup: number) =>
  ShardingConfig.layer({
    runnerAddress: Option.some(RunnerAddress.make("localhost", port)),
    shardsPerGroup,
    shardLockExpiration: 1500,
    shardLockRefreshInterval: 500,
    refreshAssignmentsInterval: 100,
    entityMessagePollInterval: 50,
    entityTerminationTimeout: 0,
    sendRetryInterval: 50
  })

const pingRunner = (
  port: number,
  shardsPerGroup: number,
  client: SqlClient.SqlClient,
  runnerStorage: ReturnType<typeof SqlRunnerStorage.layerStorage> = SqlRunnerStorage.layerStorage({})
) =>
  PingEntity.toLayer({ Ping: () => Effect.succeed("pong") }).pipe(
    Layer.provideMerge(Sharding.layer),
    Layer.provide([runnerStorage, RunnerHealth.layerNoop, Runners.layerNoop]),
    Layer.provide(SqlMessageStorage.layerStorage({})),
    Layer.provide([Layer.succeed(SqlClient.SqlClient, client), Digest.layerWebCrypto]),
    Layer.provide(clusterConfig(port, shardsPerGroup))
  )
