import { DevToolsServer, DevToolsVite } from "@effect/ui-devtools/node"
import { assert, describe, it } from "@effect/vitest"
import * as Fs from "node:fs/promises"
import type * as Http from "node:http"
import * as Net from "node:net"
import * as Os from "node:os"
import * as Path from "node:path"
import { createLogger, createServer, parseAst } from "vite"

const source = `
import { Component, Html } from "effect/ui/html"
export const Model = Schema.Number
export const Load = Command.make("Load", {}, () => Effect.void)
const Def = Html.component({ name: "A" })
export const A = Def.make({})
const Row = Html.component({ name: "Row" }).make({})
const B = Component.define({ name: "B" }).make({})
export { B as Bee }
export const C = B.pipe(Component.provide(layer))
`

const assertMcp = async (baseUrl: string) => {
  const response = await fetch(baseUrl + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" }
      }
    })
  })
  assert.strictEqual(response.status, 200)
  await response.body?.cancel()
}

describe("DevToolsVite", () => {
  it("accepts updates to a module's exported components", () => {
    const plugin = DevToolsVite.plugin()
    assert.deepStrictEqual(plugin.config({}), {
      experimental: { hmrPartialAccept: true }
    })
    assert.isUndefined(
      plugin.config({ experimental: { hmrPartialAccept: false } })
    )
    plugin.configResolved({ experimental: { hmrPartialAccept: true } })
    const transform = (code: string, id: string) => plugin.transform.call({ parse: parseAst }, code, id)
    const footer = transform(source, "/src/a.ts")!.code.slice(source.length)
    assert.include(footer, "acceptExports([\"A\",\"Bee\",\"C\"]")
    assert.isUndefined(transform(source, "/node_modules/a/a.js"))
    assert.isUndefined(transform("export const Model = 1", "/src/b.ts"))
  })

  it("serves workbench pages under Vite's base when configured", async () => {
    type Middleware = (
      req: Http.IncomingMessage,
      res: Http.ServerResponse,
      next: (error?: unknown) => void
    ) => void
    const serve = (plugin: DevToolsVite.Plugin, rawBase = "/demo/") => {
      const middlewares: Array<Middleware> = []
      const transformed: Array<string> = []
      plugin.configResolved({ base: "/demo/" })
      const logs: Array<string> = []
      const server: DevToolsVite.DevServer = {
        printUrls: () => logs.push("Vite"),
        resolvedUrls: { local: [`http://localhost:5174${rawBase}`], network: [] },
        config: { logger: { info: (line) => logs.push(line), warn: () => {} } },
        httpServer: null,
        middlewares: { use: (handler) => middlewares.push(handler) },
        transformIndexHtml: async (url, html) => {
          transformed.push(url)
          return html
        }
      }
      plugin.configureServer(server)
      server.printUrls!()
      // The page served, or `undefined` when the request is passed on.
      const get = (url: string) =>
        new Promise<string | undefined>((resolve, reject) =>
          middlewares[0]!(
            { url, method: "GET" } as Http.IncomingMessage,
            { setHeader: () => {}, end: resolve } as never,
            (error) => error === undefined ? resolve(undefined) : reject(error)
          )
        )
      return { middlewares, transformed, get, logs }
    }

    const plain = serve(DevToolsVite.plugin())
    assert.lengthOf(plain.middlewares, 0)
    assert.deepStrictEqual(plain.logs, ["Vite"])

    const plugin = DevToolsVite.plugin({
      workbench: { cases: "/src/**/*.cases.ts", setup: "/src/styles.css" }
    })
    const server = serve(plugin)
    assert.deepStrictEqual(server.logs, ["Vite", "Effect UI Workbench: http://localhost:5174/demo/__workbench/"])
    assert.deepStrictEqual(serve(plugin, "/demo").logs, server.logs)
    const page = await server.get("/demo/__workbench/TodoItem/saved?bare")
    assert.deepStrictEqual(server.transformed, [
      "/__workbench/TodoItem/saved?bare"
    ])
    const src = page?.match(/<script type="module" src="([^"]+)"/)?.[1]
    const entry = plugin.load(plugin.resolveId(src!)!) ?? ""
    assert.include(entry, "/src/styles.css")
    assert.include(entry, "/src/**/*.cases.ts")

    assert.isUndefined(await server.get("/__workbench/TodoItem/saved"))
    assert.isUndefined(await server.get("/demo/about"))

    const tags = await plugin.transformIndexHtml()
    assert.deepStrictEqual(
      tags.filter((tag) => tag.tag === "script").map((tag) => tag.attrs.src),
      ["/demo/@effect-ui/devtools", "/demo/@effect-ui/hot"]
    )
  })

  it("keeps the DevTools server running when Vite restarts", async () => {
    const freePort = () =>
      new Promise<number>((resolve) => {
        const probe = Net.createServer().listen(0, "127.0.0.1", () => {
          const { port } = probe.address() as Net.AddressInfo
          probe.close(() => resolve(port))
        })
      })
    const assertPortFree = (port: number) =>
      new Promise<void>((resolve, reject) => {
        const probe = Net.createServer().once("error", reject)
        probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()))
      })

    const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "devtools-vite-"))
    // Keep Vite from scanning the repository for HTML entries on startup and restart.
    const viteOptions = { root: dir, optimizeDeps: { noDiscovery: true } }
    const configFile = Path.join(dir, "vite.config.mjs")
    const configKey = Symbol.for("effect/ui/devtools/test-vite-config")
    const configHost = globalThis as Record<PropertyKey, unknown>
    await Fs.writeFile(
      configFile,
      `export default () => globalThis[Symbol.for("effect/ui/devtools/test-vite-config")]()\n`
    )
    try {
      for (const middlewareMode of [false, true]) {
        const port = await freePort()
        const serverOptions = middlewareMode
          ? { middlewareMode: true, watch: null, perEnvironmentStartEndDuringDev: true }
          : { port: 0, watch: null, perEnvironmentStartEndDuringDev: true }
        let instances = 0
        configHost[configKey] = () => {
          instances++
          return {
            logLevel: "silent",
            server: serverOptions,
            // The plugin turns itself off under Vitest.
            plugins: [{ ...DevToolsVite.plugin({ port }), apply: "serve" }]
          }
        }
        const serverA = await createServer({ ...viteOptions, configFile })
        const warningsB: Array<string> = []
        const loggerB = createLogger("silent")
        loggerB.warn = (message) => warningsB.push(message)
        let serverB: Awaited<ReturnType<typeof createServer>> | undefined
        try {
          if (!middlewareMode) await serverA.listen()
          assert.include(
            await serverA.transformIndexHtml("/", "<html><head></head></html>"),
            DevToolsServer.url({ port })
          )
          // A second independent Vite server on the same DevTools port must warn
          // and must not steal the port when serverA restarts.
          serverB = await createServer({
            ...viteOptions,
            configFile: false,
            customLogger: loggerB,
            server: serverOptions,
            plugins: [{ ...DevToolsVite.plugin({ port }), apply: "serve" }]
          })
          if (!middlewareMode) await serverB.listen()
          assert.notInclude(
            await serverB.transformIndexHtml("/", "<html><head></head></html>"),
            DevToolsServer.url({ port })
          )
          assert.isTrue(
            warningsB.some((message) => message.includes("could not start on " + DevToolsServer.url({ port }))),
            "second server should warn on port conflict"
          )

          await serverA.environments.ssr.transformRequest("/@effect-ui/hot")
          await serverA.restart()
          await serverA.environments.ssr.transformRequest("/@effect-ui/hot")
          assert.strictEqual(instances, 2)
          assert.include(
            await serverA.transformIndexHtml("/", "<html><head></head></html>"),
            DevToolsServer.url({ port })
          )
          assert.notInclude(
            await serverB.transformIndexHtml("/", "<html><head></head></html>"),
            DevToolsServer.url({ port })
          )
          await assertMcp(DevToolsServer.url({ port }))
        } finally {
          await serverB?.close()
          await serverA.close()
        }
        await assertPortFree(port)
      }
    } finally {
      delete configHost[configKey]
      await Fs.rm(dir, { recursive: true, force: true })
    }
  })

  it("logs and injects the bound port on every start when given port 0", async () => {
    const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "devtools-vite-port-0-"))
    // Keep Vite from scanning the repository for HTML entries on startup and restart.
    const viteOptions = { root: dir, optimizeDeps: { noDiscovery: true } }
    const configFile = Path.join(dir, "vite.config.mjs")
    const configKey = Symbol.for("effect/ui/devtools/test-vite-port-0-config")
    const configHost = globalThis as Record<PropertyKey, unknown>
    await Fs.writeFile(
      configFile,
      `export default () => globalThis[Symbol.for("effect/ui/devtools/test-vite-port-0-config")]()\n`
    )
    const metaUrl = (html: string) => {
      const content = html.match(/<meta name="effect-ui-devtools" content="([^"]*)"/)?.[1]
      assert.isDefined(content)
      return (JSON.parse(content!.replace(/&quot;/g, "\"")) as { readonly url: string }).url
    }
    const assertStarted = async (infos: ReadonlyArray<string>, url: string) => {
      assert.isTrue(url.startsWith("http://127.0.0.1:"))
      assert.notStrictEqual(new URL(url).port, "0")
      assert.include(infos, "Effect UI DevTools: " + url)
      assert.include(infos, "Effect UI DevTools MCP server: " + url + "/mcp")
      await assertMcp(url)
    }
    // One plugin instance serves every Vite start, as when a config module keeps it.
    const plugin = { ...DevToolsVite.plugin({ port: 0 }), apply: "serve" }
    try {
      for (const middlewareMode of [false, true]) {
        const serverOptions = middlewareMode
          ? { middlewareMode: true, watch: null, perEnvironmentStartEndDuringDev: true }
          : { port: 0, watch: null, perEnvironmentStartEndDuringDev: true }
        const infos: Array<string> = []
        const warnings: Array<string> = []
        const logger = createLogger("silent")
        logger.info = (message) => infos.push(message)
        logger.warn = (message) => warnings.push(message)
        configHost[configKey] = () => ({
          logLevel: "silent",
          server: serverOptions,
          // The plugin turns itself off under Vitest.
          plugins: [plugin]
        })
        const server = await createServer({
          ...viteOptions,
          configFile,
          customLogger: logger
        })
        try {
          if (!middlewareMode) await server.listen()
          await assertStarted(
            infos,
            metaUrl(await server.transformIndexHtml("/", "<html><head></head></html>"))
          )
          const logs = infos.length
          await server.environments.ssr.transformRequest("/@effect-ui/hot")
          await server.restart()
          await server.environments.ssr.transformRequest("/@effect-ui/hot")
          await assertStarted(
            infos.slice(logs),
            metaUrl(await server.transformIndexHtml("/", "<html><head></head></html>"))
          )
          assert.deepStrictEqual(warnings, [])
        } finally {
          await server.close()
        }
      }
    } finally {
      delete configHost[configKey]
      await Fs.rm(dir, { recursive: true, force: true })
    }
  })
})
