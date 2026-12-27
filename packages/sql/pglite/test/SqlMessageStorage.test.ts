import { NodeCrypto } from "@effect/platform-node"
import { PgliteClient } from "@effect/sql-pglite"
import { assert, describe, expect, it } from "@effect/vitest"
import { Context, Effect, Exit, Layer, Option, Schema } from "effect"
import {
  EntityAddress,
  EntityId,
  EntityType,
  Envelope,
  Message,
  MessageStorage,
  Reply,
  ShardId,
  ShardingConfig,
  Snowflake,
  SqlMessageStorage
} from "effect/cluster"
import { Headers } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { Rpc, RpcSchema } from "effect/rpc"
import { SqlClient } from "effect/sql"

class StreamRpc extends Rpc.make("StreamTest", {
  success: RpcSchema.Stream(Schema.Void, Schema.Never),
  payload: { id: Schema.Number },
  primaryKey: (value) => value.id.toString()
}) {}

const makeStorageLayer = <E>(clientLayer: Layer.Layer<SqlClient.SqlClient, E>) =>
  SqlMessageStorage.layer.pipe(
    Layer.provideMerge(Snowflake.layerGenerator),
    Layer.provideMerge(clientLayer),
    Layer.provide([ShardingConfig.layerDefaults, NodeCrypto.layerDigest])
  )

const makeRequest = Effect.fnUntraced(function*(options?: {
  readonly id?: number
  readonly entityId?: string
}) {
  const snowflake = yield* Snowflake.Generator
  return new Message.OutgoingRequest({
    envelope: Envelope.makeRequest<any>({
      requestId: snowflake.nextUnsafe(),
      address: EntityAddress.make({
        shardId: ShardId.make("default", 1),
        entityType: EntityType.make("test"),
        entityId: EntityId.make(options?.entityId ?? "1")
      }),
      tag: StreamRpc._tag,
      payload: StreamRpc.payloadSchema.make({ id: options?.id ?? 1 }),
      traceId: "noop",
      spanId: "noop",
      sampled: false,
      headers: Headers.empty
    }),
    annotations: StreamRpc.annotations,
    context: Context.empty() as any,
    rpc: StreamRpc,
    lastReceivedReply: Option.none(),
    respond: () => Effect.void
  })
})

const makeExitReply = Effect.fnUntraced(function*(request: Message.OutgoingRequest<any>) {
  const snowflake = yield* Snowflake.Generator
  return new Reply.ReplyWithContext({
    reply: new Reply.WithExit({
      id: snowflake.nextUnsafe(),
      requestId: request.envelope.requestId,
      exit: Exit.void as any
    }),
    context: request.context,
    rpc: request.rpc
  })
})

const makeChunkReply = Effect.fnUntraced(function*(request: Message.OutgoingRequest<any>, sequence = 0) {
  const snowflake = yield* Snowflake.Generator
  return new Reply.ReplyWithContext({
    reply: new Reply.Chunk({
      id: snowflake.nextUnsafe(),
      requestId: request.envelope.requestId,
      sequence,
      values: [undefined]
    }),
    context: request.context,
    rpc: request.rpc
  })
})

const makeAckChunk = Effect.fnUntraced(function*(
  request: Message.OutgoingRequest<any>,
  chunk: Reply.ReplyWithContext<any>
) {
  const snowflake = yield* Snowflake.Generator
  return new Message.OutgoingEnvelope({
    envelope: new Envelope.AckChunk({
      id: snowflake.nextUnsafe(),
      address: request.envelope.address,
      requestId: chunk.reply.requestId,
      replyId: chunk.reply.id
    }),
    rpc: request.rpc
  })
})

const truncate = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM cluster_replies`
  yield* sql`DELETE FROM cluster_messages`
})

describe("SqlMessageStorage (PostgreSQL)", { concurrent: false }, () => {
  it.layer(makeStorageLayer(PgliteClient.layer()), { timeout: 30_000 })((it) => {
    it.effect("saveReply updates messages and inserts replies atomically for Chunk and WithExit", () =>
      Effect.gen(function*() {
        yield* truncate
        const sql = yield* SqlClient.SqlClient
        const storage = yield* MessageStorage.MessageStorage
        const snowflake = yield* Snowflake.Generator

        const request = yield* makeRequest({ id: 1 })
        yield* storage.saveRequest(request)

        const chunk0 = yield* makeChunkReply(request, 0)
        yield* storage.saveReply(chunk0)

        const afterChunk = yield* sql<{ processed: boolean; last_reply_id: string | bigint | null }>`
          SELECT processed, last_reply_id FROM cluster_messages WHERE id = ${String(request.envelope.requestId)}
        `.pipe(Effect.provideService(SqlClient.SafeIntegers, true))
        expect(afterChunk).toHaveLength(1)
        expect(afterChunk[0].processed).toBe(false)
        expect(String(afterChunk[0].last_reply_id)).toEqual(String(chunk0.reply.id))

        yield* storage.saveEnvelope(yield* makeAckChunk(request, chunk0))
        yield* storage.saveEnvelope(
          Message.OutgoingEnvelope.interrupt({
            id: snowflake.nextUnsafe(),
            requestId: request.envelope.requestId,
            address: request.envelope.address
          })
        )

        const exitReply = yield* makeExitReply(request)
        yield* storage.saveReply(exitReply)

        // All rows in the request family (Request, AckChunk, Interrupt) are marked processed and stamped.
        const family = yield* sql<{ kind: number; processed: boolean; last_reply_id: string | bigint | null }>`
          SELECT kind, processed, last_reply_id FROM cluster_messages
          WHERE request_id = ${String(request.envelope.requestId)}
          ORDER BY kind ASC
        `.pipe(Effect.provideService(SqlClient.SafeIntegers, true))
        expect(family.map((r) => Number(r.kind))).toEqual([0, 1, 2])
        for (const row of family) {
          expect(row.processed).toBe(true)
          expect(String(row.last_reply_id)).toEqual(String(exitReply.reply.id))
        }

        const replies = yield* storage.repliesFor([request])
        expect(replies.map((r) => r.id)).toEqual([exitReply.reply.id])
      }))

    it.effect("saveReply rejects duplicate WithExit and duplicate Chunk sequence without updating messages", () =>
      Effect.gen(function*() {
        yield* truncate
        const sql = yield* SqlClient.SqlClient
        const storage = yield* MessageStorage.MessageStorage

        const request = yield* makeRequest({ id: 2 })
        yield* storage.saveRequest(request)

        const chunk0 = yield* makeChunkReply(request, 0)
        yield* storage.saveReply(chunk0)

        const dupChunk0 = yield* makeChunkReply(request, 0)
        const dupChunkErr = yield* Effect.flip(storage.saveReply(dupChunk0))
        expect(dupChunkErr._tag).toEqual("PersistenceError")

        // The rolled-back duplicate chunk must not overwrite last_reply_id.
        const afterDupChunk = yield* sql<{ last_reply_id: string | bigint | null }>`
          SELECT last_reply_id FROM cluster_messages WHERE id = ${String(request.envelope.requestId)}
        `.pipe(Effect.provideService(SqlClient.SafeIntegers, true))
        expect(String(afterDupChunk[0].last_reply_id)).toEqual(String(chunk0.reply.id))

        const exitReply = yield* makeExitReply(request)
        yield* storage.saveReply(exitReply)

        const dupExit = yield* makeExitReply(request)
        const dupExitErr = yield* Effect.flip(storage.saveReply(dupExit))
        expect(dupExitErr._tag).toEqual("PersistenceError")

        // The rolled-back duplicate exit must not overwrite last_reply_id.
        const afterDupExit = yield* sql<{ last_reply_id: string | bigint | null }>`
          SELECT last_reply_id FROM cluster_messages WHERE id = ${String(request.envelope.requestId)}
        `.pipe(Effect.provideService(SqlClient.SafeIntegers, true))
        expect(String(afterDupExit[0].last_reply_id)).toEqual(String(exitReply.reply.id))
      }))

    it.effect("saveReply ignores deleted requests without storing orphan replies", () =>
      Effect.gen(function*() {
        yield* truncate
        const storage = yield* MessageStorage.MessageStorage
        const request = yield* makeRequest({ id: 3 })
        // Request was never saved (or already deleted by deleteProcessed).
        yield* storage.saveReply(yield* makeChunkReply(request, 0))
        yield* storage.saveReply(yield* makeExitReply(request))
        expect(yield* storage.repliesForUnfiltered([request.envelope.requestId])).toEqual([])
      }))
  })

  it.live("saveReply issues a single SQL statement without BEGIN/COMMIT on PostgreSQL", () =>
    Effect.gen(function*() {
      const statements: Array<string> = []
      const countingLayer = Layer.effect(
        SqlClient.SqlClient,
        Effect.gen(function*() {
          const client = yield* PgliteClient.make({})
          const connection = yield* client.reserve
          return yield* SqlClient.make({
            driver: "pg",
            compiler: PgliteClient.makeCompiler(),
            spanAttributes: [],
            acquirer: Effect.succeed({
              ...connection,
              execute: (sql, params, transformRows) => {
                statements.push(sql)
                return connection.execute(sql, params, transformRows)
              },
              executeUnprepared: (sql, params, transformRows) => {
                statements.push(sql)
                return connection.executeUnprepared(sql, params, transformRows)
              },
              executeRaw: (sql, params) => {
                statements.push(sql)
                return connection.executeRaw(sql, params)
              }
            })
          })
        })
      ).pipe(Layer.provide(Reactivity.layer))

      yield* Effect.gen(function*() {
        const storage = yield* MessageStorage.MessageStorage
        const request = yield* makeRequest({ id: 4 })
        yield* storage.saveRequest(request)

        statements.length = 0
        const chunk0 = yield* makeChunkReply(request, 0)
        yield* storage.saveReply(chunk0)
        assert.strictEqual(
          statements.length,
          1,
          `Expected 1 SQL statement for Chunk saveReply, got: ${statements.join(" | ")}`
        )

        statements.length = 0
        const exitReply = yield* makeExitReply(request)
        yield* storage.saveReply(exitReply)
        assert.strictEqual(
          statements.length,
          1,
          `Expected 1 SQL statement for WithExit saveReply, got: ${statements.join(" | ")}`
        )
      }).pipe(Effect.provide(makeStorageLayer(countingLayer)))
    }), { timeout: 30_000 })
})
