import { describe, it } from "@effect/vitest"
import { Duration, Effect } from "effect"
import { RateLimiter } from "effect/persistence"
import { makeMemoryStore } from "effect/persistence/RateLimiter"
import { Assert, TestClock } from "effect/testing"
import * as RateLimiterTest from "./RateLimiterTest.ts"

RateLimiterTest.suite("memory", RateLimiter.layerStoreMemory)

describe(`RateLimiter`, () => {
  for (const algorithm of ["fixed-window", "token-bucket"] as const) {
    describe(`${algorithm}: oversized requests`, () => {
      it.effect("charges oversized delay-mode requests behind the queue and delays later requests", () =>
        Effect.gen(function*() {
          const limiter = yield* RateLimiter.make
          // Queue a full window, then two oversized requests and a normal request.
          // Do not sleep: every reservation must account for all earlier requests.
          const results = yield* Effect.forEach([4, 4, 5, 5, 4], (tokens) =>
            limiter.consume({
              algorithm,
              onExceeded: "delay",
              key: "oversized",
              limit: 4,
              window: "1 minute",
              tokens
            }))

          Assert.equals(
            results.map((result) => Duration.toMillis(result.delay)),
            algorithm === "fixed-window"
              ? [0, 60_000, 180_000, 240_000, 300_000]
              : [0, 60_000, 135_000, 210_000, 270_000]
          )
          Assert.equals(results.map((result) => result.remaining), [0, -4, -9, -14, -18])
          Assert.equals(
            results.map((result) => Duration.toMillis(result.resetAfter)),
            [60_000, 120_000, 195_000, 270_000, 330_000]
          )
        }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))

      it.effect("rejects oversized fail-mode requests without charging them", () =>
        Effect.gen(function*() {
          const limiter = yield* RateLimiter.make
          const options = {
            algorithm,
            onExceeded: "fail",
            key: "oversized",
            limit: 4,
            window: "1 minute"
          } as const
          const error = yield* Effect.flip(limiter.consume({ ...options, tokens: 5 }))
          if (error.reason._tag !== "RateLimitExceeded") {
            throw new Error("Expected RateLimitExceeded")
          }
          Assert.strictEquals(error.reason.key, "oversized")
          Assert.strictEquals(error.reason.limit, 4)
          Assert.strictEquals(error.reason.remaining, 0)
          Assert.equals(error.reason.retryAfter, Duration.minutes(1))

          const result = yield* limiter.consume({ ...options, tokens: 4 })
          Assert.strictEquals(result.remaining, 0)
        }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))

      it.effect("rejects positive token requests with a zero limit", () =>
        Effect.gen(function*() {
          const limiter = yield* RateLimiter.make
          const options = { algorithm, key: "zero-limit", limit: 0, window: "1 minute" } as const
          const error = yield* Effect.flip(limiter.consume({ ...options, onExceeded: "fail" }))
          if (error.reason._tag !== "RateLimitExceeded") {
            throw new Error("Expected RateLimitExceeded")
          }
          Assert.strictEquals(error.reason.remaining, 0)

          const result = yield* limiter.consume({ ...options, onExceeded: "delay" })
          Assert.equals(result.delay, Duration.infinity)
          Assert.equals(result.resetAfter, Duration.infinity)

          const query = yield* limiter.consume({ ...options, onExceeded: "delay", tokens: 0 })
          Assert.equals(query.delay, Duration.zero)
          Assert.equals(query.resetAfter, Duration.zero)
        }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))
    })
  }

  it.effect("supports partially applied sleep", () =>
    Effect.gen(function*() {
      const limiter = yield* RateLimiter.make
      const sleep = RateLimiter.sleep(limiter)
      const result = yield* sleep({
        algorithm: "fixed-window",
        window: "1 minute",
        limit: 5,
        key: "partial"
      })

      Assert.strictEquals(result.remaining, 4)
    }).pipe(
      Effect.provide(RateLimiter.layerStoreMemory)
    ))

  it.effect("supports uncurried sleep", () =>
    Effect.gen(function*() {
      const limiter = yield* RateLimiter.make
      const result = yield* RateLimiter.sleep(limiter, {
        algorithm: "fixed-window",
        window: "1 minute",
        limit: 5,
        key: "direct"
      })

      Assert.strictEquals(result.remaining, 4)
    }).pipe(
      Effect.provide(RateLimiter.layerStoreMemory)
    ))

  describe("fixed-window", () => {
    it.effect("reports a full-window reset for an exact reservation", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const result = yield* limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "delay",
          key: "exact",
          limit: 5,
          window: "1 minute",
          tokens: 5
        })

        Assert.strictEquals(result.limit, 5)
        Assert.strictEquals(result.remaining, 0)
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(Duration.toMillis(result.resetAfter), 60_000)
      }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))

    it.effect("reports a fresh partial reset lifetime without rounding", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const result = yield* limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "delay",
          key: "partial",
          limit: 5,
          window: "1 minute",
          tokens: 1
        })

        Assert.strictEquals(result.limit, 5)
        Assert.strictEquals(result.remaining, 4)
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(Duration.toMillis(result.resetAfter), 12_000)
      }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))

    it.effect("subtracts elapsed time from reset metadata", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        yield* limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "delay",
          key: "elapsed",
          limit: 5,
          window: "1 minute",
          tokens: 4
        })
        yield* TestClock.adjust("10 seconds")
        const result = yield* limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "delay",
          key: "elapsed",
          limit: 5,
          window: "1 minute",
          tokens: 1
        })

        Assert.strictEquals(result.limit, 5)
        Assert.strictEquals(result.remaining, 0)
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(Duration.toMillis(result.resetAfter), 50_000)
      }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))

    it.effect("reports the exact reserved lifetime without changing overflow delay", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const consume = limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "delay",
          key: "overflow",
          limit: 5,
          window: "1 minute",
          tokens: 1
        })
        for (let i = 0; i < 5; i++) yield* consume
        const result = yield* consume

        Assert.strictEquals(result.limit, 5)
        Assert.strictEquals(result.remaining, -1)
        Assert.equals(result.delay, Duration.minutes(1))
        Assert.strictEquals(Duration.toMillis(result.resetAfter), 72_000)
      }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))

    it.effect("returns accumulated delays after the fixed window is exceeded", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const consume = limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "delay",
          window: "1 minute",
          limit: 5,
          tokens: 1,
          key: "a"
        })
        yield* Effect.repeat(consume, { times: 3 }) // 1 + 3
        let result = yield* consume // 5
        Assert.equals(result.delay, Duration.zero)
        result = yield* consume // 6
        Assert.equals(result.delay, Duration.minutes(1))

        yield* Effect.repeat(consume, { times: 2 }) // 7,8,9
        result = yield* consume // 10
        Assert.equals(result.delay, Duration.minutes(1))
        result = yield* consume // 11
        Assert.equals(result.delay, Duration.minutes(2))

        yield* TestClock.adjust(Duration.seconds(30))

        result = yield* consume // 12
        Assert.equals(result.delay, Duration.seconds(90))

        yield* TestClock.adjust(Duration.seconds(45))

        result = yield* consume // 13
        Assert.equals(result.delay, Duration.seconds(45))
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("fails with retryAfter until the fixed window resets", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const consume = limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "fail",
          window: "1 minute",
          limit: 5,
          tokens: 1,
          key: "a"
        })
        yield* Effect.repeat(consume, { times: 3 })
        let result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        let error = yield* Effect.flip(consume)
        if (error.reason._tag !== "RateLimitExceeded") {
          throw new Error("Expected RateLimitExceeded")
        }
        Assert.equals(error.reason.retryAfter, Duration.minutes(1))
        Assert.strictEquals(error.reason.remaining, 0)

        yield* TestClock.adjust(Duration.seconds(30))

        error = yield* Effect.flip(consume)
        if (error.reason._tag !== "RateLimitExceeded") {
          throw new Error("Expected RateLimitExceeded")
        }
        Assert.equals(error.reason.retryAfter, Duration.seconds(30))
        Assert.strictEquals(error.reason.remaining, 0)

        yield* TestClock.adjust(Duration.seconds(30))

        result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.remaining, 4)
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("admits at most the limit until the full window elapses", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const consume = limiter.consume({
          algorithm: "fixed-window",
          onExceeded: "fail",
          window: "1 minute",
          limit: 5,
          key: "full-window"
        })
        const attempt = consume.pipe(Effect.match({
          onSuccess: (result) => result.remaining,
          onFailure: (error) => error.reason._tag
        }))
        Assert.equals(yield* Effect.forEach([0, 1, 2, 3], () => attempt), [4, 3, 2, 1])

        yield* TestClock.adjust("48 seconds")
        Assert.equals(yield* Effect.forEach([0, 1], () => attempt), [0, "RateLimitExceeded"])

        yield* TestClock.adjust("12 seconds")
        const result = yield* consume
        Assert.strictEquals(result.remaining, 4)
        Assert.strictEquals(Duration.toMillis(result.resetAfter), 60_000)
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))
  })

  describe("token-bucket", () => {
    it.effect("returns delay based on the token refill rate", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const consume = limiter.consume({
          algorithm: "token-bucket",
          onExceeded: "delay",
          window: "1 minute",
          limit: 5,
          tokens: 1,
          key: "a"
        })
        const refillRate = Duration.divideUnsafe(Duration.minutes(1), 5)
        yield* Effect.repeat(consume, { times: 3 }) // 1 + 3
        let result = yield* consume // 5
        Assert.equals(result.delay, Duration.zero)
        result = yield* consume // 6
        Assert.equals(result.delay, refillRate)
        result = yield* consume // 7
        Assert.equals(result.delay, Duration.times(refillRate, 2))

        yield* TestClock.adjust(Duration.minutes(1)) // 2

        result = yield* consume // 3
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.remaining, 2)
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("fails until enough tokens are refilled", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        const consume = limiter.consume({
          algorithm: "token-bucket",
          onExceeded: "fail",
          window: "1 minute",
          limit: 5,
          tokens: 1,
          key: "a"
        })
        const refillRate = Duration.divideUnsafe(Duration.minutes(1), 5)
        yield* Effect.repeat(consume, { times: 3 }) // 1 + 3
        let result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        const error = yield* Effect.flip(consume)
        if (error.reason._tag !== "RateLimitExceeded") {
          throw new Error("Expected RateLimitExceeded")
        }
        Assert.equals(error.reason.retryAfter, Duration.seconds(12))
        Assert.strictEquals(error.reason.remaining, 0)

        yield* TestClock.adjust(Duration.times(refillRate, 3))

        result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.remaining, 2)
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))
  })

  describe("adaptive", () => {
    it.effect("uses the inactive store path until 429 Retry-After feedback", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const consume = store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        let result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "inactive")

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: result.epoch,
          tokens: 1,
          status: 200,
          retryAfter: Duration.seconds(1)
        })

        result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "inactive")

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: result.epoch,
          tokens: 1,
          status: 429,
          retryAfter: undefined
        })

        result = yield* consume
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "inactive")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("starts cooldown on the first 429 Retry-After feedback", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(5)
        })

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.seconds(5))
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "cooldown")

        const otherKey = yield* store.adaptiveConsume({
          key: "b",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(otherKey.delay, Duration.zero)
        Assert.strictEquals(otherKey.epoch, 0)
        Assert.strictEquals(otherKey.phase, "inactive")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("clamps zero Retry-After feedback to the minimum cooldown", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.zero
        })

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.millis(1))
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "cooldown")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("bounds excessive adaptive Retry-After cooldowns", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.hours(2)
        })

        let result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.hours(1))
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "cooldown")

        yield* TestClock.adjust(Duration.hours(1))

        result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 1)
        Assert.strictEquals(result.phase, "learning")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("returns the remaining cooldown delay", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(10)
        })
        yield* TestClock.adjust(Duration.seconds(4))

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.seconds(6))
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "cooldown")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("starts learning on the first admitted post-cooldown request", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(10)
        })
        yield* TestClock.adjust(Duration.seconds(10))

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 2,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 1)
        Assert.strictEquals(result.phase, "learning")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("keeps learning requests at zero delay while observing token counts", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        const learning = yield* store.adaptiveConsume({
          key: "a",
          tokens: 2,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.strictEquals(learning.phase, "learning")

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 3,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, learning.epoch)
        Assert.strictEquals(result.phase, "learning")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("learns the accepted token count and inferred window from learning feedback", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        const learning = yield* store.adaptiveConsume({
          key: "a",
          tokens: 2,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        yield* TestClock.adjust(Duration.seconds(4))
        const rejected = yield* store.adaptiveConsume({
          key: "a",
          tokens: 3,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: rejected.epoch,
          tokens: 3,
          status: 429,
          retryAfter: Duration.seconds(6)
        })
        yield* TestClock.adjust(Duration.seconds(6))

        Assert.strictEquals(learning.epoch, rejected.epoch)

        let result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.phase, "learned")

        result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.phase, "learned")

        result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.seconds(10))
        Assert.strictEquals(result.phase, "learned")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("ignores stale epoch feedback", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        const learning = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(10)
        })

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, learning.epoch)
        Assert.strictEquals(result.phase, "learning")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("prevents repeated learning 429 feedback from corrupting learned state", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        const rejected = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: rejected.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(5)
        })
        yield* store.adaptiveFeedback({
          key: "a",
          epoch: rejected.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(30)
        })

        const learned = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(learned.delay, Duration.seconds(5))
        Assert.strictEquals(learned.epoch, rejected.epoch + 1)
        Assert.strictEquals(learned.phase, "learned")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("same-epoch learned 429 feedback enters cooldown and can only extend it", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        const rejected = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: rejected.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(5)
        })

        const learned = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        yield* store.adaptiveFeedback({
          key: "a",
          epoch: learned.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(5)
        })
        yield* store.adaptiveFeedback({
          key: "a",
          epoch: learned.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(10)
        })

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.seconds(10))
        Assert.strictEquals(result.epoch, learned.epoch)
        Assert.strictEquals(result.phase, "cooldown")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("stores only cooldown when no tokens were accepted during learning", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        const learning = yield* store.adaptiveConsume({
          key: "a",
          tokens: 2,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        yield* store.adaptiveFeedback({
          key: "a",
          epoch: learning.epoch,
          tokens: 2,
          status: 429,
          retryAfter: Duration.seconds(5)
        })

        let result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.seconds(5))
        Assert.strictEquals(result.epoch, learning.epoch)
        Assert.strictEquals(result.phase, "cooldown")

        yield* TestClock.adjust(Duration.seconds(5))

        result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, learning.epoch + 1)
        Assert.strictEquals(result.phase, "learning")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("expires learned adaptive state", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })
        yield* TestClock.adjust(Duration.seconds(1))

        yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        const rejected = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: rejected.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.seconds(1)
        })

        yield* TestClock.adjust(Duration.seconds(61))

        const result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "inactive")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))

    it.effect("bounds learned adaptive windows and expires the bounded state", () =>
      Effect.gen(function*() {
        const store = yield* RateLimiter.RateLimiterStore
        const first = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: first.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.millis(1)
        })
        yield* TestClock.adjust(Duration.millis(1))

        yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        const rejected = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })

        yield* store.adaptiveFeedback({
          key: "a",
          epoch: rejected.epoch,
          tokens: 1,
          status: 429,
          retryAfter: Duration.hours(2)
        })

        let result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.hours(1))
        Assert.strictEquals(result.phase, "learned")

        yield* TestClock.adjust(Duration.minutes(61))

        result = yield* store.adaptiveConsume({
          key: "a",
          tokens: 1,
          fallbackLimit: 5,
          fallbackWindow: Duration.minutes(1)
        })
        Assert.equals(result.delay, Duration.zero)
        Assert.strictEquals(result.epoch, 0)
        Assert.strictEquals(result.phase, "inactive")
      }).pipe(
        Effect.provide(RateLimiter.layerStoreMemory)
      ))
  })

  describe("memory store retention", () => {
    it.effect("keeps state until it expires, then reclaims it while idle", () =>
      Effect.gen(function*() {
        const memory = yield* makeMemoryStore
        const limiter = yield* Effect.provideService(RateLimiter.make, RateLimiter.RateLimiterStore, memory.store)
        // One token of delay-mode debt: fully refilled after three minutes.
        yield* limiter.consume({
          algorithm: "token-bucket",
          onExceeded: "delay",
          key: "bucket",
          limit: 2,
          window: "2 minutes",
          tokens: 3
        })

        yield* TestClock.adjust("2 minutes")
        Assert.strictEquals(memory.size, 1)

        yield* TestClock.adjust("2 minutes")
        Assert.strictEquals(memory.size, 0)
      }).pipe(Effect.scoped))

    it.effect("starts an expired token bucket fresh before the next sweep", () =>
      Effect.gen(function*() {
        const limiter = yield* RateLimiter.make
        yield* limiter.consume({ algorithm: "token-bucket", key: "bucket", limit: 1, window: "1 second" })

        // Past the bucket's expiry, before any sweep: a new configuration starts fresh.
        yield* TestClock.adjust("2 seconds")
        const result = yield* limiter.consume({ algorithm: "token-bucket", key: "bucket", limit: 1, window: "1 hour" })
        Assert.strictEquals(result.remaining, 0)
      }).pipe(Effect.provide(RateLimiter.layerStoreMemory)))
  })
})
