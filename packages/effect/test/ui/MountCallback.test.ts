import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { Mount } from "effect/ui"

describe("callback mount delivery", () => {
  it.effect("delivers synchronously and serializes reentrant messages", () =>
    Effect.gen(function*() {
      let emit!: (n: number) => void
      const seen: Array<number> = []
      const Callback = Mount.makeCallback<{}, number, null>("Callback", {}, (_node, _args, _changes, send) =>
        Effect.sync(() => {
          emit = send
        }))
      const running = yield* Mount.run(Callback, {
        node: null,
        args: {},
        send: (n) =>
          Effect.sync(() => {
            seen.push(n)
            if (n === 1) {
              emit(2)
            }
          })
      }).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      emit(1)
      assert.deepStrictEqual(seen, [1, 2])
      yield* Fiber.interrupt(running)
      emit(3)
      assert.deepStrictEqual(seen, [1, 2])
    }))

  it.effect("keeps host deliveries in order when a send suspends", () =>
    Effect.gen(function*() {
      let emit!: (n: number) => void
      const gate = yield* Deferred.make<void>()
      const delivered = yield* Deferred.make<void>()
      const seen: Array<number> = []
      const Callback = Mount.makeCallback<{}, number, null>("Callback", {}, (_node, _args, _changes, send) =>
        Effect.sync(() => {
          emit = send
        }))
      const running = yield* Mount.run(Callback, {
        node: null,
        args: {},
        send: Effect.fnUntraced(function*(n) {
          if (n === 1) {
            yield* Deferred.await(gate)
          }
          seen.push(n)
          if (n === 2) {
            yield* Deferred.succeed(delivered, undefined)
          }
        })
      }).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      emit(1)
      emit(2)
      assert.deepStrictEqual(seen, [])
      yield* Deferred.succeed(gate, undefined)
      yield* Deferred.await(delivered)
      assert.deepStrictEqual(seen, [1, 2])
      yield* Fiber.interrupt(running)
    }))

  it.effect("serializes an asynchronous host and interrupts it on close", () =>
    Effect.gen(function*() {
      let emit!: (n: number) => void
      const gate = yield* Deferred.make<void>()
      const seen: Array<number> = []
      let interrupted = false
      const Callback = Mount.makeCallback<{}, number, null>("Callback", {}, (_node, _args, _changes, send) =>
        Effect.sync(() => {
          emit = send
        }))
      const running = yield* Mount.run(Callback, {
        node: null,
        args: {},
        send: (n) =>
          Effect.sync(() => {
            seen.push(n)
          }).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                interrupted = true
              })
            )
          )
      }).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      emit(1)
      emit(2)
      assert.deepStrictEqual(seen, [1])
      yield* Fiber.interrupt(running)
      assert.isTrue(interrupted)
      emit(3)
      assert.deepStrictEqual(seen, [1])
    }))

  it.effect("waits for a send interrupted by a reentrant unmount", () =>
    Effect.gen(function*() {
      let emit!: (n: number) => void
      let interrupted = false
      const Callback = Mount.makeCallback<{}, number, null>("Callback", {}, (_node, _args, _changes, send) =>
        Effect.sync(() => {
          emit = send
        }))
      let running!: Fiber.Fiber<void>
      running = yield* Mount.run(Callback, {
        node: null,
        args: {},
        send: () =>
          Effect.sync(() =>
            running.interruptUnsafe()
          ).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                interrupted = true
              })
            )
          )
      }).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      emit(1)
      yield* Fiber.await(running)
      assert.isTrue(interrupted)
    }))

  it.effect("stops queued delivery when a suspended host defects", () =>
    Effect.gen(function*() {
      let emit!: (n: number) => void
      const gate = yield* Deferred.make<void>()
      const seen: Array<number> = []
      const Callback = Mount.makeCallback<{}, number, null>("Callback", {}, (_node, _args, _changes, send) =>
        Effect.sync(() => {
          emit = send
        }))
      const running = yield* Mount.run(Callback, {
        node: null,
        args: {},
        send: (n) =>
          Effect.sync(() => {
            seen.push(n)
          }).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.andThen(Effect.die("host failed"))
          )
      }).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      emit(1)
      emit(2)
      yield* Deferred.succeed(gate, undefined)
      assert.deepStrictEqual(yield* Fiber.await(running), Exit.die("host failed"))
      assert.deepStrictEqual(seen, [1])
    }))

  it.effect("propagates a host defect through the mount", () =>
    Effect.gen(function*() {
      let emit!: (n: number) => void
      const Callback = Mount.makeCallback<{}, number, null>("Callback", {}, (_node, _args, _changes, send) =>
        Effect.sync(() => {
          emit = send
        }))
      const running = yield* Mount.run(Callback, {
        node: null,
        args: {},
        send: () =>
          Effect.die("host failed")
      }).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      emit(1)
      assert.deepStrictEqual(yield* Fiber.await(running), Exit.die("host failed"))
    }))
})
