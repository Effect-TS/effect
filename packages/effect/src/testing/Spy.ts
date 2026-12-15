/**
 * Spies record function calls and Effect executions for inspection in tests.
 * Use {@link make} for a callback, {@link wrap} for an object, or {@link layer}
 * for a service supplied by a layer.
 *
 * A function that returns an Effect records one call each time it creates or
 * returns the Effect. Use {@link effect} to track each execution separately.
 *
 * @stability unstable
 * @since 4.2.2
 */
import type * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import type * as Exit from "../Exit.ts"
import * as Layer from "../Layer.ts"
import * as Predicate from "../Predicate.ts"
import * as Result from "../Result.ts"
import type { Mutable } from "../Types.ts"

/**
 * A function call with its arguments and a result containing the returned
 * value on success or the thrown value on failure. The result is `undefined`
 * while the call is in progress.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface Call<Args extends ReadonlyArray<unknown>, A> {
  readonly args: Args
  readonly result: Result.Result<A, unknown> | undefined
}

/**
 * An execution of an Effect with its final `Exit`, or `undefined` while the
 * execution is in progress.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface Run<A, E> {
  readonly exit: Exit.Exit<A, E> | undefined
}

const callHistory = new WeakMap<object, Array<Call<any, unknown>>>()
const runHistory = new WeakMap<object, Array<Run<unknown, unknown>>>()

/**
 * Returns whether a value records function calls or Effect executions.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.2
 */
export const isSpy = (u: unknown): boolean => Predicate.isObjectKeyword(u) && (callHistory.has(u) || runHistory.has(u))

type Fn = (...args: Array<any>) => any

/**
 * Clears the live history of a function or Effect spy while preserving its
 * implementation. Throws a `TypeError` for a value that is not a spy.
 *
 * **Details**
 *
 * Previously returned argument snapshots are unchanged. In-flight calls and
 * runs still finish, but their records stay out of the cleared history.
 *
 * @see {@link calls}
 * @see {@link runs}
 * @stability unstable
 * @category combinators
 * @since 4.2.2
 */
export const clear = (spy: Fn | Effect.Effect<unknown, unknown, unknown>): void => {
  const history = callHistory.get(spy) ?? runHistory.get(spy)
  if (history === undefined) throw new TypeError("Expected a spy")
  history.length = 0
}

const makeFunction = <F extends Fn>(f: F, receiver?: object): F => {
  const calls: Array<Call<ReadonlyArray<unknown>, unknown>> = []
  const spy = new Proxy(f, {
    apply(target, thisArg, args) {
      const call: Mutable<Call<ReadonlyArray<unknown>, unknown>> = { args, result: undefined }
      calls.push(call)
      try {
        const value = Reflect.apply(target, receiver ?? thisArg, args)
        call.result = Result.succeed(value)
        return value
      } catch (error) {
        call.result = Result.fail(error)
        throw error
      }
    }
  })
  callHistory.set(spy, calls)
  return spy
}

/**
 * Creates a function that records its calls and forwards the receiver,
 * arguments, return value and thrown errors unchanged. Without an
 * implementation, it records the arguments and returns `undefined`.
 *
 * **Example** (Checking callback arguments)
 *
 * ```ts import.meta.vitest
 * import { Spy } from "effect/testing"
 *
 * const onChange = Spy.make<[value: number]>()
 * onChange(1)
 * onChange(2)
 * Spy.args(onChange) // => [[1], [2]]
 * ```
 *
 * @see {@link calls}
 * @see {@link effect} to record executions of a returned Effect
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const make: {
  <F extends Fn>(f: F): F
  <Args extends ReadonlyArray<unknown> = []>(): (...args: Args) => void
} = (f: Fn = () => undefined) => makeFunction(f)

/**
 * Wraps a service so each method records calls and runs with the original
 * service as its receiver. Repeated reads of the same method share a spy.
 *
 * **Details**
 *
 * Effect members pass through unchanged, including callable Effects such as
 * service keys and unimplemented methods from `Layer.mock`.
 *
 * **Gotchas**
 *
 * The wrapper uses a proxy. JavaScript prevents it from wrapping own methods
 * that are both non-configurable and non-writable, such as frozen methods.
 *
 * @see {@link layer}
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const wrap = <S extends object>(service: S): S => {
  const members = new Map<PropertyKey, { original: Function; spy: Function }>()
  return new Proxy(service, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== "function" || Effect.isEffect(value)) return value
      const member = members.get(key)
      if (member?.original === value) return member.spy
      const spy = makeFunction(value as Fn, target)
      members.set(key, { original: value, spy })
      return spy
    }
  })
}

/**
 * Creates a layer that requires an existing service and provides a wrapped
 * version with fresh call histories for each independent layer build.
 *
 * **Example** (Observing a mock service)
 *
 * ```ts import.meta.vitest
 * import { Context, Effect, Layer } from "effect"
 * import { Spy } from "effect/testing"
 *
 * class Mailer extends Context.Service<Mailer, {
 *   readonly send: (to: string) => Effect.Effect<void>
 * }>()("Mailer") {}
 *
 * const layer = Spy.layer(Mailer).pipe(
 *   Layer.provide(Layer.mock(Mailer, { send: () => Effect.void }))
 * )
 * const program = Effect.gen(function*() {
 *   const mailer = yield* Mailer
 *   yield* mailer.send("ada")
 *   return Spy.args(mailer.send)
 * })
 *
 * await Effect.runPromise(Effect.provide(program, layer)) // => [["ada"]]
 * ```
 *
 * @see {@link wrap}
 * @stability unstable
 * @category layers
 * @since 4.2.2
 */
export const layer = <I, S extends object>(service: Context.Key<I, S>): Layer.Layer<I, never, I> =>
  Layer.effect(service, Effect.map(Effect.service(service), wrap))

/**
 * Returns the live call history in invocation order. Throws a `TypeError`
 * if the function is not a function spy.
 *
 * @see {@link args}
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const calls = <Args extends ReadonlyArray<unknown>, A>(
  spy: (...args: Args) => A
): ReadonlyArray<Call<Args, A>> => {
  const history = callHistory.get(spy)
  if (history === undefined) throw new TypeError("Expected a function spy")
  return history as ReadonlyArray<Call<Args, A>>
}

/**
 * Returns a snapshot of the argument lists in invocation order. Throws a
 * `TypeError` if the function is not a function spy.
 *
 * @see {@link calls}
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const args = <Args extends ReadonlyArray<unknown>>(
  spy: (...args: Args) => unknown
): ReadonlyArray<Args> => calls(spy).map((call) => call.args)

/**
 * Creates an Effect that records each execution and its final `Exit`,
 * including failures, defects and interruptions.
 *
 * **Gotchas**
 *
 * The wrapper is a plain Effect even when the input is an `Exit` or a service key.
 *
 * **Example** (Running the result of one call multiple times)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Spy } from "effect/testing"
 *
 * const load = Spy.make(() => Spy.effect(Effect.fail("busy")))
 * const attempt = load()
 * await Effect.runPromiseExit(Effect.retry(attempt, { times: 2 }))
 *
 * Spy.calls(load).length // => 1
 * Spy.runs(attempt).length // => 3
 * ```
 *
 * @see {@link runs}
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const effect = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
  const runs: Array<Run<A, E>> = []
  const spy = Effect.suspend(() => {
    const run: Mutable<Run<A, E>> = { exit: undefined }
    runs.push(run)
    return Effect.onExit(effect, (exit) =>
      Effect.sync(() => {
        run.exit = exit
      }))
  })
  runHistory.set(spy, runs)
  return spy
}

/**
 * Returns the live execution history in start order. Throws a `TypeError`
 * if the Effect was not created with {@link effect}.
 *
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const runs = <A, E, R>(spy: Effect.Effect<A, E, R>): ReadonlyArray<Run<A, E>> => {
  const history = runHistory.get(spy)
  if (history === undefined) throw new TypeError("Expected an effect spy")
  return history as ReadonlyArray<Run<A, E>>
}
