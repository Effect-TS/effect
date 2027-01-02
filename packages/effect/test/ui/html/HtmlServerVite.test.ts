import { describe, expect, it, vi } from "@effect/vitest"
import { Context, Logger } from "effect"
import { HtmlServer } from "effect/ui/html"
import { plugin } from "effect/ui/html/HtmlServerVite"
import { once } from "node:events"
import * as fs from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import { createRequire } from "node:module"
import type { AddressInfo } from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { createBuilder, createServer, DevEnvironment, type InlineConfig, type Plugin, resolveConfig } from "vite"
import type { Gates } from "./fixtures/vite/src/entry.lifecycle.ts"

const fixtureRoot = path.join(import.meta.dirname, "fixtures", "vite")

// Vite only externalizes workspace `.ts` exports in dev SSR when each exact
// specifier is listed; missing an entry falls back to transforming all of `effect`.
const effectExternals = [
  "effect",
  "effect/Context",
  "effect/Effect",
  "effect/http",
  "effect/http/HttpMiddleware",
  "effect/http/HttpRouter",
  "effect/reactivity",
  "effect/ui",
  "effect/ui/html",
  "effect/ui/html/HtmlServer",
  "effect/ui/html/HtmlServerHttp"
]

const config = (overrides: InlineConfig = {}): InlineConfig => ({
  root: fixtureRoot,
  configFile: false,
  logLevel: "silent",
  resolve: { tsconfigPaths: true },
  optimizeDeps: { noDiscovery: true },
  ssr: { external: effectExternals },
  plugins: [plugin({ entry: "/src/entry.server.ts" })],
  ...overrides,
  // These tests don't need file watching, and Deno can emit a watch error after
  // Vite closes the watcher, which fails the run with an unhandled rejection.
  server: { preTransformRequests: false, watch: null, ...overrides.server }
})

// Vite picks a port for `port: 0` by closing a probe socket and binding the port
// later, so another socket can take it first. This server binds port 0 itself.
const serve = async (overrides: Omit<InlineConfig, "server"> = {}) => {
  const server = await createServer(
    config({ ...overrides, server: { middlewareMode: true, ws: false } })
  )
  const http = createHttpServer((request, response) =>
    server.middlewares(request, response, () => {
      response.statusCode = 418
      response.end("fallback")
    })
  )
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  return {
    server,
    http,
    origin: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    // Like Vite's own server, drops open connections while the plugins close.
    close: async () => {
      const closed = new Promise<void>((resolve) => http.close(() => resolve()))
      http.closeAllConnections()
      await Promise.all([closed, server.close()])
    }
  }
}

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("HtmlServerVite.plugin", () => {
  it(
    "renders pages through the server entry in dev and leaves modules to Vite",
    async () => {
      const { close, origin, server } = await serve()
      try {
        const get = (url: string) => fetch(new URL(url, origin))

        const home = await get("/")
        expect(home.status).toBe(200)
        const html = await home.text()
        expect(html).toContain("<h1>Home</h1>")
        expect(html).toContain("/@vite/client")

        const missing = await get("/nowhere")
        expect(missing.status).toBe(404)
        expect(await missing.text()).toContain("<h1>Not found</h1>")

        const module = await get("/src/entry.client.ts")
        expect(module.status).toBe(200)
        expect(module.headers.get("content-type")).toContain("javascript")
        await module.text()

        // Closing the old server leaves the restarted one serving pages.
        await server.restart()
        const restarted = await get("/")
        expect(restarted.status).toBe(200)
        expect(await restarted.text()).toContain("<h1>Home</h1>")
      } finally {
        await close()
      }
    },
    60_000
  )

  it(
    "leaves dev page requests to a plugin that runs ssr and still transforms the document",
    async () => {
      // Stands in for `@cloudflare/vite-plugin`: a non-runnable `ssr` and a middleware that answers pages.
      const worker: Plugin = {
        name: "worker",
        config: () => ({
          environments: {
            ssr: {
              dev: { createEnvironment: (name, config) => new DevEnvironment(name, config, { hot: false }) }
            }
          }
        }),
        configureServer: (server) => () => {
          server.middlewares.use((_, response, next) => {
            server.environments.ssr.transformRequest("virtual:effect/ui/document").then(
              (document) => response.end(document!.code),
              next
            )
          })
        }
      }
      const { close, origin } = await serve({
        plugins: [plugin({ entry: "/src/entry.server.ts" }), worker]
      })
      try {
        const home = await fetch(origin)
        expect(home.status).toBe(200)
        expect(await home.text()).toContain("/@vite/client")
      } finally {
        await close()
      }
    },
    60_000
  )

  it("prerenders the server entry's pages into the client build", async () => {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "html-server-vite-"))
    try {
      const builder = await createBuilder(
        config({ build: { outDir, emptyOutDir: true } })
      )
      await builder.buildApp()
      const page = (file: string) => fs.readFile(path.join(outDir, file), "utf8")

      const home = await page("index.html")
      expect(home).toContain("<h1>Home</h1>")
      expect(home).toMatch(
        /<script type="module" crossorigin src="\/assets\/[^"]+\.js">/
      )
      expect(home).toMatch(
        /<link rel="stylesheet" crossorigin href="\/assets\/[^"]+\.css">/
      )
      expect(await page("people/1.html")).toContain("Bio of person 1")
      expect(await page("404.html")).toContain("<h1>Not found</h1>")
    } finally {
      await fs.rm(outDir, { recursive: true, force: true })
    }
  }, 60_000)

  it(
    "emits a web handler into serverOutDir alongside prerendered pages",
    async () => {
      const dir = await fs.mkdtemp(path.join(fixtureRoot, ".out-"))
      const publicDir = path.join(dir, "public")
      const clientOutDir = path.join(dir, "client")
      const serverOutDir = path.join(dir, "server")
      try {
        await fs.mkdir(publicDir, { recursive: true })
        await fs.writeFile(
          path.join(publicDir, "robots.txt"),
          "User-agent: *\n"
        )
        const builder = await createBuilder(
          config({
            publicDir,
            build: { outDir: clientOutDir, emptyOutDir: true },
            plugins: [plugin({ entry: "/src/entry.server.ts", serverOutDir })]
          })
        )
        await builder.buildApp()

        expect(
          await fs.readFile(path.join(clientOutDir, "robots.txt"), "utf8")
        ).toBe("User-agent: *\n")
        await expect(
          fs.access(path.join(serverOutDir, "robots.txt"))
        ).rejects.toThrow()

        const home = await fs.readFile(
          path.join(clientOutDir, "index.html"),
          "utf8"
        )
        expect(home).toContain("\"~static\":true")

        const dts = await fs.readFile(
          path.join(serverOutDir, "index.d.ts"),
          "utf8"
        )
        expect(dts).toContain("handler")
        expect(dts).toContain("dispose")

        const server = (await import(
          pathToFileURL(path.join(serverOutDir, "index.js")).href
        )) as {
          readonly handler: (
            request: Request,
            context?: Context.Context<never>
          ) => Promise<Response>
          readonly dispose: () => Promise<void>
        }
        try {
          const live = await server.handler(
            new Request("http://localhost/people/2")
          )
          expect(live.status).toBe(200)
          const html = await live.text()
          expect(html).toContain("Bio of person 2")
          expect(html).toMatch(
            /<script type="module" crossorigin src="\/assets\/[^"]+\.js">/
          )
          expect(html).not.toContain("\"~static\"")

          const logs: Array<unknown> = []
          const staticLive = await server.handler(
            new Request("http://localhost/people/2"),
            Context.add(
              HtmlServer.Static.context(true),
              Logger.CurrentLoggers,
              new Set([Logger.make(({ message }) => {
                logs.push(message)
              })])
            )
          )
          expect(await staticLive.text()).toContain("\"~static\":true")
          expect(logs.length).toBeGreaterThan(0)

          const missing = await server.handler(
            new Request("http://localhost/nowhere")
          )
          expect(missing.status).toBe(404)
          expect(await missing.text()).toContain("<h1>Not found</h1>")
        } finally {
          await server.dispose()
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  it(
    "leaves a root that isn't prerendered to the serverOutDir handler",
    async () => {
      const dir = await fs.mkdtemp(path.join(fixtureRoot, ".out-"))
      const clientOutDir = path.join(dir, "client")
      const serverOutDir = path.join(dir, "server")
      try {
        const builder = await createBuilder(
          config({
            build: { outDir: clientOutDir, emptyOutDir: true },
            plugins: [plugin({ entry: "/src/entry.dynamic-root.ts", serverOutDir })]
          })
        )
        await builder.buildApp()

        await expect(
          fs.access(path.join(clientOutDir, "index.html"))
        ).rejects.toThrow()
        expect(
          await fs.readFile(path.join(clientOutDir, "people/1.html"), "utf8")
        ).toContain("Bio of person 1")

        const server = (await import(
          pathToFileURL(path.join(serverOutDir, "index.js")).href
        )) as {
          readonly handler: (request: Request) => Promise<Response>
          readonly dispose: () => Promise<void>
        }
        try {
          const home = await server.handler(new Request("http://localhost/"))
          expect(home.status).toBe(200)
          expect(await home.text()).toContain("<h1>Home</h1>")
        } finally {
          await server.dispose()
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  it(
    "keeps index.html when a plugin replaces it or build.write is false",
    async () => {
      const dir = await fs.mkdtemp(path.join(fixtureRoot, ".out-"))
      const emptyPrerender: Plugin = {
        name: "virtual-empty-prerender",
        resolveId: (id) => id === "virtual:empty-prerender" ? "\0virtual:empty-prerender" : undefined,
        load: (id) =>
          id === "\0virtual:empty-prerender"
            ? "export { default } from \"/src/entry.server.ts\"\nexport const prerender = []"
            : undefined
      }
      const run = async (name: string, overrides: InlineConfig) => {
        const outDir = path.join(dir, `${name}-client`)
        const builder = await createBuilder(
          config({
            ...overrides,
            build: { outDir, emptyOutDir: true, ...overrides.build },
            plugins: [
              emptyPrerender,
              plugin({ entry: "virtual:empty-prerender", serverOutDir: path.join(dir, `${name}-server`) }),
              ...(overrides.plugins ?? [])
            ]
          })
        )
        await builder.buildApp()
        return fs.readFile(path.join(outDir, "index.html"), "utf8")
      }
      try {
        const writeHtml = await run("write", {
          plugins: [{
            name: "custom-index-write",
            async writeBundle() {
              if (this.environment.name !== "client") return
              const index = path.join(dir, "write-client", "index.html")
              await fs.writeFile(
                index,
                (await fs.readFile(index, "utf8")).replace("</body>", "<footer>Custom home</footer></body>")
              )
            }
          }]
        })
        expect(writeHtml).toContain("<footer>Custom home</footer>")

        const landing = "<!doctype html><html><body><h1>Landing</h1></body></html>"
        const bundleHtml = await run("bundle", {
          plugins: [{
            name: "custom-index-generate",
            enforce: "post",
            generateBundle(_, bundle) {
              if (this.environment.name !== "client") return
              const asset = bundle["index.html"]
              if (asset?.type === "asset") asset.source = landing
            }
          }]
        })
        expect(bundleHtml).toBe(landing)

        // Seed a matching shell to detect cleanup during a no-write build.
        const noWriteHtml = await run("nowrite", {
          build: { emptyOutDir: false, write: false },
          environments: { ssr: { build: { write: false } } },
          plugins: [{
            name: "seed-index",
            enforce: "post",
            async generateBundle(_, bundle) {
              if (this.environment.name !== "client") return
              const asset = bundle["index.html"]
              if (asset?.type === "asset") {
                const outDir = path.join(dir, "nowrite-client")
                await fs.mkdir(outDir, { recursive: true })
                await fs.writeFile(path.join(outDir, "index.html"), asset.source)
              }
            }
          }]
        })
        expect(noWriteHtml).toContain("<!--app-html-->")
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  it(
    "serves dev SSR under a non-root Vite base with single-prefixed links and assets",
    async () => {
      // In middleware mode, Vite passes requests outside the base on.
      const { close, origin } = await serve({ base: "/docs/" })
      try {
        const get = (url: string) => fetch(new URL(url, origin))

        const person = await get("/docs/people/1")
        expect(person.status).toBe(200)
        const html = await person.text()
        expect(html).toContain("href=\"/docs/people/1\"")
        expect(html).toContain("/docs/src/entry.client.ts")
        expect(html).not.toContain("/docs/docs/")

        expect((await get("/docs-other/people/1")).status).toBe(418)
      } finally {
        await close()
      }
    },
    60_000
  )

  it(
    "rejects overlapping serverOutDir and client outDir before building either environment",
    async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "html-server-vite-"))
      try {
        const realClient = path.join(dir, "client")
        const linkedClient = path.join(dir, "client-link")
        await fs.mkdir(realClient, { recursive: true })
        await fs.symlink(realClient, linkedClient)

        const cases: ReadonlyArray<InlineConfig> = [
          {
            build: { outDir: "dist/client" },
            plugins: [
              plugin({ entry: "/src/entry.server.ts", serverOutDir: "dist" })
            ]
          },
          {
            build: { outDir: realClient },
            plugins: [
              plugin({
                entry: "/src/entry.server.ts",
                serverOutDir: path.join(linkedClient, "server")
              })
            ]
          },
          {
            build: { outDir: "dist/client" },
            environments: {
              ssr: {
                build: { rolldownOptions: { output: { dir: "dist/client" } } }
              }
            },
            plugins: [
              plugin({
                entry: "/src/entry.server.ts",
                serverOutDir: "dist/server"
              })
            ]
          }
        ]
        for (const overrides of cases) {
          const builder = await createBuilder(config(overrides))
          const build = vi
            .spyOn(builder, "build")
            .mockRejectedValue(new Error("unexpected build"))
          await expect(builder.buildApp()).rejects.toThrow(/serverOutDir/i)
          expect(build).not.toHaveBeenCalled()
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    }
  )

  it(
    "prerenders app-relative routes into outDir and emits a handler for base URLs under a non-root Vite base",
    async () => {
      const dir = await fs.mkdtemp(path.join(fixtureRoot, ".out-"))
      const outDir = path.join(dir, "client")
      const serverOutDir = path.join(dir, "server")
      try {
        const builder = await createBuilder(
          config({
            base: "/docs",
            build: { outDir, emptyOutDir: true },
            plugins: [plugin({ entry: "/src/entry.server.ts", serverOutDir })]
          })
        )
        await builder.buildApp()
        const page = (file: string) => fs.readFile(path.join(outDir, file), "utf8")

        const home = await page("index.html")
        expect(home).toContain("href=\"/docs/people/1\"")
        expect(home).toMatch(/src="\/docs\/assets\/[^"]+\.js"/)
        expect(await page("people/1.html")).toContain("href=\"/docs\"")

        // The emitted handler gets the browser URL, base included.
        const server = (await import(
          pathToFileURL(path.join(serverOutDir, "index.js")).href
        )) as {
          readonly handler: (request: Request) => Promise<Response>
          readonly dispose: () => Promise<void>
        }
        try {
          const live = await server.handler(
            new Request("http://localhost/docs/people/1")
          )
          expect(live.status).toBe(200)
          const html = await live.text()
          expect(html).toContain("href=\"/docs/people/1\"")
          expect(html).toMatch(/src="\/docs\/assets\/[^"]+\.js"/)
        } finally {
          await server.dispose()
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  // Vitest keeps the code and source maps of modules it inlines, which for these
  // bundles slows later GCs in a reused worker. See `server.deps.external`.
  // Only Node reuses workers, and Deno's `require` can evaluate a module again.
  it.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined).each([
    ["prerender", async () => (await resolveConfig(config(), "build")).cacheDir, "effect-ui-server-", ""],
    ["serverOutDir", async () => fixtureRoot, ".out-", "server"]
  ])("imports %s bundles natively", async (_, getParent, prefix, subdir) => {
    const parent = await getParent()
    await fs.mkdir(parent, { recursive: true })
    const dir = await fs.mkdtemp(path.join(parent, prefix))
    try {
      const file = path.join(dir, subdir, "index.js")
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, "export const probe = {}")
      const imported = await import(pathToFileURL(file).href)
      expect(imported.probe).toBe(createRequire(import.meta.url)(file).probe)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it("rejects watch builds before building either environment", async () => {
    const builder = await createBuilder(config({ build: { watch: {} } }))
    const build = vi
      .spyOn(builder, "build")
      .mockRejectedValue(new Error("unexpected build"))
    await expect(builder.buildApp()).rejects.toThrow(
      /HtmlServerVite.*vite build --watch/
    )
    expect(build).not.toHaveBeenCalled()
  })

  it("fills Vite's CSP nonce placeholder per request in dev and production builds", async () => {
    const placeholder = "__TEST_CSP_NONCE__"
    const entry = "/src/entry.nonce.ts"
    const expectNonce = (page: string, nonce: string) => {
      expect(page.match(/<script\b(?=[^>]*\btype="module")(?=[^>]*\bsrc=")[^>]*>/)?.[0])
        .toContain(`nonce="${nonce}"`)
      expect(page.match(/<link\b(?=[^>]*\brel="stylesheet")[^>]*>/)?.[0]).toContain(`nonce="${nonce}"`)
      expect(page).toContain(`<script type="application/json" id="state" nonce="${nonce}">`)
      expect(page).not.toContain(placeholder)
    }

    const dir = await fs.mkdtemp(path.join(fixtureRoot, ".out-nonce-"))
    const sharedConfig = { html: { cspNonce: placeholder }, cacheDir: path.join(dir, "cache") }
    try {
      const { close, origin } = await serve({ ...sharedConfig, plugins: [plugin({ entry })] })
      try {
        const get = async (nonce: string) => {
          const response = await fetch(origin, { headers: { "x-nonce": nonce } })
          expect(response.status).toBe(200)
          return response.text()
        }
        expectNonce(await get("dev-1"), "dev-1")
        const second = await get("dev-2")
        expectNonce(second, "dev-2")
        expect(second).not.toContain("nonce=\"dev-1\"")
      } finally {
        await close()
      }

      const clientOutDir = path.join(dir, "client")
      const serverOutDir = path.join(dir, "server")
      const builder = await createBuilder(config({
        ...sharedConfig,
        build: { outDir: clientOutDir, emptyOutDir: true },
        plugins: [plugin({ entry, serverOutDir })]
      }))
      await builder.buildApp()

      const built = (await import(pathToFileURL(path.join(serverOutDir, "index.js")).href)) as {
        readonly handler: (request: Request) => Promise<Response>
        readonly dispose: () => Promise<void>
      }
      try {
        const response = await built.handler(new Request("http://localhost/", { headers: { "x-nonce": "prod-1" } }))
        expect(response.status).toBe(200)
        expectNonce(await response.text(), "prod-1")

        const omitted = await built.handler(new Request("http://localhost/"))
        expect(omitted.status).toBe(200)
        const omittedHtml = await omitted.text()
        expect(omittedHtml).toContain("<script type=\"application/json\" id=\"state\">")
        expect(omittedHtml).toContain(placeholder)
      } finally {
        await built.dispose()
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  // Bun's and Deno's `node:http` report a response as handled after the reload starts disposing the old entry.
  it.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
    "disposes a server entry once its requests end, on reload and on close",
    async () => {
      const evaluating = deferred()
      const resume = deferred()
      const finalizedV1 = deferred()
      const responding = deferred()
      const release = deferred()
      const events: Array<string> = []
      let evaluations = 0
      const gates: Gates = {
        evaluate: async () => {
          const version = ++evaluations
          if (version === 1) {
            evaluating.resolve()
            await resume.promise
          }
          return version
        },
        respond: async (version) => {
          if (version === 1) return
          responding.resolve()
          await release.promise
          events.push(`handled v${version}`)
        },
        finalize: async (version) => {
          events.push(`finalizing v${version}`)
          await new Promise(setImmediate)
          events.push(`finalized v${version}`)
          if (version === 1) finalizedV1.resolve()
        }
      }
      ;(globalThis as any)[Symbol.for("test/HtmlServerVite/gates")] = gates
      // Sees the first response close on the server, before the plugin does.
      const firstClosed = deferred()
      const closes: Plugin = {
        name: "closes",
        configureServer: (server) => {
          server.middlewares.use((_, response, next) => {
            response.once("close", () => firstClosed.resolve())
            next()
          })
        }
      }
      const { close, http, origin, server } = await serve({
        plugins: [closes, plugin({ entry: "/src/entry.lifecycle.ts" })]
      })
      try {
        const get = async () => (await fetch(origin)).text()

        // A client that leaves while the entry is still evaluating.
        const leaving = new AbortController()
        const left = fetch(origin, { signal: leaving.signal }).catch(() => {})
        await evaluating.promise
        leaving.abort()
        await left
        await firstClosed.promise
        resume.resolve()
        expect(await get()).toBe("v1")

        const ssr = server.environments.ssr
        const entry = await ssr.moduleGraph.getModuleByUrl(
          "/src/entry.lifecycle.ts"
        )
        await ssr.reloadModule(entry!)

        // A v2 request still running when the server closes. Its handler goes
        // on once the HTTP server has closed.
        const held = fetch(origin).catch(() => {})
        await responding.promise
        await finalizedV1.promise
        once(http, "close").then(() => release.resolve())
        await close()
        events.push("closed")
        await held
        expect(events).toEqual([
          "finalizing v1",
          "finalized v1",
          "handled v2",
          "finalizing v2",
          "finalized v2",
          "closed"
        ])
      } finally {
        // Closing waits for the handlers, which a failure can leave gated.
        resume.resolve()
        release.resolve()
        await close()
      }
    },
    60_000
  )
})
