/**
 * Shares one running execution between callers that ask for the same key.
 *
 * A `SingleFlight` collapses concurrent calls with equal keys into a single run
 * of the effect, so a burst of identical requests reaches a database or an API
 * once. Unlike a cache, nothing is kept after the run finishes: the next call
 * starts a new run.
 *
 * The shared run lives as long as at least one caller is waiting. When the last
 * waiting caller is interrupted, the run is interrupted too, so cancelling
 * every interested caller cancels the work.
 *
 * @stability experimental
 * @since 4.2.2
 */
import * as Effect from "./Effect.ts"
import * as Fiber from "./Fiber.ts"
import * as MutableHashMap from "./MutableHashMap.ts"
import * as Option from "./Option.ts"
import { hasProperty } from "./Predicate.ts"

const TypeId = "~effect/SingleFlight"

interface Flight {
  fiber: Fiber.Fiber<any, any> | undefined
  waiters: number
}

/**
 * A set of in-flight executions, one per key.
 *
 * @stability experimental
 * @category models
 * @since 4.2.2
 */
export interface SingleFlight<Key> {
  readonly [TypeId]: typeof TypeId
  /** @internal */
  readonly "~key": (key: Key) => Key
}

class SingleFlightImpl<Key> implements SingleFlight<Key> {
  readonly [TypeId]: typeof TypeId = TypeId
  readonly "~key" = (key: Key) => key
  readonly flights = MutableHashMap.empty<Key, Flight>()
}

const flightsOf = <Key>(self: SingleFlight<Key>) => (self as SingleFlightImpl<Key>).flights

/**
 * Checks whether a value is a `SingleFlight`.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.2
 */
export const isSingleFlight = (u: unknown): u is SingleFlight<unknown> => hasProperty(u, TypeId)

/**
 * Creates a `SingleFlight` with no runs in progress.
 *
 * **Details**
 *
 * Keys are compared with `Equal`, so structural keys such as `Data.Class` instances work
 * the same way as primitive ones.
 *
 * **Example** (Creating a single flight)
 *
 * ```ts import.meta.vitest
 * import { Effect, SingleFlight } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const flights = yield* SingleFlight.make<string>()
 *   return yield* SingleFlight.size(flights)
 * })
 *
 * Effect.runSync(program) // => 0
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.2
 */
export const make = <Key = unknown>(): Effect.Effect<SingleFlight<Key>> =>
  Effect.sync(() => new SingleFlightImpl<Key>())

/**
 * Returns the number of keys that currently have a run in progress.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.2
 */
export const size = <Key>(self: SingleFlight<Key>): Effect.Effect<number> =>
  Effect.sync(() => MutableHashMap.size(flightsOf(self)))

/**
 * Runs an effect for a key, or waits for the run already in progress for it.
 *
 * **When to use**
 *
 * Use to stop a burst of identical requests, such as a cache miss hit by many
 * fibers at once, from repeating the same work.
 *
 * **Details**
 *
 * - The first caller for a key starts the run. Callers that arrive while it is
 *   running wait for it and receive the same success, failure, or defect.
 * - Once the run finishes, nothing is remembered. The next caller starts a new
 *   run, so failures are not cached either.
 * - The run is independent of the caller that started it. If that caller is
 *   interrupted while others wait, the run continues.
 * - When every waiting caller has been interrupted, the run is interrupted and
 *   its finalizers complete before the last caller's interruption does.
 * - Different keys run independently.
 *
 * **Gotchas**
 *
 * - Only the first caller's effect runs, with that caller's services. The
 *   effects passed by later callers with the same key are ignored, so use a key
 *   that identifies the whole computation.
 * - A run that never finishes keeps its key occupied until every waiter is
 *   interrupted.
 *
 * **Example** (Sharing one lookup between concurrent callers)
 *
 * ```ts import.meta.vitest
 * import { Effect, SingleFlight } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const flights = yield* SingleFlight.make<string>()
 *   let lookups = 0
 *   const lookup = Effect.sync(() => ++lookups).pipe(Effect.delay("10 millis"))
 *
 *   const results = yield* Effect.all([
 *     SingleFlight.run(flights, "user-1", lookup),
 *     SingleFlight.run(flights, "user-1", lookup),
 *     SingleFlight.run(flights, "user-1", lookup)
 *   ], { concurrency: "unbounded" })
 *   return [results, lookups]
 * })
 *
 * await Effect.runPromise(program) // => [[1, 1, 1], 1]
 * ```
 *
 * @see {@link make} for creating a `SingleFlight`
 * @stability experimental
 * @category combinators
 * @since 4.2.2
 */
export const run: {
  <Key>(self: SingleFlight<Key>, key: Key): <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  <Key, A, E, R>(
    self: SingleFlight<Key>,
    key: Key,
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<A, E, R>
} = function<Key, A, E, R>(
  self: SingleFlight<Key>,
  key: Key,
  effect?: Effect.Effect<A, E, R>
): any {
  return arguments.length >= 3 ? runImpl(self, key, effect!) : (effect: Effect.Effect<A, E, R>) =>
    runImpl(self, key, effect)
}

const runImpl = <Key, A, E, R>(
  self: SingleFlight<Key>,
  key: Key,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) => {
    const existing = MutableHashMap.get(flightsOf(self), key)
    if (Option.isSome(existing)) {
      return join(self, key, existing.value, restore)
    }
    // The entry is registered before the run starts, so a run that finishes
    // immediately still finds it to remove.
    const flight: Flight = { fiber: undefined, waiters: 0 }
    MutableHashMap.set(flightsOf(self), key, flight)
    return Effect.flatMap(
      Effect.forkDetach(Effect.onExit(effect, () => Effect.sync(() => remove(self, key, flight)))),
      (fiber) => {
        flight.fiber = fiber
        return join(self, key, flight, restore)
      }
    )
  })

const remove = <Key>(self: SingleFlight<Key>, key: Key, flight: Flight) => {
  const current = MutableHashMap.get(flightsOf(self), key)
  if (Option.isSome(current) && current.value === flight) {
    MutableHashMap.remove(flightsOf(self), key)
  }
}

const join = <Key, A, E, R>(
  self: SingleFlight<Key>,
  key: Key,
  flight: Flight,
  restore: <X, Y, Z>(effect: Effect.Effect<X, Y, Z>) => Effect.Effect<X, Y, Z>
): Effect.Effect<A, E, R> => {
  flight.waiters++
  return Effect.ensuring(
    restore(Effect.suspend(() => Fiber.join(flight.fiber!))),
    Effect.suspend(() => {
      if (--flight.waiters > 0) return Effect.void
      // Nobody is waiting any more: stop the run, and let new callers start a fresh one
      remove(self, key, flight)
      return Fiber.interrupt(flight.fiber!)
    })
  )
}
