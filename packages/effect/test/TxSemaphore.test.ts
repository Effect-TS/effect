import { describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, TxSemaphore } from "effect"
import { Assert } from "effect/testing"

describe("TxSemaphore", () => {
  describe("constructors", () => {
    it.effect("make creates semaphore with specified permits", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)
        const available = yield* TxSemaphore.available(semaphore)
        const capacity = yield* TxSemaphore.capacity(semaphore)

        Assert.strictEquals(available, 5)
        Assert.strictEquals(capacity, 5)
      })))

    it.effect("make with zero permits creates empty semaphore", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(0)
        const available = yield* TxSemaphore.available(semaphore)
        const capacity = yield* TxSemaphore.capacity(semaphore)

        Assert.strictEquals(available, 0)
        Assert.strictEquals(capacity, 0)
      })))

    it.effect("make with negative permits causes defect", () =>
      Effect.tx(Effect.gen(function*() {
        const result = yield* Effect.exit(TxSemaphore.make(-1))
        Assert.isTrue(Exit.hasDies(result))
      })))
  })

  describe("basic operations", () => {
    it.effect("acquire and release work correctly", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(3)

        yield* TxSemaphore.acquire(semaphore)
        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 2)

        yield* TxSemaphore.release(semaphore)
        const availableAfter = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(availableAfter, 3)
      })))

    it.effect("acquireN and releaseN work correctly", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)

        yield* TxSemaphore.acquireN(semaphore, 3)
        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 2)

        yield* TxSemaphore.releaseN(semaphore, 2)
        const availableAfter = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(availableAfter, 4)
      })))

    it.effect("tryAcquire succeeds when permits available", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(2)

        const first = yield* TxSemaphore.tryAcquire(semaphore)
        Assert.strictEquals(first, true)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 1)
      })))

    it.effect("tryAcquire fails when no permits available", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(1)

        // Acquire the only permit
        yield* TxSemaphore.acquire(semaphore)

        // Try to acquire when none available
        const result = yield* TxSemaphore.tryAcquire(semaphore)
        Assert.strictEquals(result, false)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 0)
      })))

    it.effect("tryAcquireN succeeds when enough permits available", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)

        const result = yield* TxSemaphore.tryAcquireN(semaphore, 3)
        Assert.strictEquals(result, true)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 2)
      })))

    it.effect("tryAcquireN fails when not enough permits available", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(2)

        const result = yield* TxSemaphore.tryAcquireN(semaphore, 3)
        Assert.strictEquals(result, false)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 2)
      })))
  })

  describe("scoped operations", () => {
    it.effect("withPermit automatically manages permit lifecycle", () =>
      Effect.gen(function*() {
        const semaphore = yield* Effect.tx(TxSemaphore.make(2))

        const result = yield* TxSemaphore.withPermit(
          semaphore,
          Effect.gen(function*() {
            const available = yield* Effect.tx(TxSemaphore.available(semaphore))
            Assert.strictEquals(available, 1) // One permit acquired
            return "success"
          })
        )

        Assert.strictEquals(result, "success")

        // Permit should be released
        const finalAvailable = yield* Effect.tx(TxSemaphore.available(semaphore))
        Assert.strictEquals(finalAvailable, 2)
      }))

    it.effect("withPermits automatically manages multiple permits", () =>
      Effect.gen(function*() {
        const semaphore = yield* Effect.tx(TxSemaphore.make(5))

        const result = yield* TxSemaphore.withPermits(
          semaphore,
          3,
          Effect.gen(function*() {
            const available = yield* Effect.tx(TxSemaphore.available(semaphore))
            Assert.strictEquals(available, 2) // Three permits acquired
            return ["result1", "result2", "result3"]
          })
        )

        Assert.equals(result, ["result1", "result2", "result3"])

        // All permits should be released
        const finalAvailable = yield* Effect.tx(TxSemaphore.available(semaphore))
        Assert.strictEquals(finalAvailable, 5)
      }))

    it.effect("withPermitScoped works within scoped context", () =>
      Effect.gen(function*() {
        const semaphore = yield* Effect.tx(TxSemaphore.make(3))

        yield* Effect.scoped(
          Effect.gen(function*() {
            yield* TxSemaphore.withPermitScoped(semaphore)

            const available = yield* Effect.tx(TxSemaphore.available(semaphore))
            Assert.strictEquals(available, 2) // One permit acquired for scope
          })
        )

        // Permit should be released when scope closes
        const finalAvailable = yield* Effect.tx(TxSemaphore.available(semaphore))
        Assert.strictEquals(finalAvailable, 3)
      }))
  })

  describe("edge cases", () => {
    it.effect("acquireN with zero permits causes defect", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)
        const result = yield* Effect.exit(TxSemaphore.acquireN(semaphore, 0))
        Assert.isTrue(Exit.hasDies(result))
      })))

    it.effect("acquireN with negative permits causes defect", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)
        const result = yield* Effect.exit(TxSemaphore.acquireN(semaphore, -1))
        Assert.isTrue(Exit.hasDies(result))
      })))

    it.effect("releaseN with zero permits causes defect", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)
        const result = yield* Effect.exit(TxSemaphore.releaseN(semaphore, 0))
        Assert.isTrue(Exit.hasDies(result))
      })))

    it.effect("releaseN with negative permits causes defect", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)
        const result = yield* Effect.exit(TxSemaphore.releaseN(semaphore, -1))
        Assert.isTrue(Exit.hasDies(result))
      })))

    it.effect("release does not exceed capacity", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(3)

        // Release more permits than capacity
        yield* TxSemaphore.release(semaphore)
        yield* TxSemaphore.release(semaphore)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 3) // Should not exceed capacity
      })))

    it.effect("releaseN does not exceed capacity", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)

        // Release more permits than capacity
        yield* TxSemaphore.releaseN(semaphore, 10)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 5) // Should not exceed capacity
      })))
  })

  describe("type guards", () => {
    it.effect("isTxSemaphore correctly identifies TxSemaphore instances", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)
        const notSemaphore = { some: "object" }

        Assert.isTrue(TxSemaphore.isTxSemaphore(semaphore))
        Assert.isFalse(TxSemaphore.isTxSemaphore(notSemaphore))
        Assert.isFalse(TxSemaphore.isTxSemaphore(null))
        Assert.isFalse(TxSemaphore.isTxSemaphore(undefined))
        Assert.isFalse(TxSemaphore.isTxSemaphore([5]))
      })))
  })

  describe("concurrency", () => {
    const acquisitions = [
      ["withPermits", (semaphore: TxSemaphore.TxSemaphore) => TxSemaphore.withPermits(semaphore, 2, Effect.void)],
      [
        "withPermitScoped",
        (semaphore: TxSemaphore.TxSemaphore) => Effect.scoped(TxSemaphore.withPermitScoped(semaphore))
      ]
    ] as const

    for (const [name, acquire] of acquisitions) {
      it.effect(
        name + " can be interrupted while waiting for permits",
        () =>
          Effect.gen(function*() {
            const semaphore = yield* TxSemaphore.make(2)
            yield* TxSemaphore.acquireN(semaphore, 2)

            const waiter = yield* Effect.forkChild(acquire(semaphore), { startImmediately: true })
            const interruptor = yield* Effect.forkChild(Fiber.interrupt(waiter), { startImmediately: true })
            yield* Effect.yieldNow
            yield* Effect.yieldNow

            const interrupted = interruptor.pollUnsafe() !== undefined
            const available = yield* TxSemaphore.available(semaphore)
            // Release before asserting so a masked waiter cannot hang test cleanup.
            yield* TxSemaphore.releaseN(semaphore, 2)
            yield* Fiber.join(interruptor)

            Assert.isTrue(interrupted, "interruption must complete before the holder releases")
            Assert.strictEquals(available, 0)
            Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(waiter)))
            Assert.strictEquals(yield* TxSemaphore.available(semaphore), 2)
          })
      )
    }

    it.effect("withPermit bounds concurrent work and releases for the next waiter", () =>
      Effect.gen(function*() {
        const semaphore = yield* Effect.tx(TxSemaphore.make(3))

        const fiber1 = yield* Effect.forkChild(
          TxSemaphore.withPermit(semaphore, Effect.succeed(1))
        )

        const fiber2 = yield* Effect.forkChild(
          TxSemaphore.withPermit(semaphore, Effect.succeed(2))
        )

        const fiber3 = yield* Effect.forkChild(
          TxSemaphore.withPermit(semaphore, Effect.succeed(3))
        )

        const [result1, result2, result3] = yield* Effect.all([
          Fiber.join(fiber1),
          Fiber.join(fiber2),
          Fiber.join(fiber3)
        ])

        Assert.strictEquals(result1, 1)
        Assert.strictEquals(result2, 2)
        Assert.strictEquals(result3, 3)

        // All permits should be released
        const finalAvailable = yield* Effect.tx(TxSemaphore.available(semaphore))
        Assert.strictEquals(finalAvailable, 3)
      }))
  })

  describe("transactional behavior", () => {
    it.effect("operations are atomic within transactions", () =>
      Effect.tx(Effect.gen(function*() {
        const semaphore = yield* TxSemaphore.make(5)

        yield* TxSemaphore.acquire(semaphore)
        yield* TxSemaphore.acquire(semaphore)
        yield* TxSemaphore.release(semaphore)

        const available = yield* TxSemaphore.available(semaphore)
        Assert.strictEquals(available, 4) // Net effect: -1 permit
      })))
  })
})
