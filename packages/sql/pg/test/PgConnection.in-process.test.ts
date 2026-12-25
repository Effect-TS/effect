import { PgConnection } from "@effect/sql-pg"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Option, Redacted, Scheduler, Scope, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { createHash, createHmac, generateKeyPairSync, pbkdf2Sync, sign } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import * as Net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Duplex } from "node:stream"
import * as Tls from "node:tls"
import { vi } from "vitest"

const tlsOptions = new WeakMap<Duplex, Tls.ConnectionOptions | undefined>()

vi.mock("node:net", async (importOriginal) => ({
  ...await importOriginal<typeof Net>()
}))

// Only simulate TLS for registered streams; other connections use native TLS.
vi.mock("node:tls", async (importOriginal) => {
  const original = await importOriginal<typeof Tls>()
  return {
    ...original,
    connect(options: Tls.ConnectionOptions) {
      const socket = options.socket
      if (socket === undefined || !tlsOptions.has(socket)) {
        return original.connect(options)
      }
      tlsOptions.set(socket, options)
      queueMicrotask(() => socket.emit("secureConnect"))
      return socket
    }
  }
})

const backendMessage = (tag: string, payload: Uint8Array): Buffer => {
  const length = Buffer.allocUnsafe(4)
  length.writeInt32BE(payload.length + 4)
  return Buffer.concat([Buffer.from(tag), length, payload])
}

const int32 = (value: number): Buffer => {
  const bytes = Buffer.allocUnsafe(4)
  bytes.writeInt32BE(value)
  return bytes
}

const int16 = (value: number): Buffer => {
  const bytes = Buffer.allocUnsafe(2)
  bytes.writeInt16BE(value)
  return bytes
}

const authentication = (method: number, payload: Uint8Array = Buffer.alloc(0)): Buffer =>
  backendMessage("R", Buffer.concat([int32(method), payload]))

const authenticationOk = authentication(0)
const backendKeyData = backendMessage("K", Buffer.concat([int32(1234), int32(5678)]))
const readyForQuery = backendMessage("Z", Buffer.from("I"))
const sslRequest = Buffer.concat([int32(8), int32(80877103)])
const cancelRequest = Buffer.concat([int32(16), int32(80877102), int32(1234), int32(5678)])

const makeSslStream = (reply: "S" | "N", cancel: boolean) => {
  const writes: Array<Buffer> = []
  const socket: Duplex = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      writes.push(Buffer.from(chunk))
      queueMicrotask(() => {
        if (writes.length === 1) {
          socket.push(Buffer.from(reply))
        } else if (cancel) {
          socket.destroy()
        } else if (writes.length === 2) {
          socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
        }
      })
      callback()
    }
  })
  tlsOptions.set(socket, undefined)
  return { socket, writes }
}

const emptyQueryResult = Buffer.concat([
  backendMessage("1", Buffer.alloc(0)),
  backendMessage("2", Buffer.alloc(0)),
  backendMessage("n", Buffer.alloc(0)),
  backendMessage("C", Buffer.from("SELECT 0\0")),
  readyForQuery
])

const textRowResult = (name: string, value: Buffer): Buffer =>
  Buffer.concat([
    backendMessage("1", Buffer.alloc(0)),
    backendMessage("2", Buffer.alloc(0)),
    backendMessage(
      "T",
      Buffer.concat([
        int16(1),
        Buffer.from(`${name}\0`),
        int32(0),
        int16(0),
        int32(25),
        int16(-1),
        int32(-1),
        int16(1)
      ])
    ),
    backendMessage("D", Buffer.concat([int16(1), int32(value.length), value])),
    backendMessage("C", Buffer.from("SELECT 1\0")),
    readyForQuery
  ])

const frontendTags = (message: Buffer): ReadonlyArray<string> => {
  const tags: Array<string> = []
  let offset = 0
  while (offset < message.length) {
    tags.push(String.fromCharCode(message[offset]))
    offset += 1 + message.readInt32BE(offset + 1)
  }
  return tags
}

const frontendPreparedNames = (message: Buffer): ReadonlyArray<string> => {
  const names: Array<string> = []
  let offset = 0
  while (offset < message.length) {
    const tag = String.fromCharCode(message[offset])
    const length = message.readInt32BE(offset + 1)
    if (tag === "P") {
      const nameStart = offset + 5
      const nameEnd = message.indexOf(0, nameStart)
      names.push(message.subarray(nameStart, nameEnd).toString())
    }
    offset += 1 + length
  }
  return names
}

const consumeFrontend = (
  socket: Net.Socket,
  onMessage: (tag: string | undefined, message: Buffer) => void
): void => {
  let startup = true
  let buffered = Buffer.alloc(0)
  socket.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk])
    while (true) {
      const lengthOffset = startup ? 0 : 1
      if (buffered.length < lengthOffset + 4) return
      const length = buffered.readInt32BE(lengthOffset)
      const messageLength = lengthOffset + length
      if (buffered.length < messageLength) return
      const message = buffered.subarray(0, messageLength)
      buffered = buffered.subarray(messageLength)
      const tag = startup ? undefined : String.fromCharCode(message[0])
      startup = tag === undefined && message.equals(sslRequest)
      onMessage(tag, message)
    }
  })
}

const startupParameters = (message: Buffer): ReadonlyMap<string, string> => {
  const values = message.subarray(8, -1).toString().split("\0")
  const parameters = new Map<string, string>()
  for (let index = 0; index < values.length - 1 && values[index] !== ""; index += 2) {
    parameters.set(values[index], values[index + 1])
  }
  return parameters
}

const errorResponse = (fields: ReadonlyArray<readonly [string, string]>): Buffer =>
  backendMessage(
    "E",
    Buffer.concat([
      ...fields.map(([code, value]) => Buffer.from(`${code}${value}\0`)),
      Buffer.from([0])
    ])
  )

const withTcpServer = (
  onConnection: (socket: Net.Socket) => void
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<{ readonly port: number; readonly server: Net.Server }>((resolve, reject) => {
          const server = Net.createServer(onConnection)
          server.once("error", reject)
          server.listen(0, "127.0.0.1", () => {
            server.off("error", reject)
            const address = server.address()
            if (address === null || typeof address === "string") {
              reject(new Error("Test server did not bind to a TCP port"))
              return
            }
            resolve({ port: address.port, server })
          })
        }),
      catch: (cause) => cause
    }),
    ({ server }) =>
      Effect.promise(() =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
      )
  )

const withUnixServer = (
  onConnection: (socket: Net.Socket) => void
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const directory = await mkdtemp(join(tmpdir(), "effect-pg-"))
        const socketPath = join(directory, ".s.PGSQL.5432")
        const server = Net.createServer(onConnection)
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject)
          server.listen(socketPath, () => {
            server.off("error", reject)
            resolve()
          })
        })
        return { directory, server }
      },
      catch: (cause) => cause
    }),
    ({ directory, server }) =>
      Effect.promise(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await rm(directory, { recursive: true, force: true })
      })
  )

interface KeepAliveConnection {
  readonly socket: Net.Socket
  readonly options: Net.NetConnectOpts
}

const withKeepAliveServer = Effect.fnUntraced(function*(options?: { readonly tls?: boolean }) {
  const { port } = yield* withTcpServer((socket) => {
    consumeFrontend(socket, (tag, message) => {
      if (tag === undefined && message.equals(sslRequest)) socket.write(Buffer.from("S"))
      else if (tag === undefined && message.equals(cancelRequest)) socket.end()
      else if (tag === undefined) socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
      else if (tag === "S") socket.write(emptyQueryResult)
    })
  })
  const connections: Array<KeepAliveConnection> = []
  const original = Net.connect
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      vi.spyOn(Net, "connect").mockImplementation(
        ((connectOptions: Net.NetConnectOpts) => {
          const socket = original(connectOptions)
          if ("port" in connectOptions && connectOptions.port === port) {
            connections.push({ socket, options: connectOptions })
            if (options?.tls) tlsOptions.set(socket, undefined)
          }
          return socket
        }) as typeof Net.connect
      )
    ),
    (spy) => Effect.sync(() => spy.mockRestore())
  )
  return { config: { host: "127.0.0.1", port, username: "test" }, connections }
})

describe("PgConnection in-process server", () => {
  describe("TCP keepalive", { concurrent: false }, () => {
    it.live("leaves keepalives disabled by default", () =>
      Effect.scoped(Effect.gen(function*() {
        const { config, connections } = yield* withKeepAliveServer()
        const connection = yield* PgConnection.make(config)
        yield* connection.interrupt
        assert.deepStrictEqual(connections.map(({ options }) => options.keepAlive), [undefined, undefined])
      })))

    it.live("enables keepalive at TCP connect time but not for cancellation", () =>
      Effect.scoped(Effect.gen(function*() {
        const { config, connections } = yield* withKeepAliveServer()
        const connection = yield* PgConnection.make({ ...config, keepAlive: "30 seconds" })
        yield* connection.interrupt
        assert.deepStrictEqual(connections.map(({ options }) => [options.keepAlive, options.keepAliveInitialDelay]), [
          [true, 30_000],
          [undefined, undefined]
        ])
      })))

    it.live("configures keepalive before TLS", () =>
      Effect.scoped(Effect.gen(function*() {
        const { config, connections } = yield* withKeepAliveServer({ tls: true })
        yield* PgConnection.make({
          ...config,
          keepAlive: "15 seconds",
          ssl: { rejectUnauthorized: false }
        })
        assert.deepStrictEqual(connections.map(({ options }) => [options.keepAlive, options.keepAliveInitialDelay]), [
          [true, 15_000]
        ])
        assert.strictEqual(tlsOptions.get(connections[0]!.socket)?.rejectUnauthorized, false)
      })))

    it.effect("leaves caller-supplied streams unconfigured", () =>
      Effect.gen(function*() {
        const stream = makeSslStream("S", false)
        const setKeepAlive = vi.fn()
        Object.assign(stream.socket, { setKeepAlive })
        yield* PgConnection.make({
          username: "test",
          ssl: true,
          keepAlive: "30 seconds",
          stream: () => stream.socket
        })
        assert.strictEqual(setKeepAlive.mock.calls.length, 0)
      }))

    it.live("leaves Unix sockets unconfigured", () =>
      Effect.scoped(Effect.gen(function*() {
        const { directory } = yield* withUnixServer((socket) => {
          consumeFrontend(socket, (tag) => {
            if (tag === undefined) socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          })
        })
        const spy = yield* Effect.acquireRelease(
          Effect.sync(() => vi.spyOn(Net.Socket.prototype, "setKeepAlive")),
          (spy) => Effect.sync(() => spy.mockRestore())
        )
        yield* PgConnection.make({ host: directory, username: "test", keepAlive: "30 seconds" })
        assert.deepStrictEqual(spy.mock.calls, [])
      })))
  })

  it.live("forwards startup defaults and lets explicit fields override URL values", () =>
    Effect.scoped(Effect.gen(function*() {
      let parameters: ReadonlyMap<string, string> | undefined
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            parameters = startupParameters(message)
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })
      const config = {
        host: "127.0.0.1",
        port,
        url: Redacted.make(
          "postgres://test@localhost/db?application_name=url-app&options=-c%20statement_timeout%3D1234"
        ),
        startupParameters: { SEARCH_PATH: "public", CLIENT_ENCODING: "uTf-8", application_name: "named-app" }
      }
      yield* PgConnection.make(config)
      assert.deepStrictEqual(Object.fromEntries(parameters!), {
        user: "test",
        database: "db",
        application_name: "named-app",
        search_path: "public",
        client_encoding: "UTF8",
        options: "-c statement_timeout=1234"
      })

      yield* PgConnection.make({ ...config, applicationName: "explicit-app", startupOptions: "-c lock_timeout=2345" })
      assert.strictEqual(parameters!.get("application_name"), "explicit-app")
      assert.strictEqual(parameters!.get("options"), "-c lock_timeout=2345")
    })))

  it.effect("accepts backend messages over the default limit when configured", () =>
    Effect.gen(function*() {
      const fieldSize = 16 * 1024 * 1024
      const result = textRowResult("big", Buffer.alloc(fieldSize, 0x78))
      let writes = 0
      const socket: Duplex = new Duplex({
        read() {},
        write(_chunk: Buffer, _encoding, callback) {
          writes++
          queueMicrotask(() => {
            socket.push(
              writes === 1
                ? Buffer.concat([authenticationOk, backendKeyData, readyForQuery])
                : writes === 2
                ? result
                : emptyQueryResult
            )
          })
          callback()
        }
      })
      const connection = yield* PgConnection.make({
        username: "test",
        stream: () => socket,
        maxMessageSize: 17 * 1024 * 1024
      })

      const oversized = yield* connection.query("SELECT repeat('x', 16777216) AS big")
      assert.strictEqual(typeof oversized.rows[0].big, "string")
      assert.strictEqual((oversized.rows[0].big as string).length, fieldSize)
      assert.deepStrictEqual((yield* connection.query("SELECT 1")).rows, [])
    }))

  it.effect("flushes concurrently submitted multiplexed queries in one write", () =>
    Effect.gen(function*() {
      const writes: Array<Buffer> = []
      const socket: Duplex = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          const message = Buffer.from(chunk)
          writes.push(message)
          if (writes.length === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          } else {
            const syncs = frontendTags(message).filter((tag) => tag === "S").length
            queueMicrotask(() => socket.push(Buffer.concat(Array.from({ length: syncs }, () => emptyQueryResult))))
          }
          callback()
        }
      })
      const connection = yield* PgConnection.make({
        username: "test",
        stream: () => socket,
        multiplex: true
      })

      yield* Effect.all([
        connection.query("SELECT 1"),
        connection.query("SELECT 2")
      ], { concurrency: "unbounded" })

      // Both cycles left in one write, each keeping its own Sync.
      assert.strictEqual(writes.length, 2)
      assert.deepStrictEqual(frontendTags(writes[1]), ["P", "B", "D", "E", "S", "P", "B", "D", "E", "S"])
    }))

  describe("batch", () => {
    const makeScripted = (reply: (write: Buffer) => Buffer) => {
      const writes: Array<Buffer> = []
      const socket: Duplex = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          const message = Buffer.from(chunk)
          writes.push(message)
          queueMicrotask(() =>
            socket.push(
              writes.length === 1 ? Buffer.concat([authenticationOk, backendKeyData, readyForQuery]) : reply(message)
            )
          )
          callback()
        }
      })
      return { socket, writes }
    }

    const column = (name: string, oid: number) =>
      backendMessage(
        "T",
        Buffer.concat([
          int16(1),
          Buffer.from(`${name}\0`),
          int32(0),
          int16(0),
          int32(oid),
          int16(-1),
          int32(-1),
          int16(1)
        ])
      )
    const statementResult = (description: Buffer, value: Buffer) =>
      Buffer.concat([
        backendMessage("1", Buffer.alloc(0)),
        backendMessage("2", Buffer.alloc(0)),
        description,
        backendMessage("D", Buffer.concat([int16(1), int32(value.length), value])),
        backendMessage("C", Buffer.from("SELECT 1\0"))
      ])

    it.effect("sends every statement unnamed in one write closed by a single Sync", () =>
      Effect.gen(function*() {
        const { socket, writes } = makeScripted(() =>
          Buffer.concat([
            statementResult(column("org", 25), Buffer.from("acme")),
            statementResult(column("n", 23), int32(7)),
            readyForQuery
          ])
        )
        const connection = yield* PgConnection.make({ username: "test", stream: () => socket })

        const results = yield* connection.batch([
          { sql: "SELECT set_config('app.org', $1, true) AS org", params: ["acme"] },
          { sql: "SELECT 7::int4 AS n" }
        ])

        assert.strictEqual(writes.length, 2)
        assert.deepStrictEqual(frontendTags(writes[1]), ["P", "B", "D", "E", "P", "B", "D", "E", "S"])
        assert.deepStrictEqual(frontendPreparedNames(writes[1]), ["", ""])
        assert.deepStrictEqual(results.map((result) => result.rows), [[{ org: "acme" }], [{ n: 7 }]])
      }))

    it.effect("is never retried", () =>
      Effect.gen(function*() {
        const { socket, writes } = makeScripted((write) =>
          frontendTags(write).length === 5 ? emptyQueryResult : Buffer.concat([
            backendMessage("1", Buffer.alloc(0)),
            errorResponse([["S", "ERROR"], ["C", "0A000"], ["M", "not supported"]]),
            readyForQuery
          ])
        )
        const connection = yield* PgConnection.make({ username: "test", stream: () => socket })
        yield* connection.query("SELECT 1")

        const error = yield* Effect.flip(connection.batch([{ sql: "SELECT 1" }, { sql: "SELECT 1" }]))

        assert.propertyVal(error.reason.cause, "code", "0A000")
        assert.strictEqual(writes.length, 3)
      }))

    it.effect("returns no results without writing for an empty batch", () =>
      Effect.gen(function*() {
        const { socket, writes } = makeScripted(() => emptyQueryResult)
        const connection = yield* PgConnection.make({ username: "test", stream: () => socket })

        assert.deepStrictEqual(yield* connection.batch([]), [])
        assert.strictEqual(writes.length, 1)
      }))

    it.live("drains an interrupted batch whose statements return different column types", () =>
      Effect.gen(function*() {
        const { socket, writes } = makeScripted(() =>
          writes.length === 2 ? statementResult(column("n", 23), int32(7)) : emptyQueryResult
        )
        // A cancel opens its own stream; give it one that goes nowhere.
        let streams = 0
        const connection = yield* PgConnection.make({
          username: "test",
          stream: () =>
            streams++ === 0 ? socket : new Duplex({ read() {}, write: (_chunk, _encoding, callback) => callback() })
        })

        const batch = yield* Effect.forkChild(
          connection.batch([{ sql: "SELECT 7::int4 AS n" }, { sql: "SELECT 'x'::text AS t" }])
        )
        // Let the first statement's int4 result arrive before interrupting.
        yield* Effect.sleep("5 millis")
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(batch))
        yield* Effect.yieldNow
        // The second statement's text result arrives while the batch drains.
        socket.push(Buffer.concat([statementResult(column("t", 25), Buffer.from("x")), readyForQuery]))
        yield* Fiber.join(interrupting)

        assert.deepStrictEqual((yield* connection.query("SELECT 1")).rows, [])
      }))

    it.effect("drains subsequent statements after a row decode failure", () =>
      Effect.gen(function*() {
        const { socket } = makeScripted(() =>
          Buffer.concat([
            statementResult(column("n", 23), Buffer.from([0, 1])),
            statementResult(column("t", 25), Buffer.from("x")),
            readyForQuery,
            statementResult(column("m", 23), int32(7)),
            readyForQuery
          ])
        )
        const connection = yield* PgConnection.make({ username: "test", stream: () => socket, multiplex: true })

        const [error, following] = yield* Effect.all([
          Effect.flip(connection.batch([{ sql: "SELECT 1::int4 AS n" }, { sql: "SELECT 'x'::text AS t" }])),
          connection.query("SELECT 7::int4 AS m")
        ], { concurrency: "unbounded" })

        assert.strictEqual(error.reason._tag, "UnknownError")
        assert.deepStrictEqual(following.rows, [{ m: 7 }])
      }))

    it.effect("returns no results when a statement list is cleared before execution", () =>
      Effect.gen(function*() {
        const { socket, writes } = makeScripted(() => readyForQuery)
        const connection = yield* PgConnection.make({ username: "test", stream: () => socket })
        const statements: Array<PgConnection.BatchStatement> = [{ sql: "SELECT 1" }]
        const batch = connection.batch(statements)
        statements.length = 0

        assert.deepStrictEqual(yield* batch, [])
        assert.strictEqual(writes.length, 1)
      }))
  })

  it.effect("uses distinct prepared statement names across connections", () =>
    Effect.gen(function*() {
      const writes: Array<Array<Buffer>> = []
      const makeStream = () => {
        const connectionWrites: Array<Buffer> = []
        const socket: Duplex = new Duplex({
          read() {},
          write(chunk: Buffer, _encoding, callback) {
            connectionWrites.push(Buffer.from(chunk))
            queueMicrotask(() => {
              socket.push(
                connectionWrites.length === 1
                  ? Buffer.concat([authenticationOk, backendKeyData, readyForQuery])
                  : emptyQueryResult
              )
            })
            callback()
          }
        })
        writes.push(connectionWrites)
        return socket
      }

      const first = yield* PgConnection.make({ username: "test", stream: makeStream })
      const second = yield* PgConnection.make({ username: "test", stream: makeStream })
      yield* first.query("SELECT $1", [1])
      yield* second.query("SELECT $1, $2", [1, 2])

      const firstName = frontendPreparedNames(writes[0][1])
      const secondName = frontendPreparedNames(writes[1][1])
      assert.strictEqual(firstName.length, 1)
      assert.strictEqual(secondName.length, 1)
      assert.notStrictEqual(firstName[0], secondName[0])
    }))

  it.effect("does not collide text and binary prepared cache keys on embedded NUL", () =>
    Effect.gen(function*() {
      const writes: Array<Buffer> = []
      const socket: Duplex = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          writes.push(Buffer.from(chunk))
          queueMicrotask(() => {
            socket.push(
              writes.length === 1
                ? Buffer.concat([authenticationOk, backendKeyData, readyForQuery])
                : emptyQueryResult
            )
          })
          callback()
        }
      })

      const connection = yield* PgConnection.make({ username: "test", stream: () => socket })
      yield* connection.queryTextValues("SELECT 1")
      yield* connection.query("SELECT 1\u0000text")

      const textNames = frontendPreparedNames(writes[1])
      const binaryNames = frontendPreparedNames(writes[2])
      assert.strictEqual(textNames.length, 1)
      assert.strictEqual(binaryNames.length, 1)
      assert.notStrictEqual(textNames[0], binaryNames[0])
    }))

  it.effect("reuses a prepared name after a pending pipeline query is interrupted", () =>
    Effect.gen(function*() {
      const writes: Array<Buffer> = []
      const socket: Duplex = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          const message = Buffer.from(chunk)
          writes.push(message)
          if (writes.length === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          } else {
            queueMicrotask(() => socket.push(emptyQueryResult))
          }
          callback()
        }
      })
      const connection = yield* PgConnection.make({
        username: "test",
        stream: () => socket,
        multiplex: true
      })

      const interrupted = Effect.runFork(connection.query("SELECT 1"))
      interrupted.interruptUnsafe()
      yield* Effect.promise(() => new Promise<void>((resolve) => queueMicrotask(resolve)))
      yield* connection.query("SELECT 1")

      assert.strictEqual(writes.length, 2)
      const names = frontendPreparedNames(writes[1])
      assert.strictEqual(names.length, 1)
      assert.match(names[0], /^effect_[0-9a-f]{16}_1$/)
    }))

  it.effect("bounds pipelineInFlight while multiplexed queries keep the pipeline nonempty", () =>
    Effect.gen(function*() {
      const total = 300
      const queryResult = (id: number): Buffer => textRowResult("id", Buffer.from(String(id)))

      let writes = 0
      let received = 0
      let replied = 0
      const socket: Duplex = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          writes++
          if (writes === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          } else {
            received += frontendTags(chunk).filter((tag) => tag === "S").length
            const toReply = received - replied - 1
            if (toReply > 0) {
              const replies = Array.from({ length: toReply }, () => queryResult(replied++))
              queueMicrotask(() => socket.push(Buffer.concat(replies)))
            }
          }
          callback()
        }
      })

      const connection = yield* PgConnection.make({
        username: "test",
        stream: () => socket,
        multiplex: true,
        prepare: false
      })
      const internals = connection as unknown as { readonly pipelineInFlight: ReadonlyArray<unknown> }
      let maxPipelineInFlight = 0

      let pending = yield* Effect.forkChild(connection.query("SELECT 1"), { startImmediately: true })
      for (let i = 1; i < total; i++) {
        const next = yield* Effect.forkChild(connection.query("SELECT 1"), { startImmediately: true })
        const result = yield* Fiber.join(pending)
        assert.deepStrictEqual(result.rows, [{ id: String(i - 1) }])
        maxPipelineInFlight = Math.max(maxPipelineInFlight, internals.pipelineInFlight.length)
        pending = next
      }

      socket.push(queryResult(replied++))
      const last = yield* Fiber.join(pending)
      assert.deepStrictEqual(last.rows, [{ id: String(total - 1) }])
      assert.strictEqual(internals.pipelineInFlight.length, 0)
      assert.isAtMost(maxPipelineInFlight, 256)
    }))

  it.live("ends and destroys a custom stream after writing Terminate", () =>
    Effect.gen(function*() {
      const writes: Array<Buffer> = []
      const socket: Duplex = new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          writes.push(Buffer.from(chunk))
          if (writes.length === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          }
          callback()
        }
      })

      yield* Effect.addFinalizer(() => Effect.sync(() => socket.destroy()))
      const closed = new Promise<void>((resolve) => socket.once("close", resolve))
      yield* Effect.scoped(PgConnection.make({ username: "test", stream: () => socket }))
      const close = yield* Effect.promise(() => closed).pipe(Effect.timeoutOption("500 millis"))

      assert.strictEqual(writes.at(-1)?.toString("hex"), "5800000004")
      assert.isTrue(socket.writableEnded)
      assert.isTrue(socket.destroyed)
      assert.isTrue(Option.isSome(close))
    }))

  it.live.each(["statement", "stream"] as const)(
    "does not start a %s while its pin is being released",
    (kind) =>
      Effect.gen(function*() {
        // Each budget makes the work first yield at a later step of its admission,
        // so the pin release lands in every gap. Budgets below 3 make no progress.
        for (let budget = 3; budget <= 40; budget++) {
          yield* Effect.scoped(Effect.gen(function*() {
            let writes = 0
            // Answers startup and never answers a statement.
            const socket: Duplex = new Duplex({
              read() {},
              write(_chunk: Buffer, _encoding, callback) {
                if (++writes === 1) {
                  queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
                }
                callback()
              }
            })
            const connection = yield* PgConnection.make({ username: "test", stream: () => socket })
            const scope = yield* Scope.make()
            const pinned = yield* Scope.provide(connection.pin, scope)
            const work = kind === "statement" ? pinned.query("SELECT 1") : Stream.runDrain(pinned.stream("SELECT 1"))
            const fiber = yield* Effect.forkChild(Effect.provideService(work, Scheduler.MaxOpsBeforeYield, budget), {
              startImmediately: true
            })
            const closing = yield* Effect.forkDetach(Scope.close(scope, Exit.void))
            const closed = yield* Fiber.await(closing).pipe(Effect.timeoutOption("2 seconds"))
            if (Option.isNone(closed)) socket.destroy()
            assert.isTrue(Option.isSome(closed), `pin release waited on a ${kind} at budget ${budget}`)
            const exit = yield* Fiber.await(fiber).pipe(Effect.timeoutOption("2 seconds"))
            assert.isTrue(Option.isSome(exit) && Exit.isFailure(exit.value), `${kind} did not end at budget ${budget}`)
          }))
        }
      })
  )

  it.live("releases connection ownership when pin is interrupted during acquisition", () =>
    Effect.gen(function*() {
      let writes = 0
      const socket: Duplex = new Duplex({
        read() {},
        write(_chunk: Buffer, _encoding, callback) {
          if (++writes === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          }
          callback()
        }
      })
      const connection = yield* PgConnection.make({ username: "test", stream: () => socket })

      for (let yields = 0; yields < 100; yields++) {
        const fiber = yield* Effect.forkChild(
          Effect.provideService(Effect.scoped(connection.pin), Scheduler.MaxOpsBeforeYield, 1)
        )
        for (let i = 0; i < yields; i++) {
          yield* Effect.yieldNow
        }
        yield* Fiber.interrupt(fiber)

        const repinned = yield* Effect.scoped(connection.pin).pipe(Effect.timeoutOption("250 millis"))
        assert.isTrue(Option.isSome(repinned), `pin wedged connection when interrupted after ${yields} yields`)
      }
    }))

  it.effect("releases connection ownership when a pin times out before its scope closes", () =>
    Effect.gen(function*() {
      let writes = 0
      const socket: Duplex = new Duplex({
        read() {},
        write(_chunk: Buffer, _encoding, callback) {
          if (++writes === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          }
          callback()
        }
      })
      const connection = yield* PgConnection.make({ username: "test", stream: () => socket, multiplex: true })

      // The unanswered query keeps the pin waiting for the pipeline to drain.
      const query = yield* Effect.forkChild(connection.query("SELECT 1"), { startImmediately: true })
      const pin = yield* Effect.forkChild(Effect.timeoutOption(connection.pin, "1 second"), { startImmediately: true })
      yield* TestClock.adjust("1 second")
      assert.isTrue(Option.isNone(yield* Fiber.join(pin)))

      socket.push(emptyQueryResult)
      yield* Fiber.join(query)
      const repinned = yield* Effect.forkChild(Effect.timeoutOption(connection.pin, "1 second"), {
        startImmediately: true
      })
      yield* TestClock.adjust("1 second")
      assert.isTrue(Option.isSome(yield* Fiber.join(repinned)), "timed out pin kept the connection")
    }))

  it.live("keeps the next pin usable when a waiting pin's scope closes", () =>
    Effect.gen(function*() {
      let writes = 0
      const socket: Duplex = new Duplex({
        read() {},
        write(_chunk: Buffer, _encoding, callback) {
          if (++writes === 1) {
            queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
          }
          callback()
        }
      })
      const connection = yield* PgConnection.make({ username: "test", stream: () => socket, multiplex: true })

      const scope = yield* Scope.make()
      const start = { startImmediately: true }
      const query = yield* Effect.forkChild(connection.query("SELECT 1"), start)
      // Let the first pin reach the pipeline wait, then delay its resumption.
      const first = yield* Effect.forkChild(
        Effect.provideService(Scope.provide(connection.pin, scope), Scheduler.MaxOpsBeforeYield, 1),
        start
      )
      for (let i = 0; i < 100; i++) yield* Effect.yieldNow
      yield* Scope.close(scope, Exit.void)

      const second = yield* Effect.forkChild(Effect.flatMap(connection.pin, (c) => c.query("SELECT 2")), start)
      socket.push(emptyQueryResult)
      yield* Fiber.join(query)
      yield* Fiber.await(first)
      for (let i = 0; i < 100; i++) yield* Effect.yieldNow
      socket.push(emptyQueryResult)
      const result = yield* Fiber.join(second)
      assert.strictEqual(result.rowCount, 0)
    }))

  describe("TLS servername", () => {
    const cases: ReadonlyArray<{
      readonly name: string
      readonly config: PgConnection.Config
      readonly servername: string | undefined
    }> = [
      { name: "DNS host with ssl=true", config: { host: "db.example.com", ssl: true }, servername: "db.example.com" },
      {
        name: "DNS host with SSL options",
        config: { host: "db.example.com", ssl: { rejectUnauthorized: false } },
        servername: "db.example.com"
      },
      {
        name: "DNS host from a URL",
        config: { url: Redacted.make("postgres://test@db.example.com/db?sslmode=require") },
        servername: "db.example.com"
      },
      {
        name: "ssl=true overrides sslmode=disable",
        config: { url: Redacted.make("postgres://test@db.example.com/db?sslmode=disable"), ssl: true },
        servername: "db.example.com"
      },
      ...["prefer", "allow"].flatMap((sslmode) => [
        {
          name: `sslmode=${sslmode} enables TLS`,
          config: { url: Redacted.make(`postgresql://test@db.example.com/db?sslmode=${sslmode}`) },
          servername: "db.example.com"
        },
        {
          name: `SSL options override sslmode=${sslmode}`,
          config: {
            url: Redacted.make(`postgres://test@db.example.com/db?sslmode=${sslmode}`),
            ssl: { servername: "routing.example.com", rejectUnauthorized: false }
          },
          servername: "routing.example.com"
        }
      ]),
      { name: "IPv4 host", config: { host: "127.0.0.1", ssl: true }, servername: undefined },
      { name: "IPv6 host", config: { host: "::1", ssl: true }, servername: undefined },
      ...["db.example.com", "127.0.0.1", "::1"].map((host) => ({
        name: `explicit servername for ${host}`,
        config: { host, ssl: { servername: "routing.example.com", rejectUnauthorized: false } },
        servername: "routing.example.com"
      })),
      {
        name: "explicit empty servername",
        config: { host: "db.example.com", ssl: { servername: "" } },
        servername: ""
      }
    ]

    for (const path of ["startup", "cancel"] as const) {
      describe(path, () => {
        it.effect.each(cases)("$name", ({ config, servername }) =>
          Effect.gen(function*() {
            const streams: Array<ReturnType<typeof makeSslStream>> = []
            const connection = yield* PgConnection.make({
              username: "test",
              ...config,
              stream: () => {
                const stream = makeSslStream("S", streams.length > 0)
                streams.push(stream)
                return stream.socket
              }
            })
            if (path === "cancel") {
              yield* connection.interrupt
            }

            assert.strictEqual(streams.length, path === "cancel" ? 2 : 1)
            const stream = streams[path === "cancel" ? 1 : 0]
            assert.deepStrictEqual(stream.writes[0], sslRequest)
            if (path === "cancel") {
              assert.deepStrictEqual(stream.writes[1], cancelRequest)
            } else {
              assert.strictEqual(stream.writes[1].readInt32BE(4), 196608)
              assert.strictEqual(startupParameters(stream.writes[1]).get("user"), "test")
            }
            const options = tlsOptions.get(stream.socket)
            assert.isDefined(options)
            assert.strictEqual(options!.servername, servername)
            if (typeof config.ssl === "object") {
              assert.strictEqual(options!.rejectUnauthorized, config.ssl.rejectUnauthorized)
            } else {
              assert.notStrictEqual(options!.rejectUnauthorized, false)
            }
          }))
      })
    }
  })

  it.effect.each(["prefer", "allow"])(
    "ssl=false overrides sslmode=%s with plaintext startup",
    (sslmode) =>
      Effect.gen(function*() {
        const writes: Array<Buffer> = []
        const socket: Duplex = new Duplex({
          read() {},
          write(chunk: Buffer, _encoding, callback) {
            writes.push(Buffer.from(chunk))
            if (writes.length === 1) {
              queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
            }
            callback()
          }
        })
        tlsOptions.set(socket, undefined)

        yield* PgConnection.make({
          url: Redacted.make(`postgresql://test@db.example.com/db?sslmode=${sslmode}`),
          ssl: false,
          stream: () => socket
        })

        assert.strictEqual(writes.length, 1)
        assert.strictEqual(writes[0].readInt32BE(4), 196608)
        assert.strictEqual(startupParameters(writes[0]).get("user"), "test")
        assert.isUndefined(tlsOptions.get(socket))
      })
  )

  it.effect.each(["require", "verify-ca", "verify-full"])(
    "sslmode=%s fails when the server refuses TLS",
    (sslmode) =>
      Effect.gen(function*() {
        const writes: Array<Buffer> = []
        const socket: Duplex = new Duplex({
          read() {},
          write(chunk: Buffer, _encoding, callback) {
            writes.push(Buffer.from(chunk))
            queueMicrotask(() => socket.push(Buffer.from("N")))
            callback()
          }
        })
        const error = yield* Effect.flip(PgConnection.make({
          url: Redacted.make(`postgres://test@db.example.com/db?sslmode=${sslmode}`),
          stream: () => socket
        }))

        assert.deepStrictEqual(writes, [Buffer.concat([int32(8), int32(80877103)])])
        assert.strictEqual(error.reason._tag, "ConnectionError")
        assert.strictEqual(error.reason.message, "PgConnection: Server refused TLS")
        assert.isTrue(socket.destroyed)
      })
  )

  describe("TLS fallback", () => {
    it.effect.each(["prefer", "allow"])("sslmode=%s starts in plaintext after N", (sslmode) =>
      Effect.gen(function*() {
        const stream = makeSslStream("N", false)
        let connections = 0
        yield* PgConnection.make({
          url: Redacted.make(`postgres://test@db.example.com/db?sslmode=${sslmode}`),
          stream: () => {
            connections++
            return stream.socket
          }
        })

        assert.strictEqual(connections, 1)
        assert.strictEqual(stream.writes.length, 2)
        assert.deepStrictEqual(stream.writes[0], sslRequest)
        assert.strictEqual(stream.writes[1].readInt32BE(4), 196608)
        assert.strictEqual(startupParameters(stream.writes[1]).get("user"), "test")
        assert.isUndefined(tlsOptions.get(stream.socket))
      }))

    it.effect.each(["prefer", "allow"])(
      "sslmode=%s allows plaintext cancellation for a plaintext session",
      (sslmode) =>
        Effect.gen(function*() {
          const streams: Array<ReturnType<typeof makeSslStream>> = []
          const connection = yield* PgConnection.make({
            url: Redacted.make(`postgres://test@db.example.com/db?sslmode=${sslmode}`),
            stream: () => {
              const stream = makeSslStream("N", streams.length > 0)
              streams.push(stream)
              return stream.socket
            }
          })
          yield* connection.interrupt

          assert.strictEqual(streams.length, 2)
          assert.isUndefined(tlsOptions.get(streams[0].socket))
          assert.deepStrictEqual(streams[0].writes[0], sslRequest)
          assert.strictEqual(streams[0].writes[1].readInt32BE(4), 196608)
          assert.deepStrictEqual(streams[1].writes, [sslRequest, cancelRequest])
          assert.isUndefined(tlsOptions.get(streams[1].socket))
          assert.isTrue(streams[1].socket.destroyed)
        })
    )

    it.effect.each(["prefer", "allow", "require"])(
      "sslmode=%s refuses plaintext cancellation for a TLS session",
      (sslmode) =>
        Effect.gen(function*() {
          const streams: Array<ReturnType<typeof makeSslStream>> = []
          const connection = yield* PgConnection.make({
            url: Redacted.make(`postgres://test@db.example.com/db?sslmode=${sslmode}`),
            stream: () => {
              const cancel = streams.length > 0
              const stream = makeSslStream(cancel ? "N" : "S", cancel)
              streams.push(stream)
              return stream.socket
            }
          })
          yield* connection.interrupt

          assert.strictEqual(streams.length, 2)
          assert.isDefined(tlsOptions.get(streams[0].socket))
          assert.deepStrictEqual(streams[1].writes, [sslRequest])
          assert.isUndefined(tlsOptions.get(streams[1].socket))
          assert.isTrue(streams[1].socket.destroyed)
        })
    )

    for (const sslmode of ["prefer", "allow"]) {
      it.effect.each([true, { rejectUnauthorized: false }] as const)(
        `explicit ssl=%j prevents sslmode=${sslmode} fallback`,
        (ssl) =>
          Effect.gen(function*() {
            const stream = makeSslStream("N", false)
            const error = yield* Effect.flip(PgConnection.make({
              url: Redacted.make(`postgres://test@db.example.com/db?sslmode=${sslmode}`),
              ssl,
              stream: () => stream.socket
            }))

            assert.deepStrictEqual(stream.writes, [sslRequest])
            assert.strictEqual(error.reason._tag, "ConnectionError")
            assert.strictEqual(error.reason.message, "PgConnection: Server refused TLS")
            assert.isUndefined(tlsOptions.get(stream.socket))
            assert.isTrue(stream.socket.destroyed)
          })
      )
    }
  })

  it.live("preserves an ErrorResponse returned for SSLRequest", () =>
    Effect.scoped(Effect.gen(function*() {
      const { port } = yield* withTcpServer((socket) => {
        socket.once("data", () => {
          socket.end(errorResponse([
            ["S", "FATAL"],
            ["C", "08004"],
            ["M", "TLS is disabled by the proxy"]
          ]))
        })
      })

      const error = yield* Effect.flip(PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test",
        ssl: true
      }))

      assert.strictEqual(error.reason._tag, "ConnectionError")
      assert.strictEqual(error.reason.message, "PgConnection: Failed to negotiate TLS")
      assert.instanceOf(error.reason.cause, Error)
      assert.strictEqual(error.reason.cause.message, "TLS is disabled by the proxy")
    })))

  it.live("rejects SCRAM authentication without server verification", () =>
    Effect.scoped(Effect.gen(function*() {
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            socket.write(authentication(10, Buffer.from("SCRAM-SHA-256\0\0")))
          } else if (tag === "p") {
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const error = yield* Effect.flip(PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test",
        password: Redacted.make("secret")
      }))

      assert.strictEqual(error.reason._tag, "AuthenticationError")
      assert.strictEqual(error.reason.message, "PgConnection: SCRAM exchange did not complete")
    })))

  it.live("rejects incomplete SCRAM when AuthenticationOk is omitted", () =>
    Effect.scoped(Effect.gen(function*() {
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            socket.write(authentication(10, Buffer.from("SCRAM-SHA-256\0\0")))
          } else if (tag === "p") {
            socket.write(Buffer.concat([backendKeyData, readyForQuery]))
          }
        })
      })

      const error = yield* Effect.flip(PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test",
        password: Redacted.make("secret")
      }))

      assert.strictEqual(error.reason._tag, "AuthenticationError")
      assert.strictEqual(error.reason.message, "PgConnection: SCRAM exchange did not complete")
    })))

  describe("channel_binding", () => {
    const derLength = (length: number): Buffer =>
      length < 0x80
        ? Buffer.from([length])
        : length < 0x100
        ? Buffer.from([0x81, length])
        : Buffer.from([0x82, length >> 8, length & 0xff])

    const der = (tag: number, ...parts: ReadonlyArray<Buffer>): Buffer => {
      const body = Buffer.concat(parts)
      return Buffer.concat([Buffer.from([tag]), derLength(body.length), body])
    }

    const makeTlsCertificate = (digest: "sha256" | "sha384" = "sha256") => {
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
      const spki = publicKey.export({ type: "spki", format: "der" })
      // ecdsa-with-SHA256 is 1.2.840.10045.4.3.2 and ecdsa-with-SHA384 is 1.2.840.10045.4.3.3.
      const algorithm = der(
        0x30,
        der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, digest === "sha256" ? 0x02 : 0x03]))
      )
      const subject = der(
        0x30,
        der(0x31, der(0x30, der(0x06, Buffer.from([0x55, 0x04, 0x03])), der(0x0c, Buffer.from("localhost"))))
      )
      const san = der(
        0x30,
        der(0x06, Buffer.from([0x55, 0x1d, 0x11])),
        der(0x04, der(0x30, der(0x82, Buffer.from("localhost")), der(0x87, Buffer.from([127, 0, 0, 1]))))
      )
      const tbs = der(
        0x30,
        der(0xa0, der(0x02, Buffer.from([2]))),
        der(0x02, Buffer.from([1])),
        algorithm,
        subject,
        der(0x30, der(0x17, Buffer.from("250101000000Z")), der(0x17, Buffer.from("491231235959Z"))),
        subject,
        spki,
        der(0xa3, der(0x30, san))
      )
      const signature = sign(digest, tbs, privateKey)
      const certDer = der(0x30, tbs, algorithm, der(0x03, Buffer.from([0]), signature))
      const certPem = `-----BEGIN CERTIFICATE-----\n${
        certDer.toString("base64").replace(/.{1,64}/g, "$&\n")
      }-----END CERTIFICATE-----\n`
      const keyPem = privateKey.export({ type: "pkcs8", format: "pem" })
      const bindingHash = createHash(digest).update(certDer).digest()
      return { certPem, keyPem, bindingHash }
    }

    const withTlsPgServer = Effect.fnUntraced(function*(
      certificate: ReturnType<typeof makeTlsCertificate>,
      onSession: (socket: Tls.TLSSocket) => void
    ) {
      const sockets = new Set<Net.Socket>()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const socket of sockets) socket.destroy()
        })
      )
      return yield* withTcpServer((raw) => {
        sockets.add(raw)
        raw.on("error", () => {})
        raw.once("close", () => sockets.delete(raw))
        raw.once("data", (chunk: Buffer) => {
          if (!chunk.equals(sslRequest)) {
            raw.destroy()
            return
          }
          raw.write(Buffer.from("S"))
          const tlsSocket = new Tls.TLSSocket(raw, {
            isServer: true,
            key: certificate.keyPem,
            cert: certificate.certPem
          })
          sockets.add(tlsSocket)
          tlsSocket.on("error", () => {})
          tlsSocket.once("close", () => sockets.delete(tlsSocket))
          onSession(tlsSocket)
        })
      })
    })

    const parseScramAttributes = (text: string): ReadonlyMap<string, string> => {
      const attributes = new Map<string, string>()
      for (const part of text.split(",")) {
        const separator = part.indexOf("=")
        if (separator > 0) attributes.set(part.slice(0, separator), part.slice(separator + 1))
      }
      return attributes
    }

    const attachScramServer = (
      socket: Tls.TLSSocket,
      options: {
        readonly password: string
        readonly mechanisms: ReadonlyArray<string>
        readonly expectedBindingHash?: Buffer | undefined
        readonly expectedGs2Header?: string | undefined
      }
    ) => {
      const salt = Buffer.from("0123456789abcdef")
      const saltBase64 = salt.toString("base64")
      const iterations = 4096
      let mechanism: string | undefined
      let gs2Header = ""
      let clientFirstBare = ""
      let serverFirst = ""
      let serverNonce = ""

      consumeFrontend(socket, (tag, message) => {
        if (tag === undefined) {
          socket.write(authentication(10, Buffer.from(`${options.mechanisms.join("\0")}\0\0`)))
          return
        }
        if (tag !== "p") return
        if (mechanism === undefined) {
          const nul = message.indexOf(0, 5)
          mechanism = message.subarray(5, nul).toString("utf8")
          const responseLength = message.readInt32BE(nul + 1)
          const initialResponse = responseLength > 0
            ? message.subarray(nul + 5, nul + 5 + responseLength).toString("utf8")
            : ""
          const firstComma = initialResponse.indexOf(",")
          const secondComma = initialResponse.indexOf(",", firstComma + 1)
          gs2Header = initialResponse.slice(0, secondComma + 1)
          if (
            !options.mechanisms.includes(mechanism) ||
            (options.expectedGs2Header !== undefined && gs2Header !== options.expectedGs2Header)
          ) {
            socket.end(errorResponse([["S", "FATAL"], ["C", "28P01"], ["M", `Unexpected ${mechanism} ${gs2Header}`]]))
            return
          }
          clientFirstBare = initialResponse.slice(secondComma + 1)
          const clientNonce = parseScramAttributes(clientFirstBare).get("r") ?? ""
          serverNonce = `${clientNonce}servernonce`
          serverFirst = `r=${serverNonce},s=${saltBase64},i=${iterations}`
          socket.write(authentication(11, Buffer.from(serverFirst)))
          return
        }

        const clientFinal = message.subarray(5).toString("utf8")
        const attributes = parseScramAttributes(clientFinal)
        const c = attributes.get("c")
        const r = attributes.get("r")
        const p = attributes.get("p")
        const expectedC = mechanism === "SCRAM-SHA-256-PLUS"
          ? gs2Header === "p=tls-server-end-point,," && options.expectedBindingHash !== undefined
            ? Buffer.concat([Buffer.from(gs2Header), options.expectedBindingHash]).toString("base64")
            : undefined
          : Buffer.from(gs2Header).toString("base64")
        if (r !== serverNonce || c === undefined || expectedC === undefined || c !== expectedC || p === undefined) {
          socket.end(errorResponse([["S", "FATAL"], ["C", "28P01"], ["M", "SCRAM channel binding check failed"]]))
          return
        }
        const saltedPassword = pbkdf2Sync(options.password, salt, iterations, 32, "sha256")
        const clientKey = createHmac("sha256", saltedPassword).update("Client Key").digest()
        const storedKey = createHash("sha256").update(clientKey).digest()
        const serverKey = createHmac("sha256", saltedPassword).update("Server Key").digest()
        const authMessage = `${clientFirstBare},${serverFirst},c=${c},r=${r}`
        const clientSignature = createHmac("sha256", storedKey).update(authMessage).digest()
        const proof = Buffer.from(p, "base64")
        if (proof.length !== clientSignature.length) {
          socket.end(errorResponse([["S", "FATAL"], ["C", "28P01"], ["M", "password authentication failed"]]))
          return
        }
        const recoveredClientKey = Buffer.alloc(proof.length)
        for (let i = 0; i < proof.length; i++) recoveredClientKey[i] = proof[i] ^ clientSignature[i]
        if (!createHash("sha256").update(recoveredClientKey).digest().equals(storedKey)) {
          socket.end(errorResponse([["S", "FATAL"], ["C", "28P01"], ["M", "password authentication failed"]]))
          return
        }
        const serverSignature = createHmac("sha256", serverKey).update(authMessage).digest("base64")
        socket.write(Buffer.concat([
          authentication(12, Buffer.from(`v=${serverSignature}`)),
          authenticationOk,
          backendKeyData,
          readyForQuery
        ]))
      })
    }

    it.effect.each([
      {
        name: "sslmode=disable",
        url: "postgres://test:secret@localhost/db?sslmode=disable&channel_binding=require",
        message:
          "PgConnection: Channel binding is required but TLS is off. Set sslmode=require in the URL, or the ssl option",
        stream: () => {
          const socket: Duplex = new Duplex({
            read() {},
            write(_chunk: Buffer, _encoding, callback) {
              queueMicrotask(() => socket.push(Buffer.concat([authenticationOk, backendKeyData, readyForQuery])))
              callback()
            }
          })
          return socket
        }
      },
      {
        name: "plaintext TLS fallback",
        url: "postgres://test:secret@localhost/db?sslmode=prefer&channel_binding=require",
        message: "PgConnection: Server refused TLS",
        stream: () => makeSslStream("N", false).socket
      }
    ])("channel_binding=require fails without TLS ($name)", ({ message, stream, url }) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(PgConnection.make({
          url: Redacted.make(url),
          stream
        }))
        assert.strictEqual(error.reason.message, message)
      }))

    it.live.each([
      {
        name: "AuthenticationOk",
        serve: (socket: Tls.TLSSocket) => {
          consumeFrontend(socket, (tag) => {
            if (tag === undefined) socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          })
        }
      },
      {
        name: "cleartext password",
        serve: (socket: Tls.TLSSocket) => {
          consumeFrontend(socket, (tag) => {
            if (tag === undefined) socket.write(authentication(3))
            else if (tag === "p") socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          })
        }
      },
      {
        name: "MD5 password",
        serve: (socket: Tls.TLSSocket) => {
          consumeFrontend(socket, (tag) => {
            if (tag === undefined) socket.write(authentication(5, Buffer.from([1, 2, 3, 4])))
            else if (tag === "p") socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          })
        }
      },
      {
        name: "SCRAM-SHA-256 without PLUS",
        serve: (socket: Tls.TLSSocket) => {
          attachScramServer(socket, {
            password: "secret",
            mechanisms: ["SCRAM-SHA-256"]
          })
        }
      }
    ])(
      "channel_binding=require fails over TLS when authentication is not channel-bound ($name)",
      ({ serve }) =>
        Effect.gen(function*() {
          const cert = makeTlsCertificate()
          const { port } = yield* withTlsPgServer(cert, serve)

          const error = yield* Effect.flip(PgConnection.make({
            url: Redacted.make(`postgres://test:secret@127.0.0.1:${port}/db?sslmode=require&channel_binding=require`),
            ssl: { ca: cert.certPem }
          }))

          assert.strictEqual(error.reason._tag, "AuthenticationError")
          assert.match(error.reason.message, /^PgConnection: Channel binding is required/)
        })
    )

    it.live("channel_binding=require fails through a TLS-terminating proxy", () =>
      Effect.gen(function*() {
        const proxyCert = makeTlsCertificate()
        const backendCert = makeTlsCertificate()
        const { port } = yield* withTlsPgServer(proxyCert, (socket) => {
          attachScramServer(socket, {
            password: "secret",
            mechanisms: ["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"],
            expectedBindingHash: backendCert.bindingHash
          })
        })

        const error = yield* Effect.flip(PgConnection.make({
          url: Redacted.make(`postgres://test:secret@127.0.0.1:${port}/db?sslmode=require&channel_binding=require`),
          ssl: { ca: proxyCert.certPem }
        }))

        assert.strictEqual(error.reason._tag, "AuthenticationError")
      }))

    it.live("channel_binding=require never sends the password after a SCRAM-SHA-256-PLUS offer is withdrawn", () =>
      Effect.gen(function*() {
        const cert = makeTlsCertificate()
        let responses = 0
        const { port } = yield* withTlsPgServer(cert, (socket) => {
          consumeFrontend(socket, (tag) => {
            if (tag === undefined) socket.write(authentication(10, Buffer.from("SCRAM-SHA-256-PLUS\0\0")))
            else if (tag === "p" && ++responses === 1) socket.write(authentication(3))
            else if (tag === "p") socket.end()
          })
        })

        const error = yield* Effect.flip(PgConnection.make({
          url: Redacted.make(`postgres://test:secret@127.0.0.1:${port}/db?channel_binding=require`),
          ssl: { ca: cert.certPem }
        }))

        assert.strictEqual(error.reason.message, "PgConnection: Channel binding is required but not available")
        assert.strictEqual(responses, 1)
      }))

    it.live.each(
      [
        {
          name: "require",
          query: "?channel_binding=require",
          digest: "sha256",
          mechanisms: ["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"],
          expectedGs2Header: "p=tls-server-end-point,,"
        },
        {
          name: "prefer with a SHA-384 certificate",
          query: "?channel_binding=prefer",
          digest: "sha384",
          mechanisms: ["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"],
          expectedGs2Header: "p=tls-server-end-point,,"
        },
        {
          name: "prefer without a server offer",
          query: "?channel_binding=prefer",
          digest: "sha256",
          mechanisms: ["SCRAM-SHA-256"],
          expectedGs2Header: "y,,"
        },
        {
          name: "default",
          query: "",
          digest: "sha256",
          mechanisms: ["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"],
          expectedGs2Header: "n,,"
        },
        {
          name: "disable",
          query: "?channel_binding=disable",
          digest: "sha256",
          mechanisms: ["SCRAM-SHA-256", "SCRAM-SHA-256-PLUS"],
          expectedGs2Header: "n,,"
        }
      ] as const
    )(
      "negotiates channel binding ($name)",
      ({ digest, expectedGs2Header, mechanisms, query }) =>
        Effect.gen(function*() {
          const cert = makeTlsCertificate(digest)
          const { port } = yield* withTlsPgServer(cert, (socket) => {
            attachScramServer(socket, {
              password: "secret",
              mechanisms,
              expectedBindingHash: cert.bindingHash,
              expectedGs2Header
            })
          })

          const connection = yield* PgConnection.make({
            url: Redacted.make(`postgres://test:secret@127.0.0.1:${port}/db${query}`),
            ssl: { ca: cert.certPem }
          })

          assert.strictEqual(connection.processId, 1234)
        })
    )
  })

  it.live("lets URL query host and port override the authority", () =>
    Effect.scoped(Effect.gen(function*() {
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const connection = yield* PgConnection.make({
        url: Redacted.make(`postgres://test@invalid.invalid:1/db?host=127.0.0.1&port=${port}`)
      })

      assert.strictEqual(connection.processId, 1234)
    })))

  it.effect("treats URL connect_timeout=0 as no timeout", () =>
    Effect.scoped(Effect.gen(function*() {
      let sendReady: (() => void) | undefined
      let signalStartup!: () => void
      const startup = new Promise<void>((resolve) => {
        signalStartup = resolve
      })
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            sendReady = () => socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
            signalStartup()
          }
        })
      })

      const fiber = yield* PgConnection.make({
        url: Redacted.make(`postgres://test@127.0.0.1:${port}/db?connect_timeout=0`)
      }).pipe(Effect.forkScoped)
      yield* Effect.promise(() => startup)
      yield* TestClock.adjust("6 seconds")
      sendReady!()

      const connection = yield* Fiber.join(fiber)
      assert.strictEqual(connection.processId, 1234)
    })))

  it.live("classifies startup SQLSTATE errors with the shared table", () =>
    Effect.scoped(Effect.gen(function*() {
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            socket.end(errorResponse([
              ["S", "ERROR"],
              ["C", "23505"],
              ["M", "duplicate key value violates unique constraint"],
              ["n", "  users_email_key  "]
            ]))
          }
        })
      })

      const error = yield* Effect.flip(PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test"
      }))

      assert.strictEqual(error.reason._tag, "UniqueViolation")
      if (error.reason._tag === "UniqueViolation") {
        assert.strictEqual(error.reason.constraint, "users_email_key")
      }
    })))

  for (
    const [severity, fields] of [
      ["FATAL", [["S", "FATAL"]]],
      ["PANIC", [["S", "PANIK"], ["V", "PANIC"]]]
    ] as const
  ) {
    it.live(`fails the query and closes the socket on ${severity} without waiting for the server`, () =>
      Effect.gen(function*() {
        let closed!: Promise<void>
        const { port } = yield* withTcpServer((socket) => {
          consumeFrontend(socket, (tag) => {
            if (tag === undefined) {
              socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
            } else if (tag === "S") {
              closed = new Promise<void>((resolve) => socket.once("close", resolve))
              socket.write(errorResponse([
                ...fields,
                ["C", "25P04"],
                ["M", "terminating connection due to transaction timeout"]
              ]))
            }
          })
        })
        const connection = yield* PgConnection.make({ host: "127.0.0.1", port, username: "test" })

        const error = yield* Effect.flip(connection.query("SELECT pg_sleep(1)"))

        assert.strictEqual(error.reason._tag, "UnknownError")
        assert.strictEqual(error.reason.message, "PgConnection: Query failed")
        assert.instanceOf(error.reason.cause, Error)
        assert.strictEqual(error.reason.cause.message, "terminating connection due to transaction timeout")
        assert.strictEqual((error.reason.cause as { readonly code?: string }).code, "25P04")
        yield* Effect.promise(() => closed)
      }))
  }

  it.live("sends Terminate when the connection scope closes", () =>
    Effect.scoped(Effect.gen(function*() {
      let signalTerminate!: (message: Buffer) => void
      const terminated = new Promise<Buffer>((resolve) => {
        signalTerminate = resolve
      })
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          } else if (tag === "X") {
            signalTerminate(message)
          }
        })
      })

      yield* Effect.scoped(PgConnection.make({ host: "127.0.0.1", port, username: "test" }))
      const message = yield* Effect.promise(() => terminated)

      assert.strictEqual(message.toString("hex"), "5800000004")
    })))

  it.live("destroys the socket after Terminate when the peer withholds FIN", () =>
    Effect.gen(function*() {
      let signalTerminate!: (message: Buffer) => void
      const terminated = new Promise<Buffer>((resolve) => {
        signalTerminate = resolve
      })
      const sockets: Array<Net.Socket> = []
      const { port } = yield* withTcpServer((socket) => {
        socket.allowHalfOpen = true
        sockets.push(socket)
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          } else if (tag === "X") {
            signalTerminate(message)
          }
        })
      })
      // Destroy both ends even when the assertion fails, before closing the server.
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const socket of sockets) socket.destroy()
        })
      )
      const original = Net.connect
      let client!: Net.Socket
      let closed!: Promise<void>
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(Net, "connect").mockImplementation(
            ((options: Net.NetConnectOpts) => {
              const socket = original(options)
              if ("port" in options && options.port === port) {
                client = socket
                sockets.push(socket)
                closed = new Promise<void>((resolve) => socket.once("close", resolve))
              }
              return socket
            }) as typeof Net.connect
          )
        ),
        (spy) => Effect.sync(() => spy.mockRestore())
      )

      yield* Effect.scoped(PgConnection.make({ host: "127.0.0.1", port, username: "test" }))
      const message = yield* Effect.promise(() => terminated).pipe(Effect.timeout("2 seconds"))
      assert.strictEqual(message.toString("hex"), "5800000004")
      // Stay below the backstop: a successful flush must retire the socket promptly.
      const close = yield* Effect.promise(() => closed).pipe(Effect.timeoutOption("500 millis"))
      assert.isTrue(Option.isSome(close), "client socket did not close after flushing Terminate")
      assert.isTrue(client.destroyed)
    }), { concurrent: false })

  it.live("authenticates with a cleartext password request", () =>
    Effect.scoped(Effect.gen(function*() {
      let password: string | undefined
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            socket.write(authentication(3))
          } else if (tag === "p") {
            password = message.subarray(5, -1).toString()
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const connection = yield* PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test",
        password: Redacted.make("secret")
      })

      assert.strictEqual(connection.processId, 1234)
      assert.strictEqual(password, "secret")
    })))

  it.live("resolves a password Effect for each connection", () =>
    Effect.gen(function*() {
      const passwords: Array<string> = []
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            socket.write(authentication(3))
          } else if (tag === "p") {
            passwords.push(message.subarray(5, -1).toString())
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })
      let calls = 0
      const acquire = PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test",
        password: Effect.sync(() => Redacted.make(`secret-${++calls}`))
      })

      yield* Effect.scoped(acquire)
      yield* acquire

      assert.strictEqual(calls, 2)
      assert.deepStrictEqual(passwords, ["secret-1", "secret-2"])
    }))

  it.live("authenticates with an MD5 password request", () =>
    Effect.scoped(Effect.gen(function*() {
      let password: string | undefined
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            socket.write(authentication(5, Buffer.from([1, 2, 3, 4])))
          } else if (tag === "p") {
            password = message.subarray(5, -1).toString()
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const connection = yield* PgConnection.make({
        host: "127.0.0.1",
        port,
        username: "test",
        password: Redacted.make("secret")
      })

      assert.strictEqual(connection.processId, 1234)
      assert.strictEqual(password, "md5594f15006e55e17dff918116ee00778f")
    })))

  it.live("uses a caller-supplied stream factory", () =>
    Effect.scoped(Effect.gen(function*() {
      let streamCalls = 0
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const connection = yield* PgConnection.make({
        host: "invalid.invalid",
        port: 1,
        username: "test",
        stream: () => {
          streamCalls++
          return Net.connect({ host: "127.0.0.1", port })
        }
      })

      assert.strictEqual(connection.processId, 1234)
      assert.strictEqual(streamCalls, 1)
    })))

  it.live("derives a unix socket path from a slash-prefixed host", () =>
    Effect.scoped(Effect.gen(function*() {
      const { directory } = yield* withUnixServer((socket) => {
        consumeFrontend(socket, (tag) => {
          if (tag === undefined) {
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const connection = yield* PgConnection.make({ host: directory, username: "test" })

      assert.strictEqual(connection.processId, 1234)
    })))

  it.live("lets explicit fields override URL connection and startup values", () =>
    Effect.scoped(Effect.gen(function*() {
      let parameters: ReadonlyMap<string, string> | undefined
      const { port } = yield* withTcpServer((socket) => {
        consumeFrontend(socket, (tag, message) => {
          if (tag === undefined) {
            parameters = startupParameters(message)
            socket.write(Buffer.concat([authenticationOk, backendKeyData, readyForQuery]))
          }
        })
      })

      const connection = yield* PgConnection.make({
        url: Redacted.make("postgres://url-user@invalid.invalid:1/url-db?application_name=url-app"),
        host: "127.0.0.1",
        port,
        username: "explicit-user",
        database: "explicit-db",
        applicationName: "explicit-app"
      })

      assert.strictEqual(connection.processId, 1234)
      assert.strictEqual(parameters!.get("user"), "explicit-user")
      assert.strictEqual(parameters!.get("database"), "explicit-db")
      assert.strictEqual(parameters!.get("application_name"), "explicit-app")
      assert.strictEqual(parameters!.get("client_encoding"), "UTF8")
    })))
})
