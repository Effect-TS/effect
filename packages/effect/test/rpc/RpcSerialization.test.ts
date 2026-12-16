import { afterEach, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import { SchemaBinary } from "effect/encoding"
import { HttpRouter } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { Rpc, RpcClient, RpcGroup, type RpcMessage, RpcSchema, RpcSerialization, RpcServer } from "effect/rpc"
import { Assert } from "effect/testing"

const responseExitSuccess = (requestId: string | number, value: unknown) => ({
  _tag: "Exit",
  requestId,
  exit: {
    _tag: "Success",
    value
  }
})

const objectPrototype = Object.prototype as Record<string, unknown>

const polluteObjectPrototype = (key: string, value: unknown) => {
  Object.defineProperty(objectPrototype, key, {
    configurable: true,
    value
  })
}

const decodeJsonRpcSuccess = () =>
  RpcSerialization.jsonRpc().makeUnsafe().decode("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":\"ok\"}")

const expectedJsonRpcSuccess = [{
  _tag: "Exit",
  requestId: 1,
  exit: {
    _tag: "Success",
    value: "ok"
  }
}]

const assertMaxBufferSizeExceeded = (f: () => unknown, maxBufferSize: number) => {
  try {
    f()
    Assert.fail("Expected MaxBufferSizeExceeded")
  } catch (error) {
    Assert.instanceOf(error, RpcSerialization.MaxBufferSizeExceeded)
    Assert.strictEquals(error.maxBufferSize, maxBufferSize)
  }
}

// A hole codec that is observably different from `Schema.toCodecJson`: every
// hole is JSON-lowered and then written as a JSON string. Anything that still
// hardcodes `Schema.toCodecJson` fails to round-trip against it.
const codecForJsonString =
  (<S extends Schema.Top>(schema: S) =>
    Schema.fromJsonString(Schema.toCodecJson(schema as any))) as RpcSerialization.CodecFor

const serialization: RpcSerialization.RpcSerialization["Service"] = RpcSerialization.RpcSerialization.of({
  ...RpcSerialization.ndjson,
  codecFor: codecForJsonString
})

const layerSerialization = Layer.succeed(RpcSerialization.RpcSerialization)(serialization)

class EchoError extends Schema.Error<EchoError>("EchoError")({
  at: Schema.Date
}) {}

const Rpcs = RpcGroup.make(
  Rpc.make("Echo", { payload: { value: Schema.String }, success: Schema.String }),
  Rpc.make("Counts", { payload: { to: Schema.Number }, success: RpcSchema.Stream(Schema.Number, Schema.Never) }),
  Rpc.make("Fail", { payload: {}, success: Schema.Void, error: EchoError }),
  Rpc.make("Boom", { payload: {}, success: Schema.Void })
)

const failedAt = new Date(0)

const Handlers = Rpcs.toLayer({
  Echo: ({ value }) => Effect.succeed(`${value}!`),
  Counts: ({ to }) => Stream.range(1, to),
  Fail: () => Effect.fail(new EchoError({ at: failedAt })),
  Boom: () => Effect.die("boom")
})

const makeServer = (serialization: Layer.Layer<RpcSerialization.RpcSerialization>) =>
  RpcServer.layerHttp({
    group: Rpcs,
    path: "/rpc",
    protocol: "http"
  }).pipe(
    Layer.provide(Handlers),
    Layer.provide(serialization)
  )

const makeClient = Effect.fnUntraced(function*(
  serialization: Layer.Layer<RpcSerialization.RpcSerialization> = layerSerialization
) {
  const requests: Array<string> = []
  const { dispose, handler } = HttpRouter.toWebHandler(makeServer(serialization))
  yield* Effect.addFinalizer(() => Effect.promise(dispose))

  const httpClient = HttpClient.make((request) => {
    const raw = (request.body as any).body as Uint8Array | string
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw)
    requests.push(text)
    return Effect.map(
      Effect.promise(() => handler(new Request("http://test/rpc", { method: "POST", body: text }))),
      (response) => HttpClientResponse.fromWeb(request, response)
    )
  })

  const client = yield* RpcClient.make(Rpcs).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({ url: "http://test/rpc" }).pipe(
        Layer.provide(serialization),
        Layer.provide(Layer.succeed(HttpClient.HttpClient)(httpClient))
      )
    )
  )

  return { client, requests } as const
})

const BinaryServer = RpcServer.layerHttp({
  group: Rpcs,
  path: "/rpc",
  protocol: "http"
}).pipe(
  Layer.provide(Handlers),
  Layer.provide(RpcSerialization.layerSchemaBinary())
)

const makeBinaryClient = Effect.fnUntraced(function*() {
  const { dispose, handler } = HttpRouter.toWebHandler(BinaryServer)
  yield* Effect.addFinalizer(() => Effect.promise(dispose))

  const httpClient = HttpClient.make((request) => {
    const body = (request.body as any).body as Uint8Array
    return Effect.map(
      Effect.promise(() =>
        handler(new Request("http://test/rpc", { method: "POST", body: new Uint8Array(body).buffer }))
      ),
      (response) => HttpClientResponse.fromWeb(request, response)
    )
  })

  return yield* RpcClient.make(Rpcs).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({ url: "http://test/rpc" }).pipe(
        Layer.provide(RpcSerialization.layerSchemaBinary()),
        Layer.provide(Layer.succeed(HttpClient.HttpClient)(httpClient))
      )
    )
  )
})

const uvarint = (value: number): Uint8Array => {
  const bytes: Array<number> = []
  while (value >= 0x80) {
    bytes.push((value & 0x7f) | 0x80)
    value = Math.floor(value / 0x80)
  }
  bytes.push(value)
  return Uint8Array.from(bytes)
}

describe("RpcSerialization", () => {
  for (
    const [name, serialization] of [
      ["jsonRpc", RpcSerialization.jsonRpc()],
      ["ndJsonRpc", RpcSerialization.ndJsonRpc()]
    ] as const
  ) {
    describe(`${name} cause roundtrips`, () => {
      const failure = { _tag: "Fail", error: { code: -32021, message: "Missing capability" } } as const
      const defect = { _tag: "Die", defect: { message: "boom" } } as const
      const interrupt = { _tag: "Interrupt", fiberId: 42 } as const

      it.each(
        [
          ["typed failure", [failure]],
          ["defect", [defect]],
          ["interruption", [interrupt]],
          ["mixed causes", [failure, defect, interrupt]],
          ["empty cause", []]
        ] as const
      )("preserves %s", (_name, cause) => {
        const response: RpcMessage.ResponseExitEncoded = {
          _tag: "Exit",
          requestId: 1,
          exit: { _tag: "Failure", cause }
        }
        const encoded = serialization.makeUnsafe().encode(response)
        Assert.defined(encoded)
        Assert.equals(serialization.makeUnsafe().decode(encoded!), [response])
      })

      it("encodes a protocol defect as an internal error without a request id", () => {
        const response: RpcMessage.ResponseDefectEncoded = {
          _tag: "Defect",
          defect: { message: "protocol failed" }
        }
        const encoded = serialization.makeUnsafe().encode(response)
        Assert.defined(encoded)
        Assert.equals(JSON.parse(encoded as string), {
          jsonrpc: "2.0",
          id: null,
          error: { _tag: "Defect", code: -32603, message: "Internal error", data: { message: "protocol failed" } }
        })
        Assert.equals(serialization.makeUnsafe().decode(encoded!), [response])
      })
    })
  }

  it.each(
    [
      ["Ack", 0],
      ["Ack", ""],
      ["Interrupt", 0],
      ["Interrupt", ""]
    ] as const
  )("jsonRpc preserves %s requestId %j", (_tag, requestId) => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const encoded = JSON.stringify({
      jsonrpc: "2.0",
      method: `@effect/rpc/${_tag}`,
      params: { requestId }
    })

    Assert.equals(parser.decode(encoded), [{ _tag, requestId }])
  })

  it.each(
    [
      ["jsonRpc", RpcSerialization.jsonRpc({ controlMessages: false }), ""],
      ["ndJsonRpc", RpcSerialization.ndJsonRpc({ controlMessages: false }), "\n"]
    ] as const
  )("%s decodes control methods as notifications when controlMessages is false", (_, serialization, delimiter) => {
    const parser = serialization.makeUnsafe()
    const encoded = JSON.stringify({ jsonrpc: "2.0", method: "@effect/rpc/Eof" }) + delimiter

    Assert.equals(parser.decode(encoded), [{
      _tag: "Request",
      id: "",
      tag: "@effect/rpc/Eof",
      payload: null,
      headers: [],
      isNotification: true
    }])
  })

  describe("jsonRpc inherited properties", { concurrent: false }, () => {
    afterEach(() => {
      delete objectPrototype["method"]
      delete objectPrototype["error"]
      delete objectPrototype["chunk"]
    })

    it("decodes a success response with a clean prototype", () => {
      Assert.equals(decodeJsonRpcSuccess(), expectedJsonRpcSuccess)
    })

    it("ignores an inherited method", () => {
      polluteObjectPrototype("method", "attacker.evil")
      Assert.equals(decodeJsonRpcSuccess(), expectedJsonRpcSuccess)
    })

    it("ignores an inherited defect error", () => {
      polluteObjectPrototype("error", { _tag: "Defect", data: "pwn" })
      Assert.equals(decodeJsonRpcSuccess(), expectedJsonRpcSuccess)
    })

    it("ignores an inherited chunk marker", () => {
      polluteObjectPrototype("chunk", true)
      Assert.equals(decodeJsonRpcSuccess(), expectedJsonRpcSuccess)
    })

    it("ignores an inherited exit error", () => {
      polluteObjectPrototype("error", { _tag: "Cause", data: [] })
      Assert.equals(decodeJsonRpcSuccess(), expectedJsonRpcSuccess)
    })

    it("reports a value whose only method is inherited as an invalid message", () => {
      polluteObjectPrototype("method", "attacker.evil")
      const errors: Array<unknown> = []
      const parser = RpcSerialization.jsonRpc().makeUnsafe({ onDecodeError: (error) => errors.push(error) })
      Assert.equals(parser.decode("{\"id\":5}"), [])
      Assert.strictEquals(errors.length, 1)
      Assert.instanceOf(errors[0], RpcSerialization.JsonRpcDecodeError)
    })
  })

  it("json decode keeps array payloads flat", () => {
    const parser = RpcSerialization.json.makeUnsafe()
    const decoded = parser.decode("[1,2,3]")
    Assert.strictEquals(decoded.length, 3)
    Assert.equals(decoded, [1, 2, 3])
  })

  it("json decode wraps non-array payloads", () => {
    const parser = RpcSerialization.json.makeUnsafe()
    const decoded = parser.decode("{\"a\":1}")
    Assert.strictEquals(decoded.length, 1)
    Assert.equals(decoded, [{ a: 1 }])
  })

  it("ndjson fails when an unterminated frame exceeds maxBufferSize", () => {
    const parser = RpcSerialization.makeNdjson({ maxBufferSize: 4 }).makeUnsafe()

    Assert.equals(parser.decode("12"), [])
    Assert.equals(parser.decode("34"), [])
    assertMaxBufferSizeExceeded(() => parser.decode("5"), 4)
  })

  it("ndjson allows an unbounded incomplete frame", () => {
    const parser = RpcSerialization.makeNdjson({ maxBufferSize: "unbounded" }).makeUnsafe()

    Assert.equals(parser.decode("x".repeat(1024)), [])
  })

  it("ndjson decodes a multibyte character split across byte chunks", () => {
    const parser = RpcSerialization.ndjson.makeUnsafe()
    const message = { value: "\u20ac" }
    const encoded = parser.encode(message)
    Assert.ok(typeof encoded === "string")
    const bytes = new TextEncoder().encode(encoded)
    const split = bytes.indexOf(0xe2) + 1

    Assert.equals(parser.decode(bytes.slice(0, split)), [])
    Assert.equals(parser.decode(bytes.slice(split)), [message])
  })

  it("ndjson uses the application/x-ndjson content type", () => {
    Assert.strictEquals(RpcSerialization.makeNdjson().contentType, "application/x-ndjson")
    Assert.strictEquals(RpcSerialization.ndjson.contentType, "application/x-ndjson")
  })

  it("ndjson fails with NdjsonDecodeError and a SyntaxError cause for a malformed non-empty line", () => {
    const parser = RpcSerialization.ndjson.makeUnsafe()

    let error: unknown
    try {
      parser.decode("{\"id\":1}\nnot json\n{\"id\":2}\n")
    } catch (cause) {
      error = cause
    }
    Assert.instanceOf(error, RpcSerialization.NdjsonDecodeError)
    Assert.strictEquals(error._tag, "NdjsonDecodeError")
    Assert.instanceOf(error.cause, SyntaxError)
  })

  it.each(["\n", "\r\n"])("ndjson skips blank lines with %j line endings", (newline) => {
    const parser = RpcSerialization.ndjson.makeUnsafe()

    Assert.equals(parser.decode(`${newline}{"id":1}${newline}${newline}{"id":2}${newline}`), [
      { id: 1 },
      { id: 2 }
    ])
  })

  it("ndjson decodes the next frame after a malformed frame that ended inside a multibyte character", () => {
    const parser = RpcSerialization.ndjson.makeUnsafe()

    // A malformed line, then the first byte of a two-byte character.
    Assert.throws(() => parser.decode(new Uint8Array([123, 10, 195])), RpcSerialization.NdjsonDecodeError)
    Assert.equals(parser.decode(new TextEncoder().encode("{\"ok\":true}\n")), [{ ok: true }])
  })

  it.effect("layerNdjsonWith forwards maxBufferSize to its decoder", () =>
    Effect.gen(function*() {
      const serialization = yield* RpcSerialization.RpcSerialization
      const parser = serialization.makeUnsafe()

      Assert.equals(parser.decode("12"), [])
      Assert.equals(parser.decode("34"), [])
      assertMaxBufferSizeExceeded(() => parser.decode("5"), 4)
    }).pipe(
      Effect.provide(RpcSerialization.layerNdjsonWith({ maxBufferSize: 4 }))
    ))

  it("ndJsonRpc forwards maxBufferSize to its ndjson framing parser", () => {
    const parser = RpcSerialization.ndJsonRpc({ maxBufferSize: 4 }).makeUnsafe()

    Assert.equals(parser.decode("12"), [])
    Assert.equals(parser.decode("34"), [])
    Assert.throws(() => parser.decode("5"), RpcSerialization.MaxBufferSizeExceeded)
  })

  it("jsonRpc encodes a non-batched single response array as an object", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const decoded = parser.decode("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"users.get\"}")
    Assert.strictEquals(decoded.length, 1)

    const encoded = parser.encode([responseExitSuccess("1", { id: 1 })])
    Assert.ok(encoded !== undefined)

    const message = JSON.parse(encoded as string)
    Assert.isFalse(Array.isArray(message))
    Assert.equals(message, {
      jsonrpc: "2.0",
      id: "1",
      result: {
        id: 1
      }
    })
  })

  it("jsonRpc encodes batched responses as an array", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const decoded = parser.decode(
      "[{\"jsonrpc\":\"2.0\",\"id\":\"1\",\"method\":\"users.get\"},{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"users.list\"}]"
    )
    Assert.strictEquals(decoded.length, 2)

    const encoded = parser.encode([
      responseExitSuccess("1", "one"),
      responseExitSuccess(2, "two")
    ])
    console.log(encoded)
    Assert.ok(encoded !== undefined)

    const message = JSON.parse(encoded as string)
    Assert.isTrue(Array.isArray(message))
    Assert.equals(message, [
      {
        jsonrpc: "2.0",
        id: "1",
        result: "one"
      },
      {
        jsonrpc: "2.0",
        id: 2,
        result: "two"
      }
    ])
  })

  it("jsonRpc emits stream chunks of a batched request immediately", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    parser.decode(
      "[{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"users.stream\"},{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"users.get\"}]"
    )

    const chunk = parser.encode({ _tag: "Chunk", requestId: 1, values: ["a"] })
    Assert.equals(JSON.parse(chunk as string), { jsonrpc: "2.0", chunk: true, id: 1, result: ["a"] })
    Assert.isUndefined(parser.encode(responseExitSuccess(1, null)))
    const exits = parser.encode(responseExitSuccess(2, "two"))
    Assert.equals(JSON.parse(exits as string), [
      { jsonrpc: "2.0", id: 1, result: null },
      { jsonrpc: "2.0", id: 2, result: "two" }
    ])
  })

  it("jsonRpc preserves id 0 across decode and encode", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const decoded = parser.decode("{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"users.get\"}")
    Assert.equals(decoded, [{
      _tag: "Request",
      id: 0,
      tag: "users.get",
      payload: null,
      headers: []
    }])

    const encoded = parser.encode({
      _tag: "Request",
      id: 0,
      tag: "users.get",
      payload: null,
      headers: []
    })
    Assert.strictEquals(
      encoded,
      "{\"jsonrpc\":\"2.0\",\"method\":\"users.get\",\"params\":null,\"id\":0}"
    )
  })

  it("jsonRpc maps null id to internal notification sentinel", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const decoded = parser.decode("{\"jsonrpc\":\"2.0\",\"id\":null,\"method\":\"users.get\"}")
    Assert.equals(decoded, [{
      _tag: "Request",
      id: "",
      tag: "users.get",
      payload: null,
      headers: []
    }])
  })

  it("jsonRpc skips non-objects in a batch without losing requests", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()

    Assert.equals(parser.decode("null"), [])
    Assert.equals(parser.decode("7"), [])
    Assert.equals(
      parser.decode(
        "[null,{\"jsonrpc\":\"2.0\",\"method\":1},{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"users.get\"}]"
      ),
      [{
        _tag: "Request",
        id: "",
        tag: 1,
        isNotification: true,
        payload: null,
        headers: []
      }, {
        _tag: "Request",
        id: 2,
        tag: "users.get",
        payload: null,
        headers: []
      }]
    )
  })

  it("ndJsonRpc keeps requests that share a chunk with a value that is not a message", () => {
    const parser = RpcSerialization.ndJsonRpc().makeUnsafe()

    Assert.equals(parser.decode("null\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"users.get\"}\n"), [{
      _tag: "Request",
      id: 2,
      tag: "users.get",
      payload: null,
      headers: []
    }])
  })

  it("jsonRpc preserves empty string id across decode and encode", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const decoded = parser.decode("{\"jsonrpc\":\"2.0\",\"id\":\"\",\"method\":\"users.get\"}")
    Assert.equals(decoded, [{
      _tag: "Request",
      id: "",
      tag: "users.get",
      payload: null,
      headers: []
    }])

    const encoded = parser.encode({
      _tag: "Request",
      id: "",
      tag: "users.get",
      payload: null,
      headers: []
    })
    Assert.strictEquals(
      encoded,
      "{\"jsonrpc\":\"2.0\",\"method\":\"users.get\",\"params\":null,\"id\":\"\"}"
    )
  })

  it("jsonRpc decodes standard error objects as typed failures", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const error = { code: -32021, message: "Missing capability", data: { requiredCapabilities: {} } }

    Assert.equals(
      parser.decode(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error
      })),
      [{
        _tag: "Exit",
        requestId: 1,
        exit: {
          _tag: "Failure",
          cause: [{ _tag: "Fail", error }]
        }
      }]
    )
  })

  it("jsonRpc encodes a notification without an id", () => {
    const parser = RpcSerialization.jsonRpc().makeUnsafe()
    const decoded = parser.decode("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}")
    Assert.equals(decoded, [{
      _tag: "Request",
      id: "",
      tag: "notifications/message",
      payload: null,
      headers: [],
      isNotification: true
    }])

    const encoded = parser.encode({
      _tag: "Request",
      id: "",
      tag: "notifications/message",
      payload: { level: "info" },
      headers: [["x-test", "value"]],
      traceId: "trace",
      spanId: "span",
      sampled: true,
      isNotification: true
    })
    Assert.strictEquals(
      encoded,
      "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\",\"params\":{\"level\":\"info\"},\"headers\":[[\"x-test\",\"value\"]],\"traceId\":\"trace\",\"spanId\":\"span\",\"sampled\":true}"
    )
  })

  describe("strict JSON-RPC 2.0", () => {
    for (
      const [name, serialization, delimiter] of [
        ["jsonRpc", RpcSerialization.jsonRpc({ strict: true }), ""],
        ["ndJsonRpc", RpcSerialization.ndJsonRpc({ strict: true }), "\n"]
      ] as const
    ) {
      it(`${name} encodes plain JSON-RPC 2.0 messages and drops control frames`, () => {
        const parser = serialization.makeUnsafe()
        const encodeJson = (message: RpcMessage.FromClientEncoded | RpcMessage.FromServerEncoded) => {
          const encoded = parser.encode(message)
          Assert.defined(encoded)
          if (delimiter !== "") {
            Assert.isTrue((encoded as string).endsWith(delimiter))
          }
          return JSON.parse(encoded as string)
        }

        Assert.equals(
          encodeJson({
            _tag: "Request",
            id: 1,
            tag: "users.get",
            payload: { id: 1 },
            headers: [["x-test", "value"]],
            traceId: "trace",
            spanId: "span",
            sampled: true
          }),
          { jsonrpc: "2.0", id: 1, method: "users.get", params: { id: 1 } }
        )

        Assert.equals(
          encodeJson({ _tag: "Request", id: 2, tag: "ping", payload: null, headers: [] }),
          { jsonrpc: "2.0", id: 2, method: "ping" }
        )

        Assert.equals(
          encodeJson({
            _tag: "Request",
            id: 3,
            tag: "notifications/log",
            payload: { level: "info" },
            headers: [["x-test", "value"]],
            discard: true,
            traceId: "trace",
            spanId: "span",
            sampled: true
          }),
          { jsonrpc: "2.0", method: "notifications/log", params: { level: "info" } }
        )

        Assert.equals(
          encodeJson({ _tag: "Exit", requestId: 2, exit: { _tag: "Success", value: undefined } }),
          { jsonrpc: "2.0", id: 2, result: null }
        )

        Assert.equals(
          encodeJson({
            _tag: "Exit",
            requestId: 3,
            exit: {
              _tag: "Failure",
              cause: [{
                _tag: "Fail",
                error: { _tag: "MethodNotFound", code: -32601, message: "Method not found", data: { method: "x" } }
              }]
            }
          }),
          {
            jsonrpc: "2.0",
            id: 3,
            error: { code: -32601, message: "Method not found", data: { method: "x" } }
          }
        )

        Assert.equals(
          encodeJson({
            _tag: "Exit",
            requestId: 4,
            exit: {
              _tag: "Failure",
              cause: [{ _tag: "Fail", error: { _tag: "InvalidParams", code: -32602, message: "Bad params" } }]
            }
          }),
          {
            jsonrpc: "2.0",
            id: 4,
            error: { code: -32602, message: "Bad params" }
          }
        )

        for (
          const cause of [
            [{ _tag: "Fail", error: { _tag: "AppError", reason: "internal detail" } }],
            [{ _tag: "Fail", error: { code: 1.5, message: "non-integer code" } }],
            [{ _tag: "Die", defect: { message: "boom" } }],
            [{ _tag: "Interrupt", fiberId: 1 }],
            []
          ] as const
        ) {
          Assert.equals(
            encodeJson({ _tag: "Exit", requestId: 5, exit: { _tag: "Failure", cause } }),
            { jsonrpc: "2.0", id: 5, error: { code: -32603, message: "Internal error" } }
          )
        }

        Assert.equals(
          encodeJson({ _tag: "Defect", defect: { message: "secret defect" } }),
          { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } }
        )

        for (
          const control of [
            { _tag: "Ping" },
            { _tag: "Pong" },
            { _tag: "Ack", requestId: 1 },
            { _tag: "Eof" },
            { _tag: "Interrupt", requestId: 1 },
            { _tag: "Chunk", requestId: 1, values: ["a"] }
          ] as const
        ) {
          Assert.isUndefined(parser.encode(control))
        }

        // Batched responses are emitted as one JSON-RPC array frame.
        parser.decode(
          JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "a" }, { jsonrpc: "2.0", id: 2, method: "b" }]) + delimiter
        )
        Assert.isUndefined(parser.encode({ _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: 1 } }))
        Assert.strictEquals(
          parser.encode({ _tag: "Exit", requestId: 2, exit: { _tag: "Success", value: 2 } }),
          JSON.stringify([{ jsonrpc: "2.0", id: 1, result: 1 }, { jsonrpc: "2.0", id: 2, result: 2 }]) + delimiter
        )
      })

      it(`${name} ignores Effect-only protocol extensions when decoding`, () => {
        const parser = serialization.makeUnsafe()
        const decode = (message: unknown) => parser.decode(JSON.stringify(message) + delimiter)

        Assert.equals(decode({ jsonrpc: "2.0", method: "@effect/rpc/Eof" }), [{
          _tag: "Request",
          id: "",
          tag: "@effect/rpc/Eof",
          payload: null,
          headers: [],
          isNotification: true
        }])

        Assert.equals(
          decode({
            jsonrpc: "2.0",
            id: 1,
            method: "users.get",
            params: { id: 1 },
            headers: [["authorization", "spoofed"]],
            discard: true,
            traceId: "trace",
            spanId: "span",
            sampled: true
          }),
          [{
            _tag: "Request",
            id: 1,
            tag: "users.get",
            payload: { id: 1 },
            headers: []
          }]
        )

        Assert.equals(
          decode({ jsonrpc: "2.0", id: 2, chunk: true, result: ["a"] }),
          [{
            _tag: "Exit",
            requestId: 2,
            exit: { _tag: "Success", value: ["a"] }
          }]
        )

        const causeLikeError = { _tag: "Cause", code: -32000, message: "err", data: [{ _tag: "Die", defect: "x" }] }
        Assert.equals(
          decode({ jsonrpc: "2.0", id: 3, error: causeLikeError }),
          [{
            _tag: "Exit",
            requestId: 3,
            exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: causeLikeError }] }
          }]
        )

        const defectLikeError = { _tag: "Defect", code: -32000, message: "err", data: "x" }
        Assert.equals(
          decode({ jsonrpc: "2.0", id: 4, error: defectLikeError }),
          [{
            _tag: "Exit",
            requestId: 4,
            exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: defectLikeError }] }
          }]
        )
      })
    }
  })

  describe("SchemaBinary", () => {
    it.effect("roundtrips requests and streamed responses over HTTP", () =>
      Effect.gen(function*() {
        const client = yield* makeBinaryClient()

        Assert.strictEquals(yield* client.Echo({ value: "hi" }), "hi!")
        Assert.equals(yield* Stream.runCollect(client.Counts({ to: 3 })), [1, 2, 3])

        const error = yield* Effect.flip(client.Fail({}))
        Assert.instanceOf(error, EchoError)
        Assert.strictEquals(error.at.getTime(), failedAt.getTime())

        const exit = yield* Effect.exit(client.Boom({}))
        Assert.ok(Exit.isFailure(exit))
        Assert.includes(String(exit.cause), "boom")
      }))

    it.effect("fingerprints envelopes", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        const parser = serialization.makeUnsafe()
        const incompatibleEnvelope = Schema.Struct({
          _tag: Schema.tag("Request"),
          id: Schema.Union([Schema.String, Schema.Number]),
          tag: Schema.String,
          payload: Schema.Uint8Array,
          headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
          added: Schema.optional(Schema.String)
        })
        const frame = Schema.encodeSync(SchemaBinary.toCodec(incompatibleEnvelope, { fingerprint: true }))({
          _tag: "Request",
          id: 1,
          tag: "Echo",
          payload: Uint8Array.of(1),
          headers: []
        })

        Assert.match(Assert.throws(() => parser.decode(frame), Error).message, /matching layout fingerprint/)
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary())))

    it.effect("does not fingerprint payloads by default", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        const Writer = Schema.Struct({
          value: Schema.String,
          added: Schema.optional(Schema.String)
        })
        const Reader = Schema.Struct({ value: Schema.String })
        const encoded = Schema.encodeSync(serialization.codecFor(Writer))({ value: "ok", added: "new" })

        Assert.instanceOf(encoded, Uint8Array)
        Assert.equals(Schema.decodeSync(serialization.codecFor(Reader))(encoded), { value: "ok" })
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary())))

    it.effect("layerSchemaBinary fingerprints payloads when enabled", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        const Writer = Schema.Struct({ value: Schema.String })
        const Reader = Schema.Struct({ value: Schema.Number })
        const encoded = Schema.encodeSync(serialization.codecFor(Writer))({ value: "ok" })

        Assert.equals(Schema.decodeSync(serialization.codecFor(Writer))(encoded), { value: "ok" })
        Assert.match(
          Assert.throws(() => Schema.decodeSync(serialization.codecFor(Reader))(encoded), Error).message,
          /matching layout fingerprint/
        )
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary({ fingerprintPayloads: true }))))

    it.effect("uses fingerprinted envelope framing and the binary content type", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        const parser = serialization.makeUnsafe()
        const request: RpcMessage.RequestEncoded = {
          _tag: "Request",
          id: 1,
          tag: "Echo",
          payload: Uint8Array.of(1, 2, 3),
          headers: []
        }
        const frame = parser.encode(request)

        Assert.strictEquals(serialization.contentType, "application/vnd.effect.rpc+schema-binary")
        Assert.strictEquals(serialization.includesFraming, true)
        Assert.instanceOf(frame, Uint8Array)
        Assert.equals(parser.decode(frame), [request])
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary())))

    it.effect("keeps varied frames decodable across parser replacement", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        const encoder = serialization.makeUnsafe()
        const requests: Array<RpcMessage.RequestEncoded> = Array.from({ length: 200 }, (_, index) => ({
          _tag: "Request",
          id: index % 2 === 0 ? index : `request-${index}`,
          tag: `Echo${index % 7}`,
          payload: Uint8Array.from({ length: index % 17 }, (_, offset) => (index + offset) & 0xFF),
          headers: Array.from({ length: index % 4 }, (_, offset) => [`x-${offset}`, `${index}`]),
          ...(index % 3 === 0
            ? { traceId: `trace-${index}`, spanId: `span-${index}`, sampled: index % 2 === 0 }
            : undefined)
        }))

        for (const request of requests) {
          const frame = encoder.encode(request)
          Assert.instanceOf(frame, Uint8Array)
          const split = 1 + request.tag.length % (frame.length - 1)
          const parser = serialization.makeUnsafe()
          Assert.equals(parser.decode(frame.subarray(0, split)), [])
          Assert.equals(parser.decode(frame.subarray(split)), [request])
        }
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary())))

    it.effect("owns encoded frames without copying envelope holes", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        const encoder = serialization.makeUnsafe()
        const payload = Uint8Array.of(1, 2, 3)
        const request: RpcMessage.RequestEncoded = {
          _tag: "Request",
          id: 1,
          tag: "Echo",
          payload,
          headers: []
        }
        const frame = encoder.encode(request)
        Assert.ok(frame instanceof Uint8Array)
        const expected = frame.slice()

        payload.fill(9)
        for (let i = 0; i < 1_000; i++) encoder.encode({ ...request, id: i })

        Assert.equals(frame, expected)
        Assert.equals(serialization.makeUnsafe().decode(frame), [{
          ...request,
          payload: Uint8Array.of(1, 2, 3)
        }])
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary())))

    it.effect("defaults maxFrameSize to 16 MiB", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        Assert.equals(serialization.makeUnsafe().decode(uvarint(16 * 1024 * 1024)), [])
        assertMaxBufferSizeExceeded(
          () => serialization.makeUnsafe().decode(uvarint(16 * 1024 * 1024 + 1)),
          16 * 1024 * 1024
        )
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary())))

    it.effect("layerSchemaBinary overrides maxFrameSize", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        Assert.equals(serialization.makeUnsafe().decode(uvarint(4)), [])
        assertMaxBufferSizeExceeded(() => serialization.makeUnsafe().decode(uvarint(5)), 4)
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary({ maxFrameSize: 4 }))))

    it.effect("rejects an oversized frame header read together with a complete frame", () =>
      Effect.gen(function*() {
        const parser = (yield* RpcSerialization.RpcSerialization).makeUnsafe()
        const ping = parser.encode({ _tag: "Ping" }) as Uint8Array
        // The peer may send nothing more, so this cannot wait for the next read.
        assertMaxBufferSizeExceeded(() => parser.decode(new Uint8Array([...ping, ...uvarint(33)])), 32)
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary({ maxFrameSize: 32 }))))

    it.effect("layerSchemaBinary allows an unbounded maxFrameSize", () =>
      Effect.gen(function*() {
        const serialization = yield* RpcSerialization.RpcSerialization
        Assert.equals(serialization.makeUnsafe().decode(uvarint(16 * 1024 * 1024 + 1)), [])
      }).pipe(Effect.provide(RpcSerialization.layerSchemaBinary({ maxFrameSize: "unbounded" }))))
  })

  describe("codecFor", () => {
    it("text serializations JSON-lower the hole", () => {
      const encode = Schema.encodeSync(RpcSerialization.json.codecFor(Schema.Date))
      Assert.strictEquals(encode(new Date(0)), "1970-01-01T00:00:00.000Z")
      Assert.strictEquals(RpcSerialization.ndjson.codecFor, RpcSerialization.json.codecFor)
      Assert.strictEquals(RpcSerialization.jsonRpc().codecFor, RpcSerialization.json.codecFor)
    })

    it.effect("builds each server's codecs when that server is created", () =>
      Effect.gen(function*() {
        // A custom factory may read configuration when it builds a codec.
        let asJsonString = false
        const codecFor = ((schema: Schema.Top) =>
          asJsonString
            ? Schema.fromJsonString(Schema.toCodecJson(schema as any))
            : Schema.toCodecJson(schema as any)) as RpcSerialization.CodecFor
        const serialization = Layer.succeed(RpcSerialization.RpcSerialization)(
          RpcSerialization.RpcSerialization.of({ ...RpcSerialization.ndjson, codecFor })
        )
        const echo = (value: string) =>
          makeClient(serialization).pipe(
            Effect.flatMap(({ client }) => client.Echo({ value })),
            Effect.scoped
          )

        Assert.strictEquals(yield* echo("first"), "first!")
        asJsonString = true
        Assert.strictEquals(yield* echo("second"), "second!")
      }))

    it.effect("fills the request payload hole with the serialization's codec", () =>
      Effect.gen(function*() {
        const { client, requests } = yield* makeClient()

        Assert.strictEquals(yield* client.Echo({ value: "hi" }), "hi!")

        Assert.strictEquals(requests.length, 1)
        const frame = JSON.parse(requests[0])
        Assert.strictEquals(typeof frame.payload, "string", "the payload hole must carry the codec's output")
        Assert.equals(JSON.parse(frame.payload), { value: "hi" })
      }))

    it.effect("fills the stream chunk holes with the serialization's codec", () =>
      Effect.gen(function*() {
        const { client } = yield* makeClient()

        Assert.equals(yield* Stream.runCollect(client.Counts({ to: 3 })), [1, 2, 3])
      }))

    it.effect("fills the exit hole with the serialization's codec", () =>
      Effect.gen(function*() {
        const { client } = yield* makeClient()

        const error = yield* Effect.flip(client.Fail({}))
        Assert.instanceOf(error, EchoError)
        Assert.strictEquals(error.at.getTime(), failedAt.getTime())
      }))

    it.effect("fills the defect hole with the serialization's codec", () =>
      Effect.gen(function*() {
        const { client } = yield* makeClient()

        const exit = yield* Effect.exit(client.Boom({}))
        if (Exit.isSuccess(exit)) {
          return Assert.fail("expected the handler defect to reach the client")
        }
        Assert.includes(String(exit.cause), "boom")
      }))
  })
})
