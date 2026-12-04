/**
 * A Vite plugin that runs the DevTools server beside `vite dev`, mounts the
 * DevTools inspector overlay automatically, and preserves compatible component
 * state across Vite reloads.
 *
 * **Example** (Adding the plugin)
 *
 * ```ts
 * import { DevToolsVite } from "@effect/ui-devtools/node"
 * import { defineConfig } from "vite"
 *
 * export default defineConfig({
 *   plugins: [DevToolsVite.plugin({ dispatch: true })]
 * })
 * ```
 *
 * No changes to the app's entry module are needed in development. An agent
 * connects to `http://127.0.0.1:4774/mcp` over Streamable HTTP, which in a
 * `.mcp.json` is
 * `{ "mcpServers": { "effect-ui": { "type": "http", "url": "http://127.0.0.1:4774/mcp" } } }`.
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Scope from "effect/Scope"
import type * as Http from "node:http"
import type * as DevTools from "../DevTools.ts"
import type * as Inspector from "../Inspector.ts"
import { metaName } from "../internal/control.ts"
import * as DevToolsServer from "./DevToolsServer.ts"
import * as hotExports from "./internal/hotExports.ts"

/**
 * Options for the DevTools overlay mounted by `plugin`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface OverlayOptions {
  readonly position?: DevTools.Position | undefined
  readonly exclude?: ReadonlyArray<string | Inspector.Exclusion> | undefined
  readonly webMcp?: boolean | DevTools.WebMcpOptions | undefined
}

/**
 * Options for `plugin`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Options extends DevToolsServer.Options {
  /**
   * Updates edited components in place and preserves compatible component
   * Models and query results across Vite full reloads during development.
   * `true` by default; pass `false` to disable.
   */
  readonly hot?: boolean | undefined
  /**
   * Mounts the DevTools inspector overlay automatically in development without
   * needing `DevTools.layer()` in the entry module. `true` by default; pass
   * `false` to disable, or pass `OverlayOptions`.
   */
  readonly overlay?: boolean | OverlayOptions | undefined
  /**
   * Serves a page under `/__workbench/` that shows one `Case` at a time.
   * Off unless set.
   */
  readonly workbench?: WorkbenchOptions | undefined
}

/**
 * Options for the workbench page served by `plugin`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface WorkbenchOptions {
  /**
   * Globs for the modules that export cases, from the project root, such as
   * `"/src/**\/*.cases.ts"`. Every `Case` a module exports is found,
   * whatever the export is called, alone or in the record `Case.make`
   * returns.
   */
  readonly cases: string | ReadonlyArray<string>
  /**
   * Modules the page imports before the cases, from the project root, such
   * as the app's stylesheet.
   */
  readonly setup?: string | ReadonlyArray<string> | undefined
}

/**
 * The parts of a Vite plugin that `plugin` returns, typed without
 * importing `vite`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Plugin {
  readonly name: string
  readonly apply: (
    config: unknown,
    env: { readonly command: string; readonly isPreview?: boolean }
  ) => boolean
  readonly config: (config: ViteConfig) => ViteConfig | undefined
  readonly configResolved: (config: ViteConfig) => void
  readonly resolveId: (id: string) => string | undefined
  readonly load: (id: string) => string | undefined
  readonly transform: (
    this: TransformContext,
    code: string,
    id: string,
    options?: { readonly ssr?: boolean | undefined }
  ) => { readonly code: string; readonly map: null } | undefined
  readonly configureServer: (server: DevServer) => void
  readonly buildStart: () => Promise<void>
  readonly buildEnd: () => Promise<void>
  readonly transformIndexHtml: () => Promise<ReadonlyArray<HtmlTag>>
}

/**
 * The part of Vite's config that `plugin` reads and sets.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ViteConfig {
  readonly base?: string | undefined
  readonly experimental?:
    | { readonly hmrPartialAccept?: boolean | undefined }
    | undefined
}

/**
 * The part of a Vite plugin's `transform` context that `plugin` uses.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TransformContext {
  readonly parse: (code: string) => unknown
}

/**
 * The parts of Vite's dev server that `plugin` uses.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface DevServer {
  readonly config: {
    readonly logger: {
      readonly info: (message: string) => void
      readonly warn: (message: string) => void
    }
  }
  readonly httpServer: {
    readonly once: (event: "close", listener: () => void) => unknown
  } | null
  readonly middlewares: {
    readonly use: (
      handler: (
        req: Http.IncomingMessage,
        res: Http.ServerResponse,
        next: (error?: unknown) => void
      ) => void
    ) => unknown
  }
  readonly transformIndexHtml: (url: string, html: string) => Promise<string>
}

/**
 * A tag `transformIndexHtml` adds to the page.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface HtmlTag {
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly injectTo: "head" | "head-prepend"
}

const hotId = "/@effect-ui/hot"
const resolvedHotId = "\0effect-ui-hot"
const devToolsId = "/@effect-ui/devtools"
const resolvedDevToolsId = "\0effect-ui-devtools"
const workbenchId = "/@effect-ui/workbench"
const resolvedWorkbenchId = "\0effect-ui-workbench"
const workbenchPath = /^\/__workbench(?:[/?]|$)/

const workbenchPage = [
  "<!doctype html>",
  "<html>",
  "<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Workbench</title></head>",
  `<body><div id="root"></div><script type="module" src="${workbenchId}"></script></body>`,
  "</html>",
  ""
].join("\n")

const workbenchClient = (options: WorkbenchOptions): string =>
  [
    ...[options.setup ?? []].flat().map((setup) => `import ${JSON.stringify(setup)};`),
    "import { DevTools } from \"@effect/ui-devtools\";",
    `DevTools.workbench(import.meta.glob(${JSON.stringify(options.cases)}));`,
    ""
  ].join("\n")

const hotClient = [
  "if (import.meta.hot) {",
  "  const key = Symbol.for(\"effect/ui/hot\");",
  "  import.meta.hot.on(\"vite:beforeFullReload\", () => {",
  "    globalThis[key]?.();",
  "  });",
  "}",
  ""
].join("\n")

// The path under `base`, which ends in `/`, keeping that `/`.
const underBase = (base: string, path: string): string | undefined =>
  path.startsWith(base) ? path.slice(base.length - 1) : undefined

// On a workbench page, `?bare` keeps everything but the overlay's iframe.
const bare = (base: string): string =>
  `!(location.pathname.startsWith(${JSON.stringify(base)}) && ${workbenchPath}.test(location.pathname.slice(${
    base.length - 1
  })) && new URLSearchParams(location.search).has("bare"))`

const devToolsClient = (
  options: OverlayOptions & {
    readonly fields: ReadonlyArray<string> | undefined
  },
  workbench: string | undefined
): string =>
  [
    "import { DevTools } from \"@effect/ui-devtools\";",
    workbench !== undefined
      ? `DevTools.attach({ ...${JSON.stringify(options)}, panel: ${bare(workbench)} });`
      : `DevTools.attach(${JSON.stringify(options)});`,
    ""
  ].join("\n")

const scriptRE = /\.[cm]?[jt]sx?$/

const programOf = (
  context: TransformContext,
  code: string,
  id: string
): unknown => {
  if (
    id.startsWith("\0") || id.includes("/node_modules/") ||
    id.includes("?") || !scriptRE.test(id) ||
    code.includes("import.meta.hot")
  ) return undefined
  try {
    return context.parse(code)
  } catch {
    return undefined
  }
}

const reasonOf = (error: unknown): string =>
  Predicate.hasProperty(error, "cause") && error.cause instanceof Error
    ? error.cause.message
    : String(error)

const registryKey = Symbol.for("effect/ui/devtools/vite")

interface Listener {
  readonly port: number
  readonly run: (scope: Scope.Closeable) => Promise<boolean>
  scope: Scope.Closeable | undefined
  starting: Promise<boolean> | undefined
  closing: Promise<void> | undefined
  bound: boolean
  closed: boolean
}

interface PortSlot {
  active: Listener | undefined
  readonly pending: Array<Listener>
}

const portRegistry = (): Map<number, PortSlot> => {
  const global = globalThis as Record<PropertyKey, unknown>
  let map = global[registryKey] as Map<number, PortSlot> | undefined
  if (map === undefined) {
    map = new Map()
    global[registryKey] = map
  }
  return map
}

const environmentOf = (
  context: unknown
): { readonly name?: unknown } | undefined =>
  Predicate.hasProperty(context, "environment") &&
    typeof context.environment === "object" &&
    context.environment !== null
    ? context.environment as { readonly name?: unknown }
    : undefined

const closeScope = (listener: Listener): Promise<void> => {
  const scope = listener.scope
  if (scope === undefined) return Promise.resolve()
  listener.scope = undefined
  listener.bound = false
  return Effect.runPromise(Scope.close(scope, Exit.void))
}

const startNow = (
  listener: Listener,
  slot: PortSlot | undefined
): Promise<boolean> => {
  const scope = Scope.makeUnsafe()
  listener.scope = scope
  const promise = listener.run(scope).then(async (ok) => {
    if (ok && !listener.closed) {
      listener.bound = true
      return true
    }
    await closeScope(listener)
    return false
  }).finally(() => {
    if (listener.starting === promise) listener.starting = undefined
    if (
      !listener.bound && !listener.closed &&
      slot !== undefined && slot.active === listener
    ) {
      slot.active = undefined
      if (slot.pending.length === 0) portRegistry().delete(listener.port)
    }
  })
  listener.starting = promise
  return promise
}

const promote = async (slot: PortSlot, port: number): Promise<void> => {
  while (slot.active === undefined) {
    const next = slot.pending.shift()
    if (next === undefined) {
      portRegistry().delete(port)
      return
    }
    if (next.closed) continue
    slot.active = next
    await startNow(next, slot)
    if (next.bound || next.closed) return
  }
}

const acquireListener = async (listener: Listener): Promise<void> => {
  if (listener.port === 0) {
    await startNow(listener, undefined)
    return
  }
  const registry = portRegistry()
  let slot = registry.get(listener.port)
  if (slot === undefined) {
    slot = { active: undefined, pending: [] }
    registry.set(listener.port, slot)
  }
  if (slot.active === undefined) {
    slot.active = listener
    await startNow(listener, slot)
    if (!listener.bound && !listener.closed && slot.pending.length > 0) {
      await promote(slot, listener.port)
    }
    return
  }
  slot.pending.push(listener)
}

const releaseListener = (listener: Listener): Promise<void> => {
  if (listener.closing !== undefined) return listener.closing
  listener.closed = true
  listener.closing = (async () => {
    const slot = listener.port === 0
      ? undefined
      : portRegistry().get(listener.port)
    if (slot !== undefined) {
      const index = slot.pending.indexOf(listener)
      if (index !== -1) slot.pending.splice(index, 1)
    }
    if (listener.starting !== undefined) {
      await listener.starting
    }
    await closeScope(listener)
    if (slot !== undefined) {
      if (slot.active === listener) {
        slot.active = undefined
        await promote(slot, listener.port)
      } else if (slot.active === undefined && slot.pending.length === 0) {
        portRegistry().delete(listener.port)
      }
    }
  })()
  return listener.closing
}

/**
 * Starts the DevTools server when `vite dev` starts or restarts, stops it
 * with the dev server, mounts the DevTools overlay by default, and turns on hot state
 * preservation across Vite reloads.
 *
 * **Details**
 *
 * The plugin applies to `vite dev` only, not to builds, previews or Vitest.
 * It adds a `<meta>` tag with the server's URL, `size` and `fields` to each
 * HTML page Vite serves, and `DevTools` reads it so the page sends its frames
 * there, takes the server's requests and shows the same fields. If the port
 * is taken, the plugin warns and omits the tag. Vite continues without the
 * DevTools server, avoiding an automatic connection to another project's server.
 *
 * Unless `overlay: false` is passed, the plugin injects a small client module
 * that attaches the DevTools inspector overlay automatically for roots mounted
 * with `BrowserHost.mount` or `HtmlHydrate.hydrate`. If the app also provides
 * `DevTools.layer()` explicitly, that layer takes over so only one overlay
 * mounts.
 *
 * Unless `hot: false` is passed, the plugin also injects a small client
 * module that listens for Vite's `vite:beforeFullReload` event so mounted
 * `effect/ui` roots save each instance's encoded Model and query results to
 * `sessionStorage` and adopt them after the reload. Instances whose saved
 * state no longer decodes restart from `init` with a console warning.
 *
 * It also turns on Vite's `experimental.hmrPartialAccept`, unless the config
 * sets it to `false`, and adds HMR handlers for detected component exports.
 * Compatible edits redraw mounted instances without remounting, preserving
 * their Models and running subscriptions. Other edits use the reload above,
 * including edits whose new Schemas reject the current Model or props, edits
 * that replace a child, and components with queries, shared state, parts,
 * slots or a Layer.
 * Importers that use non-component exports can also trigger a reload.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const plugin = (options?: Options): Plugin => {
  const port = options?.port ?? DevToolsServer.defaultPort
  const url = DevToolsServer.url(options)
  const size = Math.max(1, options?.size ?? 1_000)
  const fields = options?.fields
  const hot = options?.hot !== false
  const overlay = options?.overlay !== false
  const overlayOptions: OverlayOptions = typeof options?.overlay === "object"
    ? options.overlay
    : {}
  const workbench = options?.workbench
  let base = "/"
  let logger: DevServer["config"]["logger"] | undefined
  let partial = false
  const byEnvironment = new Map<object, Listener>()
  const fallback: Array<Listener> = []
  return {
    name: "effect-ui-devtools",
    apply: (_, env) =>
      env.command === "serve" && env.isPreview !== true &&
      !("VITEST" in process.env),
    config: (config) =>
      hot && config.experimental?.hmrPartialAccept === undefined
        ? { experimental: { hmrPartialAccept: true } }
        : undefined,
    configResolved: (config) => {
      partial = hot && config.experimental?.hmrPartialAccept === true
      base = config.base ?? "/"
    },
    resolveId: (id) =>
      hot && id === hotId
        ? resolvedHotId
        : overlay && id === devToolsId
        ? resolvedDevToolsId
        : workbench !== undefined && id === workbenchId
        ? resolvedWorkbenchId
        : undefined,
    load: (id) =>
      id === resolvedHotId
        ? hotClient
        : id === resolvedDevToolsId && overlay
        ? devToolsClient(
          { ...overlayOptions, fields },
          workbench === undefined ? undefined : base
        )
        : id === resolvedWorkbenchId && workbench !== undefined
        ? workbenchClient(workbench)
        : undefined,
    transform(code, id, options) {
      if (!partial || options?.ssr === true) return undefined
      const program = programOf(this, code, id)
      if (program === undefined) return undefined
      const found = hotExports.find(program as never)
      if (found.length === 0) return undefined
      return { code: code + hotExports.footer(found), map: null }
    },
    configureServer: (server) => {
      // Registered here, not in a returned hook, so it runs before the app's
      // catch-all, such as HtmlServerVite's.
      if (workbench !== undefined) {
        server.middlewares.use((req, res, next) => {
          // This middleware runs before Vite strips the base path.
          const url = underBase(base, req.url ?? "/")
          if (
            req.method !== "GET" || url === undefined ||
            !workbenchPath.test(url)
          ) return next()
          server.transformIndexHtml(url, workbenchPage).then((html) => {
            res.statusCode = 200
            res.setHeader("Content-Type", "text/html")
            res.end(html)
          }, next)
        })
      }
      logger = server.config.logger
    },
    // One listener per Vite server (client environment only when
    // `perEnvironmentStartEndDuringDev` is on). In middleware mode, Vite runs
    // the replacement server's `buildStart` before closing the old one, so the
    // replacement queues on the port and starts as soon as the old `buildEnd`
    // releases it.
    buildStart(this: unknown) {
      const env = environmentOf(this)
      if (env !== undefined) {
        if (env.name !== "client") return Promise.resolve()
        const existing = byEnvironment.get(env)
        if (existing !== undefined) {
          return existing.starting?.then(() => {}) ?? Promise.resolve()
        }
      }
      const log = logger
      const listener: Listener = {
        port,
        run: (scope) =>
          Layer.buildWithScope(DevToolsServer.layer(options), scope).pipe(
            Effect.andThen(Effect.sync(() => {
              if (!listener.closed) {
                log?.info("Effect UI DevTools: " + url)
                log?.info("Effect UI DevTools MCP server: " + url + "/mcp")
              }
              return true
            })),
            Effect.catchCause((cause) =>
              Effect.sync(() => {
                if (!listener.closed) {
                  log?.warn(
                    "Effect UI DevTools could not start on " + url + ": " +
                      reasonOf(Cause.squash(cause)) +
                      ". Give DevToolsVite.plugin another port."
                  )
                }
                return false
              })
            ),
            Effect.runPromise
          ),
        scope: undefined,
        starting: undefined,
        closing: undefined,
        bound: false,
        closed: false
      }
      if (env !== undefined) byEnvironment.set(env, listener)
      else fallback.push(listener)
      return acquireListener(listener)
    },
    buildEnd(this: unknown) {
      const env = environmentOf(this)
      if (env !== undefined && env.name !== "client") return Promise.resolve()
      const listener = env !== undefined
        ? byEnvironment.get(env)
        : fallback.shift()
      if (listener === undefined) return Promise.resolve()
      if (env !== undefined) byEnvironment.delete(env)
      return releaseListener(listener)
    },
    transformIndexHtml: async () => {
      const tags: Array<HtmlTag> = []
      let active = false
      for (const listener of [...byEnvironment.values(), ...fallback]) {
        if (
          listener.bound ||
          (listener.starting !== undefined && await listener.starting)
        ) {
          active = true
          break
        }
      }
      if (active) {
        tags.push({
          tag: "meta",
          attrs: {
            name: metaName,
            content: JSON.stringify({ url, size, fields })
          },
          injectTo: "head"
        })
      }
      if (overlay) {
        tags.push({
          tag: "script",
          // Vite prefixes the page's own URLs with `base`, not a plugin's tags.
          attrs: { type: "module", src: base.slice(0, -1) + devToolsId },
          injectTo: "head-prepend"
        })
      }
      if (hot) {
        tags.push({
          tag: "script",
          attrs: { type: "module", src: base.slice(0, -1) + hotId },
          injectTo: "head"
        })
      }
      return tags
    }
  }
}
