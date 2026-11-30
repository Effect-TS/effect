import { assert, describe, it } from "@effect/vitest"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpServer from "effect/ai/McpServer"
import * as McpServerAuth from "effect/ai/McpServerAuth"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import { SecureRandom, Signature } from "effect/crypto"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as HttpRouter from "effect/http/HttpRouter"
import { Jwk, Jwt } from "effect/jose"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { makeHttpHarness } from "./TestUtils/McpHttpHarness.ts"
import { readMcpHttpResponse } from "./TestUtils/McpHttpResponse.ts"

const FilesRead = McpServerAuth.scope("files:read")
const FilesWrite = McpServerAuth.scope("files:write", { implies: [FilesRead] })

const resource = "https://mcp.example.com/mcp"
const issuer = "https://auth.example.com/"
const jwksUri = "https://auth.example.com/.well-known/jwks.json"

const crypto = Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

const Payload = Schema.Record(Schema.String, Schema.Json)

const WhoAmI = Tool.make("WhoAmI", { success: Schema.String, dependencies: [McpServerAuth.CurrentAccess] })
const Tools = Toolkit.make(WhoAmI)

const registrations = McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({
  WhoAmI: () =>
    Effect.map(
      McpServerAuth.CurrentAccess,
      (access) => `${access.subject} ${access.scopes.join(",")} ${access.claims.tenant}`
    )
})))

const makeServer = Effect.fnUntraced(function*(
  options: Partial<Parameters<typeof McpServerAuth.layer>[0]>
) {
  const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "key-1" })
  const signingKey = yield* Jwk.importPrivate(pair.privateKey, "ES256")
  const keySet = { available: true }
  const jwksClient = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(
        request,
        keySet.available ? Response.json({ keys: [pair.publicKey] }) : new Response(null, { status: 500 })
      ))
    )
  )
  const harness = yield* makeHttpHarness(
    McpServer.layerHttp({
      name: "AuthServer",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      registrations
    }).pipe(Layer.provide(
      McpServerAuth.layer({ resource, issuer, jwksUri, ...options }).pipe(Layer.provide(jwksClient))
    ))
  )
  const now = Math.floor(Date.now() / 1000)
  const sign = (claims: Record<string, Schema.Json | undefined> = {}, header: { readonly typ?: string } = {}) => {
    const payload: Record<string, Schema.Json> = {}
    for (
      const [key, value] of Object.entries({ iss: issuer, aud: resource, sub: "user_1", exp: now + 3600, ...claims })
    ) {
      if (value !== undefined) payload[key] = value
    }
    return Jwt.sign(Payload, payload, signingKey, header).pipe(
      Effect.map((token) => `Bearer ${Redacted.value(token)}`),
      Effect.provide(crypto)
    )
  }
  return { ...harness, keySet, now, sign }
}, Effect.provide(crypto))

const request = (
  harness: { readonly handler: (request: Request) => Promise<Response> },
  url = "http://localhost/mcp",
  init?: RequestInit
) => Effect.promise(() => harness.handler(new Request(url, init)))

const post = (
  harness: Effect.Success<ReturnType<typeof makeServer>>,
  method: string,
  params: Record<string, unknown>,
  headers: Record<string, string>
) =>
  harness.post({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }
      }
    }
  }, { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...headers })

const discover = (harness: Effect.Success<ReturnType<typeof makeServer>>, headers: Record<string, string>) =>
  post(harness, "server/discover", {}, headers)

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
          McpServerAuth.layer({ resource, issuer, jwksUri }).pipe(
            Layer.provide([HttpRouter.layer, Layer.succeed(HttpClient.HttpClient, HttpClient.make(Effect.die))]),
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
        const harness = yield* makeServer({})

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
        const harness = yield* makeServer({})

        const token = (yield* harness.sign()).slice("Bearer ".length)

        for (const scheme of ["Bearer", "bearer", "BEARER"]) {
          const response = yield* discover(harness, { authorization: `${scheme} ${token}` })
          assert.strictEqual(response.status, 200)
        }
      }))
  })

  describe("token validation", () => {
    const invalidToken =
      "Bearer error=\"invalid_token\", resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource/mcp\""

    it.effect("rejects tokens that fail a check with invalid_token", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer({})
        const other = yield* makeServer({})

        const tokens = [
          yield* other.sign(),
          yield* harness.sign({ iss: "https://other.example.com/" }),
          yield* harness.sign({ aud: "https://other.example.com/mcp" }),
          yield* harness.sign({ exp: harness.now - 60 }),
          yield* harness.sign({ exp: undefined }),
          `Bearer ${"a".repeat(16385)}`
        ]
        for (const authorization of tokens) {
          const response = yield* discover(harness, { authorization })
          assert.strictEqual(response.status, 401, authorization)
          assert.strictEqual(response.headers.get("www-authenticate"), invalidToken)
        }
      }))

    it.effect("checks the typ header only when requireAccessTokenType is set", () =>
      Effect.gen(function*() {
        const lenient = yield* makeServer({})
        const strict = yield* makeServer({ requireAccessTokenType: true })

        assert.strictEqual((yield* discover(lenient, { authorization: yield* lenient.sign() })).status, 200)
        assert.strictEqual((yield* discover(strict, { authorization: yield* strict.sign() })).status, 401)
        const typed = yield* strict.sign({}, { typ: "at+jwt" })
        assert.strictEqual((yield* discover(strict, { authorization: typed })).status, 200)
      }))

    it.effect("decodes the access with the configured schema", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer({
          access: Schema.Struct({ oid: Schema.String }).pipe(
            Schema.decodeTo(
              Schema.Struct({ subject: Schema.String, scopes: Schema.Array(Schema.String) }),
              SchemaTransformation.transform({
                decode: ({ oid }): McpServerAuth.Access => ({ subject: oid, scopes: [] }),
                encode: ({ subject }) => ({ oid: subject })
              })
            )
          )
        })

        assert.strictEqual((yield* discover(harness, { authorization: yield* harness.sign() })).status, 401)
        const response = yield* discover(harness, { authorization: yield* harness.sign({ oid: "object_1" }) })
        assert.strictEqual(response.status, 200)
      }))

    it.effect("responds 503 when the key set cannot be loaded", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer({})
        harness.keySet.available = false

        const response = yield* discover(harness, { authorization: yield* harness.sign() })

        assert.strictEqual(response.status, 503)
      }))
  })

  describe("current access", () => {
    it.effect("provides the access of the token to tools", () =>
      Effect.gen(function*() {
        const harness = yield* makeServer({})
        const authorization = yield* harness.sign({ sub: "user_1", scope: "files:read files:write", tenant: "acme" })

        const called = yield* post(harness, "tools/call", { name: "WhoAmI", arguments: {} }, {
          authorization,
          "mcp-name": "WhoAmI"
        }).pipe(Effect.flatMap(readMcpHttpResponse))

        assert.deepStrictEqual((called as { result: { content: unknown } }).result.content, [
          { type: "text", text: JSON.stringify("user_1 files:read,files:write acme") }
        ])
      }))
  })
})
