/**
 * Spies record function calls and Effect executions for inspection in tests.
 * Use {@link make} for a callback, {@link wrap} for an object, or {@link layer}
 * for a service supplied by a layer.
 *
 * A function that returns an Effect records one call each time it creates or
 * returns the Effect. Use {@link effect} to track each execution separately.
 *
 * Use {@link awaitCalls} and {@link awaitRuns} to wait for counts, or
 * {@link awaitCall} and {@link awaitExit} to wait for a match.
 * Waits include existing records and can be interrupted or bounded
 * with `Effect.timeout`. Use {@link clear} to start a fresh history.
 *
 * @stability unstable
 * @since 4.2.2
 */
import type * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import type * as Exit from "../Exit.ts"
import { dual } from "../Function.ts"
import * as Layer from "../Layer.ts"
import * as Predicate from "../Predicate.ts"
import * as Result from "../Result.ts"
import type { Mutable, NoInfer } from "../Types.ts"
import { History } from "./internal/spy.ts"

/**
 * A function call with its arguments and a result containing the returned
 * value on success or the thrown value on failure. The result is `undefined`
 * while the call is in progress. The argument tuple is frozen. Its elements
 * retain their original identities.
 *
 * @stability unstable
 * @category models
 * @since 4.2.2
 */
export interface Call<Args extends ReadonlyArray<unknown>, A> {
  readonly args: Readonly<Args>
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

const callHistory = new WeakMap<object, History<Call<any, unknown>>>()
const runHistory = new WeakMap<object, History<Run<unknown, unknown>>>()

/**
 * Returns whether a value records function calls or Effect executions.
 * For a service returned by {@link wrap}, check the individual methods.
 *
 * @stability unstable
 * @category predicates
 * @since 4.2.2
 */
export const isSpy = (u: unknown): boolean => Predicate.isObjectKeyword(u) && (callHistory.has(u) || runHistory.has(u))

type Fn = (...args: Array<any>) => any

// A standalone matcher must accept every tuple the observed function can receive.
type MatchedFunction<F extends Fn, Args extends ReadonlyArray<unknown>> =
  & F
  & (Readonly<Parameters<F>> extends Readonly<Args> ? unknown : never)

const getHistory = <A extends object>(history: History<A> | undefined, message: string): History<A> => {
  if (history === undefined) throw new TypeError(message)
  return history
}

/**
 * Clears the live history of a function or Effect spy while preserving its
 * implementation. Throws a `TypeError` for a value that is not a spy.
 *
 * **Details**
 *
 * Previously returned argument snapshots are unchanged. In-flight calls and
 * runs still finish, but their records stay out of the cleared history.
 * Pending waits continue against the new history.
 *
 * @see {@link calls}
 * @see {@link runs}
 * @stability unstable
 * @category mutations
 * @since 4.2.2
 */
export const clear = (spy: Fn | Effect.Effect<unknown, unknown, unknown>): void => {
  const history = getHistory<object>(callHistory.get(spy) ?? runHistory.get(spy), "Expected a spy")
  history.clear()
}

const makeFunction = <F extends Fn>(
  f: F,
  receiver?: object,
  calls = new History<Call<ReadonlyArray<unknown>, unknown>>()
): F => {
  const spy = new Proxy(f, {
    apply(target, thisArg, args) {
      const call: Mutable<Call<ReadonlyArray<unknown>, unknown>> = { args: Object.freeze(args), result: undefined }
      calls.append(call)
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

// A proxy targeting the service directly cannot return a spy for a frozen
// own method. Keep the target extensible and forward operations to the service.
const serviceView = <S extends object>(service: S, get: (key: PropertyKey) => unknown): S => {
  if (typeof service === "function" || Array.isArray(service)) {
    return new Proxy(service, {
      get(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
        return descriptor?.configurable === false && descriptor.writable === false ? descriptor.value : get(key)
      }
    })
  }
  return new Proxy(Object.create(null) as S, {
    get: (_, key) => get(key),
    set: (_, key, value) => Reflect.set(service, key, value),
    has: (_, key) => Reflect.has(service, key),
    deleteProperty: (_, key) => Reflect.deleteProperty(service, key),
    ownKeys: () => Reflect.ownKeys(service),
    getPrototypeOf: () => Reflect.getPrototypeOf(service),
    getOwnPropertyDescriptor(_, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(service, key)
      return descriptor && { ...descriptor, configurable: true }
    },
    defineProperty: (_, key, descriptor) =>
      descriptor.configurable !== false && Reflect.defineProperty(service, key, descriptor),
    setPrototypeOf: (_, proto) => Reflect.setPrototypeOf(service, proto),
    preventExtensions: () => false
  })
}

const memberSource = (service: object, key: PropertyKey, value: Function): Function => {
  for (let current: object | null = service; current !== null; current = Reflect.getPrototypeOf(current)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(current, key)
    if (descriptor) return descriptor.get ?? value
  }
  return value
}

/**
 * Wraps a service and records calls to its methods, including methods on
 * frozen objects. Each method has its own history.
 *
 * **Details**
 *
 * By default, methods run with the original service as `this`, so private
 * fields work and calls through `this` bypass the spies. Set `receiver` to
 * `"wrapper"` to observe those calls on services that use ordinary properties.
 *
 * Functions returned by the same getter share history. Replacing a method
 * starts a new history. Effect values, service keys, unimplemented members
 * of `Layer.mock` and class declarations pass through unchanged.
 *
 * **Gotchas**
 *
 * - Keep the default receiver for methods that access private fields.
 * - List bound or proxied constructors in `exclude` to preserve their identity.
 * - Freeze the original object before wrapping it. The wrapper stays extensible
 *   so it can expose spies for frozen methods. On arrays and callable services,
 *   frozen own methods pass through unchanged.
 *
 * **Example** (Recording calls between service methods)
 *
 * ```ts import.meta.vitest
 * import { Spy } from "effect/testing"
 *
 * const store = Spy.wrap({
 *   get(key: string) { return key },
 *   read() { return this.get("current") }
 * }, { receiver: "wrapper" })
 *
 * store.read()
 * Spy.args(store.get) // => [["current"]]
 * ```
 *
 * @see {@link layer}
 * @stability unstable
 * @category constructors
 * @since 4.2.2
 */
export const wrap = <S extends object>(
  service: S,
  options?: {
    readonly receiver?: "service" | "wrapper" | undefined
    readonly exclude?: ReadonlyArray<keyof NoInfer<S>> | undefined
  }
): S => {
  const excluded: ReadonlyArray<PropertyKey> | undefined = options?.exclude?.map((key) =>
    typeof key === "number" ? String(key) : key
  )
  const members = new Map<PropertyKey, { source: Function; original: Function; spy: Fn }>()
  const wrapped: S = serviceView(service, (key) => {
    const value: unknown = Reflect.get(service, key)
    if (typeof value !== "function" || excluded?.includes(key) || Effect.isEffect(value)) return value
    const member = members.get(key)
    if (member?.original === value) return member.spy
    // Classes have a fixed prototype. Check the source too, since a regular
    // callable function can have a frozen prototype property.
    if (
      Object.getOwnPropertyDescriptor(value, "prototype")?.writable === false &&
      /^class(?:\s|[/{])/.test(Function.prototype.toString.call(value))
    ) return value
    const source = memberSource(service, key, value)
    const history = member?.source === source ? callHistory.get(member.spy) : undefined
    const spy = makeFunction(value as Fn, receiver, history)
    members.set(key, { source, original: value, spy })
    return spy
  })
  const receiver = options?.receiver === "wrapper" ? wrapped : service
  return wrapped
}

/**
 * Creates a layer that requires an existing service and provides a wrapped
 * version with fresh call histories for each independent layer build. The
 * `receiver` and `exclude` options work as in {@link wrap}.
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
export const layer = <I, S extends object>(
  service: Context.Key<I, S>,
  options?: {
    readonly receiver?: "service" | "wrapper" | undefined
    readonly exclude?: ReadonlyArray<keyof NoInfer<S>> | undefined
  }
): Layer.Layer<I, never, I> =>
  Layer.effect(service, Effect.map(Effect.service(service), (value) => wrap(value, options)))

const getCalls = <Args extends ReadonlyArray<unknown>, A>(spy: (...args: Args) => A): History<Call<Args, A>> =>
  getHistory(callHistory.get(spy), "Expected a function spy") as History<Call<Args, A>>

/**
 * Returns the live call history in invocation order. Throws a `TypeError`
 * if the function is not a function spy.
 *
 * **Gotchas**
 *
 * For overloaded functions, TypeScript infers the history from the last
 * overload. The history contains calls made through every overload.
 *
 * @see {@link args}
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const calls = <Args extends ReadonlyArray<unknown>, A>(
  spy: (...args: Args) => A
): ReadonlyArray<Call<Readonly<Args>, A>> => getCalls(spy).entries

/**
 * Returns a snapshot of the frozen argument tuples in invocation order. Throws a
 * `TypeError` if the function is not a function spy.
 *
 * @see {@link calls}
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const args = <Args extends ReadonlyArray<unknown>>(
  spy: (...args: Args) => unknown
): ReadonlyArray<Readonly<Args>> => calls(spy).map((call) => call.args)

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
  const runs = new History<Run<A, E>>()
  const spy = Effect.suspend(() => {
    const run: Mutable<Run<A, E>> = { exit: undefined }
    let complete: (() => void) | undefined
    // Install the finalizer before publishing the run. The scheduler can
    // yield and accept an interrupt between any two Effect instructions.
    return Effect.onExitPrimitive(
      Effect.suspend(() => {
        complete = runs.start(run)
        return effect
      }),
      (exit) => {
        run.exit = exit
        complete?.()
        return undefined
      }
    )
  })
  runHistory.set(spy, runs)
  return spy
}

const getRuns = <A, E, R>(spy: Effect.Effect<A, E, R>): History<Run<A, E>> =>
  getHistory(runHistory.get(spy), "Expected an effect spy") as History<Run<A, E>>

/**
 * Returns the live execution history in start order. Throws a `TypeError`
 * if the Effect was not created with {@link effect}.
 *
 * @stability unstable
 * @category getters
 * @since 4.2.2
 */
export const runs = <A, E, R>(spy: Effect.Effect<A, E, R>): ReadonlyArray<Run<A, E>> => getRuns(spy).entries

/**
 * Waits until a function spy has recorded at least `count` calls, including
 * calls already recorded and calls still in progress. The count must be a
 * non-negative safe integer.
 *
 * @see {@link awaitCall} to wait for specific arguments
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitCalls: {
  (count: number): (spy: Fn) => Effect.Effect<void>
  (spy: Fn, count: number): Effect.Effect<void>
} = dual(2, (spy: Fn, count: number) => Effect.suspend(() => getCalls(spy).awaitCount(count)))

/**
 * Waits for the first call whose argument tuple satisfies the predicate,
 * checking recorded calls in order before waiting for new ones. The returned
 * record may still be in progress. A refinement narrows its `args` tuple.
 *
 * **Details**
 *
 * Waiters observe calls in invocation order. A nested call made by a
 * predicate can finish before its arguments are checked. If a predicate
 * throws, the waiting fiber dies and the observed call proceeds normally.
 *
 * **Example** (Waiting for a ready notification)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Spy } from "effect/testing"
 *
 * const notify = Spy.make<[status: string, port: number]>()
 * const program = Effect.gen(function*() {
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
  <Args extends ReadonlyArray<unknown>, B extends Readonly<Args>>(
    refinement: Predicate.Refinement<Readonly<NoInfer<Args>>, B>
  ): <A>(spy: (...args: Args) => A) => Effect.Effect<Call<B, A>>
  <Args extends ReadonlyArray<unknown>>(
    predicate: Predicate.Predicate<Readonly<NoInfer<Args>>>
  ): <A>(spy: (...args: Args) => A) => Effect.Effect<Call<Readonly<Args>, A>>
  <Args extends ReadonlyArray<unknown>, B extends Readonly<Args>>(
    refinement: Predicate.Refinement<Readonly<Args>, B>
  ): <F extends Fn>(spy: MatchedFunction<F, Args>) => Effect.Effect<Call<B, ReturnType<F>>>
  <Args extends ReadonlyArray<unknown>>(
    predicate: Predicate.Predicate<Readonly<Args>>
  ): <F extends Fn>(spy: MatchedFunction<F, Args>) => Effect.Effect<Call<Readonly<Parameters<F>>, ReturnType<F>>>
  <Args extends ReadonlyArray<unknown>, A, B extends Readonly<Args>>(
    spy: (...args: Args) => A,
    refinement: Predicate.Refinement<Readonly<Args>, B>
  ): Effect.Effect<Call<B, A>>
  <Args extends ReadonlyArray<unknown>, A>(
    spy: (...args: Args) => A,
    predicate: Predicate.Predicate<Readonly<NoInfer<Args>>>
  ): Effect.Effect<Call<Readonly<Args>, A>>
} = dual(2, <Args extends ReadonlyArray<unknown>, A>(
  spy: (...args: Args) => A,
  predicate: Predicate.Predicate<Readonly<Args>>
) => Effect.suspend(() => getCalls(spy).awaitRecord((call) => predicate(call.args) ? call : undefined)))

/**
 * Waits until an Effect spy has started at least `count` runs, including
 * recorded runs that have already finished. The count must be a non-negative
 * safe integer.
 *
 * @see {@link awaitExit} to wait for completion
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitRuns: {
  (count: number): <A, E, R>(spy: Effect.Effect<A, E, R>) => Effect.Effect<void>
  <A, E, R>(spy: Effect.Effect<A, E, R>, count: number): Effect.Effect<void>
} = dual(
  2,
  <A, E, R>(spy: Effect.Effect<A, E, R>, count: number) => Effect.suspend(() => getRuns(spy).awaitCount(count))
)

/**
 * Waits for a completed run whose `Exit` satisfies the predicate. Checks
 * completed records in start order, then observes new exits as runs finish.
 *
 * **Details**
 *
 * The matching exit is returned as a value, including failures and
 * interruptions. A refinement such as `Exit.isFailure` narrows the result.
 * If the predicate throws, only the waiting fiber dies.
 *
 * **Example** (Reading the cause of a failed run)
 *
 * ```ts import.meta.vitest
 * import { Cause, Effect, Exit } from "effect"
 * import { Spy } from "effect/testing"
 *
 * const attempt = Effect.fail("busy").pipe(Spy.effect)
 * await Effect.runPromiseExit(attempt)
 *
 * const failure = await Effect.runPromise(attempt.pipe(Spy.awaitExit(Exit.isFailure)))
 * Cause.squash(failure.cause) // => "busy"
 * ```
 *
 * @see {@link awaitRuns}
 * @stability unstable
 * @category sequencing
 * @since 4.2.2
 */
export const awaitExit: {
  <A, E, B extends Exit.Exit<A, E>>(
    refinement: Predicate.Refinement<Exit.Exit<A, E>, B>
  ): (spy: Effect.Effect<A, E, unknown>) => Effect.Effect<B>
  <A, E>(
    predicate: Predicate.Predicate<Exit.Exit<A, E>>
  ): (spy: Effect.Effect<A, E, unknown>) => Effect.Effect<Exit.Exit<A, E>>
  <A, E, R, B extends Exit.Exit<A, E>>(
    spy: Effect.Effect<A, E, R>,
    refinement: Predicate.Refinement<Exit.Exit<A, E>, B>
  ): Effect.Effect<B>
  <A, E, R>(
    spy: Effect.Effect<A, E, R>,
    predicate: Predicate.Predicate<Exit.Exit<NoInfer<A>, NoInfer<E>>>
  ): Effect.Effect<Exit.Exit<A, E>>
} = dual(2, <A, E, R>(
  spy: Effect.Effect<A, E, R>,
  predicate: Predicate.Predicate<Exit.Exit<A, E>>
) =>
  Effect.suspend(() =>
    getRuns(spy).awaitRecord(({ exit }) => exit !== undefined && predicate(exit) ? exit : undefined)
  ))
