import { assert, describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Exit, Fiber } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { vi } from "vitest"

interface FakePoolConnection {
  readonly threadId: number
  readonly queries: Array<string>
  destroyed: boolean
  released: boolean
  query(options: { readonly sql: string }, cb: (cause: unknown, results: unknown) => void): void
  execute(options: { readonly sql: string }, cb: (cause: unknown, results: unknown) => void): void
  destroy(): void
  release(): void
}

const state = vi.hoisted(() => ({
  connections: [] as Array<FakePoolConnection>,
  holdBegin: false,
  beginStarted: undefined as Deferred.Deferred<void> | undefined,
  pendingBeginCallback: undefined as ((cause: unknown, results: unknown) => void) | undefined
}))

vi.mock("mysql2", () => ({
  createPool: () => ({
    query: (_sql: string, cb: (cause: unknown) => void) => cb(null),
    end: (cb: () => void) => cb(),
    getConnection: (cb: (cause: unknown, conn: FakePoolConnection) => void) => {
      const conn: FakePoolConnection = {
        threadId: state.connections.length + 1,
        queries: [],
        destroyed: false,
        released: false,
        query(options, callback) {
          this.queries.push(options.sql)
          if (state.holdBegin && options.sql === "BEGIN") {
            state.pendingBeginCallback = callback
            if (state.beginStarted) {
              Effect.runSync(Deferred.succeed(state.beginStarted, undefined))
            }
            return
          }
          callback(null, [])
        },
        execute(options, callback) {
          this.query(options, callback)
        },
        destroy() {
          this.destroyed = true
        },
        release() {
          if (!this.destroyed) {
            this.released = true
          }
        }
      }
      state.connections.push(conn)
      cb(null, conn)
    }
  }),
  createConnection: () => ({
    on() {},
    query(_sql: string, _params: ReadonlyArray<unknown>, cb: () => void) {
      // Simulate KILL QUERY settling the in-flight BEGIN before cancelTimeoutMillis.
      const pending = state.pendingBeginCallback
      state.pendingBeginCallback = undefined
      pending?.(null, [])
      cb()
    },
    destroy() {}
  })
}))

import { MysqlClient } from "@effect/sql-mysql2"

describe("MysqlClient BEGIN interruption", { concurrent: false }, () => {
  it.effect("destroys the pooled connection when BEGIN is interrupted so it is not reused dirty", () =>
    Effect.gen(function*() {
      state.connections = []
      state.holdBegin = true
      state.beginStarted = yield* Deferred.make<void>()
      state.pendingBeginCallback = undefined

      const sql = yield* MysqlClient.make({})
      let bodyRan = false
      const fiber = yield* Effect.forkChild(sql.withTransaction(Effect.sync(() => {
        bodyRan = true
      })))
      yield* Deferred.await(state.beginStarted)
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)

      assert.isTrue(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause))
      assert.isFalse(bodyRan)
      assert.strictEqual(state.connections.length, 1)
      assert.deepStrictEqual(state.connections[0].queries, ["BEGIN"])
      assert.isTrue(state.connections[0].destroyed)
      assert.isFalse(state.connections[0].released)
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)))

  it.effect("releases the pooled connection normally after a rolled-back body failure", () =>
    Effect.gen(function*() {
      state.connections = []
      state.holdBegin = false
      state.beginStarted = undefined
      state.pendingBeginCallback = undefined

      const sql = yield* MysqlClient.make({})
      const exit = yield* Effect.exit(sql.withTransaction(Effect.fail("boom" as const)))

      assert.isTrue(Exit.isFailure(exit))
      assert.strictEqual(state.connections.length, 1)
      assert.deepStrictEqual(state.connections[0].queries, ["BEGIN", "ROLLBACK"])
      assert.isFalse(state.connections[0].destroyed)
      assert.isTrue(state.connections[0].released)
    }).pipe(Effect.scoped, Effect.provide(Reactivity.layer)))
})
