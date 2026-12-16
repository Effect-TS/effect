import { assert, describe, it } from "@effect/vitest"
import * as McpCore from "effect/ai/internal/mcpCore"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { CurrentLogLevel } from "effect/References"
import * as RpcClient from "effect/rpc/RpcClient"
import type * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"
import { makeHttpHarness } from "./TestUtils/McpHttpHarness.ts"
import { readMcpHttpResponse } from "./TestUtils/McpHttpResponse.ts"
import { makeServerLayer } from "./TestUtils/McpServerLayer.ts"

const ServerIcon = McpSchema.Icon.make({
  src: "https://example.com/server.svg",
  mimeType: "image/svg+xml",
  sizes: ["48x48", "any"],
  theme: "dark"
})
const ResourceIcon = McpSchema.Icon.make({ src: "https://example.com/resource.svg" })
const PromptIcon = McpSchema.Icon.make({ src: "https://example.com/prompt.svg" })
const ToolIcon = McpSchema.Icon.make({ src: "https://example.com/tool.svg" })

const SharedTool = Tool.make("shared", {
  parameters: Tool.EmptyParams,
  success: Schema.String
}).annotate(Tool.Title, "Shared tool title")

const JsonArrayTool = Tool.make("json-array", {
  parameters: Tool.EmptyParams,
  success: Schema.Tuple([Schema.String, Schema.Null])
})

const StructuredOnlyTool = Tool.make("structured-only", {
  parameters: Tool.EmptyParams,
  success: Schema.Struct({ value: Schema.String })
}).annotate(
  McpSchema.EnabledWhen,
  (client) => client.protocolVersion === "2025-06-18"
)

const UnionResultTool = Tool.make("union-result", {
  parameters: Tool.EmptyParams,
  success: Schema.Union([
    Schema.Struct({ _tag: Schema.Literal("a"), a: Schema.Number }),
    Schema.Struct({ _tag: Schema.Literal("b"), b: Schema.String })
  ])
})

const IdentifiedResultTool = Tool.make("identified-result", {
  parameters: Tool.EmptyParams,
  success: Schema.Struct({ value: Schema.String }).annotate({ identifier: "IdentifiedResult" })
})

const ValidatedTool = Tool.make("validated", {
  parameters: Schema.Struct({
    value: Schema.String
  }),
  success: Schema.String
})

const CapabilityTool = Tool.make("capability", {
  parameters: Tool.EmptyParams,
  success: Schema.String,
  dependencies: [McpSchema.McpRequestContext]
})

const InitializeMetadataTool = Tool.make("initialize-metadata", {
  parameters: Tool.EmptyParams,
  success: Schema.String,
  dependencies: [McpSchema.McpRequestContext]
})

const LogLevelTool = Tool.make("log-level", {
  parameters: Tool.EmptyParams,
  success: Schema.String,
  dependencies: [CurrentLogLevel]
})

const CapabilityGatedTool = Tool.make("capability-gated", {
  parameters: Tool.EmptyParams,
  success: Schema.String
}).annotate(
  McpSchema.EnabledWhen,
  (client) =>
    client.clientInfo?.name === "allowed-client" &&
    client.capabilities.roots !== undefined
)

class RootsUnavailable extends Schema.TaggedError<RootsUnavailable>()("RootsUnavailable", {}) {}

const InputRequiredTool = Tool.make("input-required", {
  parameters: Tool.EmptyParams,
  success: Schema.String,
  failure: McpSchema.InputRequired,
  dependencies: [McpSchema.McpRequestContext]
})

const InputRequiredReturnTool = Tool.make("input-required-return", {
  parameters: Tool.EmptyParams,
  success: Schema.String,
  failure: Schema.Union([McpSchema.InputRequired, RootsUnavailable]),
  failureMode: "return",
  dependencies: [McpSchema.McpRequestContext]
})

// Declares no failures, so a value shaped like InputRequired only encodes through the built-in ExecutionFailure.
const UndeclaredInputRequiredTool = Tool.make("undeclared-input-required", {
  parameters: Tool.EmptyParams,
  failureMode: "return"
})

const TestToolkit = Toolkit.make(
  Tool.make("preview", {
    parameters: Schema.Struct({ caption: Schema.String }),
    success: Schema.Struct({ caption: Schema.String, png: Schema.Uint8ArrayFromBase64 }),
    failure: Schema.String
  }),
  SharedTool,
  JsonArrayTool,
  StructuredOnlyTool,
  UnionResultTool,
  IdentifiedResultTool,
  ValidatedTool,
  CapabilityTool,
  InitializeMetadataTool,
  LogLevelTool,
  CapabilityGatedTool,
  InputRequiredTool,
  InputRequiredReturnTool,
  UndeclaredInputRequiredTool
)

const FamilyResource = McpServer.resource({
  uri: "file:///canonical.txt",
  name: "canonical",
  description: "Canonical resource",
  mimeType: "text/plain",
  content: Effect.succeed("canonical resource")
})

const FamilyPrompt = McpServer.prompt({
  name: "canonical-prompt",
  description: "Canonical prompt",
  parameters: {
    style: Schema.String
  },
  completion: {
    style: () => Effect.succeed(["short", "long"])
  },
  content: ({ style }) => Effect.succeed(`Use the ${style} style`)
})

const InputResource = McpServer.resource({
  uri: "file:///input-context.txt",
  name: "input-context",
  content: McpSchema.McpRequestContext.useSync((context) =>
    JSON.stringify({ inputResponses: context.inputResponses, requestState: context.requestState })
  )
})

const InputPrompt = McpServer.prompt({
  name: "input-context",
  content: () =>
    McpSchema.McpRequestContext.useSync((context) =>
      JSON.stringify({ inputResponses: context.inputResponses, requestState: context.requestState })
    )
})

const AudioPrompt = McpServer.prompt({
  name: "audio-prompt",
  content: () =>
    Effect.succeed([{
      role: "user",
      content: McpSchema.AudioContent.make({
        data: new Uint8Array([1, 2, 3]),
        mimeType: "audio/wav"
      })
    }])
})

const ResourceLinkPrompt = McpServer.prompt({
  name: "resource-link-prompt",
  content: () =>
    Effect.succeed([{
      role: "user",
      content: McpSchema.ResourceLink.make({
        uri: "file:///canonical.txt",
        name: "canonical"
      })
    }])
})

const MrtrTool = new McpSchema.Tool({
  name: "mrtr-elicitation",
  description: "Requires client input before completing",
  inputSchema: { type: "object" }
})

// Requests the client's roots on the first call and completes once the retry carries them.
const requestRoots = () =>
  McpSchema.McpRequestContext.use((request) =>
    request.inputResponses?.roots === undefined
      ? Effect.fail(new McpSchema.InputRequired({ inputRequests: { roots: { method: "roots/list" } } }))
      : Effect.succeed("resumed")
  )

interface TestState {
  sharedInvocations: number
  structuredInvocations: number
  capabilityInvocations: number
}

const makeFixture = Effect.fnUntraced(function*(
  extensions?: NonNullable<McpSchema.ServerCapabilities["extensions"]>
) {
  const state: TestState = {
    sharedInvocations: 0,
    structuredInvocations: 0,
    capabilityInvocations: 0
  }
  const toolkitLayer = McpServer.toolkit(TestToolkit, {
    content: {
      preview: ({ caption, png }) => {
        if (caption === "broken") throw new Error("private renderer error")
        return [
          { type: "text", text: caption },
          { type: "image", data: png, mimeType: "image/png" },
          { type: "resource", resource: { uri: "test://preview", text: caption } }
        ]
      }
    }
  }).pipe(
    Layer.provideMerge(TestToolkit.toLayer(TestToolkit.of({
      preview: ({ caption }) =>
        caption === "missing"
          ? Effect.fail("not found")
          : Effect.succeed({ caption, png: Uint8Array.of(137, 80, 78, 71) }),
      shared: () =>
        Effect.sync(() => {
          state.sharedInvocations++
          return "shared-result"
        }),
      "json-array": () => Effect.succeed(["array", null] as const),
      "structured-only": () =>
        Effect.sync(() => {
          state.structuredInvocations++
          return { value: "structured-result" }
        }),
      "union-result": () => Effect.succeed({ _tag: "a" as const, a: 1 }),
      "identified-result": () => Effect.succeed({ value: "identified" }),
      validated: ({ value }) => Effect.succeed(value),
      capability: () =>
        McpServer.clientCapabilities.pipe(
          Effect.map((capabilities) => {
            state.capabilityInvocations++
            return JSON.stringify(capabilities)
          })
        ),
      "initialize-metadata": () =>
        McpSchema.McpRequestContext.useSync((context) => JSON.stringify(context.requestMetadata)),
      "log-level": () => CurrentLogLevel,
      "capability-gated": () => Effect.succeed("visible"),
      "input-required": requestRoots,
      "input-required-return": requestRoots,
      // Untyped handlers can still fail with a value the tool does not declare.
      "undeclared-input-required": () =>
        Effect.fail({
          _tag: "InputRequired",
          type: "execution-denied",
          reason: "denied",
          requestState: "state"
        }) as Effect.Effect<never>
    })))
  )
  const mrtrToolLayer = Layer.effectDiscard(
    Effect.gen(function*() {
      const server = yield* McpServer.McpServer
      yield* server.addTool({
        tool: MrtrTool,
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.InputRequired({
              inputRequests: { roots: { method: "roots/list" } }
            })
          )
      })
    })
  )
  const serverLayer = Layer.mergeAll(
    toolkitLayer,
    mrtrToolLayer,
    FamilyResource,
    FamilyPrompt,
    InputResource,
    InputPrompt,
    AudioPrompt,
    ResourceLinkPrompt
  ).pipe(
    Layer.provide(McpServer.layerHttp({
      name: "ProtocolAdapterServer",
      version: "1.0.0",
      description: "Protocol adapter fixture",
      websiteUrl: "https://example.com/mcp",
      icons: [McpSchema.Icon.make({
        src: "https://example.com/server.svg",
        mimeType: "image/svg+xml",
        sizes: ["any"]
      })],
      path: "/mcp",
      extensions,
      protocols: [
        McpProtocol.v2026_07_28,
        McpProtocol.v2025_11_25,
        McpProtocol.v2025_06_18,
        McpProtocol.v2025_03_26,
        McpProtocol.v2024_11_05
      ]
    }))
  )
  const harness = yield* makeHttpHarness(serverLayer)
  return { ...harness, state }
})

interface LowLevelTestState {
  imageInvocations: number
  audioInvocations: number
  resourceLinkInvocations: number
  projectionMismatchInvocations: number
  argumentObservations: Array<unknown>
  duplicateInvocations: Array<"first" | "second">
}

const makeLowLevelFixture = Effect.fnUntraced(function*() {
  const state: LowLevelTestState = {
    imageInvocations: 0,
    audioInvocations: 0,
    resourceLinkInvocations: 0,
    projectionMismatchInvocations: 0,
    argumentObservations: [],
    duplicateInvocations: []
  }
  const registrations = Layer.effectDiscard(
    Effect.gen(function*() {
      const server = yield* McpServer.McpServer
      const makeTool = (name: string, description: string) =>
        new McpSchema.Tool({
          name,
          description,
          inputSchema: {
            type: "object",
            properties: {}
          }
        })

      yield* server.addResource({
        resource: new McpSchema.Resource({
          uri: "file:///metadata.txt",
          name: "metadata-resource",
          icons: [ResourceIcon],
          _meta: { descriptor: "fixture" }
        }),
        annotations: Context.empty(),
        handle: Effect.succeed(
          McpSchema.ReadResourceResult.make({
            contents: [{ uri: "file:///metadata.txt", text: "metadata" }],
            _meta: { result: "fixture" }
          })
        )
      })
      yield* server.addPrompt({
        prompt: new McpSchema.Prompt({
          name: "metadata-prompt",
          icons: [PromptIcon],
          _meta: { descriptor: "fixture" }
        }),
        annotations: Context.empty(),
        completions: {
          value: () =>
            Effect.succeed(
              McpSchema.CompleteResult.make({
                completion: { values: ["metadata"] },
                _meta: { result: "fixture" }
              })
            )
        },
        handle: () =>
          Effect.succeed(
            McpSchema.GetPromptResult.make({
              messages: [{
                role: "user",
                content: { type: "text", text: "metadata", _meta: { content: "fixture" } }
              }],
              _meta: { result: "fixture" }
            })
          )
      })

      yield* server.addTool({
        tool: new McpSchema.Tool({
          name: "boolean-properties",
          inputSchema: {
            type: "object",
            properties: {
              anything: true,
              forbidden: false,
              nested: { type: "object", properties: { unchanged: false } },
              referenced: { $ref: "#/$defs/Referenced" }
            },
            additionalProperties: false,
            $defs: { Referenced: { type: "string" } }
          }
        }),
        annotations: Context.empty(),
        handle: () => Effect.succeed(new McpSchema.CallToolResult({ content: [] }))
      })
      yield* server.addTool({
        tool: new McpSchema.Tool({
          name: "title-precedence",
          title: "Canonical title",
          icons: [ToolIcon],
          inputSchema: {
            type: "object",
            properties: {}
          },
          annotations: {
            title: "Legacy annotation title"
          }
        }),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{ type: "text", text: "title" }]
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("projection-mismatch", "Claims old support but returns audio"),
        annotations: Context.empty(),
        handle: () =>
          Effect.sync(() => {
            state.projectionMismatchInvocations++
            return new McpSchema.CallToolResult({
              content: [{
                type: "audio",
                data: new Uint8Array([1]),
                mimeType: "audio/wav"
              }]
            })
          })
      })
      yield* server.addTool({
        tool: makeTool("internal-failure", "Fails with an internal error"),
        annotations: Context.empty(),
        handle: () => Effect.fail(new McpSchema.InternalError({ message: "database unavailable" }))
      })
      yield* server.addTool({
        tool: makeTool("arguments", "Argument normalization probe"),
        annotations: Context.empty(),
        handle: (payload) =>
          Effect.sync(() => {
            state.argumentObservations.push(payload)
            return new McpSchema.CallToolResult({
              content: [{ type: "text", text: "arguments" }]
            })
          })
      })
      yield* server.addTool({
        tool: makeTool("image", "Image for both revisions"),
        annotations: Context.empty(),
        handle: () =>
          Effect.sync(() => {
            state.imageInvocations++
            return new McpSchema.CallToolResult({
              content: [{
                type: "image",
                data: new Uint8Array([1, 2, 3]),
                mimeType: "image/png"
              }]
            })
          })
      })
      yield* server.addTool({
        tool: makeTool("binary-resource", "Binary embedded resource"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{
                type: "resource",
                resource: {
                  uri: "file:///binary.dat",
                  mimeType: "application/octet-stream",
                  blob: new Uint8Array([7, 8, 9])
                }
              }]
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("annotated-resource", "Annotated embedded resource"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{
                type: "resource",
                resource: {
                  uri: "file:///annotated.txt",
                  mimeType: "text/plain",
                  text: "annotated",
                  _meta: { source: "fixture" }
                },
                annotations: {
                  audience: ["assistant"],
                  priority: 0.75,
                  lastModified: "2026-08-13T00:00:00Z"
                },
                _meta: { content: "fixture" }
              }],
              _meta: { result: "fixture" }
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("audio", "Current-revision audio"),
        annotations: Context.empty(),
        handle: () =>
          Effect.sync(() => {
            state.audioInvocations++
            return new McpSchema.CallToolResult({
              content: [{
                type: "audio",
                data: new Uint8Array([4, 5, 6]),
                mimeType: "audio/wav"
              }]
            })
          })
      })
      yield* server.addTool({
        tool: new McpSchema.Tool({
          name: "schema-output",
          description: "Tool with an output schema",
          inputSchema: {
            type: "object",
            properties: {}
          },
          outputSchema: {
            type: "object",
            properties: {
              value: { type: "string" }
            },
            required: ["value"]
          },
          _meta: { descriptor: "fixture" }
        }),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{ type: "text", text: "schema" }]
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("structured-object", "Object structured content"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{ type: "text", text: "structured" }],
              structuredContent: { value: "fixture" }
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("structured-scalar", "Scalar structured content"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{ type: "text", text: "structured" }],
              structuredContent: "fixture"
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("structured-string-mirror", "Mirrored string structured content"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{ type: "text", text: JSON.stringify("fixture") }],
              structuredContent: "fixture"
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("structured-string-multiple", "Multiple content blocks"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed(
            new McpSchema.CallToolResult({
              content: [{ type: "text", text: JSON.stringify("fixture") }, { type: "text", text: "extra" }],
              structuredContent: "fixture"
            })
          )
      })
      yield* server.addTool({
        tool: makeTool("invalid-structured-content", "Non-JSON structured content"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed({
            content: [{ type: "text", text: "invalid" }],
            structuredContent: Symbol("not-json")
          } as unknown as McpSchema.CallToolResult)
      })
      // JSON.stringify would silently turn these nested values into null or {}.
      yield* server.addTool({
        tool: makeTool("invalid-nested-json", "Nested non-JSON values"),
        annotations: Context.empty(),
        handle: () =>
          Effect.succeed({
            content: [{ type: "text", text: "invalid" }],
            structuredContent: { count: Number.NaN },
            _meta: { seen: new Map() }
          } as unknown as McpSchema.CallToolResult)
      })
      yield* server.addTool({
        tool: makeTool("resource-link", "Current-revision resource link"),
        annotations: Context.empty(),
        handle: () =>
          Effect.sync(() => {
            state.resourceLinkInvocations++
            return new McpSchema.CallToolResult({
              content: [{
                type: "resource_link",
                name: "linked",
                title: "Linked resource",
                description: "A linked fixture",
                uri: "file:///linked.txt",
                mimeType: "text/plain",
                annotations: {
                  audience: ["user"],
                  priority: 0.5
                },
                size: 42,
                _meta: { source: "fixture" }
              }]
            })
          })
      })
      yield* server.addTool({
        tool: makeTool("duplicate", "first descriptor"),
        annotations: Context.empty(),
        handle: () =>
          Effect.sync(() => {
            state.duplicateInvocations.push("first")
            return new McpSchema.CallToolResult({
              content: [{ type: "text", text: "first" }]
            })
          })
      })
      yield* server.addTool({
        tool: makeTool("duplicate", "second descriptor"),
        annotations: Context.empty(),
        handle: () =>
          Effect.sync(() => {
            state.duplicateInvocations.push("second")
            return new McpSchema.CallToolResult({
              content: [{ type: "text", text: "second" }]
            })
          })
      })
    })
  )
  const serverLayer = registrations.pipe(
    Layer.provide(McpServer.layerHttp({
      name: "LowLevelProtocolAdapterServer",
      version: "1.0.0",
      description: "Low-level protocol adapter fixture",
      websiteUrl: "https://example.com/low-level-mcp",
      icons: [ServerIcon],
      path: "/mcp",
      protocols: [
        McpProtocol.v2026_07_28,
        McpProtocol.v2025_11_25,
        McpProtocol.v2025_06_18,
        McpProtocol.v2025_03_26,
        McpProtocol.v2024_11_05
      ]
    }))
  )
  const harness = yield* makeHttpHarness(serverLayer)
  return { ...harness, state }
})

const JsonRpcResponse = Schema.Union([
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.Number,
    result: Schema.Record(Schema.String, Schema.Unknown)
  }),
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.NullOr(Schema.Number),
    error: Schema.Struct({
      code: Schema.Number,
      message: Schema.String,
      data: Schema.optionalKey(Schema.Unknown)
    })
  })
])
type JsonRpcResponse = typeof JsonRpcResponse.Type

const decodeJsonRpcResponse = Schema.decodeUnknownEffect(JsonRpcResponse)

const readJsonRpcResponse = (response: Response) =>
  readMcpHttpResponse(response).pipe(Effect.flatMap(decodeJsonRpcResponse))

const modernMetadata = (
  capabilities: Record<string, unknown> = {},
  clientInfo: { readonly name: string; readonly version: string } = {
    name: "ModernProtocolAdapterClient",
    version: "1.0.0"
  }
) => ({
  "io.modelcontextprotocol/protocolVersion": McpProtocol.v2026_07_28.protocolVersion,
  "io.modelcontextprotocol/clientCapabilities": capabilities,
  "io.modelcontextprotocol/clientInfo": clientInfo
})

const modernRequest = (
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  metadata: Record<string, unknown> = modernMetadata()
) => ({
  jsonrpc: "2.0",
  id,
  method,
  params: { ...params, _meta: metadata }
})

const modernHeaders = (
  method: string,
  protocolVersion: string = McpProtocol.v2026_07_28.protocolVersion
): HeadersInit => ({
  "MCP-Protocol-Version": protocolVersion,
  "Mcp-Method": method
})

const initialize = Effect.fnUntraced(function*(
  post: Effect.Success<ReturnType<typeof makeFixture>>["post"],
  protocolVersion: "2025-11-25" | "2025-06-18" | "2025-03-26" | "2024-11-05",
  options?: {
    readonly capabilities?: Record<string, unknown>
    readonly clientInfo?: {
      readonly name: string
      readonly version: string
    }
  }
) {
  const response = yield* post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: options?.capabilities ?? {},
      clientInfo: options?.clientInfo ?? {
        name: "ProtocolAdapterClient",
        version: "1.0.0"
      }
    }
  })
  const body = yield* readJsonRpcResponse(response)
  if (!("result" in body)) {
    return yield* Effect.die(`Initialization failed: ${body.error.message}`)
  }
  const sessionId = response.headers.get("Mcp-Session-Id")
  Assert.notNull(sessionId)
  Assert.strictEquals(body.result.protocolVersion, protocolVersion)

  let requestId = 1
  const request = Effect.fnUntraced(function*(method: string, params?: unknown) {
    const response = yield* post({
      jsonrpc: "2.0",
      id: ++requestId,
      method,
      ...(params === undefined ? {} : { params })
    }, {
      "Mcp-Protocol-Version": protocolVersion,
      "Mcp-Session-Id": sessionId
    })
    return yield* readJsonRpcResponse(response)
  })

  return { initializeResult: body.result, protocolVersion, request, sessionId }
})

const resultOf = (message: JsonRpcResponse): Record<string, unknown> => {
  if (!("result" in message)) {
    Assert.fail(`Expected result, received error ${message.error.code}: ${message.error.message}`)
  }
  return message.result
}

const errorOf = (message: JsonRpcResponse): {
  readonly code: number
  readonly message: string
} => {
  if (!("error" in message)) {
    Assert.fail("Expected error, received result")
  }
  return message.error
}

const listedTools = (message: JsonRpcResponse): ReadonlyArray<Record<string, unknown>> => {
  const tools = resultOf(message).tools
  return Schema.decodeUnknownSync(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)))(tools)
}

const textResult = (message: JsonRpcResponse): string => {
  const content = resultOf(message).content
  const [first] = Schema.decodeUnknownSync(
    Schema.NonEmptyArray(Schema.Record(Schema.String, Schema.Unknown))
  )(content)
  Assert.strictEquals(first.type, "text")
  return Schema.decodeUnknownSync(Schema.String)(first.text)
}

describe("McpServer protocol adapters", () => {
  it.effect("should negotiate a stateful protocol when initialize offers the stateless revision", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const response = yield* fixture.post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2026-07-28",
          capabilities: {},
          clientInfo: { name: "legacy-client", version: "1.0.0" }
        }
      })
      const message = yield* readJsonRpcResponse(response)

      Assert.strictEquals(response.status, 200)
      Assert.notNull(response.headers.get("Mcp-Session-Id"))
      Assert.strictEquals(resultOf(message).protocolVersion, "2025-11-25")
    }))

  // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#backward-compatibility
  it.effect("should ignore a recognized legacy session when dispatching a modern request", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const legacy = yield* initialize(fixture.post, "2025-11-25")
      const body = modernRequest(19, "server/discover")
      const withoutSession = yield* fixture.post(body, modernHeaders("server/discover"))
      const expected = resultOf(yield* readJsonRpcResponse(withoutSession))
      const withSession = yield* fixture.post(body, {
        ...modernHeaders("server/discover"),
        "Mcp-Session-Id": legacy.sessionId
      })
      const actual = yield* readJsonRpcResponse(withSession)

      Assert.equals(resultOf(actual), expected)
      Assert.isNull(withSession.headers.get("Mcp-Session-Id"))
      Assert.equals(resultOf(yield* legacy.request("ping", {})), {})
    }))

  it.effect("should discover the modern server without initialization or a session", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const response = yield* fixture.post(
        modernRequest(19, "server/discover"),
        modernHeaders("server/discover")
      )
      const message = yield* readJsonRpcResponse(response)
      const result = resultOf(message)

      Assert.strictEquals(response.status, 200)
      Assert.isNull(response.headers.get("Mcp-Session-Id"))
      Assert.equals(result.supportedVersions, [
        "2026-07-28",
        "2025-11-25",
        "2025-06-18",
        "2025-03-26",
        "2024-11-05"
      ])
    }))

  it.effect("should expose continuation input to modern resource and prompt handlers", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const continuation = {
        inputResponses: { roots: { roots: [{ uri: "file:///workspace" }] } },
        requestState: "round-2"
      }
      const cases = [
        {
          method: "resources/read",
          params: { uri: "file:///input-context.txt", ...continuation },
          read: (result: Record<string, unknown>) =>
            (result.contents as ReadonlyArray<{ readonly text: string }>)[0]!.text
        },
        {
          method: "prompts/get",
          params: { name: "input-context", ...continuation },
          read: (result: Record<string, unknown>) =>
            (result.messages as ReadonlyArray<{ readonly content: { readonly text: string } }>)[0]!.content.text
        }
      ] as const

      for (const [index, testCase] of cases.entries()) {
        const response = yield* fixture.post(
          modernRequest(index + 30, testCase.method, testCase.params),
          {
            ...modernHeaders(testCase.method),
            "Mcp-Name": testCase.method === "resources/read" ?
              "file:///input-context.txt" :
              "input-context"
          }
        )
        const message = yield* readJsonRpcResponse(response)
        Assert.equals(JSON.parse(testCase.read(resultOf(message))), continuation)
      }
    }))

  it.effect("should keep log levels isolated when one session updates its level", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const first = yield* initialize(fixture.post, "2025-06-18")
      const second = yield* initialize(fixture.post, "2025-06-18")

      resultOf(yield* first.request("logging/setLevel", { level: "debug" }))

      Assert.strictEquals(
        textResult(yield* first.request("tools/call", { name: "log-level" })),
        "Debug"
      )
      Assert.strictEquals(
        textResult(yield* second.request("tools/call", { name: "log-level" })),
        "Info"
      )
    }))

  describe("registration request context", () => {
    // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#earlier-streamable-http-revisions
    // Effect must not expose a captured legacy client service to a stateless invocation.
    it.effect("should omit a legacy client when a toolkit registered in a session handles a stateless request", () =>
      Effect.gen(function*() {
        const sessionToolkit = Toolkit.make(Tool.make("session-owner", {
          success: Schema.Struct({ client: Schema.String, hasSession: Schema.Boolean }),
          dependencies: [McpSchema.McpRequestContext]
        }))
        const registration = Layer.effectDiscard(McpServer.McpServer.use((server) =>
          server.addTool({
            tool: new McpSchema.Tool({ name: "register", inputSchema: { type: "object" } }),
            annotations: Context.empty(),
            handle: () =>
              McpServer.registerToolkit(sessionToolkit).pipe(
                Effect.provide(sessionToolkit.toLayer({
                  "session-owner": Effect.fnUntraced(function*() {
                    const request = yield* McpSchema.McpRequestContext
                    const session = yield* Effect.serviceOption(McpSchema.McpServerClient)
                    return { client: request.clientInfo!.name, hasSession: Option.isSome(session) }
                  })
                })),
                Effect.provideService(McpServer.McpServer, server),
                Effect.as(new McpSchema.CallToolResult({ content: [] }))
              )
          })
        ))
        const harness = yield* makeHttpHarness(registration.pipe(Layer.provideMerge(makeServerLayer({
          name: "RegistrationContext",
          protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_06_18]
        }))))
        const initialized = yield* harness.post({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "Alice", version: "1" }
          }
        })
        yield* readMcpHttpResponse(initialized)
        const sessionId = initialized.headers.get("mcp-session-id")
        Assert.notNull(sessionId)
        const legacyHeaders = { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" }
        // https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle#initialization
        yield* harness.post({ jsonrpc: "2.0", method: "notifications/initialized" }, legacyHeaders)
        const registered = yield* harness.post({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "register" }
        }, legacyHeaders).pipe(
          Effect.flatMap(readMcpHttpResponse)
        )
        assert.deepNestedPropertyVal(registered, "result.content", [])
        const invoked = yield* harness.post({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "session-owner",
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "Bob", version: "1" }
            }
          }
        }, {
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "session-owner"
        }).pipe(Effect.flatMap(readMcpHttpResponse))
        assert.deepNestedPropertyVal(invoked, "result.structuredContent", { client: "Bob", hasSession: false })
      }))

    // https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/logging#per-request-log-level
    // Effect registration must preserve the invoking request's metadata, HTTP headers, and derived log level.
    it.effect("should use the current HTTP request when another request registered the resource", () =>
      Effect.gen(function*() {
        const registration = Layer.effectDiscard(McpServer.McpServer.use((server) =>
          server.addTool({
            tool: new McpSchema.Tool({ name: "register", inputSchema: { type: "object" } }),
            annotations: Context.empty(),
            handle: () =>
              McpServer.registerResource({
                uri: "file:///http-owner",
                name: "http-owner",
                content: Effect.gen(function*() {
                  const request = yield* McpSchema.McpRequestContext
                  const http = Option.getOrThrow(yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest))
                  const level = yield* CurrentLogLevel
                  return `${request.clientInfo?.name}:${request.requestMetadata?.owner}:${
                    http.headers["x-owner"]
                  }:${level}`
                })
              }).pipe(
                Effect.provideService(McpServer.McpServer, server),
                Effect.as(new McpSchema.CallToolResult({ content: [] }))
              )
          })
        ))
        const harness = yield* makeHttpHarness(registration.pipe(Layer.provideMerge(makeServerLayer({
          name: "RegistrationContext",
          protocols: [McpProtocol.v2026_07_28]
        }))))
        const request = (name: string, method: string, params: Record<string, unknown>) =>
          harness.post({
            jsonrpc: "2.0",
            id: name,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": { name, version: "1" },
                "io.modelcontextprotocol/logLevel": name === "Alice" ? "error" : "debug",
                owner: name
              }
            }
          }, {
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": method,
            "mcp-name": method === "tools/call" ? "register" : "file:///http-owner",
            "x-owner": name
          }).pipe(Effect.flatMap(readMcpHttpResponse))
        assert.deepNestedPropertyVal(yield* request("Alice", "tools/call", { name: "register" }), "result.content", [])
        assert.deepNestedPropertyVal(
          yield* request("Bob", "resources/read", { uri: "file:///http-owner" }),
          "result.contents",
          [
            { uri: "file:///http-owner", text: "Bob:Bob:Bob:Debug" }
          ]
        )
      }))
  })

  it.effect("should isolate interleaved stateful and stateless request contexts", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const legacy = yield* initialize(fixture.post, "2025-11-25", {
        capabilities: { roots: {} },
        clientInfo: { name: "legacy-client", version: "1.0.0" }
      })

      Assert.strictEquals(
        textResult(yield* legacy.request("tools/call", { name: "capability" })),
        JSON.stringify({ roots: {} })
      )

      const modernResponse = yield* fixture.post(
        modernRequest(
          20,
          "tools/call",
          { name: "capability", arguments: {} },
          modernMetadata({ sampling: {} }, {
            name: "modern-client",
            version: "2.0.0"
          })
        ),
        { ...modernHeaders("tools/call"), "Mcp-Name": "capability", "Mcp-Session-Id": "ignored-modern-session" }
      )
      const modern = yield* Effect.promise<unknown>(() => modernResponse.json()).pipe(
        Effect.flatMap(decodeJsonRpcResponse)
      )

      Assert.isNull(modernResponse.headers.get("Mcp-Session-Id"))
      Assert.strictEquals(textResult(modern), JSON.stringify({ sampling: {} }))
      Assert.strictEquals(
        textResult(yield* legacy.request("tools/call", { name: "capability" })),
        JSON.stringify({ roots: {} })
      )
    }))

  it.effect("should keep requests out of legacy routing when modern metadata is malformed", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const unsupportedVersion = "2099-01-01"
      const cases = [
        {
          name: "missing request metadata",
          body: { jsonrpc: "2.0", id: 30, method: "tools/list", params: {} },
          headers: modernHeaders("tools/list"),
          status: 400,
          code: McpSchema.INVALID_PARAMS_ERROR_CODE
        },
        {
          name: "missing protocol header",
          body: modernRequest(31, "tools/list"),
          headers: { "Mcp-Method": "tools/list" },
          status: 400,
          code: McpSchema.HEADER_MISMATCH_ERROR_CODE
        },
        {
          name: "malformed client identity",
          body: modernRequest(32, "tools/list", {}, {
            ...modernMetadata(),
            "io.modelcontextprotocol/clientInfo": true
          }),
          headers: modernHeaders("tools/list"),
          status: 200,
          code: McpSchema.INVALID_PARAMS_ERROR_CODE
        },
        {
          name: "unsupported protocol version",
          body: modernRequest(33, "tools/list", {}, {
            ...modernMetadata(),
            "io.modelcontextprotocol/protocolVersion": unsupportedVersion
          }),
          headers: modernHeaders("tools/list", unsupportedVersion),
          status: 400,
          code: -32022,
          supported: [
            "2026-07-28",
            "2025-11-25",
            "2025-06-18",
            "2025-03-26",
            "2024-11-05"
          ]
        },
        {
          name: "modern metadata on initialize",
          body: {
            jsonrpc: "2.0",
            id: 34,
            method: "initialize",
            params: {
              protocolVersion: "2025-11-25",
              capabilities: {},
              clientInfo: { name: "legacy-shape", version: "1.0.0" },
              _meta: modernMetadata()
            }
          },
          headers: modernHeaders("initialize"),
          status: 404,
          code: McpSchema.METHOD_NOT_FOUND_ERROR_CODE
        }
      ] as const

      for (const testCase of cases) {
        const response = yield* fixture.post(testCase.body, testCase.headers)
        const message = yield* readJsonRpcResponse(response)
        if (!("error" in message)) {
          Assert.fail(`${testCase.name}: expected error, received result`)
        }
        const error = message.error

        Assert.strictEquals(response.status, testCase.status, testCase.name)
        Assert.strictEquals(error.code, testCase.code, testCase.name)
        if ("supported" in testCase) {
          Assert.equals(
            (error.data as { readonly supported?: ReadonlyArray<string> } | undefined)?.supported,
            testCase.supported,
            testCase.name
          )
        }
      }
    }))

  it.effect("should reject client input when the selected protocol cannot encode it", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const legacy = yield* initialize(fixture.post, "2025-11-25")
      for (const name of [MrtrTool.name, "input-required", "input-required-return"]) {
        const legacyError = errorOf(yield* legacy.request("tools/call", { name, arguments: {} }))
        Assert.strictEquals(legacyError.code, McpSchema.INVALID_PARAMS_ERROR_CODE, name)
        Assert.match(legacyError.message, /Client input is not supported/, name)
      }
    }))

  it.effect("should request input and resume when a toolkit handler fails with InputRequired", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const call = (name: string, params: Record<string, unknown> = {}) =>
        fixture.post(
          modernRequest(50, "tools/call", { name, arguments: {}, ...params }, modernMetadata({ roots: {} })),
          { ...modernHeaders("tools/call"), "Mcp-Name": name }
        ).pipe(Effect.flatMap(readJsonRpcResponse), Effect.map(resultOf))
      for (const name of ["input-required", "input-required-return"]) {
        const pending = yield* call(name)
        Assert.strictEquals(pending.resultType, "input_required", name)
        Assert.equals(pending.inputRequests, { roots: { method: "roots/list" } }, name)

        const resumed = yield* call(name, { inputResponses: { roots: { roots: [] } } })
        Assert.strictEquals(resumed.resultType, "complete", name)
        Assert.equals(resumed.content, [{ type: "text", text: "resumed" }], name)
      }
    }))

  it.effect("should reject a toolkit input request when the client omits its capability", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const response = yield* fixture.post(
        modernRequest(51, "tools/call", { name: "input-required", arguments: {} }),
        { ...modernHeaders("tools/call"), "Mcp-Name": "input-required" }
      )

      Assert.strictEquals(response.status, 400)
      Assert.strictEquals(errorOf(yield* readJsonRpcResponse(response)).code, -32021)
    }))

  it.effect("should keep an undeclared InputRequired-tagged failure as an error result", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const response = yield* fixture.post(
        modernRequest(52, "tools/call", { name: "undeclared-input-required", arguments: {} }),
        { ...modernHeaders("tools/call"), "Mcp-Name": "undeclared-input-required" }
      )
      const result = resultOf(yield* readJsonRpcResponse(response))

      Assert.strictEquals(result.resultType, "complete")
      Assert.strictEquals(result.isError, true)
    }))

  it.effect("should reject prompt content when the negotiated schema cannot represent it", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const oldClient = yield* initialize(fixture.post, "2024-11-05")
      const marchClient = yield* initialize(fixture.post, "2025-03-26")
      const juneClient = yield* initialize(fixture.post, "2025-06-18")

      Assert.strictEquals(
        errorOf(yield* oldClient.request("prompts/get", { name: "audio-prompt" })).code,
        McpSchema.INVALID_PARAMS_ERROR_CODE
      )
      Assert.hasProperty(
        resultOf(yield* marchClient.request("prompts/get", { name: "audio-prompt" })),
        "messages"
      )
      Assert.strictEquals(
        errorOf(yield* marchClient.request("prompts/get", { name: "resource-link-prompt" })).code,
        McpSchema.INVALID_PARAMS_ERROR_CODE
      )
      Assert.hasProperty(
        resultOf(yield* juneClient.request("prompts/get", { name: "resource-link-prompt" })),
        "messages"
      )
    }))

  it.effect("should project canonical notifications when encoding each protocol revision", () =>
    Effect.gen(function*() {
      for (
        const protocol of [
          McpProtocol.v2024_11_05,
          McpProtocol.v2025_03_26,
          McpProtocol.v2025_06_18
        ]
      ) {
        const metadata = { source: "test" }
        const progress = yield* protocol.projectNotification(McpCore.ServerNotification.Progress({
          progressToken: "task-1",
          progress: 1,
          total: 2,
          message: "half way",
          metadata
        }))
        Assert.defined(progress)
        Assert.strictEquals(progress.tag, "notifications/progress")
        Assert.equals(progress.payload, {
          _meta: metadata,
          progressToken: "task-1",
          progress: 1,
          total: 2,
          message: protocol.protocolVersion === "2024-11-05" ? undefined : "half way"
        })

        for (
          const [notification, expected] of [
            [
              McpCore.ServerNotification.Cancelled({ requestId: 1, reason: "done", metadata }),
              { tag: "notifications/cancelled", payload: { _meta: metadata, requestId: 1, reason: "done" } }
            ],
            [
              McpCore.ServerNotification.LoggingMessage({
                level: "info",
                logger: "test",
                data: { ready: true },
                metadata
              }),
              {
                tag: "notifications/message",
                payload: { _meta: metadata, level: "info", logger: "test", data: { ready: true } }
              }
            ],
            [
              McpCore.ServerNotification.ResourceUpdated({ uri: "test://resource", metadata }),
              {
                tag: "notifications/resources/updated",
                payload: { _meta: metadata, uri: "test://resource" }
              }
            ],
            [
              McpCore.ServerNotification.ResourcesChanged({ metadata }),
              { tag: "notifications/resources/list_changed", payload: { _meta: metadata } }
            ],
            [
              McpCore.ServerNotification.ToolsChanged({ metadata }),
              { tag: "notifications/tools/list_changed", payload: { _meta: metadata } }
            ],
            [
              McpCore.ServerNotification.PromptsChanged({ metadata }),
              { tag: "notifications/prompts/list_changed", payload: { _meta: metadata } }
            ]
          ] as const
        ) {
          Assert.equals(yield* protocol.projectNotification(notification), expected)
        }
      }

      const elicitationComplete = McpCore.ServerNotification.ElicitationComplete({ elicitationId: "elicitation-1" })
      Assert.equals(yield* McpProtocol.v2025_11_25.projectNotification(elicitationComplete), {
        tag: "notifications/elicitation/complete",
        payload: { elicitationId: "elicitation-1" }
      })
      for (
        const protocol of [
          McpProtocol.v2024_11_05,
          McpProtocol.v2025_03_26,
          McpProtocol.v2025_06_18
        ]
      ) {
        Assert.isUndefined(yield* protocol.projectNotification(elicitationComplete))
      }
    }))

  for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] as const) {
    it.effect(`should preserve server extensions when initializing ${protocolVersion} requests`, () =>
      Effect.gen(function*() {
        const extensions = { "example/extension": { enabled: true } }
        const fixture = yield* makeFixture(extensions)
        const client = yield* initialize(fixture.post, protocolVersion)

        assert.deepNestedPropertyVal(client.initializeResult, "capabilities.extensions", extensions)
      }))
  }

  it.effect("should omit elicitation when the negotiated protocol predates v2025-06-18", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      for (const protocolVersion of ["2024-11-05", "2025-03-26"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion, {
          capabilities: { elicitation: {} }
        })
        Assert.notHasProperty(client.initializeResult.capabilities, "elicitation")
        Assert.strictEquals(
          textResult(yield* client.request("tools/call", { name: "capability" })),
          "{}"
        )
      }
    }))

  // Conformance: tools-call-with-progress
  it.effect("should expose current request metadata when invoking a handler", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18"] as const) {
        const response = yield* fixture.post({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "metadata-client", version: "1.0.0" },
            _meta: { progressToken: protocolVersion }
          }
        })
        const sessionId = response.headers.get("Mcp-Session-Id")
        Assert.notNull(sessionId)
        const toolResponse = yield* fixture.post({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "initialize-metadata",
            _meta: { progressToken: `call-${protocolVersion}` }
          }
        }, {
          "Mcp-Protocol-Version": protocolVersion,
          "Mcp-Session-Id": sessionId
        })
        const body = yield* readJsonRpcResponse(toolResponse)
        Assert.strictEquals(textResult(body), JSON.stringify({ progressToken: `call-${protocolVersion}` }))
      }
    }))

  it.effect("should reject elicitation before transport when the protocol predates v2025-06-18", () =>
    Effect.gen(function*() {
      let sends = 0
      const reverseProtocol = yield* RpcClient.Protocol.make(() =>
        Effect.succeed({
          send: () =>
            Effect.sync(() => {
              sends++
            }),
          supportsAck: true,
          supportsTransferables: false,
          codecFor: Schema.toCodecJson as RpcSerialization.CodecFor
        })
      )
      for (
        const protocol of [
          McpProtocol.v2024_11_05,
          McpProtocol.v2025_03_26
        ]
      ) {
        const client = yield* protocol.makeReverseClient({
          protocolVersion: protocol.protocolVersion,
          clientCapabilities: { elicitation: {} },
          clientInfo: { name: "test", version: "1.0.0" }
        }).pipe(
          Effect.provideService(RpcClient.Protocol, reverseProtocol)
        )
        const error = yield* client.elicit({
          message: "test",
          requestedSchema: {
            type: "object",
            properties: {}
          }
        }).pipe(Effect.flip)
        Assert.instanceOf(error, McpSchema.McpReverseOperationUnsupported)
      }
      Assert.strictEquals(sends, 0)
    }))

  it.effect("should reject direct reverse operations when the selected protocol is stateless", () =>
    Effect.gen(function*() {
      let sends = 0
      const reverseProtocol = yield* RpcClient.Protocol.make(() =>
        Effect.succeed({
          send: () =>
            Effect.sync(() => {
              sends++
            }),
          supportsAck: true,
          supportsTransferables: false,
          supportsStructuredClone: false,
          codecFor: Schema.toCodecJson as RpcSerialization.CodecFor
        })
      )
      const protocol = McpProtocol.v2026_07_28
      const client = yield* protocol.makeReverseClient({
        protocolVersion: protocol.protocolVersion,
        clientCapabilities: {},
        clientInfo: { name: "test", version: "1.0.0" }
      }).pipe(
        Effect.provideService(RpcClient.Protocol, reverseProtocol)
      )
      const operations: ReadonlyArray<
        readonly [
          string,
          Effect.Effect<
            unknown,
            McpSchema.McpReverseOperationError | McpSchema.McpReverseOperationUnsupported
          >
        ]
      > = [
        ["roots/list", client.listRoots()],
        [
          "sampling/createMessage",
          client.createMessage(McpSchema.CreateMessage.payloadSchema.make({
            messages: [{ role: "user", content: { type: "text", text: "sample" } }],
            maxTokens: 64
          }))
        ],
        [
          "elicitation/create",
          client.elicit({
            message: "test",
            requestedSchema: { type: "object", properties: {} }
          })
        ]
      ]

      for (const [operation, effect] of operations) {
        const error = yield* effect.pipe(Effect.flip)
        Assert.instanceOf(error, McpSchema.McpReverseOperationUnsupported)
        Assert.strictEquals(error.operation, operation)
        Assert.strictEquals(error.protocolVersion, protocol.protocolVersion)
      }
      Assert.strictEquals(sends, 0)
    }))

  // Old wire projections map true to {} and false to { not: {} } without changing nested semantics,
  // and keep root $defs while dropping other root keywords.
  // https://json-schema.org/draft/2020-12/json-schema-core#section-4.3.2
  it.effect("should project old tool input schemas", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()

      for (const protocolVersion of ["2024-11-05", "2025-03-26"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)

        const tool = listedTools(yield* client.request("tools/list"))
          .find((tool) => tool.name === "boolean-properties")

        Assert.defined(tool)
        Assert.equals(tool.inputSchema, {
          type: "object",
          properties: {
            anything: {},
            forbidden: { not: {} },
            nested: { type: "object", properties: { unchanged: false } },
            referenced: { $ref: "#/$defs/Referenced" }
          },
          $defs: { Referenced: { type: "string" } }
        })
      }
    }))

  it.effect("should omit June fields when projecting a March tool descriptor", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const client = yield* initialize(fixture.post, "2025-03-26")
      const shared = listedTools(yield* client.request("tools/list"))
        .find((tool) => tool.name === "shared")

      Assert.defined(shared)
      Assert.equals(shared.inputSchema, { type: "object" })
      Assert.equals(shared.annotations, {
        title: "Shared tool title",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true
      })
      Assert.notHasProperty(shared, "title")
      Assert.notHasProperty(shared, "outputSchema")
      Assert.notHasProperty(shared, "_meta")
    }))

  it.effect("should prefer the canonical title when projecting March annotations", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const marchClient = yield* initialize(fixture.post, "2025-03-26")
      const tool = listedTools(yield* marchClient.request("tools/list"))
        .find((tool) => tool.name === "title-precedence")

      Assert.defined(tool)
      Assert.equals(tool.annotations, {
        title: "Canonical title",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true
      })
    }))

  it.effect("should return a typed protocol error when a result cannot be projected", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const client = yield* initialize(fixture.post, "2024-11-05")
      const error = errorOf(
        yield* client.request("tools/call", {
          name: "projection-mismatch"
        })
      )

      Assert.strictEquals(error.code, McpSchema.INVALID_PARAMS_ERROR_CODE)
      Assert.match(error.message, /audio tool content is not supported by MCP 2024-11-05/)
      Assert.strictEquals(fixture.state.projectionMismatchInvocations, 1)
    }))

  it.effect("should route each session through its negotiated RPC group when revisions coexist", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const oldClient = yield* initialize(fixture.post, "2024-11-05")
      const currentClient = yield* initialize(fixture.post, "2025-06-18")

      const oldShared = listedTools(yield* oldClient.request("tools/list"))
        .find((tool) => tool.name === "shared")
      const currentShared = listedTools(yield* currentClient.request("tools/list"))
        .find((tool) => tool.name === "shared")

      Assert.defined(oldShared)
      Assert.defined(currentShared)
      Assert.notHasProperty(oldShared, "title")
      Assert.strictEquals(currentShared.title, "Shared tool title")

      const response = yield* fixture.post({ jsonrpc: "2.0", id: 2, method: "ping", params: {} }, {
        "Mcp-Protocol-Version": "2025-11-25",
        "Mcp-Session-Id": currentClient.sessionId
      })

      Assert.strictEquals(response.status, 400)
      Assert.equals(yield* readJsonRpcResponse(response), {
        jsonrpc: "2.0",
        id: 2,
        error: {
          code: McpSchema.HEADER_MISMATCH_ERROR_CODE,
          message: "MCP-Protocol-Version header '2025-11-25' does not match negotiated protocol version '2025-06-18'"
        }
      })
    }))

  for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] as const) {
    it.effect(`should expose the negotiated client profile when serving ${protocolVersion} requests`, () =>
      Effect.gen(function*() {
        const fixture = yield* makeFixture()
        const advertisedCapabilities = {
          extensions: { "example/extension": { enabled: true } },
          roots: { listChanged: true },
          sampling: {}
        }
        const allowed = yield* initialize(fixture.post, protocolVersion, {
          capabilities: advertisedCapabilities,
          clientInfo: { name: "allowed-client", version: "2.0.0" }
        })
        const denied = yield* initialize(fixture.post, protocolVersion, {
          capabilities: {},
          clientInfo: { name: "other-client", version: "1.0.0" }
        })

        const allowedTools = listedTools(yield* allowed.request("tools/list"))
        const deniedTools = listedTools(yield* denied.request("tools/list"))
        Assert.isTrue(allowedTools.some((tool) => tool.name === "capability-gated"))
        Assert.isFalse(deniedTools.some((tool) => tool.name === "capability-gated"))

        const observed = JSON.parse(textResult(
          yield* allowed.request("tools/call", { name: "capability" })
        ))
        Assert.equals(observed, advertisedCapabilities)
        Assert.strictEquals(fixture.state.capabilityInvocations, 1)
      }))
  }

  it.effect("should preserve tool titles and hints when listing tools for each revision", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const oldClient = yield* initialize(fixture.post, "2024-11-05")

      const oldTools = listedTools(yield* oldClient.request("tools/list"))
      const oldShared = oldTools.find((tool) => tool.name === "shared")

      Assert.defined(oldShared)
      Assert.notHasProperty(oldShared, "title")
      Assert.notHasProperty(oldShared, "annotations")
      Assert.notHasProperty(oldShared, "_meta")
      Assert.notHasProperty(oldShared, "outputSchema")

      for (const protocolVersion of ["2025-06-18", "2025-11-25"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const shared = listedTools(yield* client.request("tools/list"))
          .find((tool) => tool.name === "shared")

        Assert.defined(shared)
        Assert.strictEquals(shared.title, "Shared tool title")
        Assert.equals(shared.annotations, {
          title: "Shared tool title",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true
        })
      }
    }))

  it.effect("should project outputSchema only when the protocol revision supports it", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const currentClient = yield* initialize(fixture.post, "2025-06-18")
      const oldClient = yield* initialize(fixture.post, "2024-11-05")
      const currentTools = listedTools(yield* currentClient.request("tools/list"))
      const oldTools = listedTools(yield* oldClient.request("tools/list"))
      const currentSchemaOutput = currentTools.find((tool) => tool.name === "schema-output")
      const oldSchemaOutput = oldTools.find((tool) => tool.name === "schema-output")
      Assert.defined(currentSchemaOutput)
      Assert.defined(oldSchemaOutput)
      Assert.equals(currentSchemaOutput.outputSchema, {
        type: "object",
        properties: {
          value: { type: "string" }
        },
        required: ["value"]
      })
      Assert.equals(currentSchemaOutput._meta, { descriptor: "fixture" })
      Assert.notHasProperty(oldSchemaOutput, "outputSchema")
      Assert.notHasProperty(oldSchemaOutput, "_meta")
    }))

  it.effect("should inline identified output schemas on the 2025 wire", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()

      for (const protocolVersion of ["2025-06-18", "2025-11-25"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const tools = listedTools(yield* client.request("tools/list"))
        const tool = tools.find((tool) => tool.name === "identified-result")
        Assert.defined(tool)
        Assert.equals(tool.outputSchema, {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: true
        })
      }
    }))

  it.effect("should preserve declared failures and scrub content mapper defects", () =>
    Effect.gen(function*() {
      const { post } = yield* makeFixture()
      const client = yield* initialize(post, "2025-11-25")
      for (
        const [caption, text] of [["missing", "\"not found\""], [
          "broken",
          "Tool execution failed due to an internal server error."
        ]]
      ) {
        const result = resultOf(yield* client.request("tools/call", { name: "preview", arguments: { caption } }))
        Assert.isTrue(result.isError)
        Assert.equals(result.content, [{ type: "text", text }])
      }
    }))

  it.effect("should project ordinary toolkit outputs per revision and preserve mapped content blocks", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()

      const previewParams = { name: "preview", arguments: { caption: "example" } }
      const assertPreview = (message: JsonRpcResponse) => {
        const result = resultOf(message)
        Assert.equals(result.content, [
          { type: "text", text: "example" },
          { type: "image", data: "iVBORw==", mimeType: "image/png" },
          { type: "resource", resource: { uri: "test://preview", text: "example" } }
        ])
        Assert.notHasProperty(result, "structuredContent")
      }

      for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const tools = listedTools(yield* client.request("tools/list"))
        for (const name of ["shared", "json-array", "union-result", "preview"]) {
          const tool = tools.find((tool) => tool.name === name)
          Assert.defined(tool)
          Assert.notHasProperty(tool, "outputSchema")
        }

        assertPreview(yield* client.request("tools/call", previewParams))
        for (const name of ["shared", "json-array"]) {
          const result = resultOf(yield* client.request("tools/call", { name }))
          Assert.notHasProperty(result, "structuredContent")
        }
        const text = "| package | version |\n| effect | \"4.0\" |"
        const stringResult = resultOf(
          yield* client.request("tools/call", {
            name: "validated",
            arguments: { value: text }
          })
        )
        Assert.equals(stringResult.content, [{ type: "text", text }])
        Assert.notHasProperty(stringResult, "structuredContent")
      }

      const listResponse = yield* fixture.post(
        modernRequest(42, "tools/list"),
        { ...modernHeaders("tools/list"), "Mcp-Name": "toolkit-output" }
      )
      const listResult = listedTools(
        yield* Effect.promise<unknown>(() => listResponse.json()).pipe(
          Effect.flatMap(decodeJsonRpcResponse)
        )
      )
      const preview = listResult.find((tool) => tool.name === "preview")
      Assert.defined(preview)
      Assert.notHasProperty(preview, "outputSchema")
      Assert.notHasProperty(listResult.find((tool) => tool.name === "shared"), "outputSchema")
      Assert.equals(listResult.find((tool) => tool.name === "json-array")?.outputSchema, {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "null" }],
        minItems: 2,
        maxItems: 2
      })
      Assert.equals(listResult.find((tool) => tool.name === "union-result")?.outputSchema, {
        anyOf: [
          {
            type: "object",
            properties: {
              _tag: { type: "string", enum: ["a"] },
              a: {
                anyOf: [
                  { type: "number" },
                  { type: "string", enum: ["Infinity", "-Infinity", "NaN"] }
                ]
              }
            },
            required: ["_tag", "a"],
            additionalProperties: true
          },
          {
            type: "object",
            properties: {
              _tag: { type: "string", enum: ["b"] },
              b: { type: "string" }
            },
            required: ["_tag", "b"],
            additionalProperties: true
          }
        ]
      })

      assertPreview(
        yield* readJsonRpcResponse(
          yield* fixture.post(
            modernRequest(45, "tools/call", previewParams),
            { ...modernHeaders("tools/call"), "Mcp-Name": "preview" }
          )
        )
      )
      const callResponse = yield* fixture.post(
        modernRequest(43, "tools/call", { name: "shared", arguments: {} }),
        { ...modernHeaders("tools/call"), "Mcp-Name": "shared" }
      )
      const callResult = resultOf(
        yield* Effect.promise<unknown>(() => callResponse.json()).pipe(
          Effect.flatMap(decodeJsonRpcResponse)
        )
      )
      Assert.notHasProperty(callResult, "structuredContent")
      Assert.equals(callResult.content, [{ type: "text", text: "shared-result" }])

      const arrayCallResponse = yield* fixture.post(
        modernRequest(44, "tools/call", { name: "json-array", arguments: {} }),
        { ...modernHeaders("tools/call"), "Mcp-Name": "json-array" }
      )
      const arrayCallResult = resultOf(
        yield* Effect.promise<unknown>(() => arrayCallResponse.json()).pipe(
          Effect.flatMap(decodeJsonRpcResponse)
        )
      )
      Assert.equals(arrayCallResult.structuredContent, ["array", null])
    }))

  it.effect("should encode binary content for every revision that can represent it", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const image = resultOf(yield* client.request("tools/call", { name: "image" }))
        Assert.equals(image.content, [{
          type: "image",
          data: "AQID",
          mimeType: "image/png"
        }])

        const embedded = resultOf(
          yield* client.request("tools/call", { name: "binary-resource" })
        )
        Assert.equals(embedded.content, [{
          type: "resource",
          resource: {
            uri: "file:///binary.dat",
            mimeType: "application/octet-stream",
            blob: "BwgJ"
          }
        }])
      }

      for (const protocolVersion of ["2025-03-26", "2025-06-18"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const audio = resultOf(yield* client.request("tools/call", { name: "audio" }))
        Assert.equals(audio.content, [{
          type: "audio",
          data: "BAUG",
          mimeType: "audio/wav"
        }])
      }
    }))

  it.effect("should project structured content according to the negotiated revision", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const mirror = resultOf(yield* client.request("tools/call", { name: "structured-string-mirror" }))
        const custom = resultOf(yield* client.request("tools/call", { name: "structured-scalar" }))
        const multiple = resultOf(yield* client.request("tools/call", { name: "structured-string-multiple" }))
        Assert.equals(mirror.content, [{ type: "text", text: "fixture" }])
        Assert.equals(custom.content, [{ type: "text", text: "structured" }])
        Assert.equals(multiple.content, [
          { type: "text", text: JSON.stringify("fixture") },
          { type: "text", text: "extra" }
        ])
        Assert.notHasProperty(mirror, "structuredContent")
        Assert.notHasProperty(custom, "structuredContent")
        Assert.notHasProperty(multiple, "structuredContent")
      }
      for (const protocolVersion of ["2024-11-05", "2025-03-26"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const objectResult = resultOf(
          yield* client.request("tools/call", { name: "structured-object" })
        )
        const scalarResult = resultOf(
          yield* client.request("tools/call", { name: "structured-scalar" })
        )
        Assert.notHasProperty(objectResult, "structuredContent")
        Assert.notHasProperty(scalarResult, "structuredContent")
      }

      for (const protocolVersion of ["2025-06-18", "2025-11-25"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const objectResult = resultOf(
          yield* client.request("tools/call", { name: "structured-object" })
        )
        const scalarResult = resultOf(
          yield* client.request("tools/call", { name: "structured-scalar" })
        )
        Assert.equals(objectResult.structuredContent, { value: "fixture" })
        Assert.notHasProperty(scalarResult, "structuredContent")
      }

      const modernResponse = yield* fixture.post(
        modernRequest(41, "tools/call", { name: "structured-scalar", arguments: {} }),
        { ...modernHeaders("tools/call"), "Mcp-Name": "structured-scalar" }
      )
      const modernResult = resultOf(
        yield* Effect.promise<unknown>(() => modernResponse.json()).pipe(
          Effect.flatMap(decodeJsonRpcResponse)
        )
      )
      Assert.strictEquals(modernResult.structuredContent, "fixture")
      const modernMirrorResponse = yield* fixture.post(
        modernRequest(42, "tools/call", { name: "structured-string-mirror", arguments: {} }),
        { ...modernHeaders("tools/call"), "Mcp-Name": "structured-string-mirror" }
      )
      const modernMirror = resultOf(
        yield* Effect.promise<unknown>(() => modernMirrorResponse.json()).pipe(
          Effect.flatMap(decodeJsonRpcResponse)
        )
      )
      Assert.strictEquals(modernMirror.structuredContent, "fixture")
      Assert.equals(modernMirror.content, [{ type: "text", text: JSON.stringify("fixture") }])
    }))

  it.effect("should preserve only supported metadata when projecting embedded resource content", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()

      for (const protocolVersion of ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const result = resultOf(
          yield* client.request("tools/call", { name: "annotated-resource" })
        )
        const [content] = Schema.decodeUnknownSync(
          Schema.NonEmptyArray(Schema.Record(Schema.String, Schema.Unknown))
        )(result.content)
        Assert.equals(result._meta, { result: "fixture" })
        const resource = Schema.decodeUnknownSync(
          Schema.Record(Schema.String, Schema.Unknown)
        )(content.resource)
        Assert.equals(
          content.annotations,
          protocolVersion === "2025-11-25"
            ? {
              audience: ["assistant"],
              priority: 0.75,
              lastModified: "2026-08-13T00:00:00Z"
            }
            : {
              audience: ["assistant"],
              priority: 0.75
            }
        )
        Assert.strictEquals(resource.uri, "file:///annotated.txt")
        Assert.strictEquals(resource.mimeType, "text/plain")
        Assert.strictEquals(resource.text, "annotated")
        if (protocolVersion === "2025-11-25" || protocolVersion === "2025-06-18") {
          Assert.equals(resource._meta, { source: "fixture" })
          Assert.equals(content._meta, { content: "fixture" })
        } else {
          Assert.notHasProperty(resource, "_meta")
          Assert.notHasProperty(content, "_meta")
        }
      }
    }))

  it.effect("should preserve result metadata while omitting June-only metadata for older revisions", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const resources = resultOf(yield* client.request("resources/list"))
        const resource = (resources.resources as Array<Record<string, unknown>>).find(
          (_) => _.uri === "file:///metadata.txt"
        )!
        const read = resultOf(
          yield* client.request("resources/read", { uri: "file:///metadata.txt" })
        )
        const prompts = resultOf(yield* client.request("prompts/list"))
        const promptDescriptor = (prompts.prompts as Array<Record<string, unknown>>).find(
          (_) => _.name === "metadata-prompt"
        )!
        const prompt = resultOf(
          yield* client.request("prompts/get", { name: "metadata-prompt" })
        )
        const completion = resultOf(
          yield* client.request("completion/complete", {
            ref: { type: "ref/prompt", name: "metadata-prompt" },
            argument: { name: "value", value: "m" }
          })
        )

        Assert.equals(read._meta, { result: "fixture" })
        Assert.equals(prompt._meta, { result: "fixture" })
        Assert.equals(completion._meta, { result: "fixture" })
        const content = (prompt.messages as Array<Record<string, any>>)[0].content
        if (protocolVersion === "2025-06-18") {
          Assert.equals(resource._meta, { descriptor: "fixture" })
          Assert.equals(promptDescriptor._meta, { descriptor: "fixture" })
          Assert.equals(content._meta, { content: "fixture" })
        } else {
          Assert.notHasProperty(resource, "_meta")
          Assert.notHasProperty(promptDescriptor, "_meta")
          Assert.notHasProperty(content, "_meta")
        }
      }
    }))

  it.effect("should expose implementation metadata and descriptor icons when supported by the protocol", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const november = yield* initialize(fixture.post, "2025-11-25")
      const june = yield* initialize(fixture.post, "2025-06-18")

      Assert.equals(november.initializeResult.serverInfo, {
        name: "LowLevelProtocolAdapterServer",
        version: "1.0.0",
        description: "Low-level protocol adapter fixture",
        websiteUrl: "https://example.com/low-level-mcp",
        icons: [{
          src: "https://example.com/server.svg",
          mimeType: "image/svg+xml",
          sizes: ["48x48", "any"],
          theme: "dark"
        }]
      })
      Assert.equals(june.initializeResult.serverInfo, {
        name: "LowLevelProtocolAdapterServer",
        version: "1.0.0"
      })

      const resources = resultOf(yield* november.request("resources/list"))
      const resource = (resources.resources as Array<Record<string, unknown>>).find(
        (_) => _.uri === "file:///metadata.txt"
      )
      Assert.defined(resource)
      Assert.equals(resource.icons, [{ src: "https://example.com/resource.svg" }])

      const prompts = resultOf(yield* november.request("prompts/list"))
      const prompt = (prompts.prompts as Array<Record<string, unknown>>).find((_) => _.name === "metadata-prompt")
      Assert.defined(prompt)
      Assert.equals(prompt.icons, [{ src: "https://example.com/prompt.svg" }])

      const tool = listedTools(yield* november.request("tools/list")).find((_) => _.name === "title-precedence")
      Assert.defined(tool)
      Assert.equals(tool.icons, [{ src: "https://example.com/tool.svg" }])
    }))

  it.effect("should hide and reject a tool when its declaration is incompatible with the revision", () =>
    Effect.gen(function*() {
      const fixture = yield* makeFixture()
      const currentClient = yield* initialize(fixture.post, "2025-06-18")
      const oldClient = yield* initialize(fixture.post, "2024-11-05")

      const currentTools = listedTools(yield* currentClient.request("tools/list"))
      const oldTools = listedTools(yield* oldClient.request("tools/list"))

      Assert.isTrue(currentTools.some((tool) => tool.name === "structured-only"))
      Assert.isFalse(oldTools.some((tool) => tool.name === "structured-only"))

      const oldCall = yield* oldClient.request("tools/call", {
        name: "structured-only",
        arguments: {}
      })
      Assert.hasProperty(oldCall, "error")
      Assert.strictEquals(fixture.state.structuredInvocations, 0)
    }))

  it.effect("should reject after invocation when a tool result cannot be projected", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const currentClient = yield* initialize(fixture.post, "2025-06-18")
      const oldClient = yield* initialize(fixture.post, "2024-11-05")

      const currentTools = listedTools(yield* currentClient.request("tools/list"))
      const oldTools = listedTools(yield* oldClient.request("tools/list"))
      Assert.isTrue(currentTools.some((tool) => tool.name === "audio"))
      Assert.isTrue(currentTools.some((tool) => tool.name === "resource-link"))
      Assert.isTrue(oldTools.some((tool) => tool.name === "audio"))
      Assert.isTrue(oldTools.some((tool) => tool.name === "resource-link"))

      Assert.hasProperty(
        yield* oldClient.request("tools/call", { name: "audio" }),
        "error"
      )
      Assert.hasProperty(
        yield* oldClient.request("tools/call", { name: "resource-link" }),
        "error"
      )
      Assert.strictEquals(fixture.state.audioInvocations, 1)
      Assert.strictEquals(fixture.state.resourceLinkInvocations, 1)
    }))

  it.effect("should return an error result for tool execution failures on 2025-11-25", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const client = yield* initialize(fixture.post, "2025-11-25")
      const result = resultOf(yield* client.request("tools/call", { name: "internal-failure" }))
      Assert.isTrue(result.isError)
      Assert.equals(result.content, [{ type: "text", text: "database unavailable" }])
    }))

  it.effect("should report tool execution failures as internal errors on older revisions", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      for (const protocolVersion of ["2025-06-18", "2025-03-26", "2024-11-05"] as const) {
        const client = yield* initialize(fixture.post, protocolVersion)
        const error = errorOf(yield* client.request("tools/call", { name: "internal-failure" }))
        Assert.strictEquals(error.code, McpSchema.INTERNAL_ERROR_CODE)
        Assert.strictEquals(error.message, "database unavailable")
      }
    }))

  it.effect("should reject invalid structured content at the protocol serialization boundary", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()

      for (const name of ["invalid-structured-content", "invalid-nested-json"]) {
        const response = yield* fixture.post(
          modernRequest(50, "tools/call", { name, arguments: {} }),
          { ...modernHeaders("tools/call"), "Mcp-Name": name }
        )
        const message = yield* readJsonRpcResponse(response)

        Assert.strictEquals(response.status, 200)
        Assert.strictEquals(errorOf(message).code, McpSchema.INTERNAL_ERROR_CODE)
      }
    }))

  it("should reject a tool schema when inputSchema is not an object", () => {
    Assert.throws(() =>
      Schema.decodeUnknownSync(McpSchema.Tool)({
        name: "invalid",
        inputSchema: "anything"
      })
    )
  })

  it.effect("should list and invoke the latest tool when a name is registered twice", () =>
    Effect.gen(function*() {
      const fixture = yield* makeLowLevelFixture()
      const currentClient = yield* initialize(fixture.post, "2025-06-18")
      const oldClient = yield* initialize(fixture.post, "2024-11-05")

      for (const client of [currentClient, oldClient]) {
        const duplicates = listedTools(
          yield* client.request("tools/list")
        ).filter((tool) => tool.name === "duplicate")
        Assert.strictEquals(duplicates.length, 1)
        Assert.strictEquals(duplicates[0]?.description, "second descriptor")

        const result = resultOf(
          yield* client.request("tools/call", { name: "duplicate" })
        )
        Assert.equals(result.content, [{ type: "text", text: "second" }])
      }
      Assert.equals(fixture.state.duplicateInvocations, ["second", "second"])
    }))
})
