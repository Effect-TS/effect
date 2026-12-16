import { describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import { Assert } from "effect/testing"
import { Route, Router } from "effect/ui"

const makeRoutes = () =>
  Route.union(
    {
      Home: Route.make("/"),
      NewPerson: Route.make("/people/new"),
      Person: Route.make("/people/:id", {
        params: { id: Schema.Number },
        search: { tab: Schema.optional(Schema.String) }
      }),
      PersonBySlug: Route.make("/people/:slug", {
        params: { slug: Schema.String }
      }),
      Search: Route.make("/search", {
        search: { q: Schema.String, page: Schema.optional(Schema.Number) }
      }),
      Files: Route.make("/files/*"),
      NotFound: Route.make("/*")
    },
    Route.redirect(
      "/old/:id",
      (params) => ({
        _tag: "Person",
        params: { id: Number(params.id) },
        search: {}
      })
    )
  )

const parse = (routes: Route.AnyUnion, url: string): any => Option.getOrUndefined(routes.parse(url))

describe("Route", () => {
  it("ranks a static segment above a param, whatever the order", () => {
    const routes = makeRoutes()
    Assert.equals(parse(routes, "/people/new"), {
      _tag: "NewPerson",
      params: {},
      search: {}
    })
    Assert.equals(parse(routes, "/people/1"), {
      _tag: "Person",
      params: { id: 1 },
      search: {}
    })
    const reordered = Route.union({
      Person: Route.make("/people/:id", { params: { id: Schema.String } }),
      NewPerson: Route.make("/people/new")
    })
    Assert.strictEquals(parse(reordered, "/people/new")?._tag, "NewPerson")
  })

  it("falls through when a path param fails to decode", () => {
    Assert.equals(parse(makeRoutes(), "/people/ada"), {
      _tag: "PersonBySlug",
      params: { slug: "ada" },
      search: {}
    })
  })

  it("makes a required search field that fails to decode a 404, without falling through", () => {
    const routes = makeRoutes()
    Assert.equals(parse(routes, "/search?q=a+b&page=2"), {
      _tag: "Search",
      params: {},
      search: { q: "a b", page: 2 }
    })
    Assert.strictEquals(parse(routes, "/search")?._tag, "NotFound")
    Assert.strictEquals(parse(routes, "/search?q=a&q=b")?._tag, "NotFound")
  })

  it("treats an optional field that fails to decode as absent, and names it", () => {
    const routes = makeRoutes()
    Assert.equals(
      Option.getOrThrow(routes.resolve("/search?q=a&page=x")),
      {
        route: { _tag: "Search", params: {}, search: { q: "a" } },
        redirected: false,
        notFound: false,
        invalid: ["page"]
      }
    )
    Assert.equals(
      Option.getOrThrow(routes.resolve("/people/1?tab=a&tab=b")),
      {
        route: { _tag: "Person", params: { id: 1 }, search: {} },
        redirected: false,
        notFound: false,
        invalid: ["tab"]
      }
    )
  })

  it("handles malformed query escapes per field", () => {
    let calls = 0
    const routes = Route.union({
      Search: Route.make("/search", {
        search: {
          q: Schema.String.pipe(
            Schema.withDecodingDefaultKey(Effect.sync(() => `default ${++calls}`))
          )
        }
      }),
      Required: Route.make("/req", { search: { q: Schema.String } }),
      NotFound: Route.make("/*")
    })
    Assert.equals(
      Option.getOrThrow(routes.resolve("/search?q%=1&q=ok&ref=%E0%A4")),
      {
        route: { _tag: "Search", params: {}, search: { q: "ok" } },
        redirected: false,
        notFound: false,
        invalid: []
      }
    )
    const before = calls
    Assert.equals(
      Option.getOrThrow(routes.resolve("/search?q=%")),
      {
        route: { _tag: "Search", params: {}, search: { q: `default ${before + 1}` } },
        redirected: false,
        notFound: false,
        invalid: ["q"]
      }
    )
    Assert.strictEquals(calls, before + 1)
    Assert.isTrue(Option.getOrThrow(routes.resolve("/req?q=%")).notFound)
  })

  it("decodes a lone value into an array field", () => {
    const routes = Route.union({
      Tags: Route.make("/", {
        search: { tag: Schema.optional(Schema.Array(Schema.String)) }
      })
    })
    const route = routes.Tags({ search: { tag: ["x"] } })
    Assert.strictEquals(routes.print(route), "/?tag=x")
    Assert.equals(parse(routes, "/?tag=x"), route)
    Assert.equals(
      parse(routes, "/?tag=c&tag=a&tag=b").search,
      { tag: ["c", "a", "b"] }
    )
  })

  it("decodes, makes and leaves out a search field's decoding default", () => {
    const routes = Route.union({
      Search: Route.make("/search", {
        search: {
          q: Schema.optional(Schema.String),
          page: Schema.Number.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(1))
          ),
          sort: Schema.Literals(["name", "date"]).pipe(
            Schema.withDecodingDefaultKey(Effect.succeed("name" as const))
          )
        }
      })
    })
    const defaults: typeof routes.Type = {
      _tag: "Search",
      params: {},
      search: { page: 1, sort: "name" }
    }
    Assert.equals(routes.make({ _tag: "Search" }), defaults)
    Assert.equals(routes.Search(), defaults)
    Assert.equals(parse(routes, "/search"), defaults)
    Assert.equals(
      Option.getOrThrow(routes.resolve("/search?page=abc")),
      {
        route: defaults,
        redirected: false,
        notFound: false,
        invalid: ["page"]
      }
    )
    Assert.strictEquals(
      routes.print(routes.Search({ search: { q: "a" } })),
      "/search?q=a"
    )
    Assert.strictEquals(
      routes.print(routes.Search({ search: { page: 2, sort: "date" } })),
      "/search?page=2&sort=date"
    )
  })

  it("evaluates a search field's decoding default for each URL", () => {
    let fallback = 1
    const routes = Route.union({
      Search: Route.make("/search", {
        search: {
          page: Schema.Number.pipe(
            Schema.withDecodingDefaultKey(Effect.sync(() => fallback))
          )
        }
      })
    })
    fallback = 2
    Assert.strictEquals(
      Option.getOrThrow(routes.parse("/search")).search.page,
      2
    )
    fallback = 3
    Assert.strictEquals(
      Option.getOrThrow(routes.parse("/search?page=abc")).search.page,
      3
    )
  })

  it("treats Object.prototype names as ordinary search keys", () => {
    const routes = makeRoutes()
    Assert.strictEquals(parse(routes, "/?constructor=x")?._tag, "Home")
    Assert.equals(
      parse(
        routes,
        "/search?q=a&constructor=x&__proto__=y&toString=z&toString=w"
      ),
      {
        _tag: "Search",
        params: {},
        search: { q: "a" }
      }
    )
    const keyed = Route.union({
      Page: Route.make("/", {
        search: { constructor: Schema.optional(Schema.String) }
      })
    })
    Assert.equals(parse(keyed, "/?constructor=x"), {
      _tag: "Page",
      params: {},
      search: { constructor: "x" }
    })
  })

  it("matches the catch-all last, with the path as its rest param", () => {
    Assert.equals(parse(makeRoutes(), "/a/b"), {
      _tag: "NotFound",
      params: { "*": "a/b" },
      search: {}
    })
    Assert.equals(parse(makeRoutes(), "/files/a/b%20c"), {
      _tag: "Files",
      params: { "*": "a/b c" },
      search: {}
    })
  })

  it("strips a trailing slash, matches case-sensitively and ignores the hash", () => {
    const routes = makeRoutes()
    const resolved = Option.getOrThrow(routes.resolve("/people/1/"))
    Assert.equals(resolved, {
      route: { _tag: "Person", params: { id: 1 }, search: {} },
      redirected: true,
      notFound: false,
      invalid: []
    })
    Assert.strictEquals(parse(routes, "/people/1///")?._tag, "Person")
    const root = Option.getOrThrow(routes.resolve("///"))
    Assert.strictEquals(root.route._tag, "Home")
    Assert.isTrue(root.redirected)
    Assert.strictEquals(parse(routes, "/People/1")?._tag, "NotFound")
    Assert.strictEquals(parse(routes, "/people/1#bio")?._tag, "Person")
  })

  it("resolves redirects inside parse", () => {
    const routes = makeRoutes()
    Assert.equals(Option.getOrThrow(routes.resolve("/old/3")), {
      route: { _tag: "Person", params: { id: 3 }, search: {} },
      redirected: true,
      notFound: false,
      invalid: []
    })
  })

  it("omits keys with malformed query values from redirect search data", () => {
    let seen: Readonly<Record<string, string | ReadonlyArray<string>>> | undefined
    const routes = Route.union(
      {
        Home: Route.make("/"),
        NotFound: Route.make("/*")
      },
      Route.redirect("/old", (_params, search) => {
        seen = search
        return { _tag: "Home", params: {}, search: {} }
      })
    )
    Assert.isTrue(Option.getOrThrow(routes.resolve("/old?a=1&b=%&b=2&c=x&c=%")).redirected)
    Assert.equals({ ...seen }, { a: "1" })
  })

  it("reports notFound when the URL resolves to the catch-all", () => {
    const routes = makeRoutes()
    Assert.isFalse(Option.getOrThrow(routes.resolve("/people/1")).notFound)
    Assert.isFalse(Option.getOrThrow(routes.resolve("/files/a")).notFound)
    Assert.equals(Option.getOrThrow(routes.resolve("/a/b")), {
      route: { _tag: "NotFound", params: { "*": "a/b" }, search: {} },
      redirected: false,
      notFound: true,
      invalid: []
    })
    // A required search field that fails to decode falls back to the catch-all.
    Assert.equals(
      Option.getOrThrow(routes.resolve("/search?page=x")),
      {
        route: { _tag: "NotFound", params: { "*": "search" }, search: {} },
        redirected: false,
        notFound: true,
        invalid: []
      }
    )
    // A malformed path escape falls back to the catch-all with the raw segment.
    Assert.equals(
      Option.getOrThrow(routes.resolve("/people/a%ZZ")),
      {
        route: { _tag: "NotFound", params: { "*": "people/a%ZZ" }, search: {} },
        redirected: false,
        notFound: true,
        invalid: []
      }
    )
    const noCatchAll = Route.union({ Home: Route.make("/") })
    Assert.isFalse(Option.getOrThrow(noCatchAll.resolve("/")).notFound)
    Assert.isNone(noCatchAll.resolve("/missing"))
  })

  it("prints through the same Schemas, with no trailing slash", () => {
    const routes = makeRoutes()
    Assert.strictEquals(routes.print(routes.Home()), "/")
    Assert.strictEquals(
      routes.print(
        routes.Person({ params: { id: 2 }, search: { tab: "x y+z~" } })
      ),
      "/people/2?tab=x+y%2Bz%7E"
    )
    Assert.strictEquals(
      routes.print(routes.Search({ search: { q: "a&b", page: 3 } })),
      "/search?q=a%26b&page=3"
    )
    Assert.strictEquals(
      routes.print(routes.Files({ params: { "*": "a/b c" } })),
      "/files/a/b%20c"
    )
    for (
      const url of [
        "/",
        "/people/2?tab=x+y%2Bz%7E",
        "/search?q=a%26b&page=3",
        "/files/a/b%20c"
      ]
    ) {
      Assert.strictEquals(
        routes.print(Option.getOrThrow(routes.parse(url))),
        url
      )
    }
  })

  it("parses and prints under the base path", () => {
    const routes = makeRoutes()
    routes.setBase("/en")
    Assert.strictEquals(routes.base(), "/en")
    Assert.strictEquals(routes.print(routes.Home()), "/en")
    Assert.strictEquals(routes.print(routes.NewPerson()), "/en/people/new")
    Assert.strictEquals(
      routes.printPath(routes.Search({ search: { q: "x" } })),
      "/en/search"
    )
    Assert.strictEquals(parse(routes, "/en/people/5")?._tag, "Person")
    Assert.strictEquals(parse(routes, "/en")?._tag, "Home")
    Assert.isUndefined(parse(routes, "/fr/people/5"))
  })

  it("keeps a trailing-slash base for Home and treats relative or URL bases as root", () => {
    const routes = makeRoutes()
    routes.setBase("/docs/")
    Assert.strictEquals(routes.print(routes.Home()), "/docs/")
    Assert.strictEquals(routes.print(routes.NewPerson()), "/docs/people/new")
    Assert.isFalse(Option.getOrThrow(routes.resolve("/docs/")).redirected)
    Assert.isTrue(Option.getOrThrow(routes.resolve("/docs")).redirected)

    for (const base of ["./", "https://cdn.example.com/static/"]) {
      routes.setBase(base)
      Assert.strictEquals(routes.base(), "")
    }
  })

  it("parses and prints in the fragment with a # base", () => {
    const routes = makeRoutes()
    routes.setBase("#")
    Assert.strictEquals(
      routes.print(routes.Person({ params: { id: 1 } })),
      "#/people/1"
    )
    Assert.strictEquals(
      routes.printPath(routes.Search({ search: { q: "x" } })),
      "#/search"
    )
    Assert.equals(parse(routes, "#/search?q=x"), {
      _tag: "Search",
      params: {},
      search: { q: "x" }
    })
    Assert.strictEquals(parse(routes, "#")?._tag, "Home")
    Assert.isUndefined(parse(routes, "/people/1"))
  })

  it("subsets a union for a section", () => {
    const routes = makeRoutes()
    const people = routes.subset(["NewPerson", "Person"])
    Assert.strictEquals(
      people.print(people.Person({ params: { id: 1 } })),
      "/people/1"
    )
    Assert.isUndefined(parse(people, "/"))
    Assert.isUndefined((people as any).Home)
    Assert.isTrue(routes.isAnyOf(["NewPerson", "Person"])(routes.NewPerson()))
  })

  it.effect("navigates from a wrapped frozen union and its subsets", () => {
    const routes = makeRoutes()
    const navigation = Router.navigable(Object.freeze(routes))
    const search = navigation.subset(["Search"])
    // Built before any Router Layer is provided.
    const push = navigation.Person.push({ params: { id: 1 } })
    const replace = search.Search.replace({ search: { q: "a" } })
    routes.setBase("/en")
    Assert.strictEquals(
      search.Search.href({ search: { q: "a" } }),
      "/en/search?q=a"
    )
    const history = Router.memoryHistory("/en")
    return Effect.gen(function*() {
      yield* push.effect
      yield* replace.effect
      Assert.equals(history.entries(), ["/en", "/en/search?q=a"])
    }).pipe(Effect.provide(Router.make({ routes, history })))
  })

  it("is a Schema of its route values", () => {
    const routes = makeRoutes()
    const decoded = Schema.decodeUnknownSync(routes)({
      _tag: "Person",
      params: { id: 1 },
      search: {}
    })
    Assert.equals(decoded, {
      _tag: "Person",
      params: { id: 1 },
      search: {}
    })
  })

  it("rejects a tag that names a member of the union", () => {
    Assert.match(
      Assert.throws(() => Route.union({ parse: Route.make("/") } as any), Error).message,
      /Route tag "parse" is reserved/
    )
    Assert.match(
      Assert.throws(() => Route.union({ name: Route.make("/") } as any), Error).message,
      /Route tag "name" is reserved/
    )
    Assert.match(
      Assert.throws(
        // oxlint-disable-next-line unicorn/no-thenable
        () => Route.union({ then: Route.make("/") } as any),
        Error
      ).message,
      /Route tag "then" is reserved/
    )
  })

  it("requires a Schema for every param", () => {
    Assert.match(
      Assert.throws(() => (Route.make as any)("/people/:id", { params: {} }), Error).message,
      /no Schema for its :id param/
    )
  })

  it.effect("keeps resolved, printed, and canonical URLs on the same origin", () => {
    const routes = makeRoutes()

    for (
      const [url, _tag, params] of [
        ["/people/%2Fevil.com", "PersonBySlug", { slug: "/evil.com" }],
        ["/files/a%2F%2Fb", "Files", { "*": "a//b" }],
        ["/people/%2E%2E", "NotFound", { "*": "people/.." }],
        ["/files/a/%2Fb", "NotFound", { "*": "files/a//b" }],
        ["/files/..%2Fadmin", "NotFound", { "*": "files/../admin" }]
      ] as const
    ) {
      Assert.equals(parse(routes, url), { _tag, params, search: {} })
    }
    const requiredSearch = Route.union({ NotFound: Route.make("/*", { search: { lang: Schema.String } }) })
    Assert.isNone(requiredSearch.resolve("/%2Fevil.com"))

    Assert.strictEquals(routes.NotFound.href({ params: { "*": "/evil.com" } }), "/evil.com")
    for (const slug of ["", ".", ".."]) {
      Assert.match(Assert.throws(() => routes.PersonBySlug.href({ params: { slug } }), Error).message, /can't print/)
    }
    for (const base of ["/en/../admin", "/\t/evil.com"]) {
      routes.setBase(base)
      Assert.strictEquals(routes.base(), "")
    }
    Assert.match(Assert.throws(() => Route.make("//evil.com"), Error).message, /invalid static segment/)

    const history = Router.memoryHistory("/\\evil.com")
    return Effect.scoped(Effect.provide(Effect.void, Router.make({ routes, history }))).pipe(
      Effect.map(() => Assert.equals(history.entries(), ["/%5Cevil.com"]))
    )
  })
})
