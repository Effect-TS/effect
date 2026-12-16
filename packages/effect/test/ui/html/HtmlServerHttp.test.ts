import { describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter } from "effect/http"
import { Assert } from "effect/testing"
import { Route } from "effect/ui"
import { Html, HtmlHead, HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { App, AppRoute, People } from "./fixtures/routed.ts"

// Sequential: the base test sets the base of the shared `AppRoute`.
describe("HtmlServerHttp.layerHttp", { concurrent: false }, () => {
  const request = async (
    pages: Layer.Layer<never, never, HttpRouter.HttpRouter>,
    path: string
  ) => {
    const { dispose, handler } = HttpRouter.toWebHandler(pages, {
      disableLogger: true
    })
    try {
      const response = await handler(
        new Request(`http://localhost${path}`, { redirect: "manual" })
      )
      return {
        status: response.status,
        headers: response.headers,
        body: await response.text()
      }
    } finally {
      await dispose()
    }
  }

  const document = (page: HtmlServer.Rendered<unknown>) =>
    `<html ${page.htmlAttributes}><head>${page.head}</head><body>${page.html}</body></html>`

  const pages = layerHttp(App, { routes: AppRoute, document }).pipe(
    Layer.provide(People.layer)
  )

  it("renders the route at the URL into the document, with the props the client mounts with", async () => {
    const response = await request(pages, "/people/1")
    Assert.strictEquals(response.status, 200)
    Assert.strictEquals(response.headers.get("content-type"), "text/html")
    Assert.includes(response.body, "<html lang=\"en\" class=\"routed\"")
    Assert.includes(response.body, "<title data-eui>Person 1 · App</title>")
    Assert.includes(response.body, "<p id=\"bio\">Bio of person 1</p>")
  })

  it("renders the catch-all route with a 404", async () => {
    const response = await request(pages, "/nowhere")
    Assert.strictEquals(response.status, 404)
    Assert.includes(response.body, "<h1>Not found</h1>")
  })

  it("answers a URL the routes don't resolve with a 404, without rendering", async () => {
    let rendered = 0
    const HomeRoute = Route.union({ Home: Route.make("/") })
    const Root = Html.component({
      name: "Root",
      props: Schema.Struct({ route: HomeRoute }),
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => {
        rendered++
        return {}
      },
      update: ($) => $.model,
      view: (h) => h.h1("Home")
    })
    const response = await request(
      layerHttp(Root, { routes: HomeRoute, document }),
      "/missing"
    )
    Assert.strictEquals(response.status, 404)
    Assert.strictEquals(rendered, 0)
    Assert.strictEquals(
      (await request(layerHttp(Root, { routes: HomeRoute, document }), "/"))
        .status,
      200
    )
  })

  it("redirects a normalised URL to the printed route", async () => {
    const response = await request(pages, "/people/1/")
    Assert.strictEquals(response.status, 301)
    Assert.strictEquals(response.headers.get("location"), "/people/1")
  })

  it("redirects a URL with search params dropped as invalid temporarily, keeping the others", async () => {
    const ListRoute = Route.union({
      List: Route.make("/list", {
        search: {
          page: Schema.Int.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(1))
          )
        }
      })
    })
    const List = Html.component({
      name: "List",
      props: Schema.Struct({ route: ListRoute }),
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => h.p(`Page ${h.props.route.search.page}`)
    })
    const lists = layerHttp(List, { routes: ListRoute, document })
    const response = await request(lists, "/list?page=x&utm_source=mail")
    Assert.strictEquals(response.status, 302)
    Assert.strictEquals(
      response.headers.get("location"),
      "/list?utm_source=mail"
    )
    const valid = await request(lists, "/list?page=2&utm_source=mail")
    Assert.strictEquals(valid.status, 200)
    Assert.includes(valid.body, "Page 2")
    // A path that also needs normalising: the dropped param still keeps it temporary.
    const normalised = await request(lists, "/list/?page=x")
    Assert.strictEquals(normalised.status, 302)
    Assert.strictEquals(normalised.headers.get("location"), "/list")
  })

  it("lets status replace the default, from the route and the render", async () => {
    const seen: Array<unknown> = []
    const withStatus = layerHttp(App, {
      routes: AppRoute,
      document,
      status: (route, rendered) => {
        seen.push(rendered.model?.route)
        return route._tag === "Person" && route.params.id === 9 ? 410 : 200
      }
    }).pipe(Layer.provide(People.layer))
    Assert.strictEquals((await request(withStatus, "/people/9")).status, 410)
    Assert.strictEquals((await request(withStatus, "/nowhere")).status, 200)
    Assert.equals(seen, [
      AppRoute.Person({ params: { id: 9 } }),
      AppRoute.NotFound({ params: { "*": "nowhere" } })
    ])
  })

  it("serves routes under a base that lasts while the Layer is built", async () => {
    const docs = layerHttp(App, {
      routes: AppRoute,
      document,
      base: "/docs/"
    }).pipe(Layer.provide(People.layer))

    const person = await request(docs, "/docs/people/1")
    Assert.strictEquals(person.status, 200)
    Assert.includes(person.body, "href=\"/docs/people/1\"")
    Assert.strictEquals((await request(docs, "/people/1")).status, 404)

    // A reloaded dev entry is built before the one it replaces is disposed,
    // and a subset shares the union's base.
    const subset = layerHttp(App, {
      routes: AppRoute.subset(["Home", "Person", "Search", "Slow", "NotFound"]),
      document,
      base: "/next/"
    }).pipe(Layer.provide(People.layer))
    const [first, second] = [docs, subset].map((layer) => HttpRouter.toWebHandler(layer, { disableLogger: true }))
    await first!.handler(new Request("http://localhost/docs/"))
    await second!.handler(new Request("http://localhost/next/"))
    await first!.dispose()
    Assert.strictEquals(AppRoute.base(), "/next/")
    await second!.dispose()
    Assert.strictEquals(AppRoute.base(), "")
  })

  it("keeps apart the bases of adapters that share a setter but not a union", async () => {
    const forward = {
      setBase(this: { readonly to: typeof AppRoute }, base: string) {
        this.to.setBase(base)
      }
    }
    const other = Route.union(AppRoute.routes)
    const adapt = (to: typeof AppRoute): typeof AppRoute => ({ ...to, to, ...forward }) as never
    const [first, second] = [
      [adapt(AppRoute), "/docs/"],
      [adapt(other as never), "/next/"]
    ].map(([routes, base]) =>
      HttpRouter.toWebHandler(
        layerHttp(App, {
          routes: routes as typeof AppRoute,
          document,
          base: base as string
        }).pipe(Layer.provide(People.layer)),
        { disableLogger: true }
      )
    )
    await first!.handler(new Request("http://localhost/docs/"))
    await second!.handler(new Request("http://localhost/next/"))
    await first!.dispose()
    Assert.strictEquals(AppRoute.base(), "")
    Assert.strictEquals(other.base(), "/next/")
    await second!.dispose()
    Assert.strictEquals(other.base(), "")
  })

  it("keeps canonical redirects on the same origin", async () => {
    const collapsed = await request(pages, "//evil.com/")
    Assert.strictEquals(collapsed.status, 301)
    Assert.strictEquals(collapsed.headers.get("location"), "/evil.com")
    Assert.strictEquals((await request(pages, "/%2Fevil.com/")).status, 404)
  })

  it("applies a per-request HtmlServer.Nonce from middleware to head styles and the state script", async () => {
    const HomeRoute = Route.union({ Home: Route.make("/") })
    const Styled = Html.component({
      name: "Styled",
      props: Schema.Struct({ route: HomeRoute }),
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      head: () => [HtmlHead.style(".hero{opacity:1}")],
      view: (h) => h.h1("Home")
    })
    const NonceMiddleware = HttpRouter.middleware((httpEffect) =>
      Effect.provideService(httpEffect, HtmlServer.Nonce, "req-nonce")
    ).layer
    const styledPages = layerHttp(Styled, {
      routes: HomeRoute,
      document: (page) => HtmlServer.document("<html><head></head><body><!--app-html--></body></html>", page)
    }).pipe(
      Layer.provide(NonceMiddleware)
    )
    const { dispose, handler } = HttpRouter.toWebHandler(styledPages, { disableLogger: true })
    try {
      const response = await handler(new Request("http://localhost/"))
      const html = await response.text()
      Assert.includes(html, "<style nonce=\"req-nonce\" data-eui>.hero{opacity:1}</style>")
      Assert.includes(html, "<script type=\"application/json\" id=\"state\" nonce=\"req-nonce\">")
    } finally {
      await dispose()
    }
  })
})
