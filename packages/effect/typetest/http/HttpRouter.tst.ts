import { Context, Effect, Layer, type Scope } from "effect"
import {
  HttpRouter,
  type HttpServer,
  type HttpServerError,
  type HttpServerRequest,
  HttpServerResponse
} from "effect/http"
import { describe, expect, it } from "tstyche"

// Routes whose handlers read every service the router provides to a route.
declare const routeProvided: Layer.Layer<never, never, HttpRouter.Request.From<"Requires", HttpRouter.Provided>>

describe("HttpRouter", () => {
  describe("middleware", () => {
    it("provides handled request errors", () => {
      class MyError {
        readonly _tag = "MyError"
      }

      const middleware = HttpRouter.middleware<{ handles: MyError }>()((effect) =>
        effect.pipe(Effect.catchTag("MyError", Effect.die))
      )

      expect<Layer.Success<typeof middleware.layer>>().type
        .toBeAssignableFrom<HttpRouter.Request<"Error", MyError>>()
    })
  })

  describe("toHttpEffect", () => {
    it("includes errors from global middleware", () => {
      class MyError {
        readonly _tag = "MyError"
      }

      const globalMiddleware = HttpRouter.middleware(
        (effect) => Effect.andThen(effect, Effect.fail(new MyError())),
        { global: true }
      )
      const result = HttpRouter.toHttpEffect(globalMiddleware)

      expect<Effect.Error<Effect.Success<typeof result>>>().type
        .toBe<MyError | HttpServerError.HttpServerError>()
    })

    it("satisfies route requirements on services the router provides", () => {
      const result = HttpRouter.toHttpEffect(routeProvided)

      expect<Effect.Services<Effect.Success<typeof result>>>().type
        .toBe<Scope.Scope | HttpServerRequest.HttpServerRequest>()
    })
  })

  describe("serve", () => {
    it("satisfies route requirements on services the router provides", () => {
      const server = HttpRouter.serve(routeProvided)
      const withMiddleware = HttpRouter.serve(routeProvided, { middleware: (effect) => effect })

      expect<Layer.Services<typeof server>>().type.toBe<HttpServer.HttpServer>()
      expect<Layer.Services<typeof withMiddleware>>().type.toBe<HttpServer.HttpServer>()
    })

    it("keeps route services required by global middleware", () => {
      const globalMiddleware = HttpRouter.middleware(
        (effect) => Effect.andThen(HttpRouter.RouteContext, effect),
        { global: true }
      )
      const server = HttpRouter.serve(globalMiddleware)

      expect<Layer.Services<typeof server>>().type
        .toBe<HttpServer.HttpServer | HttpRouter.RouteContext>()
    })
  })

  describe("toWebHandler", () => {
    it("excludes adapter services required by middleware from the request context", () => {
      class CurrentUser extends Context.Service<CurrentUser, { readonly id: string }>()("CurrentUser") {}

      const app = HttpRouter.add(
        "GET",
        "/",
        Effect.gen(function*() {
          const user = yield* CurrentUser
          return HttpServerResponse.text(user.id)
        })
      )
      const { handler } = HttpRouter.toWebHandler(app, {
        disableLogger: true,
        middleware: (effect) => effect
      })

      expect(handler).type.toBe<
        (request: Request, context: Context.Context<CurrentUser>) => Promise<Response>
      >()
      expect(handler).type.toBeCallableWith(
        new Request("http://localhost/"),
        Context.make(CurrentUser, { id: "user-1" })
      )
    })

    it("excludes services provided by the application layer from the request context", () => {
      class CurrentUser extends Context.Service<CurrentUser, { readonly id: string }>()("CurrentUser") {}

      const app = Layer.merge(
        HttpRouter.add(
          "GET",
          "/",
          Effect.map(CurrentUser, (user) => HttpServerResponse.text(user.id))
        ),
        Layer.succeed(CurrentUser, { id: "user-1" })
      )
      const { handler } = HttpRouter.toWebHandler(app, {
        disableLogger: true,
        middleware: (effect) => effect
      })

      expect(handler).type.toBe<
        (request: Request, context?: Context.Context<never> | undefined) => Promise<Response>
      >()
      expect(handler).type.toBeCallableWith(new Request("http://localhost/"))
    })

    it("satisfies route requirements on services the router provides", () => {
      const app = Layer.merge(routeProvided, HttpRouter.layer)
      const { handler } = HttpRouter.toWebHandler(app)
      const withMiddleware = HttpRouter.toWebHandler(app, { middleware: (effect) => effect })

      expect(handler).type.toBe<
        (request: Request, context?: Context.Context<never> | undefined) => Promise<Response>
      >()
      expect(withMiddleware.handler).type.toBe<typeof handler>()
    })
  })
})
