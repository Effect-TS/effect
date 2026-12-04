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

interface LifecycleTarget {
  listen: (...args: ReadonlyArray<unknown>) => unknown
  close: () => Promise<void>
}

interface Listener {
  readonly start: () => Promise<void>
  readonly stop: () => Promise<void>
  readonly isBound: () => Promise<boolean>
}

const attachedListeners = new WeakMap<LifecycleTarget, Listener>()

const environmentOf = (
  context: unknown
): { readonly name?: unknown } | undefined =>
  Predicate.hasProperty(context, "environment") &&
    typeof context.environment === "object" &&
    context.environment !== null
    ? context.environment as { readonly name?: unknown }
    : undefined

const isLifecycleTarget = (value: unknown): value is LifecycleTarget =>
  typeof value === "object" && value !== null &&
  Predicate.hasProperty(value, "listen") && typeof value.listen === "function" &&
  Predicate.hasProperty(value, "close") && typeof value.close === "function"

const lifecycleTargetOf = (
  server: unknown
): { readonly target: LifecycleTarget; readonly awaitOnRestart: boolean } | undefined => {
  if (
    Predicate.hasProperty(server, "environments") &&
    Predicate.hasProperty(server.environments, "client") &&
    isLifecycleTarget(server.environments.client)
  ) {
    return { target: server.environments.client, awaitOnRestart: false }
  }
  if (Predicate.hasProperty(server, "hot") && isLifecycleTarget(server.hot)) {
    return { target: server.hot, awaitOnRestart: true }
  }
  if (Predicate.hasProperty(server, "ws") && isLifecycleTarget(server.ws)) {
    return { target: server.ws, awaitOnRestart: true }
  }
  return undefined
}

const makeListener = (
  options: Options | undefined,
  url: string,
  logger: DevServer["config"]["logger"] | undefined
): Listener => {
  let scope: Scope.Closeable | undefined
  let starting: Promise<boolean> | undefined
  let closing: Promise<void> | undefined
  let started = false
  let bound = false
  let closed = false

  const closeScope = (): Promise<void> => {
    const current = scope
    if (current === undefined) return Promise.resolve()
    scope = undefined
    bound = false
    return Effect.runPromise(Scope.close(current, Exit.void))
  }

  return {
    start: () => {
      if (closed || started) return starting?.then(() => {}) ?? Promise.resolve()
      started = true
      const next = Scope.makeUnsafe()
      scope = next
      const promise = Layer.buildWithScope(DevToolsServer.layer(options), next).pipe(
        Effect.andThen(Effect.sync(() => {
          if (!closed) {
            logger?.info("Effect UI DevTools: " + url)
            logger?.info("Effect UI DevTools MCP server: " + url + "/mcp")
          }
          return true
        })),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (!closed) {
              logger?.warn(
                "Effect UI DevTools could not start on " + url + ": " +
                  reasonOf(Cause.squash(cause)) +
                  ". Give DevToolsVite.plugin another port."
              )
            }
            return false
          })
        ),
        Effect.runPromise
      ).then(async (ok) => {
        if (ok && !closed) {
          bound = true
          return true
        }
        await closeScope()
        return false
      }).finally(() => {
        if (starting === promise) starting = undefined
      })
      starting = promise
      return promise.then(() => {})
    },
    stop: () => {
      if (closing !== undefined) return closing
      closed = true
      closing = (async () => {
        if (starting !== undefined) await starting
        await closeScope()
      })()
      return closing
    },
    isBound: () =>
      bound
        ? Promise.resolve(true)
        : starting !== undefined
        ? starting
        : Promise.resolve(false)
  }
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
  const listeners = new Set<Listener>()
  const byTarget = new WeakMap<object, Listener>()
  const fallback: Array<Listener> = []
  let latestTargetListener: Listener | undefined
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
      // Vite calls `environments.client.listen` (Vite 6+) or `hot.listen` /
      // `ws.listen` (Vite 5) after the previous server's `close` completes in
      // both HTTP and middleware mode, keeping ownership scoped to this server.
      const lifecycle = lifecycleTargetOf(server)
      if (lifecycle !== undefined) {
        const { target, awaitOnRestart } = lifecycle
        if (!byTarget.has(target)) {
          const listener = makeListener(options, url, server.config.logger)
          byTarget.set(target, listener)
          attachedListeners.set(target, listener)
          latestTargetListener = listener
          const listen = target.listen.bind(target)
          const close = target.close.bind(target)
          if (awaitOnRestart) {
            target.listen = (...args) => {
              const result = listen(...args)
              listeners.add(listener)
              void listener.start()
              return result
            }
            if (
              Predicate.hasProperty(server, "restart") &&
              typeof server.restart === "function"
            ) {
              const devServer = server as {
                restart: (...args: ReadonlyArray<unknown>) => Promise<void>
              }
              const restart = devServer.restart.bind(devServer)
              devServer.restart = async (...args) => {
                await restart(...args)
                const current = lifecycleTargetOf(server)?.target
                if (current !== undefined) {
                  await attachedListeners.get(current)?.isBound()
                }
              }
            }
          } else {
            target.listen = async (...args) => {
              listeners.add(listener)
              await Promise.all([listen(...args), listener.start()])
            }
          }
          target.close = async () => {
            listeners.delete(listener)
            const [result] = await Promise.allSettled([close(), listener.stop()])
            if (result.status === "rejected") throw result.reason
          }
        }
      }
    },
    // Fallback for test doubles without Vite's lifecycle targets; in Vite 5
    // this also awaits an already-started `hot.listen()` bind on initial start.
    buildStart(this: unknown) {
      const env = environmentOf(this)
      if (env !== undefined) {
        if (env.name !== "client" || byTarget.has(env)) return Promise.resolve()
        const listener = makeListener(options, url, logger)
        listeners.add(listener)
        byTarget.set(env, listener)
        return listener.start()
      }
      if (latestTargetListener !== undefined) {
        return latestTargetListener.isBound().then(() => {})
      }
      const listener = makeListener(options, url, logger)
      listeners.add(listener)
      fallback.push(listener)
      return listener.start()
    },
    buildEnd(this: unknown) {
      const env = environmentOf(this)
      if (env !== undefined) {
        if (env.name !== "client") return Promise.resolve()
        const listener = byTarget.get(env)
        if (listener === undefined) return Promise.resolve()
        listeners.delete(listener)
        return listener.stop()
      }
      if (latestTargetListener !== undefined) return Promise.resolve()
      const listener = fallback.shift()
      if (listener === undefined) return Promise.resolve()
      listeners.delete(listener)
      return listener.stop()
    },
    transformIndexHtml: async (...args: ReadonlyArray<unknown>) => {
      const ctx = args[1]
      const target = Predicate.hasProperty(ctx, "server")
        ? lifecycleTargetOf(ctx.server)?.target
        : undefined
      const scoped = target !== undefined ? byTarget.get(target) : undefined
      let active = false
      if (scoped !== undefined) {
        active = await scoped.isBound()
      } else {
        for (const listener of listeners) {
          if (await listener.isBound()) {
            active = true
            break
          }
        }
      }
      const tags: Array<HtmlTag> = []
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
