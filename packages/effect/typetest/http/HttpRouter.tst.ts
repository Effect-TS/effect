/** @effect-diagnostics missingEffectError:skip-file missingEffectContext:skip-file missingLayerContext:skip-file */
import { Context, Effect, Layer, type Scope } from "effect"
import {
  HttpRouter,
  type HttpServer,
  type HttpServerError,
  type HttpServerRequest,
  HttpServerResponse
} from "effect/http"
import { describe, expect, it } from "tstyche"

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

    it("does not widen uninstantiated generic requirements to any", () => {
      const checkGeneric = <R>(layer: Layer.Layer<never, never, R>) =>
        Effect.flatMap(HttpRouter.toHttpEffect(layer), (handler) => {
          expect(handler).type.not.toBeAssignableTo<
            Effect.Effect<
              HttpServerResponse.HttpServerResponse,
              HttpServerError.HttpServerError,
              Scope.Scope | HttpServerRequest.HttpServerRequest
            >
          >()
          // @ts-expect-error is not assignable to type 'Effect<HttpServerResponse, HttpServerError
          const bad: Effect.Effect<
            HttpServerResponse.HttpServerResponse,
            HttpServerError.HttpServerError,
            Scope.Scope | HttpServerRequest.HttpServerRequest
          > = handler
          return bad
        })

      void checkGeneric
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
  })

  describe("serve", () => {
    it("unwraps request requirements and excludes HttpRouter and GlobalProvided without middleware", () => {
      class LayerSvc extends Context.Service<LayerSvc, { readonly id: string }>()("LayerSvc") {}
      class ReqSvc extends Context.Service<ReqSvc, { readonly id: string }>()("ReqSvc") {}
      class GlobalReqSvc extends Context.Service<GlobalReqSvc, { readonly id: string }>()("GlobalReqSvc") {}
      class ProvidedSvc extends Context.Service<ProvidedSvc, { readonly id: string }>()("ProvidedSvc") {}
      class LayerErr {
        readonly _tag = "LayerErr"
      }
      class ReqErr {
        readonly _tag = "ReqErr"
      }
      class GlobalErr {
        readonly _tag = "GlobalErr"
      }

      const appLayer = null as unknown as Layer.Layer<
        ProvidedSvc,
        LayerErr | HttpRouter.Request<"Error", ReqErr>,
        | HttpRouter.HttpRouter
        | LayerSvc
        | HttpRouter.Request<
          "Requires",
          ReqSvc | Scope.Scope | HttpServerRequest.HttpServerRequest | HttpRouter.HttpRouter
        >
        | HttpRouter.Request<"GlobalRequires", GlobalReqSvc | Scope.Scope>
        | HttpRouter.Request<"Error", ReqErr>
        | HttpRouter.Request<"GlobalError", GlobalErr>
      >

      const served = HttpRouter.serve(appLayer)
      expect<Layer.Success<typeof served>>().type.toBe<ProvidedSvc>()
      expect<Layer.Error<typeof served>>().type.toBe<LayerErr>()
      expect<Layer.Services<typeof served>>().type.toBe<
        HttpServer.HttpServer | LayerSvc | ReqSvc | GlobalReqSvc
      >()

      const servedWithOptions = HttpRouter.serve(appLayer, { disableListenLog: true })
      expect<Layer.Services<typeof servedWithOptions>>().type.toBe<
        HttpServer.HttpServer | LayerSvc | ReqSvc | GlobalReqSvc
      >()

      const servedPiped = appLayer.pipe(HttpRouter.serve)
      expect<Layer.Services<typeof servedPiped>>().type.toBe<
        HttpServer.HttpServer | LayerSvc | ReqSvc | GlobalReqSvc
      >()
    })

    it("preserves direct layer-level Scope requirements while stripping request-level GlobalProvided", () => {
      class ReqSvc extends Context.Service<ReqSvc, { readonly id: string }>()("ReqSvc") {}

      const appLayer = null as unknown as Layer.Layer<
        never,
        never,
        | HttpRouter.HttpRouter
        | Scope.Scope
        | HttpRouter.Request<"Requires", ReqSvc | HttpServerRequest.HttpServerRequest>
      >

      const served = HttpRouter.serve(appLayer)
      expect<Layer.Services<typeof served>>().type.toBe<
        HttpServer.HttpServer | Scope.Scope | ReqSvc
      >()
    })

    it("infers middleware context and handles consumed, added, and empty request requirements", () => {
      class LayerSvc extends Context.Service<LayerSvc, { readonly id: string }>()("LayerSvc") {}
      class ReqSvc extends Context.Service<ReqSvc, { readonly id: string }>()("ReqSvc") {}
      class GlobalReqSvc extends Context.Service<GlobalReqSvc, { readonly id: string }>()("GlobalReqSvc") {}
      class MwSvc extends Context.Service<MwSvc, { readonly id: string }>()("MwSvc") {}
      class ReqErr {
        readonly _tag = "ReqErr"
      }
      class GlobalErr {
        readonly _tag = "GlobalErr"
      }

      const appLayer = null as unknown as Layer.Layer<
        never,
        never,
        | HttpRouter.HttpRouter
        | LayerSvc
        | HttpRouter.Request<"Requires", ReqSvc>
        | HttpRouter.Request<"GlobalRequires", GlobalReqSvc>
        | HttpRouter.Request<"Error", ReqErr>
        | HttpRouter.Request<"GlobalError", GlobalErr>
      >

      // Identity middleware preserves all unwrapped request requirements
      const servedIdentity = HttpRouter.serve(appLayer, {
        middleware: (effect) => {
          expect<Effect.Error<typeof effect>>().type.toBe<
            ReqErr | GlobalErr | HttpServerError.HttpServerError
          >()
          expect<Effect.Services<typeof effect>>().type.toBe<
            Scope.Scope | HttpServerRequest.HttpServerRequest | ReqSvc | GlobalReqSvc
          >()
          return effect
        }
      })
      expect<Layer.Services<typeof servedIdentity>>().type.toBe<
        HttpServer.HttpServer | LayerSvc | ReqSvc | GlobalReqSvc
      >()

      // Middleware consuming ReqSvc and adding MwSvc
      const servedTransformed = HttpRouter.serve(appLayer, {
        middleware: (effect) => Effect.andThen(MwSvc, effect.pipe(Effect.provideService(ReqSvc, { id: "req" })))
      })
      expect<Layer.Services<typeof servedTransformed>>().type.toBe<
        HttpServer.HttpServer | LayerSvc | GlobalReqSvc | MwSvc
      >()

      // Middleware eliminating all request requirements (HR = never)
      const servedNeverHR = HttpRouter.serve(appLayer, {
        middleware: (_effect) => Effect.succeed(HttpServerResponse.empty())
      })
      expect<Layer.Services<typeof servedNeverHR>>().type.toBe<
        HttpServer.HttpServer | LayerSvc
      >()
    })

    it("handles empty and router-only requirements cleanly", () => {
      const emptyLayer = null as unknown as Layer.Layer<never, never, never>
      const routerOnlyLayer = null as unknown as Layer.Layer<never, never, HttpRouter.HttpRouter>

      const servedEmpty = HttpRouter.serve(emptyLayer)
      const servedRouterOnly = HttpRouter.serve(routerOnlyLayer)

      expect<Layer.Services<typeof servedEmpty>>().type.toBe<HttpServer.HttpServer>()
      expect<Layer.Services<typeof servedRouterOnly>>().type.toBe<HttpServer.HttpServer>()
    })

    it("preserves finite requirements over large unions of complex generic services", () => {
      interface ComplexService<Id extends string, A = string, E = never> {
        readonly _id: Id
        readonly self: ComplexService<Id, A, E>
        readonly map: <B>(f: (a: A) => B) => ComplexService<Id, B, E>
        readonly flatMap: <B, E2, R2>(
          f: (a: A) => Effect.Effect<ComplexService<Id, B, E2>, E2, R2>
        ) => Effect.Effect<ComplexService<Id, B, E | E2>, E | E2, R2>
      }

      type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
      type PlainId = `${0 | 1 | 2 | 3 | 4 | 5}${Digit}`
      type ReqId = `${6 | 7 | 8 | 9}${Digit}` | `10${Digit}`
      type GlobalReqId = `11${Digit}`
      type AllId = PlainId | ReqId | GlobalReqId
      type ServiceOf<Ids extends string> = Ids extends any ? ComplexService<Ids> : never

      const largeAppLayer = null as unknown as Layer.Layer<
        never,
        never,
        | HttpRouter.HttpRouter
        | ServiceOf<PlainId>
        | HttpRouter.Request.From<"Requires", ServiceOf<ReqId> | HttpServerRequest.HttpServerRequest | Scope.Scope>
        | HttpRouter.Request.From<"GlobalRequires", ServiceOf<GlobalReqId> | Scope.Scope>
        | HttpRouter.Request.From<"Error", { readonly _tag: `Err_${ReqId}` }>
        | HttpRouter.Request.From<"GlobalError", { readonly _tag: `GlobalErr_${GlobalReqId}` }>
      >

      const served = HttpRouter.serve(largeAppLayer)
      type ServedR = Layer.Services<typeof served>

      expect<ServedR>().type.not.toBe<any>()
      expect<ServedR>().type.toBe<HttpServer.HttpServer | ServiceOf<AllId>>()
      expect<
        Extract<
          ServedR,
          HttpRouter.HttpRouter | HttpServerRequest.HttpServerRequest | Scope.Scope | HttpRouter.Request<any, any>
        >
      >().type.toBe<never>()

      const servedWithMiddleware = HttpRouter.serve(largeAppLayer, {
        middleware: (effect) => effect
      })
      type ServedMwR = Layer.Services<typeof servedWithMiddleware>

      expect<ServedMwR>().type.not.toBe<any>()
      expect<ServedMwR>().type.toBe<HttpServer.HttpServer | ServiceOf<AllId>>()
    })

    it("preserves generic soundness for uninstantiated R and Request helpers", () => {
      const checkRequestHelpers = <R>(
        only: HttpRouter.Request.Only<"Requires", R>,
        from: HttpRouter.Request.From<"Requires", R>
      ) => {
        expect(only).type.not.toBeAssignableTo<number>()
        expect(from).type.not.toBeAssignableTo<HttpRouter.Request<"Requires", number>>()
        // @ts-expect-error is not assignable to type 'number'
        const badOnly: number = only
        // @ts-expect-error is not assignable to type 'Request<"Requires", number>'
        const badFrom: HttpRouter.Request<"Requires", number> = from
        return [badOnly, badFrom] as const
      }

      const checkConstrainedServe = <R extends object>(
        layer: Layer.Layer<never, never, HttpRouter.HttpRouter | R>
      ) => {
        const served = HttpRouter.serve(layer)
        expect(served).type.not.toBeAssignableTo<
          Layer.Layer<never, never, HttpServer.HttpServer | R>
        >()
        // @ts-expect-error is not assignable to type 'Layer<never, never, HttpServer | R>'
        const badServed: Layer.Layer<never, never, HttpServer.HttpServer | R> = served
        return badServed
      }

      void checkRequestHelpers
      void checkConstrainedServe
    })

    it("does not reverse-infer HR from contextual return types to drop request requirements", () => {
      class MissingService extends Context.Service<MissingService, { readonly secret: string }>()("MissingService") {}

      const appLayer = HttpRouter.add(
        "GET",
        "/secret",
        Effect.map(MissingService, (s) => HttpServerResponse.text(s.secret))
      )
      const httpServerLive = null as unknown as Layer.Layer<HttpServer.HttpServer>

      // @ts-expect-error is not assignable to type 'Layer<never, never, HttpServer>'
      const badServed: Layer.Layer<never, never, HttpServer.HttpServer> = HttpRouter.serve(appLayer)
      void badServed

      const launchMissing = () =>
        // @ts-expect-error is not assignable to parameter of type 'Effect<never, never, never>'
        Effect.runPromise(Layer.launch(Layer.provide(HttpRouter.serve(appLayer), httpServerLive)))
      void launchMissing

      // Providing the missing request service via Layer succeeds
      const satisfiedByLayer: Layer.Layer<never, never, never> = Layer.provide(
        HttpRouter.serve(appLayer),
        Layer.merge(httpServerLive, Layer.succeed(MissingService, { secret: "ok" }))
      )
      expect(() => Effect.runPromise(Layer.launch(satisfiedByLayer))).type.not.toRaiseError()

      // Providing the missing request service via middleware succeeds even under contextual annotation
      const satisfiedByMiddleware: Layer.Layer<never, never, HttpServer.HttpServer> = HttpRouter.serve(appLayer, {
        middleware: (effect) => Effect.provideService(effect, MissingService, { secret: "ok" })
      })
      expect<Layer.Services<typeof satisfiedByMiddleware>>().type.toBe<HttpServer.HttpServer>()
    })
  })
})
