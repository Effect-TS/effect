import { Context, type Effect, type Layer, Option, Schema } from "effect"
import {
  HttpApi,
  type HttpApiClient,
  type HttpApiClientError,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema
} from "effect/http-api"
import type { AsyncResult } from "effect/reactivity"
import { type Command, type Query, UiHttpApi } from "effect/ui"
import { describe, expect, it } from "tstyche"

class TodoNotFound extends Schema.TaggedError<TodoNotFound>()("TodoNotFound", {}, { httpApiStatus: 404 }) {}
class TokenMissing extends Schema.TaggedError<TokenMissing>()("TokenMissing", {}) {}
class Auth extends HttpApiMiddleware.Service<Auth, { clientError: TokenMissing }>()("Auth", {
  error: HttpApiError.UnauthorizedNoContent,
  requiredForClient: true
}) {}
const Todo = Schema.Struct({ id: Schema.Int, title: Schema.String })

const Api = HttpApi.make("Api").add(
  HttpApiGroup.make("todos").add(
    HttpApiEndpoint.get("get", "/todos/:id", {
      params: { id: Schema.NumberFromString },
      query: { full: Schema.optional(Schema.String) },
      success: Todo,
      error: TodoNotFound
    }),
    HttpApiEndpoint.get("list", "/lists/:list", {
      params: { list: Schema.String },
      query: { after: Schema.optional(Schema.NumberFromString) },
      success: Schema.Struct({ todos: Schema.Array(Todo), next: Schema.optional(Schema.Int) })
    }),
    HttpApiEndpoint.post("create", "/todos", { payload: Schema.Struct({ title: Schema.String }), success: Todo }),
    HttpApiEndpoint.post("upload", "/upload", { payload: Schema.Struct({}).pipe(HttpApiSchema.asMultipart()) }),
    HttpApiEndpoint.get("events", "/events", { success: HttpApiSchema.StreamNdjson({ schema: Todo }) }),
    HttpApiEndpoint.get("secret", "/secret", { success: Schema.String }).middleware(Auth)
  )
)

class TodosClient extends Context.Service<TodosClient, HttpApiClient.ForApi<typeof Api>>()("TodosClient") {}

const target = { api: Api, client: TodosClient, group: "todos" } as const

describe("QueryService", () => {
  it("derives args, success and error from the endpoint", () => {
    class GetTodo extends UiHttpApi.QueryService<GetTodo>()("GetTodo", {
      ...target,
      endpoint: "get",
      refetchOnVisibility: false,
      failureStaleTime: (failure) => {
        expect(failure).type.toBe<
          AsyncResult.Failure<typeof Todo.Type, TodoNotFound | HttpApiClientError.HttpApiClientError>
        >()
        return "10 seconds"
      },
      staleTime: (success, args) => {
        expect(success.value).type.toBe<{ readonly id: number; readonly title: string }>()
        expect(args.params).type.toBe<{ readonly id: number }>()
        return 0
      }
    }) {}
    expect(GetTodo.get).type.toBe<
      (args: {
        readonly params: { readonly id: number }
        readonly query: { readonly full?: string | undefined }
      }) => Effect.Effect<
        { readonly id: number; readonly title: string },
        TodoNotFound | HttpApiClientError.HttpApiClientError,
        GetTodo | Query.Cache
      >
    >()
    expect(GetTodo.layer).type.toBe<Layer.Layer<GetTodo, never, TodosClient>>()
  })

  it("rejects an unknown or streaming endpoint", () => {
    expect(UiHttpApi.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "nope",
      staleTime: 0
    })
    expect(UiHttpApi.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "events",
      staleTime: 0
    })
  })

  it("requires args and request for a multipart payload and replaces the derived args", () => {
    expect(UiHttpApi.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "upload",
      staleTime: 0
    })
    expect(UiHttpApi.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "upload",
      args: {},
      request: undefined,
      staleTime: 0
    })
    class Upload extends UiHttpApi.QueryService<Upload>()("Upload", {
      ...target,
      endpoint: "upload",
      args: { name: Schema.String },
      request: ({ name }) => {
        expect(name).type.toBe<string>()
        return { payload: new FormData() }
      },
      staleTime: 0
    }) {}
    expect(Upload.get).type.toBeCallableWith({ name: "a" })
  })

  it("requires a clientError Schema that covers the middleware's client error", () => {
    expect(UiHttpApi.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "secret",
      staleTime: 0
    })
    expect(UiHttpApi.QueryService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "secret",
      clientError: TodoNotFound,
      staleTime: 0
    })
    class Secret extends UiHttpApi.QueryService<Secret>()("Secret", {
      ...target,
      endpoint: "secret",
      clientError: TokenMissing,
      staleTime: 0
    }) {}
    expect(UiHttpApi.schemas).type.not.toBeCallableWith({ api: Api, group: "todos", endpoint: "secret" })
    expect(UiHttpApi.schemas({ api: Api, group: "todos", endpoint: "secret", clientError: TokenMissing }).error.Type)
      .type.toBe<HttpApiError.Unauthorized | TokenMissing | HttpApiClientError.HttpApiClientError>()
    expect(Secret.get({})).type.toBe<
      Effect.Effect<
        string,
        HttpApiError.Unauthorized | TokenMissing | HttpApiClientError.HttpApiClientError,
        Secret | Query.Cache
      >
    >()
  })
})

describe("InfiniteService", () => {
  it("infers page, item, cursor and layer, requires request, and rejects a streaming endpoint", () => {
    class ListTodos extends UiHttpApi.InfiniteService<ListTodos>()("ListTodos", {
      ...target,
      endpoint: "list",
      args: { list: Schema.String },
      cursor: Schema.Int,
      request: ({ list }, cursor) => {
        expect(cursor).type.toBe<Option.Option<number>>()
        return { params: { list }, query: { after: Option.getOrUndefined(cursor) } }
      },
      items: (page) => page.todos,
      key: (todo) => String(todo.id),
      next: (lastPage) => Option.fromUndefinedOr(lastPage.next),
      staleTime: 0,
      server: false
    }) {}
    expect(ListTodos.loadMore).type.toBe<
      (args: { readonly list: string }) => Effect.Effect<
        Query.LoadedMore<{ readonly todos: ReadonlyArray<typeof Todo.Type>; readonly next?: number | undefined }>,
        HttpApiClientError.HttpApiClientError,
        ListTodos | Query.Cache
      >
    >()
    expect(ListTodos.items([])).type.toBe<ReadonlyArray<typeof Todo.Type>>()
    expect(ListTodos.layer).type.toBe<Layer.Layer<ListTodos, never, TodosClient>>()

    const options = {
      ...target,
      cursor: Schema.Int,
      items: () => [],
      key: () => "",
      next: () => Option.none(),
      staleTime: 0
    } as const
    const request = () => ({ params: { list: "inbox" }, query: {} })
    expect(UiHttpApi.InfiniteService<never>()).type.toBeCallableWith("X", { ...options, endpoint: "list", request })
    expect(UiHttpApi.InfiniteService<never>()).type.not.toBeCallableWith("X", { ...options, endpoint: "list" })
    expect(UiHttpApi.InfiniteService<never>()).type.not.toBeCallableWith("X", {
      ...options,
      endpoint: "events",
      request: () => ({})
    })
  })
})

describe("CommandService", () => {
  it("issues an Unmatched Command with the endpoint's success and errors", () => {
    class CreateTodo extends UiHttpApi.CommandService<CreateTodo>()("CreateTodo", {
      ...target,
      endpoint: "create",
      runGroup: ["payload"]
    }) {}
    expect(CreateTodo.make({ payload: { title: "a" } })).type.toBe<
      Command.Unmatched<
        { readonly id: number; readonly title: string },
        HttpApiClientError.HttpApiClientError,
        CreateTodo,
        "Effect"
      >
    >()
    expect(CreateTodo.layer).type.toBe<Layer.Layer<CreateTodo, never, TodosClient>>()
    expect(UiHttpApi.CommandService<never>()).type.not.toBeCallableWith("X", {
      ...target,
      endpoint: "create",
      runGroup: ["params"]
    })
  })
})
