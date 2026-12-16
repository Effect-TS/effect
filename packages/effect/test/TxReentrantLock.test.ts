import { describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Scope, TxReentrantLock } from "effect"
import { Assert } from "effect/testing"

describe("TxReentrantLock", () => {
  describe("interruption while waiting", () => {
    const acquisitions = [
      ["withWriteLock", (lock: TxReentrantLock.TxReentrantLock) => TxReentrantLock.withWriteLock(lock, Effect.void)],
      ["writeLock", (lock: TxReentrantLock.TxReentrantLock) => Effect.scoped(TxReentrantLock.writeLock(lock))]
    ] as const

    for (const [name, acquire] of acquisitions) {
      it.effect(name + " can be interrupted while another fiber holds the write lock", () =>
        Effect.gen(function*() {
          const lock = yield* TxReentrantLock.make()
          yield* TxReentrantLock.acquireWrite(lock)

          const waiter = yield* Effect.forkChild(acquire(lock), { startImmediately: true })
          const interruptor = yield* Effect.forkChild(Fiber.interrupt(waiter), { startImmediately: true })
          yield* Effect.yieldNow
          yield* Effect.yieldNow

          const interrupted = interruptor.pollUnsafe() !== undefined
          const writeLocks = yield* TxReentrantLock.writeLocks(lock)
          // Release from the owning fiber before asserting, even on the buggy implementation.
          yield* TxReentrantLock.releaseWrite(lock)
          yield* Fiber.join(interruptor)

          Assert.isTrue(interrupted, "interruption must complete before the holder releases")
          Assert.strictEquals(writeLocks, 1)
          Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(waiter)))
          Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 0)
          Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 0)
        }))
    }
  })

  describe("constructors", () => {
    it.effect("make creates an unlocked lock", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), false)
        Assert.strictEquals(yield* TxReentrantLock.readLocked(lock), false)
        Assert.strictEquals(yield* TxReentrantLock.writeLocked(lock), false)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 0)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 0)
      })))
  })

  describe("read lock", () => {
    it.effect("acquireRead and releaseRead work correctly", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        const count = yield* TxReentrantLock.acquireRead(lock)
        Assert.strictEquals(count, 1)
        Assert.strictEquals(yield* TxReentrantLock.readLocked(lock), true)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 1)

        const remaining = yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(remaining, 0)
        Assert.strictEquals(yield* TxReentrantLock.readLocked(lock), false)
      })))

    it.effect("multiple read acquires from same fiber are reentrant", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        const c1 = yield* TxReentrantLock.acquireRead(lock)
        Assert.strictEquals(c1, 1)
        const c2 = yield* TxReentrantLock.acquireRead(lock)
        Assert.strictEquals(c2, 2)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 2)

        yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 1)
        yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 0)
      })))
  })

  describe("write lock", () => {
    it.effect("acquireWrite and releaseWrite work correctly", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        const count = yield* TxReentrantLock.acquireWrite(lock)
        Assert.strictEquals(count, 1)
        Assert.strictEquals(yield* TxReentrantLock.writeLocked(lock), true)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 1)

        const remaining = yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(remaining, 0)
        Assert.strictEquals(yield* TxReentrantLock.writeLocked(lock), false)
      })))

    it.effect("multiple write acquires from same fiber are reentrant", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        const c1 = yield* TxReentrantLock.acquireWrite(lock)
        Assert.strictEquals(c1, 1)
        const c2 = yield* TxReentrantLock.acquireWrite(lock)
        Assert.strictEquals(c2, 2)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 2)

        yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 1)
        yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 0)
      })))

    it.effect("write lock holder can acquire read lock (reentrancy)", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        yield* TxReentrantLock.acquireWrite(lock)
        const readCount = yield* TxReentrantLock.acquireRead(lock)
        Assert.strictEquals(readCount, 1)
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), true)

        yield* TxReentrantLock.releaseRead(lock)
        yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), false)
      })))
  })

  describe("scoped operations", () => {
    it.effect("readLock scoped acquires and releases", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        yield* Effect.scoped(
          Effect.gen(function*() {
            yield* TxReentrantLock.readLock(lock)
            Assert.strictEquals(yield* Effect.tx(TxReentrantLock.readLocked(lock)), true)
          })
        )

        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.readLocked(lock)), false)
      }))

    it.effect("writeLock scoped acquires and releases", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        yield* Effect.scoped(
          Effect.gen(function*() {
            yield* TxReentrantLock.writeLock(lock)
            Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), true)
          })
        )

        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), false)
      }))

    it.effect("writeLock can be acquired reentrantly in the same scope", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        yield* Effect.scoped(
          Effect.gen(function*() {
            yield* TxReentrantLock.writeLock(lock)
            yield* TxReentrantLock.writeLock(lock)
            Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocks(lock)), 2)
          })
        )

        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), false)
      }))
  })

  describe("withLock operations", () => {
    it.effect("withReadLock runs effect and releases", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* TxReentrantLock.withReadLock(
          lock,
          Effect.gen(function*() {
            Assert.strictEquals(yield* Effect.tx(TxReentrantLock.readLocked(lock)), true)
            return "read-result"
          })
        )

        Assert.strictEquals(result, "read-result")
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.readLocked(lock)), false)
      }))

    it.effect("withWriteLock runs effect and releases", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* TxReentrantLock.withWriteLock(
          lock,
          Effect.gen(function*() {
            Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), true)
            return "write-result"
          })
        )

        Assert.strictEquals(result, "write-result")
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), false)
      }))

    it.effect("withLock is alias for withWriteLock", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* TxReentrantLock.withLock(
          lock,
          Effect.gen(function*() {
            Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), true)
            return "exclusive"
          })
        )

        Assert.strictEquals(result, "exclusive")
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.locked(lock)), false)
      }))

    it.effect("withReadLock releases on failure", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* Effect.exit(
          TxReentrantLock.withReadLock(
            lock,
            Effect.fail("boom")
          )
        )

        Assert.isExitFailure(result)
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.readLocked(lock)), false)
      }))

    it.effect("withWriteLock releases on failure", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* Effect.exit(
          TxReentrantLock.withWriteLock(
            lock,
            Effect.fail("boom")
          )
        )

        Assert.isExitFailure(result)
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), false)
      }))

    it.effect("withReadLock data-last (pipe) style", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* lock.pipe(
          TxReentrantLock.withReadLock(Effect.succeed("piped"))
        )

        Assert.strictEquals(result, "piped")
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.readLocked(lock)), false)
      }))

    it.effect("withWriteLock data-last (pipe) style", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const result = yield* lock.pipe(
          TxReentrantLock.withWriteLock(Effect.succeed("piped-write"))
        )

        Assert.strictEquals(result, "piped-write")
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.writeLocked(lock)), false)
      }))
  })

  describe("concurrency", () => {
    it.effect("multiple readers can proceed concurrently", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())

        const fiber1 = yield* Effect.forkChild(
          TxReentrantLock.withReadLock(lock, Effect.succeed(1))
        )
        const fiber2 = yield* Effect.forkChild(
          TxReentrantLock.withReadLock(lock, Effect.succeed(2))
        )
        const fiber3 = yield* Effect.forkChild(
          TxReentrantLock.withReadLock(lock, Effect.succeed(3))
        )

        const [r1, r2, r3] = yield* Effect.all([
          Fiber.join(fiber1),
          Fiber.join(fiber2),
          Fiber.join(fiber3)
        ])

        Assert.strictEquals(r1, 1)
        Assert.strictEquals(r2, 2)
        Assert.strictEquals(r3, 3)
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.locked(lock)), false)
      }))

    it.effect("writer blocks other writers", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())
        const order: Array<string> = []

        yield* Effect.tx(TxReentrantLock.acquireWrite(lock))

        const fiber = yield* Effect.forkChild(
          TxReentrantLock.withWriteLock(
            lock,
            Effect.sync(() => {
              order.push("child-wrote")
            })
          )
        )

        // Child should be blocked because we hold the write lock
        order.push("parent-releasing")
        yield* Effect.tx(TxReentrantLock.releaseWrite(lock))

        yield* Fiber.join(fiber)
        Assert.equals(order, ["parent-releasing", "child-wrote"])
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.locked(lock)), false)
      }))

    it.effect("writer blocks readers from other fibers", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())
        const order: Array<string> = []

        yield* Effect.tx(TxReentrantLock.acquireWrite(lock))

        const fiber = yield* Effect.forkChild(
          TxReentrantLock.withReadLock(
            lock,
            Effect.sync(() => {
              order.push("child-read")
            })
          )
        )

        order.push("parent-releasing")
        yield* Effect.tx(TxReentrantLock.releaseWrite(lock))

        yield* Fiber.join(fiber)
        Assert.equals(order, ["parent-releasing", "child-read"])
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.locked(lock)), false)
      }))

    it.effect("reader blocks writer from another fiber", () =>
      Effect.gen(function*() {
        const lock = yield* Effect.tx(TxReentrantLock.make())
        const order: Array<string> = []

        yield* Effect.tx(TxReentrantLock.acquireRead(lock))

        const fiber = yield* Effect.forkChild(
          TxReentrantLock.withWriteLock(
            lock,
            Effect.sync(() => {
              order.push("child-wrote")
            })
          )
        )

        order.push("parent-releasing")
        yield* Effect.tx(TxReentrantLock.releaseRead(lock))

        yield* Fiber.join(fiber)
        Assert.equals(order, ["parent-releasing", "child-wrote"])
        Assert.strictEquals(yield* Effect.tx(TxReentrantLock.locked(lock)), false)
      }))
  })

  describe("getters", () => {
    it.effect("readLocks counts total read locks", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        yield* TxReentrantLock.acquireRead(lock)
        yield* TxReentrantLock.acquireRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 2)

        yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 1)

        yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.readLocks(lock), 0)
      })))

    it.effect("writeLocks counts write lock depth", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 0)

        yield* TxReentrantLock.acquireWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 1)

        yield* TxReentrantLock.acquireWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 2)

        yield* TxReentrantLock.releaseWrite(lock)
        yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.writeLocks(lock), 0)
      })))

    it.effect("locked returns true when any lock is held", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), false)

        yield* TxReentrantLock.acquireRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), true)
        yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), false)

        yield* TxReentrantLock.acquireWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), true)
        yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(yield* TxReentrantLock.locked(lock), false)
      })))
  })

  describe("type guards", () => {
    it.effect("isTxReentrantLock identifies TxReentrantLock instances", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        Assert.isTrue(TxReentrantLock.isTxReentrantLock(lock))
        Assert.isFalse(TxReentrantLock.isTxReentrantLock({}))
        Assert.isFalse(TxReentrantLock.isTxReentrantLock(null))
        Assert.isFalse(TxReentrantLock.isTxReentrantLock(undefined))
      })))
  })

  describe("release without acquire", () => {
    it.effect("releaseRead without acquire returns 0", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        const result = yield* TxReentrantLock.releaseRead(lock)
        Assert.strictEquals(result, 0)
      })))

    it.effect("releaseWrite without acquire returns 0", () =>
      Effect.tx(Effect.gen(function*() {
        const lock = yield* TxReentrantLock.make()
        const result = yield* TxReentrantLock.releaseWrite(lock)
        Assert.strictEquals(result, 0)
      })))
  })

  it.effect("releases a scoped read lock when another fiber closes the scope", () =>
    Effect.gen(function*() {
      const lock = yield* TxReentrantLock.make()
      const scope = yield* Scope.make()
      const fiber = yield* TxReentrantLock.readLock(lock).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.forkChild
      )
      yield* Fiber.join(fiber)
      yield* Scope.close(scope, Exit.void)
      Assert.isFalse(yield* TxReentrantLock.readLocked(lock))
    }))

  it.effect("releases a scoped write lock when another fiber closes the scope", () =>
    Effect.gen(function*() {
      const lock = yield* TxReentrantLock.make()
      const scope = yield* Scope.make()
      const fiber = yield* TxReentrantLock.writeLock(lock).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.forkChild
      )
      yield* Fiber.join(fiber)
      yield* Scope.close(scope, Exit.void)
      Assert.isFalse(yield* TxReentrantLock.writeLocked(lock))
    }))
})
