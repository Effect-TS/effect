// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import {
  HttpApi,
  HttpApiClient,
  HttpApiClientError,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema
} from "effect/http-api"
import { AsyncResult } from "effect/reactivity"
import { Command, type Query, UiHttpApi } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { TestHost, TestQuery } from "effect/ui/testing"

class TodoNotFound extends Schema.TaggedError<TodoNotFound>()("TodoNotFound", { id: Schema.String }, {
  httpApiStatus: 404
}) {}
const Todo = Schema.Struct({ id: Schema.Int, title: Schema.String })

const Api = HttpApi.make("Api").add(
  HttpApiGroup.make("todos").add(
    HttpApiEndpoint.get("get", "/todos/:id", {
      params: { id: Schema.NumberFromString },
      success: Todo,
      error: [TodoNotFound, HttpApiError.UnauthorizedNoContent, HttpApiError.ForbiddenNoContent]
    }),
    HttpApiEndpoint.post("create", "/todos", { payload: Schema.Struct({ title: Schema.String }), success: Todo }),
    HttpApiEndpoint.get("list", "/lists/:list", {
      params: { list: Schema.String },
      query: { after: Schema.optional(Schema.NumberFromString) },
      success: Schema.Struct({ todos: Schema.Array(Todo), next: Schema.optional(Schema.Int) })
    })
  ),
  HttpApiGroup.make("root", { topLevel: true }).add(
    HttpApiEndpoint.get("health", "/health", { success: Schema.String })
  )
)

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const responses: Record<string, () => Response> = {
  "GET /v2/health": () => json("up", 200),
  "GET /v2/todos/1": () => json({ id: 1, title: "one" }, 200),
  "GET /v2/todos/2": () => json({ _tag: "TodoNotFound", id: "2" }, 404),
  "GET /v2/todos/3": () => new Response(null, { status: 401 }),
  "GET /v2/todos/4": () => new Response(null, { status: 403 }),
  "GET /v2/todos/5": () => json({ id: "s3cret" }, 200),
  "GET /v2/lists/inbox": () => json({ todos: [{ id: 1, title: "one" }], next: 1 }, 200),
  "GET /v2/lists/inbox?after=1": () => json({ todos: [{ id: 2, title: "two" }], next: 2 }, 200),
  "POST /v2/todos": () => json({ id: 9, title: "new" }, 200)
}

class TodosClient extends Context.Service<TodosClient, HttpApiClient.ForApi<typeof Api>>()("TodosClient") {
  static readonly layer = Layer.effect(
    TodosClient,
    HttpApiClient.make(Api, { baseUrl: "http://todos.internal:8080/v2" })
  ).pipe(Layer.provide(Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.succeed(HttpClientResponse.fromWeb(
        request,
        responses[`${request.method} ${url.pathname}${url.search}`]?.() ??
          new Response("upstream stack: s3cret", { status: 502 })
      ))
    )
  )))
}

class GetTodo extends UiHttpApi.QueryService<GetTodo>()("todos/GetTodo", {
  api: Api,
  client: TodosClient,
  group: "todos",
  endpoint: "get",
  staleTime: Infinity
}) {}

class Health extends UiHttpApi.QueryService<Health>()("Health", {
  api: Api,
  client: TodosClient,
  group: "root",
  endpoint: "health",
  staleTime: Infinity
}) {}

const show = (result: Query.Result<typeof GetTodo>) =>
  AsyncResult.matchWithError(result, {
    onInitial: () => "loading",
    onError: (error) =>
      error._tag === "TodoNotFound"
        ? `missing ${error.id}`
        : error instanceof HttpApiClientError.HttpApiClientError
        ? error.message
        : error._tag,
    onDefect: () => "defect",
    onSuccess: ({ value }) => value.title
  })

describe("UiHttpApi", () => {
  it.effect("a server render ships failed queries without the host or body, and the browser renders them alike", () => {
    const App = Html.component({
      name: "App",
      model: Schema.Struct({}),
      message: Schema.Never,
      queries: {
        health: { query: Health, args: () => ({}) },
        todos: { queryMany: GetTodo, args: () => [1, 2, 3, 4, 5, 6].map((id) => ({ params: { id } })) }
      }
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        h.ul(
          h.li(AsyncResult.isSuccess(h.queries.health) ? h.queries.health.value : "down"),
          h.queries.todos.map(({ args, result }) => h.li.key(String(args.params.id)).children(show(result)))
        )
    })
    return Effect.gen(function*() {
      const rendered = yield* ssr(App, {})
      const wire = HtmlServer.serializeState(rendered.state)
      assert.notInclude(wire, "todos.internal")
      assert.notInclude(wire, "s3cret")
      const text = ["up", "one", "missing 2", "Unauthorized", "Forbidden", "SchemaError", "DecodeError (502)"].join("")
      // The browser renders its decoded errors to the server's text, without fetching.
      assert.deepStrictEqual(rendered.root.frames(), [text])
      assert.deepStrictEqual(rendered.root.fetches(), [])
    }).pipe(
      Effect.provide(Layer.mergeAll(GetTodo.layer, Health.layer).pipe(Layer.provide(TodosClient.layer))),
      Effect.provide(TestHost.layer())
    )
  })

  it.effect("a server: false derived query stays off the server render and the client fetches it once", () => {
    class GetLiveHealth extends UiHttpApi.QueryService<GetLiveHealth>()("todos/LiveHealth", {
      api: Api,
      client: TodosClient,
      group: "root",
      endpoint: "health",
      staleTime: Infinity,
      server: false
    }) {}
    const App = Html.component({
      name: "App",
      model: Schema.Struct({}),
      message: Schema.Never,
      queries: {
        health: { query: Health, args: () => ({}) },
        live: { query: GetLiveHealth, args: () => ({}) }
      }
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        h.p(
          AsyncResult.isSuccess(h.queries.health) ? h.queries.health.value : h.queries.health._tag,
          " · ",
          AsyncResult.isSuccess(h.queries.live) ? h.queries.live.value : h.queries.live._tag
        )
    })
    return Effect.gen(function*() {
      const rendered = yield* ssr(App, {})
      assert.include(rendered.html, "<p>up · Initial</p>")
      assert.deepStrictEqual(Object.keys(rendered.state["~query"] ?? {}), ["Health"])
      assert.deepStrictEqual(rendered.misses, [])
      assert.deepStrictEqual(
        rendered.serverLog.filter((entry) => entry._tag === "FetchStarted").map((entry) => entry.query),
        ["Health"]
      )
      yield* TestHost.settle
      assert.strictEqual(rendered.container.querySelector("p")!.textContent, "up · up")
      assert.deepStrictEqual(
        rendered.root.fetches().map((entry) => [entry.query, entry.inWindow]),
        [["todos/LiveHealth", false]]
      )
    }).pipe(
      Effect.provide(Layer.mergeAll(Health.layer, GetLiveHealth.layer).pipe(Layer.provide(TodosClient.layer))),
      Effect.provide(TestHost.layer())
    )
  })

  it.effect("an infinite query sends the cursor, joins the pages and wraps a later page's failure", () => {
    class ListTodos extends UiHttpApi.InfiniteService<ListTodos>()("todos/ListTodos", {
      api: Api,
      client: TodosClient,
      group: "todos",
      endpoint: "list",
      args: { list: Schema.String },
      cursor: Schema.Int,
      request: ({ list }, cursor) => ({ params: { list }, query: { after: Option.getOrUndefined(cursor) } }),
      items: (page) => page.todos,
      key: (todo) => String(todo.id),
      next: (lastPage) => Option.fromUndefinedOr(lastPage.next),
      staleTime: Infinity
    }) {}
    const inbox = { list: "inbox" }
    return Effect.gen(function*() {
      yield* ListTodos.get(inbox)
      const { pages } = yield* ListTodos.loadMore(inbox)
      assert.deepStrictEqual(ListTodos.items(pages).map((todo) => todo.title), ["one", "two"])
      const error = yield* Effect.flip(ListTodos.loadMore(inbox))
      assert.instanceOf(error, HttpApiClientError.HttpApiClientError)
      assert.strictEqual(error.message, "DecodeError (502)")
    }).pipe(
      Effect.provide(Layer.merge(ListTodos.layer.pipe(Layer.provide(TodosClient.layer)), TestQuery.layer()))
    )
  })

  it.effect("a Command defined from an endpoint runs through Command.match and always decodes", () => {
    // A reused options object can carry `stream` past the types.
    const options = { api: Api, client: TodosClient, group: "todos", endpoint: "create", stream: true } as const
    class CreateTodo extends UiHttpApi.CommandService<CreateTodo>()("todos/CreateTodo", options) {}
    return Effect.gen(function*() {
      // Extra properties pass structural typing, so a response mode must not reach the client.
      const args = { payload: { title: "new" }, responseMode: "response-only" as const }
      const raw = CreateTodo.make(args)
      assert.strictEqual(raw._tag, "Effect")
      const command = raw.pipe(
        Command.match({ onSuccess: (todo) => todo.title, onFailure: (error) => error._tag })
      )
      assert.strictEqual(yield* command.effect, "new")
    }).pipe(Effect.provide(CreateTodo.layer.pipe(Layer.provide(TodosClient.layer))))
  })

  it("the error Schema encodes clientError to its type side and preserves HttpApiClientError", () => {
    class Auth extends HttpApiMiddleware.Service<Auth, { clientError: number }>()("Auth") {}
    const Secret = HttpApi.make("Secret").add(
      HttpApiGroup.make("g").add(HttpApiEndpoint.get("secret", "/secret", { success: Schema.String }).middleware(Auth))
    )
    const { error } = UiHttpApi.schemas({
      api: Secret,
      group: "g",
      endpoint: "secret",
      clientError: Schema.NumberFromString
    })
    assert.strictEqual(Schema.encodeUnknownSync(error)(1), 1)
    // A broad clientError doesn't swallow HttpApiClientError on the JSON round trip.
    const json = Schema.toCodecJson(
      UiHttpApi.schemas({ api: Secret, group: "g", endpoint: "secret", clientError: Schema.Unknown }).error
    )
    const decoded = Schema.decodeUnknownSync(json)(
      Schema.encodeUnknownSync(json)(new HttpApiClientError.HttpApiClientError({ kind: "DecodeError", status: 502 }))
    )
    assert.instanceOf(decoded, HttpApiClientError.HttpApiClientError)
    assert.strictEqual(decoded.message, "DecodeError (502)")
  })

  it("throws at definition for a missing endpoint, a streaming response or a payload without request", () => {
    const Other = HttpApi.make("Other").add(
      HttpApiGroup.make("files").add(
        HttpApiEndpoint.get("events", "/events", { success: HttpApiSchema.StreamNdjson({ schema: Todo }) }),
        HttpApiEndpoint.post("upload", "/upload", { payload: Schema.Struct({}).pipe(HttpApiSchema.asMultipart()) })
      )
    )
    const define = (endpoint: string, group = "files", options = {}) => () =>
      UiHttpApi.QueryService<never>()("X", {
        api: Other,
        client: TodosClient,
        group,
        endpoint,
        staleTime: 0,
        ...options
      } as never)
    assert.throws(define("events", "nope"), /Other has no group "nope"/)
    assert.throws(define("nope"), /group "files" has no endpoint "nope"/)
    assert.throws(define("events"), /files\.events has a streaming, Upgrade or WithHeaders response/)
    assert.throws(define("upload"), /upload has a multipart or streaming payload: pass args and request/)
    assert.throws(define("upload", "files", { args: {} }), /upload has args without a request function/)
  })
})
