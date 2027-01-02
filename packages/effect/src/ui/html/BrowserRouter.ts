/**
 * The browser's Router: `window.history` behind the `effect/ui` Router
 * contract, plus link interception, scroll, route-change announcements and
 * focus.
 *
 * **Details**
 *
 * Provide `layer` (or `layerHash`, for static hosting) next to the host. The
 * root holds the route: mounting it with `Router.props` gives its props the
 * initial one, and `Router.subscription` delivers each change as a message.
 *
 * Links are plain anchors with a printed route. A click is intercepted only
 * when the routes parse its href and it has no modifier key, `target` or
 * `download`. The browser handles other clicks. The router intercepts a
 * form submission only if it is not already cancelled, uses GET, targets
 * the same window and has a URL the routes parse. It leaves other
 * submissions alone; the host still cancels handled and `dialog` forms.
 * Add `rel="external"` to an anchor or GET form for a full page load even
 * when the routes parse its URL. These anchors also skip route intent.
 * Following a link or form to the current route sends a
 * message without scrolling to the top, announcing or moving focus. A `#hash`
 * link still scrolls to its target, even when it's the current hash, and a
 * bare `#` stays in the URL and scrolls to the top. Both work the same in a
 * root mounted inside a shadow root, open or closed.
 *
 * With a route mask, GET forms with a missing or empty action submit to the
 * displayed URL. Give a list's form an explicit `action` to submit back to the
 * list. Relative links and actions resolve against the displayed URL unless
 * `<base href>` sets a different base. Fragment links within the displayed
 * page keep the mask. A link to the mounted route's own URL adds an entry
 * without the mask, so Back shows it again.
 *
 * Set `data-scroll="false"` on a link, GET form or enclosing element to
 * preserve the scroll position, even for a hash link. The closest explicit
 * `"true"` or `"false"` wins. This leaves focus and announcements unchanged.
 *
 * Once a navigation settles, the router scrolls, announces the page in a
 * polite live region and moves focus. Settlement waits for the receiving
 * root to flush, Layer builds begun since navigation and state decoding to
 * finish, and all `Router.unsettled` holds to release. A push goes to the top
 * or to its `#hash` element, and back and forward restore the saved position,
 * also from another document or after a reload, unless the reader interacts
 * first. Positions are kept in `sessionStorage`, under a key the router adds
 * to each entry's `history.state`. If the page is too short to reach a saved
 * position, as while late query results, images or web fonts load, it is
 * restored again as the page grows, until the reader, the page or a
 * navigation moves on.
 * Focus goes to the page's `[autofocus]` element, else to the
 * `#hash` element of a push. Otherwise it is reset to the top of the document
 * when it is still on the followed link, such as one in a persistent nav, and
 * stays where the page moved it while rendering.
 * An initial `#hash` element that renders after load is scrolled to and
 * focused once it appears, unless the reader interacts or navigates first or
 * a saved position is restored.
 * A quiet navigation (see `Router.Settled`), such as `Router.patchSearch`,
 * stays on the page: nothing is announced and focus stays. Back and forward
 * restore each entry's saved position even when both URLs are identical.
 * A `patchSearch` given `{ scroll: true }` scrolls to the top.
 *
 * Push entries through the Router so it can save the position you leave.
 * To position the page yourself, navigate with `{ scroll: false }` first,
 * then scroll.
 * Calling `history.pushState` directly fires no event to notify the Router.
 *
 * A `popstate` with `hasUAVisualTransition: true` suppresses a second view
 * transition for the browser-animated traversal.
 *
 * While a `Router.blocked` block is held, `BrowserRouter` requests a browser
 * warning before the page unloads unless `warnOnUnload` is `false`. See
 * `Router.blocked` for the warning's limits. While a block with a mapper is
 * held, it also stops and reports HTTP(S) links and GET forms marked
 * `rel="external"` or whose URLs the routes cannot parse, including other sites.
 *
 * **Example** (A two-page app)
 *
 * ```ts import.meta.vitest
 * import { BrowserHost, BrowserRouter, Html } from "effect/ui/html"
 * import { Effect, Layer, Schema } from "effect"
 * import { Route, Router, UiSchema } from "effect/ui"
 * import { TestHost } from "effect/ui/testing"
 *
 * const AppRoute = Route.union({
 *   Home: Route.make("/"),
 *   Person: Route.make("/people/:id", { params: { id: Schema.Number } }),
 *   NotFound: Route.make("/*")
 * })
 * type AppRoute = typeof AppRoute.Type
 *
 * const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } })
 *
 * const App = Html.component({
 *   name: "App",
 *   props: Schema.Struct({ route: AppRoute }),
 *   model: AppRoute,
 *   message: Message
 * }).make({
 *   init: ($) => $.props.route,
 *   update: (_, message) => message.route,
 *   subscriptions: ({ model }) => [Router.subscription(AppRoute, model, (route) => Message.ChangedRoute({ route }))],
 *   view: (h, route) =>
 *     h.div(
 *       h.a.attr("href", AppRoute.Person.href({ params: { id: 1 } })).children("Ada"),
 *       h.h1(route._tag)
 *     )
 * })
 *
 * // Router.props reads the initial `{ route }` from the browser Router's URL.
 * const main = (container: Element) =>
 *   BrowserHost.mount(App, Router.props(AppRoute), container).pipe(
 *     Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
 *     Layer.launch
 *   )
 *
 * // Exercise the same component without a browser.
 * await Effect.runPromise(Effect.gen(function*() {
 *   const root = yield* TestHost.mount(App, Router.props(AppRoute))
 *   yield* TestHost.settle
 *   root.model()?._tag // => "Person"
 * }).pipe(
 *   Effect.provide(Router.memory({ routes: AppRoute, url: AppRoute.Person.href({ params: { id: 1 } }) })),
 *   Effect.scoped,
 *   Effect.provide(TestHost.layer())
 * ))
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "../../Context.ts"
import type * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import type * as Fiber from "../../Fiber.ts"
import * as Layer from "../../Layer.ts"
import * as Option from "../../Option.ts"
import * as Predicate from "../../Predicate.ts"
import * as base from "../internal/base.ts"
import { readState } from "../internal/history.ts"
import * as services from "../internal/services.ts"
import { decodeComponent } from "../internal/url.ts"
import type * as Route from "../Route.ts"
import * as Router from "../Router.ts"
import * as submit from "./internal/submit.ts"

/**
 * The least time between two same-page replaces. WebKit throws after 100
 * history calls in 10 seconds, and Chromium and Firefox allow 200 (Chromium
 * drops the rest, Firefox throws). 200 ms is at most 50 replaces in 10
 * seconds, half of WebKit's budget, leaving the rest for pushes and back and
 * forward.
 */
const replaceInterval = "200 millis"

/** Where an entry's scroll key is kept in `history.state`, and its saved positions in `sessionStorage`. */
const scrollKey = "effect/ui/scroll"

/** The most positions kept in `sessionStorage`: Chromium keeps at most 50 entries per tab. */
const savedLimit = 50

interface Position {
  readonly x: number
  readonly y: number
}

const keyOf = (state: unknown): string | undefined =>
  Predicate.hasProperty(state, scrollKey) && Predicate.isString(state[scrollKey]) ? state[scrollKey] : undefined

const withKey = (state: unknown, key: string): unknown => ({ ...(state as object), [scrollKey]: key })

const newKey = () => Math.random().toString(36).slice(2)

/**
 * Options for `layer` and `layerHash`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Options {
  readonly routes: Route.AnyUnion
  /**
   * The routes' base path, set when the Layer is built and restored when
   * its Scope closes. Pass a string such as Vite's `import.meta.env.BASE_URL`,
   * or a function that selects the first URL path segment as the base,
   * as with an i18n prefix like `/en`.
   */
  readonly base?: string | ((segment: string) => boolean) | undefined
  /**
   * How long a link must stay hovered or focused before the router reports
   * intent to `Router.prefetch`. Defaults to 50 ms. Set to `"Infinity"` to
   * disable hover and focus intent. Touch always reports intent immediately.
   */
  readonly intentDelay?: Duration.Input | undefined
  /** Scroll to the top, a `#hash` or the saved position after a navigation or reload. Defaults to `true`. */
  readonly scroll?: boolean | undefined
  /** Announce each navigation in a live region. Defaults to `true`. */
  readonly announce?: boolean | undefined
  /** Move focus after each navigation. Defaults to `true`. */
  readonly focus?: boolean | undefined
  /** Save each entry's state when leaving it and restore it on back, forward and reload. Defaults to `true`. */
  readonly restore?: boolean | undefined
  /**
   * Request a browser warning before the page unloads while a `Router.blocked` block is held.
   * Defaults to `true`. Turn it off in shells such as Electron, where a
   * cancelled `beforeunload` refuses to close the window without asking.
   */
  readonly warnOnUnload?: boolean | undefined
  /** The window to run in. Defaults to the global `window`. */
  readonly window?: Window | undefined
}

/**
 * The browser Router, with routes in the URL's path.
 *
 * **Details**
 *
 * There's one per document: building a second fails as a defect, and the
 * claim is released when the Layer's Scope closes.
 *
 * Reports link intent to `Router.prefetch` declarations through `intent`
 * after `intentDelay` (50 ms by default) of hover or focus on the Effect
 * `Clock`, or immediately on touch. Only links a click would follow count.
 *
 * Replaces that stay on the page, such as a `Router.patchSearch` per
 * keystroke, are written to `window.history` at most once per 200 ms on the
 * Effect `Clock`, to stay under the browsers' rate limits. The route changes
 * at once; the address bar gets the latest URL at the end of the interval, or
 * before a navigation, a link click, a form submission or `pagehide`.
 * Adding, changing or clearing a route mask updates the address bar immediately.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (options: Options): Layer.Layer<Router.Services> => make(options, false)

/**
 * The browser Router for static hosting, with routes in the URL's fragment,
 * as `/#/people/1`.
 *
 * **Details**
 *
 * Parsing and printing work as with `layer`, with the base `"#"`. As the
 * fragment holds the route, there are no in-page `#hash` links. To hydrate a
 * prerendered shell, set `routes.setBase("#")` before rendering on the server
 * with `Router.static` at `"#/"`. Hydration adopts that shell, then delivers
 * the browser route without reporting an initial `RouteMismatch`. Client-only
 * hash roots are still checked.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layerHash = (
  options: Omit<Options, "base">
): Layer.Layer<Router.Services> => make(options, true)

const claimed = new WeakSet<Document>()
const externalRel = /(^|[\t\n\f\r ])external([\t\n\f\r ]|$)/i
const isExternal = (element: Element) => externalRel.test(submit.attribute(element, "rel") ?? "")

const make = (
  options: Options,
  inFragment: boolean
): Layer.Layer<Router.Services> =>
  Layer.effectContext(Effect.gen(function*() {
    const window = options.window ?? globalThis.window
    const document = window.document
    if (claimed.has(document)) {
      return yield* Effect.die(
        new Error("BrowserRouter: this document already has a Router")
      )
    }
    claimed.add(document)
    yield* Effect.addFinalizer(() => Effect.sync(() => claimed.delete(document)))

    const { routes } = options
    const intentDelay = options.intentDelay ?? "50 millis"
    const scroll = options.scroll !== false
    const announce = options.announce !== false
    const focus = options.focus !== false
    const location = window.location
    const history = window.history
    const view = window as Window & typeof globalThis

    const segment = location.pathname.split("/")[1] ?? ""
    yield* base.scoped(
      routes,
      inFragment
        ? "#"
        : typeof options.base === "function"
        ? segment !== "" && options.base(segment) ? `/${segment}` : ""
        : options.base ?? ""
    )

    /** `url.hash`, but `"#"` for a bare `#`, which `hash` reports as `""`. */
    const hashOf = (url: URL | Location) => url.hash || (url.href.endsWith("#") ? "#" : "")
    /** `url.search`, but `"?"` for a bare `?`, which `search` reports as `""`. */
    const searchOf = (url: URL) => url.search || (/^[^#]*\?/.test(url.href) ? "?" : "")
    const currentUrl = () =>
      inFragment
        ? (location.hash === "" ? "#/" : location.hash)
        : location.pathname + location.search + hashOf(location)

    // --- scroll ------------------------------------------------------------
    // Each entry has a key in its `history.state`. Positions are saved under it, and in
    // `sessionStorage` on `pagehide`, so they outlive the document. They can't be kept in
    // `history.state` itself: back and forward have already left the entry, and Chromium drops a
    // `replaceState` made on `pagehide` across a reload.
    /** The positions in `sessionStorage`, oldest first, or none when it is blocked. */
    const readSaved = (): Map<string, Position> => {
      try {
        const saved = JSON.parse(window.sessionStorage.getItem(scrollKey) ?? "[]") as Array<
          readonly [string, number, number]
        >
        return new Map(saved.map(([key, x, y]) => [key, { x, y }]))
      } catch {
        return new Map()
      }
    }
    /** The positions this document saved. */
    const positions = new Map<string, Position>()
    /** The positions in `sessionStorage` when this document loaded. */
    const stored = scroll ? readSaved() : new Map<string, Position>()
    const savedPosition = (key = keyOf(history.state)): Position | undefined =>
      key === undefined ? undefined : positions.get(key) ?? stored.get(key)
    /** A push can change the current key before a pending Back or Forward restores its entry. */
    let pendingPop: { key: string | undefined; position: Position | undefined } | undefined
    /** The current entry's key, which `history.state` no longer holds once back or forward has left it. */
    let activeKey: string | undefined
    /** Tracks the current entry's key, giving one to an entry written without, as by an earlier version. */
    const track = () => {
      activeKey = keyOf(history.state)
      if (activeKey !== undefined) return
      activeKey = newKey()
      history.replaceState(withKey(history.state, activeKey), "")
    }
    // The Router's start-up replace keeps the key.
    if (scroll) track()
    /** The position a reloaded entry goes back to once it settles, unless the reader interacts first. */
    let reloaded = savedPosition()
    const reloading = new view.AbortController()
    const dropReloaded = () => {
      reloaded = undefined
      reloading.abort()
    }
    /** The position a page too short to reach it still goes back to, unless it scrolled elsewhere. */
    let awaited = (): Position | undefined => undefined
    const save = () => {
      if (activeKey === undefined || activeKey === pendingPop?.key) return
      positions.delete(activeKey)
      // A position not restored yet is still the entry's.
      positions.set(activeKey, reloaded ?? awaited() ?? { x: window.scrollX, y: window.scrollY })
      if (positions.size > savedLimit) positions.delete(positions.keys().next().value!)
    }
    const persist = () => {
      save()
      const all = readSaved()
      for (const [key, position] of positions) {
        all.delete(key)
        all.set(key, position)
      }
      try {
        window.sessionStorage.setItem(
          scrollKey,
          JSON.stringify([...all].slice(-savedLimit).map(([key, { x, y }]) => [key, x, y]))
        )
      } catch {
        // Blocked or full storage keeps the positions in memory only.
      }
    }
    const target = (hash: string): HTMLElement | null => {
      if (hash.length <= 1) return null
      // A malformed escape, as in `#%`, is matched as written.
      const id = decodeComponent(hash.slice(1)) ?? hash.slice(1)
      return document.getElementById(id) ??
        document.getElementsByName(id)[0] as HTMLElement | undefined ?? null
    }
    const scrollTo = (hash: string) => {
      const element = target(hash)
      if (element !== null) element.scrollIntoView()
      else window.scrollTo(0, 0)
    }
    /** Stops a scroll waiting for the page: a late initial `#hash` target, or a restore the page is too short for. */
    let stopPending = () => {}
    /** Stops a restore the page is too short for, which leaving its entry makes obsolete. */
    let stopRestoring = () => {}
    /** Calls `stop` on the reader's first input, until `signal` aborts. */
    const stopOnInput = (stop: () => void, signal: AbortSignal) => {
      for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
        window.addEventListener(type, stop, { capture: true, passive: true, signal })
      }
    }
    /** Whether `value` lies between `a` and `b`, give or take a pixel. */
    const between = (value: number, a: number, b: number) => value >= Math.min(a, b) - 1 && value <= Math.max(a, b) + 1
    /**
     * Scrolls to a saved position. A page too short to reach it is scrolled there again as it
     * grows, until the reader, the page or a navigation moves on.
     */
    const restoreScroll = (saved: Position = { x: 0, y: 0 }) => {
      const { x, y } = saved
      let fromX = 0
      let fromY = 0
      const reached = () => between(window.scrollX, x, x) && between(window.scrollY, y, y)
      const reach = () => {
        window.scrollTo(x, y)
        fromX = window.scrollX
        fromY = window.scrollY
        return reached()
      }
      if (reach()) return
      const expected = router.location()
      const listening = new view.AbortController()
      const { signal } = listening
      const stop = () => {
        listening.abort()
        resize.disconnect()
        mutation.disconnect()
      }
      // Anything else that scrolls outside the clamped and saved positions moved on, even if it comes back.
      const inRange = () => between(window.scrollX, fromX, x) && between(window.scrollY, fromY, y)
      const retry = () => {
        // A scroll whose event is still queued counts too.
        if (!signal.aborted && (router.location() !== expected || !inRange() || reach())) stop()
      }
      const resize = new view.ResizeObserver(retry)
      resize.observe(document.documentElement)
      resize.observe(document.body)
      // A layout with a fixed height overflows without resizing either.
      const mutation = new view.MutationObserver(retry)
      mutation.observe(document.documentElement, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true
      })
      // Images, stylesheets, animations and fonts grow such a layout after any mutation. `load` doesn't bubble.
      for (const type of ["load", "transitionend", "animationend"]) {
        document.addEventListener(type, retry, { capture: true, signal })
      }
      const fonts = document.fonts as FontFaceSet | undefined
      fonts?.ready.then(retry, () => {})
      awaited = () => signal.aborted || !inRange() ? undefined : saved
      stopPending = stopRestoring = stop
      stopOnInput(stop, signal)
      // A smooth scroll only gets there later. The range shrinks as it does, so going back leaves it.
      const closer = (value: number, from: number, to: number) =>
        Math.abs(to - value) < Math.abs(to - from) ? value : from
      window.addEventListener("scroll", () => {
        if (reached() || !inRange()) return stop()
        fromX = closer(window.scrollX, fromX, x)
        fromY = closer(window.scrollY, fromY, y)
      }, { passive: true, signal })
    }
    if (scroll) {
      if ("scrollRestoration" in history) {
        const previous = history.scrollRestoration
        history.scrollRestoration = "manual"
        yield* Effect.addFinalizer(() => Effect.sync(() => (history.scrollRestoration = previous)))
      }
      if (reloaded !== undefined) stopOnInput(dropReloaded, reloading.signal)
      yield* Effect.addFinalizer(() => Effect.sync(() => reloading.abort()))
    }

    // --- announcements -----------------------------------------------------
    let region: HTMLElement | undefined
    if (announce) {
      const live = document.createElement("div")
      live.setAttribute("aria-live", "polite")
      live.setAttribute("aria-atomic", "true")
      live.setAttribute(
        "style",
        "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0"
      )
      document.body.appendChild(live)
      region = live
      yield* Effect.addFinalizer(() => Effect.sync(() => live.remove()))
    }
    /** Runs `f` on the next frame, and returns a function that cancels it. */
    const nextFrame = (f: () => void): () => void => {
      if (typeof window.requestAnimationFrame === "function") {
        const id = window.requestAnimationFrame(f)
        return () => window.cancelAnimationFrame(id)
      }
      const id = setTimeout(f, 0)
      return () => clearTimeout(id)
    }
    let cancelAnnouncement: (() => void) | undefined
    yield* Effect.addFinalizer(() => Effect.sync(() => cancelAnnouncement?.()))

    // --- focus -------------------------------------------------------------
    const focusOn = (element: HTMLElement) => element.focus({ preventScroll: true })
    const focusTarget = (element: HTMLElement) => {
      if (element.tabIndex < 0 && !element.hasAttribute("tabindex")) {
        element.setAttribute("tabindex", "-1")
      }
      focusOn(element)
    }
    let followed: { readonly link: Element; readonly seq: number } | undefined
    const resetFocus = (link: Element | undefined) => {
      const body = document.body
      // The document reports a shadow host, not the focused link inside it.
      if (
        document.activeElement !== null && document.activeElement !== body &&
        (link === undefined ||
          (link.getRootNode() as Document | ShadowRoot).activeElement !== link)
      ) return
      const tabindex = body.getAttribute("tabindex")
      body.setAttribute("tabindex", "-1")
      focusOn(body)
      if (tabindex === null) body.removeAttribute("tabindex")
      else body.setAttribute("tabindex", tabindex)
    }

    const onSettled = (settled: Router.Settled) => {
      const { action, hash } = settled.location
      const destination = settled.scrollLocation ?? settled.location
      const popped = destination.action === "pop" ? pendingPop : undefined
      pendingPop = undefined
      // A hash link can take over scrolling before Back or Forward settles.
      const shouldScroll = scroll && settled.scroll && (destination.action !== "pop" || popped !== undefined)
      const restored = reloaded
      dropReloaded()
      // Keep waiting for a late initial hash target until a navigation settles.
      if (action !== "initial") stopPending()
      if (!settled.scroll && restored !== undefined) restoreScroll(restored)
      if (settled.quiet) {
        if (shouldScroll) restoreScroll(popped?.position)
        return
      }
      const container = settled.container as Element
      // Decided in the announcing flush, applied after scroll.
      const autofocus = focus
        ? container.querySelector<HTMLElement>("[autofocus]")
        : null
      const hashTarget = focus && action === "push" && !inFragment
        ? target(hash)
        : null
      if (shouldScroll) {
        if (popped !== undefined) restoreScroll(popped.position)
        else scrollTo(inFragment ? "" : destination.hash)
      }
      if (focus) {
        if (autofocus !== null) focusOn(autofocus)
        else if (hashTarget !== null) focusTarget(hashTarget)
        else {
          resetFocus(
            followed?.seq === settled.location.seq ? followed.link : undefined
          )
        }
      }
      followed = undefined
      if (region !== undefined) {
        const live = region
        const text = (settled.title ?? "").trim() ||
          (container.querySelector("h1")?.textContent ?? "").trim() ||
          new URL(settled.location.url, location.href).pathname
        const seq = settled.location.seq
        live.textContent = ""
        cancelAnnouncement?.()
        cancelAnnouncement = nextFrame(() => {
          cancelAnnouncement = undefined
          // A navigation that started before the frame makes this one obsolete.
          if (router.location().seq === seq) live.textContent = text
        })
      }
    }

    // --- history -----------------------------------------------------------
    /** The path of a URL the Router writes: up to its search, or its `#hash` outside the fragment. */
    const pathOf = (url: string) => /^#?[^?#]*/.exec(url)![0]
    let popping = false
    // A push gets a new scroll key. A replace keeps the entry's, unless it shows another page there.
    const browserHistory: Router.History = {
      current: () => ({ url: currentUrl(), state: history.state }),
      push: (url, state) => {
        if (!scroll) return history.pushState(state, "", url)
        const key = newKey()
        history.pushState(withKey(state, key), "", url)
        activeKey = key
      },
      replace: (url, state) => {
        if (!scroll) return history.replaceState(state, "", url)
        const previous = readState(history.state)?.mask
        const next = readState(state)?.mask
        // Discard the background page's scroll position when loading the displayed page.
        const reset = previous !== undefined && next === undefined
        let key = reset ? undefined : keyOf(history.state)
        // While a pop is handled, the entry is the one the browser moved to: `activeKey` stays on the
        // one left until `onLeave` has saved it.
        if (popping) return history.replaceState(withKey(state, key ?? newKey()), "", url)
        if (key === undefined || pathOf(next?.url ?? url) !== pathOf(previous?.url ?? currentUrl())) {
          key = newKey()
          // A position still to be restored was the last page's.
          dropReloaded()
        }
        history.replaceState(withKey(state, key), "", url)
        activeKey = key
      },
      go: (delta) => history.go(delta),
      load: (href) => location.assign(href),
      listen: (popped) => {
        const f = (event: PopStateEvent) => {
          popping = true
          try {
            popped(currentUrl(), history.state, event.hasUAVisualTransition)
          } finally {
            popping = false
          }
          // After `onLeave` saved the entry the Router left.
          if (scroll) track()
        }
        window.addEventListener("popstate", f)
        return () => window.removeEventListener("popstate", f)
      }
    }

    // --- unload warning ----------------------------------------------------
    // `returnValue` is for Chromium before 119.
    const warn = (event: BeforeUnloadEvent) => {
      event.returnValue = true
      event.preventDefault()
    }
    let warning = options.warnOnUnload !== false
    const onBlocked = (blocked: boolean) => {
      if (blocked && warning) window.addEventListener("beforeunload", warn)
      else window.removeEventListener("beforeunload", warn)
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        warning = false
        window.removeEventListener("beforeunload", warn)
      })
    )

    /** Writes a pending same-page replace now. Links and forms resolve against the document's URL. */
    let flushHistory = () => {}
    const routerLayer = Router.make({
      routes,
      history: browserHistory,
      restore: options.restore,
      throttle: {
        interval: replaceInterval,
        flushOn: (flush) => {
          flushHistory = flush
          const hide = () => {
            flush()
            if (scroll) persist()
          }
          window.addEventListener("pagehide", hide)
          return () => window.removeEventListener("pagehide", hide)
        }
      },
      onSettled,
      onHash: (hash, action) => {
        stopPending()
        if (!scroll) return
        pendingPop = undefined
        const saved = action === "pop" ? savedPosition() : undefined
        if (saved !== undefined) restoreScroll(saved)
        else scrollTo(hash)
      },
      onLeave: (_, preserveScroll) => {
        // An entry outside the routes changes neither the location nor calls the hooks above.
        if (!scroll) return
        // Before `stopRestoring`, so a position still to be reached is the one saved.
        save()
        stopRestoring()
        if (popping) {
          const key = keyOf(history.state)
          pendingPop = { key, position: savedPosition(key) }
        }
        if (!preserveScroll) dropReloaded()
      },
      onBlocked
    })
    const context = yield* Layer.build(routerLayer)
    const router = Context.get(context, Router.Router)
    yield* Effect.addFinalizer(() => Effect.sync(() => stopPending()))

    // --- late initial #hash ------------------------------------------------
    // Browsers only go to the fragment during load, so watch for a target rendered later. The
    // location check covers a navigation that renders before it settles. A reload restores its
    // saved position instead.
    const initial = router.location()
    if (
      !inFragment && (scroll || focus) && initial.hash.length > 1 &&
      reloaded === undefined && target(initial.hash) === null
    ) {
      const listening = new view.AbortController()
      const stop = () => {
        stopPending = () => {}
        observer.disconnect()
        listening.abort()
      }
      const observer = new view.MutationObserver(() => {
        if (router.location() !== initial) return stop()
        const element = target(initial.hash)
        if (element === null) return
        stop()
        if (scroll) element.scrollIntoView()
        if (focus) focusTarget(element)
      })
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["id", "name"]
      })
      stopPending = stop
      stopOnInput(stop, listening.signal)
    }

    // --- interception ------------------------------------------------------
    /** The href the routes see for an absolute URL, or undefined when it leaves this app. */
    const local = (url: URL): string | undefined => {
      if (url.origin !== location.origin) return undefined
      if (!inFragment) return url.pathname + searchOf(url) + hashOf(url)
      return url.pathname === location.pathname &&
          url.search === location.search && url.hash !== ""
        ? url.hash
        : undefined
    }
    const parsed = (href: string | undefined) =>
      href !== undefined && Option.isSome(routes.parse(href)) ? href : undefined
    /** A submit event stops at its shadow root, so continue the lookup at the host. */
    const scrollOf = (element: Element): boolean | undefined => {
      while (true) {
        // A named form control can shadow the form's own methods.
        const prototype = Object.getPrototypeOf(element) as Element
        const nearest = prototype.closest.call(element, "[data-scroll=true], [data-scroll=false]")
        if (nearest !== null) return submit.attribute(nearest, "data-scroll") === "true"
        const root = prototype.getRootNode.call(element)
        if (!(root instanceof view.ShadowRoot)) return undefined
        element = root.host
      }
    }
    const follow = (event: Event, element: Element, url: URL | undefined, external: boolean) => {
      if (url === undefined) return
      const href = (!external && parsed(local(url))) ||
        // Report native navigation attempts as absolute URLs.
        (router.reporting() &&
            (url.protocol === "http:" || url.protocol === "https:")
          ? url.href
          : undefined)
      if (href === undefined) return
      event.preventDefault()
      Effect.runSync(router.navigate(href, { scroll: scrollOf(element) }))
    }
    /** The nearest anchor with an `href` on the event's path. */
    const anchorOf = (event: Event): Element | undefined =>
      event.composedPath().find((node): node is Element =>
        "localName" in node && (node as Element).localName === "a" &&
        (node as Element).hasAttribute("href")
      )
    /** Whether `target`, or else the `<base>` element's, opens in another browsing context. */
    const elsewhere = (target: string | null) => {
      const effective = target ??
        document.querySelector("base[target]")?.getAttribute("target")
      return effective != null && effective !== "" &&
        effective.toLowerCase() !== "_self"
    }
    /** The URL a click on `anchor` opens in this page, or undefined when it opens elsewhere. */
    const urlOf = (anchor: Element): URL | undefined => {
      if (
        elsewhere(anchor.getAttribute("target")) ||
        anchor.hasAttribute("download")
      ) return undefined
      return new URL(anchor.getAttribute("href")!, document.baseURI)
    }
    /** The href of a route a click on `anchor` would follow. */
    const hrefOf = (anchor: Element): string | undefined => {
      if (isExternal(anchor)) return undefined
      const url = urlOf(anchor)
      return url && parsed(local(url))
    }
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
      ) return
      const anchor = anchorOf(event)
      if (anchor === undefined) return
      flushHistory()
      const seq = router.location().seq
      follow(event, anchor, urlOf(anchor), isExternal(anchor))
      const next = router.location().seq
      // A click that starts no navigation must not replace a pending navigation's link.
      if (next !== seq) followed = { link: anchor, seq: next }
    }

    // --- intent ------------------------------------------------------------
    // Moving between elements inside one anchor neither cancels nor restarts the wait.
    const intentContext = yield* Effect.context<never>()
    let intended: Element | undefined
    let waiting: Fiber.Fiber<void> | undefined
    const cancelIntent = () => {
      intended = undefined
      waiting?.interruptUnsafe()
      waiting = undefined
    }
    const onEnter = (event: Event) => {
      const anchor = anchorOf(event)
      if (anchor === intended) return
      cancelIntent()
      if (anchor === undefined) return
      intended = anchor
      const href = hrefOf(anchor)
      if (href === undefined) return
      waiting = Effect.runForkWith(intentContext)(
        Effect.andThen(
          Effect.sleep(intentDelay),
          Effect.suspend(() => {
            waiting = undefined
            return router.intent(href)
          })
        )
      )
    }
    const onLeave = (event: FocusEvent | MouseEvent) => {
      if (intended === undefined) return
      const next = event.relatedTarget
      if (
        next !== null && "nodeType" in next && intended.contains(next as Node)
      ) return
      cancelIntent()
    }
    const onTouch = (event: TouchEvent) => {
      cancelIntent()
      const anchor = anchorOf(event)
      const href = anchor === undefined ? undefined : hrefOf(anchor)
      if (href !== undefined) Effect.runSync(router.intent(href))
    }
    const onSubmit = (event: SubmitEvent) => {
      if (event.defaultPrevented) return
      const form = event.target as HTMLFormElement | null
      if (form === null || form.localName !== "form") return
      flushHistory()
      const submitter = event.submitter as HTMLButtonElement | null
      const method = submit.methodOf(form, submitter)
      if (method === "post" || method === "dialog") return
      if (
        elsewhere(
          submitter?.getAttribute("formtarget") ??
            submit.attribute(form, "target")
        )
      ) return
      const external = isExternal(form)
      if (external && !router.reporting()) return
      const action = submitter?.getAttribute("formaction") ??
        submit.attribute(form, "action") ?? ""
      const url = action === "" ? new URL(location.href) : new URL(action, document.baseURI)
      const data = new FormData(form, submitter ?? undefined)
      const search = new URLSearchParams()
      // A GET form sends a file's name, and keeps the action's fragment.
      for (const [name, value] of data) {
        search.append(name, typeof value === "string" ? value : value.name)
      }
      // An empty submission still has a query, so a fragment in the action doesn't make it a hash link.
      // Parsed, as Chromium's `search` setter drops a bare `?`.
      const submitted = new URL(`${url.href.replace(/[?#].*/, "")}?${search}${hashOf(url)}`)
      follow(event, form, submitted, external)
    }
    const handled = new WeakSet<Event>()
    const begin = (event: Event) => {
      handled.delete(event)
    }
    const once = <E extends Event>(f: (event: E) => void) => (event: E) => {
      if (handled.has(event)) return
      handled.add(event)
      f(event)
    }
    const listeners: ReadonlyArray<
      readonly [string, (event: any) => void, AddEventListenerOptions?]
    > = [
      ["click", once(onClick)],
      ["submit", once(onSubmit)],
      ["mouseover", once(onEnter)],
      ["focusin", once(onEnter)],
      ["mouseout", once(onLeave)],
      ["focusout", once(onLeave)],
      ["touchstart", once(onTouch), { passive: true }]
    ]
    const listen = (target: EventTarget) => {
      for (const [type, f, options] of listeners) {
        target.addEventListener(type, begin, { capture: true, passive: true })
        target.addEventListener(type, f, options)
      }
    }
    const unlisten = (target: EventTarget) => {
      for (const [type, f] of listeners) {
        target.removeEventListener(type, begin, true)
        target.removeEventListener(type, f)
      }
    }
    const shadows = new Map<ShadowRoot, number>()
    listen(document)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        cancelIntent()
        unlisten(document)
        for (const shadow of shadows.keys()) unlisten(shadow)
      })
    )

    const hooks = Context.getUnsafe(context, services.RootHooks)
    return Context.add(context, services.RootHooks, {
      ...hooks,
      attach: (root) => {
        const detach = hooks.attach(root)
        const node = (root.container as Partial<Node>).getRootNode?.()
        if (node === undefined || !("host" in node)) return detach
        const shadow = node as ShadowRoot
        const count = shadows.get(shadow) ?? 0
        if (count === 0) listen(shadow)
        shadows.set(shadow, count + 1)
        return () => {
          detach()
          const count = shadows.get(shadow)!
          if (count > 1) shadows.set(shadow, count - 1)
          else {
            shadows.delete(shadow)
            unlisten(shadow)
          }
        }
      }
    })
  }))
