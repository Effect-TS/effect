import { assert, describe, it } from "@effect/vitest"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpServer from "effect/ai/McpServer"
import * as McpServerAuth from "effect/ai/McpServerAuth"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { makeHttpHarness } from "./TestUtils/McpHttpHarness.ts"

const FilesRead = McpServerAuth.scope("files:read")
const FilesWrite = McpServerAuth.scope("files:write", { implies: [FilesRead] })

const makeServer = (options: Partial<Parameters<typeof McpServerAuth.layer>[0]> = {}) =>
  makeHttpHarness(
    McpServer.layerHttp({
      name: "AuthServer",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28]
    }).pipe(Layer.provide(McpServerAuth.layer({
      resource: "https://mcp.example.com/mcp",
      issuer: "https://auth.example.com/",
      ...options
    })))
  )

const request = (
  harness: { readonly handler: (request: Request) => Promise<Response> },
  url = "http://localhost/mcp",
  init?: RequestInit
) => Effect.promise(() => harness.handler(new Request(url, init)))

const discover = (harness: Effect.Success<ReturnType<typeof makeServer>>, headers: Record<string, string>) =>
  harness.post({
    jsonrpc: "2.0",
    id: 1,
    method: "server/discover",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }
      }
    }
  }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover", ...headers })

const challenge = "Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource/mcp\""

describe("McpServerAuth", () => {
  describe("protected resource metadata", () => {
    it.effect("publishes the metadata at the well-known path of the resource", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer({ scopesSupported: [FilesRead, FilesWrite] })

        const response = yield* request(harness, "http://localhost/.well-known/oauth-protected-resource/mcp")

        assert.strictEqual(response.status, 200)
        assert.deepStrictEqual(yield* Effect.promise(() => response.json()), {
          resource: "https://mcp.example.com/mcp",
          authorization_servers: ["https://auth.example.com/"],
          scopes_supported: ["files:read", "files:write"],
          bearer_methods_supported: ["header"]
        })

        for (
          const [resource, path] of [
            ["https://mcp.example.com/", "/.well-known/oauth-protected-resource"],
            ["https://mcp.example.com/mcp/", "/.well-known/oauth-protected-resource/mcp/"],
            ["https://mcp.example.com/mcp?tenant=a", "/.well-known/oauth-protected-resource/mcp?tenant=a"]
          ]
        ) {
          const response = yield* request(yield* makeServer({ resource }), `http://localhost${path}`)
          assert.strictEqual(response.status, 200)
          assert.deepStrictEqual(yield* Effect.promise(() => response.json()), {
            resource,
            authorization_servers: ["https://auth.example.com/"],
            bearer_methods_supported: ["header"]
          })
        }
      }))

    it.effect("rejects resource identifiers that are not https URLs without a fragment", () =>
      Effect.gen(function*() {
        const build = (resource: string) =>
          McpServerAuth.layer({ resource, issuer: "https://auth.example.com/" }).pipe(
            Layer.provide(HttpRouter.layer),
            Layer.build
          )
        for (
          const [resource, message] of [
            ["http://mcp.example.com/mcp", `MCP resource identifier "http://mcp.example.com/mcp" must use https`],
            ["https://mcp.example.com/mcp#a", `Invalid MCP resource identifier "https://mcp.example.com/mcp#a"`]
          ]
        ) {
          const error = yield* Effect.flip(build(resource))
          assert.strictEqual(error.message, message)
        }
        yield* build("http://localhost:3000/mcp")
      }))
  })

  describe("challenge", () => {
    it.effect("challenges requests without a bearer token and without an error code", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer()

        for (
          const [url, headers] of [
            ["http://localhost/mcp", {}],
            ["http://localhost/mcp", { authorization: "Basic dXNlcjpwYXNz" }],
            ["http://localhost/mcp", { authorization: "Bearer" }],
            ["http://localhost/mcp?access_token=token", {}]
          ] as const
        ) {
          const response = yield* request(harness, url, { method: "POST", headers })
          assert.strictEqual(response.status, 401)
          assert.strictEqual(response.headers.get("www-authenticate"), challenge)
        }

        const tenant = yield* makeServer({ resource: "https://mcp.example.com/mcp?tenant=a" })
        const response = yield* request(tenant, "http://localhost/mcp", { method: "POST" })
        assert.strictEqual(
          response.headers.get("www-authenticate"),
          "Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource/mcp?tenant=a\""
        )
      }))

    it.effect("accepts the bearer scheme in any case", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer()

        for (const scheme of ["Bearer", "bearer", "BEARER"]) {
          const response = yield* discover(harness, { authorization: `${scheme} token` })
          assert.strictEqual(response.status, 200)
        }
      }))
  })
})
