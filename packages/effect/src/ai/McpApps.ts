/**
 * Serves interactive views from MCP servers with the MCP Apps extension.
 *
 * A view is an HTML document registered as a `ui://` resource with
 * {@link resource}. Annotating a tool with {@link ToolUi} links it to a view,
 * which hosts that support the extension render with the tool's results. Hosts
 * declare their support with the `extensions: { ui: true }` option of
 * `McpClient`, which servers check with {@link isSupported}.
 *
 * @see [MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
 * @stability experimental
 * @since 4.2.2
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import type * as Layer from "../Layer.ts"
import * as Predicate from "../Predicate.ts"
import * as Internal from "./internal/mcpApps.ts"
import type * as McpSchema from "./McpSchema.ts"
import * as McpServer from "./McpServer.ts"

/**
 * Security and rendering metadata of a view, sent as `_meta.ui`.
 *
 * **Details**
 *
 * Hosts block every external origin that `csp` does not list: `connectDomains`
 * for network requests, `resourceDomains` for scripts, styles, images, fonts
 * and media, `frameDomains` for nested frames and `baseUriDomains` for the
 * document's base URI.
 *
 * `permissions` requests browser features, which hosts may refuse.
 * `prefersBorder` asks for a visible border and background, or for none; hosts
 * decide when it is omitted.
 *
 * **Gotchas**
 *
 * Each host defines its own format for `domain`, the dedicated origin of the
 * view.
 *
 * @stability experimental
 * @category models
 * @since 4.2.2
 */
export interface ResourceMeta {
  readonly csp?: {
    readonly connectDomains?: ReadonlyArray<string> | undefined
    readonly resourceDomains?: ReadonlyArray<string> | undefined
    readonly frameDomains?: ReadonlyArray<string> | undefined
    readonly baseUriDomains?: ReadonlyArray<string> | undefined
  } | undefined
  readonly permissions?: {
    readonly camera?: {} | undefined
    readonly microphone?: {} | undefined
    readonly geolocation?: {} | undefined
    readonly clipboardWrite?: {} | undefined
  } | undefined
  readonly domain?: string | undefined
  readonly prefersBorder?: boolean | undefined
}

/**
 * Annotation that links a tool to a view and sets who may call the tool.
 *
 * **Details**
 *
 * `McpServer.registerToolkit` and `McpServer.toolkit` send it as the tool's
 * `_meta.ui`. Its fields take precedence over a `ui` object in `Tool.Meta`.
 *
 * `visibility` defaults to `["model", "app"]`. Hosts hide a tool with
 * `["app"]` from the model, so only views of the same server can call it.
 *
 * **Example** (Linking a tool to a view)
 *
 * ```ts
 * import { Effect, Layer, Schema } from "effect"
 * import { McpApps, McpServer, Tool, Toolkit } from "effect/ai"
 *
 * const Dashboard = McpApps.resource({
 *   uri: "ui://dashboard/view.html",
 *   name: "Dashboard",
 *   meta: { csp: { connectDomains: ["https://api.example.com"] } },
 *   content: Effect.succeed("<!doctype html><title>Dashboard</title>")
 * })
 *
 * const ShowDashboard = Tool.make("show_dashboard", {
 *   success: Schema.Struct({ visits: Schema.Number })
 * }).annotate(McpApps.ToolUi, { resourceUri: "ui://dashboard/view.html" })
 *
 * const DashboardToolkit = Toolkit.make(ShowDashboard)
 *
 * export const DashboardLayer = McpServer.toolkit(DashboardToolkit).pipe(
 *   Layer.provide(DashboardToolkit.toLayer({
 *     show_dashboard: () => Effect.succeed({ visits: 42 })
 *   })),
 *   Layer.merge(Dashboard)
 * )
 * ```
 *
 * @see {@link resource} for registering the view
 * @stability experimental
 * @category annotations
 * @since 4.2.2
 */
export class ToolUi extends Context.Service<ToolUi, {
  readonly resourceUri?: `ui://${string}` | undefined
  readonly visibility?: ReadonlyArray<"model" | "app"> | undefined
}>()("effect/ai/McpApps/ToolUi") {}

/**
 * Creates a layer that registers an HTML view as an MCP resource.
 *
 * **Details**
 *
 * It is `McpServer.resource` with the MIME type of MCP Apps. `meta` is sent as
 * `_meta.ui` with both the listed resource and its content. `content` is a
 * complete HTML5 document, and the services it reads are request-level.
 *
 * @see {@link ToolUi} for linking a tool to the view
 * @stability experimental
 * @category layers
 * @since 4.2.2
 */
export const resource = <E, R>(options: {
  readonly uri: `ui://${string}`
  readonly name: string
  readonly description?: string | undefined
  readonly audience?: ReadonlyArray<"user" | "assistant"> | undefined
  readonly priority?: number | undefined
  readonly meta?: ResourceMeta | undefined
  readonly content: Effect.Effect<string | Uint8Array, E, R>
}): Layer.Layer<never, never, McpServer.ResourceRequirements<R>> => {
  const { content, meta, ...rest } = options
  const shared = {
    uri: options.uri,
    mimeType: Internal.RESOURCE_MIME_TYPE,
    ...(meta === undefined ? undefined : { _meta: { ui: meta } })
  }
  return McpServer.resource({
    ...rest,
    ...shared,
    content: Effect.map(content, (content) => ({
      contents: [typeof content === "string" ? { ...shared, text: content } : { ...shared, blob: content }]
    }))
  })
}

/**
 * Returns whether a client declared that it can render views.
 *
 * **When to use**
 *
 * Use with `McpSchema.EnabledWhen` or in a handler to offer a text-only
 * alternative to clients without MCP Apps support.
 *
 * **Example** (Listing a tool only for clients that render views)
 *
 * ```ts
 * import { McpApps, McpSchema, Tool } from "effect/ai"
 *
 * export const ShowDashboard = Tool.make("show_dashboard")
 *   .annotate(McpApps.ToolUi, { resourceUri: "ui://dashboard/view.html" })
 *   .annotate(McpSchema.EnabledWhen, ({ capabilities }) => McpApps.isSupported(capabilities))
 * ```
 *
 * @stability experimental
 * @category predicates
 * @since 4.2.2
 */
export const isSupported = (capabilities: McpSchema.ClientCapabilities): boolean => {
  const settings = capabilities.extensions?.[Internal.EXTENSION_ID]
  return Predicate.isReadonlyObject(settings) && Array.isArray(settings.mimeTypes) &&
    settings.mimeTypes.includes(Internal.RESOURCE_MIME_TYPE)
}
