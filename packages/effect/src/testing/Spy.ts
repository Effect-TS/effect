/**
 * Spies record function calls and Effect executions for inspection in tests.
 * Use {@link make} to record the calls of a function, and {@link effect} to
 * also record every run of an Effect, or of the Effects a function returns.
 *
 * Create spies inside a test, or inside `Layer.sync` so that each layer build
 * gets its own. A spy shared between tests mixes their histories, and
 * {@link clear} only separates them when the tests run one at a time. Wrap the
 * service in its `of` method, as below, to infer the parameters of inline spies.
 *
 * Use {@link awaitCalls} and {@link awaitRuns} to wait for a count, or
 * {@link awaitCall} and {@link awaitExit} to wait for a match. Waits check the
 * existing history first, so they can start before or after the event. They
 * have no time limit of their own: use `Effect.timeout` to add one.
 *
 * **Example** (Testing how a service is used)
 *
 * ```ts import.meta.vitest
 * import { Context, Effect, Layer } from "effect"
 * import { Spy } from "effect/testing"
 *
 * class Users extends Context.Service<Users, {
 *   readonly load: (id: string) => Effect.Effect<string, string>
 * }>()("Users") {
 *   static readonly layerTest = Layer.sync(Users, () => Users.of({
 *     load: Spy.effect((id) => Effect.fail(`${id} is busy`))
 *   }))
 * }
 *
 * const program = Effect.gen(function*() {
 *   const users = yield* Users
 *   yield* users.load("ada").pipe(Effect.retry({ times: 2 }), Effect.ignore)
 *   return { args: Spy.args(users.load), runs: Spy.runs(users.load).length }
 * })
 *
 * await Effect.runPromise(Effect.provide(program, Users.layerTest)) // => { args: [["ada"]], runs: 3 }
 * ```
 *
 * @stability unstable
 * @since 4.2.2
 */
import * as Effect from "../Effect.ts"
import type * as Exit from "../Exit.ts"
import { identity } from "../Function.ts"
import type * as Predicate from "../Predicate.ts"
import * as Result from "../Result.ts"
import type { Mutable, NoInfer } from "../Types.ts"

/**
 * A finished function call: its arguments, and a result holding the returned
 * value on success or the thrown value on failure.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface Call<Args extends ReadonlyArray<unknown>, A> {
  readonly args: Readonly<Args>
  readonly result: Result.Result<A, unknown>
}

/**
 * One execution of an Effect, with its `Exit` or `undefined` while it is still
 * running. `args` are the arguments of the call that returned the Effect, and
 * are empty when the spy was made from an Effect.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface Run<Args extends ReadonlyArray<unknown>, A, E> {
  readonly args: Readonly<Args>
  readonly exit: Exit.Exit<A, E> | undefined
}

type Fn = (...args: Array<any>) => any
type EffectFn<A, E, R> = (...args: Array<any>) => Effect.Effect<A, E, R>

class History<T> {
  readonly records: Array<T> = []
  readonly waiters = new Set<() => void>()

  add(record: T): void {
    this.records.push(record)
    this.notify()
  }

  notify(): void {
    for (const check of this.waiters) check()
  }

  wait<B>(find: (records: ReadonlyArray<T>) => B | undefined): Effect.Effect<B> {
    return Effect.callback((resume) => {
      const check = () => {
        try {
          const found = find(this.records)
          if (found === undefined) return
          // Resuming runs the waiting fiber inline, inside the spied call.
          // Yield first so the caller of the spy continues before the waiter.
          resume(Effect.as(Effect.yieldNow, found))
        } catch (error) {
          resume(Effect.die(error))
        }
        this.waiters.delete(check)
      }
      this.waiters.add(check)
      check()
      return Effect.sync(() => this.waiters.delete(check))
    })
  }
}

const callHistory = new WeakMap<object, History<Call<any, any>>>()
const runHistory = new WeakMap<object, History<Run<any, any, any>>>()

const getHistory = <T>(histories: WeakMap<object, History<T>>, spy: object): History<T> => {
  const history = histories.get(spy)
  if (history === undefined) throw new TypeError("Expected a spy")
  return history
}

const spyOn = <F extends Fn>(
  f: F,
  onReturn: (value: ReturnType<F>, args: Parameters<F>) => ReturnType<F>
): F => {
  const history = new History<Call<any, any>>()
  const spy = new Proxy(f, {
    apply(target, self, args) {
      let result: Result.Result<ReturnType<F>, unknown>
      try {
        result = Result.succeed(onReturn(Reflect.apply(target, self, args), args as Parameters<F>))
      } catch (error) {
        result = Result.fail(error)
      }
      history.add({ args, result })
      if (Result.isFailure(result)) throw result.failure
      return result.success
    }
  })
  callHistory.set(spy, history)
  return spy
}

/**
 * Creates a function that records its calls and otherwise behaves like the
 * original, forwarding the receiver, arguments, return value and thrown errors.
 * Without an implementation it returns `undefined`.
 *
 * **Gotchas**
 *
 * A call is recorded when it returns or throws, so a spy that calls itself
 * records the inner call first.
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
 * @see {@link effect} to also record the runs of returned Effects
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const make: {
  <F extends Fn>(f: F): F
  <Args extends ReadonlyArray<unknown> = []>(): (...args: Args) => void
} = (f: Fn = () => undefined) => spyOn(f, identity)

const recordRuns = <A, E, R>(
  self: Effect.Effect<A, E, R>,
  args: ReadonlyArray<unknown>,
  history: History<Run<any, A, E>>
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const run: Mutable<Run<any, A, E>> = { args, exit: undefined }
    // Record the run once the finalizer is installed. The fiber can be
    // interrupted between any two instructions, and a run recorded earlier
    // could be left without an exit.
    return Effect.onExitPrimitive(
      Effect.suspend(() => {
        history.add(run)
        return self
      }),
      (exit) => {
        run.exit = exit
        history.notify()
        return undefined
      }
    )
  })

/**
 * Creates a spy that records every run of an Effect and its `Exit`, including
 * failures, defects and interruption. Given a function that returns an Effect,
 * it records the calls as {@link make} does, and the runs of the Effects those
 * calls return.
 *
 * **Gotchas**
 *
 * The spied Effect is always a plain Effect. If the original is an `Exit` or a
 * service key, its other properties are not available on the spy.
 *
 * **Example** (Distinguishing a call from the runs of its Effect)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Spy } from "effect/testing"
 *
 * const load = Spy.effect((id: string) => Effect.fail(`${id} is busy`))
 * const attempt = load("ada")
 * Spy.runs(load).length // => 0
 *
 * await Effect.runPromiseExit(Effect.retry(attempt, { times: 2 }))
 * Spy.calls(load).length // => 1
 * Spy.runs(load).length // => 3
 * ```
 *
 * @see {@link runs}
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const effect: {
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>
  <F extends EffectFn<any, any, any>>(f: F): F
} = (self: Effect.Effect<any, any, any> | EffectFn<any, any, any>): any => {
  const history = new History<Run<any, any, any>>()
  const spy = Effect.isEffect(self)
    ? recordRuns(self, [], history)
    : spyOn(self as EffectFn<any, any, any>, (effect, args) => recordRuns(effect, args, history))
  runHistory.set(spy, history)
  return spy
}

/**
 * Returns the live history of finished calls, in the order they finished.
 * Throws a `TypeError` if the function is not a spy.
 *
 * **Gotchas**
 *
 * For an overloaded function, the types describe the last overload only. The
 * history contains calls made through every overload.
 *
 * @see {@link args}
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const calls = <Args extends ReadonlyArray<unknown>, A>(
  spy: (...args: Args) => A
): ReadonlyArray<Call<Readonly<Args>, A>> => getHistory(callHistory, spy).records

/**
 * Returns the arguments of each call recorded so far. Throws a `TypeError` if
 * the function is not a spy.
 *
 * @see {@link calls} to also read the results
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const args = <Args extends ReadonlyArray<unknown>>(
  spy: (...args: Args) => unknown
): ReadonlyArray<Readonly<Args>> => calls(spy).map((call) => call.args)

/**
 * Returns the live history of runs, in the order they started. Throws a
 * `TypeError` if the value was not created with {@link effect}.
 *
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const runs: {
  <A, E, R>(spy: Effect.Effect<A, E, R>): ReadonlyArray<Run<[], A, E>>
  <Args extends ReadonlyArray<unknown>, A, E, R>(
    spy: (...args: Args) => Effect.Effect<A, E, R>
  ): ReadonlyArray<Run<Readonly<Args>, A, E>>
} = (spy: object): ReadonlyArray<Run<any, any, any>> => getHistory(runHistory, spy).records

/**
 * Clears the recorded calls and runs of a spy. Pending waits stay subscribed
 * and continue against the new history. Throws a `TypeError` if the value is
 * not a spy.
 *
 * **Gotchas**
 *
 * A run that is still in progress is removed too, and does not come back when
 * it finishes.
 *
 * @stability unstable
 * @category mutations
 * @since 4.2.2
 */
export const clear = (spy: Fn | Effect.Effect<any, any, any>): void => {
  const calls = callHistory.get(spy)
  const runs = runHistory.get(spy)
  if (calls === undefined && runs === undefined) throw new TypeError("Expected a spy")
  if (calls !== undefined) calls.records.length = 0
  if (runs !== undefined) runs.records.length = 0
}

const hasCount = (count: number) => (records: ReadonlyArray<unknown>): true | undefined =>
  records.length >= count ? true : undefined

/**
 * Waits until a function spy has recorded at least `count` calls, including
 * calls recorded before the wait started.
 *
 * @see {@link awaitCall} to wait for specific arguments
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitCalls = (spy: Fn, count: number): Effect.Effect<void> =>
  Effect.suspend(() => Effect.asVoid(getHistory(callHistory, spy).wait(hasCount(count))))

/**
 * Waits until at least `count` runs have started, including runs that started
 * before the wait.
 *
 * **Gotchas**
 *
 * The runs may still be in progress. Use {@link awaitExit} to wait for one to
 * finish.
 *
 * @see {@link awaitExit}
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitRuns = (
  spy: Effect.Effect<any, any, any> | EffectFn<any, any, any>,
  count: number
): Effect.Effect<void> => Effect.suspend(() => Effect.asVoid(getHistory(runHistory, spy).wait(hasCount(count))))

/**
 * Waits for a call whose arguments satisfy the predicate, and returns the first
 * match in the history. A refinement narrows the returned `args`.
 *
 * **Gotchas**
 *
 * - A call that was already recorded matches again. To wait for a later one,
 *   use a more specific predicate or {@link clear} the history first.
 * - The predicate can check the same call many times, so it must be pure. If it
 *   throws, the waiting fiber dies and the spied call is unaffected.
 *
 * **Example** (Waiting for a notification)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Spy } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const notify = Spy.make<[status: string, port: number]>()
 *   yield* Effect.forkChild(Effect.sync(() => notify("ready", 8080)))
 *   const call = yield* Spy.awaitCall(notify, ([status]) => status === "ready")
 *   return call.args[1]
 * })
 *
 * await Effect.runPromise(program) // => 8080
 * ```
 *
 * @see {@link awaitCalls}
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitCall: {
  <F extends Fn, B extends Readonly<Parameters<F>>>(
    spy: F,
    refinement: Predicate.Refinement<Readonly<Parameters<F>>, B>
  ): Effect.Effect<Call<B, ReturnType<F>>>
  <F extends Fn>(
    spy: F,
    predicate: Predicate.Predicate<Readonly<Parameters<F>>>
  ): Effect.Effect<Call<Readonly<Parameters<F>>, ReturnType<F>>>
} = (spy: Fn, predicate: Predicate.Predicate<any>) =>
  Effect.suspend(() => getHistory(callHistory, spy).wait((calls) => calls.find((call) => predicate(call.args))))

/**
 * Waits for a run to finish with an `Exit` that satisfies the predicate, and
 * returns the first match in the history. The exit is returned as a value, even
 * when it is a failure or an interruption. A refinement such as
 * `Exit.isFailure` narrows it.
 *
 * **Gotchas**
 *
 * - A run that already finished matches again. To wait for a later one, use a
 *   more specific predicate or {@link clear} the history first.
 * - The predicate can check the same exit many times, so it must be pure. If it
 *   throws, the waiting fiber dies and the spied run is unaffected.
 *
 * **Example** (Checking that work was interrupted)
 *
 * ```ts import.meta.vitest
 * import { Cause, Effect, Exit, Fiber } from "effect"
 * import { Spy } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const poll = Spy.effect(Effect.never)
 *   const fiber = yield* Effect.forkChild(poll)
 *   yield* Spy.awaitRuns(poll, 1)
 *   yield* Fiber.interrupt(fiber)
 *   const exit = yield* Spy.awaitExit(poll, Exit.isFailure)
 *   return Cause.hasInterruptsOnly(exit.cause)
 * })
 *
 * await Effect.runPromise(program) // => true
 * ```
 *
 * @see {@link awaitRuns}
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitExit: {
  <A, E, R, B extends Exit.Exit<A, E>>(
    spy: Effect.Effect<A, E, R> | EffectFn<A, E, R>,
    refinement: Predicate.Refinement<Exit.Exit<A, E>, B>
  ): Effect.Effect<B>
  <A, E, R>(
    spy: Effect.Effect<A, E, R> | EffectFn<A, E, R>,
    predicate: Predicate.Predicate<Exit.Exit<NoInfer<A>, NoInfer<E>>>
  ): Effect.Effect<Exit.Exit<A, E>>
} = (spy: Effect.Effect<any, any, any> | EffectFn<any, any, any>, predicate: Predicate.Predicate<any>) =>
  Effect.suspend(() =>
    getHistory(runHistory, spy).wait((runs) => runs.find(({ exit }) => exit !== undefined && predicate(exit))?.exit)
  )
