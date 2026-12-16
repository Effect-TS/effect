import { callDurableObject } from "@effect/platform-cloudflare/internal/transport"
import { describe, it } from "@effect/vitest"
import { Effect, Schedule } from "effect"
import { PersistenceError } from "effect/cluster/ClusterError"
import { Assert } from "effect/testing"

// Cloudflare rejects a failed Durable Object call with an Error carrying
// these flags.
const cloudflareError = (flags: { retryable?: boolean; overloaded?: boolean; remote?: boolean }) =>
  Object.assign(new Error("Network connection lost."), flags)

describe("callDurableObject", () => {
  it.effect("maps a rejection to a PersistenceError carrying its flags and never retries an overloaded object", () =>
    Effect.gen(function*() {
      let calls = 0
      const error = yield* callDurableObject({
        resolve: () => ({}),
        call: () => {
          calls++
          return Promise.reject(cloudflareError({ retryable: true, overloaded: true, remote: true }))
        },
        retry: Schedule.recurs(3)
      }).pipe(Effect.flip)

      Assert.instanceOf(error, PersistenceError)
      const cause = error.cause as ReturnType<typeof cloudflareError>
      Assert.isTrue(cause.retryable)
      Assert.isTrue(cause.overloaded)
      Assert.isTrue(cause.remote)
      Assert.strictEquals(calls, 1)
    }))

  it.effect("retries a retryable rejection on a freshly resolved stub and stops at a non-retryable one", () =>
    Effect.gen(function*() {
      const used: Array<object> = []
      const final = cloudflareError({ retryable: false })
      const error = yield* callDurableObject({
        resolve: () => ({}),
        call: (stub) => {
          used.push(stub)
          return Promise.reject(used.length === 1 ? cloudflareError({ retryable: true }) : final)
        },
        retry: Schedule.recurs(3)
      }).pipe(Effect.flip)

      Assert.strictEquals(error.cause, final)
      Assert.strictEquals(used.length, 2)
      Assert.notStrictEquals(used[0], used[1])
    }))
})
