import { assert, describe, it } from "@effect/vitest"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpServer from "effect/ai/McpServer"
import * as McpServerAuth from "effect/ai/McpServerAuth"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpRouter from "effect/http/HttpRouter"
import { JoseError, Jwk, Jwks, Jwt } from "effect/jose"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { layer as crypto } from "../../jose/utils.ts"
import { makeHttpHarness } from "./TestUtils/McpHttpHarness.ts"
import { makeMcpSseReader, readMcpHttpResponse } from "./TestUtils/McpHttpResponse.ts"

const resource = "https://mcp.example.com/mcp"
const issuer = "https://auth.example.com/"
const challenge = "Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource/mcp\""
const invalidTokenChallenge =
  "Bearer error=\"invalid_token\", resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource/mcp\""

const serverOptions = {
  name: "AuthServer",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28]
} as const

const WhoAmI = Tool.make("WhoAmI", { success: Schema.String, dependencies: [McpServerAuth.CurrentAccess] })
const Tools = Toolkit.make(WhoAmI)

const makeSigner = Effect.fnUntraced(function*(kid: string) {
  const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid })
  const signingKey = yield* Jwk.importPrivate(pair.privateKey, "ES256")
  const now = Math.floor(Date.now() / 1000)
  const sign = (claims: Record<string, Schema.Json | undefined> = {}, header: { readonly typ?: string } = {}) => {
    const payload: Record<string, Schema.Json> = {}
    for (
      const [key, value] of Object.entries({ iss: issuer, aud: resource, sub: "user_1", exp: now + 3600, ...claims })
    ) {
      if (value !== undefined) payload[key] = value
    }
    return Jwt.sign(Schema.JsonObject, payload, signingKey, header).pipe(
      Effect.map((token) => `Bearer ${Redacted.value(token)}`),
      Effect.provide(crypto)
    )
  }
  return { pair, now, sign }
}, Effect.provide(crypto))

const callWhoAmI = (
  harness: Effect.Success<ReturnType<typeof makeHttpHarness>>,
  headers: Record<string, string> = {}
) =>
  harness.post({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "WhoAmI",
      arguments: {},
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }
      }
    }
  }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "WhoAmI", ...headers })

describe("McpServerAuth", () => {
  it.effect("protects MCP routes, exposes public metadata, and provides CurrentAccess to tools", () =>
    Effect.gen(function*() {
      const { pair, sign } = yield* makeSigner("key-1")
      const jwks = Jwks.layerLocal({ keys: [pair.publicKey] })

      const makeRegistrations = (onCall: () => void) =>
        McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({
          WhoAmI: () =>
            Effect.map(McpServerAuth.CurrentAccess, (access) => {
              onCall()
              return `${access.subject} ${access.scopes.join(",")} ${access.claims.tenant}`
            })
        })))

      const cases: ReadonlyArray<{
        readonly makeServer: (
          registrations: ReturnType<typeof makeRegistrations>
        ) => Layer.Layer<any, any, HttpRouter.HttpRouter | Jwks.Jwks>
        readonly tokenClaims: Record<string, Schema.Json | undefined>
        readonly expectedText: string
      }> = [
        {
          makeServer: (registrations) =>
            McpServerAuth.layerHttp({
              ...serverOptions,
              registrations,
              auth: { resource, issuer, scopesSupported: ["files:read"] }
            }),
          tokenClaims: { sub: "user_1", scope: "files:read files:write", tenant: "acme" },
          expectedText: "user_1 files:read,files:write acme"
        },
        {
          makeServer: (registrations) =>
            McpServerAuth.layerHttpRequestScoped({
              ...serverOptions,
              registrations,
              auth: { resource, issuer, audience: "api://mcp-client", scopesSupported: ["files:read"] }
            }),
          tokenClaims: { aud: "api://mcp-client", sub: "user_2", scp: ["files:read", "files:write"], tenant: "globex" },
          expectedText: "user_2 files:read,files:write globex"
        }
      ]

      for (const { expectedText, makeServer, tokenClaims } of cases) {
        let toolCalls = 0
        const harness = yield* makeHttpHarness(
          makeServer(makeRegistrations(() => {
            toolCalls++
          })).pipe(Layer.provide(jwks))
        )

        // Metadata document is public.
        const metadata = yield* Effect.promise(() =>
          harness.handler(new Request("http://localhost/.well-known/oauth-protected-resource/mcp"))
        )
        assert.strictEqual(metadata.status, 200)
        assert.deepStrictEqual(yield* Effect.promise(() => metadata.json()), {
          resource,
          authorization_servers: [issuer],
          scopes_supported: ["files:read"],
          bearer_methods_supported: ["header"]
        })

        // Unauthenticated requests are challenged before the tool runs.
        const unauthenticated = yield* callWhoAmI(harness)
        assert.strictEqual(unauthenticated.status, 401)
        assert.strictEqual(unauthenticated.headers.get("www-authenticate"), challenge)
        assert.strictEqual(toolCalls, 0)

        for (const method of ["GET", "DELETE", "OPTIONS"] as const) {
          const response = yield* Effect.promise(() => harness.handler(new Request("http://localhost/mcp", { method })))
          assert.strictEqual(response.status, 401)
          assert.strictEqual(response.headers.get("www-authenticate"), challenge)
        }

        // Valid token reaches the tool with verified CurrentAccess.
        const authorization = yield* sign(tokenClaims)
        const called = yield* callWhoAmI(harness, { authorization }).pipe(Effect.flatMap(readMcpHttpResponse))
        assert.strictEqual(toolCalls, 1)
        assert.deepStrictEqual((called as { result: { content: unknown } }).result.content, [
          { type: "text", text: JSON.stringify(expectedText) }
        ])
      }
    }))

  it.effect("returns 401 invalid_token for bad credentials and 503 when signing keys are unavailable", () =>
    Effect.gen(function*() {
      const { now, pair, sign } = yield* makeSigner("key-1")
      const other = yield* makeSigner("key-1")
      const localJwks = yield* Jwks.makeLocal({ keys: [pair.publicKey] })
      let available = true
      const jwks = Layer.succeed(
        Jwks.Jwks,
        Jwks.Jwks.of({
          resolve: (selection) =>
            available
              ? localJwks.resolve(selection)
              : Effect.fail(
                new JoseError.JoseError({
                  reason: new JoseError.KeySetUnavailable({ description: "JWKS endpoint unreachable" })
                })
              )
        })
      )

      let toolCalls = 0
      const registrations = McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({
        WhoAmI: () =>
          Effect.map(McpServerAuth.CurrentAccess, (access) => {
            toolCalls++
            return access.subject
          })
      })))

      const harness = yield* makeHttpHarness(
        McpServerAuth.layerHttp({
          ...serverOptions,
          registrations,
          auth: { resource, issuer, requireAccessTokenType: true }
        }).pipe(Layer.provide(jwks))
      )

      const invalidAuthorizations = [
        yield* other.sign({}, { typ: "at+jwt" }),
        yield* sign({ iss: "https://other.example.com/" }, { typ: "at+jwt" }),
        yield* sign({ aud: "https://other.example.com/mcp" }, { typ: "at+jwt" }),
        yield* sign({ exp: now - 60 }, { typ: "at+jwt" }),
        yield* sign({ exp: undefined }, { typ: "at+jwt" }),
        yield* sign({ sub: undefined }, { typ: "at+jwt" }),
        yield* sign({ sub: "" }, { typ: "at+jwt" }),
        yield* sign({ scope: 123 }, { typ: "at+jwt" }),
        yield* sign({}, {}),
        `Bearer ${"a".repeat(16385)}`
      ]
      for (const authorization of invalidAuthorizations) {
        const response = yield* callWhoAmI(harness, { authorization })
        assert.strictEqual(response.status, 401)
        assert.strictEqual(response.headers.get("www-authenticate"), invalidTokenChallenge)
      }
      assert.strictEqual(toolCalls, 0)

      // Unavailable key set produces 503 instead of 401.
      available = false
      const unavailable = yield* callWhoAmI(harness, { authorization: yield* sign({}, { typ: "at+jwt" }) })
      assert.strictEqual(unavailable.status, 503)
      assert.strictEqual(toolCalls, 0)

      // Invalid resource configurations fail layer construction.
      for (const badResource of ["http://mcp.example.com/mcp", "https://mcp.example.com/mcp?tenant=a"]) {
        const invalidResource = yield* Effect.flip(
          McpServerAuth.layerHttp({
            ...serverOptions,
            auth: { resource: badResource, issuer }
          }).pipe(Layer.provide([HttpRouter.layer, jwks]), Layer.build)
        )
        assert.strictEqual(invalidResource._tag, "IllegalArgumentError")
      }
    }))

  it.effect("binds stateful sessions to the verified subject and isolates stateless requests", () =>
    Effect.gen(function*() {
      const { now, pair, sign } = yield* makeSigner("key-1")
      const jwks = Jwks.layerLocal({ keys: [pair.publicKey] })
      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const serverReady = yield* Deferred.make<McpServer.McpServer["Service"]>()
      let toolCalls = 0
      let interrupted = false
      const Hold = Tool.make("Hold", { success: Schema.String, dependencies: [McpServerAuth.CurrentAccess] })
      const SessionTools = Toolkit.make(WhoAmI, Hold)
      const registrations = McpServer.toolkit(SessionTools).pipe(
        Layer.provide(
          SessionTools.toLayer(Effect.gen(function*() {
            const server = yield* McpServer.McpServer
            yield* Deferred.succeed(serverReady, server)
            return {
              WhoAmI: () =>
                Effect.map(McpServerAuth.CurrentAccess, (access) => {
                  toolCalls++
                  return `${access.subject} ${access.scopes.join(",")}`
                }),
              Hold: Effect.fnUntraced(
                function*() {
                  const access = yield* McpServerAuth.CurrentAccess
                  yield* server.notifications["notifications/message"]({ level: "debug", data: access.subject })
                  yield* server.notifications["notifications/message"]({ level: "error", data: access.subject })
                  yield* Deferred.succeed(started, undefined)
                  yield* Deferred.await(release)
                  return access.subject
                },
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    interrupted = true
                  })
                )
              )
            }
          }))
        )
      )
      const harness = yield* makeHttpHarness(
        McpServerAuth.layerHttp({
          name: "AuthServer",
          version: "1.0.0",
          path: "/mcp",
          protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25],
          allowSessionTermination: true,
          registrations,
          auth: { resource, issuer }
        }).pipe(Layer.provide(jwks))
      )

      const aliceToken = yield* sign({ sub: "alice", scope: "files:read" })
      const aliceRenewed = yield* sign({ sub: "alice", scope: "files:write", exp: now + 7200 })
      const bobToken = yield* sign({ sub: "bob", scope: "files:read" })

      const initialized = yield* harness.post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" }
        }
      }, { authorization: aliceToken })
      assert.strictEqual(initialized.status, 200)
      const sessionId = initialized.headers.get("mcp-session-id")
      assert.isNotNull(sessionId)

      const sessionHeaders = (authorization: string) => ({
        authorization,
        "mcp-session-id": sessionId,
        "mcp-protocol-version": "2025-11-25"
      })
      yield* harness.post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders(aliceToken))

      const callTool = (authorization: string, name = "WhoAmI", id = 2) =>
        harness.post(
          { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } },
          sessionHeaders(authorization)
        )

      // Token renewal for the same subject succeeds on the existing session.
      const renewed = yield* callTool(aliceRenewed).pipe(Effect.flatMap(readMcpHttpResponse))
      assert.strictEqual(toolCalls, 1)
      assert.deepStrictEqual((renewed as { result: { content: unknown } }).result.content, [
        { type: "text", text: "alice files:write" }
      ])

      // A different authenticated subject cannot act on or terminate Alice's session.
      assert.strictEqual((yield* callTool(bobToken)).status, 404)
      assert.strictEqual(toolCalls, 1)
      assert.strictEqual((yield* harness.delete(sessionHeaders(bobToken))).status, 404)

      // A stateless cancellation carrying Alice's session ID must not acquire Alice's stateful binding,
      // and queued notifications honor Alice's protected session log level and broadcast subscriptions.
      const setLevel = yield* harness.post(
        { jsonrpc: "2.0", id: 21, method: "logging/setLevel", params: { level: "debug" } },
        sessionHeaders(aliceRenewed)
      )
      assert.strictEqual(setLevel.status, 200)
      const inFlight = yield* Effect.forkChild(callTool(aliceRenewed, "Hold", 3))
      yield* Deferred.await(started)
      for (const authorization of [bobToken, aliceRenewed]) {
        const statelessCancel = yield* harness.post(
          { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } },
          {
            authorization,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "notifications/cancelled",
            "mcp-session-id": sessionId
          }
        )
        assert.strictEqual(statelessCancel.status, 202)
      }
      // A server-scoped broadcast reaches Alice's active protected session while Hold is still open.
      const reader = makeMcpSseReader(yield* Fiber.join(inFlight))
      yield* Effect.addFinalizer(() => reader.cancel)
      const server = yield* Deferred.await(serverReady)
      yield* server.notifications["notifications/tools/list_changed"]({})
      const received = [yield* reader.take(), yield* reader.take(), yield* reader.take()]
      yield* Deferred.succeed(release, undefined)
      const finalMessage = yield* reader.take()
      assert.isFalse(interrupted)
      assert.deepStrictEqual(
        received.filter((message) => message.method === "notifications/message").map((message) => message.params),
        [
          { level: "debug", data: "alice" },
          { level: "error", data: "alice" }
        ]
      )
      assert.isTrue(received.some((message) => message.method === "notifications/tools/list_changed"))
      assert.deepStrictEqual((finalMessage as { result: { content: unknown } }).result.content, [
        { type: "text", text: "alice" }
      ])

      // A second protected session with a stricter log level filters out debug logs.
      const bobInit = yield* harness.post({
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "bob", version: "1.0.0" }
        }
      }, { authorization: bobToken })
      const bobSessionId = bobInit.headers.get("mcp-session-id")
      assert.isNotNull(bobSessionId)
      const bobHeaders = {
        authorization: bobToken,
        "mcp-session-id": bobSessionId,
        "mcp-protocol-version": "2025-11-25"
      }
      assert.strictEqual(
        (yield* harness.post(
          { jsonrpc: "2.0", id: 11, method: "logging/setLevel", params: { level: "error" } },
          bobHeaders
        )).status,
        200
      )
      const bobReader = makeMcpSseReader(
        yield* harness.post(
          { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "Hold", arguments: {} } },
          bobHeaders
        )
      )
      yield* Effect.addFinalizer(() => bobReader.cancel)
      const bobMessages = yield* bobReader.drain()
      assert.deepStrictEqual(
        bobMessages.filter((message) => message.method === "notifications/message").map((message) => message.params),
        [{ level: "error", data: "bob" }]
      )
      assert.isFalse(bobMessages.some((message) => message.method === "notifications/tools/list_changed"))

      // Alice's session remains active and can be terminated by Alice.
      assert.strictEqual((yield* harness.delete(sessionHeaders(aliceRenewed))).status, 204)
    }))
})
