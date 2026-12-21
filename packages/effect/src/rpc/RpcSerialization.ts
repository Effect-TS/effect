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
 * Error raised when a streaming parser retains more data than its configured
 * buffer limit, or when SchemaBinary encodes a frame over its limit.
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
   * Maximum number of bytes or string code units retained for an incomplete frame.
   * The default is 16 MiB. Use `"unbounded"` to disable the limit.
   */
  readonly maxBufferSize?: number | "unbounded" | undefined
}

const defaultMaxBufferSize = 16 * 1024 * 1024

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
export const makeNdjson = (options?: StreamOptions): RpcSerialization["Service"] => makeNdjsonWith(JSON.parse, options)

/**
 * Like {@link makeNdjson}, parsing each frame with `parse`.
 *
 * @internal
 */
export const makeNdjsonWith = (
  parse: (line: string) => unknown,
  options?: StreamOptions
): RpcSerialization["Service"] => {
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
      let discardingToNewline = false
      const reportMaxBufferSize = (limit: number): void => {
        buffer = ""
        decoder = undefined
        const error = new MaxBufferSizeExceeded({ maxBufferSize: limit })
        if (onDecodeError === undefined) throw error
        onDecodeError(error)
      }
      const reportDecodeError = (cause: unknown): void => {
        const error = new NdjsonDecodeError({ cause })
        if (onDecodeError === undefined) {
          buffer = ""
          decoder = undefined
          discardingToNewline = false
          throw error
        }
        onDecodeError(error)
      }
      const processText = (text: string, items: Array<unknown>): void => {
        if (discardingToNewline) {
          const nl = text.indexOf("\n")
          if (nl === -1) return
          discardingToNewline = false
          text = text.slice(nl + 1)
          if (text.length === 0) return
        }
        buffer += text
        let position = 0
        let nlIndex = buffer.indexOf("\n", position)
        while (nlIndex !== -1) {
          if (isBufferSizeExceeded(nlIndex - position, maxBufferSize)) {
            const remainder = buffer.slice(nlIndex + 1)
            reportMaxBufferSize(maxBufferSize)
            buffer = remainder
            position = 0
            nlIndex = buffer.indexOf("\n", position)
            continue
          }
          const line = buffer.slice(position, buffer[nlIndex - 1] === "\r" ? nlIndex - 1 : nlIndex)
          position = nlIndex + 1
          if (line.length > 0) {
            try {
              items.push(parse(line))
            } catch (cause) {
              if (/^[ \t]*$/.test(line)) continue
              reportDecodeError(cause)
            }
          }
          nlIndex = buffer.indexOf("\n", position)
        }
        buffer = buffer.slice(position)
        if (isBufferSizeExceeded(buffer.length, maxBufferSize)) {
          discardingToNewline = true
          reportMaxBufferSize(maxBufferSize)
        }
      }
      const processBytes = (bytes: Uint8Array, items: Array<unknown>): void => {
        let offset = 0
        if (discardingToNewline) {
          const nl = bytes.indexOf(0x0a)
          if (nl === -1) return
          discardingToNewline = false
          offset = nl + 1
          if (offset >= bytes.length) return
        }
        const slice = offset === 0 ? bytes : bytes.subarray(offset)
        try {
          const text = (decoder ??= new TextDecoder("utf-8", { fatal: true })).decode(slice, { stream: true })
          processText(text, items)
          return
        } catch (cause) {
          // Slow path: recover line-by-line around invalid UTF-8 bytes so valid
          // sibling frames in the same chunk are preserved.
          decoder = undefined
          let cursor = 0
          while (cursor < slice.length) {
            const nl = slice.indexOf(0x0a, cursor)
            const end = nl === -1 ? slice.length : nl + 1
            const lineBytes = slice.subarray(cursor, end)
            if (discardingToNewline) {
              if (nl !== -1) discardingToNewline = false
              cursor = end
              continue
            }
            try {
              const lineText = new TextDecoder("utf-8", { fatal: true }).decode(lineBytes, { stream: nl === -1 })
              if (nl === -1) {
                decoder = new TextDecoder("utf-8", { fatal: true })
                // Re-decode trailing partial sequence into the persistent streaming decoder.
                const streamed = decoder.decode(lineBytes, { stream: true })
                processText(streamed, items)
              } else {
                processText(lineText, items)
              }
            } catch (lineCause) {
              buffer = ""
              decoder = undefined
              if (nl === -1) discardingToNewline = true
              reportDecodeError(lineCause ?? cause)
            }
            cursor = end
          }
        }
      }
      return ({
        decode: (bytes) => {
          const items: Array<unknown> = []
          if (typeof bytes === "string") {
            processText(bytes, items)
          } else {
            processBytes(bytes, items)
          }
          return items
        },
        encode: (response) => {
          if (Array.isArray(response)) {
            if (response.length === 0) return undefined
            let data = ""
            for (let i = 0; i < response.length; i++) {
              data += JSON.stringify(response[i]) + "\n"
            }
            return data
          }
          return JSON.stringify(response) + "\n"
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
      const batches = new Map<string | number, {
        readonly size: number
        readonly responses: Map<string | number, RpcMessage.FromServerEncoded>
      }>()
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
      const batches = new Map<string, {
        readonly size: number
        readonly responses: Map<string, RpcMessage.FromServerEncoded>
      }>()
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
          const frames = encodeJsonRpcFrames(response as any, batches, strict)
          // Keep each batch response on one line.
          return frames.length === 0 ? undefined : parser.encode(frames)
        }
      })
    }
  })

function decodeJsonRpcRaw(
  decoded: unknown,
  batches: Map<string | number, {
    readonly size: number
    readonly responses: Map<string | number, RpcMessage.FromServerEncoded>
  }>,
  controlMessages: boolean,
  strict: boolean,
  onDecodeError: ((error: unknown) => void) | undefined
) {
  // Without a handler, keep decoding every object as before.
  const isMessage = onDecodeError === undefined
    ? Predicate.isObject
    : strict
    ? isStrictJsonRpcMessage
    : isJsonRpcMessage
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

const isStrictJsonRpcId = (id: unknown): boolean =>
  id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id))

const isStrictJsonRpcMessage = (u: unknown): u is { [x: PropertyKey]: unknown } =>
  isJsonRpcMessage(u) &&
  Object.hasOwn(u, "jsonrpc") &&
  u.jsonrpc === "2.0" &&
  (!Object.hasOwn(u, "id") || isStrictJsonRpcId(u.id))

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
  if (!strict) {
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
  batches: Map<string | number, {
    readonly size: number
    readonly responses: Map<string | number, RpcMessage.FromServerEncoded>
  }>,
  strict: boolean
): JsonRpcMessage | Array<JsonRpcMessage> | undefined {
  if (response._tag !== "Exit") {
    return encodeJsonRpcMessage(response, strict)
  }
  const batch = batches.get(response.requestId)
  if (batch) {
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
  batches: Map<string | number, {
    readonly size: number
    readonly responses: Map<string | number, RpcMessage.FromServerEncoded>
  }>,
  strict: boolean
): Array<JsonRpcMessage | Array<JsonRpcMessage>> {
  const responses = Array.isArray(response) ? response : [response]
  const frames: Array<JsonRpcMessage | Array<JsonRpcMessage>> = []
  for (let i = 0; i < responses.length; i++) {
    const frame = encodeJsonRpcRaw(responses[i], batches, strict)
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
  return name === "NdjsonDecodeError" || name === "MaxBufferSizeExceeded"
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
const emptyBytes = new Uint8Array(0)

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
  const envelopeOptions = { fingerprint: true, maxFrameSize } as const
  // Match NDJSON's size error, so transports handle both alike.
  const rethrow = (e: unknown): never => {
    throw SchemaBinary.isFrameSizeError(e) ? new MaxBufferSizeExceeded({ maxBufferSize: maxFrameSize! }) : e
  }
  return RpcSerialization.of({
    contentType: "application/vnd.effect.rpc+schema-binary",
    includesFraming: true,
    codecFor,
    makeUnsafe: () => {
      const parser = SchemaBinary.parser(RpcMessage.EncodedSchema, envelopeOptions)
      const encoder = SchemaBinary.encoder(RpcMessage.EncodedSchema, envelopeOptions)
      return {
        decode: (data) => {
          try {
            const decoded = parser.feedSync(typeof data === "string" ? schemaBinaryTextEncoder.encode(data) : data)
            // Throw an error held behind complete frames, as the peer may send nothing more.
            if (decoded.length > 0) parser.feedSync(emptyBytes)
            return decoded
          } catch (e) {
            return rethrow(e)
          }
        },
        encode: (response) => {
          try {
            if (!Array.isArray(response)) {
              return encoder.encode(response)
            }
            if (response.length === 0) return undefined
            return encoder.encodeMany(response)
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
 * schema evolution. Frames over `maxFrameSize` (16 MiB by default) throw
 * `MaxBufferSizeExceeded` when decoded or encoded. Use `"unbounded"` to
 * disable the limit.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerSchemaBinary = (options?: {
  readonly maxFrameSize?: number | "unbounded" | undefined
  readonly fingerprintPayloads?: boolean | undefined
}): Layer.Layer<RpcSerialization> => Layer.sync(RpcSerialization)(() => makeSchemaBinary(options))
