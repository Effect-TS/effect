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

          // Acquire hits its 500 ms deadline and exits while the lease write is still gated.
          const acquireExit = yield* Fiber.await(acquireFiber)
          assert.isTrue(Exit.isFailure(acquireExit))

          // Start release while the delayed lease write is still gated; it must
          // not complete before the delayed write has run and been undone.
          const releaseFiber = yield* storage.release(addressA, shard).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Effect.sleep(100)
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
        const writeStarted = Deferred.makeUnsafe<void>()
        const writeGate = Latch.makeUnsafe(false)
        let gatedOnce = false
        let heartbeatsWhileGated = 0
        let failRefreshes = false
        const refreshUnhealthy = Deferred.makeUnsafe<void>()
        const refreshRecovered = Deferred.makeUnsafe<void>()

        const baseCtx = yield* Layer.build(PgliteClient.layer())
        const baseClient = Context.get(baseCtx, SqlClient.SqlClient)
        yield* Layer.build(Layer.mergeAll(
          SqlRunnerStorage.layerMigrations({}),
          SqlMessageStorage.layerMigrations({})
        ).pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, baseClient))))

        const wrapGated = (base: SqlClient.SqlClient): SqlClient.SqlClient =>
          new Proxy(base, {
            apply(target, thisArg, args) {
              const statement = Reflect.apply(target, thisArg, args)
              if (statement && typeof statement.compile === "function") {
                const [query] = statement.compile()
                if (!gatedOnce && query.includes("INSERT INTO") && query.includes("locks")) {
                  gatedOnce = true
                  return Effect.uninterruptible(
                    Deferred.succeed(writeStarted, void 0).pipe(
                      Effect.andThen(writeGate.await),
                      Effect.andThen(statement)
                    )
                  )
                }
                if (
                  gatedOnce &&
                  !Latch.isOpen(writeGate) &&
                  query.trimStart().startsWith("UPDATE ") &&
                  query.includes("runners")
                ) {
                  return Effect.suspend(() => {
                    if (failRefreshes) {
                      return Effect.fail(
                        new SqlError.SqlError({
                          reason: new SqlError.ConnectionError({ cause: new Error("transient refresh failure") })
                        })
                      )
                    }
                    return Effect.tap(statement, () =>
                      Effect.sync(() => {
                        heartbeatsWhileGated++
                      }))
                  })
                }
              }
              return statement
            },
            get(target, property, receiver) {
              if (property === "withoutTransforms") {
                return () => wrapGated(target.withoutTransforms())
              }
              return Reflect.get(target, property, receiver)
            }
          })

        const loggerA = Logger.make<unknown, void>((options) => {
          const message = Array.isArray(options.message) ? options.message[0] : options.message
          if (message === "Shard lock storage is unhealthy") {
            Deferred.doneUnsafe(refreshUnhealthy, Exit.void)
          } else if (message === "Shard lock storage has recovered") {
            Deferred.doneUnsafe(refreshRecovered, Exit.void)
          }
        })

        const PingEntity = Entity.make("PingEntity", [
          Rpc.make("Ping", { success: Schema.String })
        ])
        const entityLayer = PingEntity.toLayer({ Ping: () => Effect.succeed("pong") })
        const makeRunner = (port: number, client: SqlClient.SqlClient, extraLogger?: Logger.Logger<unknown, void>) => {
          const base = entityLayer.pipe(
            Layer.provideMerge(Sharding.layer),
            Layer.provide([
              SqlRunnerStorage.layerStorage({}),
              RunnerHealth.layerNoop,
              Runners.layerNoop
            ]),
            Layer.provide(SqlMessageStorage.layerStorage({})),
            Layer.provide([Layer.succeed(SqlClient.SqlClient, client), Digest.layerWebCrypto]),
            Layer.provide(ShardingConfig.layer({
              runnerAddress: Option.some(RunnerAddress.make("localhost", port)),
              shardsPerGroup: 1,
              shardLockExpiration: 1500,
              shardLockRefreshInterval: 500,
              refreshAssignmentsInterval: 100,
              entityMessagePollInterval: 50,
              entityTerminationTimeout: 0,
              sendRetryInterval: 50
            }))
          )
          return extraLogger ? base.pipe(Layer.provide(Logger.layer([extraLogger]))) : base
        }

        const shard = ShardId.make("default", 1)
        const isRegistered = (address: string) =>
          Effect.map(
            baseClient<{ readonly address: string }>`SELECT address FROM cluster_runners WHERE address = ${address}`,
            (rows) => rows.length > 0
          )

        yield* Effect.gen(function*() {
          const ctxA = yield* Layer.build(makeRunner(1234, wrapGated(baseClient), loggerA))
          const shardingA = Context.get(ctxA, Sharding.Sharding)
          yield* Deferred.await(writeStarted)

          const scopeB = yield* Scope.make()
          const ctxB = yield* Layer.buildWithScope(makeRunner(5678, baseClient), scopeB).pipe(
            Effect.onError(() => Scope.close(scopeB, Exit.void))
          )
          yield* Effect.addFinalizer(() => Scope.close(scopeB, Exit.void))
          const shardingB = Context.get(ctxB, Sharding.Sharding)

          // Keep writeGate closed across multiple expirations while A's heartbeats succeed.
          const takeoverDeadline = Date.now() + 6000
          while (!shardingB.hasShardId(shard) && Date.now() < takeoverDeadline) {
            yield* Effect.sleep(50)
          }
          assert.isAbove(heartbeatsWhileGated, 0, "expected runner A heartbeats to keep succeeding")
          assert.isFalse(shardingA.hasShardId(shard))
          assert.isFalse(yield* isRegistered("localhost:1234"))
          assert.isTrue(shardingB.hasShardId(shard), "peer B did not take over while A's lease write stayed gated")

          const makeClientB = yield* PingEntity.client.pipe(Effect.provide(ctxB))
          assert.strictEqual(yield* makeClientB("1").Ping(), "pong")

          // Fail one periodic refresh through all its retries so A's health latch
          // closes, then let the next refresh succeed while writeGate stays closed.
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

          // A must stay unregistered and B must keep serving while the lease write is still gated.
          const heartbeatsAfterRecovery = heartbeatsWhileGated
          yield* Effect.sleep(600)
          assert.isAbove(heartbeatsWhileGated, heartbeatsAfterRecovery)
          assert.isFalse(
            yield* isRegistered("localhost:1234"),
            "runner A re-registered prematurely after refresh recovery while lease write was still gated"
          )
          assert.isTrue(shardingB.hasShardId(shard))
          assert.strictEqual(yield* makeClientB("1").Ping(), "pong")

          // Open the gate; A should verify acquisition works and re-register without restarting.
          yield* writeGate.open
          const reregisterDeadline = Date.now() + 5000
          while (!(yield* isRegistered("localhost:1234")) && Date.now() < reregisterDeadline) {
            yield* Effect.sleep(50)
          }
          assert.isTrue(yield* isRegistered("localhost:1234"), "runner A did not re-register after gate opened")

          // Stop B and verify A takes over and serves requests without restarting A.
          yield* Scope.close(scopeB, Exit.void)
          const recoverDeadline = Date.now() + 5000
          while (!shardingA.hasShardId(shard) && Date.now() < recoverDeadline) {
            yield* Effect.sleep(50)
          }
          assert.isTrue(shardingA.hasShardId(shard), "runner A did not acquire shard after peer B stopped")
          const makeClientA = yield* PingEntity.client.pipe(Effect.provide(ctxA))
          assert.strictEqual(yield* makeClientA("1").Ping(), "pong")
        }).pipe(
          Effect.ensuring(writeGate.open),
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
        const twoRunnerAssignments = HashRing.getShards(ring, shardsPerGroup)!
        const shardsForA = twoRunnerAssignments.flatMap((addr, i) =>
          Equal.equals(addr, addressA) ? [ShardId.make("default", i + 1)] : []
        )
        assert.isAtLeast(shardsForA.length, 2)
        const shardX = shardsForA[0]
        const shardY = shardsForA[1]
        const shardYKey = shardY.toString()

        const writeStartedY = Deferred.makeUnsafe<void>()
        const writeGateY = Latch.makeUnsafe(false)
        let gatedY = false

        const baseCtx = yield* Layer.build(PgliteClient.layer())
        const baseClient = Context.get(baseCtx, SqlClient.SqlClient)
        yield* Layer.build(Layer.mergeAll(
          SqlRunnerStorage.layerMigrations({}),
          SqlMessageStorage.layerMigrations({})
        ).pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, baseClient))))

        const wrapGatedY = (base: SqlClient.SqlClient): SqlClient.SqlClient =>
          new Proxy(base, {
            apply(target, thisArg, args) {
              const statement = Reflect.apply(target, thisArg, args)
              if (statement && typeof statement.compile === "function") {
                const [query] = statement.compile()
                if (!gatedY && query.includes("INSERT INTO") && query.includes("locks") && query.includes(shardYKey)) {
                  gatedY = true
                  return Effect.uninterruptible(
                    Deferred.succeed(writeStartedY, void 0).pipe(
                      Effect.andThen(writeGateY.await),
                      Effect.andThen(statement)
                    )
                  )
                }
              }
              return statement
            },
            get(target, property, receiver) {
              if (property === "withoutTransforms") {
                return () => wrapGatedY(target.withoutTransforms())
              }
              return Reflect.get(target, property, receiver)
            }
          })

        const PingEntity = Entity.make("PingEntity", [
          Rpc.make("Ping", { success: Schema.String })
        ])
        const entityLayer = PingEntity.toLayer({ Ping: () => Effect.succeed("pong") })
        const configFor = (port: number) =>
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

        const isRegistered = (address: string) =>
          Effect.map(
            baseClient<{ readonly address: string }>`SELECT address FROM cluster_runners WHERE address = ${address}`,
            (rows) => rows.length > 0
          )

        yield* Effect.gen(function*() {
          // Leave an in-flight SQL mutation gated on shard Y only. With both
          // runners active, A is assigned [X, Y, ...] with X before Y, so the
          // batch times out on Y while X itself is unblocked.
          const storageACtx = yield* Layer.build(
            SqlRunnerStorage.layerStorage({}).pipe(
              Layer.provide(Layer.succeed(SqlClient.SqlClient, wrapGatedY(baseClient))),
              Layer.provide(configFor(1234))
            )
          )
          const storageA = Context.get(storageACtx, RunnerStorage.RunnerStorage)
          const blockedY = yield* storageA.acquire(addressA, [shardY]).pipe(
            Effect.forkChild({ startImmediately: true })
          )
          yield* Deferred.await(writeStartedY)
          assert.isTrue(Exit.isFailure(yield* Fiber.await(blockedY)))

          const batchFailed = Deferred.makeUnsafe<ReadonlyArray<ShardId.ShardId>>()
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
                Effect.tapError(() => {
                  const xIdx = requested.findIndex((s) => Equal.equals(s, shardX))
                  const yIdx = requested.findIndex((s) => Equal.equals(s, shardY))
                  return xIdx >= 0 && yIdx > xIdx ? Deferred.succeed(batchFailed, requested) : Effect.void
                })
              )
            }
          })

          const runnerALayer = entityLayer.pipe(
            Layer.provideMerge(Sharding.layer),
            Layer.provide([
              Layer.succeed(RunnerStorage.RunnerStorage, observedStorageA),
              RunnerHealth.layerNoop,
              Runners.layerNoop
            ]),
            Layer.provide(SqlMessageStorage.layerStorage({})),
            Layer.provide([Layer.succeed(SqlClient.SqlClient, baseClient), Digest.layerWebCrypto]),
            Layer.provide(configFor(1234))
          )
          const runnerBLayer = entityLayer.pipe(
            Layer.provideMerge(Sharding.layer),
            Layer.provide([
              SqlRunnerStorage.layerStorage({}),
              RunnerHealth.layerNoop,
              Runners.layerNoop
            ]),
            Layer.provide(SqlMessageStorage.layerStorage({})),
            Layer.provide([Layer.succeed(SqlClient.SqlClient, baseClient), Digest.layerWebCrypto]),
            Layer.provide(configFor(5678))
          )

          const ctxA = yield* Layer.build(runnerALayer)
          const shardingA = Context.get(ctxA, Sharding.Sharding)
          const scopeB = yield* Scope.make()
          const ctxB = yield* Layer.buildWithScope(runnerBLayer, scopeB).pipe(
            Effect.onError(() => Scope.close(scopeB, Exit.void))
          )
          yield* Effect.addFinalizer(() => Scope.close(scopeB, Exit.void))
          const shardingB = Context.get(ctxB, Sharding.Sharding)

          // Verify A failed on a batch containing X before Y.
          yield* Deferred.await(batchFailed).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.die("runner A never failed on a batch with X before Y")
            })
          )

          // Wait for A to withdraw and B to take both X and Y.
          const takeoverDeadline = Date.now() + 6000
          while (!(shardingB.hasShardId(shardX) && shardingB.hasShardId(shardY)) && Date.now() < takeoverDeadline) {
            yield* Effect.sleep(50)
          }
          assert.isTrue(shardingB.hasShardId(shardX) && shardingB.hasShardId(shardY), "peer B did not take both shards")
          assert.isFalse(yield* isRegistered("localhost:1234"), "runner A did not withdraw")
          recordProbes = true

          // Stay withdrawn across multiple probe intervals while Y remains gated
          // (probing X alone must not re-admit A).
          for (let i = 0; i < 15; i++) {
            yield* Effect.sleep(100)
            assert.isFalse(
              yield* isRegistered("localhost:1234"),
              "runner A re-registered while shard Y was still blocked"
            )
          }
          assert.isTrue(shardingB.hasShardId(shardX) && shardingB.hasShardId(shardY))

          // Open Y's gate; A should now recover, re-register, and serve after B stops.
          yield* writeGateY.open
          const reregisterDeadline = Date.now() + 5000
          while (!(yield* isRegistered("localhost:1234")) && Date.now() < reregisterDeadline) {
            yield* Effect.sleep(50)
          }
          assert.isTrue(yield* isRegistered("localhost:1234"), "runner A did not re-register after shard Y recovered")
          assert.isAbove(probes.length, 0, "runner A never ran a recovery probe")
          for (const probe of probes) {
            assert.isTrue(
              probe.some((s) => Equal.equals(s, shardX)) && probe.some((s) => Equal.equals(s, shardY)),
              `expected recovery probe to request both ${shardX} and ${shardY}`
            )
          }

          yield* Scope.close(scopeB, Exit.void)
          const recoverDeadline = Date.now() + 5000
          while (!(shardingA.hasShardId(shardX) && shardingA.hasShardId(shardY)) && Date.now() < recoverDeadline) {
            yield* Effect.sleep(50)
          }
          assert.isTrue(shardingA.hasShardId(shardX) && shardingA.hasShardId(shardY))
          const makeClientA = yield* PingEntity.client.pipe(Effect.provide(ctxA))
          assert.strictEqual(yield* makeClientA("1").Ping(), "pong")
        }).pipe(
          Effect.ensuring(writeGateY.open),
          Effect.scoped
        )
      }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
    { timeout: 45_000 }
  )
})
