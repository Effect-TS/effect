/**
 * Serializes RPC protocol messages for transports.
 *
 * `RpcSerialization` is the boundary between `RpcMessage` envelopes and the
 * bytes or strings carried by a transport. This module provides built-in
 * serializers for JSON, newline-delimited JSON, JSON-RPC 2.0, and SchemaBinary,
 * including framed formats that can decode multiple messages
 * from streaming chunks.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Context from "../Context.ts"
import * as Data from "../Data.ts"
import * as SchemaBinary from "../encoding/SchemaBinary.ts"
import * as Layer from "../Layer.ts"
import * as Predicate from "../Predicate.ts"
import { hasProperty } from "../Predicate.ts"
import * as Schema from "../Schema.ts"
import * as RpcMessage from "./RpcMessage.ts"

/**
 * Builds the codec used to fill the `unknown` holes of RPC protocol messages,
 * such as request payloads, stream chunks, exits, and defects.
 *
 * **Details**
 *
 * The envelope around the hole is framed by {@link Parser}, which never sees the
 * schema. JSON based serializations return `Schema.toCodecJson`, so the encoded
 * hole is JSON. Other serializations may encode the hole as bytes; both fit the
 * `unknown` hole, so `RpcSerialization` has no type parameter.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export type CodecFor = <S extends Schema.Top>(
  schema: S
) => Schema.Codec<S["Type"], unknown, S["DecodingServices"], S["EncodingServices"]>

const codecForJson = Schema.toCodecJson as CodecFor

// shared by every parser that decodes whole frames, so creating a parser does
// not pay for a native TextDecoder
let sharedTextDecoder: TextDecoder | undefined
const decodeText = (bytes: Uint8Array): string => (sharedTextDecoder ??= new TextDecoder()).decode(bytes)

/**
 * Service that describes how RPC protocol messages are encoded and decoded,
 * including the content type and whether the serialization format provides
 * message framing.
 *
 * **When to use**
 *
 * Use to provide the serialization boundary shared by RPC clients and servers
 * for a chosen wire format.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export class RpcSerialization extends Context.Service<RpcSerialization, {
  makeUnsafe(options?: {
    /**
     * Receives errors for malformed NDJSON frames and invalid JSON-RPC messages
     * while allowing valid frames and batch entries to decode. Other decoding
     * failures still throw.
     */
    readonly onDecodeError?: ((error: unknown) => void) | undefined
  }): Parser
  readonly contentType: string
  readonly includesFraming: boolean
  readonly codecFor: CodecFor
  /**
   * Whether the peer understands Effect RPC control messages such as pings,
   * acknowledgements and interrupts. Defaults to `true`. When `false`,
   * socket clients skip pings and complete discarded calls after writing.
   * HTTP clients complete discarded calls on a 2xx response status without
   * waiting for the response body.
   *
   * @since 4.2.1
   */
  readonly supportsControlMessages?: boolean | undefined
}>()("effect/rpc/RpcSerialization") {}

/**
 * A stateful parser for an RPC serialization format, able to decode input
 * chunks into protocol messages and encode messages for transport.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export interface Parser {
  readonly decode: (data: Uint8Array | string) => ReadonlyArray<unknown>
  readonly encode: (response: unknown) => Uint8Array | string | undefined
}

/**
 * Error raised when a frame is larger than the configured limit, either while
 * decoding a frame or while encoding one the peer's parser would reject.
 *
 * @stability unstable
 * @category errors
 * @since 4.0.0
 */
export class MaxBufferSizeExceeded extends Data.TaggedError("MaxBufferSizeExceeded")<{
  readonly maxBufferSize: number
}> {
  override get message() {
    return `RPC serialization buffer exceeded the maximum size of ${this.maxBufferSize}`
  }
}

/**
 * Error raised when a non-empty NDJSON frame is not valid JSON.
 * The `cause` field preserves the original JSON parsing error.
 *
 * @stability unstable
 * @category errors
 * @since 4.0.0
 */
export class NdjsonDecodeError extends Data.TaggedError("NdjsonDecodeError")<{
  readonly cause: unknown
}> {}

/**
 * Error reported to `onDecodeError` when valid JSON is not a JSON-RPC message
 * or batch, such as `42`, `{}` or `[]`.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class JsonRpcDecodeError extends Data.TaggedError("JsonRpcDecodeError")<{}> {}

/**
 * Options shared by streaming RPC serialization formats.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export interface StreamOptions {
  /**
   * Maximum number of bytes or string code units in one frame, enforced when
   * decoding and encoding. A connection-wide `Defect` is still written over
   * it, so the peer learns why its requests ended. The default is 16 MiB. Use
   * `"unbounded"` to disable the limit.
   */
  readonly maxBufferSize?: number | "unbounded" | undefined
}

const defaultMaxBufferSize = 16 * 1024 * 1024

// A message that ends every request on the connection, an RPC `Defect` or a
// JSON-RPC error with a null id, is written over the size limit. It is the
// last way to end the peer's requests, and a peer that cannot read it fails
// them with its own size error instead.
const isConnectionError = (value: unknown): boolean =>
  Predicate.isObject(value) &&
  ((value as { _tag?: unknown })._tag === "Defect" ||
    ((value as { id?: unknown }).id === null && Object.hasOwn(value, "error")))

const isBufferSizeExceeded = (
  bufferSize: number,
  maxBufferSize: number | "unbounded"
): maxBufferSize is number => maxBufferSize !== "unbounded" && bufferSize > maxBufferSize

/**
 * JSON RPC serialization for whole message payloads. It does not include
 * message framing, so it is intended for transports that frame responses
 * themselves.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export const json: RpcSerialization["Service"] = RpcSerialization.of({
  contentType: "application/json",
  includesFraming: false,
  codecFor: codecForJson,
  makeUnsafe: () => ({
    decode: (bytes) => {
      const decoded = JSON.parse(typeof bytes === "string" ? bytes : decodeText(bytes))
      return Array.isArray(decoded) ? decoded : [decoded]
    },
    encode: (response) => JSON.stringify(response)
  })
})

/**
 * Serializes RPC protocol messages as newline-delimited JSON, framing each message
 * with a trailing newline.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export const makeNdjson = (options?: StreamOptions): RpcSerialization["Service"] => {
  const maxBufferSize = options?.maxBufferSize ?? defaultMaxBufferSize
  return RpcSerialization.of({
    contentType: "application/x-ndjson",
    includesFraming: true,
    codecFor: codecForJson,
    makeUnsafe: (options) => {
      const onDecodeError = options?.onDecodeError
      // lazily created: string transports never need byte decoding
      let decoder: TextDecoder | undefined
      let buffer = ""
      const failMaxBufferSize = (maxBufferSize: number): never => {
        buffer = ""
        decoder = undefined
        throw new MaxBufferSizeExceeded({ maxBufferSize })
      }
      // A line the peer's parser would reject is never written, except a
      // connection error. See `isConnectionError`.
      const encodeLine = (value: unknown): string => {
        const line = JSON.stringify(value)
        if (isBufferSizeExceeded(line.length, maxBufferSize) && !isConnectionError(value)) {
          throw new MaxBufferSizeExceeded({ maxBufferSize })
        }
        return line + "\n"
      }
      return ({
        decode: (bytes) => {
          buffer += typeof bytes === "string" ? bytes : (decoder ??= new TextDecoder()).decode(bytes, { stream: true })
          let position = 0
          let nlIndex = buffer.indexOf("\n", position)
          const items: Array<unknown> = []
          while (nlIndex !== -1) {
            if (isBufferSizeExceeded(nlIndex - position, maxBufferSize)) {
              failMaxBufferSize(maxBufferSize)
            }
            const line = buffer.slice(position, buffer[nlIndex - 1] === "\r" ? nlIndex - 1 : nlIndex)
            position = nlIndex + 1
            if (line.length > 0) {
              try {
                items.push(JSON.parse(line))
              } catch (cause) {
                if (/^[ \t]*$/.test(line)) continue
                const error = new NdjsonDecodeError({ cause })
                if (onDecodeError === undefined) {
                  buffer = ""
                  decoder = undefined
                  throw error
                }
                onDecodeError(error)
              }
            }
            nlIndex = buffer.indexOf("\n", position)
          }
          buffer = buffer.slice(position)
          if (isBufferSizeExceeded(buffer.length, maxBufferSize)) {
            failMaxBufferSize(maxBufferSize)
          }
          return items
        },
        encode: (response) => {
          if (Array.isArray(response)) {
            if (response.length === 0) return undefined
            let data = ""
            for (let i = 0; i < response.length; i++) {
              data += encodeLine(response[i])
            }
            return data
          }
          return encodeLine(response)
        }
      })
    }
  })
}

/**
 * Default newline-delimited JSON RPC serialization.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export const ndjson: RpcSerialization["Service"] = makeNdjson()

/**
 * Creates a JSON-RPC 2.0 serialization for RPC protocol messages without
 * additional message framing.
 *
 * **Details**
 *
 * Set `controlMessages` to `false` so `@effect/rpc/*` methods are not
 * decoded as RPC control messages.
 *
 * Set `strict` to `true` for plain JSON-RPC 2.0 peers. See {@link ndJsonRpc}
 * for what it changes.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export const jsonRpc = (options?: {
  readonly contentType?: string | undefined
  readonly controlMessages?: boolean | undefined
  readonly strict?: boolean | undefined
}): RpcSerialization["Service"] =>
  RpcSerialization.of({
    contentType: options?.contentType ?? "application/json",
    includesFraming: false,
    codecFor: codecForJson,
    supportsControlMessages: options?.strict !== true,
    makeUnsafe: (parserOptions) => {
      const strict = options?.strict === true
      const controlMessages = !strict && (options?.controlMessages ?? true)
      const batches = new Map<string | number, JsonRpcBatch>()
      return {
        decode: (bytes) => {
          const decoded: unknown = JSON.parse(
            typeof bytes === "string" ? bytes : decodeText(bytes)
          )
          return decodeJsonRpcRaw(decoded, batches, controlMessages, strict, parserOptions?.onDecodeError)
        },
        encode: (response) => {
          const frames = encodeJsonRpcFrames(response as any, batches, strict)
          if (frames.length === 0) return undefined
          return JSON.stringify(frames.length === 1 ? frames[0] : frames.flat())
        }
      }
    }
  })

/**
 * Creates a newline-delimited JSON-RPC 2.0 serialization for RPC protocol
 * messages.
 *
 * **Details**
 *
 * Set `controlMessages` to `false` so `@effect/rpc/*` methods are not
 * decoded as RPC control messages.
 *
 * Set `strict` to `true` for plain JSON-RPC 2.0 peers, such as MCP clients
 * and servers:
 *
 * - Requests contain `jsonrpc`, `id`, `method` and `params`. Discarded calls
 *   become notifications without an `id`.
 * - Payloads must encode to an object or array, as JSON-RPC requires for
 *   `params`. A void payload omits `params`; a void success sends `result: null`.
 * - Failures use the first typed error with an integer `code` and string
 *   `message`, plus optional `data`. Other failures send code `-32603` with
 *   message `Internal error`.
 * - Control messages and stream chunks are not written. Stream RPCs are
 *   unsupported.
 * - Decoding ignores Effect-only extensions, including headers, trace fields,
 *   discard flags, stream chunks and encoded causes.
 *
 * @stability unstable
 * @category serialization
 * @since 4.0.0
 */
export const ndJsonRpc = (options?: {
  readonly contentType?: string | undefined
  readonly maxBufferSize?: number | "unbounded" | undefined
  readonly controlMessages?: boolean | undefined
  readonly strict?: boolean | undefined
}): RpcSerialization["Service"] =>
  RpcSerialization.of({
    contentType: options?.contentType ?? "application/json-rpc",
    includesFraming: true,
    codecFor: codecForJson,
    supportsControlMessages: options?.strict !== true,
    makeUnsafe: (parserOptions) => {
      const parser = makeNdjson({ maxBufferSize: options?.maxBufferSize }).makeUnsafe(parserOptions)
      const onDecodeError = parserOptions?.onDecodeError
      const strict = options?.strict === true
      const controlMessages = !strict && (options?.controlMessages ?? true)
      const batches = new Map<string | number, JsonRpcBatch>()
      // The batched replies of the last encode, restored if it fails.
      const batched: Array<readonly [string | number, JsonRpcBatch]> = []
      // Batches restored after a failed encode, dropped once a connection-wide
      // error ends their requests.
      const abandoned = new WeakSet<JsonRpcBatch>()
      return ({
        decode: (bytes) => {
          const frames = parser.decode(bytes)
          if (frames.length === 0) return []
          const messages: Array<RpcMessage.FromClientEncoded | RpcMessage.FromServerEncoded> = []
          for (let i = 0; i < frames.length; i++) {
            messages.push(...decodeJsonRpcRaw(frames[i], batches, controlMessages, strict, onDecodeError))
          }
          return messages
        },
        encode: (response) => {
          batched.length = 0
          const frames = encodeJsonRpcFrames(response as any, batches, strict, batched)
          if (frames.length === 0) return undefined
          let encoded: string | Uint8Array | undefined
          try {
            // Keep each batch response on one line.
            encoded = parser.encode(frames)
          } catch (error) {
            // Put the replies back, so the server can still answer the batch,
            // for example with the error of the reply that did not fit.
            for (const [id, batch] of batched) {
              batch.responses.delete(id)
              batches.set(id, batch)
              abandoned.add(batch)
            }
            throw error
          }
          if (hasDefect(response)) {
            // The rest of an abandoned batch is sent on its own, and its ids
            // can be reused.
            for (const [id, batch] of batches) {
              if (abandoned.has(batch)) batches.delete(id)
            }
          }
          return encoded
        }
      })
    }
  })

const isDefect = (message: unknown): boolean => (message as RpcMessage.FromServerEncoded)._tag === "Defect"

const hasDefect = (response: unknown): boolean => Array.isArray(response) ? response.some(isDefect) : isDefect(response)

interface JsonRpcBatch {
  readonly size: number
  readonly responses: Map<string | number, RpcMessage.FromServerEncoded>
}

function decodeJsonRpcRaw(
  decoded: unknown,
  batches: Map<string | number, JsonRpcBatch>,
  controlMessages: boolean,
  strict: boolean,
  onDecodeError: ((error: unknown) => void) | undefined
) {
  // Without a handler, keep decoding every object as before.
  const isMessage = onDecodeError === undefined ? Predicate.isObject : isJsonRpcMessage
  if (Array.isArray(decoded)) {
    if (decoded.length === 0) {
      onDecodeError?.(new JsonRpcDecodeError())
      return []
    }
    const batch = {
      size: 0,
      responses: new Map<string, RpcMessage.FromServerEncoded>()
    }
    const messages: Array<RpcMessage.FromClientEncoded | RpcMessage.FromServerEncoded> = []
    for (let i = 0; i < decoded.length; i++) {
      const item = decoded[i]
      if (!isMessage(item)) {
        onDecodeError?.(new JsonRpcDecodeError())
        continue
      }
      const message = decodeJsonRpcMessage(item as unknown as JsonRpcMessage, controlMessages, strict)
      messages.push(message)
      if (message._tag === "Request" && !message.isNotification) {
        batch.size++
        batches.set(message.id, batch)
      }
    }
    return messages
  }
  if (isMessage(decoded)) return [decodeJsonRpcMessage(decoded as unknown as JsonRpcMessage, controlMessages, strict)]
  onDecodeError?.(new JsonRpcDecodeError())
  return []
}

// Accept null results, but do not let inherited properties identify a message.
const isJsonRpcMessage = (u: unknown): u is { [x: PropertyKey]: unknown } =>
  Predicate.isObject(u) && (Object.hasOwn(u, "method") || Object.hasOwn(u, "result") || Object.hasOwn(u, "error"))

function decodeJsonRpcMessage(
  decoded: JsonRpcMessage,
  controlMessages: boolean,
  strict: boolean
): RpcMessage.FromClientEncoded | RpcMessage.FromServerEncoded {
  if (Object.hasOwn(decoded, "method")) {
    const request = decoded as JsonRpcRequest
    if (
      controlMessages && Predicate.isNullish(request.id) && Predicate.isString(request.method) &&
      request.method.startsWith("@effect/rpc/")
    ) {
      const tag = request.method.slice("@effect/rpc/".length) as
        | RpcMessage.FromServerEncoded["_tag"]
        | Exclude<RpcMessage.FromClientEncoded["_tag"], "Request">
      const requestId = (request as any).params?.requestId
      return requestId !== undefined ?
        {
          _tag: tag,
          requestId
        } as any :
        { _tag: tag } as any
    }
    return {
      _tag: "Request",
      id: request.id ?? "",
      tag: request.method,
      payload: request.params ?? null,
      headers: (!strict && request.headers) || [],
      ...(Predicate.hasProperty(request, "id") ? {} : { isNotification: true as const }),
      ...(!strict && request.discard === true ? { discard: true as const } : {}),
      ...(!strict && request.spanId ?
        {
          traceId: request.traceId,
          spanId: request.spanId!,
          sampled: request.sampled!
        } :
        {})
    }
  }
  const response = decoded as JsonRpcResponse
  const error = Object.hasOwn(response, "error") ? response.error : undefined
  if (strict) {
    // JSON-RPC sends a null id for an error it cannot attribute to a request,
    // so it ends every pending request.
    if (error != null && response.id == null) return { _tag: "Defect", defect: error }
  } else {
    if (error?._tag === "Defect") {
      return { _tag: "Defect", defect: error.data }
    } else if (Object.hasOwn(response, "chunk") && response.chunk === true) {
      return {
        _tag: "Chunk",
        requestId: response.id ?? "",
        values: response.result as any
      }
    }
  }
  return {
    _tag: "Exit",
    requestId: response.id ?? "",
    exit: error != null ?
      {
        _tag: "Failure",
        cause: !strict && error._tag === "Cause" ?
          error.data as any :
          [{
            _tag: "Fail",
            error
          }]
      } :
      {
        _tag: "Success",
        value: response.result
      }
  }
}

function encodeJsonRpcRaw(
  response: RpcMessage.FromServerEncoded | RpcMessage.FromClientEncoded,
  batches: Map<string | number, JsonRpcBatch>,
  strict: boolean,
  batched?: Array<readonly [string | number, JsonRpcBatch]>
): JsonRpcMessage | Array<JsonRpcMessage> | undefined {
  if (response._tag !== "Exit") {
    return encodeJsonRpcMessage(response, strict)
  }
  const batch = batches.get(response.requestId)
  if (batch) {
    batched?.push([response.requestId, batch])
    batches.delete(response.requestId)
    batch.responses.set(response.requestId, response)
    if (batch.size === batch.responses.size) {
      return Array.from(batch.responses.values(), (response) => encodeJsonRpcMessage(response, strict)!)
    }
    return undefined
  }
  return encodeJsonRpcMessage(response, strict)
}

// Each frame is a single message or a completed batch.
function encodeJsonRpcFrames(
  response:
    | RpcMessage.FromServerEncoded
    | RpcMessage.FromClientEncoded
    | Array<RpcMessage.FromServerEncoded | RpcMessage.FromClientEncoded>,
  batches: Map<string | number, JsonRpcBatch>,
  strict: boolean,
  batched?: Array<readonly [string | number, JsonRpcBatch]>
): Array<JsonRpcMessage | Array<JsonRpcMessage>> {
  const responses = Array.isArray(response) ? response : [response]
  const frames: Array<JsonRpcMessage | Array<JsonRpcMessage>> = []
  for (let i = 0; i < responses.length; i++) {
    const frame = encodeJsonRpcRaw(responses[i], batches, strict, batched)
    if (frame !== undefined) frames.push(frame)
  }
  return frames
}

function encodeJsonRpcMessage(
  response: RpcMessage.FromServerEncoded | RpcMessage.FromClientEncoded,
  strict: boolean
): JsonRpcMessage | undefined {
  switch (response._tag) {
    case "Request":
      if (strict) {
        return {
          jsonrpc: "2.0",
          method: response.tag,
          ...(response.payload == null ? {} : { params: response.payload }),
          ...(response.isNotification || response.discard ? {} : { id: response.id })
        }
      }
      return {
        jsonrpc: "2.0",
        method: response.tag,
        params: response.payload,
        // a JSON-RPC notification is a request without an id
        ...(response.isNotification ? {} : { id: response.id }),
        ...(response.headers?.length > 0 ? { headers: response.headers } : {}),
        ...(response.discard ? { discard: true } : {}),
        traceId: response.traceId,
        spanId: response.spanId,
        sampled: response.sampled
      }
    case "Ping":
    case "Pong":
    case "Interrupt":
    case "Ack":
    case "Eof":
      return strict ? undefined : {
        jsonrpc: "2.0",
        method: `@effect/rpc/${response._tag}`,
        params: "requestId" in response ? { requestId: response.requestId } : undefined
      }
    case "Chunk":
      return strict ? undefined : {
        jsonrpc: "2.0",
        chunk: true,
        id: response.requestId,
        result: response.values
      }
    case "Exit": {
      if (response.exit._tag === "Success") {
        return {
          jsonrpc: "2.0",
          id: response.requestId ?? undefined,
          // Preserve the required result member for void successes.
          result: response.exit.value ?? null
        } as any
      }
      if (strict) {
        return { jsonrpc: "2.0", id: response.requestId, error: toJsonRpcError(response.exit.cause) }
      }
      const failure = response.exit.cause.find((failure) => failure._tag === "Fail")
      const error = failure?._tag === "Fail" ? failure.error : undefined
      return {
        jsonrpc: "2.0",
        id: response.requestId ?? undefined,
        error: {
          _tag: "Cause",
          code: error && Predicate.hasProperty(error, "code") ? Number(error.code) : 0,
          message: error && hasProperty(error, "message")
            ? error.message
            : JSON.stringify(response.exit.cause),
          data: response.exit.cause
        }
      } as any
    }
    case "Defect": {
      const error = jsonRpcDecodeError(response.defect)
      return {
        jsonrpc: "2.0",
        id: null,
        error: error ?? (strict ? internalError : { _tag: "Defect", ...internalError, data: response.defect })
      }
    }
    case "ClientProtocolError":
      return {} as never
  }
}

const jsonRpcInternalError = -32603

const jsonRpcDecodeError = (defect: unknown): JsonRpcError | undefined => {
  const name = hasProperty(defect, "name") ? defect.name : undefined
  return name === "NdjsonDecodeError"
    ? { code: -32700, message: "Parse error" }
    : name === "JsonRpcDecodeError"
    ? { code: -32600, message: "Invalid Request" }
    : undefined
}

const internalError: JsonRpcError = { code: jsonRpcInternalError, message: "Internal error" }

const toJsonRpcError = (
  cause: Extract<RpcMessage.ExitEncoded<unknown, unknown>, { readonly _tag: "Failure" }>["cause"]
): JsonRpcError => {
  for (const failure of cause) {
    if (failure._tag !== "Fail") continue
    const e = failure.error
    if (
      hasProperty(e, "code") && Number.isInteger(e.code) && hasProperty(e, "message") &&
      Predicate.isString(e.message)
    ) {
      return {
        code: e.code as number,
        message: e.message,
        ...(hasProperty(e, "data") && e.data !== undefined ? { data: e.data } : {})
      }
    }
  }
  return internalError
}

interface JsonRpcError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

interface JsonRpcRequest {
  readonly jsonrpc: "2.0"
  readonly id?: number | string | null
  readonly method: string
  readonly params?: unknown
  readonly headers?: ReadonlyArray<[string, string]>
  readonly discard?: true
  readonly traceId?: string
  readonly spanId?: string
  readonly sampled?: boolean
}

interface JsonRpcResponse {
  readonly jsonrpc: "2.0"
  readonly id?: number | string | null
  readonly result?: unknown
  readonly chunk?: boolean
  readonly error?: {
    readonly code: number
    readonly message: string
    readonly data?: unknown
    readonly _tag?: "Cause" | "Defect"
  }
}

type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse

const defaultSchemaBinaryMaxFrameSize = 16 * 1024 * 1024

const schemaBinaryTextEncoder = new TextEncoder()

const makeSchemaBinary = (options?: {
  readonly maxFrameSize?: number | "unbounded" | undefined
  readonly fingerprintPayloads?: boolean | undefined
}): RpcSerialization["Service"] => {
  const maxFrameSize = options?.maxFrameSize === "unbounded"
    ? undefined
    : options?.maxFrameSize ?? defaultSchemaBinaryMaxFrameSize
  const codecFor: CodecFor = options?.fingerprintPayloads === true
    ? (schema) => SchemaBinary.toCodecDirect(schema, { fingerprint: true })
    : SchemaBinary.toCodecDirect
  const envelopeOptions = { fingerprint: true } as const
  return RpcSerialization.of({
    contentType: "application/vnd.effect.rpc+schema-binary",
    includesFraming: true,
    codecFor,
    makeUnsafe: () => {
      const parser = SchemaBinary.parser(RpcMessage.EncodedSchema, { ...envelopeOptions, maxFrameSize })
      const encoder = SchemaBinary.encoder(RpcMessage.EncodedSchema, { ...envelopeOptions, maxFrameSize })
      // The encoder keeps no state between frames, so a second, unbounded one
      // can write a `Defect` over the limit. See `isConnectionError`.
      let defectEncoder: SchemaBinary.Encoder | undefined
      const encodeFrame = (message: unknown) =>
        maxFrameSize !== undefined && isDefect(message)
          ? (defectEncoder ??= SchemaBinary.encoder(RpcMessage.EncodedSchema, envelopeOptions)).encode(message)
          : encoder.encode(message)
      // A batch with an ordinary frame over the limit throws before anything
      // is returned.
      const encodeWithDefects = (messages: ReadonlyArray<unknown>) => {
        const frames = messages.map(encodeFrame)
        const out = new Uint8Array(frames.reduce((size, frame) => size + frame.length, 0))
        let offset = 0
        for (const frame of frames) {
          out.set(frame, offset)
          offset += frame.length
        }
        return out
      }
      // Report frame size errors as NDJSON does, so transports handle both alike.
      const rethrow = (e: unknown): never => {
        if (
          Schema.isSchemaError(e) && e.issue._tag === "InvalidValue" &&
          e.issue.annotations?.expected === "frame within maxFrameSize"
        ) {
          throw new MaxBufferSizeExceeded({ maxBufferSize: maxFrameSize! })
        }
        throw e
      }
      return {
        decode: (data) => {
          try {
            return parser.feedSync(typeof data === "string" ? schemaBinaryTextEncoder.encode(data) : data)
          } catch (e) {
            return rethrow(e)
          }
        },
        encode: (response) => {
          try {
            if (!Array.isArray(response)) return encodeFrame(response)
            if (response.length === 0) return undefined
            return maxFrameSize !== undefined && hasDefect(response)
              ? encodeWithDefects(response)
              : encoder.encodeMany(response)
          } catch (e) {
            return rethrow(e)
          }
        }
      }
    }
  })
}

/**
 * RPC serialization layer that uses JSON for serialization.
 *
 * **When to use**
 *
 * Use when you have a transport protocol that already provides message framing.
 *
 * @see {@link layerNdjson} for transports that need newline-delimited framing
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerJson: Layer.Layer<RpcSerialization> = Layer.succeed(RpcSerialization)(json)

/**
 * RPC serialization layer that uses NDJSON for serialization.
 *
 * **When to use**
 *
 * Use when you have a transport protocol that does not provide message framing.
 *
 * @see {@link layerJson} for transports that already provide message framing
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerNdjson: Layer.Layer<RpcSerialization> = Layer.succeed(RpcSerialization)(ndjson)

/**
 * RPC serialization layer that uses NDJSON with custom streaming options.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerNdjsonWith = (options?: StreamOptions): Layer.Layer<RpcSerialization> =>
  Layer.succeed(RpcSerialization)(makeNdjson(options))

/**
 * RPC serialization layer that uses JSON-RPC for serialization.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerJsonRpc = (options?: {
  readonly contentType?: string | undefined
  readonly controlMessages?: boolean | undefined
  readonly strict?: boolean | undefined
}): Layer.Layer<RpcSerialization> => Layer.succeed(RpcSerialization)(jsonRpc(options))

/**
 * RPC serialization layer that uses newline-delimited JSON-RPC for
 * serialization.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerNdJsonRpc = (options?: {
  readonly contentType?: string | undefined
  readonly maxBufferSize?: number | "unbounded" | undefined
  readonly controlMessages?: boolean | undefined
  readonly strict?: boolean | undefined
}): Layer.Layer<RpcSerialization> => Layer.succeed(RpcSerialization)(ndJsonRpc(options))

/**
 * RPC serialization layer that uses SchemaBinary with fingerprinted RPC
 * envelopes. Payload fingerprints are disabled by default to support compatible
 * schema evolution. Frames default to a 16 MiB maximum size, checked when
 * decoding and encoding; a frame over it throws `MaxBufferSizeExceeded`. A
 * connection-wide `Defect` is still written over it, so the peer learns why
 * its requests ended. Use `"unbounded"` to disable the frame-size limit.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerSchemaBinary = (options?: {
  readonly maxFrameSize?: number | "unbounded" | undefined
  readonly fingerprintPayloads?: boolean | undefined
}): Layer.Layer<RpcSerialization> => Layer.sync(RpcSerialization)(() => makeSchemaBinary(options))
