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
     * Receives errors for malformed or oversized NDJSON frames and invalid
     * JSON-RPC messages while allowing valid frames and batch entries to decode.
     * Without it, malformed frames and invalid strict JSON-RPC messages throw.
     * Other decoding failures always throw.
     *
     * Encode each error as a `Defect` with the same parser to answer it. Invalid
     * entries of a batch with requests are not reported, as the parser answers
     * them in the batch response.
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
 * Error raised when a non-empty NDJSON frame is not valid UTF-8 or JSON.
 * The `cause` field preserves the original decoding or parsing error.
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
 * or batch, such as `42`, `{}` or `[]`. Strict serializations also reject
 * messages without `jsonrpc: "2.0"` or with an invalid `id`, and throw this
 * error when there is no `onDecodeError`.
 *
 * **Details**
 *
 * For a batch without valid requests, `cause` holds the number of invalid
 * entries, so that each one is answered in a single batch response.
 *
 * @stability unstable
 * @category errors
 * @since 4.2.0
 */
export class JsonRpcDecodeError extends Data.TaggedError("JsonRpcDecodeError")<{
  readonly cause?: { readonly invalidEntries: number } | undefined
}> {
  constructor(options?: { readonly cause?: { readonly invalidEntries: number } | undefined }) {
    super(options ?? {})
  }
}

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
      let line = ""
      // bytes or string code units received for the current line
      let size = 0
      // whether to drop input up to the next newline, after rejecting a line
      let skipping = false
      const utf8 = () => decoder ??= new TextDecoder("utf-8", { fatal: true })
      // Rejects the current line, and drops the rest of it when it is incomplete.
      const reject = (error: unknown, incomplete: boolean): void => {
        skipping = incomplete
        decoder = undefined
        line = ""
        size = 0
        if (onDecodeError === undefined) throw error
        onDecodeError(error)
      }
      const parseFrame = (frame: string, items: Array<unknown>): void => {
        try {
          items.push(parse(frame))
        } catch (cause) {
          // skip blank lines, including the `\r` of a CRLF line ending
          if (/^[ \t\r]*$/.test(frame)) return
          reject(new NdjsonDecodeError({ cause }), false)
        }
      }
      return ({
        decode: (data) => {
          const items: Array<unknown> = []
          // whether the complete lines of a byte chunk can still be decoded together
          let bulk = typeof data !== "string"
          // Frame bytes before decoding them, so invalid UTF-8 only rejects its
          // own line. No multibyte character contains a newline byte.
          for (let start = 0, end = 0; start < data.length; start = end + 1) {
            const newline = typeof data === "string" ? data.indexOf("\n", start) : data.indexOf(10, start)
            const incomplete = newline === -1
            end = incomplete ? data.length : newline
            if (skipping) {
              skipping = incomplete
              continue
            }
            if (bulk && typeof data !== "string" && size === 0 && !incomplete) {
              bulk = false
              const last = data.lastIndexOf(10)
              if (last > end && !isBufferSizeExceeded(last - start, maxBufferSize)) {
                let text: string | undefined
                try {
                  text = utf8().decode(data.subarray(start, last))
                } catch {
                  // one of the lines is invalid, so decode each line to find it
                  decoder = undefined
                }
                if (text !== undefined) {
                  end = last
                  for (const frame of text.split("\n")) parseFrame(frame, items)
                  continue
                }
              }
            }
            size += end - start
            if (isBufferSizeExceeded(size, maxBufferSize)) {
              reject(new MaxBufferSizeExceeded({ maxBufferSize }), incomplete)
              continue
            }
            try {
              line += typeof data === "string"
                // flush the decoder, as text cannot complete a character split across byte chunks
                ? (decoder?.decode() ?? "") + data.slice(start, end)
                : utf8().decode(data.subarray(start, end), { stream: incomplete })
            } catch (cause) {
              reject(new NdjsonDecodeError({ cause }), incomplete)
              continue
            }
            if (incomplete) break
            const frame = line
            line = ""
            size = 0
            parseFrame(frame, items)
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
    makeUnsafe: (parserOptions) => makeJsonRpcParser(options, parserOptions)
  })

/**
 * Creates the {@link jsonRpc} parser, which can also decode a message that has
 * already been parsed. Both decoders share the same batch state.
 *
 * @internal
 */
export const makeJsonRpcParser = (
  options: Parameters<typeof jsonRpc>[0],
  parserOptions: Parameters<RpcSerialization["Service"]["makeUnsafe"]>[0]
): Parser & { readonly decodeMessage: (message: unknown) => ReadonlyArray<unknown> } => {
  const strict = options?.strict === true
  const controlMessages = !strict && (options?.controlMessages ?? true)
  const batches: JsonRpcBatches = new Map()
  const decodeMessage = (message: unknown) =>
    decodeJsonRpcRaw(message, batches, controlMessages, strict, parserOptions?.onDecodeError)
  return {
    decodeMessage,
    decode: (bytes) => decodeMessage(JSON.parse(typeof bytes === "string" ? bytes : decodeText(bytes))),
    encode: (response) => {
      const frames = encodeJsonRpcFrames(response as any, batches, strict)
      if (frames.length === 0) return undefined
      return JSON.stringify(frames.length === 1 ? frames[0] : frames.flat())
    }
  }
}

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
      const batches: JsonRpcBatches = new Map()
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

// Batches awaiting responses, by the id of each unanswered request.
type JsonRpcBatches = Map<string | number, {
  readonly size: number
  readonly invalidEntries: number
  readonly responses: Map<string | number, RpcMessage.FromServerEncoded>
}>

function decodeJsonRpcRaw(
  decoded: unknown,
  batches: JsonRpcBatches,
  controlMessages: boolean,
  strict: boolean,
  onDecodeError: ((error: unknown) => void) | undefined
) {
  // Without a handler, strict parsers throw, while non-strict parsers decode
  // every object and skip the rest.
  const reject = onDecodeError ?? (strict ? raise : undefined)
  const isMessage = strict
    ? isStrictJsonRpcMessage
    : reject === undefined
    ? Predicate.isObject
    : isJsonRpcMessage
  if (Array.isArray(decoded)) {
    if (decoded.length === 0) {
      reject?.(new JsonRpcDecodeError())
      return []
    }
    const batch = {
      size: 0,
      invalidEntries: 0,
      responses: new Map<string | number, RpcMessage.FromServerEncoded>()
    }
    const messages: Array<RpcMessage.FromClientEncoded | RpcMessage.FromServerEncoded> = []
    for (let i = 0; i < decoded.length; i++) {
      const item = decoded[i]
      if (!isMessage(item)) {
        if (reject !== undefined) batch.invalidEntries++
        continue
      }
      const message = decodeJsonRpcMessage(item as unknown as JsonRpcMessage, controlMessages, strict)
      messages.push(message)
      if (message._tag === "Request" && !message.isNotification) {
        batch.size++
        batches.set(message.id, batch)
      }
    }
    // Requests answer the invalid entries with their batch response. Without
    // any, the error is the only response.
    if (batch.size === 0 && batch.invalidEntries > 0) {
      reject?.(new JsonRpcDecodeError({ cause: { invalidEntries: batch.invalidEntries } }))
    }
    return messages
  }
  if (isMessage(decoded)) return [decodeJsonRpcMessage(decoded as unknown as JsonRpcMessage, controlMessages, strict)]
  reject?.(new JsonRpcDecodeError())
  return []
}

const raise = (error: unknown): never => {
  throw error
}

// Accept null results, but do not let inherited properties identify a message.
const isJsonRpcMessage = (u: unknown): u is { [x: PropertyKey]: unknown } =>
  Predicate.isObject(u) && (Object.hasOwn(u, "method") || Object.hasOwn(u, "result") || Object.hasOwn(u, "error"))

const isStrictJsonRpcMessage = (u: unknown): u is { [x: PropertyKey]: unknown } =>
  isJsonRpcMessage(u) && u.jsonrpc === "2.0" &&
  (u.id == null || Predicate.isString(u.id) || Number.isFinite(u.id))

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
  batches: JsonRpcBatches,
  strict: boolean
): JsonRpcMessage | Array<JsonRpcMessage> | undefined {
  if (response._tag === "Defect") {
    const invalidEntries = invalidBatchEntries(response.defect)
    return invalidEntries > 0 ? invalidRequests(invalidEntries) : encodeJsonRpcMessage(response, strict)
  }
  if (response._tag !== "Exit") {
    return encodeJsonRpcMessage(response, strict)
  }
  const batch = batches.get(response.requestId)
  if (batch) {
    batches.delete(response.requestId)
    batch.responses.set(response.requestId, response)
    if (batch.size === batch.responses.size) {
      const responses = Array.from(batch.responses.values(), (response) => encodeJsonRpcMessage(response, strict)!)
      return batch.invalidEntries === 0 ? responses : responses.concat(invalidRequests(batch.invalidEntries))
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
  batches: JsonRpcBatches,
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
      const error = jsonRpcDecodeError(response.defect, strict)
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

const jsonRpcDecodeError = (defect: unknown, strict: boolean): JsonRpcError | undefined => {
  const name = hasProperty(defect, "name") ? defect.name : undefined
  // Effect clients need the defect of an oversized frame, as the connection closes.
  return name === "NdjsonDecodeError" || (strict && name === "MaxBufferSizeExceeded")
    ? { code: -32700, message: "Parse error" }
    : name === "JsonRpcDecodeError"
    ? invalidRequestError
    : undefined
}

const invalidRequestError: JsonRpcError = { code: -32600, message: "Invalid Request" }

const invalidRequests = (length: number): Array<JsonRpcMessage> =>
  Array.from({ length }, () => ({ jsonrpc: "2.0", id: null, error: invalidRequestError }))

// Reads the count from an encoded `JsonRpcDecodeError`.
const invalidBatchEntries = (defect: unknown): number =>
  hasProperty(defect, "name") && defect.name === "JsonRpcDecodeError" &&
    hasProperty(defect, "cause") && hasProperty(defect.cause, "invalidEntries")
    ? defect.cause.invalidEntries as number
    : 0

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

// One function per codec, so every build of a serialization has the same
// `codecFor`, and comparing two tells whether they are the same codec
const codecForSchemaBinaryFingerprinted: CodecFor = (schema) =>
  SchemaBinary.toCodecDirect(schema, { fingerprint: true })

const makeSchemaBinary = (options?: {
  readonly maxFrameSize?: number | "unbounded" | undefined
  readonly fingerprintPayloads?: boolean | undefined
}): RpcSerialization["Service"] => {
  const maxFrameSize = options?.maxFrameSize === "unbounded"
    ? undefined
    : options?.maxFrameSize ?? defaultSchemaBinaryMaxFrameSize
  const codecFor: CodecFor = options?.fingerprintPayloads === true
    ? codecForSchemaBinaryFingerprinted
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
