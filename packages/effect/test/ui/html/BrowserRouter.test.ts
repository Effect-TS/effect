// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest"
import { Context, Effect, Exit, Layer, Option, Scheduler, Schema, Scope } from "effect"
import { Assert, TestClock } from "effect/testing"
import { Command, Component, MessageLog, Query, Route, Router, UiSchema } from "effect/ui"
import { BrowserHost, BrowserRouter, Html, HtmlHydrate, HtmlScheduler, HtmlServer } from "effect/ui/html"
import { HtmlLocator } from "effect/ui/html/testing"
import { describe, vi } from "vitest"
import { App, AppRoute, Message, People } from "./fixtures/routed.ts"

const SearchRoute = Route.union({
  Search: Route.make("/search", {
    search: { q: Schema.optional(Schema.String) }
  }),
  Other: Route.make("/other"),
  Page: Route.make("/a/b"),
  NotFound: Route.make("/*")
})

/** A root that holds a route with an optional search. */
const SearchApp = Html.component({
  name: "SearchApp",
  props: Schema.Struct({ route: SearchRoute }),
  model: SearchRoute,
  message: SearchRoute
}).make({
  init: ($) => $.props.route,
  update: (_, route) => route,
  subscriptions: (
    { model: route }
  ) => [Router.subscription(SearchRoute, route, (next) => next)],
  view: (h, route) => h.h1(SearchRoute.print(route))
})

const ListRoute = Route.union({
  List: Route.make("/list", {
    search: {
      q: Schema.optional(Schema.String),
      page: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1)))
    }
  }),
  Other: Route.make("/other")
})
const ListOnly = ListRoute.subset(["List"])

const ListMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Next: {},
  Patched: {}
})
const patched = Command.map(() => ListMessage.Patched())

/** A page whose search text and page number live in the search only. */
const ListPage = Html.component({
  name: "ListPage",
  props: Schema.Struct({ route: ListOnly }),
  model: Schema.Struct({}),
  message: ListMessage
}).make({
  init: () => ({}),
  update: ($, message) =>
    ListMessage.match(message, {
      Typed: ({ value }) =>
        $.run(
          Router.patchSearch(ListRoute, $.props.route, {
            q: value || undefined
          }).pipe(patched)
        ),
      Next: () =>
        $.run(
          Router.patchSearch(ListRoute, $.props.route, {
            page: $.props.route.search.page + 1
          }, {
            history: "push",
            scroll: true
          }).pipe(patched)
        ),
      Patched: () => $.model
    }),
  view: (h) =>
    h.div(
      h.h1(`List page ${h.props.route.search.page}`),
      h.input.attr("aria-label", "Search").value(h.props.route.search.q ?? "")
        .on("input", ({ value }) => ListMessage.Typed({ value })),
      h.button.on("click", ListMessage.Next()).children("Next"),
      h.a.attr("href", ListRoute.print(ListRoute.List({ search: { page: 2 } })))
        .children("Page 2"),
      h.a.attr("href", "#results").children("Results")
    )
})

/** Holds the route, and keys the list page by its path. */
const ListApp = Html.component({
  name: "ListApp",
  props: Schema.Struct({ route: ListRoute }),
  model: ListRoute,
  message: ListRoute
}).make({
  init: ($) => $.props.route,
  update: (_, route) => route,
  subscriptions: (
    { model: route }
  ) => [Router.subscription(ListRoute, route, (next) => next)],
  view: (h, route) =>
    ListRoute.match(route, {
      List: (route) => ListPage(h, { key: ListRoute.printPath(route), props: { route } }),
      Other: () => h.h1("Other")
    })
})

const Draft = Html.component({
  name: "Draft",
  model: Schema.String,
  message: Schema.String
}).make({
  init: () => "",
  update: (_, text) => text,
  view: (h, text) => h.input.value(text).on("input", ({ value }) => value)
})

/** Lets popstate, the render flush, Commands and the announcement frame run. */
const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 30)))

const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

/** Renders `SearchApp` at `url` on the server. */
const prerender = (
  url: string,
  route: typeof SearchRoute.Type,
  isStatic: boolean
) =>
  HtmlServer.renderToHtml(SearchApp, { route }, { static: isStatic }).pipe(
    Effect.provide(Router.static({ routes: SearchRoute, url }))
  )

/** Hydrates a `SearchApp` render from the route of the Router in `context`. */
const hydrate = Effect.fnUntraced(function*(
  context: Context.Context<Router.Services>,
  rendered: HtmlServer.Rendered<unknown>
) {
  const element = yield* container
  element.innerHTML = rendered.html
  const root = yield* Effect.flatMap(
    Router.currentRoute(SearchRoute),
    (route) =>
      HtmlHydrate.hydrateEffect(
        SearchApp,
        { route },
        element,
        rendered.state
      )
  ).pipe(Effect.provideContext(context))
  yield* tick
  return root
})

/** Mounts the app under a browser Router at the current history entry, for the life of the returned Scope. */
const load = Effect.fnUntraced(
  function*(
    options?: Partial<BrowserRouter.Options>,
    shadow?: ShadowRootMode
  ) {
    const host = yield* container
    const app = shadow === undefined
      ? host
      : host.attachShadow({ mode: shadow }).appendChild(
        document.createElement("div")
      )
    const context = yield* Layer.build(
      BrowserRouter.layer({ routes: AppRoute, ...options })
    )
    const router = Context.get(context, Router.Router)
    const root = yield* Effect.flatMap(
      Router.currentRoute(AppRoute),
      (route) => BrowserHost.mountEffect(App, { route }, app)
    )
      .pipe(
        Effect.provide(People.layer),
        Effect.provideContext(context)
      )
    yield* tick
    return { app, root, router }
  }
)

/** Mounts the app at `url` under a browser Router, for the life of the returned Scope. */
const start = (
  url: string,
  options?: Partial<BrowserRouter.Options>,
  shadow?: ShadowRootMode
) =>
  Effect.suspend(() => {
    window.history.replaceState(null, "", url)
    return load(options, shadow)
  })

/**
 * Returns an Effect that loads the app on the current entry as a new document, at the top, after the
 * last one's `pagehide`, as the browser reloads. Each document lasts until the next or the Scope's end.
 */
const reloader = Effect.gen(function*() {
  let page = yield* Scope.make()
  yield* Effect.addFinalizer(() => Scope.close(page, Exit.void))
  return Effect.gen(function*() {
    window.dispatchEvent(new Event("pagehide"))
    yield* Scope.close(page, Exit.void)
    window.scrollTo(0, 0)
    page = yield* Scope.make()
    return yield* load().pipe(Scope.provide(page))
  })
})

/** The global window, with animation frames that only run when `run` is called. */
const manualFrames = () => {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  const proxy = new Proxy(window, {
    get(target, key) {
      if (key === "requestAnimationFrame") {
        return (f: FrameRequestCallback) => {
          frames.set(++next, f)
          return next
        }
      }
      if (key === "cancelAnimationFrame") {
        return (id: number) => frames.delete(id)
      }
      const value = Reflect.get(target, key)
      return typeof value === "function" ? value.bind(target) : value
    }
  })
  const run = () => {
    const due = [...frames.values()]
    frames.clear()
    for (const f of due) f(0)
  }
  return { window: proxy as Window, run }
}

/** The global window, recording the listeners it holds for `type`. */
const recordingListeners = (type: string) => {
  const listening = new Set<unknown>()
  const proxy = new Proxy(window, {
    get(target, key) {
      if (key === "addEventListener" || key === "removeEventListener") {
        return (name: string, f: EventListener, options?: unknown) => {
          if (name === type) {
            if (key === "addEventListener") listening.add(f)
            else listening.delete(f)
          }
          target[key](name, f, options as EventListenerOptions)
        }
      }
      const value = Reflect.get(target, key)
      return typeof value === "function" ? value.bind(target) : value
    }
  })
  return { window: proxy as Window, listening }
}

const link = (app: Element, name: string) => HtmlLocator.getByRole(app, "link", { name })
const submitForm = (app: Element, name: string) => {
  const event = new Event("submit", { bubbles: true, cancelable: true })
  HtmlLocator.getByRole(app, "form", { name }).dispatchEvent(event)
  return event.defaultPrevented
}
const intentsOf = (router: Router.Router) => {
  const intents: Array<string> = []
  const intent = router.intent
  ;(router as { intent: Router.Router["intent"] }).intent = (href) => {
    intents.push(href)
    return intent(href)
  }
  return intents
}
const region = () => document.querySelector("[aria-live=polite]")
const description = () => document.head.querySelector("meta[name=description]")?.getAttribute("content")

/** Clicks `element`, reporting whether something prevented the browser's default. The default never runs. */
const clickReporting = (element: Element, init?: MouseEventInit) => {
  let prevented = false
  const record = (event: Event) => {
    prevented = event.defaultPrevented
    event.preventDefault()
  }
  window.addEventListener("click", record)
  element.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...init
    })
  )
  window.removeEventListener("click", record)
  return prevented
}

const homeRoute = AppRoute.Home()

/** Prerenders `component` at Home as a hash-routing shell. The `#` base lasts for the Scope. */
const hashShell = Effect.fnUntraced(function*(component: typeof App) {
  AppRoute.setBase("#")
  yield* Effect.addFinalizer(() => Effect.sync(() => AppRoute.setBase("")))
  return yield* HtmlServer.renderToHtml(component, { route: homeRoute }, {
    static: true
  }).pipe(
    Effect.provide(Router.static({ routes: AppRoute, url: "#/" }))
  )
})

/** The hash Router, with the browser at the deep link `/#/people/1`. */
const hashRouter = Effect.suspend(() => {
  window.history.replaceState(null, "", "/#/people/1")
  return Layer.build(BrowserRouter.layerHash({ routes: AppRoute }))
})

describe("BrowserRouter", { concurrent: false }, () => {
  it.effect("hydrates a server render when both sides take their props from their own Router", () => {
    const problems: Array<Query.Problem.Any> = []
    return Effect.gen(function*() {
      const rendered = yield* HtmlServer.renderToHtml(
        App,
        Router.props(AppRoute)
      ).pipe(
        Effect.provide([
          People.layer,
          Router.static({ routes: AppRoute, url: "/people/1" })
        ])
      )
      window.history.replaceState(null, "", "/people/1")
      const app = yield* container
      app.innerHTML = rendered.html
      const heading = app.querySelector("h1")
      yield* Layer.build(
        HtmlHydrate.hydrate(App, Router.props(AppRoute), app, rendered.state)
          .pipe(
            Layer.provide([
              BrowserRouter.layer({ routes: AppRoute }),
              People.layer
            ])
          )
      )
      yield* tick
      Assert.strictEquals(app.querySelector("h1"), heading)
      Assert.strictEquals(heading?.textContent, "Person 1")
      Assert.equals(problems, [])
    }).pipe(
      Effect.provideService(Query.Problems, (problem) => problems.push(problem))
    )
  })

  it.effect("exempts hydrated hash roots, but checks client-only hash roots", () => {
    const problems: Array<Query.Problem.Any> = []
    return Effect.gen(function*() {
      const rendered = yield* hashShell(App)
      const context = yield* hashRouter
      const hydratedContainer = yield* container
      hydratedContainer.innerHTML = rendered.html
      const home = hydratedContainer.querySelector("h1")
      const hydrated = yield* Effect.flatMap(
        Router.currentRoute(AppRoute),
        (route) =>
          HtmlHydrate.hydrateEffect(
            App,
            { route },
            hydratedContainer,
            rendered.state
          )
      ).pipe(Effect.provideContext(context))
      Assert.strictEquals(hydratedContainer.querySelector("h1"), home)
      yield* tick
      Assert.strictEquals(hydrated.model()?.route._tag, "Person")
      Assert.equals(problems, [])
      const clientContainer = yield* container
      const client = yield* BrowserHost.mountEffect(
        App,
        { route: homeRoute },
        clientContainer
      ).pipe(
        Effect.provideContext(context)
      )
      yield* tick
      Assert.strictEquals(client.model()?.route._tag, "Person")
      Assert.strictEquals(problems.length, 1)
      Assert.strictEquals(problems[0]._tag, "RouteMismatch")
    }).pipe(
      Effect.provide(People.layer),
      Effect.provideService(Query.Problems, (problem) => problems.push(problem))
    )
  })

  it.effect("exempts roots hydrated from a static render when only the search differs", () => {
    const problems: Array<Query.Problem.Any> = []
    const search = SearchRoute.Search({ search: {} })
    const mismatches = () => problems.filter((problem) => problem._tag === "RouteMismatch").length
    return Effect.gen(function*() {
      const prerendered = yield* prerender("/search", search, true)
      const dynamic = yield* prerender("/search", search, false)
      const other = yield* prerender("/other", SearchRoute.Other(), true)
      window.history.replaceState(null, "", "/search?q=x")
      const context = yield* Layer.build(
        BrowserRouter.layer({ routes: SearchRoute })
      )

      // Static, search only: no report, and the route is delivered.
      const root = yield* hydrate(context, prerendered)
      Assert.equals(
        root.model(),
        SearchRoute.Search({ search: { q: "x" } })
      )
      Assert.strictEquals(mismatches(), 0)

      // A dynamic render with another search is the bug the check exists for.
      const fromDynamic = yield* hydrate(context, dynamic)
      Assert.equals(
        fromDynamic.model(),
        SearchRoute.Search({ search: { q: "x" } })
      )
      Assert.strictEquals(mismatches(), 1)

      // A static render of another path still reports.
      const fromOther = yield* hydrate(context, other)
      Assert.equals(
        fromOther.model(),
        SearchRoute.Search({ search: { q: "x" } })
      )
      Assert.strictEquals(mismatches(), 2)
    }).pipe(
      Effect.provideService(Query.Problems, (problem) => problems.push(problem))
    )
  })

  it.effect("exempts roots hydrated from a static 404 at another unknown path", () => {
    const problems: Array<Query.Problem.Any> = []
    return Effect.gen(function*() {
      // Captures "a/b", which prints as the path of `Page`.
      const rendered = yield* prerender(
        "/a%2Fb",
        SearchRoute.NotFound({ params: { "*": "a/b" } }),
        true
      )
      // Captures "other/"; the Router strips the trailing slash, giving "/other".
      window.history.replaceState(null, "", "/other%2F/")
      const context = yield* Layer.build(
        BrowserRouter.layer({ routes: SearchRoute })
      )
      const root = yield* hydrate(context, rendered)
      Assert.equals(
        root.model(),
        SearchRoute.NotFound({ params: { "*": "other/" } })
      )
      Assert.equals(problems, [])
    }).pipe(
      Effect.provideService(Query.Problems, (problem) => problems.push(problem))
    )
  })

  it.effect("checks hash roots that cannot adopt a server Model", () => {
    const problems: Array<Query.Problem.Any> = []
    return Effect.gen(function*() {
      const Deferred = App.pipe(
        Component.provide(People.layer, { server: false })
      )
      const deferred = yield* hashShell(Deferred)
      const rendered = yield* hashShell(App)
      const context = yield* hashRouter
      for (
        const [component, state] of [
          [Deferred, deferred.state],
          [App, {}],
          [App, { ...rendered.state, "/App": null }]
        ] as const
      ) {
        const element = yield* container
        const root = yield* HtmlHydrate.hydrateEffect(
          component,
          { route: homeRoute },
          element,
          state
        ).pipe(
          Effect.provideContext(context)
        )
        yield* tick
        Assert.strictEquals(root.model()?.route._tag, "Person")
        Assert.strictEquals(
          problems.filter((problem) => problem._tag === "RouteMismatch").length,
          1
        )
        problems.length = 0
      }
    }).pipe(
      Effect.provide(People.layer),
      Effect.provideService(Query.Problems, (problem) => problems.push(problem))
    )
  })

  it.effect("navigates by link, back and forward, and the head and announcement follow", () =>
    Effect.gen(function*() {
      const { app, root } = yield* start("/")
      Assert.strictEquals(document.title, "Home · App")
      Assert.strictEquals(document.documentElement.getAttribute("lang"), "en")
      Assert.strictEquals(document.documentElement.getAttribute("data-eui"), "lang class")
      Assert.strictEquals(description(), "Home page")
      // Nothing is announced on first load.
      Assert.strictEquals(region()?.textContent, "")

      Assert.isTrue(clickReporting(link(app, "Person 1")))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/people/1")
      Assert.strictEquals(root.model()?.route._tag, "Person")
      Assert.strictEquals(HtmlLocator.getByRole(app, "heading").textContent, "Person 1")
      Assert.strictEquals(document.title, "Person 1 · App")
      Assert.strictEquals(description(), "About person 1")
      Assert.strictEquals(
        document.head.querySelector(
          "script[type='application/ld+json'][data-eui]"
        )?.textContent,
        "{\"@type\":\"Person\",\"identifier\":1}"
      )
      Assert.strictEquals(region()?.textContent, "Person 1 · App")

      window.history.back()
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
      Assert.strictEquals(document.title, "Home · App")
      Assert.strictEquals(description(), "Home page")
      Assert.isNull(document.head.querySelector("script[type='application/ld+json']"))
      Assert.strictEquals(region()?.textContent, "Home · App")

      window.history.forward()
      yield* tick
      Assert.strictEquals(window.location.pathname, "/people/1")
      Assert.strictEquals(document.title, "Person 1 · App")
    }).pipe(Effect.scoped))

  it.effect("clicking the current route notifies subscribers without scrolling, announcing or adding history", () =>
    Effect.gen(function*() {
      const log = MessageLog.makeMemory()
      const { app } = yield* start("/?utm_source=news").pipe(
        Effect.provideService(MessageLog.MessageLog, log)
      )
      const entries = window.history.length
      window.scrollTo(0, 80)
      Assert.isTrue(clickReporting(link(app, "Home")))
      yield* tick
      Assert.strictEquals(window.location.pathname + window.location.search, "/?utm_source=news")
      Assert.strictEquals(window.history.length, entries)
      Assert.strictEquals(window.scrollY, 80)
      Assert.strictEquals(region()?.textContent, "")
      Assert.equals(log.entries().flatMap((entry) => entry._tag === "Update" ? [entry.message] : []), [
        Message.ChangedRoute({ route: homeRoute })
      ])
    }).pipe(Effect.scoped))

  it.effect("repeating Slow after Back preserves the entry's pending scroll restoration", () =>
    Effect.gen(function*() {
      const { app } = yield* start("/slow")
      yield* TestClock.adjust("1 second")
      yield* tick
      window.scrollTo(0, 90)
      clickReporting(link(app, "Home"))
      yield* tick
      Assert.strictEquals(window.scrollY, 0)
      window.history.back()
      yield* tick
      Assert.strictEquals(window.location.pathname, "/slow")
      window.scrollTo(0, 40)
      clickReporting(link(app, "Slow"))
      yield* tick
      Assert.strictEquals(window.scrollY, 40)
      yield* TestClock.adjust("1 second")
      yield* tick
      Assert.strictEquals(window.scrollY, 90)
    }).pipe(Effect.scoped))

  /**
   * Stands in for web fonts that load when `load` is called, with fallback fonts leaving the page
   * 1972 px of scroll until then. Happy DOM has no layout or FontFaceSet.
   */
  const loadingFonts = Effect.gen(function*() {
    let maxY = 1972
    const scrollTo = window.scrollTo.bind(window)
    const clamp = vi.spyOn(window, "scrollTo").mockImplementation(
      ((x: number, y: number) => scrollTo(x, Math.min(y, maxY))) as typeof window.scrollTo
    )
    let resolve!: () => void
    const fonts = { status: "loading", ready: new Promise<void>((f) => (resolve = f)) }
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts })
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        clamp.mockRestore()
        delete (document as { fonts?: unknown }).fonts
      })
    )
    return () => {
      maxY = Infinity
      fonts.status = "loaded"
      resolve()
      return tick
    }
  })

  /** Scrolls to 2000 px at Home, follows Person 1, and goes back while `loadingFonts` holds the page short. */
  const backWhileFontsLoad = Effect.gen(function*() {
    const { app } = yield* start("/")
    window.scrollTo(0, 2000)
    clickReporting(link(app, "Person 1"))
    yield* tick
    const load = yield* loadingFonts
    window.history.back()
    yield* tick
    return load
  })

  it.effect("finishes a Back scroll that loading web fonts held short once they load", () =>
    Effect.gen(function*() {
      const load = yield* backWhileFontsLoad
      Assert.strictEquals(window.scrollY, 1972)
      yield* load()
      Assert.strictEquals(window.scrollY, 2000)
    }).pipe(Effect.scoped))

  it.effect("leaves a short Back scroll alone once the page scrolls elsewhere, even if it comes back", () =>
    Effect.gen(function*() {
      const load = yield* backWhileFontsLoad
      window.scrollTo(0, 500)
      // Happy DOM doesn't fire scroll events.
      window.dispatchEvent(new Event("scroll"))
      window.scrollTo(0, 1972)
      yield* load()
      Assert.strictEquals(window.scrollY, 1972)
    }).pipe(Effect.scoped))

  it.effect("a redirect reusing its route object announces only after the new visit settles", () =>
    Effect.gen(function*() {
      const frames = manualFrames()
      const slow = AppRoute.Slow()
      const routes = Route.union(
        AppRoute.routes,
        Route.redirect("/old-slow", () => slow)
      )
      const { app, router } = yield* start("/", {
        routes,
        window: frames.window
      })

      yield* router.navigate("/old-slow")
      yield* tick
      yield* TestClock.adjust("1 second")
      yield* tick
      Assert.strictEquals(document.title, "Slow · App")

      // Keep the first visit's announcement frame queued across both navigations.
      yield* router.navigate("/")
      yield* router.navigate("/old-slow")
      frames.run()
      Assert.strictEquals(region()?.textContent, "")

      yield* tick
      yield* TestClock.adjust("1 second")
      yield* tick
      // A click on this visit, unlike a new visit, preserves its queued announcement.
      clickReporting(link(app, "Slow"))
      yield* tick
      frames.run()
      Assert.strictEquals(region()?.textContent, "Slow · App")
    }).pipe(Effect.scoped))

  it.effect("leaves modified clicks, targets, downloads, rel=external and other origins to the browser", () =>
    Effect.gen(function*() {
      const { app } = yield* start("/")
      const person = link(app, "Person 1")
      Assert.isFalse(clickReporting(person, { ctrlKey: true }))
      Assert.isFalse(clickReporting(person, { metaKey: true }))
      person.setAttribute("target", "_blank")
      Assert.isFalse(clickReporting(person))
      person.removeAttribute("target")
      person.setAttribute("download", "")
      Assert.isFalse(clickReporting(person))
      person.removeAttribute("download")
      person.setAttribute("rel", "noopener EXTERNAL")
      Assert.isFalse(clickReporting(person))
      person.removeAttribute("rel")
      const search = HtmlLocator.getByRole(app, "form", { name: "Search" })
      search.setAttribute("rel", "external")
      const formData = vi.spyOn(globalThis, "FormData")
      yield* Effect.addFinalizer(() => Effect.sync(() => formData.mockRestore()))
      Assert.isFalse(submitForm(app, "Search"))
      expect(formData).not.toHaveBeenCalled()
      search.removeAttribute("rel")
      Assert.isFalse(clickReporting(link(app, "Elsewhere")))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
    }).pipe(Effect.scoped))

  it.effect("doesn't follow a routed link whose click handler cancelled the default", () =>
    Effect.gen(function*() {
      window.history.replaceState(null, "", "/")
      yield* Layer.build(BrowserRouter.layer({ routes: AppRoute }))
      const Peek = Html.component({
        name: "Peek",
        model: Schema.Number,
        message: Schema.Literal("Peek")
      }).make({
        init: () => 0,
        update: ($) => $.model + 1,
        view: (h) =>
          h.a.attr("href", "/people/1").on("click", "Peek", {
            preventDefault: true
          }).children("Person 1")
      })
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Peek, {}, app)
      Assert.isTrue(clickReporting(link(app, "Person 1")))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
      Assert.strictEquals(root.model(), 1)
    }).pipe(Effect.scoped))

  it.effect("reports link intent after 50 ms of hover or focus, at once on touch, for the links a click follows", () =>
    Effect.gen(function*() {
      const { app, router } = yield* start("/")
      const intents = intentsOf(router)
      const person = link(app, "Person 1")
      const inner = person.appendChild(document.createElement("span"))
      const fire = (
        target: Element,
        type: string,
        relatedTarget: Element | null = null
      ) =>
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, relatedTarget })
        )
      // Hover: 50 ms on the Clock. Moving onto an element inside the anchor neither cancels nor restarts.
      fire(person, "mouseover")
      yield* TestClock.adjust("30 millis")
      fire(person, "mouseout", inner)
      fire(inner, "mouseover", person)
      yield* TestClock.adjust("19 millis")
      Assert.equals(intents, [])
      yield* TestClock.adjust("1 millis")
      Assert.equals(intents, ["/people/1"])
      // Leaving the anchor cancels the wait.
      fire(inner, "mouseout", document.body)
      fire(link(app, "Slow"), "mouseover")
      fire(link(app, "Slow"), "mouseout", document.body)
      yield* TestClock.adjust("1 second")
      Assert.equals(intents, ["/people/1"])
      // Focus waits too, and touch doesn't.
      link(app, "Slow").dispatchEvent(
        new FocusEvent("focusin", { bubbles: true })
      )
      yield* TestClock.adjust("50 millis")
      link(app, "Home").dispatchEvent(
        new Event("touchstart", { bubbles: true })
      )
      Assert.equals(intents, ["/people/1", "/slow", "/"])
      // The links a click leaves to the browser show no intent.
      person.setAttribute("target", "_blank")
      person.dispatchEvent(new Event("touchstart", { bubbles: true }))
      person.removeAttribute("target")
      person.setAttribute("download", "")
      person.dispatchEvent(new Event("touchstart", { bubbles: true }))
      person.removeAttribute("download")
      person.setAttribute("rel", "external")
      person.dispatchEvent(new Event("touchstart", { bubbles: true }))
      person.removeAttribute("rel")
      link(app, "Elsewhere").dispatchEvent(
        new Event("touchstart", { bubbles: true })
      )
      Assert.equals(intents, ["/people/1", "/slow", "/"])
      // Non-ASCII whitespace does not separate HTML rel tokens.
      person.setAttribute("rel", "noopener\u00a0external")
      person.dispatchEvent(new Event("touchstart", { bubbles: true }))
      person.removeAttribute("rel")
      Assert.equals(intents, ["/people/1", "/slow", "/", "/people/1"])
    }).pipe(Effect.scoped))

  it.effect("follows a GET form the app has no submit handler for, and leaves handled and POST forms alone", () =>
    Effect.gen(function*() {
      const { app, root } = yield* start("/")
      Assert.isTrue(submitForm(app, "Filter"))
      Assert.isFalse(submitForm(app, "Sign out"))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
      // A control named `getAttribute` shadows the form's method in a browser.
      // happy-dom reads `id` through it for its own form lookups.
      const search = HtmlLocator.getByRole(app, "form", { name: "Search" })
      Object.defineProperty(search, "getAttribute", {
        value(this: Element, name: string) {
          if (name !== "id") throw new TypeError("getAttribute is shadowed")
          return Element.prototype.getAttribute.call(this, name)
        },
        configurable: true
      })
      const event = new Event("submit", { bubbles: true, cancelable: true })
      search.dispatchEvent(event)
      delete (search as { getAttribute?: unknown }).getAttribute
      Assert.strictEquals(event.defaultPrevented, true)
      yield* tick
      Assert.strictEquals(window.location.pathname + window.location.search, "/search?q=ada")
      Assert.strictEquals(root.model()?.route._tag, "Search")
      Assert.strictEquals(HtmlLocator.getByRole(app, "heading").textContent, "Search ada")
      // The same event dispatched again on a handled form isn't the Router's.
      HtmlLocator.getByRole(app, "form", { name: "Filter" }).dispatchEvent(
        event
      )
      yield* tick
      Assert.strictEquals(window.location.search, "?q=ada")
    }).pipe(Effect.scoped))

  it.effect("follows GET forms and reports each composed touch intent once in a closed shadow root", () =>
    Effect.gen(function*() {
      const { app, router } = yield* start("/", {}, "closed")
      const intents = intentsOf(router)
      const touch = new Event("touchstart", { bubbles: true, composed: true })
      link(app, "Person 1").dispatchEvent(touch)
      Assert.equals(intents, ["/people/1"])
      link(app, "Person 1").dispatchEvent(touch)
      Assert.equals(intents, ["/people/1", "/people/1"])
      submitForm(app, "Search")
      yield* tick
      Assert.strictEquals(window.location.pathname + window.location.search, "/search?q=ada")
    }).pipe(Effect.scoped))

  it.effect("restores the scroll position on back and forward between #hash entries", () =>
    Effect.gen(function*() {
      const { app, router } = yield* start("/")
      clickReporting(link(app, "Person 2 bio"))
      yield* tick
      // Happy DOM has no layout; make a scroll back to the anchor observable.
      app.querySelector<HTMLElement>("#bio")!.scrollIntoView = () => window.scrollTo(0, 300)
      window.scrollTo(0, 0)
      // Clicking the current #hash again scrolls back to it.
      clickReporting(link(app, "Person 2 bio"))
      yield* tick
      Assert.strictEquals(window.scrollY, 300)
      window.scrollTo(0, 100)
      yield* router.navigate("/people/2#top")
      yield* tick
      window.scrollTo(0, 40)
      const announced = region()?.textContent

      window.history.back()
      yield* tick
      Assert.strictEquals(window.location.hash, "#bio")
      Assert.strictEquals(window.scrollY, 100)
      window.history.forward()
      yield* tick
      Assert.strictEquals(window.location.hash, "#top")
      Assert.strictEquals(window.scrollY, 40)
      // Traversing entries that differ only by hash announces nothing.
      Assert.strictEquals(region()?.textContent, announced)

      // A fragment the browser pushes itself, as for `location.hash = ...`, keeps the left entry's position.
      window.scrollTo(0, 600)
      window.history.pushState(null, "", "#missing")
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }))
      yield* tick
      window.history.back()
      yield* tick
      Assert.strictEquals(window.location.hash, "#top")
      Assert.strictEquals(window.scrollY, 600)
    }).pipe(Effect.scoped))

  it.effect("goes to a link's #hash and moves focus there, and to the top for a bare #", () =>
    Effect.gen(function*() {
      const { app } = yield* start("/")
      clickReporting(link(app, "Person 2 bio"))
      yield* tick
      Assert.strictEquals(window.location.pathname + window.location.hash, "/people/2#bio")
      const bio = document.getElementById("bio")!
      Assert.strictEquals(document.activeElement, bio)
      Assert.strictEquals(bio.getAttribute("tabindex"), "-1")

      const follow = (href: string) => {
        const anchor = app.appendChild(document.createElement("a"))
        anchor.setAttribute("href", href)
        clickReporting(anchor)
        return tick
      }
      // A fragment ending in # isn't bare.
      yield* follow("#bio#")
      Assert.strictEquals(window.location.hash, "#bio#")
      window.scrollTo(0, 1500)
      yield* follow("#")
      Assert.strictEquals(window.location.href, `${window.location.origin}/people/2#`)
      Assert.strictEquals(window.scrollY, 0)
    }).pipe(Effect.scoped))

  // In a closed shadow root, where the document only sees the host.
  it.effect("takes focus off the link that started a navigation, unless the page moved it", () =>
    Effect.gen(function*() {
      const { app, router } = yield* start("/", undefined, "closed")
      const root = app.getRootNode() as ShadowRoot
      const home = link(app, "Home") as HTMLElement
      // A click on the current page starts no navigation, so a later one leaves focus alone.
      home.focus()
      clickReporting(home)
      yield* tick
      yield* router.navigate("/people/2")
      yield* tick
      Assert.strictEquals(root.activeElement, home)

      const person = link(app, "Person 1") as HTMLElement
      person.focus()
      clickReporting(person)
      // A repeat while it renders leaves the navigation to it.
      clickReporting(person)
      yield* tick
      Assert.strictEquals(document.activeElement, document.body)

      home.focus()
      clickReporting(home)
      // As the new page would while it renders.
      const field = app.querySelector("input")!
      field.focus()
      yield* tick
      Assert.strictEquals(root.activeElement, field)
    }).pipe(Effect.scoped))

  /** Appends `<h2 id="late">` to `app`, as data arriving after load would render it. */
  const renderLate = (app: Element) => {
    const late = app.appendChild(document.createElement("h2"))
    // Happy DOM has no layout; make the scroll to it observable.
    late.scrollIntoView = () => window.scrollTo(0, 300)
    late.id = "late"
    return late
  }

  it.effect("goes to an initial #hash rendered after load and moves focus there", () =>
    Effect.gen(function*() {
      window.scrollTo(0, 0)
      const { app } = yield* start("/people/1#late")
      const late = renderLate(app)
      yield* tick
      Assert.strictEquals(window.scrollY, 300)
      Assert.strictEquals(document.activeElement, late)
    }).pipe(Effect.scoped))

  it.effect("leaves a late initial #hash alone once the reader has interacted", () =>
    Effect.gen(function*() {
      window.scrollTo(0, 0)
      const { app } = yield* start("/people/1#late")
      app.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
      const late = renderLate(app)
      yield* tick
      Assert.strictEquals(window.scrollY, 0)
      Assert.notStrictEquals(document.activeElement, late)
    }).pipe(Effect.scoped))

  it.effect("stops waiting for a late initial #hash when the hash changes", () =>
    Effect.gen(function*() {
      const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect")
      yield* Effect.addFinalizer(() => Effect.sync(() => disconnect.mockRestore()))
      const { router } = yield* start("/people/1#late")
      yield* router.navigate("/people/1#other")
      expect(disconnect).toHaveBeenCalled()
    }).pipe(Effect.scoped))

  it.effect("restores each entry's scroll position when replacing the search makes the URLs identical", () =>
    Effect.gen(function*() {
      const reload = yield* reloader
      window.history.replaceState(null, "", "/search?q=a")
      const { router } = yield* reload
      const search = AppRoute.Search({ search: { q: "a" } })
      window.scrollTo(0, 300)
      yield* router.patchSearch(search, { q: "b" }, { history: "push" })
      yield* tick
      window.scrollTo(0, 900)
      yield* router.patchSearch(search, { q: "a" })
      yield* tick
      Assert.strictEquals(window.location.search, "?q=a")

      window.history.back()
      yield* tick
      Assert.strictEquals(window.scrollY, 300)
      window.scrollTo(0, 400)
      window.history.forward()
      yield* tick
      Assert.strictEquals(window.scrollY, 900)

      yield* reload
      window.history.back()
      yield* tick
      Assert.strictEquals(window.scrollY, 400)
    }))

  it.effect("restores the scroll position after a reload, and on back to an entry left before it", () =>
    Effect.gen(function*() {
      const reload = yield* reloader
      window.history.replaceState(null, "", "/")
      const { router } = yield* reload
      window.scrollTo(0, 120)
      yield* router.navigate("/people/1#late")
      yield* tick
      window.scrollTo(0, 600)
      const { app } = yield* reload
      // The saved position wins over a late initial #hash.
      renderLate(app)
      yield* tick
      Assert.strictEquals(window.scrollY, 600)
      window.history.back()
      yield* tick
      Assert.strictEquals(window.scrollY, 120)
      // A new visit to the same URL starts at the top.
      window.history.replaceState(null, "", "/")
      yield* reload
      Assert.strictEquals(window.scrollY, 0)
    }))

  it.effect("saves the position of an entry written without a scroll key, and drops a replaced page's pending one", () =>
    Effect.gen(function*() {
      const reload = yield* reloader
      // Entries an earlier version wrote: an index, and no scroll key.
      window.history.replaceState({ "effect/ui": { index: 0 } }, "", "/")
      window.history.pushState({ "effect/ui": { index: 1 } }, "", "/people/1")
      yield* reload
      window.history.back()
      yield* tick
      window.scrollTo(0, 250)
      const { router } = yield* reload
      Assert.strictEquals(window.scrollY, 250)

      // Slow settles after a second, so its saved position is still pending when it is replaced.
      yield* router.navigate("/slow")
      yield* tick
      window.scrollTo(0, 600)
      const reloaded = yield* reload
      yield* reloaded.router.replace(AppRoute.Person({ params: { id: 1 } }))
      yield* reload
      Assert.strictEquals(window.scrollY, 0)
    }))

  it.effect("restores the scroll position on back when sessionStorage is blocked", () =>
    Effect.gen(function*() {
      const blocked = new Proxy(window, {
        get(target, key) {
          if (key === "sessionStorage") throw new DOMException("Access is denied", "SecurityError")
          const value = Reflect.get(target, key)
          return typeof value === "function" ? value.bind(target) : value
        }
      })
      const { router } = yield* start("/", { window: blocked })
      window.scrollTo(0, 70)
      yield* router.navigate("/people/1")
      yield* tick
      window.dispatchEvent(new Event("pagehide"))
      window.history.back()
      yield* tick
      Assert.strictEquals(window.scrollY, 70)
    }).pipe(Effect.scoped))

  it.effect("ignores links and reverts back and forward while blocked", () =>
    Effect.gen(function*() {
      const { app, root } = yield* start("/")
      clickReporting(link(app, "Person 1"))
      yield* tick
      HtmlLocator.click(HtmlLocator.getByRole(app, "button", { name: "Block" }))
      yield* tick
      region()!.textContent = ""

      Assert.isTrue(clickReporting(link(app, "Home")))
      // Without a mapper, a link the routes don't follow stays with the browser.
      Assert.isFalse(clickReporting(link(app, "Elsewhere")))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/people/1")

      window.history.back()
      yield* tick
      yield* tick
      Assert.strictEquals(window.location.pathname, "/people/1")
      Assert.strictEquals(root.model()?.route._tag, "Person")
      Assert.strictEquals(region()?.textContent, "")
    }).pipe(Effect.scoped))

  it.effect("stops and reports links, other sites' too, while a block with a mapper is held", () =>
    Effect.gen(function*() {
      const { app, root } = yield* start("/")
      HtmlLocator.click(HtmlLocator.getByRole(app, "button", { name: "Guard" }))
      yield* tick
      const person = link(app, "Person 1")
      Assert.isTrue(clickReporting(person))
      person.setAttribute("rel", "external")
      Assert.isTrue(clickReporting(person))
      person.removeAttribute("rel")
      Assert.isTrue(clickReporting(link(app, "Elsewhere")))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
      // A GET form keeps its fragment and sends a file's name.
      const form = app.appendChild(document.createElement("form"))
      form.method = "get"
      form.action = "https://example.com/results#matches"
      form.setAttribute("aria-label", "External")
      const file = form.appendChild(document.createElement("input"))
      file.type = "file"
      file.name = "f"
      Assert.isTrue(submitForm(app, "External"))
      const search = HtmlLocator.getByRole(app, "form", { name: "Search" })
      search.setAttribute("rel", "external")
      Assert.isTrue(submitForm(app, "Search"))
      search.removeAttribute("rel")
      // A link a `<base target>` opens elsewhere stays with the browser.
      const base = document.head.appendChild(document.createElement("base"))
      base.target = "_blank"
      yield* Effect.addFinalizer(() => Effect.sync(() => base.remove()))
      Assert.isFalse(clickReporting(link(app, "Elsewhere")))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
      Assert.equals(root.model()?.attempts, [
        { _tag: "Navigate", href: "/people/1", replace: false },
        {
          _tag: "Navigate",
          href: `${window.location.origin}/people/1`,
          replace: false
        },
        { _tag: "Navigate", href: "https://example.com/", replace: false },
        {
          _tag: "Navigate",
          href: "https://example.com/results?f=#matches",
          replace: false
        },
        {
          _tag: "Navigate",
          href: `${window.location.origin}/search?q=ada`,
          replace: false
        }
      ])
    }).pipe(Effect.scoped))

  it.effect("warns before unloading only while a navigation block is held", () =>
    Effect.gen(function*() {
      const { listening, window: recording } = recordingListeners(
        "beforeunload"
      )
      const beforeUnload = () => {
        const event = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }

      window.history.replaceState(null, "", "/")
      const outer = yield* Effect.scope
      const routerScope = yield* Scope.fork(outer)
      const context = yield* Layer.build(
        BrowserRouter.layer({ routes: AppRoute, window: recording })
      ).pipe(Scope.provide(routerScope))
      const router = Context.get(context, Router.Router)

      Assert.isFalse(beforeUnload())
      Assert.strictEquals(listening.size, 0)

      const scopeA = yield* Scope.fork(outer)
      yield* router.block("a").pipe(Scope.provide(scopeA))
      Assert.isTrue(beforeUnload())
      Assert.strictEquals(listening.size, 1)

      const scopeB = yield* Scope.fork(outer)
      yield* router.block("b").pipe(Scope.provide(scopeB))
      Assert.strictEquals(listening.size, 1)
      yield* Scope.close(scopeA, Exit.void)
      Assert.isTrue(beforeUnload())
      Assert.strictEquals(listening.size, 1)

      yield* Scope.close(scopeB, Exit.void)
      Assert.isFalse(beforeUnload())
      Assert.strictEquals(listening.size, 0)

      // Closing the Router's Scope removes the listener even if a block is still held.
      const scopeC = yield* Scope.fork(outer)
      yield* router.block("c").pipe(Scope.provide(scopeC))
      Assert.strictEquals(listening.size, 1)
      yield* Scope.close(routerScope, Exit.void)
      Assert.isFalse(beforeUnload())
      Assert.strictEquals(listening.size, 0)

      const optOut = yield* Layer.build(
        BrowserRouter.layer({
          routes: AppRoute,
          warnOnUnload: false,
          window: recording
        })
      )
      yield* Context.get(optOut, Router.Router).block("form")
      Assert.isFalse(beforeUnload())
      Assert.strictEquals(listening.size, 0)
    }).pipe(Effect.scoped))

  it.effect("navigates when an update releases the block and retries while the Scheduler has work queued", () =>
    Effect.gen(function*() {
      const EditorMessage = UiSchema.TaggedEnum({
        Leaving: { attempt: Router.Attempt },
        Confirmed: {}
      })
      const Editor = Html.component({
        name: "Editor",
        model: Schema.Struct({ dirty: Schema.Boolean, leaving: Schema.optional(Router.Attempt) }),
        message: EditorMessage
      }).make({
        init: () => ({ dirty: true }),
        update: ($, message) =>
          EditorMessage.match(message, {
            Leaving: ({ attempt }) => ({ ...$.model, leaving: attempt }),
            Confirmed: () =>
              $.set({ dirty: false }).run(Router.Retry.make({ attempt: $.model.leaving! }).pipe(Command.asNoop))
          }),
        subscriptions: ({ model }) => [
          model.dirty && Router.blocked("editor", (attempt) => EditorMessage.Leaving({ attempt }))
        ],
        view: (h) => h.button.on("click", EditorMessage.Confirmed()).children("Leave")
      })
      window.history.replaceState(null, "", "/people/1")
      // Spent budget: a fiber yields whenever other work is queued.
      const scheduler = HtmlScheduler.make({ budget: 0 })
      const app = yield* container
      const context = yield* Layer.build(BrowserRouter.layer({ routes: AppRoute }))
      const router = Context.get(context, Router.Router)
      yield* BrowserHost.mountEffect(Editor, {}, app).pipe(
        Effect.provideContext(context),
        Effect.provideService(Scheduler.Scheduler, scheduler)
      )
      yield* tick
      Assert.strictEquals(yield* router.push(AppRoute.Home()), "blocked")
      yield* tick

      scheduler.makeDispatcher().scheduleTask(() => {}, 0)
      HtmlLocator.click(HtmlLocator.getByRole(app, "button", { name: "Leave" }))
      yield* tick
      Assert.strictEquals(window.location.pathname, "/")
    }).pipe(Effect.scoped))

  it.effect("puts the shell's title back and removes the region when it closes", () =>
    Effect.gen(function*() {
      document.title = "Shell"
      const scope = yield* Scope.make()
      yield* start("/").pipe(Scope.provide(scope))
      Assert.strictEquals(document.title, "Home · App")
      Assert.notNull(region())
      yield* Scope.close(scope, Exit.void)
      yield* tick
      Assert.isNull(region())
      Assert.strictEquals(document.title, "Shell")
      Assert.isFalse(document.documentElement.hasAttribute("lang"))
      Assert.isFalse(document.documentElement.hasAttribute("data-eui"))
      Assert.isFalse(document.documentElement.classList.contains("routed"))
      Assert.isNull(document.head.querySelector("[data-eui]"))
    }))

  it.effect("allows one Router per document", () =>
    Effect.gen(function*() {
      yield* Layer.build(BrowserRouter.layer({ routes: AppRoute }))
      const second = yield* Effect.exit(
        Layer.build(BrowserRouter.layer({ routes: AppRoute }))
      )
      Assert.isTrue(Exit.isFailure(second))
    }).pipe(Effect.scoped))

  describe("quiet navigations", () => {
    /** Mounts the list app at `url`, with a marker in the live region that only a loud navigation clears. */
    const startList = Effect.fnUntraced(function*(url: string) {
      window.history.replaceState(null, "", url)
      const app = yield* container
      const context = yield* Layer.build(
        BrowserRouter.layer({ routes: ListRoute })
      )
      yield* Effect.flatMap(
        Router.currentRoute(ListRoute),
        (route) => BrowserHost.mountEffect(ListApp, { route }, app)
      )
        .pipe(Effect.provideContext(context))
      yield* tick
      region()!.textContent = "marker"
      const field = HtmlLocator.getByRole(app, "textbox", {
        name: "Search"
      }) as HTMLInputElement
      return { app, field }
    })
    const url = () => window.location.pathname + window.location.search

    it.effect("a search patch announces nothing and leaves focus and scroll alone", () =>
      Effect.gen(function*() {
        const { field } = yield* startList("/list?utm_source=news")
        window.scrollTo(0, 50)
        field.focus()
        HtmlLocator.type(field, "ab")
        yield* tick
        Assert.strictEquals(url(), "/list?q=ab&utm_source=news")
        Assert.strictEquals(document.activeElement, field)
        Assert.strictEquals(window.scrollY, 50)
        Assert.strictEquals(region()?.textContent, "marker")
      }).pipe(Effect.scoped))

    it.effect("a quiet push scrolls to the top when asked, and back restores the position, both quietly", () =>
      Effect.gen(function*() {
        const { app, field } = yield* startList("/list")
        const next = HtmlLocator.getByRole(app, "button", { name: "Next" })
        window.scrollTo(0, 80)
        next.focus()
        HtmlLocator.click(next)
        yield* tick
        Assert.strictEquals(url(), "/list?page=2")
        Assert.strictEquals(HtmlLocator.getByRole(app, "heading").textContent, "List page 2")
        Assert.strictEquals(window.scrollY, 0)
        Assert.strictEquals(document.activeElement, next)
        window.scrollTo(0, 30)
        window.history.back()
        yield* tick
        Assert.strictEquals(url(), "/list")
        Assert.strictEquals(HtmlLocator.getByRole(app, "heading").textContent, "List page 1")
        Assert.strictEquals(window.scrollY, 80)
        Assert.strictEquals(document.activeElement, next)
        Assert.strictEquals(region()?.textContent, "marker")
        // The page keyed by its path stayed mounted.
        Assert.strictEquals(HtmlLocator.getByRole(app, "textbox", { name: "Search" }), field)
      }).pipe(Effect.scoped))

    it.effect("throttles the search writes of typing to one per 200 ms, writing the latest", () =>
      Effect.gen(function*() {
        const { app, field } = yield* startList("/list")
        for (const value of ["a", "ab", "abc"]) {
          HtmlLocator.type(field, value)
          yield* tick
        }
        // The page shows the latest search at once; the address bar has the first.
        Assert.strictEquals(url(), "/list?q=a")
        Assert.strictEquals(
          (HtmlLocator.getByRole(app, "textbox", {
            name: "Search"
          }) as HTMLInputElement).value,
          "abc"
        )
        yield* TestClock.adjust("199 millis")
        Assert.strictEquals(url(), "/list?q=a")
        yield* TestClock.adjust("1 millis")
        Assert.strictEquals(url(), "/list?q=abc")
      }).pipe(Effect.scoped))

    it.effect("writes the pending search on pagehide, and stops listening when its Scope closes", () =>
      Effect.gen(function*() {
        const { listening, window: recording } = recordingListeners(
          "pagehide"
        )
        window.history.replaceState(null, "", "/list")
        yield* Effect.gen(function*() {
          const context = yield* Layer.build(
            BrowserRouter.layer({ routes: ListRoute, window: recording })
          )
          const router = Context.get(context, Router.Router)
          const held = ListOnly.List()
          yield* router.patchSearch(held, { q: "a" })
          yield* router.patchSearch(held, { q: "ab" })
          Assert.strictEquals(url(), "/list?q=a")
          Assert.strictEquals(listening.size, 1)
          window.dispatchEvent(new Event("pagehide"))
          Assert.strictEquals(url(), "/list?q=ab")
        }).pipe(Effect.scoped)
        Assert.strictEquals(listening.size, 0)
      }))

    it.effect("writes the pending search before following an in-page #hash link", () =>
      Effect.gen(function*() {
        const { app, field } = yield* startList("/list")
        HtmlLocator.type(field, "a")
        yield* tick
        HtmlLocator.type(field, "ab")
        yield* tick
        Assert.strictEquals(url(), "/list?q=a")
        // The link resolves against the document's URL, which must be the Router's.
        Assert.isTrue(clickReporting(link(app, "Results")))
        yield* tick
        Assert.strictEquals(url() + window.location.hash, "/list?q=ab#results")
        Assert.strictEquals(
          (HtmlLocator.getByRole(app, "textbox", {
            name: "Search"
          }) as HTMLInputElement).value,
          "ab"
        )
      }).pipe(Effect.scoped))

    it.effect("keeps a #hash cleared outside the Router in the entries it writes", () =>
      Effect.gen(function*() {
        window.history.replaceState(null, "", "/list#token")
        const context = yield* Layer.build(
          BrowserRouter.layer({ routes: ListRoute })
        )
        const router = Context.get(context, Router.Router)
        // `replaceState` fires no event, so the Router isn't told.
        const clear = () => window.history.replaceState(window.history.state, "", url())
        clear()
        yield* router.patchSearch(ListOnly.List(), { q: "a" })
        Assert.strictEquals(url() + window.location.hash, "/list?q=a")
        yield* router.navigate("/list?q=a#token")
        clear()
        yield* router.navigate("/other")
        window.history.back()
        yield* tick
        Assert.strictEquals(url() + window.location.hash, "/list?q=a")
      }).pipe(Effect.scoped))

    it.effect("a link to its own page's search is loud", () =>
      Effect.gen(function*() {
        const { app } = yield* startList("/list")
        window.scrollTo(0, 80)
        Assert.isTrue(clickReporting(link(app, "Page 2")))
        yield* tick
        Assert.strictEquals(url(), "/list?page=2")
        Assert.strictEquals(window.scrollY, 0)
        Assert.strictEquals(region()?.textContent, "List page 2")
      }).pipe(Effect.scoped))
  })

  it.effect("keeps the route in the fragment with layerHash", () =>
    Effect.gen(function*() {
      window.history.replaceState(null, "", "/")
      yield* Effect.gen(function*() {
        const context = yield* Layer.build(
          BrowserRouter.layerHash({ routes: AppRoute })
        )
        const router = Context.get(context, Router.Router)
        Assert.strictEquals(window.location.hash, "#/")
        Assert.strictEquals(router.location().route._tag, "Home")
        Assert.strictEquals(yield* router.push(AppRoute.Person({ params: { id: 3 } })), "navigated")
        Assert.strictEquals(window.location.pathname + window.location.hash, "/#/people/3")
        Assert.strictEquals(Option.getOrThrow(AppRoute.parse("#/people/3"))._tag, "Person")
      }).pipe(Effect.scoped)
      // Closing the Scope restores the union's previous base.
      Assert.strictEquals(AppRoute.base(), "")
    }))

  it.effect("restore: false writes only the entry index and ignores saved snapshots", () =>
    Effect.gen(function*() {
      const mount = Effect.gen(function*() {
        const app = yield* container
        const context = yield* Layer.build(BrowserRouter.layer({ routes: AppRoute, restore: false }))
        const root = yield* BrowserHost.mountEffect(Draft, {}, app).pipe(Effect.provideContext(context))
        yield* tick
        return { app, root, router: Context.get(context, Router.Router) }
      })

      window.history.replaceState(null, "", "/")
      yield* Effect.gen(function*() {
        const { app, router } = yield* mount
        HtmlLocator.type(HtmlLocator.getByRole(app, "textbox") as HTMLInputElement, "unsent")
        yield* tick
        yield* router.push(AppRoute.Person({ params: { id: 1 } }))
        yield* tick
        window.history.back()
        yield* tick
        Assert.equals(window.history.state["effect/ui"], { index: 0 })
      }).pipe(Effect.scoped)

      window.history.replaceState({ "effect/ui": { index: 0, snapshot: { "/Draft": "unsent" } } }, "", "/")
      yield* Effect.gen(function*() {
        const { root } = yield* mount
        Assert.strictEquals(root.model(), "")
      }).pipe(Effect.scoped)
    }))

  it.effect("numbers native fragment entries after the current one, keeping drafts and blocked reverts", () =>
    Effect.gen(function*() {
      // No catch-all, so `#/unknown` is outside the routes.
      const HashRoute = Route.union({
        Home: Route.make("/"),
        Person: Route.make("/people/:id", { params: { id: Schema.Number } })
      })
      const HashDraftApp = Html.component({
        name: "HashDraftApp",
        props: Schema.Struct({ route: HashRoute }),
        model: HashRoute,
        message: HashRoute
      }).make({
        init: ($) => $.props.route,
        update: (_, route) => route,
        subscriptions: ({ model: route }) => [Router.subscription(HashRoute, route, (next) => next)],
        view: (h, route) =>
          HashRoute.match(route, {
            Person: (person) => Draft(h, { key: HashRoute.print(person), props: {} }),
            Home: () => h.h1("Home")
          })
      })
      // What the browser does for `location.hash = ...`.
      const nativeHashPush = (hash: string) => {
        window.history.pushState(null, "", hash)
        window.dispatchEvent(new PopStateEvent("popstate", { state: null }))
      }

      window.history.replaceState(null, "", "/#/")
      const app = yield* container
      const context = yield* Layer.build(BrowserRouter.layerHash({ routes: HashRoute }))
      const router = Context.get(context, Router.Router)
      yield* Effect.flatMap(
        Router.currentRoute(HashRoute),
        (route) => BrowserHost.mountEffect(HashDraftApp, { route }, app)
      ).pipe(Effect.provideContext(context))
      yield* tick
      const input = () => HtmlLocator.getByRole(app, "textbox") as HTMLInputElement
      const back = Effect.suspend(() => {
        window.history.back()
        return tick
      })

      yield* router.push(HashRoute.Person({ params: { id: 1 } }))
      yield* tick
      HtmlLocator.type(input(), "draft 1")
      yield* router.push(HashRoute.Person({ params: { id: 2 } }))
      yield* tick
      HtmlLocator.type(input(), "draft 2")
      yield* tick

      const block = yield* Scope.make()
      yield* router.block("editing").pipe(Scope.provide(block))
      nativeHashPush("#/people/7")
      yield* tick
      yield* tick
      Assert.strictEquals(window.location.hash, "#/people/2")
      yield* Scope.close(block, Exit.void)

      nativeHashPush("#/people/5")
      yield* tick
      expect(router.location()).toMatchObject({ index: 3, action: "push" })
      nativeHashPush("#/unknown")
      yield* tick
      yield* router.push(HashRoute.Person({ params: { id: 9 } }))
      yield* tick
      Assert.strictEquals(router.location().index, 5)

      yield* back
      Assert.strictEquals(window.location.hash, "#/unknown")
      yield* back
      yield* back
      Assert.strictEquals(router.location().index, 2)
      Assert.strictEquals(input().value, "draft 2")
      yield* back
      Assert.strictEquals(input().value, "draft 1")
    }).pipe(Effect.scoped))
})
