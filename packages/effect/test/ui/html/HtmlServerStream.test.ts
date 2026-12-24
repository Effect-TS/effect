// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Context, Deferred, Effect, Fiber, Layer, Option, Schema, Stream } from "effect"
import { HttpRouter } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { AsyncResult } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { Component, Query, QueryPersistence, Route } from "effect/ui"
import { Html, HtmlHydrate, HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { vi } from "vitest"

type Answer = Effect.Effect<string, string>

/** Answers each fetch by id, and records what started and what was interrupted. */
class Api extends Context.Service<Api, {
  readonly get: (id: string) => Answer
}>()("test/Api") {}

const api = (answers: Record<string, Answer>) => {
  const started: Array<string> = []
  const interrupted: Array<string> = []
  const layer = Layer.succeed(Api, {
    get: (id) =>
      Effect.suspend(() => {
        started.push(id)
        return answers[id]!
      }).pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted.push(id))))
  })
  return { started, interrupted, layer }
}

class GetItem extends Query.Service<GetItem>()("GetItem", {
  args: { id: Schema.String },
  success: Schema.String,
  error: Schema.String,
  staleTime: "30 seconds",
  persist: true
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api) => ({ id }) => api.get(id)))
}

const text = AsyncResult.match({
  onInitial: () => "loading",
  onFailure: (result: AsyncResult.Failure<string, string>) =>
    Option.isSome(result.previousSuccess)
      ? result.previousSuccess.value.value
      : Option.match(AsyncResult.error(result), { onNone: () => "defect", onSome: (error) => `failed: ${error}` }),
  onSuccess: (result: AsyncResult.Success<string, string>) => result.value
})

/** A page with a fast and a slow query. */
const Page = Html.component({
  name: "Page",
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    fast: { query: GetItem, args: () => ({ id: "fast" }) },
    slow: { query: GetItem, args: () => ({ id: "slow" }) }
  }
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.main(
      h.p.attr("id", "fast").children(text(h.queries.fast)),
      h.p.attr("id", "slow").children(text(h.queries.slow))
    )
}).pipe(Component.provide(GetItem.layer))

const rendered = { budget: "100 millis", deadline: "5 seconds" } as const

const collect = Effect.fnUntraced(function*<E, R>(stream: Stream.Stream<string, E, R>) {
  const out: Array<string> = []
  const fiber = yield* Effect.forkScoped(Stream.runForEach(stream, (part) => Effect.sync(() => out.push(part))))
  return { out, fiber }
})

/** Renders under the TestClock, past the budget. */
const flushed = Effect.fnUntraced(function*<A, E, R>(render: Effect.Effect<A, E, R>) {
  const fiber = yield* Effect.forkScoped(render)
  yield* TestClock.adjust("100 millis")
  return yield* Fiber.join(fiber)
})

describe("HtmlServer.renderToStream", () => {
  it.effect("sends what settles before the deadline, counted from the start", () =>
    Effect.gen(function*() {
      const server = api({ fast: Effect.as(Effect.sleep("300 millis"), "Fast"), slow: Effect.never })
      const page = yield* flushed(
        HtmlServer.renderToStream(Page, {}, { budget: "100 millis", deadline: "1 second" }).pipe(
          Effect.provide(server.layer)
        )
      )
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("899 millis")
      assert.strictEqual(fiber.pollUnsafe(), undefined)
      yield* TestClock.adjust("1 millis")
      yield* Fiber.join(fiber)
      assert.strictEqual(out.length, 1)
    }))

  it.effect("never sends a redacted query late", () =>
    Effect.gen(function*() {
      class GetSecret extends Query.Service<GetSecret>()("GetSecret", {
        success: Schema.Redacted(Schema.String),
        staleTime: 0
      }) {
        static readonly layer = this.toLayer(() => Effect.never)
      }
      const Private = Html.component({
        name: "Private",
        model: Schema.Null,
        message: Schema.Never,
        queries: { secret: { query: GetSecret, args: () => ({}) } }
      }).make({ init: () => null, update: ($) => $.model, view: (h) => h.p("Private") })
      const page = yield* flushed(
        HtmlServer.renderToStream(Private, {}, rendered).pipe(Effect.provide(GetSecret.layer))
      )
      assert.strictEqual(page.state["~pending"], undefined)
      assert.deepStrictEqual(yield* Stream.runCollect(page.late), [])
    }))
})

describe("HtmlHydrate on a streamed page", { concurrent: false }, () => {
  /** A page in `document` whose response is still open, and what the server sends into it. */
  const opened = Effect.fnUntraced(function*(html: string) {
    let state: DocumentReadyState = "loading"
    Object.defineProperty(document, "readyState", { configurable: true, get: () => state })
    document.body.innerHTML = `<div id="app">${html}</div>`
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        delete (document as any).readyState
        document.body.innerHTML = ""
      })
    )
    const append = (chunk: string) => {
      const holder = document.createElement("template")
      holder.innerHTML = chunk
      assert.strictEqual(holder.content.childNodes.length, 1)
      document.body.appendChild(holder.content)
    }
    return {
      app: document.getElementById("app")!,
      append,
      end: () => {
        state = "interactive"
        document.dispatchEvent(new Event("readystatechange"))
      }
    }
  })

  const eventually = (assertion: () => void) =>
    Effect.promise(() => vi.waitFor(assertion, { timeout: 2000, interval: 5 }))

  /** Long enough for a fetch that shouldn't start to have started. */
  const quiet = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 30)))

  const shown = (id: string) => document.getElementById(id)!.textContent

  /** The page with `slow` in flight, and the chunk that answers it. */
  const served = Effect.fnUntraced(function*(slow: Answer) {
    const server = api({ fast: Effect.succeed("Fast"), slow: Effect.andThen(Effect.sleep("300 millis"), slow) })
    const page = yield* flushed(
      HtmlServer.renderToStream(Page, {}, { ...rendered, key: "\"><img>" }).pipe(Effect.provide(server.layer))
    )
    const { fiber, out } = yield* collect(page.late)
    yield* TestClock.adjust("200 millis")
    yield* Fiber.join(fiber)
    return {
      html: page.html,
      state: JSON.parse(HtmlServer.serializeState(page.state)) as typeof page.state,
      chunk: out[0]!
    }
  })

  const hydrated = Effect.fnUntraced(function*(
    page: Effect.Success<ReturnType<typeof served>>,
    slow: Answer = Effect.succeed("Client slow")
  ) {
    const client = api({ slow })
    const body = yield* opened(page.html)
    const hydrate = HtmlHydrate.hydrateEffect(Page, {}, body.app, page.state).pipe(Effect.provide(client.layer))
    return { ...body, client, hydrate }
  })

  it.effect("shows a late typed Failure as it arrives, without a fetch, on the nodes the server sent", () =>
    Effect.gen(function*() {
      const hostile = "</script><script>alert(1)</script><!--"
      const page = yield* served(Effect.fail(hostile))
      const { append, client, hydrate } = yield* hydrated(page)
      const node = document.getElementById("slow")
      yield* hydrate
      yield* quiet
      assert.strictEqual(shown("fast"), "Fast")
      assert.strictEqual(shown("slow"), "loading")
      append(page.chunk)
      yield* eventually(() => assert.strictEqual(shown("slow"), `failed: ${hostile}`))
      assert.strictEqual(document.getElementById("slow"), node)
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("a late Failure whose fetcher ran clearSuccess drops the value the client had saved", () =>
    Effect.gen(function*() {
      const memory = yield* KeyValueStore.KeyValueStore
      const persistence = QueryPersistence.layerKvs({ prefix: "items", maxAge: "7 days" })
      const saved = Layer.merge(
        GetItem.layer.pipe(Layer.provide(api({ slow: Effect.succeed("Saved") }).layer)),
        Query.layer()
      )
      for (
        const [slow, expected] of [
          [Effect.fail("NoAccess"), "Saved"],
          [Effect.andThen(Query.clearSuccess, Effect.fail("NoAccess")), "failed: NoAccess"]
        ] as const
      ) {
        yield* GetItem.get({ id: "slow" }).pipe(Effect.provide(saved.pipe(Layer.provide(persistence))))
        assert.strictEqual((yield* memory.keys).length, 1)
        const page = yield* served(slow)
        yield* Effect.scoped(Effect.gen(function*() {
          const { append, client, hydrate } = yield* hydrated(page)
          yield* hydrate.pipe(Effect.provideContext(yield* Layer.build(persistence)))
          yield* eventually(() => assert.strictEqual(shown("slow"), "Saved"))
          append(page.chunk)
          yield* quiet
          assert.strictEqual(shown("slow"), expected)
          assert.deepStrictEqual(client.started, [])
        }))
      }
      assert.deepStrictEqual((yield* memory.keys).filter((key) => key.includes("slow")), [])
    }).pipe(Effect.provide(KeyValueStore.layerMemory)))

  it.effect("shows a result the page already had, without a fetch, on the nodes the server sent", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const { append, client, end, hydrate } = yield* hydrated(page)
      append(page.chunk)
      end()
      const node = document.getElementById("slow")
      yield* hydrate
      yield* eventually(() => assert.strictEqual(shown("slow"), "Slow"))
      assert.strictEqual(document.getElementById("slow"), node)
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("fetches once a query that died on the server, doesn't decode or never came", () =>
    Effect.gen(function*() {
      const died = yield* served(Effect.die("boom"))
      const wrong = died.chunk.replace("]]", ",0,42,0]]")
      for (const chunk of [died.chunk, wrong, undefined]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const { append, client, end, hydrate } = yield* hydrated(died)
          yield* hydrate
          yield* quiet
          assert.deepStrictEqual(client.started, [])
          if (chunk === undefined) end()
          else append(chunk)
          yield* eventually(() => assert.strictEqual(shown("slow"), "Client slow"))
          assert.deepStrictEqual(client.started, ["slow"])
        }))
      }
    }))

  it.effect("fetches a query invalidated while it waits, and ignores the late result", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const release = yield* Deferred.make<string>()
      const { append, client, hydrate } = yield* hydrated(page, Deferred.await(release))
      const root = yield* hydrate
      yield* quiet
      yield* (root as unknown as { readonly cache: Query.Cache["Service"] }).cache.invalidate(
        GetItem.entry({ id: "slow" })
      )
      yield* eventually(() => assert.deepStrictEqual(client.started, ["slow"]))
      append(page.chunk)
      yield* quiet
      assert.strictEqual(shown("slow"), "loading")
      yield* Deferred.succeed(release, "Newer")
      yield* eventually(() => assert.strictEqual(shown("slow"), "Newer"))
      assert.deepStrictEqual(client.started, ["slow"])
    }))

  it.effect("loads an infinite query's next page from the first one the server sent", () =>
    Effect.gen(function*() {
      class GetFeed extends Query.InfiniteService<GetFeed>()("GetFeed", {
        page: Schema.Struct({ item: Schema.String, next: Schema.Number }),
        cursor: Schema.Number,
        error: Schema.String,
        items: (page) => [page.item],
        key: (item) => item,
        next: (page) => Option.some(page.next),
        staleTime: "30 seconds"
      }) {
        static readonly layer = this.toLayer(Effect.map(Api, (api) => (_, cursor) => {
          const at = Option.getOrElse(cursor, () => 0)
          return Effect.map(api.get(String(at)), (item) => ({ item, next: at + 1 }))
        }))
      }
      const Feed = Html.component({
        name: "Feed",
        model: Schema.Null,
        message: Schema.Literal("More"),
        queries: { feed: { query: GetFeed, args: () => ({}) } }
      }).make({
        init: () => null,
        update: ($) => $.loadMore("feed"),
        view: (h) =>
          h.button.attr("id", "feed").on("click", "More").children(
            AsyncResult.isSuccess(h.queries.feed) ? h.queries.feed.value.items.join() : "loading"
          )
      }).pipe(Component.provide(GetFeed.layer))
      const server = api({ 0: Effect.as(Effect.sleep("300 millis"), "server 0") })
      const client = api({ 1: Effect.succeed("client 1") })
      const page = yield* flushed(HtmlServer.renderToStream(Feed, {}, rendered).pipe(Effect.provide(server.layer)))
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("200 millis")
      yield* Fiber.join(fiber)
      const { app, append } = yield* opened(page.html)
      yield* HtmlHydrate.hydrateEffect(Feed, {}, app, page.state).pipe(Effect.provide(client.layer))
      append(out[0]!)
      yield* eventually(() => assert.strictEqual(shown("feed"), "server 0"))
      document.getElementById("feed")!.click()
      yield* eventually(() => assert.strictEqual(shown("feed"), "server 0,client 1"))
      assert.deepStrictEqual(client.started, ["1"])
    }))
})

describe("HtmlServer.document", () => {
  it("moves module scripts after the state and makes them async, only while results are pending", () => {
    const entries = "<script type=\"module\" src=\"/a.js\"></script><script async type=module src=/b.js></script>"
    const kept = "<!-- <script type=\"module\" src=\"/old.js\"></script> --><script src=\"/classic.js\"></script>"
    const document = (state: HtmlServer.Rendered<unknown>["state"]) =>
      HtmlServer.document(`<html><head>${entries}${kept}</head><body><!--app-html--></body></html>`, {
        html: "<h1>Home</h1>",
        state,
        model: undefined,
        failures: [],
        head: "",
        htmlAttributes: "",
        bodyAttributes: ""
      })
    assert.include(document({}), `<head>${entries}${kept}</head>`)
    const streamed = document({ "~pending": { deadline: 5000, queries: [["GetItem", "{}"]] } })
    assert.include(streamed, `<head>${kept}</head>`)
    assert.include(
      streamed,
      "</script><script async type=\"module\" src=\"/a.js\"></script><script async type=module src=/b.js></script></body>"
    )
  })
})

describe("layerHttp with a deadline", { concurrent: false }, () => {
  const routes = Route.union({ Home: Route.make("/") })
  const Root = Html.component({
    name: "Root",
    props: Schema.Struct({ route: routes }),
    model: Schema.Null,
    message: Schema.Never,
    queries: { item: { query: GetItem, args: () => ({ id: "slow" }) } }
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => h.p(text(h.queries.item))
  }).pipe(Component.provide(GetItem.layer))

  const serve = (slow: Answer) => {
    const server = api({ slow })
    const pages = layerHttp(Root, {
      routes,
      budget: "20 millis",
      deadline: "10 seconds",
      document: (page) =>
        `<html><body>${page.html}<script id="state">${HtmlServer.serializeState(page.state)}</script></body></html>`
    }).pipe(Layer.provide(server.layer))
    return { ...server, ...HttpRouter.toWebHandler(pages, { disableLogger: true }) }
  }

  it("sends the page at the budget and the result in the same response", async () => {
    let settle!: () => void
    const { dispose, handler } = serve(
      Effect.as(Effect.promise(() => new Promise<void>((resolve) => settle = resolve)), "Slow")
    )
    const response = await handler(new Request("http://localhost/"))
    const reader = response.body!.pipeThrough(new TextDecoderStream() as any).getReader()
    const first = (await reader.read()).value as string
    assert.include(first, "<p>loading</p>")
    assert.notInclude(first, "</body>")
    settle()
    let rest = ""
    for (let part = await reader.read(); !part.done; part = await reader.read()) rest += part.value
    assert.include(rest, "\"Slow\"")
    assert.match(rest, /<\/script><\/body><\/html>$/)
    await dispose()
  })

  it("interrupts the fetch when the client goes away", async () => {
    const { dispose, handler, interrupted } = serve(Effect.never)
    const response = await handler(new Request("http://localhost/"))
    const reader = response.body!.getReader()
    await reader.read()
    assert.deepStrictEqual(interrupted, [])
    await reader.cancel()
    await vi.waitFor(() => assert.deepStrictEqual(interrupted, ["slow"]))
    await dispose()
  })
})
