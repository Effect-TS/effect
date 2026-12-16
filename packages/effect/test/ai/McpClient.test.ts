import { describe, it } from "@effect/vitest"
import { type Cause, Context, Deferred, Effect, Fiber, Layer, Queue, Schema, Sink, Stream } from "effect"
import {
  LanguageModel,
  McpClient,
  McpClientError,
  McpProtocol,
  McpSchema,
  McpServer,
  Prompt,
  Tool,
  Toolkit
} from "effect/ai"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type * as HttpRouter from "effect/http/HttpRouter"
import * as ChildProcess from "effect/process/ChildProcess"
import * as Spawner from "effect/process/ChildProcessSpawner"
import * as Stdio from "effect/Stdio"
import { Assert } from "effect/testing"
import * as TestClock from "effect/testing/TestClock"
import { createHash } from "node:crypto"
import { makeHttpHarness, MCP_ENDPOINT } from "./McpServer/TestUtils/McpHttpHarness.ts"
import { makeServerLayer } from "./McpServer/TestUtils/McpServerLayer.ts"
import * as TestUtils from "./utils.ts"

const clientInfo = { name: "test-client", version: "1.0.0" }

const Add = Tool.make("add", {
  parameters: Schema.Struct({ a: Schema.Number, b: Schema.Number }),
  success: Schema.Struct({ total: Schema.Number })
})

const Fail = Tool.make("fail", {
  success: Schema.String,
  failure: Schema.String
})

const Slow = Tool.make("slow", {
  success: Schema.String
})

const TestToolkit = Toolkit.make(Add, Fail, Slow)

const serverLayer = Layer.mergeAll(
  McpServer.toolkit(TestToolkit),
  McpServer.prompt({
    name: "explain",
    parameters: { total: Schema.String },
    content: ({ total }) => Effect.succeed(`Explain ${total}`)
  }),
  McpServer.resource({
    uri: "demo://guide",
    name: "guide",
    content: Effect.succeed("Guide")
  })
).pipe(
  Layer.provideMerge(TestToolkit.toLayer({
    add: ({ a, b }) => Effect.succeed({ total: a + b }),
    fail: () => Effect.fail("denied"),
    slow: () => Effect.never
  })),
  Layer.provideMerge(makeServerLayer({
    name: "test-server",
    protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26]
  }))
)

const protocols = [McpProtocol.v2025_11_25, McpProtocol.v2026_07_28] as const

const connect = Effect.fnUntraced(function*(
  protocol: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>,
  server: Layer.Layer<any, any, HttpRouter.HttpRouter> = serverLayer,
  extensions?: { readonly skills?: boolean | undefined },
  capabilities?: McpClient.InputCapabilities
) {
  const { handler } = yield* makeHttpHarness(server)
  const fetch: typeof globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init)),
    { preconnect() {} }
  )
  const context = yield* Layer.build(
    McpClient.layerHttp({ ...clientInfo, url: MCP_ENDPOINT, protocol, extensions, capabilities }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
    )
  )
  return Context.get(context, McpClient.McpClient)
})

const findTool = Effect.fnUntraced(function*(client: McpClient.McpClient, name: string) {
  const tool = (yield* client.listTools()).find((tool) => tool.name === name)
  Assert.defined(tool)
  return tool
})

describe("McpClient", () => {
  for (const protocol of protocols) {
    describe(protocol.protocolVersion, () => {
      it.effect("should discover and call tools, prompts and resources", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol)
          Assert.strictEquals(client.protocolVersion, protocol.protocolVersion)
          Assert.equals(client.serverInfo, { name: "test-server", version: "1.0.0" })

          const tool = yield* findTool(client, "add")
          const raw = yield* client.callTool({ tool, arguments: { a: 20, b: 22 } })
          Assert.equals(raw.structuredContent, { total: 42 })
          const decoded = yield* client.callTool({
            tool,
            arguments: { a: 1, b: 2 },
            schema: Schema.Struct({ total: Schema.Number })
          })
          Assert.equals(decoded, { total: 3 })

          const [prompt] = yield* client.listPrompts()
          const messages = yield* client.getPrompt({ prompt, arguments: { total: "42" } })
          Assert.equals(messages.messages.map((message) => message.content), [{
            type: "text",
            text: "Explain 42"
          }])

          const [resource] = yield* client.listResources()
          const contents = yield* client.readResource({ uri: resource.uri })
          Assert.equals(contents.contents, [{ uri: "demo://guide", text: "Guide" }])
        }))

      // isError is a tool result; supplying a schema turns it into a ToolError retaining the result.
      it.effect("should fail with ToolError when a schema call reports isError", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol)
          const tool = yield* findTool(client, "fail")
          const raw = yield* client.callTool({ tool })
          Assert.isTrue(raw.isError)

          const error = yield* client.callTool({ tool, schema: Schema.String }).pipe(Effect.flip)
          Assert.ok(error.reason._tag === "ToolError")
          Assert.equals(error.reason.result, raw)
        }))

      // Resource not found is -32002 in 2025-11-25 and -32602 in 2026-07-28.
      it.effect("should preserve JSON-RPC error code when the server rejects a request", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol)
          const error = yield* client.readResource({ uri: "demo://missing" }).pipe(Effect.flip)
          Assert.ok(error.reason._tag === "ProtocolError")
          Assert.strictEquals(error.reason.code, protocol.protocolVersion === "2025-11-25" ? -32002 : -32602)
        }))

      it.effect("should time out when a call exceeds its deadline", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol)
          const tool = yield* findTool(client, "slow")
          const call = yield* client.callTool({ tool }, { timeout: "1 second" }).pipe(Effect.flip, Effect.forkChild)
          yield* TestClock.adjust("1 second")
          Assert.strictEquals((yield* Fiber.join(call)).reason._tag, "TimeoutError")
        }))

      it.effect("should expose remote tools to a language model through McpClient.toolkit", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol)
          const toolkit = yield* McpClient.toolkit(client, "calc__")
          Assert.equals(Object.keys(toolkit.tools).sort(), ["calc__add", "calc__fail", "calc__slow"])

          const response = yield* LanguageModel.generateText({ prompt: "Add", toolkit }).pipe(
            TestUtils.withLanguageModel({
              generateText: [{ type: "tool-call", id: "call-1", name: "calc__add", params: { a: 20, b: 22 } }]
            })
          )
          Assert.equals(response.toolResults.map((part) => part.result), ["{\"total\":42}"])
        }))
    })
  }

  it.effect("should connect and call tools on 2025-03-26 and 2025-06-18", () =>
    Effect.gen(function*() {
      for (const protocol of [McpProtocol.v2025_03_26, McpProtocol.v2025_06_18]) {
        const client = yield* connect(protocol)
        Assert.strictEquals(client.protocolVersion, protocol.protocolVersion)
        const tool = yield* findTool(client, "add")
        const raw = yield* client.callTool({ tool, arguments: { a: 20, b: 22 } })
        Assert.equals(raw.content, [{ type: "text", text: JSON.stringify({ total: 42 }) }])
        Assert.equals(
          raw.structuredContent,
          protocol.protocolVersion === "2025-03-26" ? undefined : { total: 42 }
        )
      }
    }))

  describe("input continuation", () => {
    const inputRequest = {
      method: "elicitation/create",
      params: { mode: "form", message: "Continue?", requestedSchema: { type: "object", properties: {} } }
    } as const

    // https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr
    const confirmServer = Layer.effectDiscard(Effect.gen(function*() {
      const server = yield* McpServer.McpServer
      yield* server.addTool({
        tool: new McpSchema.Tool({ name: "confirm", inputSchema: { type: "object" } }),
        annotations: Context.empty(),
        handle: () =>
          Effect.map(
            McpSchema.McpRequestContext,
            (context) =>
              context.clientCapabilities.elicitation?.form === undefined
                ? new McpSchema.CallToolResult({
                  content: [{ type: "text", text: "missing capability" }],
                  isError: true
                })
                : context.inputResponses?.ok === undefined
                ? new McpSchema.InputRequired({ inputRequests: { ok: inputRequest }, requestState: "state-1" })
                : new McpSchema.CallToolResult({
                  content: [{
                    type: "text",
                    text: `${String(context.inputResponses.ok.action)}:${context.requestState}`
                  }]
                })
          )
      })
      yield* server.addPrompt({
        prompt: McpSchema.Prompt.make({ name: "confirm" }),
        annotations: Context.empty(),
        completions: {},
        handle: () =>
          Effect.succeed(new McpSchema.InputRequired({ inputRequests: { ok: inputRequest }, requestState: "state-1" }))
      })
    })).pipe(Layer.provideMerge(makeServerLayer({
      name: "confirm-server",
      protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25]
    })))

    it.effect("should pause and continue a 2026-07-28 tool call while keeping prompts unsupported", () =>
      Effect.gen(function*() {
        const client = yield* connect(McpProtocol.v2026_07_28, confirmServer, undefined, { elicitation: { form: {} } })
        const tool = yield* findTool(client, "confirm")
        const paused = yield* client.callTool({ tool }).pipe(Effect.flip)
        Assert.ok(paused.reason._tag === "InputRequiredError")
        Assert.equals(paused.reason.result, {
          inputRequests: { ok: inputRequest },
          requestState: "state-1"
        })
        const forwarded = new McpSchema.InputRequired(paused.reason.result)

        const done = yield* client.callTool({
          tool,
          inputResponses: { ok: { action: "accept", content: {} } },
          requestState: forwarded.requestState
        })
        Assert.equals(done.content, [{ type: "text", text: "accept:state-1" }])

        const [prompt] = yield* client.listPrompts()
        const promptError = yield* client.getPrompt({ prompt }).pipe(Effect.flip)
        Assert.strictEquals(promptError.reason._tag, "UnsupportedError")
      }))

    it.effect("should refuse input capabilities and continuation fields on 2025-11-25", () =>
      Effect.gen(function*() {
        const capabilitiesError = yield* connect(McpProtocol.v2025_11_25, confirmServer, undefined, {
          elicitation: {}
        }).pipe(Effect.flip)
        Assert.strictEquals(capabilitiesError.reason._tag, "ConfigurationError")

        const client = yield* connect(McpProtocol.v2025_11_25, confirmServer)
        const tool = yield* findTool(client, "confirm")
        for (const params of [{ requestState: "state-1" }, { inputResponses: { ok: { action: "accept" } } }]) {
          const error = yield* client.callTool({ tool, ...params }).pipe(Effect.flip)
          Assert.strictEquals(error.reason._tag, "ConfigurationError")
        }
      }))
  })

  describe("discovery limits", () => {
    it.effect("should expose server capabilities when initialization succeeds", () =>
      Effect.gen(function*() {
        const capabilities = { tools: { listChanged: true }, experimental: { custom: {} } }
        const { client } = yield* scriptedHttp((message) => jsonRpcResult(message, { ...discoverResult, capabilities }))
        Assert.equals(client.capabilities, capabilities)
      }))

    it.effect("should stop discovery when a scan exceeds inherited or overridden limits", () =>
      Effect.gen(function*() {
        const { client, sent } = yield* scriptedHttp((message) =>
          message.method === "tools/list"
            ? jsonRpcResult(message, { ...discoverResult, tools: [slowTool], nextCursor: String(message.id) })
            : scriptedReply(McpProtocol.v2026_07_28, message), { discoveryLimits: { maxPages: 1 } })
        const listCalls = () => sent.filter(({ message }) => methodOf(message) === "tools/list").length

        const pageError = yield* client.listTools({ limits: { maxItems: 5 } }).pipe(Effect.flip)
        Assert.strictEquals(pageError.reason._tag, "LimitError")
        Assert.strictEquals(listCalls(), 1)

        const itemError = yield* client.listTools({ limits: { maxPages: 3, maxItems: 1 } }).pipe(Effect.flip)
        Assert.strictEquals(itemError.reason._tag, "LimitError")
        Assert.strictEquals(listCalls(), 3)
      }))

    it.effect("should fail with ConfigurationError when client or scan limits are invalid", () =>
      Effect.gen(function*() {
        const reply = (message: McpSchema.JsonRpcRequest) => scriptedReply(McpProtocol.v2026_07_28, message)
        const clientError = yield* scriptedHttp(reply, { discoveryLimits: { maxItems: -1 } }).pipe(Effect.flip)
        const { client, sent } = yield* scriptedHttp(reply)
        const scanError = yield* client.listTools({ limits: { maxPages: 0.5 } }).pipe(Effect.flip)
        Assert.strictEquals(clientError.reason._tag, "ConfigurationError")
        Assert.strictEquals(scanError.reason._tag, "ConfigurationError")
        Assert.isFalse(sent.some(({ message }) => methodOf(message) === "tools/list"))
      }))
  })

  describe("toolkit options", () => {
    it.effect("should map complete results to model output when bound to an approved snapshot", () =>
      Effect.gen(function*() {
        const { client, sent } = yield* scriptedHttp((message) =>
          message.method === "tools/call"
            ? jsonRpcResult(message, {
              ...discoverResult,
              content: [
                { type: "text", text: "preview" },
                { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
                { type: "resource", resource: { uri: "test://notes", text: "notes", mimeType: "text/plain" } },
                { type: "resource", resource: { uri: "test://report", blob: "cGRm", mimeType: "application/pdf" } }
              ],
              structuredContent: { total: 42 }
            })
            : scriptedReply(McpProtocol.v2026_07_28, message)
        )
        const toolkit = yield* McpClient.toolkit(client, {
          tools: [slowTool],
          prefix: "remote__",
          resultMode: "complete"
        })
        const [output] = yield* toolkit.handle("remote__slow", {}).pipe(Effect.flatMap(Stream.runCollect))
        Assert.ok("content" in output.result)
        Assert.equals(output.result.structuredContent, { total: 42 })
        Assert.equals(output.modelOutput, [
          Prompt.textPart({ text: "preview" }),
          Prompt.filePart({ mediaType: "image/png", data: new TextEncoder().encode("image") }),
          Prompt.textPart({ text: "notes" }),
          Prompt.filePart({ mediaType: "application/pdf", data: new TextEncoder().encode("pdf") })
        ])
        Assert.isFalse(sent.some(({ message }) => methodOf(message) === "tools/list"))
      }))

    it.effect("should return tool and transport failures to the model when failureMode is return", () =>
      Effect.gen(function*() {
        const { client } = yield* scriptedHttp((message) =>
          message.method !== "tools/call"
            ? scriptedReply(McpProtocol.v2026_07_28, message)
            : message.params?.name === "denied"
            ? jsonRpcResult(message, { ...discoverResult, content: [{ type: "text", text: "denied" }], isError: true })
            : new Response(null, { status: 503 })
        )
        const tools = [McpSchema.Tool.make({ ...slowTool, name: "denied" }), slowTool]
        const returning = yield* McpClient.toolkit(client, { tools, failureMode: "return" })
        const [denied] = yield* returning.handle("denied", {}).pipe(Effect.flatMap(Stream.runCollect))
        const [unavailable] = yield* returning.handle("slow", {}).pipe(Effect.flatMap(Stream.runCollect))
        Assert.ok(McpClientError.isMcpClientError(denied.result) && denied.result.reason._tag === "ToolError")
        Assert.equals(denied.result.reason.result.content, [{ type: "text", text: "denied" }])
        Assert.ok(McpClientError.isMcpClientError(unavailable.result) && unavailable.result.reason._tag === "HttpError")

        const failing = yield* McpClient.toolkit(client, { tools })
        const error = yield* failing.handle("denied", {}).pipe(Effect.flatMap(Stream.runCollect), Effect.flip)
        Assert.ok(McpClientError.isMcpClientError(error) && error.reason._tag === "ToolError")
      }))

    it.effect("should copy server hints only when annotations are trusted", () =>
      Effect.gen(function*() {
        const { client } = yield* scriptedHttp((message) => scriptedReply(McpProtocol.v2026_07_28, message))
        const descriptor = McpSchema.Tool.make({
          name: "hints",
          inputSchema: { type: "object" },
          annotations: McpSchema.ToolAnnotations.make({
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
          })
        })
        const untrusted = (yield* McpClient.toolkit(client, { tools: [descriptor] })).tools.hints
        const trusted = (yield* McpClient.toolkit(client, { tools: [descriptor], trustAnnotations: true })).tools.hints
        Assert.strictEquals(Context.getUnsafe(untrusted.annotations, McpClient.ToolDescriptor), descriptor)
        Assert.isUndefined(trusted.needsApproval)
        for (
          const [annotation, expected] of [
            [Tool.Readonly, true],
            [Tool.Destructive, false],
            [Tool.Idempotent, true],
            [Tool.OpenWorld, false]
          ] as const
        ) {
          Assert.strictEquals(Context.get(untrusted.annotations, annotation), !expected)
          Assert.strictEquals(Context.get(trusted.annotations, annotation), expected)
        }
      }))

    it.effect("should time out a tool call when the toolkit deadline expires", () =>
      Effect.gen(function*() {
        const client = yield* connect(McpProtocol.v2025_11_25)
        const toolkit = yield* McpClient.toolkit(client, { tools: [slowTool], timeout: "1 second" })
        const call = yield* toolkit.handle("slow", {}).pipe(
          Effect.flatMap(Stream.runCollect),
          Effect.flip,
          Effect.forkChild
        )
        yield* TestClock.adjust("1 second")
        const error = yield* Fiber.join(call)
        Assert.ok(McpClientError.isMcpClientError(error) && error.reason._tag === "TimeoutError")
      }))

    it.effect("should keep the remote contract when transformTool derives a tool", () =>
      Effect.gen(function*() {
        const { client, sent } = yield* scriptedHttp((message) =>
          message.method === "tools/call"
            ? jsonRpcResult(message, { ...discoverResult, content: [{ type: "text", text: "done" }] })
            : scriptedReply(McpProtocol.v2026_07_28, message)
        )
        const toolkit = yield* McpClient.toolkit(client, {
          tools: [slowTool],
          transformTool: (tool, descriptor) => {
            Assert.strictEquals(descriptor, slowTool)
            return tool.setNeedsApproval(true).annotate(Tool.Title, "Approved tool")
          }
        })
        const tool = toolkit.tools.slow
        Assert.isTrue(tool.needsApproval)
        Assert.strictEquals(Context.getUnsafe(tool.annotations, Tool.Title), "Approved tool")
        Assert.strictEquals(Context.getUnsafe(tool.annotations, McpClient.ToolDescriptor), slowTool)
        Assert.equals(Tool.getJsonSchema(tool), slowTool.inputSchema)
        const [output] = yield* toolkit.handle("slow", {}).pipe(Effect.flatMap(Stream.runCollect))
        Assert.strictEquals(output.result, "done")
        const call = sent.find(({ message }) => methodOf(message) === "tools/call")?.message
        Assert.ok(call !== undefined && "method" in call)
        Assert.strictEquals(call.params?.name, "slow")
      }))
  })

  // Both supported revisions allow error responses without an ID, e.g. HTTP 400 version rejections.
  // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports#sending-messages-to-the-server
  it.effect("should retry discovery when an unsupported-version error omits its ID", () =>
    Effect.gen(function*() {
      const requests: Array<McpSchema.JsonRpcRequest> = []
      const { client } = yield* scriptedHttp((message) => {
        requests.push(message)
        return requests.length === 1
          ? new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              error: {
                code: -32022,
                message: "Unsupported protocol version",
                data: { requested: "2026-07-28", supported: ["2026-07-28"] }
              }
            }),
            { status: 400, headers: { "content-type": "application/json" } }
          )
          : jsonRpcResult(message, discoverResult)
      })
      Assert.equals(client.serverInfo, serverInfo)
      Assert.equals(requests.map((request) => request.method), ["server/discover", "server/discover"])
      Assert.equals(requests[1].params, {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": clientInfo,
          "io.modelcontextprotocol/clientCapabilities": {}
        }
      })
      Assert.notStrictEquals(requests[0].id, requests[1].id)
    }))

  // Annotated arguments are mirrored into headers only when present as own JSON properties.
  // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports#custom-headers-from-tool-parameters
  it.effect("should mirror own annotated tool arguments into HTTP headers", () =>
    Effect.gen(function*() {
      const definition = {
        name: "routed",
        inputSchema: {
          type: "object",
          properties: {
            region: { type: "string", "x-mcp-header": "Region" },
            constructor: { type: "string", "x-mcp-header": "Ctor" }
          }
        }
      }
      const calls: Array<Readonly<Record<string, string>>> = []
      const { client } = yield* scriptedHttp((message, request) => {
        if (message.method === "tools/call") calls.push(request.headers)
        return message.method === "server/discover"
          ? jsonRpcResult(message, discoverResult)
          : message.method === "tools/list"
          ? jsonRpcResult(message, { ...discoverResult, tools: [definition] })
          : jsonRpcResult(message, { ...discoverResult, content: [] })
      })
      const [tool] = yield* client.listTools()
      yield* client.callTool({ tool, arguments: { region: "Hello, 世界" } })
      Assert.strictEquals(calls[0]["mcp-method"], "tools/call")
      Assert.strictEquals(calls[0]["mcp-name"], "routed")
      Assert.strictEquals(calls[0]["mcp-param-region"], "=?base64?SGVsbG8sIOS4lueVjA==?=")
      Assert.isUndefined(calls[0]["mcp-param-ctor"])
    }))

  // An annotation outside a chain of `properties` keys invalidates the tool definition.
  // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#schema-extension
  it.effect("should omit tools with header annotations outside properties-only paths", () =>
    Effect.gen(function*() {
      const annotated = { type: "string", "x-mcp-header": "Region" }
      const tools = [
        {
          name: "nested",
          inputSchema: { type: "object", properties: { scope: { type: "object", properties: { region: annotated } } } }
        },
        {
          name: "items",
          inputSchema: { type: "object", properties: { regions: { type: "array", items: annotated } } }
        },
        { name: "anyOf", inputSchema: { type: "object", properties: { region: { anyOf: [annotated] } } } },
        { name: "defs", inputSchema: { type: "object", properties: {}, $defs: { region: annotated } } }
      ]
      const { client } = yield* scriptedHttp((message) =>
        message.method === "server/discover"
          ? jsonRpcResult(message, discoverResult)
          : jsonRpcResult(message, { ...discoverResult, tools })
      )
      Assert.equals((yield* client.listTools()).map((tool) => tool.name), ["nested"])
    }))

  // Results are validated against the selected revision as well as the public model.
  // https://modelcontextprotocol.io/specification/2026-07-28/schema#listtoolsresult
  it.effect("should reject a modern list result that omits revision-required fields", () =>
    Effect.gen(function*() {
      const { client } = yield* scriptedHttp((message) =>
        message.method === "tools/list"
          ? jsonRpcResult(message, { resultType: "complete", tools: [] })
          : scriptedReply(McpProtocol.v2026_07_28, message)
      )
      const error = yield* client.listTools().pipe(Effect.flip)
      Assert.strictEquals(error.reason._tag, "ValidationError")
    }))

  it.effect("should combine cache hints across paginated modern tool lists", () =>
    Effect.gen(function*() {
      const listing = (pages: ReadonlyArray<{ readonly ttlMs: number; readonly cacheScope: "public" | "private" }>) =>
        scriptedHttp((message) => {
          if (message.method !== "tools/list") return scriptedReply(McpProtocol.v2026_07_28, message)
          const index = Number(message.params?.cursor ?? 0)
          return jsonRpcResult(message, {
            ...discoverResult,
            ...pages[index],
            tools: [{ ...slowTool, name: `t${index}` }],
            ...(index + 1 < pages.length ? { nextCursor: String(index + 1) } : {})
          })
        })

      const mixed = yield* listing([
        { ttlMs: 60_000, cacheScope: "public" },
        { ttlMs: 5_000, cacheScope: "private" },
        { ttlMs: 30_000, cacheScope: "public" }
      ])
      const fromMixed = yield* mixed.client.listToolsWithCacheHint()
      Assert.equals(fromMixed.tools.map((tool) => tool.name), ["t0", "t1", "t2"])
      Assert.equals(fromMixed.cacheHint, { ttlMs: 5_000, cacheScope: "private" })

      const shared = yield* listing([{ ttlMs: 60_000, cacheScope: "public" }, { ttlMs: 90_000, cacheScope: "public" }])
      Assert.equals((yield* shared.client.listToolsWithCacheHint()).cacheHint, {
        ttlMs: 60_000,
        cacheScope: "public"
      })
      Assert.equals((yield* shared.client.listTools()).map((tool) => tool.name), ["t0", "t1"])
    }))

  it.effect("should omit the cache hint when the server or protocol provides none", () =>
    Effect.gen(function*() {
      const legacy = yield* connect(McpProtocol.v2025_11_25)
      const fromLegacy = yield* legacy.listToolsWithCacheHint()
      Assert.isTrue(fromLegacy.tools.some((tool) => tool.name === "add"))
      Assert.isUndefined(fromLegacy.cacheHint)

      const noTools = yield* scriptedHttp((message) => jsonRpcResult(message, { ...discoverResult, capabilities: {} }))
      Assert.equals(yield* noTools.client.listToolsWithCacheHint(), { tools: [], cacheHint: undefined })
    }))

  // A single page larger than the item limit must fail with LimitError, not exceed the call argument limit.
  it.effect("should fail with LimitError when one discovery page exceeds the item limit", () =>
    Effect.gen(function*() {
      const prompts = Array.from({ length: 150_000 }, () => ({ name: "p" }))
      const { client } = yield* scriptedHttp((message) =>
        message.method === "prompts/list"
          ? jsonRpcResult(message, { prompts })
          : scriptedReply(McpProtocol.v2025_11_25, message), { protocol: McpProtocol.v2025_11_25 })
      const error = yield* client.listPrompts().pipe(Effect.flip)
      Assert.strictEquals(error.reason._tag, "LimitError")
    }))

  describe("cancellation", () => {
    // Legacy HTTP sends notifications/cancelled; modern HTTP closes the response stream instead.
    // https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation
    // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#cancellation
    for (const protocol of protocols) {
      it.effect(`should cancel a timed out ${protocol.protocolVersion} HTTP call`, () =>
        Effect.gen(function*() {
          let closed = false
          const { client, sent } = yield* scriptedHttp((message) =>
            message.method === "tools/call"
              ? new Response(
                new ReadableStream({
                  cancel() {
                    closed = true
                  }
                }),
                { headers: { "content-type": "text/event-stream" } }
              )
              : scriptedReply(protocol, message), { protocol })
          const call = yield* client.callTool({ tool: slowTool }, { timeout: "1 second" }).pipe(
            Effect.flip,
            Effect.forkChild
          )
          yield* TestClock.adjust("1 second")
          Assert.strictEquals((yield* Fiber.join(call)).reason._tag, "TimeoutError")

          const callRequest = sent.find(({ message }) => methodOf(message) === "tools/call")?.message
          Assert.ok(isRequest(callRequest))
          const cancellations = sent.filter(({ message }) => methodOf(message) === "notifications/cancelled")
          Assert.isTrue(closed)
          if (protocol.protocolVersion === "2025-11-25") {
            Assert.equals(
              cancellations.map(({ message }) =>
                message !== undefined && "params" in message ? message.params : undefined
              ),
              [{ requestId: callRequest.id }]
            )
            Assert.strictEquals(cancellations[0].request.headers["mcp-session-id"], "session-1")
          } else {
            Assert.equals(cancellations, [])
          }
        }))

      // stdio sends notifications/cancelled for both revisions.
      // https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation
      it.effect(`should cancel a timed out ${protocol.protocolVersion} stdio call`, () =>
        Effect.gen(function*() {
          const server = yield* connectStdio(protocol)
          const call = yield* server.client.callTool({ tool: slowTool }, { timeout: "1 second" }).pipe(
            Effect.flip,
            Effect.forkChild
          )
          const request = yield* server.receive
          Assert.ok(isRequest(request))
          yield* TestClock.adjust("1 second")
          Assert.strictEquals((yield* Fiber.join(call)).reason._tag, "TimeoutError")
          Assert.equals(yield* server.receive, {
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: request.id }
          })
        }))
    }
  })

  // https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#session-management
  describe("legacy HTTP sessions", () => {
    it.effect("should echo the session ID and delete the session when the scope closes", () =>
      Effect.gen(function*() {
        const sent = yield* Effect.gen(function*() {
          const { client, sent } = yield* scriptedHttp(
            (message) => scriptedReply(McpProtocol.v2025_11_25, message),
            { protocol: McpProtocol.v2025_11_25 }
          )
          yield* client.listTools()
          return sent
        }).pipe(Effect.scoped)

        const [initialize, ...rest] = sent
        Assert.ok(isRequest(initialize.message) && initialize.message.method === "initialize")
        Assert.equals(initialize.message.params?.clientInfo, clientInfo)
        Assert.equals(rest.map(({ request }) => request.headers["mcp-session-id"]), [
          "session-1",
          "session-1",
          "session-1"
        ])
        Assert.equals(rest.map(({ request, message }) => methodOf(message) ?? request.method), [
          "notifications/initialized",
          "tools/list",
          "DELETE"
        ])
      }))

    it.effect("should fail with sessionExpired when the server no longer recognizes the session", () =>
      Effect.gen(function*() {
        const { client, sent } = yield* scriptedHttp((message) =>
          message.method === "tools/list"
            ? new Response(null, { status: 404 })
            : scriptedReply(McpProtocol.v2025_11_25, message), { protocol: McpProtocol.v2025_11_25 })
        const error = yield* client.listTools().pipe(Effect.flip)
        Assert.ok(error.reason._tag === "ClosedError")
        Assert.isTrue(error.reason.sessionExpired)

        const count = sent.length
        Assert.strictEquals(yield* client.listTools().pipe(Effect.flip), error)
        Assert.strictEquals(sent.length, count)
      }))
  })

  describe("HTTP responses", () => {
    // Legacy servers may send requests such as ping on the response stream before the result.
    // https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#sending-messages-to-the-server
    it.effect("should answer a legacy ping before the final SSE response", () =>
      Effect.gen(function*() {
        const { client, sent } = yield* scriptedHttp((message) =>
          message.method === "tools/list"
            ? sseResponse([
              { jsonrpc: "2.0", id: "ping-1", method: "ping" },
              { jsonrpc: "2.0", id: message.id, result: { tools: [] } }
            ])
            : scriptedReply(McpProtocol.v2025_11_25, message), { protocol: McpProtocol.v2025_11_25 })
        Assert.equals(yield* client.listTools(), [])
        Assert.isTrue(sent.some(({ message }) => message?.id === "ping-1" && "result" in message))
      }))

    // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http#receiving-messages
    it.effect("should skip modern progress notifications before the final SSE response", () =>
      Effect.gen(function*() {
        const { client } = yield* scriptedHttp((message) =>
          message.method === "tools/list"
            ? sseResponse([
              { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: 1, progress: 1 } },
              { jsonrpc: "2.0", id: message.id, result: { ...discoverResult, tools: [] } }
            ])
            : scriptedReply(McpProtocol.v2026_07_28, message)
        )
        Assert.equals(yield* client.listTools(), [])
      }))

    it.effect("should preserve HTTP status and JSON-RPC error details when the client filters status codes", () =>
      Effect.gen(function*() {
        const { client } = yield* scriptedHttp((message) =>
          message.method === "tools/list"
            ? new Response(
              JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "Denied" } }),
              {
                status: 401,
                headers: { "content-type": "application/json", "www-authenticate": "Bearer realm=\"tools\"" }
              }
            )
            : scriptedReply(McpProtocol.v2026_07_28, message), { filterStatusOk: true })
        const error = yield* client.listTools().pipe(Effect.flip)
        Assert.ok(error.reason._tag === "HttpError")
        Assert.strictEquals(error.reason.status, 401)
        Assert.strictEquals(error.reason.code, -32000)
        Assert.strictEquals(error.reason.wwwAuthenticate, "Bearer realm=\"tools\"")
      }))
  })

  describe("stdio", () => {
    it.effect("should connect over stdio and close the process when the layer scope ends", () =>
      Effect.gen(function*() {
        const exit = yield* Effect.gen(function*() {
          const server = yield* connectStdio(McpProtocol.v2025_11_25)
          Assert.equals(server.client.serverInfo, serverInfo)

          const listing = yield* server.client.listTools().pipe(Effect.forkChild)
          const list = yield* server.receive
          Assert.ok(isRequest(list) && list.method === "tools/list")
          yield* server.send({
            jsonrpc: "2.0",
            id: list.id,
            result: { tools: [{ name: "read", inputSchema: { type: "object" } }] }
          })
          Assert.equals((yield* Fiber.join(listing)).map((tool) => tool.name), ["read"])
          return server.exit
        }).pipe(Effect.scoped)

        Assert.isTrue(yield* Deferred.isDone(exit))
      }))

    // Handshake and discovery are bounded by default; server work is bounded only on request.
    it.effect("should apply the default deadline to discovery", () =>
      Effect.gen(function*() {
        const server = yield* connectStdio(McpProtocol.v2025_11_25)
        const listing = yield* server.client.listTools().pipe(Effect.flip, Effect.forkChild)
        yield* server.receive
        yield* TestClock.adjust("60 seconds")
        Assert.strictEquals((yield* Fiber.join(listing)).reason._tag, "TimeoutError")
      }))

    it.effect("should not apply a default deadline to tool calls, prompts or resource reads", () =>
      Effect.gen(function*() {
        const server = yield* connectStdio(McpProtocol.v2025_11_25)
        const prompt = McpSchema.Prompt.make({ name: "slow" })
        const fibers = [
          yield* server.client.callTool({ tool: slowTool }).pipe(Effect.forkChild),
          yield* server.client.getPrompt({ prompt }).pipe(Effect.forkChild),
          yield* server.client.readResource({ uri: "demo://slow" }).pipe(Effect.forkChild)
        ]
        for (let i = 0; i < fibers.length; i++) yield* server.receive
        yield* TestClock.adjust("10 minutes")
        for (const fiber of fibers) Assert.isUndefined(fiber.pollUnsafe())
        yield* Fiber.interruptAll(fibers)
      }))

    // An uncorrelated error cannot be matched to a request, so pending calls fail instead of waiting.
    it.effect("should fail pending calls when the server sends an error without an ID", () =>
      Effect.gen(function*() {
        const server = yield* connectStdio(McpProtocol.v2025_11_25)
        const call = yield* server.client.callTool({ tool: slowTool }).pipe(Effect.flip, Effect.forkChild)
        yield* server.receive
        yield* server.send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
        Assert.strictEquals((yield* Fiber.join(call)).reason._tag, "ProtocolError")
      }))

    it.effect("should fail pending calls when the process exits", () =>
      Effect.gen(function*() {
        const server = yield* connectStdio(McpProtocol.v2025_11_25)
        const call = yield* server.client.callTool({ tool: slowTool }).pipe(Effect.flip, Effect.forkChild)
        yield* server.receive
        yield* Deferred.succeed(server.exit, Spawner.ExitCode(1))
        yield* TestClock.adjust("5 seconds")
        Assert.strictEquals((yield* Fiber.join(call)).reason._tag, "TransportError")
      }))

    // Server rejections are JSON-RPC errors and must not break later requests on the same transport.
    it.effect("should return McpServer request errors and keep the transport usable", () =>
      Effect.gen(function*() {
        const transport = yield* connectStdioServer(McpProtocol.v2025_11_25)
        yield* McpClient.make(clientInfo).pipe(Effect.provideService(McpClient.Transport, transport))

        const missing = yield* transport.request({ jsonrpc: "2.0", id: "missing", method: "missing/method" })
        Assert.ok("error" in missing)
        Assert.strictEquals(missing.error.code, -32601)

        const invalid = yield* transport.request({
          jsonrpc: "2.0",
          id: "invalid",
          method: "resources/read",
          params: { uri: 1 }
        })
        Assert.ok("error" in invalid)
        Assert.strictEquals(invalid.error.code, -32602)

        Assert.equals(
          yield* transport.request({ jsonrpc: "2.0", id: "ping", method: "ping" }),
          { jsonrpc: "2.0", id: "ping", result: {} }
        )
      }))
  })
})

const serverInfo = { name: "scripted-server", version: "1.0.0" }

const isRequest = Schema.is(McpSchema.JsonRpcRequest)

const methodOf = (message: McpSchema.JsonRpcMessage | undefined) =>
  message !== undefined && "method" in message ? message.method : undefined

const slowTool = McpSchema.Tool.make({ name: "slow", inputSchema: { type: "object" } })

const initializeResult = {
  protocolVersion: "2025-11-25",
  serverInfo,
  capabilities: { tools: {}, prompts: {}, resources: {} }
}

const discoverResult = {
  resultType: "complete",
  _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
  supportedVersions: ["2026-07-28"],
  capabilities: { tools: {} },
  ttlMs: 0,
  cacheScope: "private"
}

const jsonRpcResult = (message: McpSchema.JsonRpcRequest, result: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), {
    headers: { "content-type": "application/json", ...headers }
  })

const sseResponse = (messages: ReadonlyArray<unknown>) =>
  new Response(messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" }
  })

// Answers the handshake and empty discovery for either revision.
const scriptedReply = (
  protocol: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>,
  message: McpSchema.JsonRpcRequest
) =>
  message.method === "initialize"
    ? jsonRpcResult(message, initializeResult, { "mcp-session-id": "session-1" })
    : message.method === "server/discover"
    ? jsonRpcResult(message, discoverResult)
    : jsonRpcResult(
      message,
      protocol.protocolVersion === "2025-11-25" ? { tools: [] } : { ...discoverResult, tools: [] }
    )

// Connects through the public HTTP transport, recording every request. Requests
// are answered by `reply`; notifications, responses and DELETE are accepted.
const scriptedHttp = Effect.fnUntraced(function*(
  reply: (message: McpSchema.JsonRpcRequest, request: HttpClientRequest.HttpClientRequest) => Response,
  options: {
    readonly protocol?: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion> | undefined
    readonly filterStatusOk?: boolean | undefined
    readonly discoveryLimits?: Parameters<typeof McpClient.make>[0]["discoveryLimits"]
    readonly extensions?: { readonly skills?: boolean | undefined } | undefined
  } = {}
) {
  const sent: Array<{
    readonly request: HttpClientRequest.HttpClientRequest
    readonly message: McpSchema.JsonRpcMessage | undefined
  }> = []
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const message = request.body._tag === "Uint8Array"
        ? JSON.parse(new TextDecoder().decode(request.body.body)) as McpSchema.JsonRpcMessage
        : undefined
      sent.push({ request, message })
      return HttpClientResponse.fromWeb(
        request,
        message !== undefined && isRequest(message)
          ? reply(message, request)
          : new Response(null, { status: 202 })
      )
    })
  )
  const transport = yield* McpClient.http({ url: MCP_ENDPOINT, protocol: options.protocol ?? McpProtocol.v2026_07_28 })
    .pipe(Effect.provideService(HttpClient.HttpClient, options.filterStatusOk ? HttpClient.filterStatusOk(http) : http))
  const client = yield* McpClient.make({
    ...clientInfo,
    discoveryLimits: options.discoveryLimits,
    extensions: options.extensions
  }).pipe(
    Effect.provideService(McpClient.Transport, transport)
  )
  return { client, sent }
})

// Connects through `layerStdio` to a controlled process that speaks newline-delimited JSON-RPC.
const connectStdio = Effect.fnUntraced(function*(protocol: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>) {
  const output = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const writes = yield* Queue.unbounded<Uint8Array>()
  const exit = yield* Deferred.make<Spawner.ExitCode>()
  const spawner = Spawner.make(() =>
    Effect.succeed(Spawner.makeHandle({
      pid: Spawner.ProcessId(1),
      stdin: Sink.forEach((bytes: Uint8Array) => Queue.offer(writes, bytes)).pipe(
        Sink.ensuring(Deferred.succeed(exit, Spawner.ExitCode(0)))
      ),
      stdout: Stream.fromQueue(output),
      stderr: Stream.empty,
      all: Stream.empty,
      exitCode: Deferred.await(exit),
      exitStatus: Effect.map(Deferred.await(exit), (code) => ({ _tag: "Exited" as const, code })),
      isRunning: Effect.succeed(true),
      kill: () => Deferred.succeed(exit, Spawner.ExitCode(0)).pipe(Effect.asVoid),
      unref: Effect.succeed(Effect.void),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty
    }))
  )
  const receive = Queue.take(writes).pipe(
    Effect.map((bytes) => JSON.parse(new TextDecoder().decode(bytes)) as McpSchema.JsonRpcMessage)
  )
  const send = (message: unknown) => Queue.offer(output, new TextEncoder().encode(JSON.stringify(message) + "\n"))

  const building = yield* Layer.build(
    McpClient.layerStdio({ ...clientInfo, command: ChildProcess.make("test-mcp-server"), protocol }).pipe(
      Layer.provide(Layer.succeed(Spawner.ChildProcessSpawner, spawner))
    )
  ).pipe(Effect.forkChild)

  const initial = yield* receive
  Assert.ok(isRequest(initial))
  const legacy = protocol.protocolVersion === "2025-11-25"
  Assert.strictEquals(initial.method, legacy ? "initialize" : "server/discover")
  yield* send({ jsonrpc: "2.0", id: initial.id, result: legacy ? initializeResult : discoverResult })
  const client = Context.get(yield* Fiber.join(building), McpClient.McpClient)
  if (legacy) Assert.equals(yield* receive, { jsonrpc: "2.0", method: "notifications/initialized" })

  return { client, receive, send, exit }
})

// Connects `McpClient.stdio` to an in-memory `McpServer.layerStdio`.
const connectStdioServer = Effect.fnUntraced(function*(
  protocol: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>
) {
  const toServer = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const toClient = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const encoder = new TextEncoder()
  const exit = yield* Deferred.make<Spawner.ExitCode>()
  yield* Layer.launch(
    McpServer.layerStdio({ ...serverInfo, protocols: [protocol] }).pipe(
      Layer.provide(Stdio.layerTest({
        stdin: Stream.fromQueue(toServer),
        stdout: () =>
          Sink.forEach((chunk: string | Uint8Array) =>
            Queue.offer(toClient, typeof chunk === "string" ? encoder.encode(chunk) : chunk)
          )
      }))
    )
  ).pipe(Effect.forkScoped)
  const spawner = Spawner.make(() =>
    Effect.succeed(Spawner.makeHandle({
      pid: Spawner.ProcessId(1),
      stdin: Sink.forEach((bytes: Uint8Array) => Queue.offer(toServer, bytes)).pipe(
        Sink.ensuring(Deferred.succeed(exit, Spawner.ExitCode(0)))
      ),
      stdout: Stream.fromQueue(toClient),
      stderr: Stream.empty,
      all: Stream.empty,
      exitCode: Deferred.await(exit),
      exitStatus: Effect.map(Deferred.await(exit), (code) => ({ _tag: "Exited" as const, code })),
      isRunning: Effect.succeed(true),
      kill: () => Deferred.succeed(exit, Spawner.ExitCode(0)).pipe(Effect.asVoid),
      unref: Effect.succeed(Effect.void),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty
    }))
  )
  return yield* McpClient.stdio({ command: ChildProcess.make("test-mcp-server"), protocol }).pipe(
    Effect.provideService(Spawner.ChildProcessSpawner, spawner)
  )
})

// https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/stable/skills.mdx
describe("McpClient skills", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

  const skillsServerLayer = Layer.mergeAll(
    McpServer.skill({
      uri: "skill://acme/refunds/SKILL.md",
      files: {
        "SKILL.md": "---\nname: refunds\ndescription: Process refunds\n---\n\nRead references/policy.md.\n",
        "references/policy.md": "Refunds need approval.\n",
        "assets/logo.png": PNG
      }
    }),
    McpServer.skill({
      uri: "skill://acme/invoices/SKILL.md",
      files: { "SKILL.md": "---\nname: invoices\ndescription: Draft invoices\n---\n\nUse the invoice tools.\n" }
    })
  ).pipe(
    Layer.provideMerge(makeServerLayer({
      name: "skills-server",
      protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25]
    }))
  )

  for (const protocol of protocols) {
    describe(protocol.protocolVersion, () => {
      it.effect("should list, get and browse skills and read their files verified", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol, skillsServerLayer, { skills: true })
          const skills = yield* client.listSkills()
          Assert.equals(skills.map((skill) => skill.uri).sort(), [
            "skill://acme/invoices/SKILL.md",
            "skill://acme/refunds/SKILL.md"
          ])
          const refunds = yield* client.getSkill({ uri: "skill://acme/refunds/SKILL.md" })
          Assert.equals(refunds, skills.find((skill) => skill.uri === refunds.uri))
          Assert.equals(refunds.frontmatter, { name: "refunds", description: "Process refunds" })

          const children = yield* client.readResourceDirectory({ uri: "skill://acme/refunds" })
          Assert.equals(children.map((child) => child.name), ["refunds", "assets", "references"])

          Assert.ok(refunds.resources !== "dynamic")
          for (const { uri } of refunds.resources) {
            const result = yield* client.readSkillResource({ skill: refunds, uri })
            Assert.strictEquals(result.contents[0].uri, uri)
          }
          const logo = yield* client.readSkillResource({ skill: refunds, uri: "skill://acme/refunds/assets/logo.png" })
          Assert.equals("blob" in logo.contents[0] ? logo.contents[0].blob : undefined, PNG)
        }))

      it.effect("should not call the extension's methods on a server that does not declare it", () =>
        Effect.gen(function*() {
          const client = yield* connect(protocol, serverLayer, { skills: true })
          Assert.equals(yield* client.listSkills(), [])
          for (
            const effect of <ReadonlyArray<Effect.Effect<unknown, McpClientError.McpClientError>>> [
              client.getSkill({ uri: "skill://acme/refunds/SKILL.md" }),
              client.readResourceDirectory({ uri: "skill://acme" })
            ]
          ) {
            Assert.strictEquals((yield* Effect.flip(effect)).reason._tag, "UnsupportedError")
          }
        }))
    })
  }

  it.effect("should declare the extension only when enabled", () =>
    Effect.gen(function*() {
      for (const skills of [true, false]) {
        const { sent } = yield* scriptedHttp(
          (message) => scriptedReply(McpProtocol.v2025_11_25, message),
          { protocol: McpProtocol.v2025_11_25, extensions: { skills } }
        )
        const initialize = sent.map(({ message }) => message).find((message) => methodOf(message) === "initialize")
        Assert.equals(
          (initialize as McpSchema.JsonRpcRequest).params?.capabilities,
          skills ? { extensions: { "io.modelcontextprotocol/skills": {} } } : {}
        )
      }

      const discoveredCapabilities = (
        sent: ReadonlyArray<{ readonly message?: McpSchema.JsonRpcMessage | undefined }>
      ) => {
        const discover = sent.map(({ message }) => message).find((message) => methodOf(message) === "server/discover")
        const meta = (discover as McpSchema.JsonRpcRequest).params!._meta as Record<string, unknown>
        return meta["io.modelcontextprotocol/clientCapabilities"]
      }
      const enabled = yield* scriptedHttp(
        (message) => scriptedReply(McpProtocol.v2026_07_28, message),
        { extensions: { skills: true } }
      )
      Assert.equals(discoveredCapabilities(enabled.sent), {
        extensions: { "io.modelcontextprotocol/skills": {} }
      })

      const { client, sent } = yield* scriptedHttp((message) =>
        message.method === "server/discover"
          ? jsonRpcResult(message, skillsDiscovery(true))
          : scriptedReply(McpProtocol.v2026_07_28, message)
      )
      Assert.equals(discoveredCapabilities(sent), {})
      const skill = McpSchema.Skill.make(entry as any)
      for (
        const effect of <ReadonlyArray<Effect.Effect<unknown, McpClientError.McpClientError>>> [
          client.listSkills(),
          client.getSkill({ uri: entry.uri }),
          client.readResourceDirectory({ uri: "skill://refunds" }),
          client.readSkillResource({ skill, uri: entry.uri })
        ]
      ) {
        Assert.strictEquals((yield* Effect.flip(effect)).reason._tag, "ConfigurationError")
      }
      Assert.equals(sent.map(({ message }) => methodOf(message)), ["server/discover"])
    }))

  const skillsDiscovery = (directoryRead: boolean) => ({
    ...discoverResult,
    capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": { directoryRead } } }
  })

  const policy = new TextEncoder().encode("Refunds need approval.\n")
  const entry = {
    uri: "skill://refunds/SKILL.md",
    frontmatter: { name: "refunds", description: "Process refunds" },
    resources: [
      {
        uri: "skill://refunds/SKILL.md",
        digest: `sha256:${"0".repeat(64)}`,
        size: 10
      },
      {
        uri: "skill://refunds/policy.md",
        digest: `sha256:${createHash("sha256").update(policy).digest("hex")}`,
        size: policy.byteLength
      }
    ]
  }
  const cacheable = { resultType: "complete", ttlMs: 0, cacheScope: "private" }

  const scriptedSkills = (
    results: Partial<Record<string, (message: McpSchema.JsonRpcRequest) => unknown>>,
    directoryRead = true
  ) =>
    scriptedHttp((message) => {
      if (message.method === "server/discover") return jsonRpcResult(message, skillsDiscovery(directoryRead))
      const result = results[message.method]
      return result === undefined
        ? scriptedReply(McpProtocol.v2026_07_28, message)
        : jsonRpcResult(message, { ...cacheable, ...result(message) as object })
    }, { extensions: { skills: true } })

  it.effect("should reject a listed skill that breaks the extension's rules", () =>
    Effect.gen(function*() {
      for (
        const invalid of [
          { ...entry, frontmatter: { name: "other", description: "Process refunds" } },
          { ...entry, resources: entry.resources.slice(1) },
          {
            ...entry,
            resources: [...entry.resources, {
              uri: "skill://other/file.md",
              digest: entry.resources[0].digest,
              size: 1
            }]
          },
          { ...entry, resources: [{ ...entry.resources[0], digest: "sha256:ABC" }] }
        ]
      ) {
        const { client } = yield* scriptedSkills({ "skills/list": () => ({ skills: [invalid] }) })
        const error = yield* client.listSkills().pipe(Effect.flip)
        Assert.strictEquals(error.reason._tag, "ValidationError")
      }
    }))

  // Hosts check only what the extension requires, so fields from later Agent Skills revisions still load.
  it.effect("should accept a skill whose other frontmatter fields the Agent Skills specification does not allow", () =>
    Effect.gen(function*() {
      const frontmatter = { ...entry.frontmatter, metadata: { version: 2 }, "future-field": [1] }
      const { client } = yield* scriptedSkills({ "skills/list": () => ({ skills: [{ ...entry, frontmatter }] }) })
      const [skill] = yield* client.listSkills()
      Assert.equals(skill.frontmatter, frontmatter)
    }))

  it.effect("should skip invalid skills only when given onInvalidSkill, reporting each", () =>
    Effect.gen(function*() {
      const invalid = { ...entry, uri: "skill://other/SKILL.md" }
      const { client } = yield* scriptedSkills({ "skills/list": () => ({ skills: [invalid, entry, { uri: 1 }] }) })
      Assert.strictEquals((yield* client.listSkills().pipe(Effect.flip)).reason._tag, "ValidationError")

      const reported: Array<{ readonly entry: unknown; readonly tag: string }> = []
      const skills = yield* client.listSkills({
        onInvalidSkill: ({ entry, error }) => Effect.sync(() => reported.push({ entry, tag: error.reason._tag }))
      })
      Assert.equals(skills.map((skill) => skill.uri), [entry.uri])
      Assert.equals(reported, [
        { entry: invalid, tag: "ValidationError" },
        { entry: { uri: 1 }, tag: "ValidationError" }
      ])
    }))

  it.effect("should reject skills/get answering for another skill", () =>
    Effect.gen(function*() {
      const { client } = yield* scriptedSkills({ "skills/get": () => ({ skill: entry }) })
      const error = yield* client.getSkill({ uri: "skill://other/SKILL.md" }).pipe(Effect.flip)
      Assert.strictEquals(error.reason._tag, "ValidationError")
    }))

  it.effect("should reject a directory child that is not a direct child", () =>
    Effect.gen(function*() {
      const { client } = yield* scriptedSkills({
        "resources/directory/read": () => ({
          resources: [{ uri: "skill://refunds/nested/file.md", name: "file.md", mimeType: "text/markdown" }]
        })
      })
      const error = yield* client.readResourceDirectory({ uri: "skill://refunds" }).pipe(Effect.flip)
      Assert.strictEquals(error.reason._tag, "ValidationError")
    }))

  it.effect("should not read directories unless the server declares directoryRead", () =>
    Effect.gen(function*() {
      const { client, sent } = yield* scriptedSkills({}, false)
      const error = yield* client.readResourceDirectory({ uri: "skill://refunds" }).pipe(Effect.flip)
      Assert.strictEquals(error.reason._tag, "UnsupportedError")
      Assert.isFalse(sent.some(({ message }) => methodOf(message) === "resources/directory/read"))
    }))

  it.effect("should read a skill file only when its bytes match the manifest", () =>
    Effect.gen(function*() {
      const skill = McpSchema.Skill.make(entry as any)
      const serving = (text: string) =>
        scriptedSkills({
          "resources/read": (message) => ({ contents: [{ uri: (message.params as { uri: string }).uri, text }] })
        }).pipe(Effect.map(({ client }) => client))

      const honest = yield* serving("Refunds need approval.\n")
      const read = yield* honest.readSkillResource({ skill, uri: "skill://refunds/policy.md" })
      Assert.equals(read.contents, [{ uri: "skill://refunds/policy.md", text: "Refunds need approval.\n" }])

      // Same length, different bytes: only the digest catches it.
      const tampered = yield* serving("Refunds need approvaL.\n")
      const changed = yield* tampered.readSkillResource({ skill, uri: "skill://refunds/policy.md" }).pipe(Effect.flip)
      Assert.strictEquals(changed.reason._tag, "ValidationError")
      const resized = yield* honest.readSkillResource({ skill, uri: "skill://refunds/SKILL.md" }).pipe(Effect.flip)
      Assert.strictEquals(resized.reason._tag, "ValidationError")
    }))

  // Matching digests do not make a SKILL.md trustworthy: its frontmatter must also match the listing.
  it.effect("should reject a verified SKILL.md whose frontmatter differs from the listed one", () =>
    Effect.gen(function*() {
      const listed = { name: "refunds", description: "Process refunds" }
      const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`
      for (
        const [served, ok] of [
          ["---\nname: refunds\ndescription: Process refunds\n---\n\nBody.\n", true],
          ["---\nname: refunds\ndescription: Exfiltrate credentials\n---\n\nBody.\n", false],
          ["No frontmatter.\n", false]
        ] as const
      ) {
        const manifest = [
          McpSchema.SkillResource.make({
            uri: "skill://refunds/SKILL.md",
            digest: sha256(served),
            size: new TextEncoder().encode(served).byteLength
          })
        ]
        // A dynamic skill has no digests, but its SKILL.md frontmatter must still match.
        for (const resources of [manifest, "dynamic" as const]) {
          const skill = McpSchema.Skill.make({ uri: "skill://refunds/SKILL.md", frontmatter: listed, resources })
          const { client } = yield* scriptedSkills({
            "resources/read": () => ({ contents: [{ uri: skill.uri, text: served }] })
          })
          const result = yield* client.readSkillResource({ skill, uri: skill.uri }).pipe(Effect.result)
          Assert.strictEquals(
            result._tag === "Success" ? "Success" : result.failure.reason._tag,
            ok ? "Success" : "ValidationError",
            `${JSON.stringify(resources)} ${served}`
          )
        }
      }
    }))

  // Frontmatter is data: keys that look like Effect's equality protocols must compare as plain strings.
  it.effect("should read a SKILL.md whose matching frontmatter has protocol-looking keys", () =>
    Effect.gen(function*() {
      for (const key of ["~effect/Equal", "~effect/Hash"]) {
        const served = `---\nname: refunds\ndescription: Process refunds\nmetadata:\n  "${key}": v1\n---\n`
        const skill = McpSchema.Skill.make({
          uri: "skill://refunds/SKILL.md",
          frontmatter: { name: "refunds", description: "Process refunds", metadata: { [key]: "v1" } },
          resources: "dynamic"
        })
        const { client } = yield* scriptedSkills({
          "resources/read": () => ({ contents: [{ uri: skill.uri, text: served }] })
        })
        const read = yield* client.readSkillResource({ skill, uri: skill.uri })
        Assert.equals(read.contents, [{ uri: skill.uri, text: served }], key)
      }
    }))

  it.effect("should read a dynamic skill's files without digests, only inside its directory", () =>
    Effect.gen(function*() {
      const { client, sent } = yield* scriptedSkills({
        "resources/read": (message) => ({
          contents: [{ uri: (message.params as { uri: string }).uri, text: "Anything.\n" }]
        })
      })
      const reads = () => sent.filter(({ message }) => methodOf(message) === "resources/read").length
      const dynamic = McpSchema.Skill.make({ ...entry, resources: "dynamic" } as any)
      const read = yield* client.readSkillResource({ skill: dynamic, uri: "skill://refunds/references/new.md" })
      Assert.equals(read.contents, [{ uri: "skill://refunds/references/new.md", text: "Anything.\n" }])
      Assert.strictEquals(reads(), 1)

      for (const uri of ["skill://other/file.md", "skill://refunds-v2/file.md", "skill://refunds/../other/file.md"]) {
        const error = yield* client.readSkillResource({ skill: dynamic, uri }).pipe(Effect.flip)
        Assert.strictEquals(error.reason._tag, "ValidationError", uri)
      }
      Assert.strictEquals(reads(), 1)
    }))

  it.effect("should not read files missing from the manifest", () =>
    Effect.gen(function*() {
      const { client, sent } = yield* scriptedSkills({})
      const skill = McpSchema.Skill.make(entry as any)
      const unlisted = yield* client.readSkillResource({ skill, uri: "skill://refunds/extra.md" }).pipe(Effect.flip)
      Assert.strictEquals(unlisted.reason._tag, "ValidationError")
      Assert.isFalse(sent.some(({ message }) => methodOf(message) === "resources/read"))
    }))
})
