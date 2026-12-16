import { describe, it } from "@effect/vitest"
import { HttpStatus } from "effect/http"
import { Assert } from "effect/testing"

describe("HttpStatus", () => {
  it("fromLiteral returns the numeric status code", () => {
    Assert.strictEquals(HttpStatus.fromLiteral("Continue"), 100)
    Assert.strictEquals(HttpStatus.fromLiteral("OK"), 200)
    Assert.strictEquals(HttpStatus.fromLiteral("Ok"), 200)
    Assert.strictEquals(HttpStatus.fromLiteral("Created"), 201)
    Assert.strictEquals(HttpStatus.fromLiteral("MovedPermanently"), 301)
    Assert.strictEquals(HttpStatus.fromLiteral("Conflict"), 409)
    Assert.strictEquals(HttpStatus.fromLiteral("InternalServerError"), 500)
    Assert.strictEquals(HttpStatus.fromLiteral("NetworkAuthenticationRequired"), 511)
  })
})
