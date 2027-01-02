import { PgliteClient } from "@effect/sql-pglite"
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Latch, Layer } from "effect"
import { Runner, RunnerAddress, RunnerStorage, ShardId, ShardingConfig, SqlRunnerStorage } from "effect/cluster"
import { SqlClient, type SqlConnection } from "effect/sql"

interface RecordedLockQuery {
  readonly method: "executeRaw" | "executeValues"
  readonly sql: string
}

const withPgReservedConnection = (
  queries: Array<RecordedLockQuery>,
  gate: {
    onNextDelete?: {
      readonly started: Deferred.Deferred<void>
      readonly proceed: Latch.Latch
    } | undefined
  }
) =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const reserve = Effect.map(sql.reserve, (conn): SqlConnection.Connection => {
        const maybeGate = (query: string) =>
          Effect.suspend(() => {
            if (gate.onNextDelete && query.includes("DELETE FROM")) {
              const current = gate.onNextDelete
              gate.onNextDelete = undefined
              return Deferred.succeed(current.started, void 0).pipe(
                Effect.andThen(current.proceed.await)
              )
            }
            return Effect.void
          })
        return {
          ...conn,
          executeRaw: (query, params) => {
            queries.push({ method: "executeRaw", sql: query })
            return maybeGate(query).pipe(Effect.andThen(conn.executeRaw(query, params)))
          },
          executeValues: (query, params) => {
            queries.push({ method: "executeValues", sql: query })
            return maybeGate(query).pipe(Effect.andThen(conn.executeValues(query, params)))
          }
        }
      })
      let client: SqlClient.SqlClient
      client = new Proxy(sql, {
        get(target, property, receiver) {
          if (property === "driver") return "pg"
          if (property === "reserve") return reserve
          if (property === "withoutTransforms") return () => client
          return Reflect.get(target, property, receiver)
        }
      })
      return client
    })
  )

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
    "acquires PostgreSQL table leases in one RETURNING query and coalesces concurrent releases in FIFO order",
    () =>
      Effect.gen(function*() {
        const queries: Array<RecordedLockQuery> = []
        const gate: {
          onNextDelete?: {
            readonly started: Deferred.Deferred<void>
            readonly proceed: Latch.Latch
          } | undefined
        } = {}
        const migratedPglite = Layer.provideMerge(
          SqlRunnerStorage.layerMigrations({}),
          PgliteClient.layer()
        )
        const storageLayer = SqlRunnerStorage.layerStorage({}).pipe(
          Layer.provide(withPgReservedConnection(queries, gate)),
          Layer.provide(migratedPglite),
          Layer.provide(ShardingConfig.layer({ shardLockDisableAdvisory: true }))
        )

        yield* Effect.gen(function*() {
          const storage = yield* RunnerStorage.RunnerStorage
          const runner1 = RunnerAddress.make("localhost", 1234)
          const runner2 = RunnerAddress.make("localhost", 5678)
          const shards = Array.from({ length: 6 }, (_, i) => ShardId.make("default", i + 1))

          // Empty acquire executes no SQL.
          assert.deepStrictEqual(yield* storage.acquire(runner1, []), [])
          assert.strictEqual(queries.length, 0)

          // Table-lease acquire returns acquired shard IDs in a single INSERT ... RETURNING query.
          assert.deepStrictEqual(yield* storage.acquire(runner1, shards), shards)
          assert.strictEqual(queries.length, 1)
          assert.strictEqual(queries[0].method, "executeValues")
          assert.include(queries[0].sql, "RETURNING shard_id")

          // A second runner cannot steal live leases, while acquiring an unheld shard succeeds in one query.
          const extraShard = ShardId.make("default", 7)
          queries.length = 0
          assert.deepStrictEqual(yield* storage.acquire(runner2, [shards[0], extraShard]), [extraShard])
          assert.strictEqual(queries.length, 1)

          // Pause the first release while 5 more releases and a subsequent re-acquire queue behind it.
          queries.length = 0
          const started = yield* Deferred.make<void>()
          const proceed = Latch.makeUnsafe(false)
          gate.onNextDelete = { started, proceed }

          const firstRelease = yield* Effect.forkChild(storage.release(runner1, shards[0]), {
            startImmediately: true
          })
          yield* Deferred.await(started)

          const queuedReleases = yield* Effect.forEach(
            shards.slice(1),
            (shardId) => Effect.forkChild(storage.release(runner1, shardId), { startImmediately: true })
          )
          // Queued after the batched release, so re-acquiring shards[1] must observe it released and keep the lock.
          const reacquire = yield* Effect.forkChild(storage.acquire(runner1, [shards[1]]), {
            startImmediately: true
          })

          proceed.openUnsafe()
          yield* Fiber.join(firstRelease)
          yield* Fiber.joinAll(queuedReleases)
          assert.deepStrictEqual(yield* Fiber.join(reacquire), [shards[1]])

          // 3 total lock statements: single DELETE for shards[0], one ordered CTE DELETE for shards[1..5], then INSERT for shards[1].
          assert.strictEqual(queries.length, 3)
          assert.include(queries[0].sql, "DELETE FROM")
          assert.notInclude(queries[0].sql, "WITH locked AS")
          assert.include(queries[1].sql, "WITH locked AS")
          assert.include(queries[1].sql, `ORDER BY shard_id COLLATE "C" FOR UPDATE`)
          assert.include(queries[2].sql, "RETURNING shard_id")

          assert.deepStrictEqual(
            yield* storage.refresh(runner1, shards, { heartbeat: false }),
            [shards[1]]
          )
          // Other runner's lease is unaffected.
          assert.deepStrictEqual(
            yield* storage.refresh(runner2, [extraShard], { heartbeat: false }),
            [extraShard]
          )
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.provide(storageLayer)
        )
      }),
    { timeout: 30_000 }
  )
})
