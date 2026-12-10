import type { Effect } from "effect"
import { Htcpcp, type HttpServerError, type HttpServerRequest, type HttpServerResponse } from "effect/http"
import { describe, expect, it } from "tstyche"

declare const coffeeEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, "CoffeeError", "CoffeeService">
declare const earlGreyEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, "TeaError", "TeaService">
declare const darjeelingEffect: Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  "DarjeelingError",
  "DarjeelingService"
>
declare const whenEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, "WhenError", "WhenService">

describe("Htcpcp", () => {
  it("defaults empty makeHandler errors and services to never", () => {
    const empty = Htcpcp.makeHandler({})
    expect(empty).type.toBe<
      (
        request: HttpServerRequest.HttpServerRequest
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError.HttpServerError, never>
    >()

    const explicitUndefined = Htcpcp.makeHandler({ teas: undefined })
    expect(explicitUndefined).type.toBe<
      (
        request: HttpServerRequest.HttpServerRequest
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError.HttpServerError, never>
    >()
  })

  it("unions heterogeneous handler errors and services in makeHandler", () => {
    const appliance = Htcpcp.makeHandler({
      coffee: () => coffeeEffect,
      teas: {
        "/earl-grey": () => earlGreyEffect,
        "/darjeeling": () => darjeelingEffect
      },
      when: () => whenEffect
    })

    expect(appliance).type.toBe<
      (
        request: HttpServerRequest.HttpServerRequest
      ) => Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        HttpServerError.HttpServerError | "CoffeeError" | "TeaError" | "DarjeelingError" | "WhenError",
        "CoffeeService" | "TeaService" | "DarjeelingService" | "WhenService"
      >
    >()
  })
})
