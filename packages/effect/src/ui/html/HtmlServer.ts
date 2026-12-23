/**
 * Server rendering for `effect/ui`: renders a component tree to HTML that
 * `HtmlHydrate.hydrate` hydrates.
 *
 * `renderToHtml` builds provided Layers and fetches query data once per key
 * in a per-request cache. Rendering waits until nothing is in flight or the
 * `budget` is spent, then serialises once. No Command runs on the server.
 * Only query-watch Subscriptions run; other Subscriptions and `onMount`
 * work wait for the client.
 *
 * The result holds the body markup, the `state` the client adopts, with the
 * query entries that settled, the root's Model (for the response status),
 * and the document head as escaped strings. The page puts them together;
 * `serializeState` makes the state safe to embed in a `<script>`.
 *
 * Set the budget to what your page's data needs, or 0 for no waiting. A
 * budget miss renders the loading Model, with its title, and the client
 * fetches what missed it. `renderToStream` sends those results in the same
 * response instead, as they settle.
 *
 * **Example** (Rendering a page)
 *
 * ```ts
 * import { Html, HtmlHead, HtmlServer } from "effect/ui/html"
 * import { Effect, Schema } from "effect"
 * import { Head } from "effect/ui"
 *
 * const App = Html.component({
 *   name: "App",
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   head: () => [Head.title("Home"), HtmlHead.lang("en")],
 *   view: (h) => h.h1("Home")
 * })
 *
 * const page = Effect.gen(function*() {
 *   const { bodyAttributes, head, html, htmlAttributes, state } = yield* HtmlServer.renderToHtml(App, {})
 *   return `<!doctype html>
 * <html ${htmlAttributes}>
 *   <head><meta charset="utf-8">${head}</head>
 *   <body ${bodyAttributes}>
 *     <div id="app">${html}</div>
 *     <script type="application/json" id="state">${HtmlServer.serializeState(state)}</script>
 *   </body>
 * </html>`
 * })
 * ```
 *
 * On the client, hydrate the same component with the same props and the
 * parsed state: `HtmlHydrate.hydrate(App, {}, container, state)`, or
 * `HtmlHydrate.hydrateEffect` to wait for `root.adopted`.
 *
 * A routed app served through `HttpRouter` uses `layerHttp` from
 * `effect/ui/html/HtmlServerHttp` instead: it resolves each request's URL,
 * answers 404s and redirects, and renders the page with
 * `Router.props(routes)` as the props.
 *
 * @stability experimental
 * @since 4.2.0
 */
import type * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Queue from "../../Queue.ts"
import type * as Scope from "../../Scope.ts"
import * as Stream from "../../Stream.ts"
import type * as Component from "../Component.ts"
import { rootPath } from "../internal/paths.ts"
import * as runtime from "../internal/runtime.ts"
import type * as Renderer from "../Renderer.ts"
import type * as View from "../View.ts"
import type * as BrowserHost from "./BrowserHost.ts"
import * as Html from "./Html.ts"
import * as markers from "./internal/markers.ts"
import { noopHost } from "./internal/noopHost.ts"
import * as server from "./internal/server.ts"

/**
 * What `renderToHtml` returns.
 *
 * **Details**
 *
 * `html` is the body markup for the app's container. `state` maps each
 * instance's path to its Schema-encoded Model, plus `~deferred`, the
 * settled query entries under `~query`, the reports each provider of shared
 * state collected under `~reported`, `~static` for a
 * static render, `~key` when rendered with `key`, and the root's props under
 * `~props` with `includeProps`;
 * pass it to `HtmlHydrate.hydrate`. `model` is the root's Model
 * after the server run, for app code that sets the status (a 404 for a
 * missing record), or `undefined` if the root failed. `failures` lists reported
 * failures, including the root's (see `Renderer.ServerFailure`). `head` holds the
 * `<title>`, meta, link, style and JSON-LD tags, and `htmlAttributes` and
 * `bodyAttributes` the attributes for `<html ${htmlAttributes}>` and
 * `<body ${bodyAttributes}>`. All of them are escaped. `nonce` is the
 * unescaped CSP nonce on the head's `<style>` tags, which `document` reuses.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Rendered<out Model> {
  readonly html: string
  readonly state: Renderer.State
  readonly model: Model | undefined
  readonly failures: ReadonlyArray<Renderer.ServerFailure>
  readonly head: string
  readonly htmlAttributes: string
  readonly bodyAttributes: string
  readonly nonce?: string | undefined
}

/**
 * What `renderToStream` returns: the page at the budget, as `renderToHtml`
 * would render it, and the query results that follow it.
 *
 * **Details**
 *
 * `late` emits one escaped `<script type="application/json">` for each query
 * that settles after the page, and ends when none is left or at the deadline.
 * It is empty when nothing was in flight, and then the state has no
 * `~pending`. Run it once.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Streamed<out Model> extends Rendered<Model> {
  readonly late: Stream.Stream<string>
}

/**
 * Whether `renderToHtml` marks the rendered state as static (`~static`) when
 * `options.static` is omitted. Defaults to `false`. `HtmlServerVite` sets it
 * to `true` for prerenders, whose query entries hydrate stale.
 *
 * @stability experimental
 * @category references
 * @since 4.2.0
 */
export const Static: Context.Reference<boolean> = Context.Reference<boolean>(
  "effect/ui/html/HtmlServer/Static",
  { defaultValue: () => false }
)

/**
 * The CSP nonce `renderToHtml` puts on the head's `<style>` tags and on
 * `Rendered.nonce`, for `document`, when `options.nonce` is omitted.
 * Defaults to `undefined`, for no nonce.
 *
 * **When to use**
 *
 * Use with `HtmlServerHttp.layerHttp` to provide a nonce per request from
 * the middleware that sets the `Content-Security-Policy` header.
 *
 * @stability experimental
 * @category references
 * @since 4.2.0
 */
export const Nonce: Context.Reference<string | undefined> = Context.Reference<string | undefined>(
  "effect/ui/html/HtmlServer/Nonce",
  { defaultValue: () => undefined }
)

/**
 * Renders a component tree to HTML, with the state the client adopts.
 *
 * **When to use**
 *
 * Use when the render needs services that belong to the request, such as
 * the current user, or when the server doesn't use `HttpRouter`. Provide
 * those services to the returned Effect per request.
 *
 * **Details**
 *
 * It needs the tree's requirements, as `BrowserHost.mount` does, and runs
 * in its own Scope. The root must render HTML or be host-neutral. Give a
 * `MessageLog` Layer to log the server run; its entries stay on the server.
 *
 * `budget` (default 500 ms) is one deadline for the whole render. It limits
 * waiting on provided Layers and fetches, not the render. A Layer that misses
 * it, or that `Component.provide(..., { server: false })` keeps off the
 * server, renders its feature children's `fallback`, and the client builds
 * that instance fresh. A fetch that misses it isn't shipped, and the client
 * fetches it after hydration, as it does a `server: false` query. A child
 * view defect is listed in `failures`, renders the child's `fallback`, and
 * causes the client to rebuild the child.
 *
 * `props` may be an Effect, such as `Router.props(AppRoute)` under
 * `Router.static`, run once before `init`. Its requirements are added to the
 * render's. The client resolves its own props the same way, from its Router.
 *
 * `static: true` is for HTML built at deploy or held in a CDN, where the
 * data's age is unknown. The client then hydrates every entry stale: it is
 * invalidated at hydration, and refetched once, unless its query's
 * `staleTime` is `"Infinity"`. There is no fetch-free window. A page
 * prerendered without search params, such as `/search`, may be served for
 * `/search?q=x`, and a 404 prerendered at `/404` for any unknown path:
 * `Router.subscription` then delivers the Router's route without reporting
 * `RouteMismatch`. When `options.static` is omitted, it reads `Static`.
 * The default is `false`, for per-request HTML whose entries hydrate fresh.
 *
 * `options.nonce` sets the CSP nonce on head `<style>` tags and on the
 * result's `nonce`, for `document`. When omitted or `undefined`, it falls
 * back to `Nonce`; `""` suppresses the nonce.
 *
 * Use distinct `key` options when rendering the same root component more than
 * once in one document. Each key sets the root's path to `/<name>[<key>]`
 * and is saved in `state` for `HtmlHydrate.hydrate` to reuse automatically.
 *
 * The root's props are omitted by default. Set `includeProps: true` to encode
 * them with its props Schema and read them with `HtmlHydrate.decodeProps`
 * on the client. If the Schema contains `Schema.Redacted` or encoding fails,
 * props are omitted with a warning once per component. Skip this option when
 * the client can reconstruct the props, for example with `Router.props`.
 *
 * **Gotchas**
 *
 * Read data is public: `state` includes every settled entry, including typed
 * Failures and entries no view renders, the props of each instance whose
 * component has `onPropsChange`, and with `includeProps` the root's props.
 * The server ignores `restore`, even `restore: false`. Hold a secret prop in
 * `Schema.Redacted` to keep it off the page.
 *
 * Route status is the app's: resolve the URL with `AppRoute.resolve` first,
 * answer a `notFound` route with a 404, a `redirected` one with a
 * permanent redirect, and one with `invalid` search keys with a temporary
 * one, even when it's also `redirected`. `HtmlServerHttp.layerHttp` does
 * this for an app served through `HttpRouter`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const renderToHtml = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & BrowserHost.HtmlRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options?: {
    readonly budget?: Duration.Input | undefined
    readonly key?: string | undefined
    readonly static?: boolean | undefined
    readonly includeProps?: boolean | undefined
    readonly nonce?: string | undefined
  }
): Effect.Effect<Rendered<Model>, never, Exclude<R | RP, Html.Host>> =>
  Effect.contextWith((context: Context.Context<never>) => {
    const writer = server.makeWriter()
    // `Renderer.prerender`, with the writer as the tree's sink.
    return runtime.prerender(component as any, props, prerenderOptions(context, writer, options)).pipe(
      Effect.provideService(Html.Host, noopHost),
      Effect.map((rendered) => written(context, writer, rendered, options))
    )
  }) as any

type RenderOptions = Parameters<typeof renderToHtml>[2]

const prerenderOptions = (
  context: Context.Context<never>,
  sink: ReturnType<typeof server.makeWriter>,
  options: RenderOptions
) => ({
  budget: options?.budget ?? "500 millis",
  elements: [Html.name],
  key: options?.key,
  static: options?.static ?? Context.get(context, Static),
  includeProps: options?.includeProps,
  sink
})

const written = (
  context: Context.Context<never>,
  writer: ReturnType<typeof server.makeWriter>,
  rendered: Renderer.Prerendered<any>,
  options: RenderOptions
): Rendered<any> => {
  const head = server.htmlHead(rendered.head)
  const nonce = (options?.nonce ?? Context.get(context, Nonce)) || undefined
  return {
    // Written here, once the tree no longer changes.
    html: writer.html(),
    state: rendered.state,
    model: rendered.model,
    failures: rendered.failures,
    head: server.headTags(head, nonce),
    htmlAttributes: server.attributes(server.htmlOwned(head)),
    bodyAttributes: server.attributes(server.bodyOwned(head)),
    nonce
  }
}

/**
 * Renders a component tree like `renderToHtml`, and keeps the fetches that
 * miss the budget running, to send their results in the same response.
 *
 * **When to use**
 *
 * Use when a page has a slow query that shouldn't hold back the rest, and
 * would otherwise start again in the browser. `HtmlServerHttp.layerHttp` does
 * this with its `deadline` option.
 *
 * **Details**
 *
 * The page is what `renderToHtml` gives at `budget`: the same HTML, head,
 * `model` and `failures`. The options are `renderToHtml`'s too, except that
 * `budget: 0` renders at once and still fetches. Send the document with
 * `streamDocument`, which appends `late`.
 *
 * `deadline` counts from the start of the render. What hasn't settled by then
 * is left to the client, which fetches it once the page has loaded. The client
 * waits no longer than `deadline` itself, in case the connection was cut.
 *
 * `HtmlHydrate.hydrate` reads the results on its own. It doesn't fetch a query
 * the server is still fetching: the view keeps its loading state, and changes
 * when the result arrives, through the same `update` as after a fetch. A query
 * invalidated before that is fetched, and its late result ignored.
 *
 * The render lives in the caller's `Scope`, which a request's handler has.
 * Closing it interrupts the fetches still running, as when the client
 * disconnects.
 *
 * Nothing is late in a `static` render, and `deadline` does nothing there.
 * Stream queries, `server: false` queries and queries with a
 * `Schema.Redacted` are never sent late: the client fetches them.
 *
 * **Gotchas**
 *
 * The browser runs a deferred script, as every `<script type="module">` is by
 * default, only once the response has ended. Make the client's entry `async`
 * and put it after the state, or the page is inert until the last result.
 * `document` does this for a template's module scripts.
 *
 * `Effect.provide(layer)` around the render closes the Layer when the page is
 * ready, before its late fetches end, and the client then fetches them. Build
 * a request's Layers in its Scope instead, with `Layer.build` and
 * `Effect.provideContext`.
 *
 * The tree is rendered once: a query whose args depend on a late result is
 * fetched by the client. A late failure can't change the response's status.
 *
 * A proxy that buffers responses, as nginx does by default, holds back the
 * page until the last result.
 *
 * **Example** (Streaming from a handler)
 *
 * ```ts
 * import { Html, HtmlServer } from "effect/ui/html"
 * import { Effect, Schema, Stream } from "effect"
 * import { HttpServerResponse } from "effect/http"
 *
 * const App = Html.component({
 *   name: "App",
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) => h.h1("Home")
 * })
 *
 * declare const template: string
 *
 * const handler = Effect.gen(function*() {
 *   const page = yield* HtmlServer.renderToStream(App, {}, {
 *     budget: "100 millis",
 *     deadline: "5 seconds"
 *   })
 *   return HttpServerResponse.stream(
 *     HtmlServer.streamDocument(HtmlServer.document(template, page), page.late).pipe(Stream.encodeText),
 *     { contentType: "text/html" }
 *   )
 * })
 * ```
 *
 * @see {@link renderToHtml} for a page sent whole
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const renderToStream = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RP = never
>(
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & BrowserHost.HtmlRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options: {
    readonly deadline: Duration.Input
    readonly budget?: Duration.Input | undefined
    readonly key?: string | undefined
    readonly static?: boolean | undefined
    readonly includeProps?: boolean | undefined
    readonly nonce?: string | undefined
  }
): Effect.Effect<Streamed<Model>, never, Exclude<R | RP, Html.Host> | Scope.Scope> =>
  Effect.gen(function*() {
    const context = yield* Effect.context<never>()
    const writer = server.makeWriter()
    const settings = prerenderOptions(context, writer, options)
    const open = `<script type="application/json" ${markers.late}="${
      server.escapeAttribute(rootPath(component as any, options.key))
    }">`
    const queue = yield* Queue.unbounded<string, Cause.Done>()
    const deadline = Duration.fromInputUnsafe(options.deadline)
    let expired = settings.static
    let settled = 0
    let pending: number | undefined
    const end = () => {
      if (expired || settled === pending) Queue.endUnsafe(queue)
    }
    if (!expired) {
      yield* Effect.forkScoped(Effect.andThen(
        Effect.sleep(deadline),
        Effect.sync(() => {
          expired = true
          end()
        })
      ))
    }
    const rendered = yield* runtime.prerenderLate(component as any, props, {
      ...settings,
      late: {
        deadline,
        open: () => !expired,
        settled: (query, tuple) => {
          settled++
          Queue.offerUnsafe(queue, `${open}${json([query, tuple])}</script>`)
          end()
        }
      }
    })
    pending = rendered.state["~pending"]?.queries.length ?? 0
    end()
    return { ...written(context, writer, rendered, options), late: Stream.fromQueue(queue) }
  }).pipe(Effect.provideService(Html.Host, noopHost)) as any

/**
 * A finished document as a stream, with `late` put before its last `</body>`,
 * or at its end when it has none.
 *
 * **When to use**
 *
 * Use to send a `renderToStream` page: `streamDocument(document(template,
 * page), page.late)`.
 *
 * **Example** (Appending late results)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { HtmlServer } from "effect/ui/html"
 *
 * const late = Stream.make("<script>1</script>", "<script>2</script>")
 * const page = HtmlServer.streamDocument("<body><h1>Home</h1></body>", late)
 * const parts = await Effect.runPromise(Stream.runCollect(page))
 * parts // => ["<body><h1>Home</h1>", "<script>1</script>", "<script>2</script>", "</body>"]
 * ```
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const streamDocument = <E, R>(
  document: string,
  late: Stream.Stream<string, E, R>
): Stream.Stream<string, E, R> => {
  const at = document.lastIndexOf("</body>")
  return at === -1
    ? Stream.concat(Stream.succeed(document), late)
    : Stream.succeed(document.slice(0, at)).pipe(
      Stream.concat(late),
      Stream.concat(Stream.succeed(document.slice(at)))
    )
}

/**
 * The state as JSON that is safe inside `<script type="application/json">`:
 * `<` and the line separators are escaped, so the script can't end early.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const serializeState = (state: Renderer.State): string => json(state)

const json = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[<\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  )

/**
 * Content Security Policy (CSP) options for {@link document}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface DocumentOptions {
  /** Overrides `rendered.nonce`. `""` suppresses the nonce. */
  readonly nonce?: string | undefined

  /** Unique token for nonce attributes in the static template. Use quoted attribute values. */
  readonly noncePlaceholder?: string | undefined
}

/**
 * Fills an HTML template with a rendered page.
 *
 * **When to use**
 *
 * Use with an `index.html` that holds the page's static markup and asset
 * tags. `HtmlServerVite.plugin` does this with the app's own `index.html`.
 *
 * **Details**
 *
 * It adds `htmlAttributes` and `bodyAttributes` right after the `<html>`
 * and `<body>` tag names, puts `head` before `</head>`, replaces the
 * `<!--app-html-->` marker with `html`, and adds the state as
 * `<script type="application/json" id="state">` before `</body>`.
 *
 * On a page from `renderToStream` with results still to come, it also moves
 * the template's `<script type="module">` tags after the state and makes them
 * `async`, so the page hydrates while the response is open.
 *
 * The CSP nonce, `options.nonce` or else `rendered.nonce`, is escaped and
 * added to the state script, and replaces any non-empty
 * `options.noncePlaceholder` in the static template. Rendered markup,
 * attributes and state are not substituted. With `HtmlServer.Nonce`
 * provided per request, `renderToHtml` sets `rendered.nonce`.
 *
 * **Gotchas**
 *
 * It throws if the template has no `<!--app-html-->`, `</head>` or
 * `</body>`. Leave attributes the app sets through its head, such as
 * `lang`, out of the template, or the tag gets them twice.
 *
 * `async` scripts run in the order they load. If a module script must run
 * before another one, import it from that one instead. A Vite build already
 * bundles a page's module scripts into one.
 *
 * **Example** (Filling a template)
 *
 * ```ts import.meta.vitest
 * import { HtmlServer } from "effect/ui/html"
 *
 * const template =
 *   "<html><head></head><body><div id=\"app\"><!--app-html--></div></body></html>"
 *
 * const page = HtmlServer.document(template, {
 *   html: "<h1>Home</h1>",
 *   state: {},
 *   model: undefined,
 *   failures: [],
 *   head: "<title>Home</title>",
 *   htmlAttributes: "lang=\"en\"",
 *   bodyAttributes: ""
 * })
 * page // => '<html lang="en"><head><title>Home</title></head><body><div id="app"><h1>Home</h1></div><script type="application/json" id="state">{}</script></body></html>'
 * ```
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const document = (
  template: string,
  rendered: Rendered<unknown>,
  options?: DocumentOptions
): string => {
  const rawNonce = options?.nonce ?? rendered.nonce
  const nonce = rawNonce && server.escapeAttribute(rawNonce).replaceAll("'", "&#39;")
  const placeholder = options?.noncePlaceholder
  let html = nonce && placeholder ? template.replaceAll(placeholder, () => nonce) : template
  if (!html.includes(appMarker)) {
    throw new Error(`The document template has no ${appMarker} marker`)
  }
  html = withAttributes(html, /<html(?=[\s/>])/i, rendered.htmlAttributes)
  html = withAttributes(html, /<body(?=[\s/>])/i, rendered.bodyAttributes)
  html = insertBefore(html, "</head>", rendered.head)
  const nonceAttribute = nonce ? ` nonce="${nonce}"` : ""
  let entries = ""
  if (rendered.state["~pending"] !== undefined) {
    // A comment matches first, so a script in one stays where it is.
    html = html.replace(scripts, (tag, attributes: string | undefined) => {
      if (attributes === undefined || !moduleType.test(attributes)) return tag
      entries += asyncAttribute.test(attributes) ? tag : tag.replace(/^<script/i, "$& async")
      return ""
    })
  }
  html = insertBefore(
    html,
    "</body>",
    `<script type="application/json" id="state"${nonceAttribute}>${serializeState(rendered.state)}</script>${entries}`
  )
  // Last, so no search above runs over the app's markup.
  return html.replace(appMarker, () => rendered.html)
}

const appMarker = "<!--app-html-->"

const scripts = /<!--[\s\S]*?-->|<script(?=[\s>])((?:[^>"']|"[^"]*"|'[^']*')*)>[\s\S]*?<\/script\s*>/gi
const moduleType = /\stype\s*=\s*(["']?)module\1(?=[\s/]|$)/i
const asyncAttribute = /\sasync(?=[\s=/]|$)/i

const withAttributes = (html: string, open: RegExp, attributes: string) =>
  attributes === ""
    ? html
    : html.replace(open, (tag) => `${tag} ${attributes}`)

const insertBefore = (html: string, tag: string, content: string) => {
  const index = html.indexOf(tag)
  if (index === -1) {
    throw new Error(`The document template has no ${tag}`)
  }
  return html.slice(0, index) + content + html.slice(index)
}
