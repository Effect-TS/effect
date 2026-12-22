// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Option, Schema, Scope, Stream } from "effect"
import { HttpRouter } from "effect/http"
import { AsyncResult } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { Component, Query, Route } from "effect/ui"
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

const after = (duration: "50 millis" | "300 millis" | "1 second" | "1 minute", value: string): Answer =>
  Effect.as(Effect.sleep(duration), value)

class GetItem extends Query.Service<GetItem>()("GetItem", {
  args: { id: Schema.String },
  success: Schema.String,
  error: Schema.String,
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api) => ({ id }) => api.get(id)))
}

const text = AsyncResult.match({
  onInitial: () => "loading",
  onFailure: (result: AsyncResult.Failure<string, string>) =>
    Option.match(AsyncResult.error(result), { onNone: () => "defect", onSome: (error) => `failed: ${error}` }),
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

/** Provides a Layer that lives as long as the test's Scope: `Effect.provide` would close it with the render. */
const provideScoped = <ROut, E2, RIn>(layer: Layer.Layer<ROut, E2, RIn>) => <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(self, context))

const payload = (script: string): unknown => JSON.parse(script.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, ""))

describe("HtmlServer.renderToStream", () => {
  it.effect("renders the page renderToHtml does at the budget, and sends what missed it as it settles", () =>
    Effect.gen(function*() {
      const answers = { fast: after("50 millis", "Fast"), slow: after("300 millis", "Slow") }
      const whole = yield* flushed(HtmlServer.renderToHtml(Page, {}, rendered).pipe(Effect.provide(api(answers).layer)))
      const server = api(answers)
      const page = yield* flushed(HtmlServer.renderToStream(Page, {}, rendered).pipe(Effect.provide(server.layer)))
      assert.strictEqual(page.html, whole.html)
      assert.include(page.html, "<p id=\"fast\">Fast</p><p id=\"slow\">loading</p>")
      const { "~pending": pending, ...state } = page.state
      assert.deepStrictEqual(pending, { deadline: 5000, queries: [["GetItem", "{\"id\":\"slow\"}"]] })
      assert.deepStrictEqual(Object.keys(state), Object.keys(whole.state))
      assert.strictEqual(whole.state["~pending"], undefined)

      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("199 millis")
      assert.deepStrictEqual(out, [])
      yield* TestClock.adjust("1 millis")
      assert.strictEqual(out.length, 1)
      const [query, tuple] = payload(out[0]!) as [string, Array<unknown>]
      assert.strictEqual(query, "GetItem")
      assert.deepStrictEqual(tuple.slice(0, 3), ["{\"id\":\"slow\"}", 0, "Slow"])
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(server.started, ["fast", "slow"])
      assert.deepStrictEqual(server.interrupted, [])
    }))

  it.effect("renders at once with a budget of 0, and still fetches", () =>
    Effect.gen(function*() {
      const server = api({ fast: after("50 millis", "Fast"), slow: after("300 millis", "Slow") })
      const page = yield* HtmlServer.renderToStream(Page, {}, { budget: 0, deadline: "5 seconds" }).pipe(
        Effect.provide(server.layer)
      )
      assert.include(page.html, "<p id=\"fast\">loading</p><p id=\"slow\">loading</p>")
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("300 millis")
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(out.map((part) => (payload(part) as any)[1][2]), ["Fast", "Slow"])
    }))

  it.effect("has nothing late when every query made the budget, or in a static render", () =>
    Effect.gen(function*() {
      const quick = yield* flushed(
        HtmlServer.renderToStream(Page, {}, rendered).pipe(
          Effect.provide(api({ fast: Effect.succeed("Fast"), slow: after("50 millis", "Slow") }).layer)
        )
      )
      assert.strictEqual(quick.state["~pending"], undefined)
      assert.deepStrictEqual(yield* Stream.runCollect(quick.late), [])

      const server = api({ fast: Effect.succeed("Fast"), slow: after("300 millis", "Slow") })
      const prerendered = yield* flushed(
        HtmlServer.renderToStream(Page, {}, rendered).pipe(
          Effect.provide(server.layer),
          Effect.provideService(HtmlServer.Static, true)
        )
      )
      assert.strictEqual(prerendered.state["~static"], true)
      assert.strictEqual(prerendered.state["~pending"], undefined)
      assert.deepStrictEqual(yield* Stream.runCollect(prerendered.late), [])
      assert.deepStrictEqual(server.interrupted, ["slow"])
    }))

  it.effect("ends at the deadline, counted from the start, and the Scope interrupts what is left", () =>
    Effect.gen(function*() {
      const server = api({ fast: after("300 millis", "Fast"), slow: Effect.never })
      const scope = yield* Scope.make()
      const page = yield* flushed(
        HtmlServer.renderToStream(Page, {}, { budget: "100 millis", deadline: "1 second" }).pipe(
          Effect.provide(server.layer),
          Scope.provide(scope)
        )
      )
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("899 millis")
      assert.strictEqual(fiber.pollUnsafe(), undefined)
      yield* TestClock.adjust("1 millis")
      yield* Fiber.join(fiber)
      assert.strictEqual(out.length, 1)
      assert.deepStrictEqual(server.interrupted, [])
      yield* Scope.close(scope, Exit.void)
      assert.deepStrictEqual(server.interrupted, ["slow"])
    }))

  it.effect("interrupts the fetches when its Scope closes, though nothing ran `late`", () =>
    Effect.gen(function*() {
      const server = api({ fast: Effect.succeed("Fast"), slow: after("1 minute", "Slow") })
      const scope = yield* Scope.make()
      yield* flushed(
        HtmlServer.renderToStream(Page, {}, rendered).pipe(Effect.provide(server.layer), Scope.provide(scope))
      )
      assert.deepStrictEqual(server.interrupted, [])
      yield* Scope.close(scope, Exit.void)
      assert.deepStrictEqual(server.interrupted, ["slow"])
    }))

  it.effect("leaves a query to the client when its Layer closes with the render", () =>
    Effect.gen(function*() {
      class GetOwn extends Query.Service<GetOwn>()("GetOwn", { success: Schema.String, staleTime: 0 }) {
        static readonly layer = this.toLayer(() => after("300 millis", "Own").pipe(Effect.orDie))
      }
      const Own = Html.component({
        name: "Own",
        model: Schema.Null,
        message: Schema.Never,
        queries: { own: { query: GetOwn, args: () => ({}) } }
      }).make({ init: () => null, update: ($) => $.model, view: (h) => h.p("Own") })
      const closed = yield* flushed(
        HtmlServer.renderToStream(Own, {}, rendered).pipe(Effect.provide(GetOwn.layer))
      )
      assert.deepStrictEqual((yield* Stream.runCollect(closed.late)).map(payload), [["GetOwn", ["{}"]]])
      const open = yield* flushed(
        HtmlServer.renderToStream(Own, {}, rendered).pipe(provideScoped(GetOwn.layer))
      )
      const { fiber, out } = yield* collect(open.late)
      yield* TestClock.adjust("200 millis")
      yield* Fiber.join(fiber)
      assert.deepStrictEqual((payload(out[0]!) as any)[1].slice(0, 3), ["{}", 0, "Own"])
    }))

  it.effect("sends a typed Failure, and only the key of a fetch that died", () =>
    Effect.gen(function*() {
      const server = api({
        fast: Effect.andThen(Effect.sleep("300 millis"), Effect.fail("gone")),
        slow: Effect.andThen(Effect.sleep("300 millis"), Effect.die("boom"))
      })
      const page = yield* flushed(HtmlServer.renderToStream(Page, {}, rendered).pipe(Effect.provide(server.layer)))
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("200 millis")
      yield* Fiber.join(fiber)
      const chunks = out.map((part) => (payload(part) as any)[1])
      assert.deepStrictEqual(chunks[0].slice(0, 3), ["{\"id\":\"fast\"}", 1, ["gone"]])
      assert.deepStrictEqual(chunks[1], ["{\"id\":\"slow\"}"])
      // The page had been sent by then.
      assert.deepStrictEqual(page.failures, [])
    }))

  it.effect("never sends a redacted or a server: false query late", () =>
    Effect.gen(function*() {
      const fetched: Array<string> = []
      const slowly = <A>(name: string, value: A) =>
        Effect.suspend(() => {
          fetched.push(name)
          return Effect.as(Effect.sleep("300 millis"), value)
        })
      class GetSecret extends Query.Service<GetSecret>()("GetSecret", {
        success: Schema.Redacted(Schema.String),
        staleTime: 0
      }) {
        static readonly layer = this.toLayer(() => slowly("secret", null as never))
      }
      class GetPresence extends Query.Service<GetPresence>()("GetPresence", {
        success: Schema.String,
        staleTime: 0,
        server: false
      }) {
        static readonly layer = this.toLayer(() => slowly("presence", "here"))
      }
      const Private = Html.component({
        name: "Private",
        model: Schema.Null,
        message: Schema.Never,
        queries: { presence: { query: GetPresence, args: () => ({}) }, secret: { query: GetSecret, args: () => ({}) } }
      }).make({ init: () => null, update: ($) => $.model, view: (h) => h.p("Private") })
      const page = yield* flushed(
        HtmlServer.renderToStream(Private, {}, rendered).pipe(Effect.provide([GetSecret.layer, GetPresence.layer]))
      )
      assert.deepStrictEqual(fetched, ["secret"])
      assert.strictEqual(page.state["~pending"], undefined)
      assert.deepStrictEqual(yield* Stream.runCollect(page.late), [])
    }))

  it.effect("leaves the tree as it was sent: a Layer that is ready later starts nothing", () =>
    Effect.gen(function*() {
      const server = api({ fast: after("300 millis", "Fast"), slow: after("300 millis", "Slow") })
      const inits: Array<string> = []
      class Later extends Context.Service<Later, string>()("test/Later") {}
      const Child = Html.component({
        name: "Child",
        model: Schema.Null,
        message: Schema.Never,
        queries: { item: { query: GetItem, args: () => ({ id: "fast" }) } }
      }).make({
        init: () => {
          inits.push("Child")
          return null
        },
        update: ($) => $.model,
        view: (h) => h.p(text(h.queries.item))
      }).pipe(
        Component.provide(
          Layer.merge(GetItem.layer, Layer.effect(Later, Effect.as(Effect.sleep("300 millis"), "ready")))
        )
      )
      const Parent = Html.component({
        name: "Parent",
        model: Schema.Null,
        message: Schema.Never,
        queries: { item: { query: GetItem, args: () => ({ id: "slow" }) } }
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.div(Child(h, { props: {} }), h.p(text(h.queries.item)))
      }).pipe(Component.provide(GetItem.layer))
      const page = yield* flushed(HtmlServer.renderToStream(Parent, {}, rendered).pipe(Effect.provide(server.layer)))
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("1 minute")
      yield* Fiber.join(fiber)
      assert.strictEqual(out.length, 1)
      assert.deepStrictEqual(server.started, ["slow"])
      assert.deepStrictEqual(inits, ["Child"])
    }))

  it.effect("escapes a result that would end its script, and the root's key", () =>
    Effect.gen(function*() {
      const hostile = "</script><script>alert(1)</script><!-- \u2028\u2029"
      const server = api({ fast: Effect.succeed("Fast"), slow: after("300 millis", hostile) })
      const page = yield* flushed(
        HtmlServer.renderToStream(Page, {}, { ...rendered, key: "\"><img>" }).pipe(Effect.provide(server.layer))
      )
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("200 millis")
      yield* Fiber.join(fiber)
      assert.notMatch(out[0]!.slice(1, -"</script>".length), /[<\u2028\u2029]/)
      const parsed = document.createElement("div")
      parsed.innerHTML = out[0]!
      assert.strictEqual(parsed.childNodes.length, 1)
      assert.strictEqual(JSON.parse(parsed.textContent!)[1][2], hostile)
    }))
})

describe("HtmlHydrate on a streamed page", { concurrent: false }, () => {
  /** A page in `document` whose response is still open, and what the server sends into it. */
  const opened = Effect.fnUntraced(function*(
    html: string
  ) {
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
      const script = holder.content.firstElementChild!
      document.body.appendChild(script)
      return script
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
    const page = yield* flushed(HtmlServer.renderToStream(Page, {}, rendered).pipe(Effect.provide(server.layer)))
    const { fiber, out } = yield* collect(page.late)
    yield* TestClock.adjust("200 millis")
    yield* Fiber.join(fiber)
    return {
      html: page.html,
      state: JSON.parse(HtmlServer.serializeState(page.state)) as typeof page.state,
      chunk: out[0]!
    }
  })

  const hydrated = Effect.fnUntraced(function*(page: Effect.Success<ReturnType<typeof served>>, answers = {
    fast: Effect.succeed("Client fast"),
    slow: Effect.succeed("Client slow")
  } as Record<string, Answer>) {
    const client = api(answers)
    const body = yield* opened(page.html)
    const hydrate = HtmlHydrate.hydrateEffect(Page, {}, body.app, page.state).pipe(Effect.provide(client.layer))
    return { ...body, client, hydrate }
  })

  it.effect("shows a result as it arrives, without a fetch, on the nodes the server sent", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const { append, client, hydrate } = yield* hydrated(page)
      const node = document.getElementById("slow")
      yield* hydrate
      yield* quiet
      assert.strictEqual(shown("fast"), "Fast")
      assert.strictEqual(shown("slow"), "loading")
      append(page.chunk)
      yield* eventually(() => assert.strictEqual(shown("slow"), "Slow"))
      assert.strictEqual(document.getElementById("slow"), node)
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("adopts the server's nodes before it shows a result that was in the page already", () =>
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

  it.effect("waits for the rest of a chunk the parser has only part of", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("a ] b"))
      const { append, client, hydrate } = yield* hydrated(page)
      yield* hydrate
      const [open, json] = [page.chunk.slice(0, page.chunk.indexOf(">") + 1), JSON.stringify(payload(page.chunk))]
      const cut = json.indexOf("] b") + 1
      const script = append(`${open}${json.slice(0, cut)}</script>`)
      yield* quiet
      assert.strictEqual(shown("slow"), "loading")
      script.firstChild!.nodeValue += json.slice(cut)
      yield* eventually(() => assert.strictEqual(shown("slow"), "a ] b"))
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("fetches a query once when the response ends without its result", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const { client, end, hydrate } = yield* hydrated(page)
      yield* hydrate
      yield* quiet
      assert.deepStrictEqual(client.started, [])
      end()
      yield* eventually(() => assert.strictEqual(shown("slow"), "Client slow"))
      assert.deepStrictEqual(client.started, ["slow"])
    }))

  it.effect("fetches a query once at the deadline when the connection was cut, and the page never finishes", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const state = { ...page.state, "~pending": { ...page.state["~pending"]!, deadline: 60 } }
      const { append, client, hydrate } = yield* hydrated({ ...page, state })
      yield* hydrate
      append(`${page.chunk.slice(0, -20)}</script>`)
      yield* quiet
      assert.deepStrictEqual(client.started, [])
      yield* eventually(() => assert.strictEqual(shown("slow"), "Client slow"))
      assert.deepStrictEqual(client.started, ["slow"])
    }))

  it.effect("fetches at once a query whose fetch died on the server, or whose result doesn't decode", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const [query, tuple] = payload(page.chunk) as [string, Array<unknown>]
      const open = page.chunk.slice(0, page.chunk.indexOf(">") + 1)
      for (const answer of [[tuple[0]], [tuple[0], 0, 42, 0]]) {
        yield* Effect.scoped(Effect.gen(function*() {
          const problems: Array<string> = []
          const { append, client, hydrate } = yield* hydrated(page)
          yield* hydrate.pipe(
            Effect.provideService(Query.Problems, (problem) => {
              problems.push(problem._tag)
            })
          )
          append(`${open}${JSON.stringify([query, answer])}</script>`)
          yield* eventually(() => assert.strictEqual(shown("slow"), "Client slow"))
          assert.deepStrictEqual(client.started, ["slow"])
          assert.deepStrictEqual(problems, answer.length === 1 ? [] : ["HydrationDecodeFailed"])
        }))
      }
    }))

  it.effect("shows a typed Failure", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.fail("gone"))
      const { append, client, hydrate } = yield* hydrated(page)
      yield* hydrate
      append(page.chunk)
      yield* eventually(() => assert.strictEqual(shown("slow"), "failed: gone"))
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("fetches a query invalidated while it waits, and ignores the late result", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const release = yield* Deferred.make<string>()
      const { append, client, hydrate } = yield* hydrated(page, { slow: Deferred.await(release) })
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

  it.effect("reports no fetch while a query waits, and one once it runs", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const { end, hydrate } = yield* hydrated(page)
      const root = yield* hydrate
      const fetches: Array<string> = []
      ;(root as any).cache.onFetch((event: { readonly logKey: string }) => fetches.push(event.logKey))
      yield* quiet
      assert.deepStrictEqual(fetches, [])
      end()
      yield* eventually(() => assert.strictEqual(shown("slow"), "Client slow"))
      assert.deepStrictEqual(fetches, ["{\"id\":\"slow\"}"])
    }))

  it.effect("stops reading the page when the root closes", () =>
    Effect.gen(function*() {
      const page = yield* served(Effect.succeed("Slow"))
      const { append, client, end, hydrate } = yield* hydrated(page)
      yield* Effect.scoped(hydrate)
      append(page.chunk)
      end()
      yield* quiet
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("gives each keyed root its own results", () =>
    Effect.gen(function*() {
      const one = api({ fast: Effect.succeed("Fast"), slow: after("300 millis", "One") })
      const page = yield* flushed(
        HtmlServer.renderToStream(Page, {}, { ...rendered, key: "a\"b" }).pipe(Effect.provide(one.layer))
      )
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("200 millis")
      yield* Fiber.join(fiber)
      const other = yield* served(Effect.succeed("Other"))
      const { append, client, hydrate } = yield* hydrated({ html: page.html, state: page.state, chunk: out[0]! })
      yield* hydrate
      append(other.chunk)
      yield* quiet
      assert.strictEqual(shown("slow"), "loading")
      append(out[0]!)
      yield* eventually(() => assert.strictEqual(shown("slow"), "One"))
      assert.deepStrictEqual(client.started, [])
    }))

  it.effect("sends an infinite query's first page, and loads the next from it", () =>
    Effect.gen(function*() {
      const pages: Array<string> = []
      class GetFeed extends Query.InfiniteService<GetFeed>()("GetFeed", {
        page: Schema.Struct({ items: Schema.Array(Schema.String), next: Schema.optional(Schema.Number) }),
        cursor: Schema.Number,
        items: (page) => page.items,
        key: (item) => item,
        next: (page) => Option.fromUndefinedOr(page.next),
        staleTime: "30 seconds"
      }) {}
      const feed = (side: string) =>
        GetFeed.toLayer((_, cursor) =>
          Effect.suspend(() => {
            const at = Option.getOrElse(cursor, () => 0)
            pages.push(`${side} ${at}`)
            return Effect.as(
              side === "server" ? Effect.sleep("300 millis") : Effect.void,
              { items: [`${side} ${at}`], next: at + 1 }
            )
          })
        )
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
            AsyncResult.isSuccess(h.queries.feed)
              ? h.queries.feed.value.items.join()
              : "loading"
          )
      })
      const page = yield* flushed(HtmlServer.renderToStream(Feed, {}, rendered).pipe(provideScoped(feed("server"))))
      const { fiber, out } = yield* collect(page.late)
      yield* TestClock.adjust("200 millis")
      yield* Fiber.join(fiber)
      const { app, append } = yield* opened(page.html)
      yield* HtmlHydrate.hydrateEffect(Feed, {}, app, page.state).pipe(provideScoped(feed("client")))
      append(out[0]!)
      yield* eventually(() => assert.strictEqual(shown("feed"), "server 0"))
      document.getElementById("feed")!.click()
      yield* eventually(() => assert.strictEqual(shown("feed"), "server 0,client 1"))
      assert.deepStrictEqual(pages, ["server 0", "client 1"])
    }))
})

describe("HtmlServer.document and streamDocument", () => {
  const page = (pending: boolean): HtmlServer.Rendered<unknown> => ({
    html: "<h1>Home</h1>",
    state: pending ? { "~pending": { deadline: 5000, queries: [["GetItem", "{}"]] } } : {},
    model: undefined,
    failures: [],
    head: "",
    htmlAttributes: "",
    bodyAttributes: ""
  })
  const template = (head: string) => `<html><head>${head}</head><body><div><!--app-html--></div></body></html>`

  it("moves module scripts after the state and makes them async, only while results are pending", () => {
    const entry = "<script type=\"module\" crossorigin src=\"/entry.js\"></script>"
    assert.include(HtmlServer.document(template(entry), page(false)), `<head>${entry}</head>`)
    const streamed = HtmlServer.document(template(entry), page(true))
    assert.include(streamed, "<head></head>")
    assert.include(
      streamed,
      "</script><script async type=\"module\" crossorigin src=\"/entry.js\"></script></body>"
    )
  })

  it("keeps the order of several module scripts, and leaves every other script where it is", () => {
    const kept = "<!-- <script type=\"module\" src=\"/old.js\"></script> --><script src=\"/classic.js\"></script>" +
      "<script nomodule src=\"/legacy.js\"></script><script data-type=\"module\">1</script>"
    const streamed = HtmlServer.document(
      template(
        `<script type=module src=/a.js></script>${kept}<script async type='module' data-x="a>b">import "/b.js"</script>`
      ),
      page(true)
    )
    assert.include(streamed, `<head>${kept}</head>`)
    assert.include(
      streamed,
      "</script><script async type=module src=/a.js></script>" +
        "<script async type='module' data-x=\"a>b\">import \"/b.js\"</script></body>"
    )
  })

  it.effect("puts late parts before the last </body>, or at the end without one", () =>
    Effect.gen(function*() {
      const late = Stream.make("1", "2")
      assert.deepStrictEqual(
        yield* Stream.runCollect(HtmlServer.streamDocument("<body></body><p></p></body></html>", late)),
        ["<body></body><p></p>", "1", "2", "</body></html>"]
      )
      assert.deepStrictEqual(yield* Stream.runCollect(HtmlServer.streamDocument("<h1>", late)), ["<h1>", "1", "2"])
    }))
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

  const serve = (slow: Answer, options?: { readonly static?: boolean }) => {
    const server = api({ slow })
    const pages = layerHttp(Root, {
      ...options,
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
    const { dispose, handler, interrupted, started } = serve(
      Effect.as(Effect.promise(() => new Promise<void>((resolve) => settle = resolve)), "Slow")
    )
    const response = await handler(new Request("http://localhost/"))
    assert.strictEqual(response.status, 200)
    assert.strictEqual(response.headers.get("content-type"), "text/html")
    const reader = response.body!.pipeThrough(new TextDecoderStream() as any).getReader()
    const first = (await reader.read()).value as string
    assert.include(first, "<p>loading</p>")
    assert.notInclude(first, "</body>")
    settle()
    let rest = ""
    for (let part = await reader.read(); !part.done; part = await reader.read()) rest += part.value
    assert.include(rest, "\"Slow\"")
    assert.match(rest, /<\/script><\/body><\/html>$/)
    assert.deepStrictEqual([started, interrupted], [["slow"], []])
    await dispose()
  })

  it("interrupts the fetch when the client goes away", async () => {
    for (const leave of ["abort", "cancel"] as const) {
      const { dispose, handler, interrupted } = serve(Effect.never)
      const client = new AbortController()
      const response = await handler(new Request("http://localhost/", { signal: client.signal }))
      const reader = response.body!.getReader()
      await reader.read()
      assert.deepStrictEqual(interrupted, [])
      if (leave === "abort") client.abort()
      else await reader.cancel()
      await vi.waitFor(() => assert.deepStrictEqual(interrupted, ["slow"]))
      await dispose()
    }
  })

  it("answers whole a page with nothing late, a static one and a HEAD request", async () => {
    const quick = serve(Effect.succeed("Quick"))
    const whole = await quick.handler(new Request("http://localhost/"))
    assert.isNotNull(whole.headers.get("content-length"))
    assert.include(await whole.text(), "<p>Quick</p>")
    await quick.dispose()

    const prerender = serve(Effect.never, { static: true })
    const page = await prerender.handler(new Request("http://localhost/"))
    assert.include(await page.text(), "<p>loading</p>")
    assert.deepStrictEqual(prerender.interrupted, ["slow"])
    await prerender.dispose()

    const head = serve(Effect.never)
    const answer = await head.handler(new Request("http://localhost/", { method: "HEAD" }))
    assert.strictEqual(await answer.text(), "")
    await vi.waitFor(() => assert.deepStrictEqual(head.interrupted, ["slow"]))
    await head.dispose()
  })
})
