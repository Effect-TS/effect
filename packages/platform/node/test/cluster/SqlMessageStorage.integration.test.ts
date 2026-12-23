import { NodeCrypto, NodeFileSystem } from "@effect/platform-node"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, describe, expect, it } from "@effect/vitest"
import { Clock, Deferred, Duration, Effect, Exit, Fiber, FileSystem, Latch, Layer, Option, Schema } from "effect"
import {
  ClusterWorkflowEngine,
  Entity,
  EntityAddress,
  EntityId,
  EntityType,
  Envelope,
  Message,
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  ShardId,
  Sharding,
  ShardingConfig,
  Snowflake,
  SqlMessageStorage
} from "effect/cluster"
import { Reactivity } from "effect/reactivity"
import { Rpc } from "effect/rpc"
import { SqlClient, Statement } from "effect/sql"
import { TestClock } from "effect/testing"
import { Activity, DurableClock, DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow"
import { MssqlContainer } from "../fixtures/mssql-utils.ts"
import { MysqlContainer } from "../fixtures/mysql2-utils.ts"
import { PgContainer } from "../fixtures/pg-utils.ts"
import {
  GetUserRpc,
  LongKeyRpc,
  makeAckChunk,
  makeChunkReply,
  makeReply,
  makeRequest,
  PrimaryKeyTest,
  StreamRpc
} from "./MessageStorageTest.ts"

const TestEntity = Entity.make("test", [GetUserRpc])
const TestEntityLayer = TestEntity.toLayer({
  GetUser: () => Effect.void
})

const StorageLayer = SqlMessageStorage.layer.pipe(
  Layer.provideMerge(Snowflake.layerGenerator),
  Layer.provide([ShardingConfig.layerDefaults, NodeCrypto.layerDigest])
)

const truncate = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM cluster_replies`
  yield* sql`DELETE FROM cluster_messages`
})

// Waits until another connection is paused in a test trigger's pg_sleep.
const waitForPgSleep = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  while (true) {
    const waiting = yield* sql`
      SELECT 1 FROM pg_stat_activity
      WHERE pid <> pg_backend_pid() AND wait_event = 'PgSleep'
    `
    if (waiting.length > 0) return
    yield* Effect.sleep("10 millis")
  }
}).pipe(Effect.timeout("5 seconds"))

// Waits until another connection is paused in a test trigger's SLEEP.
const waitForMysqlSleep = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  while (true) {
    const waiting = yield* sql`
      SELECT 1 FROM information_schema.PROCESSLIST
      WHERE ID <> CONNECTION_ID() AND STATE = 'User sleep'
    `
    if (waiting.length > 0) return
    yield* Effect.sleep("10 millis")
  }
}).pipe(Effect.timeout("5 seconds"))

describe("SqlMessageStorage", () => {
  it.effect("preserves ids above 2^53 with a number-returning SQLite driver", () => {
    let id = 9007199254740993n
    return Effect.gen(function*() {
      const storage = yield* MessageStorage.MessageStorage
      const request = yield* makeRequest({
        rpc: PrimaryKeyTest,
        payload: PrimaryKeyTest.payloadSchema.make({ id: 123 })
      })
      const requestId = request.envelope.requestId
      yield* storage.saveRequest(request)
      const shards = [request.envelope.address.shardId]
      const messages = yield* storage.unprocessedMessages(shards)
      assert.strictEqual(messages.length, 1)
      assert.strictEqual(messages[0].envelope.requestId, requestId)
      assert.deepStrictEqual(yield* storage.unprocessedMessages(shards), [])

      const reply = yield* makeReply(request)
      yield* storage.saveReply(reply)
      assert.deepStrictEqual(yield* storage.repliesFor([request]), [reply.reply])
      yield* storage.resetShards(shards)
      assert.deepStrictEqual(yield* storage.unprocessedMessages(shards), [])

      const duplicate = yield* storage.saveRequest(
        yield* makeRequest({ rpc: PrimaryKeyTest, payload: request.envelope.payload })
      )
      assert(duplicate._tag === "Duplicate")
      assert.strictEqual(duplicate.originalId, requestId)
      assert.deepStrictEqual(duplicate.lastReceivedReply, Option.some(reply.reply))
      assert.deepStrictEqual(
        yield* storage.requestIdForPrimaryKey({
          address: request.envelope.address,
          tag: request.envelope.tag,
          id: "123"
        }),
        Option.some(requestId)
      )
      const listed = yield* storage.processedRequests({
        entityType: request.envelope.address.entityType,
        tag: request.envelope.tag,
        completedBefore: Infinity,
        limit: Infinity
      })
      assert.strictEqual(listed.length, 1)
      assert.strictEqual(listed[0].request.requestId, String(requestId))
      assert.strictEqual(listed[0].reply.id, String(reply.reply.id))
      assert.strictEqual(
        yield* storage.deleteProcessedAddress({
          address: request.envelope.address,
          completedBefore: Infinity,
          expectedReplies: [{ requestId, replyId: reply.reply.id }]
        }),
        true
      )
      assert.deepStrictEqual(
        yield* storage.processedRequests({
          entityType: request.envelope.address.entityType,
          completedBefore: Infinity,
          limit: 10
        }),
        []
      )
    }).pipe(
      Effect.provide(SqlMessageStorage.layer.pipe(
        Layer.provide(NumberSqliteLayer),
        Layer.provide([ShardingConfig.layerDefaults, NodeCrypto.layer])
      )),
      Effect.provideService(Snowflake.Generator, {
        nextUnsafe: () => {
          const next = Snowflake.Snowflake(id)
          id += 2n
          return next
        },
        setMachineId: () => Effect.void
      })
    )
  })
  const backends: ReadonlyArray<readonly ["pg" | "mysql" | "mssql" | "sqlite", Layer.Layer<SqlClient.SqlClient>]> = [
    ["pg", Layer.orDie(PgContainer.layerClient)],
    ["mysql", Layer.orDie(MysqlContainer.layerClient)],
    ["mssql", Layer.orDie(MssqlContainer.layerClient)],
    ["sqlite", Layer.orDie(SqliteLayer)]
  ]
  backends.forEach(([label, layer]) => {
    // Tests truncate this backend's shared tables.
    it.layer(StorageLayer.pipe(Layer.provideMerge(layer)), {
      concurrent: false,
      timeout: 120000
    })(label, (it) => {
      if (label === "pg") {
        for (const reset of ["resetShards", "resetAddresses"] as const) {
          it.effect(`${reset} does not deadlock with a concurrent message claim`, () =>
            Effect.gen(function*() {
              yield* truncate
              const sql = yield* SqlClient.SqlClient
              const storage = yield* SqlMessageStorage.makeEncoded().pipe(Effect.provide(NodeCrypto.layerDigest))
              // Heap order is the reverse of the claim query's rowid order.
              yield* sql`
                INSERT INTO cluster_messages
                  (id, rowid, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id)
                VALUES
                  (2, 2, 'default:1', 'test', '1', 0, 'GetUser', '{}', '{}', FALSE, 2),
                  (1, 1, 'default:1', 'test', '1', 0, 'GetUser', '{}', '{}', FALSE, 1)
              `
              // Pause after the reset locks row 2, so the claim can lock row 1.
              yield* sql`
                CREATE FUNCTION cluster_test_slow_reset() RETURNS trigger AS $$
                BEGIN
                  IF NEW.last_read IS NULL AND NEW.rowid = 2 THEN
                    PERFORM pg_sleep(2);
                  END IF;
                  RETURN NEW;
                END $$ LANGUAGE plpgsql
              `
              yield* sql`
                CREATE TRIGGER cluster_test_slow_reset BEFORE UPDATE ON cluster_messages
                FOR EACH ROW EXECUTE FUNCTION cluster_test_slow_reset()
              `
              yield* Effect.gen(function*() {
                const resetFiber = yield* Effect.gen(function*() {
                  // Make the unordered UPDATE use heap order regardless of indexes.
                  yield* sql`SET LOCAL enable_indexscan = off`
                  yield* sql`SET LOCAL enable_bitmapscan = off`
                  yield* reset === "resetShards"
                    ? storage.resetShards(["default:1"])
                    : storage.resetAddresses([EntityAddress.make({
                      shardId: ShardId.make("default", 1),
                      entityType: EntityType.make("test"),
                      entityId: EntityId.make("1")
                    })])
                }).pipe(sql.withTransaction, Effect.exit, Effect.forkChild)
                yield* Effect.gen(function*() {
                  while (true) {
                    const waiting = yield* sql`
                      SELECT 1 FROM pg_stat_activity
                      WHERE pid <> pg_backend_pid() AND wait_event = 'PgSleep'
                      AND query LIKE '%cluster_messages%'
                    `
                    if (waiting.length > 0) return
                    yield* Effect.sleep("10 millis")
                  }
                }).pipe(Effect.timeout("5 seconds"))
                const claim = yield* Effect.exit(storage.unprocessedMessages(["default:1"], Date.now()))
                const resetResult = yield* Fiber.join(resetFiber)
                expect(Exit.isSuccess(resetResult)).toBe(true)
                assert(Exit.isSuccess(claim), String(claim))
                expect(claim.value.map((message) => message.envelope.requestId)).toEqual(["1", "2"])
                expect(yield* storage.unprocessedMessages(["default:1"], Date.now())).toHaveLength(0)
              }).pipe(Effect.ensuring(
                Effect.gen(function*() {
                  yield* sql`DROP TRIGGER cluster_test_slow_reset ON cluster_messages`
                  yield* sql`DROP FUNCTION cluster_test_slow_reset()`
                  yield* truncate
                }).pipe(Effect.orDie)
              ))
            }).pipe(TestClock.withLive))
        }

        it.effect("creates an index for insertion-ordered message reads", () =>
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            const indexes = yield* sql<{ indexname: string }>`
              SELECT indexname
              FROM pg_indexes
              WHERE tablename = 'cluster_messages'
              AND indexname = 'cluster_messages_rowid_idx'
            `
            expect(indexes).toHaveLength(1)
          }))

        it.effect("saveRequest keeps a duplicate whose original is deleted mid-save", () =>
          Effect.gen(function*() {
            yield* truncate
            const sql = yield* SqlClient.SqlClient
            const storage = yield* MessageStorage.MessageStorage
            const cutoff = Date.UTC(2026, 0, 1)
            const request = makeRequest({ rpc: PrimaryKeyTest, payload: PrimaryKeyTest.payloadSchema.make({ id: 1 }) })
            const expired = yield* request
            yield* storage.saveRequest(expired)
            yield* storage.saveReply(yield* makeReply(expired, cutoff - 1))
            // Pause after the duplicate's insert hits the conflict, before it reads the existing row.
            yield* sql`
              CREATE FUNCTION cluster_test_slow_insert() RETURNS trigger AS $$
              BEGIN
                PERFORM pg_sleep(2);
                RETURN NULL;
              END $$ LANGUAGE plpgsql
            `
            yield* sql`
              CREATE TRIGGER cluster_test_slow_insert AFTER INSERT ON cluster_messages
              FOR EACH STATEMENT EXECUTE FUNCTION cluster_test_slow_insert()
            `
            yield* Effect.gen(function*() {
              const resend = yield* request
              const save = yield* storage.saveRequest(resend).pipe(Effect.forkChild)
              yield* waitForPgSleep
              expect(
                yield* storage.deleteProcessed({
                  entityType: "test",
                  completedBefore: cutoff,
                  limit: 100
                })
              )
                .toEqual(1)
              const result = yield* Fiber.join(save)
              if (result._tag === "Duplicate") {
                assert(Option.isSome(result.lastReceivedReply))
              } else {
                // a reported Success must have stored the request
                const messages = yield* storage.unprocessedMessages([resend.envelope.address.shardId])
                expect(messages.map((message) => message.envelope.requestId)).toEqual([resend.envelope.requestId])
              }
            }).pipe(Effect.ensuring(
              Effect.gen(function*() {
                yield* sql`DROP TRIGGER cluster_test_slow_insert ON cluster_messages`
                yield* sql`DROP FUNCTION cluster_test_slow_insert()`
                yield* truncate
              }).pipe(Effect.orDie)
            ))
          }).pipe(TestClock.withLive), { timeout: 30_000 })

        it.effect(
          "guarded clearReplies preserves a concurrently saved reply in either lock order",
          () =>
            Effect.gen(function*() {
              const sql = yield* SqlClient.SqlClient
              const storage = yield* MessageStorage.MessageStorage
              for (const saveFirst of [false, true]) {
                yield* truncate
                const request = yield* makeRequest()
                const oldReply = yield* makeReply(request)
                const newReply = yield* makeReply(request)
                yield* storage.saveRequest(request)
                yield* storage.saveReply(oldReply)
                const reset = storage.clearReplies(request.envelope.requestId, { expectedReplyId: oldReply.reply.id })
                const save = storage.saveReply(newReply)
                // A competing runner resets the old completion before saving its new reply.
                const [first, second] = saveFirst ? [Effect.andThen(reset, save), reset] : [reset, save]
                // Hold the first operation's lock while the second connection starts.
                const fiber = yield* Effect.andThen(first, sql`SELECT pg_sleep(2)`).pipe(
                  sql.withTransaction,
                  Effect.forkChild
                )
                yield* waitForPgSleep
                yield* second
                yield* Fiber.join(fiber)
                const replies = yield* storage.repliesFor([request])
                assert.strictEqual(replies.at(-1)?.id, newReply.reply.id)
                assert.deepStrictEqual(yield* storage.unprocessedMessages([request.envelope.address.shardId]), [])
              }
            }).pipe(TestClock.withLive),
          { timeout: 30_000 }
        )

        it.effect("clearReplies does not deadlock with a concurrent deleteProcessed", () =>
          Effect.gen(function*() {
            yield* truncate
            const sql = yield* SqlClient.SqlClient
            const storage = yield* MessageStorage.MessageStorage
            const cutoff = Date.UTC(2026, 0, 1)
            const request = yield* makeRequest()
            yield* storage.saveRequest(request)
            yield* storage.saveReply(yield* makeReply(request, cutoff - 1))
            // Pause clearReplies after it deletes the final reply, only in the transaction that opts in.
            yield* sql`
              CREATE FUNCTION cluster_test_slow_clear() RETURNS trigger AS $$
              BEGIN
                IF current_setting('cluster_test.slow_clear', true) = 'on' THEN
                  PERFORM pg_sleep(2);
                END IF;
                RETURN OLD;
              END $$ LANGUAGE plpgsql
            `
            yield* sql`
              CREATE TRIGGER cluster_test_slow_clear AFTER DELETE ON cluster_replies
              FOR EACH ROW EXECUTE FUNCTION cluster_test_slow_clear()
            `
            yield* Effect.gen(function*() {
              const clearFiber = yield* Effect.gen(function*() {
                yield* sql`SET LOCAL cluster_test.slow_clear = 'on'`
                yield* storage.clearReplies(request.envelope.requestId)
              }).pipe(sql.withTransaction, Effect.exit, Effect.forkChild)
              yield* waitForPgSleep
              const cleanup = yield* Effect.exit(
                storage.deleteProcessed({
                  entityType: "test",
                  completedBefore: cutoff,
                  limit: 100
                })
              )
              const cleared = yield* Fiber.join(clearFiber)
              assert(Exit.isSuccess(cleared), String(cleared))
              assert(Exit.isSuccess(cleanup), String(cleanup))
              // the reset started first, so the request is kept and delivered again
              expect(cleanup.value).toEqual(0)
              const messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
              expect(messages.map((message) => message.envelope.requestId)).toEqual([request.envelope.requestId])
            }).pipe(Effect.ensuring(
              Effect.gen(function*() {
                yield* sql`DROP TRIGGER cluster_test_slow_clear ON cluster_replies`
                yield* sql`DROP FUNCTION cluster_test_slow_clear()`
                yield* truncate
              }).pipe(Effect.orDie)
            ))
          }).pipe(TestClock.withLive))
      }

      if (label === "mysql") {
        it.effect("a late AckChunk does not deadlock with a concurrent deleteProcessed", () =>
          Effect.gen(function*() {
            yield* truncate
            const sql = yield* SqlClient.SqlClient
            const storage = yield* MessageStorage.MessageStorage
            const cutoff = Date.UTC(2026, 0, 1)
            const request = yield* makeRequest({ rpc: StreamRpc, payload: StreamRpc.payloadSchema.make({ id: 1 }) })
            const chunk = yield* makeChunkReply(request)
            yield* storage.saveRequest(request)
            yield* storage.saveReply(chunk)
            yield* storage.saveReply(yield* makeReply(request, cutoff - 1))
            // Pause the acknowledgement after it updates the chunk reply, only on the connection that opts in.
            yield* sql`
              CREATE TRIGGER cluster_test_slow_ack AFTER UPDATE ON cluster_replies
              FOR EACH ROW BEGIN
                IF @cluster_test_slow_ack = 1 THEN
                  DO SLEEP(2);
                END IF;
              END
            `.unprepared
            yield* Effect.gen(function*() {
              const ackFiber = yield* Effect.gen(function*() {
                yield* sql`SET @cluster_test_slow_ack = 1`
                yield* storage.saveEnvelope(yield* makeAckChunk(request, chunk)).pipe(
                  Effect.ensuring(Effect.orDie(sql`SET @cluster_test_slow_ack = NULL`))
                )
              }).pipe(sql.withTransaction, Effect.exit, Effect.forkChild)
              yield* waitForMysqlSleep
              const cleanup = yield* Effect.exit(
                storage.deleteProcessed({
                  entityType: "test",
                  completedBefore: cutoff,
                  limit: 100
                })
              )
              const acked = yield* Fiber.join(ackFiber)
              assert(Exit.isSuccess(acked), String(acked))
              assert(Exit.isSuccess(cleanup), String(cleanup))
              // cleanup either deletes the whole family, including the new AckChunk, or leaves it for a later tick
              const remaining = yield* sql<{ kind: number }>`
                SELECT kind FROM cluster_messages WHERE request_id = ${String(request.envelope.requestId)}
              `
              expect(remaining.map((row) => Number(row.kind)).sort()).toEqual(cleanup.value === 1 ? [] : [0, 1])
            }).pipe(Effect.ensuring(
              Effect.gen(function*() {
                yield* sql`DROP TRIGGER cluster_test_slow_ack`.unprepared
                yield* truncate
              }).pipe(Effect.orDie)
            ))
          }).pipe(TestClock.withLive), { timeout: 30_000 })

        it.effect(
          "a stream reply does not deadlock with deleteProcessed of another request",
          () =>
            Effect.gen(function*() {
              yield* truncate
              const sql = yield* SqlClient.SqlClient
              const storage = yield* MessageStorage.MessageStorage
              const cutoff = Date.UTC(2026, 0, 1)
              for (let id = 1; id <= 20; id++) {
                const expired = yield* makeRequest({ payload: { id } })
                yield* storage.saveRequest(expired)
                yield* storage.saveReply(yield* makeReply(expired, cutoff - id))
              }
              // an incomplete stream, which deleteProcessed must not select
              const streaming = yield* makeRequest({
                rpc: StreamRpc,
                payload: StreamRpc.payloadSchema.make({ id: 21 }),
                entityId: "2"
              })
              yield* storage.saveRequest(streaming)
              yield* storage.saveReply(yield* makeChunkReply(streaming, 0))
              // Pause saveReply after it updates the request row, before it inserts the reply, only on the
              // connection that opts in.
              yield* sql`
            CREATE TRIGGER cluster_test_slow_reply AFTER UPDATE ON cluster_messages
            FOR EACH ROW BEGIN
              IF @cluster_test_slow_reply = 1 THEN
                DO SLEEP(2);
              END IF;
            END
          `.unprepared
              yield* Effect.gen(function*() {
                const replyFiber = yield* Effect.gen(function*() {
                  yield* sql`SET @cluster_test_slow_reply = 1`
                  yield* storage.saveReply(yield* makeChunkReply(streaming, 1)).pipe(
                    Effect.ensuring(Effect.orDie(sql`SET @cluster_test_slow_reply = NULL`))
                  )
                }).pipe(sql.withTransaction, Effect.exit, Effect.forkChild)
                yield* waitForMysqlSleep
                const cleanup = yield* Effect.exit(
                  storage.deleteProcessed({
                    entityType: "test",
                    completedBefore: cutoff,
                    limit: 100
                  })
                )
                const replied = yield* Fiber.join(replyFiber)
                assert(Exit.isSuccess(replied), String(replied))
                assert(Exit.isSuccess(cleanup), String(cleanup))
                expect(cleanup.value).toEqual(20)
              }).pipe(Effect.ensuring(
                Effect.gen(function*() {
                  yield* sql`DROP TRIGGER cluster_test_slow_reply`.unprepared
                  yield* truncate
                }).pipe(Effect.orDie)
              ))
            }).pipe(TestClock.withLive),
          { timeout: 30_000 }
        )

        it.effect("fails the migrations when the retention index cannot be created", () =>
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            // A messages table that predates the migrations and lacks the
            // last_reply_id column. 0001 keeps it, so 0005's CREATE INDEX
            // fails on a missing column, not a duplicate index name.
            yield* sql`
              CREATE TABLE brokenidx_messages (
                id BIGINT NOT NULL,
                entity_type VARCHAR(150) NOT NULL,
                processed BOOLEAN NOT NULL DEFAULT FALSE
              )
            `
            const exit = yield* Effect.exit(
              SqlMessageStorage.makeEncoded({ prefix: "brokenidx" }).pipe(Effect.provide(NodeCrypto.layer))
            )
            expect(Exit.isFailure(exit)).toBe(true)
          }))

        it.effect(
          "saveRequest returns Duplicate under REPEATABLE READ when another tx commits the same primary key",
          () =>
            Effect.gen(function*() {
              yield* truncate
              const sql = yield* SqlClient.SqlClient
              const storage = yield* MessageStorage.MessageStorage
              const [{ isolation }] = yield* sql<{ isolation: string }>`SELECT @@transaction_isolation AS isolation`
              expect(isolation).toEqual("REPEATABLE-READ")

              const reqA = yield* makeRequest({
                rpc: PrimaryKeyTest,
                payload: PrimaryKeyTest.payloadSchema.make({ id: 123 })
              })
              const reqB = yield* makeRequest({
                rpc: PrimaryKeyTest,
                payload: PrimaryKeyTest.payloadSchema.make({ id: 123 })
              })
              const bSawEmpty = yield* Latch.make()
              const aCommitted = yield* Latch.make()

              const txA = yield* storage.withTransaction(Effect.gen(function*() {
                const existing = yield* storage.requestIdForPrimaryKey({
                  address: reqA.envelope.address,
                  tag: reqA.envelope.tag,
                  id: "123"
                })
                expect(existing).toEqual(Option.none())
                yield* bSawEmpty.await
                return yield* storage.saveRequest(reqA)
              })).pipe(
                Effect.tap(() => aCommitted.open),
                Effect.forkChild({ startImmediately: true })
              )

              const txB = yield* storage.withTransaction(Effect.gen(function*() {
                const existing = yield* storage.requestIdForPrimaryKey({
                  address: reqB.envelope.address,
                  tag: reqB.envelope.tag,
                  id: "123"
                })
                expect(existing).toEqual(Option.none())
                yield* bSawEmpty.open
                yield* aCommitted.await
                return yield* storage.saveRequest(reqB)
              })).pipe(Effect.forkChild({ startImmediately: true }))

              const savedA = yield* Fiber.join(txA).pipe(Effect.timeout("10 seconds"))
              const savedB = yield* Fiber.join(txB).pipe(Effect.timeout("10 seconds"))
              expect(savedA._tag).toEqual("Success")
              assert(savedB._tag === "Duplicate")
              expect(savedB.originalId).toEqual(reqA.envelope.requestId)
            }).pipe(TestClock.withLive),
          { timeout: 30_000 }
        )
      }

      if (label === "mssql") {
        it.effect("unprocessedMessages does not deadlock with a concurrent saveReply", () =>
          Effect.gen(function*() {
            yield* truncate
            const sql = yield* SqlClient.SqlClient
            const storage = yield* MessageStorage.MessageStorage
            const snowflake = yield* Snowflake.Generator
            const shards = [ShardId.make("default", 1)]

            // Seed processed rows across shards so the poll uses a secondary index
            // with a Key Lookup instead of a clustered index scan.
            yield* sql`
              WITH n AS (
                SELECT TOP (2000) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i
                FROM sys.all_objects a CROSS JOIN sys.all_objects b
              )
              INSERT INTO cluster_messages
                (id, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id, last_reply_id)
              SELECT
                i, CONCAT('default:', ((i - 1) % 300) + 1), 'test', CAST(i AS VARCHAR(50)), 0, 'GetUser', '{"id":1}', '{}', 1, i, i
              FROM n
            `.unprepared
            yield* sql`UPDATE STATISTICS cluster_messages WITH FULLSCAN`.unprepared

            // Place an already-processed acknowledgement row before the request row
            // in cluster_messages_request_id_idx so saveReply pauses after locking
            // the request PK and before updating the secondary indexes for it.
            const ack1Id = snowflake.nextUnsafe()
            const request = yield* makeRequest({
              rpc: StreamRpc,
              payload: StreamRpc.payloadSchema.make({ id: 10000 }),
              entityId: "10000"
            })
            const other1 = yield* makeRequest({ payload: { id: 20000 }, entityId: "20000" })
            const other2 = yield* makeRequest({ payload: { id: 30000 }, entityId: "30000" })
            yield* storage.saveRequest(request)
            const chunk = yield* makeChunkReply(request, 0)
            yield* storage.saveReply(chunk)
            yield* storage.saveEnvelope(
              new Message.OutgoingEnvelope({
                envelope: new Envelope.AckChunk({
                  id: ack1Id,
                  address: request.envelope.address,
                  requestId: request.envelope.requestId,
                  replyId: chunk.reply.id
                }),
                rpc: StreamRpc
              })
            )
            yield* storage.saveEnvelope(yield* makeAckChunk(request, chunk))
            yield* storage.saveRequest(other1)
            yield* storage.saveRequest(other2)

            const reply = yield* makeReply(request)
            const holderSpid = yield* Deferred.make<number>()
            const releaseAck = yield* Latch.make()

            const holder = yield* Effect.gen(function*() {
              const [{ spid }] = yield* sql<{ spid: number }>`SELECT @@SPID AS spid`
              yield* sql`SELECT 1 FROM cluster_messages WITH (XLOCK) WHERE id = ${String(ack1Id)}`.unprepared
              yield* Deferred.succeed(holderSpid, spid)
              yield* releaseAck.await
            }).pipe(sql.withTransaction, Effect.forkChild)

            yield* Effect.gen(function*() {
              const hSpid = yield* Deferred.await(holderSpid)
              const replyFiber = yield* storage.saveReply(reply).pipe(Effect.exit, Effect.forkChild)
              const rSpid = yield* Effect.gen(function*() {
                while (true) {
                  const rows = yield* sql<{ session_id: number }>`
                    SELECT session_id FROM sys.dm_exec_requests
                    WHERE blocking_session_id = ${hSpid}
                  `
                  if (rows.length > 0) return rows[0].session_id
                  yield* Effect.sleep("10 millis")
                }
              }).pipe(Effect.timeout("5 seconds"))

              const pollFiber = yield* storage.unprocessedMessages(shards).pipe(Effect.exit, Effect.forkChild)

              // Release the holder once the poll either completes (e.g. skipping
              // locked rows) or blocks on saveReply's PK lock.
              yield* Effect.race(
                Fiber.await(pollFiber),
                Effect.gen(function*() {
                  while (true) {
                    const rows = yield* sql`
                      SELECT 1 FROM sys.dm_exec_requests
                      WHERE blocking_session_id = ${rSpid}
                    `
                    if (rows.length > 0) return
                    yield* Effect.sleep("10 millis")
                  }
                }).pipe(Effect.timeout("5 seconds"))
              )

              yield* releaseAck.open
              yield* Fiber.join(holder)

              const [replyExit, pollExit] = yield* Effect.all([Fiber.join(replyFiber), Fiber.join(pollFiber)])
              assert(Exit.isSuccess(replyExit), String(replyExit))
              assert(Exit.isSuccess(pollExit), String(pollExit))

              const claimedRequests = pollExit.value
                .filter((message) => message.envelope._tag === "Request")
                .map((message) => message.envelope.requestId)
              assert.deepStrictEqual(claimedRequests, [other1.envelope.requestId, other2.envelope.requestId])
              assert.deepStrictEqual(yield* storage.unprocessedMessages(shards), [])
              assert.deepStrictEqual(yield* storage.repliesFor([request]), [reply.reply])
            }).pipe(Effect.ensuring(
              Effect.gen(function*() {
                yield* releaseAck.open
                yield* Fiber.await(holder)
                yield* truncate
              }).pipe(Effect.orDie)
            ))
          }).pipe(TestClock.withLive), { timeout: 30_000 })

        it.effect(
          "unprocessedMessages does not skip messages while another runner claims its own",
          () =>
            Effect.gen(function*() {
              yield* truncate
              const sql = yield* SqlClient.SqlClient
              const storage = yield* MessageStorage.MessageStorage

              // With this many processed rows, SQL Server prefers an index that
              // does not contain shard_id for the claim.
              yield* sql`
              WITH n AS (
                SELECT TOP (20010) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i
                FROM sys.all_objects a CROSS JOIN sys.all_objects b
              )
              INSERT INTO cluster_messages
                (id, shard_id, entity_type, entity_id, kind, tag, payload, headers, processed, request_id, last_reply_id)
              SELECT
                i, CONCAT('default:', IIF(i > 20000, i % 2, i % 300) + 1), 'test', CAST(i AS VARCHAR(50)), 0, 'GetUser',
                '{"id":1}', '{}', IIF(i > 20000, 0, 1), i, IIF(i > 20000, NULL, i)
              FROM n
            `.unprepared
              yield* sql`UPDATE STATISTICS cluster_messages WITH FULLSCAN`.unprepared

              const claimed = yield* Latch.make()
              const release = yield* Latch.make()
              const other = yield* storage.unprocessedMessages([ShardId.make("default", 1)]).pipe(
                Effect.tap(() => Effect.andThen(claimed.open, release.await)),
                sql.withTransaction,
                Effect.forkChild
              )
              yield* Effect.gen(function*() {
                yield* Effect.raceFirst(claimed.await, Fiber.join(other))
                const messages = yield* storage.unprocessedMessages([ShardId.make("default", 2)]).pipe(
                  Effect.timeout("5 seconds")
                )
                assert.deepStrictEqual(
                  messages.map((message) => String(message.envelope.requestId)),
                  ["20001", "20003", "20005", "20007", "20009"]
                )
                yield* release.open
                assert.strictEqual((yield* Fiber.join(other)).length, 5)
              }).pipe(Effect.ensuring(
                Effect.gen(function*() {
                  yield* release.open
                  yield* Fiber.await(other)
                  yield* truncate
                }).pipe(Effect.orDie)
              ))
            }).pipe(TestClock.withLive),
          { timeout: 30_000 }
        )

        it.effect("a stream acknowledgement does not deadlock with deleteProcessed of another request", () =>
          Effect.gen(function*() {
            yield* truncate
            const sql = yield* SqlClient.SqlClient
            const storage = yield* MessageStorage.MessageStorage
            const cutoff = Date.UTC(2026, 0, 1)
            const expired = yield* makeRequest({ payload: { id: 1 } })
            yield* storage.saveRequest(expired)
            yield* storage.saveReply(yield* makeReply(expired, cutoff - 1))
            // an incomplete stream, which deleteProcessed must not select
            const streaming = yield* makeRequest({
              rpc: StreamRpc,
              payload: StreamRpc.payloadSchema.make({ id: 2 }),
              entityId: "2"
            })
            const chunk = yield* makeChunkReply(streaming)
            yield* storage.saveRequest(streaming)
            yield* storage.saveReply(chunk)
            // Pause the acknowledgement after it updates the chunk reply, only on the session that opts in.
            yield* sql`
              CREATE TRIGGER cluster_test_slow_ack ON cluster_replies AFTER UPDATE AS
              IF SESSION_CONTEXT(N'cluster_test_slow_ack') = 1 WAITFOR DELAY '00:00:02'
            `.unprepared
            yield* Effect.gen(function*() {
              const ackFiber = yield* Effect.gen(function*() {
                yield* sql`EXEC sp_set_session_context @key = N'cluster_test_slow_ack', @value = 1`
                yield* storage.saveEnvelope(yield* makeAckChunk(streaming, chunk)).pipe(
                  Effect.ensuring(
                    Effect.orDie(sql`EXEC sp_set_session_context @key = N'cluster_test_slow_ack', @value = NULL`)
                  )
                )
              }).pipe(sql.withTransaction, Effect.exit, Effect.forkChild)
              yield* Effect.gen(function*() {
                while (true) {
                  const waiting = yield* sql`
                    SELECT 1 FROM sys.dm_exec_requests
                    WHERE session_id <> @@SPID AND wait_type = 'WAITFOR'
                  `
                  if (waiting.length > 0) return
                  yield* Effect.sleep("10 millis")
                }
              }).pipe(Effect.timeout("5 seconds"))
              const cleanup = yield* Effect.exit(
                storage.deleteProcessed({
                  entityType: "test",
                  completedBefore: cutoff,
                  limit: 100
                })
              )
              const acked = yield* Fiber.join(ackFiber)
              assert(Exit.isSuccess(acked), String(acked))
              assert(Exit.isSuccess(cleanup), String(cleanup))
              expect(cleanup.value).toEqual(1)
            }).pipe(Effect.ensuring(
              Effect.gen(function*() {
                yield* sql`DROP TRIGGER cluster_test_slow_ack`.unprepared
                yield* truncate
              }).pipe(Effect.orDie)
            ))
          }).pipe(TestClock.withLive))

        it.effect("rejects duplicate exit replies when another table has the same index name", () =>
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            yield* sql`CREATE TABLE collision_other (id INT)`
            yield* sql`CREATE INDEX collision_replies_one_exit ON collision_other (id)`
            const storage = yield* MessageStorage.makeEncoded(
              yield* SqlMessageStorage.makeEncoded({ prefix: "collision" }).pipe(Effect.provide(NodeCrypto.layer))
            )
            const request = yield* makeRequest()
            yield* storage.saveRequest(request)
            yield* storage.saveReply(yield* makeReply(request))
            const error = yield* Effect.flip(storage.saveReply(yield* makeReply(request)))
            expect(error._tag).toEqual("PersistenceError")
          }))

        it.effect("acknowledges and cleans up when another table has the lookup index names", () =>
          Effect.gen(function*() {
            const sql = yield* SqlClient.SqlClient
            yield* sql`CREATE TABLE collision_idx_other (id INT)`
            yield* sql`CREATE INDEX collision_idx_messages_request_id_idx ON collision_idx_other (id)`
            yield* sql`CREATE INDEX collision_idx_replies_request_lookup_idx ON collision_idx_other (id)`
            const migrate = SqlMessageStorage.makeEncoded({ prefix: "collision_idx" }).pipe(
              Effect.provide(NodeCrypto.layer)
            )
            yield* migrate
            // Recreate a schema migrated before this change: the lookup indexes
            // are missing from the storage tables and only migrations 1-3 ran.
            for (
              const [index, table] of [
                ["collision_idx_messages_request_id_idx", "collision_idx_messages"],
                ["collision_idx_replies_request_lookup_idx", "collision_idx_replies"]
              ]
            ) {
              yield* sql`
                IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = ${index} AND object_id = OBJECT_ID(${table}))
                DROP INDEX ${sql(index)} ON ${sql(table)}
              `
            }
            yield* sql`DELETE FROM collision_idx_migrations WHERE migration_id > 3`
            const storage = yield* MessageStorage.makeEncoded(yield* migrate)

            const cutoff = Date.UTC(2026, 0, 1)
            const request = yield* makeRequest({ rpc: StreamRpc, payload: StreamRpc.payloadSchema.make({ id: 1 }) })
            const chunk = yield* makeChunkReply(request)
            yield* storage.saveRequest(request)
            yield* storage.saveReply(chunk)
            yield* storage.saveEnvelope(yield* makeAckChunk(request, chunk))
            yield* storage.saveReply(yield* makeReply(request, cutoff - 1))
            expect(
              yield* storage.deleteProcessed({
                entityType: "test",
                completedBefore: cutoff,
                limit: 100
              })
            ).toEqual(1)
          }))
      }

      it.effect("resetRequests with no IDs leaves existing claims untouched", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          expect(yield* storage.unprocessedMessages([request.envelope.address.shardId])).toHaveLength(1)
          yield* storage.resetRequests([])
          expect(yield* storage.unprocessedMessages([request.envelope.address.shardId])).toHaveLength(0)
        }))

      it.effect("resetRequests releases only the selected request at a shared address", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const selected = yield* makeRequest()
          const unrelated = yield* makeRequest()
          yield* storage.saveRequest(selected)
          yield* storage.saveRequest(unrelated)
          const shards = [selected.envelope.address.shardId]
          expect(yield* storage.unprocessedMessages(shards)).toHaveLength(2)
          yield* storage.resetRequests([selected.envelope.requestId])
          const messages = yield* storage.unprocessedMessages(shards)
          expect(messages.map((message) => message.envelope.requestId)).toEqual([selected.envelope.requestId])
          expect(yield* storage.unprocessedMessages(shards)).toHaveLength(0)
        }))

      it.effect("resetRequests preserves chunk replies, exit replies, and completed state", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const streaming = yield* makeRequest({ rpc: StreamRpc, payload: StreamRpc.payloadSchema.make({ id: 123 }) })
          const completed = yield* makeRequest()
          yield* storage.saveRequest(streaming)
          yield* storage.saveRequest(completed)
          const shards = [streaming.envelope.address.shardId]
          expect(yield* storage.unprocessedMessages(shards)).toHaveLength(2)
          yield* storage.saveReply(yield* makeChunkReply(streaming))
          yield* storage.saveReply(yield* makeReply(completed))
          const replies = yield* storage.repliesFor([streaming, completed])
          expect(replies).toHaveLength(2)
          expect(yield* storage.unprocessedMessages(shards)).toHaveLength(0)
          const sql = yield* SqlClient.SqlClient
          const processed = yield* sql`SELECT processed FROM cluster_messages ORDER BY rowid`
          yield* storage.resetRequests([streaming.envelope.requestId, completed.envelope.requestId])
          const messages = yield* storage.unprocessedMessages(shards)
          // Replies keep both requests out of the SQL read loop.
          expect(messages).toHaveLength(0)
          expect(yield* storage.repliesFor([streaming, completed])).toEqual(replies)
          expect(yield* sql`SELECT processed FROM cluster_messages ORDER BY rowid`).toEqual(processed)
          yield* truncate
        }))

      it.effect("clearReplies requeues the request without replaying consumed interrupts", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const snowflake = yield* Snowflake.Generator
          const request = yield* makeRequest()
          const reply = yield* makeReply(request)
          const interrupt = () =>
            Message.OutgoingEnvelope.interrupt({
              id: snowflake.nextUnsafe(),
              requestId: request.envelope.requestId,
              address: request.envelope.address
            })
          yield* storage.saveRequest(request)
          yield* storage.saveEnvelope(interrupt())
          yield* storage.saveReply(reply)
          // An interrupt received after completion belongs to the next execution.
          const pending = interrupt()
          yield* storage.saveEnvelope(pending)
          yield* storage.clearReplies(request.envelope.requestId, { expectedReplyId: reply.reply.id })
          // A duplicate reset must not remove that pending interrupt either.
          yield* storage.clearReplies(request.envelope.requestId, { expectedReplyId: reply.reply.id })
          assert.deepStrictEqual(yield* storage.repliesFor([request]), [])
          const messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          assert.deepStrictEqual(
            messages.map(({ envelope }) => envelope._tag === "Request" ? envelope.requestId : envelope.id),
            [request.envelope.requestId, pending.envelope.id]
          )
        }))

      it.effect("clearReplies with a stale expected reply preserves a newer completion and processed state", () =>
        Effect.gen(function*() {
          yield* truncate
          const sql = yield* SqlClient.SqlClient
          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest({ rpc: StreamRpc, payload: StreamRpc.payloadSchema.make({ id: 123 }) })
          const oldReply = yield* makeChunkReply(request)
          const completed = yield* makeReply(request)
          yield* storage.saveRequest(request)
          yield* storage.saveReply(oldReply)
          yield* storage.saveReply(completed)
          const before = yield* sql`SELECT processed, last_reply_id FROM cluster_messages WHERE id = ${
            String(request.envelope.requestId)
          }`.pipe(Effect.provideService(SqlClient.SafeIntegers, true))
          yield* storage.clearReplies(request.envelope.requestId, { expectedReplyId: oldReply.reply.id })
          expect((yield* storage.repliesFor([request])).map((r) => r.id)).toEqual([
            oldReply.reply.id,
            completed.reply.id
          ])
          expect(
            yield* sql`SELECT processed, last_reply_id FROM cluster_messages WHERE id = ${
              String(request.envelope.requestId)
            }`.pipe(Effect.provideService(SqlClient.SafeIntegers, true))
          ).toEqual(before)
          expect(yield* storage.unprocessedMessages([request.envelope.address.shardId])).toHaveLength(0)
          yield* truncate
        }))

      it.effect("deleteProcessed forgets request families completed before the cutoff", () =>
        Effect.gen(function*() {
          yield* truncate
          const sql = yield* SqlClient.SqlClient
          const storage = yield* MessageStorage.MessageStorage
          const snowflake = yield* Snowflake.Generator
          const cutoff = Date.UTC(2026, 0, 1)
          const request = (id: number, entityType?: string) =>
            makeRequest({ rpc: StreamRpc, payload: StreamRpc.payloadSchema.make({ id }), entityType })
          const expired = yield* request(1)
          const recent = yield* request(2)
          const reset = yield* request(3)
          const otherType = yield* request(4, "other")
          for (const r of [expired, recent, reset, otherType]) {
            yield* storage.saveRequest(r)
          }
          const chunk = yield* makeChunkReply(expired)
          yield* storage.saveReply(chunk)
          yield* storage.saveEnvelope(yield* makeAckChunk(expired, chunk))
          yield* storage.saveEnvelope(Message.OutgoingEnvelope.interrupt({
            id: snowflake.nextUnsafe(),
            requestId: expired.envelope.requestId,
            address: expired.envelope.address
          }))
          yield* storage.saveReply(yield* makeReply(expired, cutoff - 1))
          yield* storage.saveReply(yield* makeReply(recent, cutoff + 1))
          yield* storage.saveReply(yield* makeReply(reset, cutoff - 2))
          yield* storage.clearReplies(reset.envelope.requestId)
          yield* storage.saveReply(yield* makeReply(otherType, cutoff - 3))

          const deleted = yield* storage.deleteProcessed({ entityType: "test", completedBefore: cutoff, limit: 100 })
          expect(deleted).toEqual(1)

          const expiredId = String(expired.envelope.requestId)
          expect(yield* sql`SELECT id FROM cluster_messages WHERE request_id = ${expiredId}`).toEqual([])
          expect(yield* sql`SELECT id FROM cluster_replies WHERE request_id = ${expiredId}`).toEqual([])
          expect((yield* storage.saveRequest(yield* request(1)))._tag).toEqual("Success")
          for (const [id, kept] of [[2, recent], [3, reset], [4, otherType]] as const) {
            const result = yield* storage.saveRequest(yield* request(id, kept.envelope.address.entityType))
            expect(result._tag).toEqual("Duplicate")
          }
          expect(yield* storage.repliesForUnfiltered([recent.envelope.requestId, otherType.envelope.requestId]))
            .toHaveLength(2)
        }).pipe(Effect.ensuring(Effect.orDie(truncate))))

      it.effect("does not store late envelopes or replies for a request deleteProcessed removed", () =>
        Effect.gen(function*() {
          yield* truncate
          const sql = yield* SqlClient.SqlClient
          const storage = yield* MessageStorage.MessageStorage
          const snowflake = yield* Snowflake.Generator
          const cutoff = Date.UTC(2026, 0, 1)
          const request = yield* makeRequest({ rpc: StreamRpc, payload: StreamRpc.payloadSchema.make({ id: 1 }) })
          const chunk = yield* makeChunkReply(request)
          yield* storage.saveRequest(request)
          yield* storage.saveReply(chunk)
          yield* storage.saveReply(yield* makeReply(request, cutoff - 1))
          expect(yield* storage.deleteProcessed({ entityType: "test", completedBefore: cutoff, limit: 100 }))
            .toEqual(1)

          // late writes, such as ones that waited behind the delete
          yield* storage.saveEnvelope(yield* makeAckChunk(request, chunk))
          yield* storage.saveEnvelope(Message.OutgoingEnvelope.interrupt({
            id: snowflake.nextUnsafe(),
            requestId: request.envelope.requestId,
            address: request.envelope.address
          }))
          yield* storage.saveReply(yield* makeChunkReply(request))
          yield* storage.saveReply(yield* makeReply(request))
          expect(yield* storage.unprocessedMessages([request.envelope.address.shardId])).toEqual([])
          expect(yield* storage.repliesForUnfiltered([request.envelope.requestId])).toEqual([])
          const requestId = String(request.envelope.requestId)
          expect(yield* sql`SELECT id FROM cluster_messages WHERE request_id = ${requestId}`).toEqual([])
        }).pipe(Effect.ensuring(Effect.orDie(truncate))))

      it.effect("deleteProcessed takes an unbounded, extreme or fractional cutoff", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const completedAt = Date.UTC(2026, 0, 1)
          for (let id = 1; id <= 6; id++) {
            const request = yield* makeRequest({ payload: { id } })
            yield* storage.saveRequest(request)
            yield* storage.saveReply(yield* makeReply(request, completedAt + id - 1))
          }
          // completed before the Snowflake epoch, so its reply id is negative
          const preEpoch = yield* makeRequest({ payload: { id: 0 } })
          yield* storage.saveRequest(preEpoch)
          yield* storage.saveReply(yield* makeReply(preEpoch, Snowflake.constEpochMillis - 1))
          const makeRunning = makeRequest({
            rpc: PrimaryKeyTest,
            payload: PrimaryKeyTest.payloadSchema.make({ id: 7 })
          })
          // still running, so never eligible
          yield* storage.saveRequest(yield* makeRunning)
          const deleteProcessed = (completedBefore: number) =>
            storage.deleteProcessed({ entityType: "test", completedBefore, limit: 2 })
          // MessageRetention's cutoffs for an infinite, huge, sub-millisecond,
          // negative huge and negative infinite retention
          expect(yield* deleteProcessed(-Infinity)).toEqual(0)
          expect(yield* deleteProcessed(-Number.MAX_VALUE)).toEqual(0)
          expect(yield* deleteProcessed(Snowflake.constEpochMillis)).toEqual(1)
          expect(yield* deleteProcessed(completedAt + 0.5)).toEqual(1)
          expect(yield* deleteProcessed(Number.MAX_VALUE)).toEqual(2)
          expect(yield* deleteProcessed(Infinity)).toEqual(2)
          expect(yield* deleteProcessed(Infinity)).toEqual(1)
          const running = yield* storage.saveRequest(yield* makeRunning)
          expect(running._tag).toEqual("Duplicate")
        }).pipe(Effect.ensuring(Effect.orDie(truncate))))

      it.effect("processedRequests lists completed requests by type/tag in reply-id order with cursor pagination", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const cutoff = Date.UTC(2026, 0, 1)
          const save = Effect.fnUntraced(function*(
            id: number,
            completedAt: number | undefined,
            options?: {
              readonly rpc?: Rpc.AnyWithProps
              readonly entityType?: string
              readonly entityId?: string
            }
          ) {
            const req = yield* makeRequest({
              ...options,
              rpc: options?.rpc ?? PrimaryKeyTest,
              payload: options?.rpc ? { id } : PrimaryKeyTest.payloadSchema.make({ id })
            })
            yield* storage.saveRequest(req)
            if (completedAt !== undefined) {
              yield* storage.saveReply(yield* makeReply(req, completedAt))
            }
            return req
          })

          yield* save(1, cutoff - 30, { entityId: "e1" })
          yield* save(2, cutoff - 10, { entityId: "e2" })
          yield* save(3, cutoff - 20, { entityId: "e3" })
          yield* save(4, cutoff + 10, { entityId: "e4" })
          yield* save(5, undefined, { entityId: "e5" })
          yield* save(6, cutoff - 26, { entityId: "e6", rpc: GetUserRpc })
          yield* save(7, cutoff - 25, { entityId: "e7", entityType: "Test" })

          const page1 = yield* storage.processedRequests({
            entityType: "test",
            tag: PrimaryKeyTest._tag,
            completedBefore: cutoff,
            limit: 2
          })
          expect(page1.map((row) => row.request.address.entityId)).toEqual(["e1", "e3"])

          const page2 = yield* storage.processedRequests({
            entityType: "test",
            tag: PrimaryKeyTest._tag,
            completedBefore: cutoff,
            afterReplyId: Snowflake.Snowflake(page1[1].reply.id),
            limit: 2
          })
          expect(page2.map((row) => row.request.address.entityId)).toEqual(["e2"])

          expect(
            yield* storage.processedRequests({
              entityType: "test",
              completedBefore: -Infinity,
              limit: 10
            })
          ).toEqual([])
          expect(
            yield* storage.processedRequests({
              entityType: "test",
              completedBefore: Number.NaN,
              limit: 10
            })
          ).toEqual([])
          expect(
            yield* storage.processedRequests({
              entityType: "test",
              tag: PrimaryKeyTest._tag,
              completedBefore: cutoff - 20 + 0.5,
              limit: Infinity
            })
          ).toHaveLength(2)
        }).pipe(Effect.ensuring(Effect.orDie(truncate))))

      it.effect("deleteProcessedAddress deletes late Interrupt envelopes on settled requests and skips claimed or partially-replied extras", () =>
        Effect.gen(function*() {
          yield* truncate
          const storage = yield* MessageStorage.MessageStorage
          const cutoff = Date.UTC(2026, 0, 1)
          const oldReq = (
            id: number,
            entityType: string,
            entityId: string,
            createdAt: number,
            rpc: Rpc.AnyWithProps = PrimaryKeyTest
          ) =>
            makeRequest({
              rpc,
              payload: rpc === PrimaryKeyTest
                ? PrimaryKeyTest.payloadSchema.make({ id })
                : StreamRpc.payloadSchema.make({ id }),
              entityType,
              entityId
            }).pipe(
              Effect.map((req) =>
                new Message.OutgoingRequest({
                  ...req,
                  envelope: Envelope.makeRequest<any>({
                    ...req.envelope,
                    requestId: Snowflake.make({
                      timestamp: createdAt,
                      machineId: Snowflake.machineId(req.envelope.requestId),
                      sequence: id
                    })
                  })
                })
              )
            )

          const req = yield* oldReq(1, "Workflow/IntTest", "exec-int", cutoff - 100)
          const claimedClock = yield* oldReq(2, "Workflow/-/DurableClock", "exec-int", cutoff - 90)
          const partialExtra = yield* oldReq(3, "Workflow/-/DurableClock", "exec-int-2", cutoff - 90, StreamRpc)
          const reply = yield* makeReply(req, cutoff - 60)

          yield* storage.saveRequest(req)
          yield* storage.saveRequest(claimedClock)
          yield* storage.saveRequest(partialExtra)
          yield* storage.saveReply(reply)

          // Save a late Interrupt envelope AFTER WithExit (stays processed = FALSE in SQL forever)
          yield* storage.saveEnvelope(Message.OutgoingEnvelope.interrupt({
            id: Snowflake.make({
              timestamp: cutoff - 50,
              machineId: Snowflake.machineId(req.envelope.requestId),
              sequence: 9
            }),
            requestId: req.envelope.requestId,
            address: req.envelope.address
          }))

          // Claim claimedClock (sets last_read != null) and save a partial Chunk reply on partialExtra
          yield* storage.unprocessedMessages([claimedClock.envelope.address.shardId], {
            addresses: [claimedClock.envelope.address]
          })
          yield* storage.saveReply(yield* makeChunkReply(partialExtra, 0))

          // Claimed extra request must block deletion
          expect(
            yield* storage.deleteProcessedAddress({
              address: req.envelope.address,
              completedBefore: cutoff,
              extraRequestIds: [claimedClock.envelope.requestId]
            })
          ).toBe(false)

          // Unprocessed extra request with partial Chunk reply must block deletion
          expect(
            yield* storage.deleteProcessedAddress({
              address: req.envelope.address,
              completedBefore: cutoff,
              extraRequestIds: [partialExtra.envelope.requestId]
            })
          ).toBe(false)

          // Without blocked extras, the settled request + its late unprocessed Interrupt envelope delete cleanly
          expect(
            yield* storage.deleteProcessedAddress({
              address: req.envelope.address,
              completedBefore: cutoff,
              expectedReplies: [{ requestId: req.envelope.requestId, replyId: reply.reply.id }]
            })
          ).toBe(true)
          expect(yield* storage.repliesForUnfiltered([req.envelope.requestId])).toEqual([])
        }).pipe(Effect.ensuring(Effect.orDie(truncate))))

      it.effect("deleteProcessedAddress atomically deletes a processed address and companion requests", () =>
        Effect.gen(function*() {
          yield* truncate
          const sql = yield* SqlClient.SqlClient
          const storage = yield* MessageStorage.MessageStorage
          const cutoff = Date.UTC(2026, 0, 1)
          const oldReq = (id: number, entityType: string, entityId: string, createdAt: number) =>
            makeRequest({
              rpc: PrimaryKeyTest,
              payload: PrimaryKeyTest.payloadSchema.make({ id }),
              entityType,
              entityId
            }).pipe(
              Effect.map((req) =>
                new Message.OutgoingRequest({
                  ...req,
                  envelope: Envelope.makeRequest<any>({
                    ...req.envelope,
                    requestId: Snowflake.make({
                      timestamp: createdAt,
                      machineId: Snowflake.machineId(req.envelope.requestId),
                      sequence: id
                    })
                  })
                })
              )
            )

          const req1 = yield* oldReq(1, "Workflow/Order", "exec-1", cutoff - 100)
          const req2 = yield* oldReq(2, "Workflow/Order", "exec-1", cutoff - 90)
          const clockReq = yield* oldReq(3, "Workflow/-/DurableClock", "exec-1", cutoff - 80)
          const otherReq = yield* oldReq(4, "Workflow/Order", "exec-2", cutoff - 100)
          const reply1 = yield* makeReply(req1, cutoff - 50)
          const reply2 = yield* makeReply(req2, cutoff - 40)
          const otherReply = yield* makeReply(otherReq, cutoff - 45)

          yield* storage.saveRequest(req1)
          yield* storage.saveRequest(req2)
          yield* storage.saveRequest(clockReq)
          yield* storage.saveRequest(otherReq)
          yield* storage.saveReply(reply1)
          yield* storage.saveReply(otherReply)

          // Unprocessed req2 on the same address prevents deletion
          expect(
            yield* storage.deleteProcessedAddress({
              address: req1.envelope.address,
              completedBefore: cutoff,
              extraRequestIds: [clockReq.envelope.requestId]
            })
          ).toBe(false)

          yield* storage.saveReply(reply2)

          // Stale expectedReplies prevents deletion
          expect(
            yield* storage.deleteProcessedAddress({
              address: req1.envelope.address,
              completedBefore: cutoff,
              expectedReplies: [{
                requestId: req1.envelope.requestId,
                replyId: reply2.reply.id
              }],
              extraRequestIds: [clockReq.envelope.requestId]
            })
          ).toBe(false)

          // Valid expectedReplies + unclaimed future clockReq deletes exec-1 + clockReq and leaves exec-2 intact
          expect(
            yield* storage.deleteProcessedAddress({
              address: req1.envelope.address,
              completedBefore: cutoff,
              expectedReplies: [{
                requestId: req1.envelope.requestId,
                replyId: reply1.reply.id
              }],
              extraRequestIds: [clockReq.envelope.requestId]
            })
          ).toBe(true)

          const remaining = yield* sql<{ entity_id: string }>`
            SELECT entity_id FROM cluster_messages
          `
          expect(remaining.map((r) => r.entity_id)).toEqual(["exec-2"])
          expect(yield* storage.repliesForUnfiltered([req1.envelope.requestId, req2.envelope.requestId])).toEqual([])
          expect(yield* storage.repliesForUnfiltered([otherReq.envelope.requestId])).toHaveLength(1)
        }).pipe(Effect.ensuring(Effect.orDie(truncate))))

      it.effect("saveRequest", () =>
        Effect.gen(function*() {
          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest({ payload: { id: 1 } })
          const result = yield* storage.saveRequest(request)
          expect(result._tag).toEqual("Success")

          for (let i = 2; i <= 5; i++) {
            yield* storage.saveRequest(yield* makeRequest({ payload: { id: i } }))
          }

          yield* storage.saveReply(yield* makeReply(request))

          let messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          expect(messages).toHaveLength(4)
          expect(messages.map((m: any) => m.envelope.payload.id)).toEqual([2, 3, 4, 5])

          for (let i = 6; i <= 10; i++) {
            yield* storage.saveRequest(yield* makeRequest({ payload: { id: i } }))
          }
          messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          expect(messages).toHaveLength(5)
          expect(messages.map((m: any) => m.envelope.payload.id)).toEqual([6, 7, 8, 9, 10])
        }))

      it.effect("saveReply + saveRequest duplicate", () =>
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest({
            rpc: StreamRpc,
            payload: StreamRpc.payloadSchema.make({ id: 123 })
          })
          let result = yield* storage.saveRequest(request)
          expect(result._tag).toEqual("Success")

          let chunk = yield* makeChunkReply(request, 0)
          yield* storage.saveReply(chunk)
          const ackChunk = yield* makeAckChunk(request, chunk)
          yield* storage.saveEnvelope(ackChunk)

          chunk = yield* makeChunkReply(request, 1)
          yield* storage.saveReply(chunk)

          result = yield* storage.saveRequest(
            yield* makeRequest({
              rpc: StreamRpc,
              payload: StreamRpc.payloadSchema.make({ id: 123 })
            })
          )
          assert(result._tag === "Duplicate" && Option.isSome(result.lastReceivedReply))
          expect(result.lastReceivedReply.value._tag).toEqual("Chunk")

          // get the un-acked chunk
          const replies = yield* storage.repliesFor([request])
          expect(replies).toHaveLength(1)

          yield* storage.saveReply(yield* makeReply(request))

          result = yield* storage.saveRequest(
            yield* makeRequest({
              rpc: StreamRpc,
              payload: StreamRpc.payloadSchema.make({ id: 123 })
            })
          )
          assert(result._tag === "Duplicate" && Option.isSome(result.lastReceivedReply))
          expect(result.lastReceivedReply.value._tag).toEqual("WithExit")

          // duplicate WithExit
          const fiber = yield* storage.saveReply(yield* makeReply(request)).pipe(Effect.forkChild)
          yield* TestClock.adjust(1)
          while (!fiber.pollUnsafe()) {
            yield* sql`SELECT 1`
            yield* TestClock.adjust(1000)
          }
          const error = yield* Effect.flip(Fiber.join(fiber))
          expect(error._tag).toEqual("PersistenceError")
        }))

      it.effect("detects duplicates", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          yield* storage.saveRequest(
            yield* makeRequest({
              rpc: PrimaryKeyTest,
              payload: PrimaryKeyTest.payloadSchema.make({ id: 123 })
            })
          )
          const result = yield* storage.saveRequest(
            yield* makeRequest({
              rpc: PrimaryKeyTest,
              payload: PrimaryKeyTest.payloadSchema.make({ id: 123 })
            })
          )
          expect(result._tag).toEqual("Duplicate")
        }))

      it.effect("hashes primary keys longer than the message_id column", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const longId = "long-key-".repeat(50)
          const request = yield* makeRequest({
            rpc: LongKeyRpc,
            payload: LongKeyRpc.payloadSchema.make({ id: longId })
          })
          const result = yield* storage.saveRequest(request)
          expect(result._tag).toEqual("Success")

          const duplicate = yield* storage.saveRequest(
            yield* makeRequest({
              rpc: LongKeyRpc,
              payload: LongKeyRpc.payloadSchema.make({ id: longId })
            })
          )
          expect(duplicate._tag).toEqual("Duplicate")

          const requestId = yield* storage.requestIdForPrimaryKey({
            address: request.envelope.address,
            tag: request.envelope.tag,
            id: longId
          })
          expect(requestId).toEqual(Option.some(request.envelope.requestId))

          const sql = yield* SqlClient.SqlClient
          const rows = yield* sql<{ message_id: string }>`SELECT message_id FROM cluster_messages`
          expect(rows).toHaveLength(1)
          expect(rows[0].message_id).toMatch(/^[0-9a-f]{64}$/)
        }))

      it.effect("keeps primary keys within the column width as plaintext", () =>
        Effect.gen(function*() {
          yield* truncate

          const sql = yield* SqlClient.SqlClient
          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest({
            rpc: PrimaryKeyTest,
            payload: PrimaryKeyTest.payloadSchema.make({ id: 456 })
          })
          yield* storage.saveRequest(request)

          // rows written by previous versions store the plaintext composed
          // key, so short keys must stay byte-identical to keep deduplicating
          const plaintext = Envelope.primaryKey(request.envelope)!
          const rows = yield* sql<{ message_id: string }>`SELECT message_id FROM cluster_messages`
          expect(rows).toHaveLength(1)
          expect(rows[0].message_id).toEqual(plaintext)

          const result = yield* storage.saveRequest(
            yield* makeRequest({
              rpc: PrimaryKeyTest,
              payload: PrimaryKeyTest.payloadSchema.make({ id: 456 })
            })
          )
          assert(result._tag === "Duplicate")
          expect(result.originalId).toEqual(request.envelope.requestId)

          const requestId = yield* storage.requestIdForPrimaryKey({
            address: request.envelope.address,
            tag: request.envelope.tag,
            id: "456"
          })
          expect(requestId).toEqual(Option.some(request.envelope.requestId))
        }))

      if (label === "sqlite") {
        // sqlite's TEXT message_id column stored over-long plaintext keys
        // before hashing, so the legacy fallback must also cover keys longer
        // than the 255-character limit of the width-enforcing dialects
        it.effect("detects duplicates for legacy long-key plaintext rows", () =>
          Effect.gen(function*() {
            yield* truncate

            const sql = yield* SqlClient.SqlClient
            const storage = yield* MessageStorage.MessageStorage
            const longId = "legacy-long-key-".repeat(30)
            const request = yield* makeRequest({
              rpc: LongKeyRpc,
              payload: LongKeyRpc.payloadSchema.make({ id: longId })
            })
            yield* storage.saveRequest(request)

            // simulate a row written before message_id values were hashed
            const plaintext = Envelope.primaryKey(request.envelope)!
            expect(plaintext.length).toBeGreaterThan(255)
            yield* sql`UPDATE cluster_messages SET message_id = ${plaintext} WHERE id = ${
              String(request.envelope.requestId)
            }`

            const result = yield* storage.saveRequest(
              yield* makeRequest({
                rpc: LongKeyRpc,
                payload: LongKeyRpc.payloadSchema.make({ id: longId })
              })
            )
            assert(result._tag === "Duplicate")
            expect(result.originalId).toEqual(request.envelope.requestId)

            const requestId = yield* storage.requestIdForPrimaryKey({
              address: request.envelope.address,
              tag: request.envelope.tag,
              id: longId
            })
            expect(requestId).toEqual(Option.some(request.envelope.requestId))
          }))
      }

      it.effect("unprocessedMessages", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          let messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          expect(messages).toHaveLength(1)
          messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          expect(messages).toHaveLength(0)
          yield* storage.saveRequest(yield* makeRequest())
          messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          expect(messages).toHaveLength(1)
        }))

      it.effect("unprocessedMessages honors the limit and claims only returned rows", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const shardId = ShardId.make("default", 1)
          for (let i = 1; i <= 5; i++) {
            yield* storage.saveRequest(yield* makeRequest({ payload: { id: i }, entityId: String(i) }))
          }
          const limited = yield* storage.unprocessedMessages([shardId], { limit: 3 })
          expect(limited).toHaveLength(3)
          expect(limited.map((m: any) => m.envelope.payload.id)).toEqual([1, 2, 3])

          // rows beyond the limit were not claimed and are returned by the
          // next read
          const rest = yield* storage.unprocessedMessages([shardId])
          expect(rest.map((m: any) => m.envelope.payload.id)).toEqual([4, 5])
        }))

      it.effect("unprocessedMessages filters by address", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const shardId = ShardId.make("default", 1)
          const address = (entityId: string) =>
            EntityAddress.make({
              shardId,
              entityType: EntityType.make("test"),
              entityId: EntityId.make(entityId)
            })
          for (let i = 1; i <= 4; i++) {
            yield* storage.saveRequest(yield* makeRequest({ payload: { id: i }, entityId: String(i) }))
          }
          const filtered = yield* storage.unprocessedMessages([shardId], {
            addresses: [address("2"), address("4")]
          })
          expect(filtered.map((m: any) => m.envelope.payload.id)).toEqual([2, 4])

          // the filtered read must not claim the other addresses
          const rest = yield* storage.unprocessedMessages([shardId])
          expect(rest.map((m: any) => m.envelope.payload.id)).toEqual([1, 3])
        }))

      it.effect("unprocessedMessages filters addresses by shard", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const shardOne = ShardId.make("default", 1)
          const shardTwo = ShardId.make("default", 2)
          yield* storage.saveRequest(yield* makeRequest({ payload: { id: 1 }, shardId: shardOne }))
          yield* storage.saveRequest(yield* makeRequest({ payload: { id: 2 }, shardId: shardTwo }))

          const messages = yield* storage.unprocessedMessages([shardOne, shardTwo], {
            addresses: [EntityAddress.make({
              shardId: shardOne,
              entityType: EntityType.make("test"),
              entityId: EntityId.make("1")
            })]
          })
          expect(messages.map((message: any) => message.envelope.payload.id)).toEqual([1])

          const rest = yield* storage.unprocessedMessages([shardOne, shardTwo])
          expect(rest.map((message: any) => message.envelope.payload.id)).toEqual([2])
        }))

      it.effect("encoded unprocessedMessages fails closed for empty addresses", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          const encoded = yield* SqlMessageStorage.makeEncoded().pipe(Effect.provide(NodeCrypto.layerDigest))
          const shardId = request.envelope.address.shardId.toString()
          const messages = yield* encoded.unprocessedMessages([shardId], Date.now(), { addresses: [] })
          expect(messages).toHaveLength(0)

          const unfiltered = yield* encoded.unprocessedMessages([shardId], Date.now())
          expect(unfiltered).toHaveLength(1)
        }))

      it.effect("encoded resetAddresses fails closed for an empty address list", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          const encoded = yield* SqlMessageStorage.makeEncoded().pipe(Effect.provide(NodeCrypto.layerDigest))
          const shardId = request.envelope.address.shardId.toString()
          const claimed = yield* encoded.unprocessedMessages([shardId], Date.now())
          expect(claimed).toHaveLength(1)

          yield* encoded.resetAddresses([])
          const messages = yield* encoded.unprocessedMessages([shardId], Date.now())
          expect(messages).toHaveLength(0)
        }))

      it.effect("resetAddresses releases claims in one batch", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const shardId = ShardId.make("default", 1)
          const address = (entityId: string) =>
            EntityAddress.make({
              shardId,
              entityType: EntityType.make("test"),
              entityId: EntityId.make(entityId)
            })
          for (let i = 1; i <= 4; i++) {
            yield* storage.saveRequest(yield* makeRequest({ payload: { id: i }, entityId: String(i) }))
          }
          yield* storage.unprocessedMessages([shardId], { limit: 3 })
          yield* storage.resetAddresses([address("1"), address("3")])

          const messages = yield* storage.unprocessedMessages([shardId])
          expect(messages.map((m: any) => m.envelope.payload.id)).toEqual([1, 3, 4])
        }))

      it.effect("unprocessedMessages excludes complete requests", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          yield* storage.saveReply(yield* makeReply(request))
          const messages = yield* storage.unprocessedMessages([request.envelope.address.shardId])
          expect(messages).toHaveLength(0)
        }))

      it.effect("repliesFor", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          let replies = yield* storage.repliesFor([request])
          expect(replies).toHaveLength(0)
          yield* storage.saveReply(yield* makeReply(request))
          replies = yield* storage.repliesFor([request])
          expect(replies).toHaveLength(1)
          expect(replies[0].requestId).toEqual(request.envelope.requestId)
        }))

      it.effect("registerReplyHandler", () =>
        Effect.gen(function*() {
          const storage = yield* MessageStorage.MessageStorage
          const latch = yield* Latch.make()
          const request = yield* makeRequest()
          yield* storage.saveRequest(request)
          const fiber = yield* storage.registerReplyHandler(
            new Message.OutgoingRequest({
              ...request,
              respond: () => latch.open
            })
          ).pipe(Effect.forkChild)
          yield* TestClock.adjust(1)
          yield* storage.saveReply(yield* makeReply(request))
          yield* latch.await
          yield* Fiber.await(fiber)
        }))

      it.effect("unprocessedMessagesById", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const request = yield* makeRequest({
            rpc: StreamRpc,
            payload: StreamRpc.payloadSchema.make({ id: 123 })
          })
          yield* storage.saveRequest(request)
          let messages = yield* storage.unprocessedMessagesById([request.envelope.requestId])
          expect(messages).toHaveLength(1)

          const chunk = yield* makeChunkReply(request)
          yield* storage.saveReply(chunk)
          const ack = yield* makeAckChunk(request, chunk)
          yield* storage.saveEnvelope(ack)

          const encoded = yield* SqlMessageStorage.makeEncoded().pipe(Effect.provide(NodeCrypto.layerDigest))
          const acknowledgements = yield* encoded.unprocessedMessagesById([ack.envelope.id], 0)
          expect(acknowledgements).toHaveLength(1)
          assert(acknowledgements[0].envelope._tag === "AckChunk")
          expect(acknowledgements[0].envelope.replyId).toEqual(String(chunk.reply.id))

          yield* storage.saveReply(yield* makeReply(request))
          messages = yield* storage.unprocessedMessagesById([request.envelope.requestId])
          expect(messages).toHaveLength(0)
        }))

      it.effect("requestsForAddress matches type, id and tag exactly and ignores the shard", () =>
        Effect.gen(function*() {
          yield* truncate

          const storage = yield* MessageStorage.MessageStorage
          const address = { entityType: "Workflow/Child", entityId: "Id" }
          const request = (id: string, options?: {
            readonly rpc?: Rpc.AnyWithProps
            readonly entityType?: string
            readonly entityId?: string
            readonly shardId?: ShardId.ShardId
          }) =>
            makeRequest({
              rpc: options?.rpc ?? LongKeyRpc,
              payload: options?.rpc ? { id } : LongKeyRpc.payloadSchema.make({ id }),
              entityType: options?.entityType ?? address.entityType,
              entityId: options?.entityId ?? address.entityId,
              shardId: options?.shardId
            })
          const longId = "long-key-".repeat(50)
          const unprocessed = yield* request(longId)
          const processed = yield* request("short-key")
          const otherShard = yield* request("other-shard", { shardId: ShardId.make("default", 2) })
          const others = [
            yield* request("other-tag", { rpc: Rpc.make("OtherTag", { payload: { id: Schema.String } }) }),
            // Collations may ignore case, accents or trailing spaces.
            yield* request("tag-case", { rpc: Rpc.make("longkeyrpc", { payload: { id: Schema.String } }) }),
            yield* request("tag-space", { rpc: Rpc.make("LongKeyRpc ", { payload: { id: Schema.String } }) }),
            yield* request("type-case", { entityType: "Workflow/child" }),
            yield* request("type-space", { entityType: "Workflow/Child " }),
            yield* request("id-case", { entityId: "id" }),
            yield* request("id-accent", { entityId: "Íd" }),
            yield* request("id-space", { entityId: "Id " })
          ]

          yield* storage.saveRequest(unprocessed)
          yield* storage.saveRequest(processed)
          yield* storage.saveReply(yield* makeReply(processed))
          yield* storage.saveRequest(otherShard)
          for (const other of others) yield* storage.saveRequest(other)

          const found = yield* storage.requestsForAddress({
            address: unprocessed.envelope.address,
            tag: LongKeyRpc._tag
          })
          expect(found.map((r) => (r.payload as { readonly id: string }).id).sort()).toEqual(
            [longId, "other-shard", "short-key"].sort()
          )
        }))
    })
  })

  it.effect("keeps held messages readable while entity layers build", () =>
    Effect.gen(function*() {
      const config = ShardingConfig.layer({
        entityRegistrationTimeout: 6000,
        entityTerminationTimeout: 0,
        entityMessagePollInterval: 100
      })
      const delayedEnv = TestEntityLayer.pipe(
        Layer.provide(Layer.effectDiscard(Effect.sleep(10_000))),
        Layer.provideMerge(Sharding.layer),
        Layer.provide(RunnerStorage.layerMemory),
        Layer.provide(RunnerHealth.layerNoop),
        Layer.provide(Runners.layerNoop),
        Layer.provide(config)
      )
      const storage = yield* MessageStorage.MessageStorage
      const request = yield* makeRequest()
      yield* storage.saveRequest(request)

      const fiber = yield* Effect.never.pipe(
        Effect.provide(delayedEnv),
        Effect.scoped,
        Effect.forkChild({ startImmediately: true })
      )

      yield* TestClock.adjust(7500)
      expect(yield* storage.repliesFor([request])).toHaveLength(0)

      yield* TestClock.adjust(2500)
      yield* TestClock.adjust(100)
      expect(yield* storage.repliesFor([request])).toHaveLength(1)
      yield* Fiber.interrupt(fiber)
    }).pipe(Effect.provide(StorageLayer.pipe(
      Layer.provideMerge(SqliteLayer)
    ))), { timeout: 15_000 })

  it.effect(
    "ClusterWorkflowEngine.pruneCompleted removes settled workflow and clock rows from SQLite while keeping suspended ones",
    () =>
      Effect.gen(function*() {
        const WaitSignal = DurableDeferred.make("SqliteRetentionSignal", { success: Schema.String })
        const Order = Workflow.make("SqliteRetainedOrder", {
          payload: { id: Schema.String, wait: Schema.Boolean },
          success: Schema.String,
          idempotencyKey: ({ id }) => id
        })

        let steps = 0
        const engineLayer = Order.toLayer((payload) =>
          Effect.gen(function*() {
            const n = yield* Activity.make({
              name: "work",
              success: Schema.Number,
              execute: Effect.sync(() => ++steps)
            })
            if (payload.wait) {
              return yield* DurableDeferred.await(WaitSignal)
            }
            yield* DurableClock.sleep({ name: "pause", duration: "2 minutes" })
            return `ok:${n}`
          })
        ).pipe(
          Layer.provideMerge(ClusterWorkflowEngine.layer),
          Layer.provideMerge(
            Sharding.layer.pipe(
              Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
              Layer.provide(ShardingConfig.layer({
                entityMailboxCapacity: 10,
                entityTerminationTimeout: 0,
                entityMessagePollInterval: 100,
                sendRetryInterval: 50
              }))
            )
          ),
          Layer.provideMerge(StorageLayer),
          Layer.provideMerge(SqliteLayer)
        )

        yield* Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          const sharding = yield* Sharding.Sharding
          const pollOrderUntil = Effect.fnUntraced(function*(executionId: string, tag: "Suspended" | "Complete") {
            let result = yield* Order.poll(executionId)
            for (let i = 0; i < 2000 && !(Option.isSome(result) && result.value._tag === tag); i++) {
              yield* Effect.yieldNow
              yield* TestClock.adjust(1)
              yield* sharding.pollStorage
              if (i % 25 === 24) {
                yield* TestClock.withLive(Effect.sleep("1 millis"))
              }
              result = yield* Order.poll(executionId)
            }
            expect(Option.getOrUndefined(result)?._tag).toEqual(tag)
            return Option.getOrThrow(result)
          })
          yield* TestClock.adjust(1)

          const suspendedId = yield* Order.execute({ id: "suspended", wait: true }, { discard: true })
          yield* pollOrderUntil(suspendedId, "Suspended")
          const doneFiber = yield* Order.execute({ id: "done", wait: false }).pipe(Effect.forkChild)
          const doneId = yield* Order.executionId({ id: "done", wait: false })
          yield* pollOrderUntil(doneId, "Suspended")
          const beforeClockRows = yield* sql<{ entity_type: string }>`
          SELECT entity_type FROM cluster_messages WHERE entity_id = ${doneId} AND entity_type = 'Workflow/-/DurableClock'
        `
          expect(beforeClockRows).toHaveLength(1)
          yield* TestClock.adjust("2 minutes")
          yield* pollOrderUntil(doneId, "Complete")
          expect(yield* Fiber.join(doneFiber)).toEqual("ok:2")

          yield* TestClock.adjust("5 minutes")
          const now = yield* Clock.currentTimeMillis
          const pruned = yield* ClusterWorkflowEngine.pruneCompleted({
            workflow: Order,
            completedBefore: now - Duration.toMillis("1 minute")
          })
          expect(pruned).toEqual(1)

          expect(Option.isNone(yield* Order.poll(doneId))).toBe(true)
          expect(Option.getOrUndefined(yield* Order.poll(suspendedId))?._tag).toEqual("Suspended")

          const remainingDoneRows = yield* sql<{ entity_type: string }>`
          SELECT entity_type FROM cluster_messages WHERE entity_id = ${doneId}
        `
          expect(remainingDoneRows).toEqual([])

          // Also verify WorkflowEngine.interruptUnsafe leaves no unprunable late Interrupt row in SQLite
          const engine = yield* WorkflowEngine.WorkflowEngine
          yield* engine.interruptUnsafe(Order, suspendedId)
          yield* pollOrderUntil(suspendedId, "Complete")

          yield* TestClock.adjust("5 minutes")
          const now2 = yield* Clock.currentTimeMillis
          expect(
            yield* ClusterWorkflowEngine.pruneCompleted({
              workflow: Order,
              completedBefore: now2 - Duration.toMillis("1 minute")
            })
          ).toEqual(1)
          const remainingInterruptedRows = yield* sql<{ entity_type: string }>`
          SELECT entity_type FROM cluster_messages WHERE entity_id = ${suspendedId}
        `
          expect(remainingInterruptedRows).toEqual([])
        }).pipe(Effect.provide(engineLayer))
      }),
    { timeout: 15_000 }
  )
})

const SqliteLayer = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const dir = yield* fs.makeTempDirectoryScoped()
  return SqliteClient.layer({
    filename: dir + "/test.db"
  })
}).pipe(Layer.unwrap, Layer.provide(NodeFileSystem.layer))

const NumberSqliteLayer = Layer.effect(
  SqlClient.SqlClient,
  Effect.gen(function*() {
    const sqlite = yield* SqliteClient.make({ filename: ":memory:" })
    const connection = yield* sqlite.reserve
    // Model drivers such as Durable Objects that return INTEGERs as numbers, even with SafeIntegers.
    const roundRows = (rows: ReadonlyArray<Record<string, unknown>>) =>
      rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, typeof value === "bigint" ? Number(value) : value])
        )
      )
    return yield* SqlClient.make({
      driver: "sqlite-number",
      compiler: Statement.makeCompilerSqlite(),
      spanAttributes: [],
      acquirer: Effect.succeed({
        ...connection,
        execute: (...args) => connection.execute(...args).pipe(Effect.map(roundRows)),
        executeUnprepared: (...args) => connection.executeUnprepared(...args).pipe(Effect.map(roundRows))
      })
    })
  })
).pipe(Layer.provide(Reactivity.layer))
