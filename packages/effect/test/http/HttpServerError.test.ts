import { describe, it } from "@effect/vitest"
import { Cause, Effect } from "effect"
import {
  causeResponseStripped,
  HttpServerError,
  InternalError,
  isHttpServerError,
  RequestParseError,
  ResponseError,
  RouteNotFound,
  ServeError
} from "effect/http/HttpServerError"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Respondable from "effect/http/HttpServerRespondable"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as UrlParams from "effect/http/UrlParams"
import { Assert } from "effect/testing"

const makeRequest = (method: string, url: string) => HttpServerRequest.fromWeb(new Request(url, { method }))
const makeResponse = (status: number) => HttpServerResponse.empty({ status })

describe("HttpServerError", () => {
  describe("reason messages", () => {
    it("formats request reason messages", () => {
      const request = makeRequest("POST", "http://example.com/widgets")
      const parseError = new RequestParseError({
        request,
        description: "invalid body"
      })
      const routeNotFound = new RouteNotFound({ request })

      Assert.strictEquals(parseError.message, "RequestParseError (POST /widgets): invalid body")
      Assert.strictEquals(routeNotFound.message, "RouteNotFound (POST /widgets)")
    })

    it.effect("omits the query string", () =>
      Effect.gen(function*() {
        const request = makeRequest("GET", "http://example.com/widgets?token=token-secret&sig=sig-visible")

        Assert.strictEquals(
          new RouteNotFound({ request }).message,
          "RouteNotFound (GET /widgets)"
        )
      }).pipe(Effect.provideService(UrlParams.CurrentRedactedNames, ["token"])))

    it("formats an absolute request URL as its path", () => {
      const request = makeRequest("GET", "http://example.com/").modify({
        url: "https://user:password@api.test/path?token=secret"
      })

      Assert.strictEquals(new RouteNotFound({ request }).message, "RouteNotFound (GET /path)")
    })

    it("formats response reason messages", () => {
      const request = makeRequest("GET", "http://example.com/tea")
      const response = makeResponse(418)
      const responseError = new ResponseError({
        request,
        response,
        description: "short and stout"
      })

      Assert.strictEquals(responseError.message, "ResponseError (418 GET /tea): short and stout")
    })
  })

  describe("wrapper behavior", () => {
    it("delegates message and accessors", () => {
      const request = makeRequest("GET", "http://example.com/ok")
      const response = makeResponse(503)
      const reason = new ResponseError({ request, response })
      const error = new HttpServerError({ reason })

      Assert.strictEquals(error.message, reason.message)
      Assert.strictEquals(error.request, request)
      Assert.strictEquals(error.response, response)
      Assert.strictEquals(error.reason, reason)
    })

    it("forwards the reason cause", () => {
      const request = makeRequest("GET", "http://example.com/boom")
      const cause = new Error("boom")
      const reason = new InternalError({ request, cause })
      const error = new HttpServerError({ reason })

      Assert.strictEquals(reason.cause, cause)
      Assert.strictEquals(error.cause, cause)
    })
  })

  describe("respondable mapping", () => {
    it.effect("maps reasons to status codes", () =>
      Effect.gen(function*() {
        const request = makeRequest("GET", "http://example.com/status")
        const response = makeResponse(418)
        const cases: ReadonlyArray<readonly [Respondable.Respondable, number]> = [
          [new RequestParseError({ request }), 400],
          [new RouteNotFound({ request }), 404],
          [new InternalError({ request }), 500],
          [new ResponseError({ request, response }), 500],
          [new HttpServerError({ reason: new RequestParseError({ request }) }), 400]
        ]

        for (const [respondable, status] of cases) {
          const resolved = yield* Respondable.toResponse(respondable)
          Assert.strictEquals(resolved.status, status)
        }
      }))
  })

  describe("isHttpServerError", () => {
    it("matches wrapper only", () => {
      const request = makeRequest("GET", "http://example.com/check")
      const wrapper = new HttpServerError({
        reason: new RouteNotFound({ request })
      })

      Assert.isTrue(isHttpServerError(wrapper))
      Assert.isFalse(isHttpServerError(new RouteNotFound({ request })))
      Assert.isFalse(isHttpServerError(new ServeError({ cause: new Error("boom") })))
      Assert.isFalse(isHttpServerError({ _tag: "HttpServerError" }))
    })
  })

  describe("causeResponseStripped", () => {
    it("returns none cause for response defects", () => {
      const response = makeResponse(418)
      const [out, cause] = causeResponseStripped(Cause.die(response))
      Assert.strictEquals(out, response)
      Assert.isNone(cause)
    })

    it("returns some cause for non-response failures", () => {
      const request = makeRequest("GET", "http://example.com/fail")
      const [out, cause] = causeResponseStripped(Cause.fail(new RouteNotFound({ request })))
      Assert.strictEquals(out.status, 500)
      Assert.strictEquals(cause._tag, "Some")
    })
  })
})
