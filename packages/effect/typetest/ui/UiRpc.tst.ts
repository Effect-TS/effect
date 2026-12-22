import { Context, type Effect, type Layer, Option, Schema, type Stream } from "effect"
import type { AsyncResult } from "effect/reactivity"
import { Rpc, type RpcClient, type RpcClientError, RpcGroup, RpcMiddleware } from "effect/rpc"
import { type Command, type Query, UiRpc } from "effect/ui"
import { describe, expect, it } from "tstyche"

class TodoNotFound extends Schema.TaggedError<TodoNotFound>()("TodoNotFound", {}) {}
class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {}) {}
class TokenMissing extends Schema.TaggedError<TokenMissing>()("TokenMissing", {}) {}
class Auth extends RpcMiddleware.Service<Auth, { clientError: TokenMissing }>()("Auth", {
  error: Unauthorized,
  requiredForClient: true
}) {}
const Todo = Schema.Struct({ id: Schema.Int, title: Schema.String })
type Todo = typeof Todo.Type

const TodoRpcs = RpcGroup.make(
  Rpc.make("Health", { success: Schema.String }),
  Rpc.make("GetTodo", {
    payload: { id: Schema.NumberFromString, full: Schema.optionalKey(Schema.Boolean) },
    success: Todo,
    error: TodoNotFound
  }),
  Rpc.make("ListTodos", {
    payload: { list: Schema.String, after: Schema.optional(Schema.Int) },
    success: Schema.Struct({ todos: Schema.Array(Todo), next: Schema.optional(Schema.Int) })
  }),
  Rpc.make("Echo", { payload: Schema.NumberFromString, success: Schema.String }),
  Rpc.make("WatchTodo", { payload: { id: Schema.Int }, success: Todo, error: TodoNotFound, stream: true })
).add(Rpc.make("Secret", { success: Schema.String }).middleware(Auth))

class TodosClient extends Context.Service<
  TodosClient,
  RpcClient.FromGroup<typeof TodoRpcs, RpcClientError.RpcClientError>
>()("TodosClient") {}
class FlatClient extends Context.Service<
  FlatClient,
  RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof TodoRpcs>>
>()("FlatClient") {}

const target = { group: TodoRpcs, client: TodosClient } as const

describe("QueryService", () => {
  it("derives args from a void, struct or other payload, with decoded types", () => {
    class Health extends UiRpc.QueryService<Health>()("Health", { ...target, tag: "Health", staleTime: 0 }) {}
    class GetTodo extends UiRpc.QueryService<GetTodo>()("GetTodo", {
      ...target,
      tag: "GetTodo",
      refetchOnVisibility: false,
      failureStaleTime: (failure) => {
        expect(failure).type.toBe<AsyncResult.Failure<Todo, TodoNotFound | UiRpc.UiRpcError>>()
        return "10 seconds"
      },
      staleTime: (success, args) => {
        expect(success.value).type.toBe<{ readonly id: number; readonly title: string }>()
        expect(args).type.toBe<{ readonly id: number; readonly full?: boolean }>()
        return 0
      }
    }) {}
    class Echo
      extends UiRpc.QueryService<Echo>()("Echo", { group: TodoRpcs, client: FlatClient, tag: "Echo", staleTime: 0 })
    {}
    expect(Health.get).type.toBe<
      (args: {}) => Effect.Effect<string, UiRpc.UiRpcError, Health | Query.Cache>
    >()
    expect(GetTodo.get).type.toBe<
      (args: { readonly id: number; readonly full?: boolean }) => Effect.Effect<
        { readonly id: number; readonly title: string },
        TodoNotFound | UiRpc.UiRpcError,
        GetTodo | Query.Cache
      >
    >()
    expect(Echo.get).type.toBe<
      (args: { readonly payload: number }) => Effect.Effect<string, UiRpc.UiRpcError, Echo | Query.Cache>
    >()
    expect(GetTodo.layer).type.toBe<Layer.Layer<GetTodo, never, TodosClient>>()
  })

  it("rejects an unknown or streaming RPC, and args without request", () => {
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", { ...target, tag: "Nope", staleTime: 0 })
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", { ...target, tag: "WatchTodo", staleTime: 0 })
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      tag: "GetTodo",
      args: { id: Schema.Number },
      staleTime: 0
    })
  })

  it("requires a clientError Schema that covers the middleware's client error", () => {
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", { ...target, tag: "Secret", staleTime: 0 })
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      tag: "Secret",
      clientError: TodoNotFound,
      staleTime: 0
    })
    expect(UiRpc.schemas({ group: TodoRpcs, tag: "Secret", clientError: TokenMissing }).error.Type)
      .type.toBe<Unauthorized | TokenMissing | UiRpc.UiRpcError>()
  })
})

describe("client", () => {
  it("accepts an object or flat client for a larger group, and rejects one for another group", () => {
    const Todos = RpcGroup.make(Rpc.make("GetTodo", { payload: { id: Schema.Int }, success: Todo }))
    const Other = RpcGroup.make(Rpc.make("GetTodo", { payload: { id: Schema.String }, success: Todo }))
    class OtherFlat extends Context.Service<
      OtherFlat,
      RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof Other>, RpcClientError.RpcClientError>
    >()("OtherFlat") {}
    class OtherClient extends Context.Service<
      OtherClient,
      RpcClient.FromGroup<typeof Other, RpcClientError.RpcClientError>
    >()("OtherClient") {}
    const Big = Todos.merge(RpcGroup.make(Rpc.make("Health", { success: Schema.String })))
    class BigFlat extends Context.Service<BigFlat, RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof Big>>>()("BigFlat") {}
    class BigClient extends Context.Service<
      BigClient,
      RpcClient.FromGroup<typeof Big, RpcClientError.RpcClientError>
    >()("BigClient") {}
    const options = { group: Todos, tag: "GetTodo", staleTime: 0 } as const
    expect(UiRpc.QueryService<never>()).type.toBeCallableWith("X", { ...options, client: BigFlat })
    expect(UiRpc.QueryService<never>()).type.toBeCallableWith("X", { ...options, client: BigClient })
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", { ...options, client: OtherFlat })
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", { ...options, client: OtherClient })
  })

  it("rejects a client needing services the layer doesn't require", () => {
    class Tenant extends Context.Service<Tenant, string>()("Tenant") {}
    class TenantClient extends Context.Service<
      TenantClient,
      { readonly Health: () => Effect.Effect<string, RpcClientError.RpcClientError, Tenant> }
    >()("TenantClient") {}
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", {
      group: TodoRpcs,
      client: TenantClient,
      tag: "Health",
      staleTime: 0
    })
  })
})

describe("InfiniteService", () => {
  it("infers page, item, cursor and layer, requires request, and rejects a streaming RPC", () => {
    class ListTodos extends UiRpc.InfiniteService<ListTodos>()("ListTodos", {
      ...target,
      tag: "ListTodos",
      args: { list: Schema.String },
      cursor: Schema.Int,
      request: ({ list }, cursor) => {
        expect(cursor).type.toBe<Option.Option<number>>()
        return { payload: { list, after: Option.getOrUndefined(cursor) } }
      },
      items: (page) => page.todos,
      key: (todo) => String(todo.id),
      next: (lastPage) => Option.fromUndefinedOr(lastPage.next),
      staleTime: 0,
      server: false
    }) {}
    expect(ListTodos.loadMore).type.toBe<
      (args: { readonly list: string }) => Effect.Effect<
        Query.LoadedMore<{ readonly todos: ReadonlyArray<Todo>; readonly next?: number | undefined }>,
        UiRpc.UiRpcError,
        ListTodos | Query.Cache
      >
    >()
    expect(ListTodos.items([])).type.toBe<ReadonlyArray<Todo>>()
    expect(ListTodos.layer).type.toBe<Layer.Layer<ListTodos, never, TodosClient>>()

    const options = {
      ...target,
      cursor: Schema.Int,
      items: () => [],
      key: () => "",
      next: () => Option.none(),
      staleTime: 0
    } as const
    const request = () => ({ payload: { list: "inbox" } })
    expect(UiRpc.InfiniteService<never>()).type.toBeCallableWith("X", { ...options, tag: "ListTodos", request })
    expect(UiRpc.InfiniteService<never>()).type.not.toBeCallableWith("X", { ...options, tag: "ListTodos" })
    expect(UiRpc.InfiniteService<never>()).type.not.toBeCallableWith("X", {
      ...options,
      tag: "WatchTodo",
      request: () => ({ payload: { id: 1 } })
    })
  })
})

describe("StreamService", () => {
  it("derives the element and stream errors, and rejects a non-streaming RPC", () => {
    class WatchTodo extends UiRpc.StreamService<WatchTodo>()("WatchTodo", {
      ...target,
      tag: "WatchTodo",
      refetchOnConnectivity: false
    }) {}
    expect(WatchTodo.changes({ id: 1 })).type.toBe<
      Stream.Stream<
        AsyncResult.AsyncResult<Todo, TodoNotFound | UiRpc.UiRpcError>,
        never,
        WatchTodo | Query.Cache
      >
    >()
    expect(UiRpc.StreamService<never>()).type.not.toBeCallableWith("X", { ...target, tag: "GetTodo" })
  })

  it("rejects streamBufferSize from a non-streaming RPC's request", () => {
    expect(UiRpc.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      tag: "Health",
      staleTime: 0,
      request: () => ({ streamBufferSize: 1 })
    })
  })
})

describe("CommandService", () => {
  it("issues an Unmatched Command and groups runs by payload fields", () => {
    class GetTodo extends UiRpc.CommandService<GetTodo>()("GetTodo", {
      ...target,
      tag: "GetTodo",
      runGroup: ["id"],
      request: ({ id }) => ({ payload: { id }, headers: { "x-id": String(id) } })
    }) {}
    expect(GetTodo.make({ id: 1 })).type.toBe<
      Command.Unmatched<Todo, TodoNotFound | UiRpc.UiRpcError, GetTodo, "Effect">
    >()
    expect(UiRpc.CommandService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      tag: "GetTodo",
      runGroup: ["title"]
    })
  })
})
