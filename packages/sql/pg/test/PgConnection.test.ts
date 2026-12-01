import { PgConnection } from "@effect/sql-pg"
import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Fiber, Option, Redacted, Tracer } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { Buffer } from "node:buffer"
import { Duplex } from "node:stream"

const recording = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    }
  })
  return { tracer, spans, named: (name: string) => spans.filter((span) => span.name === name) }
}

const backendMessage = (tag: string, payload: Buffer): Buffer => {
  const length = Buffer.allocUnsafe(4)
  length.writeInt32BE(payload.length + 4)
  return Buffer.concat([Buffer.from(tag), length, payload])
}

describe("PgConnection config", () => {
  it.effect("rejects sub-second keepalive before connecting", () =>
    Effect.gen(function*() {
      let connected = false
      const error = yield* Effect.flip(PgConnection.make({
        username: "test",
        keepAlive: "999 millis",
        stream: () => {
          connected = true
          throw new Error("unexpected connection")
        }
      }))
      assert.isFalse(connected)
      assert.strictEqual(error.reason._tag, "ConnectionError")
    }))

  it.effect.each([
    { startupParameters: { REPLICATION: "database" } },
    { startupParameters: { client_encoding: "LATIN1" } },
    { startupParameters: { "": "value" } },
    { startupParameters: { search_path: "public\0private" } },
    { startupOptions: "-c lock_timeout=2345\0" },
    { url: Redacted.make("postgres://test@localhost/db?options=%00") }
  ])("rejects invalid startup config %j before connecting", (config) =>
    Effect.gen(function*() {
      let connected = false
      const error = yield* Effect.flip(PgConnection.make({
        ...config,
        username: "test",
        stream: () => {
          connected = true
          throw new Error("unexpected connection")
        }
      }))
      assert.isFalse(connected)
      assert.strictEqual(error.reason._tag, "ConnectionError")
    }))

  it.effect("interrupts a stalled password provider when connectTimeout expires", () => {
    const { named, tracer } = recording()
    return Effect.gen(function*() {
      let connected = false
      let interrupted = false
      const fiber = yield* PgConnection.make({
        username: "test",
        password: Effect.never.pipe(
          Effect.withSpan("resolve password"),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true
            })
          )
        ),
        connectTimeout: "1 second",
        stream: () => {
          connected = true
          throw new Error("unexpected connection")
        }
      }).pipe(Effect.withSpan("caller"), Effect.flip, Effect.forkScoped)

      yield* TestClock.adjust("1 second")
      const error = yield* Fiber.join(fiber)

      assert.isTrue(interrupted)
      assert.isFalse(connected)
      assert.strictEqual(error.reason._tag, "ConnectionError")
      assert.strictEqual(error.reason.message, "PgConnection: Connection timed out")
      assert.isTrue(error.isRetryable)

      const attempts = named("sql.connect")
      assert.strictEqual(attempts.length, 1)
      const [attempt] = attempts
      assert.strictEqual(attempt.kind, "client")
      assert.strictEqual(Option.getOrThrow(attempt.parent).spanId, named("caller")[0].spanId)
      assert.strictEqual(Option.getOrThrow(named("resolve password")[0].parent).spanId, attempt.spanId)
      assert.strictEqual(attempt.status._tag, "Ended")
      if (attempt.status._tag === "Ended") assert.isTrue(Exit.isFailure(attempt.status.exit))
      assert.strictEqual(attempt.attributes.get("db.system.name"), "postgresql")
      assert.strictEqual(attempt.attributes.get("db.namespace"), "test")
      assert.strictEqual(attempt.attributes.get("error.type"), "timeout")
      assert.isFalse(attempt.attributes.has("server.address"))
      assert.isFalse(attempt.attributes.has("server.port"))
    }).pipe(Effect.withTracer(tracer))
  })

  it.effect("traces connect failures and omits error.type on caller interruption", () =>
    Effect.gen(function*() {
      const runFailure = (stream: () => Duplex, config?: PgConnection.Config) => {
        const { named, tracer } = recording()
        return Effect.gen(function*() {
          yield* Effect.flip(PgConnection.make({
            url: Redacted.make("postgres://user:super-secret@localhost:5432/app"),
            ...config,
            stream
          }))
          const attempts = named("sql.connect")
          assert.strictEqual(attempts.length, 1)
          const [attempt] = attempts
          assert.strictEqual(attempt.kind, "client")
          assert.strictEqual(attempt.status._tag, "Ended")
          if (attempt.status._tag === "Ended") assert.isTrue(Exit.isFailure(attempt.status.exit))
          const serialized = JSON.stringify(Array.from(attempt.attributes.entries()))
          assert.isFalse(serialized.includes("super-secret"))
          assert.isFalse(serialized.includes("postgres://"))
          assert.isFalse(serialized.includes("secret-socket-msg"))
          return attempt
        }).pipe(Effect.scoped, Effect.withTracer(tracer))
      }

      const authSpan = yield* runFailure(() => {
        const socket = new Duplex({
          read() {},
          write(_chunk: Buffer, _encoding, callback) {
            queueMicrotask(() =>
              socket.push(backendMessage("E", Buffer.from("SFATAL\0C28P01\0Mpassword authentication failed\0\0")))
            )
            callback()
          }
        })
        return socket
      })
      assert.strictEqual(authSpan.attributes.get("db.namespace"), "app")
      assert.strictEqual(authSpan.attributes.get("error.type"), "auth")
      assert.strictEqual(authSpan.attributes.get("db.response.status_code"), "28P01")

      const refusedSocketSpan = yield* runFailure(() => {
        const socket = new Duplex({ read() {}, write() {} })
        queueMicrotask(() => socket.destroy(new Error("secret-socket-msg")))
        return socket
      })
      assert.strictEqual(refusedSocketSpan.attributes.get("error.type"), "refused")
      assert.isFalse(refusedSocketSpan.attributes.has("db.response.status_code"))

      const refusedStartupSpan = yield* runFailure(() => {
        const socket = new Duplex({
          read() {},
          write(_chunk: Buffer, _encoding, callback) {
            queueMicrotask(() =>
              socket.push(backendMessage("E", Buffer.from("SFATAL\0C53300\0Mtoo many connections\0\0")))
            )
            callback()
          }
        })
        return socket
      })
      assert.strictEqual(refusedStartupSpan.attributes.get("error.type"), "refused")
      assert.strictEqual(refusedStartupSpan.attributes.get("db.response.status_code"), "53300")

      const desyncSpan = yield* runFailure(() => {
        const socket = new Duplex({
          read() {},
          write(_chunk: Buffer, _encoding, callback) {
            queueMicrotask(() => socket.push(backendMessage("C", Buffer.from("SELECT 1\0"))))
            callback()
          }
        })
        return socket
      })
      assert.strictEqual(desyncSpan.attributes.get("error.type"), "other")
      assert.isFalse(desyncSpan.attributes.has("db.response.status_code"))

      const { named, tracer } = recording()
      const interrupted = yield* Effect.scoped(Effect.gen(function*() {
        const fiber = yield* PgConnection.make({
          username: "test",
          password: Effect.never,
          stream: () => new Duplex({ read() {}, write() {} })
        }).pipe(Effect.forkScoped)
        yield* Effect.yieldNow
        yield* Fiber.interrupt(fiber)
        return named("sql.connect")
      })).pipe(Effect.withTracer(tracer))
      assert.strictEqual(interrupted.length, 1)
      assert.strictEqual(interrupted[0].status._tag, "Ended")
      if (interrupted[0].status._tag === "Ended") {
        assert.isTrue(Exit.isFailure(interrupted[0].status.exit))
        if (Exit.isFailure(interrupted[0].status.exit)) {
          assert.isTrue(Cause.hasInterruptsOnly(interrupted[0].status.exit.cause))
        }
      }
      assert.isFalse(interrupted[0].attributes.has("error.type"))
    }))

  it.effect.each(["prefer", "allow"])("accepts sslmode=%s in a URL", (sslmode) =>
    Effect.gen(function*() {
      let connected = false
      const error = yield* Effect.flip(PgConnection.make({
        url: Redacted.make(`postgres://user@localhost/db?sslmode=${sslmode}`),
        stream: () => {
          connected = true
          throw new Error("test connection")
        }
      }))
      assert.isTrue(connected)
      assert.strictEqual(error.reason._tag, "ConnectionError")
      assert.strictEqual(error.reason.message, "PgConnection: Failed to connect")
    }))

  it.effect("rejects an unrecognized sslmode before connecting", () =>
    Effect.gen(function*() {
      let connected = false
      const error = yield* Effect.flip(PgConnection.make({
        url: Redacted.make("postgresql://user@localhost/db?sslmode=invalid"),
        stream: () => {
          connected = true
          throw new Error("test connection")
        }
      }))
      assert.isFalse(connected)
      assert.strictEqual(error.reason._tag, "ConnectionError")
      assert.strictEqual(error.reason.message, "PgConnection: Unrecognized sslmode in URL: \"invalid\"")
    }))

  it.effect("rejects a non-postgres URL protocol", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(PgConnection.make({
        url: Redacted.make("mysql://user@localhost/db")
      }))
      assert.strictEqual(error.reason._tag, "ConnectionError")
    }))
})
