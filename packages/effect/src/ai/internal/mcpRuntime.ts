/**
 * Runtime descriptors for MCP protocol adapters.
 */
import type { NonEmptyReadonlyArray } from "../../Array.ts"
import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as SecureRandom from "../../crypto/SecureRandom.ts"
import * as Effect from "../../Effect.ts"
import type * as Headers from "../../http/Headers.ts"
import { appendPreResponseHandlerUnsafe } from "../../http/HttpEffect.ts"
import * as HttpServerRequest from "../../http/HttpServerRequest.ts"
import * as HttpServerResponse from "../../http/HttpServerResponse.ts"
import * as Layer from "../../Layer.ts"
import type * as LogLevel from "../../LogLevel.ts"
import * as Predicate from "../../Predicate.ts"
import * as Result from "../../Result.ts"
import * as RpcGroup from "../../rpc/RpcGroup.ts"
import type * as RpcMessage from "../../rpc/RpcMessage.ts"
import * as Scope from "../../Scope.ts"
import type * as Types from "../../Types.ts"
import type * as PublicMcpProtocol from "../McpProtocol.ts"
import * as PublicMcpSchema from "../McpSchema.ts"
import type * as McpCore from "./mcpCore.ts"
import * as McpProtocol from "./mcpProtocol.ts"
import * as McpProtocolRegistry from "./mcpProtocolRegistry.ts"
import * as McpSkills from "./mcpSkills.ts"
import * as McpStatefulRuntime from "./mcpStatefulRuntime.ts"

const MCP_SESSION_ID_HEADER = "mcp-session-id"
const DEFAULT_MAX_SESSIONS = 10_000
const MCP_PROTOCOL_VERSION_HEADER = "mcp-protocol-version"
const MCP_METHOD_HEADER = "mcp-method"
const MCP_NAME_HEADER = "mcp-name"
const PROTOCOL_VERSION_METADATA_KEY = "io.modelcontextprotocol/protocolVersion"
const CLIENT_CAPABILITIES_METADATA_KEY = "io.modelcontextprotocol/clientCapabilities"
// Streamable HTTP servers assume this revision when MCP-Protocol-Version is absent.
const DEFAULT_HTTP_PROTOCOL_VERSION = "2025-03-26"

const asRecord = (input: unknown): Record<string, unknown> | undefined =>
  typeof input === "object" && input !== null ? input as Record<string, unknown> : undefined

const protocolVersionClaim = (input: unknown): { readonly present: boolean; readonly value: unknown } => {
  const metadata = asRecord(input)
  return metadata !== undefined && PROTOCOL_VERSION_METADATA_KEY in metadata
    ? { present: true, value: metadata[PROTOCOL_VERSION_METADATA_KEY] }
    : { present: false, value: undefined }
}

/**
 * MCP request ids are strings or integers. Unsafe integers are rejected, since
 * `JSON.parse` may already have rounded them.
 *
 * @internal
 */
export const isRequestId = (id: unknown): id is string | number => typeof id === "string" || Number.isSafeInteger(id)

// An `id` member holding a number with a fraction or exponent, which
// `JSON.parse` can round to a safe integer such as `4503599627370496.5`.
const inexactIdCandidate = /"(?:i|\\u0069)(?:d|\\u0064)"\s*:\s*-?\d+[.eE]/
const numberToken = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/

// Whether a JSON number token denotes exactly the safe integer `value`, so
// `1.0` and `1e2` are accepted while `1.5` and `4503599627370496.5` are not.
const isExactSafeInteger = (source: string, value: number): boolean => {
  const token = numberToken.exec(source)
  if (token === null || !Number.isSafeInteger(value)) return false
  const fraction = token[2] ?? ""
  let digits = (token[1] + fraction).replace(/^0+/, "")
  let exponent = Number(token[3] ?? 0) - fraction.length
  while (exponent < 0 && digits.endsWith("0")) {
    digits = digits.slice(0, -1)
    exponent++
  }
  if (digits === "") return value === 0
  return exponent >= 0 && exponent < 16 && digits + "0".repeat(exponent) === String(Math.abs(value))
}

/**
 * Parses JSON-RPC text and replaces the `id` of each message with `null` when
 * its source does not denote exactly a safe integer, so request id checks
 * reject it. Runtimes without `JSON.parse` source text access keep the parsed
 * id, so there a fraction that rounds to an integer is accepted.
 *
 * @internal
 */
export const parseJson = (text: string): unknown => {
  if (!inexactIdCandidate.test(text)) return JSON.parse(text)
  const inexact = new Set<unknown>()
  const parsed: unknown = JSON.parse(
    text,
    function(this: unknown, key: string, value: unknown, context?: { readonly source?: string }) {
      if (key === "id" && typeof value === "number" && context?.source !== undefined) {
        if (!isExactSafeInteger(context.source, value)) inexact.add(this)
      }
      return value
    }
  )
  for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
    if (inexact.has(message)) message.id = null
  }
  return parsed
}

/**
 * Whether a JSON-RPC message or batch entry is invalid: not a JSON-RPC 2.0
 * request or response, or a request with an invalid id. Each one is answered
 * with `-32600`.
 *
 * @internal
 */
export const isInvalidMessage = (message: unknown): boolean => {
  if (!Predicate.isReadonlyObject(message) || Array.isArray(message) || message.jsonrpc !== "2.0") return true
  return Object.hasOwn(message, "method")
    ? Object.hasOwn(message, "id") && !isRequestId(message.id)
    : !Object.hasOwn(message, "result") && !Object.hasOwn(message, "error")
}

/**
 * @internal
 */
export const hasRequestProtocolVersion = (input: unknown): boolean =>
  protocolVersionClaim(asRecord(asRecord(input)?.params)?._meta).present

const routingNameKey = (method: string): "name" | "uri" | undefined => {
  switch (method) {
    case "tools/call":
    case "prompts/get":
      return "name"
    case "resources/read":
      return "uri"
    default:
      return undefined
  }
}

/**
 * @internal
 */
export const jsonRpcError = (status: number, error: unknown, id: string | number | null = null) =>
  HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, error }, { status })

const headerMismatch = (message: string): HttpProtocolSelection => ({
  _tag: "Rejected",
  status: 400,
  error: { code: PublicMcpSchema.HEADER_MISMATCH_ERROR_CODE, message }
})

const PingRpcs = RpcGroup.make(PublicMcpSchema.Ping)

/**
 * @internal
 */
export interface RequestBinding {
  readonly initializePayload: typeof PublicMcpSchema.Initialize.payloadSchema.Type
  readonly negotiatedProfile: McpCore.NegotiatedProtocolProfile
  readonly protocol: PublicMcpProtocol.AnyProtocolAdapter
}

/**
 * @internal
 */
export interface PreparedRequest {
  readonly protocol: PublicMcpProtocol.AnyProtocolAdapter
  readonly binding?: RequestBinding | undefined
  readonly profile?: McpCore.NegotiatedProtocolProfile<string> | undefined
  readonly requestContext?: PublicMcpSchema.McpRequestContext["Service"] | undefined
}

type HttpProtocolSelection =
  | {
    readonly _tag: "Accepted"
    readonly binding: RequestBinding | undefined
    readonly protocol?: PublicMcpProtocol.AnyProtocolAdapter | undefined
  }
  | {
    readonly _tag: "Rejected"
    readonly status: 400 | 404
    readonly error: {
      readonly code: number
      readonly message: string
      readonly data?: unknown
    }
  }

/**
 * @internal
 */
export type HttpAdmission =
  | {
    readonly _tag: "Accepted"
    readonly acknowledge: boolean
    readonly isSubscription: boolean
  }
  | {
    readonly _tag: "Rejected"
    readonly response: HttpServerResponse.HttpServerResponse
  }

/**
 * @internal
 */
export interface HandlerInstallationOptions {
  readonly core: McpCore.McpCore
  readonly getListChangeRevision?: () => number
  readonly subscribeServerNotifications: McpProtocol.HandlerInstallationContext["subscribeServerNotifications"]
  readonly sendNotification?: NonNullable<McpProtocol.HandlerInstallationContext["sendNotification"]>
  readonly awaitClientEnd?: McpProtocol.HandlerInstallationContext["awaitClientEnd"]
  readonly markSubscriptionCancelled?: NonNullable<
    McpProtocol.HandlerInstallationContext["markSubscriptionCancelled"]
  >
  readonly terminateSubscription?: NonNullable<McpProtocol.HandlerInstallationContext["terminateSubscription"]>
  readonly onResourceUnsubscribed?: (uri: string, clientId: number) => void
  readonly defaultLogLevel: LogLevel.LogLevel
  readonly serverInfo: {
    readonly name: string
    readonly version: string
    readonly instructions?: string | undefined
    readonly description?: string | undefined
    readonly websiteUrl?: string | undefined
    readonly icons?: ReadonlyArray<PublicMcpSchema.Icon> | undefined
    readonly extensions?: NonNullable<PublicMcpSchema.ServerCapabilities["extensions"]> | undefined
    readonly cacheHints?: McpProtocol.CacheHints | undefined
  }
}

/**
 * @internal
 */
export const stateful = (
  transport: PublicMcpProtocol.TransportPolicy
): PublicMcpProtocol.StatefulRuntimeDescriptor => ({
  _tag: "Stateful",
  transport
})

/**
 * @internal
 */
export interface ServerRuntimeShape {
  readonly protocols: NonEmptyReadonlyArray<PublicMcpProtocol.AnyProtocolAdapter>
  /**
   * Whether HTTP `initialize` creates sessions. Without them, legacy POSTs
   * share one binding per protocol version, so a binding identifies no client.
   */
  readonly httpSessions: boolean
  readonly clientRpcs: McpProtocolRegistry.ProtocolRegistry<PublicMcpProtocol.AnyProtocolAdapter>["clientRpcs"]
  readonly selectProtocol: (offeredVersion: string) => PublicMcpProtocol.AnyProtocolAdapter
  readonly protocolForInternalTag: (tag: string) => PublicMcpProtocol.AnyProtocolAdapter
  readonly methodForInternalTag: (tag: string) => string
  readonly routeClientRequest: (
    protocol: PublicMcpProtocol.AnyProtocolAdapter,
    request: RpcMessage.RequestEncoded
  ) => RpcMessage.RequestEncoded
  readonly prepareRequest: (
    clientId: number,
    headers: Headers.Headers,
    request: RpcMessage.RequestEncoded
  ) => Effect.Effect<PreparedRequest, unknown>
  readonly resolveRequest: (clientId: number, headers: Headers.Headers) => RequestBinding | undefined
  readonly admitHttp: (
    request: HttpServerRequest.HttpServerRequest,
    input: Result.Result<unknown, unknown>
  ) => Effect.Effect<HttpAdmission, never, Scope.Scope>
  readonly effectLogLevel: (
    clientId: number,
    headers: Headers.Headers,
    fallback: LogLevel.LogLevel
  ) => LogLevel.LogLevel
  readonly disconnect: (clientId: number) => void
  readonly terminateHttpSession: (headers: Headers.Headers) => Effect.Effect<HttpServerResponse.HttpServerResponse>
  readonly onSessionTerminated: (
    listener: (binding: RequestBinding) => Effect.Effect<void>
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly deliveryClientIds: () => Iterable<number>
  readonly canDeliver: (
    clientId: number,
    headers: Headers.Headers,
    notification: McpCore.ServerNotification,
    fallbackLogLevel: LogLevel.LogLevel,
    listChangeRevision: number | undefined
  ) => boolean
  readonly installHandlers: (
    options: HandlerInstallationOptions
  ) => Effect.Effect<Context.Context<never>, never, unknown>
}

/**
 * @internal
 */
export class ServerRuntime extends Context.Service<ServerRuntime, ServerRuntimeShape>()(
  "effect/ai/McpRuntime/ServerRuntime"
) {}

/**
 * @internal
 */
export const selectStatefulProtocol = <Protocol extends PublicMcpProtocol.AnyProtocolAdapter>(
  protocols: ReadonlyArray<Protocol>,
  offeredVersion: unknown
): Protocol | undefined =>
  protocols.find((protocol) => protocol.runtime._tag === "Stateful" && protocol.protocolVersion === offeredVersion) ??
    protocols.find((protocol) => protocol.runtime._tag === "Stateful")

/**
 * @internal
 */
export const make = Effect.fnUntraced(function*(
  protocols: NonEmptyReadonlyArray<PublicMcpProtocol.AnyProtocolAdapter>,
  options?: RuntimeOptions
) {
  const maxSessionsOption = options?.maxSessions ?? DEFAULT_MAX_SESSIONS
  const maxSessions = maxSessionsOption === "unbounded"
    ? Number.POSITIVE_INFINITY
    : Number.isSafeInteger(maxSessionsOption) && maxSessionsOption >= 1
    ? maxSessionsOption
    : yield* new Cause.IllegalArgumentError(
      `McpServer maxSessions must be a positive safe integer or "unbounded"`
    )
  const statefulProtocol = protocols.find((protocol) => protocol.runtime._tag === "Stateful")
  const stateful = statefulProtocol === undefined ? undefined : McpStatefulRuntime.make(maxSessions)
  const protocolVersions = protocols.map((protocol) => protocol.protocolVersion)
  let statelessDescriptor: PublicMcpProtocol.StatelessRuntimeDescriptor | undefined
  let statelessProtocol: PublicMcpProtocol.AnyProtocolAdapter | undefined
  for (const protocol of protocols) {
    if (protocol.runtime._tag !== "Stateless") {
      continue
    }
    if (statelessDescriptor !== undefined) {
      return yield* new Cause.IllegalArgumentError(
        "MCP runtime supports at most one stateless protocol"
      )
    }
    statelessDescriptor = protocol.runtime
    statelessProtocol = protocol
  }
  const registry = yield* McpProtocolRegistry.make(protocols)
  // Stateless HTTP serves every legacy POST after initialize from an immutable
  // binding per protocol version. Legacy POSTs repeat neither client
  // capabilities nor client info, so the profile is conservative. Nothing is
  // written per client, because request-scoped POSTs share client IDs.
  const statelessBindings = new Map<string, RequestBinding>()
  if (options?.sessionMode === "stateless") {
    for (const protocol of registry.protocols) {
      if (protocol.runtime._tag !== "Stateful") continue
      const initializePayload = PublicMcpSchema.Initialize.payloadSchema.make({
        protocolVersion: protocol.protocolVersion,
        capabilities: {},
        clientInfo: { name: "unknown", version: "unknown" }
      })
      statelessBindings.set(protocol.protocolVersion, {
        initializePayload,
        negotiatedProfile: {
          protocolVersion: protocol.protocolVersion as PublicMcpProtocol.StatefulProtocolVersion,
          clientCapabilities: initializePayload.capabilities,
          clientInfo: initializePayload.clientInfo
        },
        protocol
      })
    }
  }
  const statelessHttp = statelessBindings.size > 0
  const httpSessions = stateful !== undefined && !statelessHttp
  const statelessBinding = (headers: Headers.Headers) =>
    statelessBindings.get(headers[MCP_PROTOCOL_VERSION_HEADER] ?? DEFAULT_HTTP_PROTOCOL_VERSION)
  const resolveRequest = (clientId: number, headers: Headers.Headers): RequestBinding | undefined =>
    statelessHttp ? statelessBinding(headers) : stateful?.resolve(clientId, headers)
  const sessionTerminationListeners = new Set<(binding: RequestBinding) => Effect.Effect<void>>()
  const initializeHolds = new WeakMap<HttpServerRequest.HttpServerRequest, { sessionId: string | undefined }>()
  const unsupportedProtocolVersion = (requested: string) => ({
    code: PublicMcpSchema.UNSUPPORTED_PROTOCOL_VERSION_ERROR_CODE,
    message: `Unsupported protocol version '${requested}'; supported versions: ${protocolVersions.join(", ")}`,
    data: { supported: protocolVersions, requested }
  })
  const selectHttpSession = (headers: Headers.Headers, isInitialize: boolean): HttpProtocolSelection => {
    const protocolVersion = headers[MCP_PROTOCOL_VERSION_HEADER]
    const sessionId = headers[MCP_SESSION_ID_HEADER]
    const binding = sessionId !== undefined
      ? stateful?.resolveSessionId(sessionId)
      : isInitialize
      ? undefined
      : statelessBinding(headers)
    if (sessionId !== undefined && binding === undefined) {
      return {
        _tag: "Rejected",
        status: 404,
        error: {
          code: PublicMcpSchema.INVALID_REQUEST_ERROR_CODE,
          message:
            "Unknown or expired MCP-Session-Id; send initialize without an MCP-Session-Id header to start a new session"
        }
      }
    }
    if (!isInitialize && protocolVersion !== undefined) {
      if (!protocolVersions.includes(protocolVersion)) {
        return { _tag: "Rejected", status: 400, error: unsupportedProtocolVersion(protocolVersion) }
      }
      if (
        binding?.protocol.runtime.transport.http.requiresVersionHeader === true &&
        protocolVersion !== binding.protocol.protocolVersion
      ) {
        return headerMismatch(
          `MCP-Protocol-Version header '${protocolVersion}' does not match negotiated protocol version '${binding.protocol.protocolVersion}'`
        )
      }
    }
    return { _tag: "Accepted", binding, protocol: binding?.protocol }
  }
  const isStatelessVersion = (headers: Headers.Headers) =>
    statelessProtocol !== undefined && headers[MCP_PROTOCOL_VERSION_HEADER] === statelessProtocol.protocolVersion
  const selectHttpProtocol = (headers: Headers.Headers, input: unknown): HttpProtocolSelection => {
    const protocolVersion = headers[MCP_PROTOCOL_VERSION_HEADER]
    const inputRecord = asRecord(input)
    const metadata = asRecord(asRecord(inputRecord?.params)?._meta)
    const claim = protocolVersionClaim(metadata)
    const id = inputRecord?.id
    const isInitialize = inputRecord?.jsonrpc === "2.0" && inputRecord.method === "initialize" && isRequestId(id)
    const isCancellationNotification = inputRecord?.jsonrpc === "2.0" &&
      inputRecord.method === "notifications/cancelled" && id === undefined
    const isStatelessRequest = claim.present || ((!isInitialize || stateful === undefined) &&
      statelessProtocol !== undefined &&
      (protocolVersion === statelessProtocol.protocolVersion ||
        (stateful === undefined && inputRecord?.jsonrpc === "2.0" &&
          typeof inputRecord.method === "string" && isRequestId(id))))
    if (isStatelessRequest) {
      if (protocolVersion === undefined) {
        return headerMismatch("MCP-Protocol-Version header is required")
      }
      if (!isCancellationNotification && (metadata === undefined || typeof claim.value !== "string")) {
        return {
          _tag: "Rejected",
          status: 400,
          error: {
            code: PublicMcpSchema.INVALID_PARAMS_ERROR_CODE,
            message: "Required request metadata is missing"
          }
        }
      }
      if ((!isCancellationNotification || claim.present) && claim.value !== protocolVersion) {
        return headerMismatch("MCP-Protocol-Version header does not match request metadata")
      }
      if (!isCancellationNotification && asRecord(metadata?.[CLIENT_CAPABILITIES_METADATA_KEY]) === undefined) {
        return {
          _tag: "Rejected",
          status: 400,
          error: {
            code: PublicMcpSchema.INVALID_PARAMS_ERROR_CODE,
            message: `${CLIENT_CAPABILITIES_METADATA_KEY} request metadata is required`
          }
        }
      }
      if (statelessProtocol === undefined || protocolVersion !== statelessProtocol.protocolVersion) {
        return { _tag: "Rejected", status: 400, error: unsupportedProtocolVersion(protocolVersion) }
      }
      const method = inputRecord?.method
      if (typeof method !== "string" || headers[MCP_METHOD_HEADER] !== method) {
        return headerMismatch("Mcp-Method header does not match request method")
      }
      const nameKey = routingNameKey(method)
      if (nameKey !== undefined) {
        const name = asRecord(inputRecord?.params)?.[nameKey]
        const header = headers[MCP_NAME_HEADER]
        if (typeof name !== "string" || header === undefined || McpProtocol.decodeRoutingHeader(header) !== name) {
          return headerMismatch("Mcp-Name header does not match request parameters")
        }
      }
      return { _tag: "Accepted", binding: undefined, protocol: statelessProtocol }
    }
    return selectHttpSession(headers, isInitialize)
  }
  return ServerRuntime.of({
    protocols: registry.protocols,
    httpSessions,
    clientRpcs: registry.clientRpcs,
    selectProtocol: registry.select,
    protocolForInternalTag: registry.protocolForInternalTag,
    methodForInternalTag: registry.methodForInternalTag,
    routeClientRequest: registry.routeClientRequest,
    prepareRequest: Effect.fnUntraced(function*(clientId, headers, request) {
      const metadata = asRecord(request.payload)?._meta
      const claim = protocolVersionClaim(metadata)
      const requestedVersion = typeof claim.value === "string" ? claim.value : undefined
      // initialize negotiates its own binding.
      const binding = claim.present || request.tag === "initialize" ? undefined : resolveRequest(clientId, headers)
      let protocol: PublicMcpProtocol.AnyProtocolAdapter
      if (claim.present) {
        protocol = registry.protocols.find((protocol) => protocol.protocolVersion === requestedVersion) ??
          statelessProtocol ?? registry.protocols[0]
      } else if (binding !== undefined) {
        protocol = binding.protocol
      } else if (request.tag === "initialize") {
        const offeredVersion = (request.payload as any)?.protocolVersion
        const selected = selectStatefulProtocol(registry.protocols, offeredVersion)
        if (selected === undefined) {
          return yield* new McpProtocol.ProtocolError({
            code: PublicMcpSchema.UNSUPPORTED_PROTOCOL_VERSION_ERROR_CODE,
            message: `initialize is not supported by the configured MCP protocols (requested '${offeredVersion}')`
          })
        }
        protocol = selected
      } else if (request.tag === "ping") {
        // An unversioned ping may precede initialize, even with a stateless adapter first.
        protocol = selectStatefulProtocol(registry.protocols, undefined) ?? registry.protocols[0]
      } else {
        protocol = registry.protocols[0]
      }
      if (protocol.runtime._tag === "Stateful") {
        return { protocol, binding }
      }
      if (request.isNotification && request.tag === "notifications/cancelled") {
        return { protocol }
      }
      if (statelessDescriptor === undefined) {
        return yield* Effect.die("MCP stateless runtime invariant failed")
      }
      if (requestedVersion !== undefined && requestedVersion !== protocol.protocolVersion) {
        return yield* new McpProtocol.ProtocolError(unsupportedProtocolVersion(requestedVersion))
      }
      const decodedProfile = yield* statelessDescriptor.profileFromRequestMetadata(metadata)
      const profile: McpCore.NegotiatedProtocolProfile<string> = {
        protocolVersion: decodedProfile.protocolVersion,
        clientCapabilities: decodedProfile.clientCapabilities,
        clientInfo: decodedProfile.clientInfo,
        requestMetadata: decodedProfile.requestMetadata
      }
      const requestContext = PublicMcpSchema.McpRequestContext.of({
        clientId,
        protocolVersion: profile.protocolVersion,
        clientCapabilities: profile.clientCapabilities,
        clientInfo: profile.clientInfo,
        requestId: request.isNotification !== true && isRequestId(request.id) ? request.id : undefined,
        requestMetadata: profile.requestMetadata
      })
      return { protocol, profile, requestContext }
    }),
    resolveRequest,
    admitHttp: (request, parsed) =>
      Effect.uninterruptible(
        Effect.withFiber((fiber) => {
          const headers = request.headers
          const reject = (
            status: number,
            error?: unknown,
            id: string | number | null = null
          ): Effect.Effect<HttpAdmission> =>
            Effect.succeed({
              _tag: "Rejected",
              response: error === undefined
                ? HttpServerResponse.empty({ status })
                : jsonRpcError(status, error, id)
            })
          const accept = (
            acknowledge: boolean,
            isSubscription: boolean,
            sessionId?: string | undefined,
            isStatefulInitialize?: boolean | undefined
          ): Effect.Effect<HttpAdmission> => {
            const admission: HttpAdmission = { _tag: "Accepted", acknowledge, isSubscription }
            if (!httpSessions || maxSessions === Number.POSITIVE_INFINITY) {
              return Effect.succeed(admission)
            }
            if (sessionId !== undefined) {
              return stateful.acquireHttpSession(sessionId)
                ? Effect.as(
                  Scope.addFinalizer(
                    Context.getUnsafe(fiber.context, Scope.Scope),
                    Effect.sync(() => stateful.releaseHttpSession(sessionId))
                  ),
                  admission
                )
                : Effect.succeed(admission)
            }
            if (isStatefulInitialize === true) {
              const pending: { sessionId: string | undefined } = { sessionId: undefined }
              initializeHolds.set(request, pending)
              return Effect.as(
                Scope.addFinalizer(
                  Context.getUnsafe(fiber.context, Scope.Scope),
                  Effect.sync(() => {
                    initializeHolds.delete(request)
                    if (pending.sessionId !== undefined) {
                      stateful.releaseHttpSession(pending.sessionId)
                    }
                  })
                ),
                admission
              )
            }
            return Effect.succeed(admission)
          }
          if (Result.isFailure(parsed)) {
            const version = headers[MCP_PROTOCOL_VERSION_HEADER]
            if (version !== undefined && !protocolVersions.includes(version)) {
              return reject(400, unsupportedProtocolVersion(version))
            }
            // Session and protocol-header errors take precedence over parse errors.
            const selection = isStatelessVersion(headers) ? undefined : selectHttpSession(headers, false)
            return selection?._tag === "Rejected"
              ? reject(selection.status, selection.error)
              : reject(200, new PublicMcpSchema.ParseError({ message: "Parse error" }))
          }
          const input = parsed.success
          if (Array.isArray(input)) {
            if (input.length === 0) {
              return reject(400, new PublicMcpSchema.InvalidRequest({ message: "Invalid Request" }))
            }
            const admission = selectHttpSession(headers, false)
            if (admission._tag === "Rejected") {
              return reject(admission.status, admission.error)
            }
            const unbatchable = isStatelessVersion(headers) ||
              input.some(hasRequestProtocolVersion) ||
              input.some((message) => Predicate.hasProperty(message, "method") && message.method === "initialize")
            if (!unbatchable && statelessHttp && admission.binding === undefined) {
              // No header and no configured 2025-03-26 adapter, as for a single message.
              return reject(400, unsupportedProtocolVersion(DEFAULT_HTTP_PROTOCOL_VERSION))
            }
            if (unbatchable || admission.binding?.protocol.runtime.transport.jsonRpc.acceptsBatches !== true) {
              return reject(
                400,
                new PublicMcpSchema.InvalidRequest({
                  message: "JSON-RPC batches are not supported; send each message in its own POST request"
                })
              )
            }
            return accept(
              !input.some((message) =>
                (Predicate.hasProperty(message, "method") && Predicate.hasProperty(message, "id")) ||
                isInvalidMessage(message)
              ),
              false,
              headers[MCP_SESSION_ID_HEADER]
            )
          }
          const hasId = Predicate.hasProperty(input, "id")
          const id = hasId && isRequestId(input.id) ? input.id : null
          const isJsonRpc = Predicate.hasProperty(input, "jsonrpc") && input.jsonrpc === "2.0"
          const hasValidRequestId = !hasId || id !== null
          const isRequest = isJsonRpc && hasValidRequestId &&
            Predicate.hasProperty(input, "method") && typeof input.method === "string"
          const hasValidResponseId = hasId &&
            (typeof input.id === "string" || typeof input.id === "number" || input.id === null)
          const hasResult = Predicate.hasProperty(input, "result")
          const hasError = Predicate.hasProperty(input, "error")
          // A message with `method` is decoded as a request, whatever else it holds.
          const isResponse = isJsonRpc && hasValidResponseId && hasResult !== hasError &&
            !Predicate.hasProperty(input, "method")
          const admission = selectHttpProtocol(headers, input)
          if (admission._tag === "Rejected") {
            return reject(admission.status, admission.error, id)
          }
          if (!isRequest && !isResponse) {
            return reject(200, new PublicMcpSchema.InvalidRequest({ message: "Invalid Request" }), id)
          }
          const isInitialize = Predicate.hasProperty(input, "method") && input.method === "initialize"
          const hasSession = headers[MCP_SESSION_ID_HEADER] !== undefined
          if (isInitialize && hasSession) {
            return reject(
              400,
              new PublicMcpSchema.InvalidRequest({ message: "initialize must not include an MCP-Session-Id header" }),
              id
            )
          }
          if (!isInitialize && admission.protocol === undefined) {
            return reject(
              400,
              statelessHttp
                ? unsupportedProtocolVersion(DEFAULT_HTTP_PROTOCOL_VERSION)
                : stateful === undefined
                ? undefined
                : new PublicMcpSchema.InvalidRequest({
                  message: "MCP-Session-Id header is required; send initialize to start a session"
                }),
              id
            )
          }
          if (
            isRequest && admission.protocol?.runtime._tag === "Stateless" &&
            !((admission.protocol as unknown as McpProtocol.ProtocolAdapter).handlerRpcs?.requests.has(
              input.method as string
            ) ??
              admission.protocol.clientRpcs.requests.has(input.method as string))
          ) {
            return reject(404, new PublicMcpSchema.MethodNotFound({ message: `Method not found: ${input.method}` }), id)
          }
          return accept(
            !isRequest || !hasId,
            Predicate.hasProperty(input, "method") && input.method === "subscriptions/listen",
            admission.binding === undefined ? undefined : headers[MCP_SESSION_ID_HEADER],
            isInitialize && isRequest && hasId && admission.protocol?.runtime._tag !== "Stateless"
          )
        })
      ),
    effectLogLevel: (clientId, headers, fallback) => stateful?.effectLogLevel(clientId, headers, fallback) ?? fallback,
    disconnect: (clientId) => stateful?.disconnect(clientId),
    terminateHttpSession: (headers) =>
      Effect.suspend(() => {
        const sessionId = headers[MCP_SESSION_ID_HEADER]
        if (sessionId === undefined) {
          return Effect.succeed(HttpServerResponse.empty({ status: 400 }))
        }
        const selection = selectHttpSession(headers, false)
        if (selection._tag === "Rejected") {
          return Effect.succeed(jsonRpcError(selection.status, selection.error))
        }
        const binding = selection.binding!
        stateful!.terminateSession(sessionId)
        return Effect.as(
          Effect.forEach(sessionTerminationListeners, (listener) => listener(binding), { discard: true }),
          HttpServerResponse.empty({ status: 204 })
        )
      }),
    onSessionTerminated: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          sessionTerminationListeners.add(listener)
        }),
        () =>
          Effect.sync(() => {
            sessionTerminationListeners.delete(listener)
          })
      ),
    deliveryClientIds: () => stateful?.initializedClientIds() ?? [],
    // Stateless HTTP clients cannot set a log level, so they receive no logs.
    canDeliver: (clientId, headers, notification, fallback, listChangeRevision) =>
      !(statelessHttp && notification._tag === "LoggingMessage") &&
      (stateful?.canDeliver(clientId, headers, notification, fallback, listChangeRevision) ?? true),
    installHandlers: Effect.fnUntraced(function*(options) {
      const contextMap = new Map<string, unknown>()
      const installationContext: McpProtocol.HandlerInstallationContext = {
        subscribeServerNotifications: options.subscribeServerNotifications,
        getListChangeRevision: options.getListChangeRevision,
        awaitClientEnd: options.awaitClientEnd,
        ...(options.sendNotification === undefined ? {} : { sendNotification: options.sendNotification }),
        ...(options.markSubscriptionCancelled === undefined
          ? {}
          : { markSubscriptionCancelled: options.markSubscriptionCancelled }),
        ...(options.terminateSubscription === undefined
          ? {}
          : { terminateSubscription: options.terminateSubscription }),
        supportedVersions: protocolVersions,
        serverInfo: options.serverInfo,
        registrationPresence: options.core.registrationPresence
      }
      const handlerTarget = registry.handlerTarget(contextMap, installationContext)
      for (const protocol of registry.protocols) {
        if (protocol.runtime._tag === "Stateless") {
          yield* protocol.installHandlers(options.core, undefined, handlerTarget)
          continue
        }
        if (stateful === undefined) {
          return yield* Effect.die("MCP sessionful runtime invariant failed")
        }
        yield* handlerTarget.install(protocol, PingRpcs, PingRpcs.of({ ping: () => Effect.succeed({}) }))
        const lifecycle: McpProtocol.LifecycleRuntime = {
          initialize: Effect.fnUntraced(function*(protocolVersion, profile, clientId) {
            const presence = yield* options.core.registrationPresence
            return yield* Effect.withFiber((fiber) => {
              const httpRequest = Context.getOrUndefined(fiber.context, HttpServerRequest.HttpServerRequest)
              const capabilities: Types.Mutable<McpCore.CanonicalServerCapabilities> = {
                completions: true,
                ...(statelessHttp ? {} : { logging: true }),
                ...(presence.tools ? { tools: { listChanged: !statelessHttp } } : {}),
                ...(presence.resources
                  ? { resources: { listChanged: !statelessHttp, subscribe: httpRequest === undefined } }
                  : {}),
                ...(presence.prompts ? { prompts: { listChanged: !statelessHttp } } : {})
              }
              const extensions = McpSkills.declareExtension(options.serverInfo.extensions, presence.skills)
              if (extensions !== undefined) capabilities.extensions = extensions
              const responseHeaders: Record<string, string> = {
                [MCP_PROTOCOL_VERSION_HEADER]: protocol.protocolVersion
              }
              // Stateless HTTP keeps no record of the client.
              if (!statelessHttp) {
                const registration: McpStatefulRuntime.Registration = {
                  initializePayload: PublicMcpSchema.Initialize.payloadSchema.make({
                    protocolVersion,
                    capabilities: profile.clientCapabilities,
                    clientInfo: profile.clientInfo!,
                    _meta: profile.requestMetadata
                  }),
                  negotiatedProfile: profile,
                  protocol: protocol as PublicMcpProtocol.ProtocolAdapter,
                  supportsResourceSubscriptions: httpRequest === undefined &&
                    capabilities.resources?.subscribe === true,
                  logLevel: options.defaultLogLevel,
                  listChangeRevision: options.getListChangeRevision?.() ?? 0
                }
                if (httpRequest === undefined) {
                  stateful.registerConnection(clientId, registration)
                } else {
                  const sessionId = SecureRandom.uuidV4Unsafe()
                  const hold = initializeHolds.get(httpRequest)
                  stateful.registerHttp(sessionId, registration, hold !== undefined)
                  if (hold !== undefined) hold.sessionId = sessionId
                  responseHeaders[MCP_SESSION_ID_HEADER] = sessionId
                }
              }
              if (httpRequest !== undefined) {
                appendPreResponseHandlerUnsafe(
                  fiber.context,
                  (_request, response) => Effect.succeed(HttpServerResponse.setHeaders(response, responseHeaders))
                )
              }
              return Effect.succeed({
                capabilities,
                instructions: options.serverInfo.instructions,
                serverInfo: PublicMcpSchema.Implementation.make({
                  name: options.serverInfo.name,
                  version: options.serverInfo.version,
                  description: options.serverInfo.description,
                  websiteUrl: options.serverInfo.websiteUrl,
                  icons: options.serverInfo.icons
                })
              })
            })
          }),
          setLogLevel: statelessHttp
            ? () =>
              Effect.fail(
                new McpProtocol.ProtocolError({
                  code: PublicMcpSchema.METHOD_NOT_FOUND_ERROR_CODE,
                  message: "Logging is not supported"
                })
              )
            : stateful.setLogLevel,
          subscribe: stateful.subscribe,
          unsubscribe: (uri, clientId, headers) =>
            Effect.tap(
              stateful.unsubscribe(uri, clientId, headers),
              () => Effect.sync(() => options.onResourceUnsubscribed?.(uri, clientId))
            ),
          clientNotification: Effect.fnUntraced(function*(notification, clientId) {
            // HTTP delivery reads clientStates; stateless HTTP keeps no record of the client.
            if (notification._tag === "Initialized" && !statelessHttp) {
              stateful.markInitialized(clientId)
            }
          })
        }
        yield* protocol.installHandlers(options.core, lifecycle, handlerTarget)
      }
      return Context.makeUnsafe(contextMap)
    })
  })
})

/**
 * @internal
 */
export interface RuntimeOptions {
  readonly maxSessions?: number | "unbounded" | undefined
  /**
   * `"stateless"` serves legacy HTTP protocols without sessions.
   */
  readonly sessionMode?: "stateful" | "stateless" | undefined
}

/**
 * @internal
 */
export const layer = (
  protocols: NonEmptyReadonlyArray<PublicMcpProtocol.AnyProtocolAdapter>,
  options?: RuntimeOptions
): Layer.Layer<ServerRuntime, Cause.IllegalArgumentError> => Layer.effect(ServerRuntime)(make(protocols, options))
