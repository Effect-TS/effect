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
})
