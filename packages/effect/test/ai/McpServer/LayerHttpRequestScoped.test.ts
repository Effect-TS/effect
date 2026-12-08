import { assert, describe, it } from "@effect/vitest"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Scheduler from "effect/Scheduler"
import * as Schema from "effect/Schema"
import * as BaseProtocolTest from "./McpConformance/BaseProtocolTest.ts"
import * as CompletionTest from "./McpConformance/CompletionTest.ts"
import { layer as makeMcpConformanceLayer } from "./McpConformance/McpConformance.ts"
import * as MultiRoundTripTest from "./McpConformance/MultiRoundTripTest.ts"
import * as PromptsTest from "./McpConformance/PromptsTest.ts"
import * as ResourcesTest from "./McpConformance/ResourcesTest.ts"
import * as ToolsTest from "./McpConformance/ToolsTest.ts"
import { makeHttpHarness, MCP_ENDPOINT } from "./TestUtils/McpHttpHarness.ts"
import { makeMcpSseReader, readMcpHttpResponse } from "./TestUtils/McpHttpResponse.ts"
import { makeServerLayer } from "./TestUtils/McpServerLayer.ts"
import { makeWorkerdHarness } from "./TestUtils/McpWorkerdHarness.ts"

const protocol = McpProtocol.v2026_07_28
const conformance = makeMcpConformanceLayer(protocol, { mode: "request" })

describe("McpServer.layerHttpRequestScoped conformance", () => {
  BaseProtocolTest.statelessModernSuite(protocol, conformance)
  ToolsTest.suite(protocol, conformance)
  ToolsTest.statelessModernSuite(protocol, conformance)
  ResourcesTest.suite(protocol, conformance)
  PromptsTest.suite(protocol, conformance, { additionalPromptNames: ["MrtrPrompt"] })
  CompletionTest.suite(protocol, conformance)
  MultiRoundTripTest.suite(protocol, conformance)
})

const progressToken = "progress-1"

const callTool = (
  name: string,
  id: number,
  args: Record<string, unknown> = {},
  metadata: Record<string, unknown> = {}
) => ({
  body: {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args,
      _meta: {
        progressToken,
        ...metadata,
        "io.modelcontextprotocol/protocolVersion": protocol.protocolVersion,
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }
      }
    }
  },
  headers: {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    "MCP-Protocol-Version": protocol.protocolVersion,
    "Mcp-Method": "tools/call",
    "Mcp-Name": name
  }
})

const sseMessages = (body: string): Array<Record<string, any>> =>
  body.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)))

const toolRegistration = (
  name: string,
  handle: (server: McpServer.McpServer["Service"], args: any) => Effect.Effect<McpSchema.CallToolResult>
) =>
  Layer.effectDiscard(Effect.gen(function*() {
    const server = yield* McpServer.McpServer
    yield* server.addTool({
      tool: new McpSchema.Tool({ name, inputSchema: { type: "object" } }),
      annotations: Context.empty(),
      handle: (args) => handle(server, args)
    })
  }))

const toolLayer = (
  name: string,
  handle: (server: McpServer.McpServer["Service"], args: any) => Effect.Effect<McpSchema.CallToolResult>
) =>
  toolRegistration(name, handle).pipe(
    Layer.provideMerge(makeServerLayer({ name: "RequestMode", protocols: [protocol], mode: "request" }))
  )

const reportProgress = (server: McpServer.McpServer["Service"]) =>
  server.notifications["notifications/progress"]({ progressToken, progress: 1 }).pipe(
    Effect.as(new McpSchema.CallToolResult({ content: [{ type: "text", text: "done" }] }))
  )

describe("McpServer.layerHttpRequestScoped", () => {
  it.live("answers an asynchronous tools/call before a scheduler round runs", () =>
    Effect.gen(function*() {
      let rounds = 0
      const scheduler = new Scheduler.MixedScheduler("async", (task) => {
        const handle = setImmediate(() => {
          rounds++
          task()
        })
        return () => clearImmediate(handle)
      })
      const tools = Toolkit.make(Tool.make("Echo", { success: Schema.String }))
      const harness = yield* makeHttpHarness(
        McpServer.toolkit(tools).pipe(
          Layer.provide(tools.toLayer({ Echo: () => Effect.promise(() => Promise.resolve("hi")) })),
          Layer.provideMerge(makeServerLayer({ name: "Echo", protocols: [protocol], mode: "request" })),
          Layer.provideMerge(Layer.succeed(Scheduler.Scheduler)(scheduler))
        )
      )
      const call = (id: number) => {
        const { body, headers } = callTool("Echo", id)
        return harness.post(body, headers)
      }
      // Build the server before measuring the request.
      yield* readMcpHttpResponse(yield* call(0))
      const before = rounds
      const response = yield* call(1)
      assert.strictEqual(rounds, before)
      assert.nestedPropertyVal(yield* readMcpHttpResponse(response), "result.content[0].text", "hi")
    }))

  it.live("should expose tools registered after the first POST in later lists and discovery", () =>
    Effect.gen(function*() {
      const serverReady = yield* Deferred.make<McpServer.McpServer["Service"]>()
      const harness = yield* makeHttpHarness(
        Layer.effectDiscard(Effect.gen(function*() {
          yield* Deferred.succeed(serverReady, yield* McpServer.McpServer)
        })).pipe(
          Layer.provideMerge(makeServerLayer({ name: "LateRegistration", protocols: [protocol], mode: "request" }))
        )
      )
      let id = 0
      const post = Effect.fnUntraced(function*(method: "tools/list" | "server/discover") {
        const response = yield* harness.post({
          jsonrpc: "2.0",
          id: ++id,
          method,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": protocol.protocolVersion,
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }
            }
          }
        }, {
          "MCP-Protocol-Version": protocol.protocolVersion,
          "Mcp-Method": method
        })
        assert.strictEqual(response.status, 200)
        const message = Schema.decodeUnknownSync(Schema.Struct({ result: Schema.JsonObject }))(
          yield* readMcpHttpResponse(response)
        )
        return message.result
      })

      assert.deepStrictEqual((yield* post("tools/list")).tools, [])
      const before = yield* post("server/discover")
      assert(Predicate.isObject(before.capabilities))
      assert.notProperty(before.capabilities, "tools")

      const server = yield* Deferred.await(serverReady)
      yield* server.addTool({
        tool: new McpSchema.Tool({ name: "LateTool", inputSchema: { type: "object" } }),
        annotations: Context.empty(),
        handle: () => Effect.succeed(new McpSchema.CallToolResult({ content: [] }))
      })

      assert.deepStrictEqual((yield* post("tools/list")).tools, [
        { name: "LateTool", inputSchema: { type: "object" } }
      ])
      const after = yield* post("server/discover")
      assert(Predicate.isObject(after.capabilities))
      assert.deepStrictEqual(after.capabilities.tools, { listChanged: false })
    }).pipe(Effect.timeout("2 seconds")))

  // https://github.com/Effect-TS/effect/issues/9026
  it.live("should let each request's services override the layer services seen by tools", () =>
    Effect.gen(function*() {
      const Label = Context.Reference<string>("test/RequestScoped/Label", { defaultValue: () => "default" })
      const { dispose, handler } = HttpRouter.toWebHandler(
        toolLayer("Label", () =>
          Effect.gen(function*() {
            return new McpSchema.CallToolResult({ content: [{ type: "text", text: yield* Label }] })
          })).pipe(Layer.provide(Layer.succeed(Label)("layer"))),
        { disableLogger: true }
      )
      yield* Effect.addFinalizer(() => Effect.promise(dispose))
      const call = (override?: string) => {
        const { body, headers } = callTool("Label", 1)
        return Effect.promise(() =>
          handler(
            new Request(MCP_ENDPOINT, { method: "POST", headers, body: JSON.stringify(body) }),
            override === undefined ? undefined : Label.context(override)
          )
        ).pipe(Effect.flatMap(readMcpHttpResponse))
      }

      for (const override of [undefined, "first", "second"]) {
        assert.nestedPropertyVal(yield* call(override), "result.content[0].text", override ?? "layer")
      }
    }))

  it.live("should serve each POST when timers from completed requests never fire", () =>
    Effect.gen(function*() {
      const worker = yield* makeWorkerdHarness(toolLayer("ReportProgress", reportProgress))
      // The first request builds the server and completes without serving MCP.
      const first = yield* worker.request(new Request(MCP_ENDPOINT, { method: "GET" }))
      assert.strictEqual(first.status, 405)

      for (const id of [1, 2]) {
        const { body, headers } = callTool("ReportProgress", id)
        const response = yield* worker.request(
          new Request(MCP_ENDPOINT, { method: "POST", headers, body: JSON.stringify(body) })
        ).pipe(Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () => Effect.die(`POST ${id} stalled`)
        }))
        assert.deepStrictEqual(sseMessages(response.body).map((message) => message.method ?? message.id), [
          "notifications/progress",
          id
        ])
      }
    }))

  it.live("should interrupt the handler when the client aborts its POST", () =>
    Effect.gen(function*() {
      const entered = yield* Deferred.make<void>()
      const interrupted = yield* Deferred.make<void>()
      const { dispose, handler } = HttpRouter.toWebHandler(
        toolLayer("Block", () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))
          )),
        { disableLogger: true }
      )
      yield* Effect.addFinalizer(() => Effect.promise(dispose))
      const abort = new AbortController()
      const { body, headers } = callTool("Block", 1)
      const response = handler(
        new Request(MCP_ENDPOINT, { method: "POST", headers, body: JSON.stringify(body), signal: abort.signal })
      )
      response.catch(() => undefined)

      yield* Deferred.await(entered)
      abort.abort()
      yield* Deferred.await(interrupted).pipe(Effect.timeout("1 second"))
    }))

  for (const cancel of ["abort", "body"] as const) {
    it.live(`should interrupt a streaming handler when the client cancels by ${cancel} after headers`, () =>
      Effect.gen(function*() {
        const interrupted = yield* Deferred.make<void>()
        const { dispose, handler } = HttpRouter.toWebHandler(
          toolLayer("ProgressThenBlock", (server) =>
            reportProgress(server).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))
            )),
          { disableLogger: true }
        )
        yield* Effect.addFinalizer(() => Effect.promise(dispose))
        const abort = new AbortController()
        const { body, headers } = callTool("ProgressThenBlock", 1)
        const response = yield* Effect.promise(() =>
          handler(
            new Request(MCP_ENDPOINT, { method: "POST", headers, body: JSON.stringify(body), signal: abort.signal })
          )
        )
        const reader = makeMcpSseReader(response)
        yield* Effect.addFinalizer(() => reader.cancel)
        assert.strictEqual((yield* reader.take()).method, "notifications/progress")

        if (cancel === "abort") abort.abort()
        else yield* reader.cancel
        yield* Deferred.await(interrupted).pipe(Effect.timeout("1 second"))
      }))
  }

  it.live("should interrupt a streaming handler when the client aborts while its unread body is full", () =>
    Effect.gen(function*() {
      const headersSent = yield* Deferred.make<void>()
      const backpressured = yield* Deferred.make<void>()
      const interrupted = yield* Deferred.make<void>()
      const { dispose, handler } = HttpRouter.toWebHandler(
        toolLayer("ProgressUnread", (server) =>
          Effect.gen(function*() {
            yield* reportProgress(server)
            yield* Deferred.await(headersSent)
            // Later chunks arrive while the client reads nothing, so the body stops pulling.
            yield* reportProgress(server)
            yield* reportProgress(server)
            yield* Deferred.succeed(backpressured, undefined)
            return yield* Effect.never
          }).pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)))),
        { disableLogger: true }
      )
      yield* Effect.addFinalizer(() => Effect.promise(dispose))
      const abort = new AbortController()
      const { body, headers } = callTool("ProgressUnread", 1)
      const response = yield* Effect.promise(() =>
        handler(
          new Request(MCP_ENDPOINT, { method: "POST", headers, body: JSON.stringify(body), signal: abort.signal })
        )
      )
      yield* Effect.addFinalizer(() => Effect.promise(() => response.body!.cancel()))
      yield* Deferred.succeed(headersSent, undefined)
      yield* Deferred.await(backpressured)
      // Let the body stream take the next chunk and wait for a pull that never comes.
      yield* Effect.sleep("50 millis")

      abort.abort()
      yield* Deferred.await(interrupted).pipe(Effect.timeout("1 second"))
    }))

  it.live("should deliver overlapping requests only their own notifications", () =>
    Effect.gen(function*() {
      const arrived = { a: yield* Deferred.make<void>(), b: yield* Deferred.make<void>() }
      const harness = yield* makeHttpHarness(toolLayer("Overlap", (server, { marker }: { marker: "a" | "b" }) =>
        Effect.gen(function*() {
          // Both requests are in flight before either emits a notification.
          yield* Deferred.succeed(arrived[marker], undefined)
          yield* Deferred.await(arrived[marker === "a" ? "b" : "a"])
          yield* server.notifications["notifications/progress"]({ progressToken, progress: 1, message: marker })
          yield* server.notifications["notifications/message"]({ level: "info", data: marker })
          if (marker === "a") {
            yield* server.notifications["notifications/tools/list_changed"]({})
          }
          return new McpSchema.CallToolResult({ content: [{ type: "text", text: marker }] })
        })))

      const responses = yield* Effect.forEach(["a", "b"] as const, (marker) => {
        // Both requests reuse the same JSON-RPC id and progress token.
        const { body, headers } = callTool("Overlap", 1, { marker }, {
          "io.modelcontextprotocol/logLevel": "debug"
        })
        return harness.post(body, headers).pipe(
          Effect.flatMap((response) =>
            Effect.promise(() => response.text())
          ),
          Effect.map((body) => [marker, sseMessages(body)] as const)
        )
      }, { concurrency: "unbounded" }).pipe(Effect.timeout("2 seconds"))

      for (const [marker, messages] of responses) {
        assert.deepStrictEqual(
          messages.map((message) => [message.method ?? message.id, message.params ?? message.result.content]),
          [
            ["notifications/progress", { progressToken, progress: 1, message: marker }],
            ["notifications/message", { level: "info", data: marker }],
            [1, [{ type: "text", text: marker }]]
          ]
        )
      }
    }))

  it.live("should keep layerHttp notifications when a request-scoped endpoint shares the server", () =>
    Effect.gen(function*() {
      const harness = yield* makeHttpHarness(
        toolRegistration("ReportProgress", reportProgress).pipe(
          Layer.provideMerge(Layer.merge(
            makeServerLayer({ name: "DefaultMode", protocols: [protocol] }),
            McpServer.layerHttpRequestScoped({
              name: "RequestMode",
              version: "1.0.0",
              path: "/request",
              protocols: [protocol]
            })
          ))
        )
      )
      for (const path of ["/mcp", "/request"]) {
        const { body, headers } = callTool("ReportProgress", 1)
        const response = yield* Effect.promise(() =>
          harness.handler(
            new Request(new URL(path, MCP_ENDPOINT), { method: "POST", headers, body: JSON.stringify(body) })
          )
        )
        const messages = sseMessages(yield* Effect.promise(() => response.text()))
        assert.deepStrictEqual(messages.map((message) => message.method ?? message.id), [
          "notifications/progress",
          1
        ], path)
      }
    }).pipe(Effect.timeout("2 seconds")))

  it.live("lists and calls caller-specific tools from a tool source across overlapping requests", () =>
    Effect.gen(function*() {
      class CurrentCaller extends Context.Service<CurrentCaller, string>()("test/RequestScoped/CurrentCaller") {}
      const Auth = McpServer.middleware<{ provides: CurrentCaller }>()((effect, { headers }) =>
        Effect.provideService(effect, CurrentCaller, String(headers["x-caller"] ?? "anonymous"))
      )
      const arrived = { alice: yield* Deferred.make<void>(), bob: yield* Deferred.make<void>() }
      const StaticTools = Toolkit.make(Tool.make("Static", { success: Schema.String }))
      const registrations = Layer.mergeAll(
        McpServer.toolkit(StaticTools).pipe(
          Layer.provide(StaticTools.toLayer({ Static: () => Effect.succeed("static") }))
        ),
        McpServer.toolSource({
          list: Effect.gen(function*() {
            const caller = yield* CurrentCaller
            if (caller === "alice" || caller === "bob") {
              // Hold both callers in flight so their list requests overlap.
              yield* Deferred.succeed(arrived[caller], undefined)
              yield* Deferred.await(arrived[caller === "alice" ? "bob" : "alice"])
            }
            return [new McpSchema.Tool({ name: `${caller}_tool`, inputSchema: { type: "object" } })]
          }),
          call: (name) =>
            Effect.flatMap(CurrentCaller, (caller) =>
              name === `${caller}_tool`
                ? Effect.succeed(
                  new McpSchema.CallToolResult({ content: [{ type: "text", text: `${caller}:${name}` }] })
                )
                : Effect.fail(new Cause.NoSuchElementError()))
        }).pipe(Layer.provide(Auth.layer))
      )
      const harness = yield* makeHttpHarness(
        McpServer.layerHttpRequestScoped({
          name: "PerCallerSources",
          version: "1.0.0",
          path: "/mcp",
          protocols: [protocol],
          registrations
        })
      )
      const post = (caller: string, method: "tools/list" | "tools/call", params: Record<string, unknown> = {}) =>
        harness.post({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": protocol.protocolVersion,
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }
            }
          }
        }, {
          "MCP-Protocol-Version": protocol.protocolVersion,
          "Mcp-Method": method,
          ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
          "x-caller": caller
        }).pipe(
          Effect.flatMap(readMcpHttpResponse),
          Effect.map((message) => message as { readonly result?: any; readonly error?: any })
        )

      const [aliceList, bobList] = yield* Effect.all(
        [post("alice", "tools/list"), post("bob", "tools/list")],
        { concurrency: "unbounded" }
      )
      assert.deepStrictEqual(
        aliceList.result.tools.map((tool: { readonly name: string }) => tool.name),
        ["Static", "alice_tool"]
      )
      assert.deepStrictEqual(
        bobList.result.tools.map((tool: { readonly name: string }) => tool.name),
        ["Static", "bob_tool"]
      )

      // Direct call for a caller that never listed first.
      const carolCall = yield* post("carol", "tools/call", { name: "carol_tool", arguments: {} })
      assert.strictEqual(carolCall.result.content[0].text, "carol:carol_tool")

      // A caller cannot invoke another caller's tool.
      const crossCall = yield* post("alice", "tools/call", { name: "bob_tool", arguments: {} })
      assert.deepStrictEqual(crossCall.error, { code: -32602, message: "Tool 'bob_tool' not found" })
    }).pipe(Effect.timeout("2 seconds")))
})

describe("McpServer.layerHttpRequestScoped legacy adapters", () => {
  const Inspect = Toolkit.make(Tool.make("Inspect", {
    success: Schema.String,
    dependencies: [McpSchema.McpRequestContext]
  }))
  const registrations = Layer.mergeAll(
    McpServer.toolkit(Inspect),
    McpServer.resource({ uri: "test://legacy", name: "legacy", content: Effect.succeed("legacy") }),
    toolRegistration("Broadcast", (server) =>
      Effect.gen(function*() {
        yield* server.notifications["notifications/tools/list_changed"]({})
        yield* server.notifications["notifications/message"]({ level: "error", data: "log" })
        return new McpSchema.CallToolResult({ content: [{ type: "text", text: "done" }] })
      }))
  ).pipe(Layer.provide(Inspect.toLayer({
    Inspect: () =>
      Effect.map(McpSchema.McpRequestContext, (context) =>
        [
          context.protocolVersion,
          context.clientInfo?.name,
          context.clientCapabilities.sampling === undefined ? "no-sampling" : "sampling"
        ].join(" "))
  })))
  const makeLegacyHarness = () =>
    makeHttpHarness(registrations.pipe(
      Layer.provideMerge(makeServerLayer({
        name: "Legacy",
        protocols: [
          McpProtocol.v2026_07_28,
          McpProtocol.v2025_11_25,
          McpProtocol.v2025_06_18,
          McpProtocol.v2025_03_26
        ],
        mode: "request"
      }))
    ))
  const legacyToolLayer = (
    name: string,
    handle: (server: McpServer.McpServer["Service"], args: any) => Effect.Effect<McpSchema.CallToolResult>
  ) =>
    toolRegistration(name, handle).pipe(
      Layer.provideMerge(makeServerLayer({ name: "Legacy", protocols: [McpProtocol.v2025_11_25], mode: "request" }))
    )
  const initialize = (protocolVersion: string) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: { sampling: {} },
      clientInfo: { name: "original-client", version: "1.0.0" }
    }
  })
  const legacyCall = (name: string, id = 2, args: Record<string, unknown> = {}, _meta?: Record<string, unknown>) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args, ...(_meta === undefined ? {} : { _meta }) }
  })
  const legacyRequest = (name: string, id: number, signal?: AbortSignal) =>
    new Request(MCP_ENDPOINT, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "MCP-Protocol-Version": "2025-11-25"
      },
      body: JSON.stringify(legacyCall(name, id, {}, { progressToken })),
      signal: signal ?? null
    })
  const toolText = (response: Response) =>
    Effect.map(readMcpHttpResponse(response), (message: any) => message.result.content[0].text)

  it.live("should initialize without a session id and advertise no session-bound capabilities", () =>
    Effect.gen(function*() {
      const harness = yield* makeLegacyHarness()
      const response = yield* harness.post(initialize("2025-11-25"))
      assert.strictEqual(response.status, 200)
      assert.isNull(response.headers.get("Mcp-Session-Id"))
      assert.strictEqual(response.headers.get("Mcp-Protocol-Version"), "2025-11-25")
      const capabilities = ((yield* readMcpHttpResponse(response)) as any).result.capabilities
      assert.notProperty(capabilities, "logging")
      assert.deepStrictEqual(capabilities.tools, { listChanged: false })
      assert.deepStrictEqual(capabilities.resources, { listChanged: false, subscribe: false })
    }))

  for (const version of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
    it.live(`should serve ${version} POSTs with a conservative client profile`, () =>
      Effect.gen(function*() {
        const harness = yield* makeLegacyHarness()
        yield* readMcpHttpResponse(yield* harness.post(initialize(version)))
        const initialized = yield* harness.post(
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { "MCP-Protocol-Version": version }
        )
        assert.strictEqual(initialized.status, 202)
        const called = yield* harness.post(legacyCall("Inspect"), { "MCP-Protocol-Version": version })
        assert.isNull(called.headers.get("Mcp-Session-Id"))
        assert.strictEqual(yield* toolText(called), `${version} unknown no-sampling`)
      }))
  }

  it.live("should default a missing protocol header and reject unsupported versions and session ids", () =>
    Effect.gen(function*() {
      const harness = yield* makeLegacyHarness()
      assert.strictEqual(yield* toolText(yield* harness.post(legacyCall("Inspect"))), "2025-03-26 unknown no-sampling")
      for (const version of ["2024-11-05", "9999-12-31"]) {
        const response = yield* harness.post(legacyCall("Inspect"), { "MCP-Protocol-Version": version })
        assert.strictEqual(response.status, 400, version)
      }
      const withSession = yield* harness.post(legacyCall("Inspect"), {
        "MCP-Protocol-Version": "2025-11-25",
        "Mcp-Session-Id": "unknown-session"
      })
      assert.strictEqual(withSession.status, 404)
      assert.nestedPropertyVal(
        yield* readMcpHttpResponse(withSession),
        "error.code",
        McpSchema.INVALID_REQUEST_ERROR_CODE
      )
    }))

  it.live("should serve a layer with only legacy adapters and preserve parse and invalid-request errors", () =>
    Effect.gen(function*() {
      const harness = yield* makeHttpHarness(registrations.pipe(
        Layer.provideMerge(makeServerLayer({
          name: "LegacyOnly",
          protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
          mode: "request"
        }))
      ))
      const called = yield* harness.post(legacyCall("Inspect"), { "MCP-Protocol-Version": "2025-06-18" })
      assert.strictEqual(yield* toolText(called), "2025-06-18 unknown no-sampling")
      // `2025-03-26` is the assumed version when the header is absent, and it is not configured.
      assert.strictEqual((yield* harness.post(legacyCall("Inspect"))).status, 400)

      const malformed = yield* harness.postText("{not-json")
      assert.strictEqual(malformed.status, 200)
      assert.nestedPropertyVal(yield* readMcpHttpResponse(malformed), "error.code", McpSchema.PARSE_ERROR_CODE)

      const methodless = yield* harness.post({ jsonrpc: "2.0", id: 1 })
      assert.strictEqual(methodless.status, 200)
      assert.nestedPropertyVal(
        yield* readMcpHttpResponse(methodless),
        "error.code",
        McpSchema.INVALID_REQUEST_ERROR_CODE
      )
    }))

  it.live("should serve 2024-11-05 clients through the 2025-03-26 fallback", () =>
    Effect.gen(function*() {
      const harness = yield* makeHttpHarness(registrations.pipe(
        Layer.provideMerge(makeServerLayer({
          name: "Legacy2024",
          protocols: [McpProtocol.v2024_11_05, McpProtocol.v2025_03_26],
          mode: "request"
        }))
      ))
      const initialized = yield* harness.post(initialize("2024-11-05"))
      assert.strictEqual(initialized.status, 200)
      assert.isNull(initialized.headers.get("Mcp-Session-Id"))
      assert.nestedPropertyVal(yield* readMcpHttpResponse(initialized), "result.protocolVersion", "2024-11-05")
      // 2024-11-05 clients send no MCP-Protocol-Version header.
      assert.strictEqual(yield* toolText(yield* harness.post(legacyCall("Inspect"))), "2025-03-26 unknown no-sampling")
    }))

  it.live("should isolate concurrent legacy POSTs across protocol versions and completion order", () =>
    Effect.gen(function*() {
      const slowStarted = yield* Deferred.make<void>()
      const releaseSlow = yield* Deferred.make<void>()
      const SlowInspect = Toolkit.make(Tool.make("SlowInspect", {
        parameters: Schema.Struct({ wait: Schema.Boolean }),
        success: Schema.String,
        dependencies: [McpSchema.McpRequestContext]
      }))
      const harness = yield* makeHttpHarness(
        McpServer.toolkit(SlowInspect).pipe(
          Layer.provide(SlowInspect.toLayer({
            SlowInspect: Effect.fnUntraced(function*({ wait }) {
              if (wait) {
                yield* Deferred.succeed(slowStarted, undefined)
                yield* Deferred.await(releaseSlow)
              }
              const context = yield* McpSchema.McpRequestContext
              return [
                context.protocolVersion,
                context.clientInfo?.name,
                context.clientCapabilities.sampling === undefined ? "no-sampling" : "sampling"
              ].join(" ")
            })
          })),
          Layer.provideMerge(makeServerLayer({
            name: "ConcurrentLegacy",
            protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
            mode: "request"
          }))
        )
      )

      const slowFiber = yield* harness.post(
        legacyCall("SlowInspect", 1, { wait: true }),
        { "MCP-Protocol-Version": "2025-11-25" }
      ).pipe(
        Effect.flatMap((response) =>
          Effect.map(toolText(response), (text) => ({
            status: response.status,
            protocolVersion: response.headers.get("Mcp-Protocol-Version"),
            text
          }))
        ),
        Effect.forkChild
      )

      yield* Deferred.await(slowStarted)

      // Complete both a different legacy version and an initialize while the slow POST is in flight.
      const fastResponse = yield* harness.post(
        legacyCall("SlowInspect", 1, { wait: false }),
        { "MCP-Protocol-Version": "2025-06-18" }
      )
      assert.strictEqual(fastResponse.status, 200)
      assert.strictEqual(fastResponse.headers.get("Mcp-Protocol-Version"), "2025-06-18")
      assert.strictEqual(yield* toolText(fastResponse), "2025-06-18 unknown no-sampling")

      const initResponse = yield* harness.post(initialize("2025-11-25"))
      assert.strictEqual(initResponse.status, 200)
      assert.strictEqual(initResponse.headers.get("Mcp-Protocol-Version"), "2025-11-25")

      yield* Deferred.succeed(releaseSlow, undefined)
      const slowResult = yield* Fiber.join(slowFiber)
      assert.strictEqual(slowResult.status, 200)
      assert.strictEqual(slowResult.protocolVersion, "2025-11-25")
      assert.strictEqual(slowResult.text, "2025-11-25 unknown no-sampling")
    }).pipe(Effect.timeout("2 seconds")))

  it.live("should reject session-bound methods and deliver no list-change or log notifications", () =>
    Effect.gen(function*() {
      const harness = yield* makeLegacyHarness()
      const headers = { "MCP-Protocol-Version": "2025-11-25" }
      for (
        const [method, params] of [
          ["logging/setLevel", { level: "debug" }],
          ["resources/subscribe", { uri: "test://legacy" }],
          ["resources/unsubscribe", { uri: "test://legacy" }]
        ] as const
      ) {
        const response = yield* harness.post({ jsonrpc: "2.0", id: 1, method, params }, headers)
        assert.nestedPropertyVal(
          yield* readMcpHttpResponse(response),
          "error.code",
          McpSchema.METHOD_NOT_FOUND_ERROR_CODE,
          method
        )
      }
      const response = yield* harness.post(legacyCall("Broadcast"), headers)
      const body = yield* Effect.promise(() => response.text())
      assert.notInclude(body, "notifications/")
      assert.include(body, "\"text\":\"done\"")
    }))

  it.live("should resolve HTTP middleware services and visibility for every legacy POST", () =>
    Effect.gen(function*() {
      class CurrentUser extends Context.Service<CurrentUser, string>()("test/RequestScoped/CurrentUser") {}
      const HttpAuth = HttpRouter.middleware<{ provides: CurrentUser }>()((effect) =>
        Effect.flatMap(
          HttpServerRequest.HttpServerRequest,
          (request) => Effect.provideService(effect, CurrentUser, request.headers["x-user"] ?? "guest")
        )
      )
      const Identity = Toolkit.make(Tool.make("Identity", { success: Schema.String, dependencies: [CurrentUser] }))
      const harness = yield* makeHttpHarness(
        McpServer.layerHttpRequestScoped({
          name: "LegacyAuth",
          version: "1.0.0",
          path: "/mcp",
          protocols: [McpProtocol.v2025_11_25],
          registrations: McpServer.toolkit(Identity).pipe(
            Layer.provide(McpServer.visibility(() => Effect.map(CurrentUser, (user) => user === "admin")).layer),
            Layer.provide(Identity.toLayer({ Identity: () => Effect.service(CurrentUser) }))
          )
        }).pipe(Layer.provide(HttpAuth.layer))
      )
      const headers = { "MCP-Protocol-Version": "2025-11-25" }
      const listed = yield* harness.post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, headers)
      assert.deepStrictEqual(((yield* readMcpHttpResponse(listed)) as any).result.tools, [])
      const allowed = yield* harness.post(legacyCall("Identity"), { ...headers, "x-user": "admin" })
      assert.strictEqual(yield* toolText(allowed), "admin")
      const denied = yield* harness.post(legacyCall("Identity"), headers)
      assert.deepStrictEqual(((yield* readMcpHttpResponse(denied)) as any).error, {
        code: McpSchema.INVALID_PARAMS_ERROR_CODE,
        message: "Tool 'Identity' not found"
      })
    }))

  it.live("should keep 2026-07-28 requests unchanged alongside legacy adapters", () =>
    Effect.gen(function*() {
      const harness = yield* makeLegacyHarness()
      const { body, headers } = callTool("Inspect", 1)
      assert.nestedPropertyVal(yield* readMcpHttpResponse(yield* harness.post(body, headers)), "result.isError", false)
      const { _meta: _, ...params } = body.params
      assert.strictEqual((yield* harness.post({ ...body, params }, headers)).status, 400)
    }))

  it.live("should serve each legacy POST when timers from completed requests never fire", () =>
    Effect.gen(function*() {
      const worker = yield* makeWorkerdHarness(legacyToolLayer("ReportProgress", reportProgress))
      // The first request builds the server and completes without serving MCP.
      const first = yield* worker.request(new Request(MCP_ENDPOINT, { method: "GET" }))
      assert.strictEqual(first.status, 405)

      for (const id of [1, 2]) {
        const response = yield* worker.request(legacyRequest("ReportProgress", id)).pipe(Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () => Effect.die(`POST ${id} stalled`)
        }))
        assert.deepStrictEqual(sseMessages(response.body).map((message) => message.method ?? message.id), [
          "notifications/progress",
          id
        ])
      }
    }))

  it.live("should interrupt a legacy handler when the client aborts its POST", () =>
    Effect.gen(function*() {
      const entered = yield* Deferred.make<void>()
      const interrupted = yield* Deferred.make<void>()
      const { dispose, handler } = HttpRouter.toWebHandler(
        legacyToolLayer("Block", () =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))
          )),
        { disableLogger: true }
      )
      yield* Effect.addFinalizer(() => Effect.promise(dispose))
      const abort = new AbortController()
      const response = handler(legacyRequest("Block", 1, abort.signal))
      response.catch(() => undefined)

      yield* Deferred.await(entered)
      abort.abort()
      yield* Deferred.await(interrupted).pipe(Effect.timeout("1 second"))
    }))
})
