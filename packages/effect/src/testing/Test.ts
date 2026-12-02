/**
 * Declares tests as a tree of specs. Suites group tests, and aspects such as
 * `timeout`, `retries` or `provide` configure everything beneath them.
 * `TestExecutor` runs the tree.
 *
 * A test file's specs are what its default export registers ({@link register}),
 * which must provide every service they need.
 *
 * **Example** (A test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export default Test.register(function*() {
 *   yield* Test.suite("math", function*() {
 *     yield* Test.test("adds", function*() {
 *       if (1 + 1 !== 2) throw new Error("expected 2")
 *     })
 *
 *     yield* Test.test("flaky", Effect.void).pipe(Test.retries(2))
 *
 *     yield* Test.test("slow", Effect.void).pipe(Test.timeout("30 seconds"))
 *   }).pipe(Test.timeout("5 seconds"), Test.concurrent(4))
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import type * as Arbitrary from "../Arbitrary.ts"
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import { dual, identity } from "../Function.ts"
import * as Inspectable from "../Inspectable.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Pipeable from "../Pipeable.ts"
import * as Predicate from "../Predicate.ts"
import type * as Scope from "../Scope.ts"
import type * as Types from "../Types.ts"
import { SingleShotGen } from "../Utils.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestProperty from "./TestProperty.ts"
import * as TestRandom from "./TestRandom.ts"
import * as TestResult from "./TestResult.ts"
import * as TestServices from "./TestServices.ts"
import * as TestSettings from "./TestSettings.ts"

const TypeId = "~effect/testing/Test/Spec"

const RegisteredTypeId = "~effect/testing/Test/Registered"

// -----------------------------------------------------------------------------
// Spec
// -----------------------------------------------------------------------------

/**
 * A tree of tests.
 *
 * **Details**
 *
 * `R` is the services the tests need, other than `Scope`, which whoever runs
 * them provides to each test.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Spec<R = never> = Labeled<R> | Multiple<R> | Exec<R> | Around<R> | Dynamic<R> | Case<R>

/**
 * A named subtree.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Labeled<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Labeled"
  readonly label: string
  readonly spec: Spec<R>
}

/**
 * A group of subtrees.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Multiple<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Multiple"
  readonly specs: ReadonlyArray<Spec<R>>
}

/**
 * Sets how many children of each group beneath run at once.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Exec<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Exec"
  readonly concurrency: Types.Concurrency
  readonly spec: Spec<R>
}

/**
 * A subtree wrapped in setup that runs once, in a `Scope` that stays open until
 * everything beneath has run. The services `setup` produces are provided to
 * everything beneath.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Around<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Around"
  readonly setup: Effect.Effect<Context.Context<never>, TestResult.Failure, R | Scope.Scope>
  readonly spec: Spec<any>
}

/**
 * A spec made when the run reaches it, by an `Effect` that runs once, in a
 * `Scope` that stays open until what it made has run. What it makes takes its
 * place in the tree.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Dynamic<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Dynamic"
  readonly spec: Effect.Effect<Spec<any>, TestResult.Failure, R | Scope.Scope>
}

/**
 * A test: an `Effect` that runs it once and succeeds with a `TestResult.Success` or
 * fails with a `TestResult.Failure`, the annotations known before it runs, and how
 * often the runner runs it.
 *
 * **Details**
 *
 * `retries` is how many more times the runner runs it after it fails, and
 * `repeats` how many times in a row it has to pass ({@link retries},
 * {@link repeats}); `undefined` when no aspect set them (no retries, one run).
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Case<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Case"
  readonly test: Effect.Effect<TestResult.Success, TestResult.Failure, R | Scope.Scope>
  readonly annotations: TestAnnotation.AnnotationMap
  readonly retries: number | undefined
  readonly repeats: number | undefined
}

/**
 * Companion namespace for {@link Spec}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Spec {
  /**
   * What every case of a {@link Spec} shares: the services it needs, being
   * pipeable and inspectable, and yielding itself once, so that a block of
   * {@link suite} can yield it.
   *
   * @stability unstable
   * @category models
   * @since 4.1.8
   */
  export interface Proto<out R> extends Pipeable.Pipeable, Inspectable.Inspectable {
    readonly [TypeId]: { readonly _R: Types.Covariant<R> }
    [Symbol.iterator](): Iterator<Spec<R>, void>
  }

  /**
   * The services a spec needs.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<S> = S extends Proto<infer R> ? R : never

  /**
   * A constraint matching any spec.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Any = Spec<any>
}

/**
 * Checks whether a value is a {@link Spec}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isSpec = (u: unknown): u is Spec<unknown> => Predicate.hasProperty(u, TypeId)

const SpecProto = {
  ...Pipeable.Prototype,
  ...Inspectable.BaseProto,
  [TypeId]: { _R: identity },
  [Symbol.iterator](this: Spec<unknown>) {
    return new SingleShotGen(this)
  },
  toJSON(this: Spec<unknown>) {
    switch (this._tag) {
      case "Labeled":
        return { _id: "Spec", _tag: this._tag, label: this.label, spec: Inspectable.toJson(this.spec) }
      case "Multiple":
        return { _id: "Spec", _tag: this._tag, specs: this.specs.map((spec) => Inspectable.toJson(spec)) }
      case "Exec":
        return { _id: "Spec", _tag: this._tag, concurrency: this.concurrency, spec: Inspectable.toJson(this.spec) }
      case "Around":
        return { _id: "Spec", _tag: this._tag, spec: Inspectable.toJson(this.spec) }
      case "Dynamic":
        return { _id: "Spec", _tag: this._tag }
      case "Case":
        return {
          _id: "Spec",
          _tag: this._tag,
          annotations: this.annotations,
          ...(this.retries === undefined ? {} : { retries: this.retries }),
          ...(this.repeats === undefined ? {} : { repeats: this.repeats })
        }
    }
  }
}

const make = <S extends Spec<any>>(
  fields: Omit<S, keyof Spec.Proto<any>>
): S => Object.assign(Object.create(SpecProto), fields)

/**
 * Names a subtree.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const labeled = <R>(label: string, spec: Spec<R>): Spec<R> => make<Labeled<R>>({ _tag: "Labeled", label, spec })

/**
 * Groups subtrees.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const multiple = <S extends Spec<any>>(specs: ReadonlyArray<S>): Spec<Spec.Services<S>> =>
  make<Multiple<any>>({ _tag: "Multiple", specs })

/**
 * Sets how many children of each group beneath run at once.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const exec = <R>(concurrency: Types.Concurrency, spec: Spec<R>): Spec<R> =>
  make<Exec<R>>({ _tag: "Exec", concurrency, spec })

/**
 * Wraps a subtree in setup that runs once in a `Scope`. The services `effect`
 * produces are provided to everything beneath.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const setup = <ROut, R2, R>(
  effect: Effect.Effect<Context.Context<ROut>, TestResult.Failure, R2>,
  spec: Spec<R>
): Spec<Exclude<R2, Scope.Scope> | Exclude<R, ROut>> =>
  make<Around<any>>({ _tag: "Around", setup: effect as Around<any>["setup"], spec })

// The spec `spec` makes when it runs
const makeDynamic = <R>(
  spec: Effect.Effect<Spec<any>, TestResult.Failure, R>
): Spec<Exclude<R, Scope.Scope>> => make<Dynamic<any>>({ _tag: "Dynamic", spec })

// A test case from an `Effect` that already reports a `Success` or a
// `Failure`.
const makeCase = <R>(
  test: Effect.Effect<TestResult.Success, TestResult.Failure, R>,
  annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty,
  runs: { readonly retries: number | undefined; readonly repeats: number | undefined } = {
    retries: undefined,
    repeats: undefined
  }
): Spec<Exclude<R, Scope.Scope>> =>
  make<Case<any>>({ _tag: "Case", test, annotations, retries: runs.retries, repeats: runs.repeats })

// The same test case with another `test` and `annotations`
const updateCase = <R>(
  testCase: Case<any>,
  test: Effect.Effect<TestResult.Success, TestResult.Failure, R>,
  annotations: TestAnnotation.AnnotationMap = testCase.annotations
): Spec<Exclude<R, Scope.Scope>> => makeCase(test, annotations, testCase)

// -----------------------------------------------------------------------------
// Settings
// -----------------------------------------------------------------------------

// An aspect that changes the settings of each test beneath, which the test
// reads when it runs. The aspect nearest to a test changes them last, so it wins.
const setting = (f: (settings: TestSettings.Settings) => TestSettings.Settings): Aspect =>
  each((test) => Effect.updateService(test, TestSettings.CurrentSettings, f))

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

// One run of the body, on a fiber of its own so that the fibers it forks with
// `Effect.forkChild` end with it. The fiber is detached from the caller, so a
// timeout can return without waiting for the body to finish interrupting;
// interrupting the caller interrupts the body and waits for it. The timeout
// runs on the live clock: the body keeps the clock it was forked with.
const attempt = (
  body: Effect.Effect<void, unknown, any>,
  timeout: Duration.Duration | undefined
): Effect.Effect<Exit.Exit<void, unknown>, never, any> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Effect.forkDetach(restore(body), { startImmediately: true }), (fiber) => {
      // Interrupting this only stops the wait: the timeout uses that to return at once.
      const awaitBody = restore(Fiber.await(fiber))
      const result = timeout === undefined || !Duration.isFinite(timeout)
        ? Effect.map(awaitBody, Option.some)
        : Effect.provideService(Effect.timeoutOption(awaitBody, timeout), Clock.Clock, Clock.Clock.defaultValue())
      return result.pipe(
        Effect.onInterrupt(() => Fiber.interrupt(fiber)),
        Effect.flatMap(Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            Effect.as(
              Effect.forkDetach(Fiber.interrupt(fiber)),
              Exit.fail(new Cause.TimeoutError(`Timeout of ${Duration.format(timeout!)} exceeded`))
            )
        }))
      )
    })
  )

// One run of the body, within its timeout
const runBody = (body: Effect.Effect<void, unknown, any>): Effect.Effect<TestResult.Success, TestResult.Failure, any> =>
  Effect.gen(function*() {
    const exit = yield* attempt(body, (yield* TestSettings.CurrentSettings).timeout)
    return Exit.isSuccess(exit) ? TestResult.succeeded : yield* Effect.fail(TestResult.failed(exit.cause))
  })

/**
 * Creates a test from an `Effect` or a generator function.
 *
 * **Details**
 *
 * Each run gets its own `Scope`, services and fiber, so fibers the body
 * forks end with it. A body that fails, dies or is interrupted fails the test.
 *
 * **Example** (Tests with each kind of body)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.test("an Effect", Effect.void)
 * Test.test("a generator function", function*() {
 *   yield* Effect.void
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const test: {
  <A, E, R>(label: string, body: Effect.Effect<A, E, R>): Spec<Exclude<R, Scope.Scope>>
  <Eff extends Effect.Effect<any, any, any>, AEff>(
    label: string,
    body: () => Generator<Eff, AEff, never>
  ): Spec<
    Exclude<
      [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never,
      Scope.Scope
    >
  >
} = (
  label: string,
  body: Effect.Effect<unknown, unknown, any> | (() => Generator<Effect.Effect<any, any, any>, unknown, never>)
): Spec<any> => labeled(label, makeCase(runBody(Effect.asVoid(typeof body === "function" ? Effect.gen(body) : body))))

/**
 * Creates a test from a plain or `async` function, and waits for the Promise
 * it returns. A function that throws or rejects fails the test.
 *
 * **Example** (Plain and async tests)
 *
 * ```ts
 * import { Test } from "effect/testing"
 *
 * Test.fn("adds", () => {
 *   if (1 + 1 !== 2) throw new Error("1 + 1 is not 2")
 * })
 * Test.fn("fetches", async () => {
 *   await Promise.resolve()
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const fn = <Out extends void | PromiseLike<unknown>>(label: string, f: () => Out): Spec<never> =>
  test(
    label,
    Effect.suspend(() => {
      const out = f()
      return Predicate.isPromiseLike(out) ? Effect.asVoid(Effect.promise(() => out)) : Effect.void
    })
  )

const toFailure = <A, R>(effect: Effect.Effect<A, unknown, R>): Effect.Effect<A, TestResult.Failure, R> =>
  Effect.catchCause(effect, (cause) => Effect.fail(TestResult.failed(cause)))

/**
 * Groups specs, from a list or from a block, under a label when given one.
 *
 * **Details**
 *
 * A block is a generator function that yields the suite's specs, in order.
 * It runs once, when the suite is built, so the suite is known then, as a
 * list is: values its tests share are its locals, and loops yield a test for
 * each input. Its services are those of the specs it yields. It cannot yield
 * an `Effect`: a suite that needs one to make its tests is {@link dynamic}.
 * Aspects go on the suite or on the specs yielded, with `pipe`.
 *
 * **Example** (A suite as a list)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * const inputs = [1, 2, 3]
 *
 * Test.suite("math", [
 *   Test.test("adds", Effect.void),
 *   Test.suite("division", [Test.test("by zero", Effect.void)]),
 *   ...inputs.map((input) => Test.test(`doubles ${input}`, Effect.void))
 * ]).pipe(Test.timeout("5 seconds"))
 * ```
 *
 * **Example** (The same suite as a block)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.suite("math", function*() {
 *   const inputs = [1, 2, 3]
 *   yield* Test.test("adds", Effect.void)
 *   yield* Test.suite("division", function*() {
 *     yield* Test.test("by zero", Effect.void)
 *   })
 *   for (const input of inputs) yield* Test.test(`doubles ${input}`, Effect.void)
 * }).pipe(Test.timeout("5 seconds"))
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const suite: {
  <const S extends ReadonlyArray<Spec.Any>>(children: S): Spec<Spec.Services<S[number]>>
  <Y extends Spec.Any>(block: () => Generator<Y, void, never>): Spec<Spec.Services<Y>>
  <const S extends ReadonlyArray<Spec.Any>>(label: string, children: S): Spec<Spec.Services<S[number]>>
  <Y extends Spec.Any>(label: string, block: () => Generator<Y, void, never>): Spec<Spec.Services<Y>>
} = (...args: [Children] | [string, Children]): Spec<any> => {
  const [label, children] = args.length === 1 ? [undefined, args[0]] : args
  const group = multiple(
    typeof children === "function"
      ? runBlock(label === undefined ? "Test.suite" : `Test.suite("${label}")`, children)
      : children
  )
  return label === undefined ? group : labeled(label, group)
}

type Children = ReadonlyArray<Spec.Any> | (() => Generator<Spec.Any, void, never>)

// Runs a block of `suite` or `register`, named `caller` in errors, to its end,
// and returns the specs it yielded
const runBlock = (
  caller: string,
  block: () => Generator<Spec.Any, void, never>
): ReadonlyArray<Spec.Any> => {
  const specs: Array<Spec.Any> = []
  const iterator = block()
  let state = iterator.next()
  while (!state.done) {
    const value: unknown = state.value
    if (!isSpec(value)) {
      throw new TypeError(
        `${caller}: a block yields specs only, but it yielded ${Inspectable.toStringUnknown(value)}`
      )
    }
    specs.push(value)
    state = iterator.next()
  }
  return specs
}

/**
 * The specs of a test file, as {@link register} makes them.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Registered extends Multiple<never> {
  readonly [RegisteredTypeId]: typeof RegisteredTypeId
}

/**
 * Registers the specs of a test file, which it exports as its default export.
 *
 * **Details**
 *
 * The block yields the file's specs, in order, as a block of {@link suite}
 * does, and runs once, when the file is loaded. Each spec it yields must
 * provide every service it needs: one that still needs a service is a type
 * error. The runner reads a file's default export only (`TestLoader.fromModule`),
 * so a file can export anything else.
 *
 * **Example** (A test file)
 *
 * ```ts
 * import { Effect, Layer } from "effect"
 * import { Test } from "effect/testing"
 *
 * export default Test.register(function*() {
 *   yield* Test.test("adds", Effect.void)
 *
 *   yield* Test.suite("division", function*() {
 *     yield* Test.test("by zero", Effect.void)
 *   })
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const register = <Y extends Spec<never>>(block: () => Generator<Y, void, never>): Registered =>
  make<Registered>({
    _tag: "Multiple",
    specs: runBlock("Test.register", block) as ReadonlyArray<Spec<never>>,
    [RegisteredTypeId]: RegisteredTypeId
  })

/**
 * Checks whether a value is the specs of a test file ({@link register}).
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isRegistered = (u: unknown): u is Registered => Predicate.hasProperty(u, RegisteredTypeId)

/**
 * Creates a spec that an `Effect` or a generator function makes when the run
 * reaches it, under a label when given one: one spec, or an iterable of
 * specs, which form a group.
 *
 * **Details**
 *
 * It runs once, with its own services, in a `Scope` that stays open until
 * what it made has run. What it makes takes its place in the tree, and its
 * tests are discovered then (`TestEvent.Discovered`). When it fails, the
 * suite fails. Aspects apply to what it makes, and {@link ignore} keeps it
 * from running.
 *
 * How long a service it uses lives depends on how it gets it:
 *
 * - `Effect.provide` or `Effect.scoped` on the `Effect`: until the `Effect`
 *   has made its specs, before any of them runs.
 * - Acquired in the `Effect` itself, such as with `Layer.build` or
 *   `Effect.acquireRelease`: in its `Scope`, until what it made has run.
 * - {@link provideShared} on the dynamic spec: one instance for the `Effect`
 *   and the tests it made, until they have run.
 * - {@link provide} on the dynamic spec: an instance of its own for the
 *   `Effect` and for each test it made.
 *
 * **Gotchas**
 *
 * A test that captures a service the `Effect` got from `Effect.provide`, by
 * closing over it, uses it after it was released. Give tests their services
 * with {@link provide} or {@link provideShared} instead, so they need them.
 *
 * **Example** (A test for each fixture)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * declare const listFixtures: Effect.Effect<ReadonlyArray<string>>
 *
 * export default Test.register(function*() {
 *   yield* Test.dynamic("fixtures", function*() {
 *     const names = yield* listFixtures
 *     return names.map((name) => Test.test(name, Effect.void))
 *   })
 * })
 * ```
 *
 * **Example** (One database for loading the fixtures and for their tests)
 *
 * ```ts
 * import { Context, Effect, Layer } from "effect"
 * import { Test } from "effect/testing"
 *
 * class Db extends Context.Service<Db, {
 *   readonly names: Effect.Effect<ReadonlyArray<string>>
 *   readonly read: (name: string) => Effect.Effect<string>
 * }>()("Db") {}
 *
 * declare const layer: Layer.Layer<Db>
 *
 * export default Test.register(function*() {
 *   yield* Test.dynamic("fixtures", function*() {
 *     const names = yield* Db.use((db) => db.names)
 *     return names.map((name) => Test.test(name, Db.use((db) => db.read(name))))
 *   }).pipe(Test.provideShared(layer))
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const dynamic: {
  <S extends Made, E, R>(spec: Effect.Effect<S, E, R>): Spec<Exclude<R, Scope.Scope> | MadeServices<S>>
  <Eff extends Effect.Effect<any, any, any>, S extends Made>(
    spec: () => Generator<Eff, S, never>
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope> | MadeServices<S>>
  <S extends Made, E, R>(
    label: string,
    spec: Effect.Effect<S, E, R>
  ): Spec<Exclude<R, Scope.Scope> | MadeServices<S>>
  <Eff extends Effect.Effect<any, any, any>, S extends Made>(
    label: string,
    spec: () => Generator<Eff, S, never>
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope> | MadeServices<S>>
} = (...args: [Maker] | [string, Maker]): Spec<any> => {
  const [label, maker] = args.length === 1 ? [undefined, args[0]] : args
  const made = typeof maker === "function" ? Effect.gen(maker) : maker
  const spec = makeDynamic(toFailure(Effect.map(made, (made) => isSpec(made) ? made : multiple(Array.from(made)))))
  return label === undefined ? spec : labeled(label, spec)
}

// What a dynamic spec makes: one spec, or an iterable of specs
type Made = Spec.Any | Iterable<Spec.Any>

// The services of what a dynamic spec makes
type MadeServices<S> = S extends Spec.Any ? Spec.Services<S>
  : S extends Iterable<infer X> ? Spec.Services<X>
  : never

type Maker =
  | Effect.Effect<Made, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, Made, never>)

// The services of the effects a generator function yields
type YieldedServices<Eff> = [Eff] extends [never] ? never
  : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R
  : never

// -----------------------------------------------------------------------------
// Properties
// -----------------------------------------------------------------------------

/**
 * Creates a test that checks a property with `TestProperty.check`.
 *
 * **Example** (A property test)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.prop("reversing twice is the same", { list: Schema.Array(Schema.Int) }, ({ list }) => {
 *   if ([...list].reverse().reverse().join() !== list.join()) throw new Error("not the same")
 * })
 * ```
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export const prop: {
  <const Arbs extends TestProperty.Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    label: string,
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Spec<
    Exclude<
      [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never,
      Scope.Scope
    >
  >
  <const Arbs extends TestProperty.Arbitraries, E = never, R = never>(
    label: string,
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Spec<Exclude<NoInfer<R>, Scope.Scope>>
} = (
  label: string,
  arbitraries: TestProperty.Arbitraries,
  property: (values: any) => any,
  options?: Arbitrary.CheckOptions
): Spec<any> => test(label, TestProperty.check(arbitraries, property, options))

// -----------------------------------------------------------------------------
// Transformations
// -----------------------------------------------------------------------------

/**
 * Rewrites every test beneath.
 *
 * @stability unstable
 * @category transformations
 * @since 4.1.8
 */
export const map: {
  <R2>(
    f: <R>(
      test: Effect.Effect<TestResult.Success, TestResult.Failure, R>
    ) => Effect.Effect<TestResult.Success, TestResult.Failure, R | R2>
  ): <R>(self: Spec<R>) => Spec<R | R2>
  <R, R2>(
    self: Spec<R>,
    f: <R>(
      test: Effect.Effect<TestResult.Success, TestResult.Failure, R>
    ) => Effect.Effect<TestResult.Success, TestResult.Failure, R | R2>
  ): Spec<R | R2>
} = dual(2, (
  self: Spec<any>,
  f: (
    test: Effect.Effect<TestResult.Success, TestResult.Failure, any>
  ) => Effect.Effect<TestResult.Success, TestResult.Failure, any>
): Spec<any> => transform(self, { test: (testCase) => updateCase(testCase, f(testCase.test)) }))

// Rebuilds a spec bottom-up, letting `cases` replace the cases it handles.
const transform = (
  self: Spec<any>,
  cases: {
    readonly test: (self: Case<any>) => Spec<any>
    readonly around?: (self: Around<any>, spec: Spec<any>) => Spec<any>
    readonly dynamic?: (self: Dynamic<any>) => Spec<any>
  }
): Spec<any> => {
  switch (self._tag) {
    case "Labeled":
      return labeled(self.label, transform(self.spec, cases))
    case "Multiple":
      return multiple(self.specs.map((spec) => transform(spec, cases)))
    case "Exec":
      return exec(self.concurrency, transform(self.spec, cases))
    case "Around": {
      const spec = transform(self.spec, cases)
      return cases.around ? cases.around(self, spec) : setup(self.setup, spec)
    }
    case "Dynamic": {
      // what it makes is transformed when it makes it
      const spec = makeDynamic(Effect.map(self.spec, (spec) => transform(spec, cases))) as Dynamic<any>
      return cases.dynamic ? cases.dynamic(spec) : spec
    }
    case "Case":
      return cases.test(self)
  }
}

/**
 * Records an annotation on every test beneath, before any of them runs.
 *
 * @stability unstable
 * @category transformations
 * @since 4.1.8
 */
export const annotate: {
  <V>(annotation: TestAnnotation.TestAnnotation<V>, value: V): <R>(self: Spec<R>) => Spec<R>
  <R, V>(self: Spec<R>, annotation: TestAnnotation.TestAnnotation<V>, value: V): Spec<R>
} = dual(3, <V>(self: Spec<any>, annotation: TestAnnotation.TestAnnotation<V>, value: V): Spec<any> =>
  transform(self, {
    test: (testCase) => updateCase(testCase, testCase.test, TestAnnotation.add(testCase.annotations, annotation, value))
  }))

// -----------------------------------------------------------------------------
// Aspects
// -----------------------------------------------------------------------------

/**
 * A `Spec -> Spec` function applied with `pipe`. `RReq` is the services the
 * aspect itself needs.
 *
 * **Details**
 *
 * The first aspect in a `pipe` is applied first and so ends up innermost:
 * `test.pipe(a, b)` is `b(a(test))`.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export interface Aspect<out RReq = never> {
  <R>(self: Spec<R>): Spec<R | RReq>
}

/**
 * Creates an aspect that rewrites every test beneath.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const each = <RReq = never>(
  f: <R>(
    test: Effect.Effect<TestResult.Success, TestResult.Failure, R>
  ) => Effect.Effect<TestResult.Success, TestResult.Failure, R | RReq>
): Aspect<RReq> =>
(self) => map(self, f)

/**
 * Sets the longest a single run of each test beneath may take, in real time.
 *
 * **Details**
 *
 * The setting nearest to a test wins, so a test can raise or lower the timeout
 * of its suite or its run (`TestSettings`). When it passes, the run fails at once with a `TimeoutError`,
 * and the body finishes interrupting in the background. `Duration.infinity`
 * means no timeout.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const timeout = (duration: Duration.Input): Aspect => {
  const value = Duration.fromInputUnsafe(duration)
  return setting((settings) => ({ ...settings, timeout: value }))
}

/**
 * Sets how many more times each test beneath runs after it fails.
 *
 * **Details**
 *
 * The setting nearest to a test wins over its suite's and its run's
 * (`TestSettings`). Each run starts with a fresh `Scope` and services, and
 * the result keeps what the deciding run recorded. Retries are counted in
 * `TestAnnotation.retried`.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const retries = (count: number): Aspect => {
  const value = Math.max(0, Math.floor(count))
  return (self) =>
    transform(self, {
      test: (testCase) =>
        testCase.retries !== undefined ? testCase : makeCase(testCase.test, testCase.annotations, {
          retries: value,
          repeats: testCase.repeats
        })
    })
}

/**
 * Sets how many times in a row each test beneath has to pass.
 *
 * **Details**
 *
 * The setting nearest to a test wins over its suite's and its run's
 * (`TestSettings`). Each run starts afresh, as a retry does,
 * and extra runs are counted in `TestAnnotation.repeated`.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const repeats = (count: number): Aspect => {
  const value = Math.max(1, Math.floor(count))
  return (self) =>
    transform(self, {
      test: (testCase) =>
        testCase.repeats !== undefined ? testCase : makeCase(testCase.test, testCase.annotations, {
          retries: testCase.retries,
          repeats: value
        })
    })
}

/**
 * Runs each test beneath again until it passes: {@link retries} without a
 * limit. A {@link timeout} limits each run, not all of them.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const eventually: Aspect = (self) => retries(Infinity)(self)

/**
 * Runs each test beneath only when `condition` holds, and ignores it otherwise.
 *
 * **Details**
 *
 * A boolean decides when the spec is built. An `Effect` decides before each
 * test runs, with the live services (`TestServices.live`); when it fails,
 * the test fails.
 *
 * **Example** (Running tests on CI only)
 *
 * ```ts
 * import { Config, Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export const spec = Test.test("talks to the database", Effect.void).pipe(
 *   Test.when(Config.Boolean("CI").pipe(Config.withDefault(false)))
 * )
 * ```
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const when = <E = never, R = never>(condition: boolean | Effect.Effect<boolean, E, R>): Aspect<R> =>
  typeof condition === "boolean"
    ? (self) => condition ? self : ignore(self)
    : each<R>((test) =>
      Effect.flatMap(
        toFailure(Effect.provide(condition, TestServices.live)),
        (holds) => holds ? test : Effect.succeed(TestResult.ignored)
      )
    )

/**
 * Checks `condition` after each test beneath passes, in the test's `Scope` and
 * services. When it fails or dies, the test fails.
 *
 * **Example** (Checking that every test logged nothing)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestLogger } from "effect/testing"
 *
 * const quiet = Test.verify(Effect.gen(function*() {
 *   const entries = yield* TestLogger.entries
 *   if (entries.length > 0) throw new Error(`logged ${entries.length} times`)
 * }))
 *
 * const spec = Test.suite("quiet", [Test.test("adds", Effect.void)]).pipe(quiet)
 * ```
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const verify = <R0>(condition: Effect.Effect<unknown, unknown, R0>): Aspect<R0> =>
  each<R0>((test) =>
    Effect.flatMap(
      test,
      (success): Effect.Effect<TestResult.Success, TestResult.Failure, R0> =>
        success._tag === "Ignored" ? Effect.succeed(success) : Effect.as(toFailure(condition), success)
    )
  )

/**
 * Makes each test beneath pass when it fails with a failure `predicate`
 * accepts, and fail when it passes.
 *
 * **Details**
 *
 * It rewrites everything inside it, so `test.pipe(Test.timeout(d),
 * Test.failing())` treats a timeout as the expected failure. An ignored test
 * stays ignored.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const failing = (predicate: (failure: TestResult.Failure) => boolean = () => true): Aspect =>
  each((test) =>
    Effect.matchEffect(test, {
      onFailure: (failure) => predicate(failure) ? Effect.succeed(TestResult.succeeded) : Effect.fail(failure),
      onSuccess: (success) =>
        success._tag === "Ignored"
          ? Effect.succeed(success)
          : Effect.fail(TestResult.failed(Cause.die(new Error("Expected the test to fail, but it passed"))))
    })
  )

/**
 * Ignores every test beneath: none of them runs, and each reports
 * `TestResult.Ignored`. Setup beneath (`provideShared`, `aroundAll`) does not
 * run, and a {@link dynamic} suite beneath makes no tests.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const ignore: Aspect = (self) =>
  transform(self, {
    test: (testCase) => updateCase(testCase, Effect.succeed(TestResult.ignored)),
    around: (_, spec) => spec,
    dynamic: () => multiple([])
  })

/**
 * Tags every test beneath, in the `TestAnnotation.tagged` annotation.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const tag = (...tags: ReadonlyArray<string>): Aspect => (self) => annotate(self, TestAnnotation.tagged, tags)

/**
 * Seeds the random generator of each test and setup beneath (`TestRandom`), so
 * they draw the same values in every run. The setting nearest to a test wins.
 *
 * **Example** (Replaying a failure)
 *
 * ```ts
 * import { Effect, Random } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.test("shuffles", Effect.asVoid(Random.shuffle([1, 2, 3]))).pipe(Test.seed(1234))
 * ```
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const seed = (seed: number): Aspect => (self) => provide(self, TestRandom.layer({ seed }))

/**
 * Sets environment variables for each test beneath, which it reads through
 * `Config`, over those of its suite, its run and the process, one variable at
 * a time. `null` unsets a variable.
 *
 * **Example** (Variables for a suite)
 *
 * ```ts
 * import { Config } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.test("reads its region", function*() {
 *   if ((yield* Config.String("REGION")) !== "eu") throw new Error("wrong region")
 * }).pipe(Test.env({ REGION: "eu" }))
 * ```
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const env = (variables: Record<string, string | null>): Aspect =>
  setting((settings) => ({ ...settings, env: { ...settings.env, ...variables } }))

/**
 * Sets how many values the property checks of each test beneath try
 * (`TestProperty.check`). The setting nearest to a test wins over its suite's
 * and its run's (`TestSettings`).
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const runs = (count: number): Aspect => setting((settings) => ({ ...settings, runs: count }))

/**
 * Sets how many times the property checks of each test beneath shrink a
 * failing value (`TestProperty.check`). The setting nearest to a test wins
 * over its suite's and its run's (`TestSettings`).
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const shrinks = (count: number): Aspect => setting((settings) => ({ ...settings, shrinks: count }))

/**
 * Runs the children of each group beneath one at a time.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const sequential: Aspect = (self) => exec(1, self)

/**
 * Runs up to `concurrency` children of each group beneath at once, all of them
 * by default.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const concurrent = (concurrency: number | "unbounded" = "unbounded"): Aspect => (self) => exec(concurrency, self)

/**
 * Runs `before` before each test beneath and `after` once it ends, however it
 * ends. When `before` fails, the test fails without running.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const aroundEach = <R0>(
  before: Effect.Effect<unknown, unknown, R0>,
  after: Effect.Effect<unknown, never, R0>
): Aspect<R0> => each<R0>((test) => Effect.acquireUseRelease(toFailure(before), () => test, () => after))

/**
 * Runs `effect` before each test beneath. When it fails, the test fails
 * without running.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const beforeEach = <R0>(effect: Effect.Effect<unknown, unknown, R0>): Aspect<R0> =>
  aroundEach(effect, Effect.void)

/**
 * Runs `effect` after each test beneath, however the test ends.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const afterEach = <R0>(effect: Effect.Effect<unknown, never, R0>): Aspect<R0> => aroundEach(Effect.void, effect)

/**
 * Runs `before` once before everything beneath and `after` once it has all
 * run. When `before` fails, nothing beneath runs.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const aroundAll = <R0>(
  before: Effect.Effect<unknown, unknown, R0>,
  after: Effect.Effect<unknown, never, R0>
): Aspect<R0> =>
(self) => setup(Effect.as(Effect.acquireRelease(toFailure(before), () => after), Context.empty()), self)

/**
 * Runs `effect` once before everything beneath.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const beforeAll = <R0>(effect: Effect.Effect<unknown, unknown, R0>): Aspect<R0> => aroundAll(effect, Effect.void)

/**
 * Runs `effect` once after everything beneath has run.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const afterAll = <R0>(effect: Effect.Effect<unknown, never, R0>): Aspect<R0> => aroundAll(Effect.void, effect)

// -----------------------------------------------------------------------------
// Layers
// -----------------------------------------------------------------------------

// Builds a new instance of `layer`, even when the run happens inside a memo
// map that already built one
const buildLayer = <ROut, E, RIn>(
  layer: Layer.Layer<ROut, E, RIn>
): Effect.Effect<Context.Context<ROut>, TestResult.Failure, RIn | Scope.Scope> =>
  toFailure(Layer.build(Layer.fresh(layer)))

/**
 * Gives each test beneath its own instance of `layer`, built in the test's
 * `Scope`. A failure to build it fails the test. Setup beneath
 * (`provideShared`, `aroundAll`) and {@link dynamic} suites get their own
 * instance too.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const provide: {
  <ROut, E, RIn>(layer: Layer.Layer<ROut, E, RIn>): <R>(self: Spec<R>) => Spec<Exclude<R, ROut> | RIn>
  <R, ROut, E, RIn>(self: Spec<R>, layer: Layer.Layer<ROut, E, RIn>): Spec<Exclude<R, ROut> | RIn>
} = dual(2, (self: Spec<any>, layer: Layer.Layer<any, any, any>): Spec<any> => {
  const withLayer = <A>(effect: Effect.Effect<A, TestResult.Failure, any>) =>
    Effect.flatMap(buildLayer(layer), (context) => Effect.provide(effect, context))
  return transform(self, {
    test: (testCase) => updateCase(testCase, withLayer(testCase.test)),
    around: (self, spec) => setup(withLayer(self.setup), spec),
    dynamic: (self) => makeDynamic(withLayer(self.spec))
  })
})

/**
 * Builds `layer` once for everything beneath, in a `Scope` that stays open
 * until everything beneath has run. When building it fails, nothing beneath
 * runs.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const provideShared: {
  <ROut, E, RIn>(layer: Layer.Layer<ROut, E, RIn>): <R>(self: Spec<R>) => Spec<Exclude<R, ROut> | RIn>
  <R, ROut, E, RIn>(self: Spec<R>, layer: Layer.Layer<ROut, E, RIn>): Spec<Exclude<R, ROut> | RIn>
} = dual(2, (self: Spec<any>, layer: Layer.Layer<any, any, any>): Spec<any> => setup(buildLayer(layer), self))

/**
 * Runs every test and setup beneath with the live clock, console and random
 * generator: `provide(TestServices.live)`.
 *
 * **Example** (Waiting for real)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.test("waits a moment", Effect.sleep("10 millis")).pipe(Test.live)
 * ```
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const live: Aspect = (self) => provide(self, TestServices.live)
