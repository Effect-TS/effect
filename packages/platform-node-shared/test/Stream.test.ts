import * as NodeStream from "@effect/platform-node-shared/NodeStream"
import { assert, describe, it } from "@effect/vitest"
import { Array, Channel, Chunk, Fiber, identity, pipe, Stream } from "effect"
import * as Effect from "effect/Effect"
import { Duplex, PassThrough, Readable, Transform } from "stream"
import { vi } from "vitest"
import { createGzip, createUnzip } from "zlib"

describe("Stream", () => {
  describe("toUint8Array", () => {
    it.effect("concatenates many chunks once in order at the byte limit", () =>
      Effect.gen(function*() {
        const bytes = Array.range(0, 63)
        const stream = Readable.from(bytes.map((byte) => Buffer.from([byte])))
        const concat = vi.spyOn(Buffer, "concat")
        try {
          const result = yield* NodeStream.toUint8Array(() => stream, { onFailure: identity, maxBytes: bytes.length })
          assert.deepEqual([...result], bytes)
          assert.strictEqual(concat.mock.calls.length, 1)
        } finally {
          concat.mockRestore()
        }
      }))

    it.effect("returns fresh buffers and releases listeners after reading", () =>
      Effect.gen(function*() {
        const empty = yield* NodeStream.toUint8Array(() => Readable.from([]), { onFailure: identity })
        assert.deepEqual(empty, Buffer.alloc(0))

        const chunk = Buffer.from([1, 2])
        const stream = Readable.from([chunk])
        const result = yield* NodeStream.toUint8Array(() => stream, { onFailure: identity })
        chunk.fill(0)
        assert.isTrue(Buffer.isBuffer(result))
        assert.deepEqual(result, Buffer.from([1, 2]))
        assert.strictEqual(stream.listenerCount("data"), 0)
        assert.doesNotThrow(() => stream.emit("error", new Error("late")))
      }))

    it.effect("copies chunks the producer reuses", () =>
      Effect.gen(function*() {
        const stream = new PassThrough()
        const fiber = yield* Effect.fork(NodeStream.toUint8Array(() => stream, { onFailure: identity }))
        yield* Effect.yieldNow()
        const chunk = Buffer.from([1])
        yield* Effect.async<void>((resume) => {
          stream.write(chunk, () => resume(Effect.void))
        })
        chunk[0] = 2
        stream.end(chunk)
        const result = yield* Fiber.join(fiber)
        assert.deepEqual([...result], [1, 2])
      }))

    it.effect("fails and releases listeners when chunks together exceed maxBytes", () =>
      Effect.gen(function*() {
        const stream = new PassThrough()
        stream.write(Buffer.from([1, 2]))
        const error = yield* Effect.flip(NodeStream.toUint8Array(() => stream, { onFailure: String, maxBytes: 1 }))
        assert.strictEqual(error, "Error: maxBytes exceeded")
        assert.strictEqual(stream.listenerCount("data"), 0)
        assert.strictEqual(stream.listenerCount("end"), 0)
      }))

    it.effect("maps stream errors", () =>
      Effect.gen(function*() {
        const cause = new Error("read failed")
        const error = yield* Effect.flip(NodeStream.toUint8Array(
          () =>
            new Readable({
              read() {
                this.destroy(cause)
              }
            }),
          { onFailure: identity }
        ))
        assert.strictEqual(error, cause)
      }))
  })

  it("should read a stream", () =>
    Effect.gen(function*() {
      const stream = NodeStream.fromReadable<"error", string>(() => Readable.from(["a", "b", "c"]), () => "error")
      const items = yield* Stream.runCollect(stream)
      assert.deepEqual(
        Chunk.toReadonlyArray(items),
        ["a", "b", "c"]
      )
    }).pipe(Effect.runPromise))

  it("fromDuplex", () =>
    Effect.gen(function*() {
      const channel = NodeStream.fromDuplex<never, "error", string>(
        () =>
          new Transform({
            transform(chunk, _encoding, callback) {
              callback(null, chunk.toString().toUpperCase())
            }
          }),
        () => "error"
      )

      const items = yield* pipe(
        Stream.make("a", "b", "c"),
        Stream.pipeThroughChannelOrFail(channel),
        Stream.decodeText(),
        Stream.mkString,
        Stream.runCollect
      )

      assert.deepEqual(
        Chunk.toReadonlyArray(items),
        ["ABC"]
      )
    }).pipe(Effect.runPromise))

  it("fromDuplex failure", () =>
    Effect.gen(function*() {
      const channel = NodeStream.fromDuplex<never, "error", string>(
        () =>
          new Transform({
            transform(_chunk, _encoding, callback) {
              callback(new Error())
            }
          }),
        () => "error"
      )

      const result = yield* pipe(
        Stream.make("a", "b", "c"),
        Stream.pipeThroughChannelOrFail(channel),
        Stream.runDrain,
        Effect.flip
      )

      assert.strictEqual(result, "error")
    }).pipe(Effect.runPromise))

  it("pipeThroughDuplex", () =>
    Effect.gen(function*() {
      const result = yield* pipe(
        Stream.make("a", "b", "c"),
        NodeStream.pipeThroughDuplex(
          () =>
            new Transform({
              transform(chunk, _encoding, callback) {
                callback(null, chunk.toString().toUpperCase())
              }
            }),
          () => "error" as const
        ),
        Stream.decodeText(),
        Stream.mkString,
        Stream.runCollect
      )

      assert.deepEqual(
        Chunk.toReadonlyArray(result),
        ["ABC"]
      )
    }).pipe(Effect.runPromise))

  it("pipeThroughDuplex write error", () =>
    Effect.gen(function*() {
      const result = yield* pipe(
        Stream.make("a", "b", "c"),
        NodeStream.pipeThroughDuplex(
          () =>
            new Duplex({
              read() {
              },
              write(_chunk, _encoding, callback) {
                callback(new Error())
              }
            }),
          () => "error" as const
        ),
        Stream.runDrain,
        Effect.flip
      )

      assert.strictEqual(result, "error")
    }).pipe(Effect.runPromise))

  it("pipeThroughSimple", () =>
    Effect.gen(function*() {
      const result = yield* pipe(
        Stream.make("a", Buffer.from("b"), "c"),
        NodeStream.pipeThroughSimple(
          () =>
            new Transform({
              transform(chunk, _encoding, callback) {
                callback(null, chunk.toString().toUpperCase())
              }
            })
        ),
        Stream.decodeText(),
        Stream.mkString,
        Stream.runCollect
      )

      assert.deepEqual(
        Chunk.toReadonlyArray(result),
        ["ABC"]
      )
    }).pipe(Effect.runPromise))

  it("fromDuplex should work with node:zlib", () =>
    Effect.gen(function*() {
      const text = "abcdefg1234567890"
      const encoder = new TextEncoder()
      const input = encoder.encode(text)
      const stream = NodeStream.fromReadable<"error", Uint8Array>(() => Readable.from([input]), () => "error")
      const deflate = NodeStream.fromDuplex<"error", "error", Uint8Array>(() => createGzip(), () => "error")
      const inflate = NodeStream.fromDuplex<never, "error", Uint8Array>(() => createUnzip(), () => "error")
      const channel = Channel.pipeToOrFail(deflate, inflate)
      const items = yield* pipe(
        stream,
        Stream.pipeThroughChannelOrFail(channel),
        Stream.decodeText(),
        Stream.mkString,
        Stream.runCollect
      )
      assert.deepEqual(Chunk.toReadonlyArray(items), [text])
    }).pipe(Effect.runPromise))

  it("toReadable roundtrip", () =>
    Effect.gen(function*() {
      const stream = Stream.range(0, 10000).pipe(
        Stream.map((n) => String(n))
      )
      const readable = yield* NodeStream.toReadable(stream)
      const outStream = NodeStream.fromReadable<"error", Uint8Array>(() => readable, () => "error")
      const items = yield* pipe(
        outStream,
        Stream.decodeText(),
        Stream.runCollect
      )
      assert.strictEqual(Chunk.join(items, ""), Array.range(0, 10000).join(""))
    }).pipe(Effect.runPromise))

  it.effect("toReadable with error", () =>
    Effect.gen(function*() {
      const stream = Stream.fail("error")
      const readable = yield* NodeStream.toReadable(stream)
      const error = yield* NodeStream.fromReadable<unknown, Uint8Array>(
        () => readable,
        identity
      ).pipe(
        Stream.runDrain,
        Effect.flip
      )
      assert.deepEqual(error, "error")
    }))
})
