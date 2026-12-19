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
 * fetches what missed it.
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
import * as Context from "../../Context.ts"
import type * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Scope from "../../Scope.ts"
import * as Stream from "../../Stream.ts"
import type * as Component from "../Component.ts"
import * as runtime from "../internal/runtime.ts"
import type * as Renderer from "../Renderer.ts"
import type * as View from "../View.ts"
import type * as BrowserHost from "./BrowserHost.ts"
import * as Html from "./Html.ts"
import { streamed as channel } from "./internal/markers.ts"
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
 * What `renderToStream` returns: a `Rendered` page, and the state of each
 * query that settles after it.
 *
 * **Details**
 *
 * `state` lists the queries in flight at the `budget` under `~pending`.
 * `streamed` emits a `~query` state for each as it settles, and ends when none
 * is left or after `tailBudget`. One that doesn't settle in time, or dies,
 * isn't emitted, and the client fetches it.
 *
 * @stability experimental
 * @category models
 * @since 4.3.0
 */
export interface Streamed<out Model> extends Rendered<Model> {
  readonly streamed: Stream.Stream<Renderer.State>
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
): Effect.Effect<Rendered<Model>, never, Exclude<R | RP, Html.Host>> => render(component, props, options)

/**
 * Renders a component tree to HTML like `renderToHtml`, and keeps the queries
 * that miss `budget` running, to stream their results after the page.
 *
 * **When to use**
 *
 * Use when a page has a slow query that shouldn't hold the whole page back,
 * nor be fetched again by the client after hydration. Send the result with
 * `documentStream`. To tie the queries to the response, make a Scope with
 * `Scope.make`, provide it with `Scope.provide`, and close it in
 * `Stream.ensuring` on the response body.
 *
 * **Details**
 *
 * It renders, waits and serialises exactly as `renderToHtml` does, with the
 * same options. A query still in flight at the `budget` is listed in
 * `state` under `~pending` instead of being interrupted, and keeps running
 * in the caller's Scope. Once `streamed` has run for `tailBudget` (default
 * 10 seconds), it ends and interrupts the queries still in flight.
 * Interrupting `streamed` stops the delivery, and closing the Scope interrupts
 * the queries. With a `tailBudget` of 0 it renders as `renderToHtml` does.
 *
 * **Gotchas**
 *
 * The server's markup is rendered at the `budget`: a pending query renders
 * as loading there, and the client renders its value once it arrives.
 *
 * @stability experimental
 * @category constructors
 * @since 4.3.0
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
  options?: {
    readonly budget?: Duration.Input | undefined
    readonly tailBudget?: Duration.Input | undefined
    readonly key?: string | undefined
    readonly static?: boolean | undefined
    readonly includeProps?: boolean | undefined
    readonly nonce?: string | undefined
  }
): Effect.Effect<Streamed<Model>, never, Exclude<R | RP, Html.Host> | Scope.Scope> =>
  render(component, props, { ...options, tailBudget: options?.tailBudget ?? "10 seconds" })

const render = (
  component: any,
  props: unknown,
  options: {
    readonly budget?: Duration.Input | undefined
    readonly tailBudget?: Duration.Input | undefined
    readonly key?: string | undefined
    readonly static?: boolean | undefined
    readonly includeProps?: boolean | undefined
    readonly nonce?: string | undefined
  } | undefined
): Effect.Effect<any, never, any> =>
  Effect.contextWith((context: Context.Context<Scope.Scope>) => {
    const writer = server.makeWriter()
    // `Renderer.prerender`, with the writer as the tree's sink.
    return runtime.prerender(component, props, {
      budget: options?.budget ?? "500 millis",
      tailBudget: options?.tailBudget,
      scope: options?.tailBudget === undefined ? undefined : Context.get(context, Scope.Scope),
      elements: [Html.name],
      key: options?.key,
      static: options?.static ?? Context.get(context, Static),
      includeProps: options?.includeProps,
      sink: writer
    }).pipe(
      Effect.provideService(Html.Host, noopHost),
      Effect.map((rendered) => {
        const head = server.htmlHead(rendered.head)
        const nonce = (options?.nonce ?? Context.get(context, Nonce)) || undefined
        return {
          // Written here, after the render's Scope has closed.
          html: writer.html(),
          state: rendered.state,
          model: rendered.model,
          failures: rendered.failures,
          head: server.headTags(head, nonce),
          htmlAttributes: server.attributes(server.htmlOwned(head)),
          bodyAttributes: server.attributes(server.bodyOwned(head)),
          nonce,
          ...(options?.tailBudget === undefined ? undefined : { streamed: rendered.streamed })
        }
      })
    )
  })

/**
 * The state as JSON that is safe inside `<script type="application/json">`:
 * `<` and the line separators are escaped, so the script can't end early.
 *
 * @stability experimental
 * @category utils
 * @since 4.2.0
 */
export const serializeState = (state: Renderer.State): string =>
  JSON.stringify(state).replace(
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
  const [page, end] = fill(template, rendered, options, false)
  return page + end
}

/**
 * Fills an HTML template with a streamed page: the page at once, then a
 * script per query that settles after it, then the end of the document.
 *
 * **When to use**
 *
 * Use as the response body for `renderToStream`'s result, in place of
 * `document`. `HtmlServerVite.plugin`'s `virtual:effect/ui/document` exports
 * it with the app's own `index.html`.
 *
 * **Details**
 *
 * The page is `document`'s up to `</body>`, with the same options. When
 * queries are pending, its module scripts move after the state script and
 * load `async`, so the client hydrates before the document ends. Each settled
 * query's state follows as a `<script>` with the CSP nonce. Then `</body>`
 * and the rest of the template.
 *
 * **Gotchas**
 *
 * It throws as `document` does. The client reads the scripts of one streamed
 * render per document.
 *
 * @stability experimental
 * @category utils
 * @since 4.3.0
 */
export const documentStream = (
  template: string,
  rendered: Streamed<unknown>,
  options?: DocumentOptions
): Stream.Stream<string> => {
  const [page, end, nonceAttribute] = fill(template, rendered, options, rendered.state["~pending"] !== undefined)
  return Stream.make(page).pipe(
    Stream.concat(Stream.map(
      rendered.streamed,
      (state) => `<script${nonceAttribute}>(self.${channel}??=[]).push(${serializeState(state)})</script>`
    )),
    Stream.concat(Stream.make(end))
  )
}

/** With `asyncModules`, module scripts move after the state and load `async`. */
const fill = (
  template: string,
  rendered: Rendered<unknown>,
  options: DocumentOptions | undefined,
  asyncModules: boolean
): readonly [page: string, end: string, nonceAttribute: string] => {
  const rawNonce = options?.nonce ?? rendered.nonce
  const nonce = rawNonce && server.escapeAttribute(rawNonce).replaceAll("'", "&#39;")
  const placeholder = options?.noncePlaceholder
  let html = nonce && placeholder ? template.replaceAll(placeholder, () => nonce) : template
  if (!html.includes(appMarker)) {
    throw new Error(`The document template has no ${appMarker} marker`)
  }
  const modules: Array<string> = []
  if (asyncModules) {
    html = html.replace(moduleScript, (tag) => {
      modules.push(/\basync\b/i.test(tag) ? tag : "<script async" + tag.slice(7))
      return ""
    })
  }
  html = withAttributes(html, /<html(?=[\s/>])/i, rendered.htmlAttributes)
  html = withAttributes(html, /<body(?=[\s/>])/i, rendered.bodyAttributes)
  html = insertBefore(html, "</head>", rendered.head)
  const bodyEnd = html.indexOf("</body>")
  if (bodyEnd === -1) {
    throw new Error("The document template has no </body>")
  }
  const nonceAttribute = nonce ? ` nonce="${nonce}"` : ""
  const page = html.slice(0, bodyEnd) +
    `<script type="application/json" id="state"${nonceAttribute}>${serializeState(rendered.state)}</script>` +
    modules.join("")
  // Last, so no search above runs over the app's markup.
  return [page.replace(appMarker, () => rendered.html), html.slice(bodyEnd), nonceAttribute]
}

const appMarker = "<!--app-html-->"

const moduleScript = /<script\b(?=[^>]*\btype=["']?module\b)[^>]*><\/script>/gi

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
