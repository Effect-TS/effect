// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, Queue, Schema, Stream } from "effect"
import { HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { AsyncResult } from "effect/reactivity"
import { Rpc, type RpcClient, RpcClientError, RpcGroup, RpcMiddleware, RpcTest } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { Command, type Query, UiRpc } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { TestHost, TestQuery } from "effect/ui/testing"
import { WorkerError } from "effect/workers"

class TodoNotFound extends Schema.TaggedError<TodoNotFound>()("TodoNotFound", { id: Schema.Int }) {}
const Todo = Schema.Struct({ id: Schema.Int, title: Schema.String })
type Todo = typeof Todo.Type

const TodoRpcs = RpcGroup.make(
  Rpc.make("Health", { success: Schema.String }),
  Rpc.make("GetTodo", { payload: { id: Schema.Int }, success: Todo, error: TodoNotFound }),
  Rpc.make("WatchTodo", { payload: { id: Schema.Int }, success: Todo, stream: true }),
  Rpc.make("Rename", { payload: { id: Schema.Int, title: Schema.String }, success: Todo }),
  Rpc.make("Echo", { payload: Schema.String, success: Schema.String })
)
type TodoRpcs = RpcGroup.Rpcs<typeof TodoRpcs>

class TodosClient extends Context.Service<
  TodosClient,
  RpcClient.RpcClient<TodoRpcs, RpcClientError.RpcClientError>
>()("TodosClient") {}

const clientError = (reason: RpcClientError.RpcClientError["reason"]) => new RpcClientError.RpcClientError({ reason })
const request = HttpClientRequest.get("http://todos.internal:8080/rpc")
const statusCodeError = (status: number) =>
  clientError(HttpClientError.HttpClientErrorSchema.fromHttpClientError(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.StatusCodeError({
        request,
        response: HttpClientResponse.fromWeb(request, new Response("upstream stack: s3cret", { status }))
      })
    })
  ))
const failures: Record<number, RpcClientError.RpcClientError> = {
  3: statusCodeError(502),
  4: clientError(new Socket.SocketCloseError({ code: 1011, closeReason: "s3cret" })),
  5: clientError(new RpcClientError.RpcClientDefect({ message: "s3cret", cause: new Error("s3cret") })),
  6: clientError(new WorkerError.WorkerSpawnError({ message: "s3cret", cause: new Error("s3cret") })),
  7: clientError(new Socket.SocketOpenError({ kind: "Unknown", status: 401, cause: new Error("s3cret") }))
}

class GetTodo extends UiRpc.QueryService<GetTodo>()("todos/GetTodo", {
  group: TodoRpcs,
  client: TodosClient,
  tag: "GetTodo",
  staleTime: Infinity
}) {}

class Health extends UiRpc.QueryService<Health>()("Health", {
  group: TodoRpcs,
  client: TodosClient,
  tag: "Health",
  staleTime: Infinity
}) {}

const show = (result: Query.Result<typeof GetTodo>) =>
  AsyncResult.matchWithError(result, {
    onInitial: () => "loading",
    onError: (error) => error._tag === "TodoNotFound" ? `missing ${error.id}` : error.message,
    onDefect: () => "defect",
    onSuccess: ({ value }) => value.title
  })

// A few macrotasks: lets every fiber the cache forked run.
const flush = Effect.promise(async () => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
})

describe("UiRpc", () => {
  it.effect("a server render ships failed queries without transport details, and the browser renders them alike", () => {
    const client = Layer.succeed(TodosClient, {
      Health: () => Effect.succeed("up"),
      GetTodo: ({ id }: { readonly id: number }) =>
        id === 1
          ? Effect.succeed({ id, title: "one" })
          : Effect.fail(id === 2 ? new TodoNotFound({ id }) : failures[id])
    } as any)
    const App = Html.component({
      name: "App",
      model: Schema.Struct({}),
      message: Schema.Never,
      queries: {
        health: { query: Health, args: () => ({}) },
        todos: { queryMany: GetTodo, args: () => [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id })) }
      }
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        h.ul(
          h.li(AsyncResult.isSuccess(h.queries.health) ? h.queries.health.value : "down"),
          h.queries.todos.map(({ args, result }) => h.li.key(String(args.id)).children(show(result)))
        )
    })
    return Effect.gen(function*() {
      const rendered = yield* ssr(App, {})
      const wire = HtmlServer.serializeState(rendered.state)
      assert.notInclude(wire, "todos.internal")
      assert.notInclude(wire, "s3cret")
      const text = [
        "up",
        "one",
        "missing 2",
        "StatusCodeError (502)",
        "SocketCloseError (1011)",
        "RpcClientDefect",
        "WorkerSpawnError",
        "SocketOpenError (401)"
      ].join("")
      // The browser renders its decoded errors to the server's text, without fetching.
      assert.deepStrictEqual(rendered.root.frames(), [text])
      assert.deepStrictEqual(rendered.root.fetches(), [])
    }).pipe(
      Effect.provide(Layer.mergeAll(GetTodo.layer, Health.layer).pipe(Layer.provide(client))),
      Effect.provide(TestHost.layer())
    )
  })

  it.effect("a server: false derived query stays off the server render and the client fetches it once", () => {
    const client = Layer.succeed(TodosClient, {
      Health: () => Effect.succeed("up"),
      Echo: (text: string) => Effect.succeed(text)
    } as any)
    class LiveEcho extends UiRpc.QueryService<LiveEcho>()("todos/LiveEcho", {
      group: TodoRpcs,
      client: TodosClient,
      tag: "Echo",
      staleTime: Infinity,
      server: false
    }) {}
    const App = Html.component({
      name: "App",
      model: Schema.Struct({}),
      message: Schema.Never,
      queries: {
        health: { query: Health, args: () => ({}) },
        live: { query: LiveEcho, args: () => ({ payload: "live" }) }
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
      assert.strictEqual(rendered.container.querySelector("p")!.textContent, "up · live")
      assert.deepStrictEqual(
        rendered.root.fetches().map((entry) => [entry.query, entry.inWindow]),
        [["todos/LiveEcho", false]]
      )
    }).pipe(
      Effect.provide(Layer.mergeAll(Health.layer, LiveEcho.layer).pipe(Layer.provide(client))),
      Effect.provide(TestHost.layer())
    )
  })

  it.effect("a flat client receives the payload and the request's headers, ignoring a reused stream option", () => {
    class Flat extends Context.Service<Flat, RpcClient.RpcClient.Flat<TodoRpcs>>()("Flat") {}
    class Echo extends UiRpc.QueryService<Echo>()("Echo", {
      group: TodoRpcs,
      client: Flat,
      tag: "Echo",
      staleTime: Infinity
    }) {}
    // A reused options object can carry `stream` past the types.
    const options = { group: TodoRpcs, client: Flat, tag: "Rename", stream: true } as const
    class Rename extends UiRpc.CommandService<Rename>()("todos/Rename", {
      ...options,
      runGroup: ["id"],
      request: (payload) => ({ payload, headers: { "accept-language": "en" } })
    }) {}
    const handlers = TodoRpcs.toLayer({
      Health: () => Effect.die("unused"),
      GetTodo: () => Effect.die("unused"),
      WatchTodo: () => Stream.die("unused"),
      Rename: ({ id, title }, { headers }) => Effect.succeed({ id, title: `${title} (${headers["accept-language"]})` }),
      Echo: (text) => Effect.succeed(text)
    })
    return Effect.gen(function*() {
      assert.strictEqual(yield* Echo.get({ payload: "hi" }), "hi")
      const command = Rename.make({ id: 1, title: "milk" }).pipe(
        Command.match({ onSuccess: (todo) => todo.title, onFailure: (error) => error._tag })
      )
      assert.strictEqual(yield* command.effect, "milk (en)")
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Echo.layer, Rename.layer, TestQuery.layer()).pipe(
          Layer.provide(Layer.effect(Flat, RpcTest.makeClient(TodoRpcs, { flatten: true }))),
          Layer.provide(handlers)
        )
      )
    )
  })

  it.effect("passes struct and class payloads as given, and keeps a struct payload's checks in args", () => {
    class Range extends Schema.Class<Range>("Range")({ from: Schema.Int, to: Schema.Int }) {}
    const Rpcs = RpcGroup.make(
      Rpc.make("Find", {
        payload: { title: Schema.String, done: Schema.optionalKey(Schema.Boolean) },
        success: Schema.String
      }),
      Rpc.make("Count", { payload: Range, success: Schema.String }),
      Rpc.make("Span", {
        payload: Schema.Struct({ from: Schema.Int, to: Schema.Int }).check(
          Schema.makeFilter(({ from, to }) => from <= to || "from after to")
        ),
        success: Schema.Int
      })
    )
    class Client extends Context.Service<
      Client,
      RpcClient.FromGroup<typeof Rpcs, RpcClientError.RpcClientError>
    >()("Client") {}
    const target = { group: Rpcs, client: Client, staleTime: Infinity } as const
    class Find extends UiRpc.QueryService<Find>()("Find", { ...target, tag: "Find" }) {}
    class Count extends UiRpc.QueryService<Count>()("Count", { ...target, tag: "Count" }) {}
    const handlers = Rpcs.toLayer({
      Find: (payload) => Effect.succeed(JSON.stringify(payload)),
      Count: (range) => Effect.succeed(`${range instanceof Range} ${range.to - range.from}`),
      Span: () => Effect.die("unused")
    })
    return Effect.gen(function*() {
      assert.strictEqual(yield* Find.get({ title: "milk" }), `{"title":"milk"}`)
      assert.strictEqual(yield* Count.get({ from: 1, to: 3 }), "true 2")
      assert.isFalse(Schema.is(UiRpc.schemas({ group: Rpcs, tag: "Span" }).args)({ from: 3, to: 1 }))
    }).pipe(
      Effect.provide(
        Layer.mergeAll(Find.layer, Count.layer, TestQuery.layer()).pipe(
          Layer.provide(Layer.effect(Client, RpcTest.makeClient(Rpcs))),
          Layer.provide(handlers)
        )
      )
    )
  })

  it.effect("an infinite query sends the cursor and joins the pages", () => {
    const Rpcs = RpcGroup.make(
      Rpc.make("ListTodos", {
        payload: { list: Schema.String, after: Schema.optional(Schema.Int) },
        success: Schema.Struct({ todos: Schema.Array(Todo), next: Schema.optional(Schema.Int) })
      })
    )
    class Client extends Context.Service<
      Client,
      RpcClient.FromGroup<typeof Rpcs, RpcClientError.RpcClientError>
    >()("Client") {}
    class ListTodos extends UiRpc.InfiniteService<ListTodos>()("todos/ListTodos", {
      group: Rpcs,
      client: Client,
      tag: "ListTodos",
      args: { list: Schema.String },
      cursor: Schema.Int,
      request: ({ list }, cursor) => ({ payload: { list, after: Option.getOrUndefined(cursor) } }),
      items: (page) => page.todos,
      key: (todo) => String(todo.id),
      next: (lastPage) => Option.fromUndefinedOr(lastPage.next),
      staleTime: Infinity
    }) {}
    const handlers = Rpcs.toLayer({
      ListTodos: ({ after, list }) =>
        Effect.succeed(
          after === undefined
            ? { todos: [{ id: 1, title: `${list} one` }], next: 1 }
            : { todos: [{ id: after + 1, title: `${list} two` }] }
        )
    })
    const inbox = { list: "inbox" }
    return Effect.gen(function*() {
      yield* ListTodos.get(inbox)
      const { pages } = yield* ListTodos.loadMore(inbox)
      assert.deepStrictEqual(ListTodos.items(pages), [{ id: 1, title: "inbox one" }, { id: 2, title: "inbox two" }])
    }).pipe(
      Effect.provide(
        Layer.merge(ListTodos.layer, TestQuery.layer()).pipe(
          Layer.provide(Layer.effect(Client, RpcTest.makeClient(Rpcs))),
          Layer.provide(handlers)
        )
      )
    )
  })

  it.effect("a stream reconnects after a dropped connection with growing backoff, and stores other failures", () => {
    const opened: Array<Queue.Queue<Todo, RpcClientError.RpcClientError | Cause.Done>> = []
    const bufferSizes: Array<number> = []
    const client = Layer.succeed(TodosClient, {
      WatchTodo: (_: unknown, { streamBufferSize }: { readonly streamBufferSize: number }) => {
        bufferSizes.push(streamBufferSize)
        return Stream.callback<Todo, RpcClientError.RpcClientError>((queue) => Effect.sync(() => opened.push(queue)))
      }
    } as any)
    class WatchTodo extends UiRpc.StreamService<WatchTodo>()("todos/WatchTodo", {
      group: TodoRpcs,
      client: TodosClient,
      tag: "WatchTodo",
      request: (payload) => ({ payload, streamBufferSize: 1 })
    }) {}
    const drop = failures[4]
    const advance = (millis: number) => flush.pipe(Effect.andThen(TestClock.adjust(millis)), Effect.andThen(flush))
    return Effect.gen(function*() {
      const seen: Array<string> = []
      yield* Effect.forkScoped(Stream.runForEach(WatchTodo.changes({ id: 1 }), (result) =>
        Effect.sync(() =>
          seen.push(
            AsyncResult.isSuccess(result) ? result.value.title + (result.waiting ? " waiting" : "") : result._tag
          )
        )))
      yield* flush
      Queue.offerUnsafe(opened[0], { id: 1, title: "v1" })
      yield* flush
      Queue.failCauseUnsafe(opened[0], Cause.fail(drop))
      yield* advance(499)
      assert.strictEqual(opened.length, 1)
      yield* advance(1)
      // A connection dropping right after its first element waits longer.
      Queue.offerUnsafe(opened[1], { id: 1, title: "v2" })
      yield* flush
      Queue.failCauseUnsafe(opened[1], Cause.fail(drop))
      yield* advance(500)
      assert.strictEqual(opened.length, 2)
      yield* advance(250)
      // One that lasted 30 seconds starts over.
      Queue.offerUnsafe(opened[2], { id: 1, title: "v3" })
      yield* advance(30_000)
      Queue.failCauseUnsafe(opened[2], Cause.fail(drop))
      yield* advance(500)
      assert.strictEqual(opened.length, 4)
      // A status code failure that lost its status isn't retried.
      Queue.failCauseUnsafe(
        opened[3],
        Cause.fail(clientError(new HttpClientError.HttpClientErrorSchema({ kind: "StatusCodeError" })))
      )
      yield* advance(5000)
      assert.strictEqual(opened.length, 4)
      assert.deepStrictEqual(seen, ["v1", "v1 waiting", "v2", "v2 waiting", "v3", "v3 waiting", "Failure"])

      const failed = yield* Effect.forkScoped(WatchTodo.get({ id: 2 }))
      yield* flush
      Queue.failCauseUnsafe(opened[4], Cause.fail(drop))
      const exit = yield* Fiber.await(failed)
      assert.deepStrictEqual(exit, Exit.fail(new UiRpc.UiRpcError({ kind: "SocketCloseError", code: 1011 })))
      yield* advance(5000)
      assert.strictEqual(opened.length, 5)

      // A defect alongside a dropped connection reaches the watcher instead of reconnecting.
      const watcher = yield* Effect.forkScoped(Stream.runDrain(WatchTodo.changes({ id: 3 })))
      yield* flush
      Queue.offerUnsafe(opened[5], { id: 3, title: "v1" })
      yield* flush
      Queue.failCauseUnsafe(opened[5], Cause.combine(Cause.fail(drop), Cause.die("boom")))
      yield* advance(5000)
      const watched = watcher.pollUnsafe()
      assert.isTrue(watched !== undefined && Exit.isFailure(watched) && Cause.hasDies(watched.cause))
      assert.strictEqual(opened.length, 6)
      assert.deepStrictEqual(bufferSizes, [1, 1, 1, 1, 1, 1])
    }).pipe(Effect.provide(Layer.merge(WatchTodo.layer.pipe(Layer.provide(client)), TestQuery.layer())))
  })

  it("the error Schema includes middleware errors and keeps UiRpcError ahead of a broad clientError", () => {
    class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}
    class Auth extends RpcMiddleware.Service<Auth, { clientError: string }>()("Auth", {
      error: Unauthorized,
      requiredForClient: true
    }) {}
    const Secret = RpcGroup.make(Rpc.make("Secret", { success: Schema.String })).middleware(Auth)
    const json = Schema.toCodecJson(UiRpc.schemas({ group: Secret, tag: "Secret", clientError: Schema.Unknown }).error)
    const roundTrip = (error: unknown) => Schema.decodeUnknownSync(json)(Schema.encodeUnknownSync(json)(error))
    assert.instanceOf(roundTrip(new Unauthorized()), Unauthorized)
    const decoded = roundTrip(new UiRpc.UiRpcError({ kind: "StatusCodeError", status: 502 }))
    assert.instanceOf(decoded, UiRpc.UiRpcError)
    assert.strictEqual((decoded as UiRpc.UiRpcError).message, "StatusCodeError (502)")
  })

  it("throws at definition for a missing tag, the wrong kind of RPC or args without request", () => {
    const define = (service: typeof UiRpc.QueryService, tag: string, options = {}) => () =>
      service<never>()("X", { group: TodoRpcs, client: TodosClient, tag, staleTime: 0, ...options } as never)
    assert.throws(define(UiRpc.QueryService, "Nope"), /the group has no RPC "Nope"/)
    assert.throws(
      define(UiRpc.QueryService, "WatchTodo"),
      /WatchTodo is a streaming RPC, which only a StreamService can hold/
    )
    assert.throws(define(UiRpc.StreamService as never, "GetTodo"), /GetTodo isn't a streaming RPC/)
    assert.throws(define(UiRpc.QueryService, "GetTodo", { args: {} }), /GetTodo has args without a request function/)
  })
})
