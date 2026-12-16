// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Schema } from "effect"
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
import { Assert } from "effect/testing"
import { Command, type Query, UiHttpApi } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"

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
    HttpApiEndpoint.post("create", "/todos", { payload: Schema.Struct({ title: Schema.String }), success: Todo })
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
  "POST /v2/todos": () => json({ id: 9, title: "new" }, 200)
}

class TodosClient extends Context.Service<TodosClient, HttpApiClient.ForApi<typeof Api>>()("TodosClient") {
  static readonly layer = Layer.effect(
    TodosClient,
    HttpApiClient.make(Api, { baseUrl: "http://todos.internal:8080/v2" })
  ).pipe(Layer.provide(Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(
        request,
        responses[`${request.method} ${new URL(request.url).pathname}`]?.() ??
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
      Assert.notIncludes(wire, "todos.internal")
      Assert.notIncludes(wire, "s3cret")
      const text = ["up", "one", "missing 2", "Unauthorized", "Forbidden", "SchemaError", "DecodeError (502)"].join("")
      // The browser renders its decoded errors to the server's text, without fetching.
      Assert.equals(rendered.root.frames(), [text])
      Assert.equals(rendered.root.fetches(), [])
    }).pipe(
      Effect.provide(Layer.mergeAll(GetTodo.layer, Health.layer).pipe(Layer.provide(TodosClient.layer))),
      Effect.provide(TestHost.layer())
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
      Assert.strictEquals(raw._tag, "Effect")
      const command = raw.pipe(
        Command.match({ onSuccess: (todo) => todo.title, onFailure: (error) => error._tag })
      )
      Assert.strictEquals(yield* command.effect, "new")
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
    Assert.strictEquals(Schema.encodeUnknownSync(error)(1), 1)
    // A broad clientError doesn't swallow HttpApiClientError on the JSON round trip.
    const json = Schema.toCodecJson(
      UiHttpApi.schemas({ api: Secret, group: "g", endpoint: "secret", clientError: Schema.Unknown }).error
    )
    const decoded = Schema.decodeUnknownSync(json)(
      Schema.encodeUnknownSync(json)(new HttpApiClientError.HttpApiClientError({ kind: "DecodeError", status: 502 }))
    )
    Assert.instanceOf(decoded, HttpApiClientError.HttpApiClientError)
    Assert.strictEquals(decoded.message, "DecodeError (502)")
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
    Assert.match(Assert.throws(define("events", "nope"), Error).message, /Other has no group "nope"/)
    Assert.match(Assert.throws(define("nope"), Error).message, /group "files" has no endpoint "nope"/)
    Assert.match(
      Assert.throws(define("events"), Error).message,
      /files\.events has a streaming, Upgrade or WithHeaders response/
    )
    Assert.match(
      Assert.throws(define("upload"), Error).message,
      /upload has a multipart or streaming payload: pass args and request/
    )
    Assert.match(
      Assert.throws(define("upload", "files", { args: {} }), Error).message,
      /upload has args without a request function/
    )
  })
})
