/**
 * Tests as a tree of specs, configured with aspects.
 *
 * **Details**
 *
 * - A {@link Spec} is a tree of a few cases: {@link Labeled} names a subtree,
 *   {@link Multiple} groups children, {@link Exec} sets how many children run
 *   at once, {@link Around} wraps a subtree in setup that runs once in a
 *   `Scope`, {@link Dynamic} produces a subtree only when it runs, and
 *   {@link Case} is a test.
 * - A test is an `Effect` that succeeds with a {@link Success} or fails with
 *   a {@link Failure}. {@link test} builds one from a body, and
 *   {@link suite} groups specs under a label.
 * - Options are {@link Aspect}s: `Spec -> Spec` functions applied with `pipe`.
 *   Most rewrite every test beneath them, so the order they are applied in is
 *   their meaning. {@link timeout}, {@link retries} and {@link repeats} are
 *   settings instead: the setting nearest to a test wins, so a test can raise a
 *   limit set on its suite.
 * - {@link provide} gives each test its own instance of a layer, and
 *   {@link provideShared} builds a layer once for everything beneath it.
 * - `TestExecutor` executes specs. A test can also run on its own: its `Effect`
 *   needs only a `Scope`.
 * - A test file's specs are its exports (`TestLoader.fromModule`). Nothing
 *   checks that an export provides the services its tests need, so write
 *   `satisfies Test.Spec<never>` on each: an export that still needs a service
 *   is then a type error, not a failure when it runs.
 *
 * **Example** (Declaring specs)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export const math = Test.suite("math", [
 *   Test.test("adds", function*() {
 *     if (1 + 1 !== 2) throw new Error("expected 2")
 *   }),
 *   Test.test("flaky", Effect.void).pipe(Test.retries(2)),
 *   Test.test("slow", Effect.void).pipe(Test.timeout("30 seconds"))
 * ]).pipe(Test.timeout("5 seconds"), Test.concurrent(4)) satisfies Test.Spec<never>
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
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
import * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
import type * as Types from "../Types.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestEnvironment from "./TestEnvironment.ts"

const TypeId = "~effect/testing/Test/Spec"

// -----------------------------------------------------------------------------
// Results
// -----------------------------------------------------------------------------

/**
 * The schema of the cause a test, suite or file fails with, as it crosses
 * process boundaries.
 *
 * **Details**
 *
 * Errors and defects alike are `Schema.Defect`s, with their stack: an `Error`
 * keeps its name, message, stack and `cause`, and any other value crosses as
 * JSON, or as formatted text when it is not JSON.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const FailureCause = Schema.Cause(Schema.Defect({ includeStack: true }), Schema.Defect({ includeStack: true }))

/**
 * The test passed.
 *
 * **Details**
 *
 * `A` is how its annotations are held: an `AnnotationMap` where the test ran,
 * and `TestAnnotation.Encoded` once they crossed a process boundary
 * ({@link PartialResult}).
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Succeeded<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Succeeded"
  readonly annotations: A
}

/**
 * The test was not run ({@link ignore}). An ignored test is a success.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Ignored<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Ignored"
  readonly annotations: A
}

/**
 * How a test succeeds.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export type Success<A = TestAnnotation.AnnotationMap> = Succeeded<A> | Ignored<A>

/**
 * How a test fails: with `cause`, whether it failed, died, threw, timed out or
 * was interrupted.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Failure<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Failed"
  readonly cause: Cause.Cause<unknown>
  readonly annotations: A
}

/**
 * The schema of a result as it crosses a process boundary: its annotations
 * serialized (`TestAnnotation.serialize`), as cluster's `Envelope.PartialRequest`
 * carries a request payload.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const PartialResult: Schema.Codec<Success<TestAnnotation.Encoded> | Failure<TestAnnotation.Encoded>, unknown> =
  Schema.Union([
    Schema.TaggedStruct("Succeeded", { annotations: TestAnnotation.Encoded }),
    Schema.TaggedStruct("Ignored", { annotations: TestAnnotation.Encoded }),
    Schema.TaggedStruct("Failed", { cause: FailureCause, annotations: TestAnnotation.Encoded })
  ])

/**
 * A result as it crosses a process boundary.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export type PartialResult = Success<TestAnnotation.Encoded> | Failure<TestAnnotation.Encoded>

/**
 * Creates a {@link Succeeded} result.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const succeeded = (annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty): Succeeded => ({
  _tag: "Succeeded",
  annotations
})

/**
 * Creates an {@link Ignored} result.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const ignored = (annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty): Ignored => ({
  _tag: "Ignored",
  annotations
})

/**
 * Creates a {@link Failure}.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const failed = (
  cause: Cause.Cause<unknown>,
  annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty
): Failure => ({ _tag: "Failed", cause, annotations })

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
  readonly setup: Effect.Effect<Context.Context<never>, Failure, R | Scope.Scope>
  readonly spec: Spec<any>
}

/**
 * A subtree that is only produced when it runs, in a `Scope` that stays open
 * until everything in it has run.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Dynamic<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Dynamic"
  readonly spec: Effect.Effect<Spec<R>, Failure, R | Scope.Scope>
}

/**
 * A test: an `Effect` that runs it once and succeeds with a {@link Success} or
 * fails with a {@link Failure}, the annotations known before it runs, and how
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
  readonly test: Effect.Effect<Success, Failure, R | Scope.Scope>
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
   * What every case of a {@link Spec} shares: the services it needs, and
   * being pipeable and inspectable.
   *
   * @stability unstable
   * @category models
   * @since 4.1.8
   */
  export interface Proto<out R> extends Pipeable.Pipeable, Inspectable.Inspectable {
    readonly [TypeId]: { readonly _R: Types.Covariant<R> }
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
  effect: Effect.Effect<Context.Context<ROut>, Failure, R2>,
  spec: Spec<R>
): Spec<Exclude<R2, Scope.Scope> | Exclude<R, ROut>> =>
  make<Around<any>>({ _tag: "Around", setup: effect as Around<any>["setup"], spec })

/**
 * A subtree that is only produced when it runs, in a `Scope` that stays open
 * until everything in it has run.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const dynamic = <S extends Spec<any>, R2>(
  spec: Effect.Effect<S, Failure, R2>
): Spec<Exclude<R2, Scope.Scope> | Spec.Services<S>> =>
  make<Dynamic<any>>({ _tag: "Dynamic", spec: spec as Dynamic<any>["spec"] })

// A test case from an `Effect` that already reports a `Success` or a
// `Failure`.
const makeCase = <R>(
  test: Effect.Effect<Success, Failure, R>,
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
  test: Effect.Effect<Success, Failure, R>,
  annotations: TestAnnotation.AnnotationMap = testCase.annotations
): Spec<Exclude<R, Scope.Scope>> => makeCase(test, annotations, testCase)

// -----------------------------------------------------------------------------
// Settings
// -----------------------------------------------------------------------------

// Read by the test itself when it runs, around its body only. Aspects provide
// it around every test beneath, so the one provided nearest to a test wins.
const TimeoutSetting = Context.Reference<Duration.Duration | undefined>("effect/testing/Test/TimeoutSetting", {
  defaultValue: () => undefined
})

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

const liveClock = Clock.Clock.defaultValue()

// Runs `effect` with the live clock, while `f` passes the caller's clock back
// to the code that should see it.
const withLiveClock = <A, E, R>(
  f: (callerClock: Clock.Clock) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.clockWith((callerClock) => Effect.provideService(f(callerClock), Clock.Clock, liveClock))

// One run of the body, on a fiber of its own so that the fibers it forks with
// `Effect.forkChild` end with it. The fiber is detached from the caller, so a
// timeout can return without waiting for the body to finish interrupting;
// interrupting the caller interrupts the body and waits for it.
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
        : withLiveClock(() => Effect.timeoutOption(awaitBody, timeout))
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
const runBody = (body: Effect.Effect<void, unknown, any>): Effect.Effect<Success, Failure, any> =>
  Effect.gen(function*() {
    const exit = yield* attempt(body, yield* TimeoutSetting)
    return Exit.isSuccess(exit) ? succeeded() : yield* Effect.fail(failed(exit.cause))
  })

/**
 * Creates a test.
 *
 * **Details**
 *
 * - The test runs the body once. The runner runs it again for its
 *   {@link retries} and {@link repeats}, each time with a `Scope` and an
 *   environment of its own.
 * - Each run of the body happens on a fiber of its own: fibers it forks with
 *   `Effect.forkChild` are interrupted when the run ends.
 * - The test reads its {@link timeout} when it runs. A timeout fails the run
 *   at once, with a `TimeoutError`, and finishes interrupting the body in the
 *   background.
 * - The body is an `Effect`, or a generator function as `Effect.gen` takes.
 *   What it produces is discarded.
 * - A body that fails, dies or interrupts itself fails the test with a
 *   {@link Failure}.
 * - The test needs a `Scope`, which whoever runs it provides.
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
 * Creates a test whose body is a plain or `async` function, as vitest's `it`
 * takes: the test calls it, and waits for the Promise it returns.
 *
 * **Details**
 *
 * - It runs as a {@link test} does, with the same retries, repeats, timeout
 *   and environment.
 * - What the function produces is discarded. A function that throws, and a
 *   Promise that rejects, fail the test with a defect.
 * - A function returning an `Effect` is rejected: give the `Effect`, or a
 *   generator function, to {@link test}.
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

/**
 * The children accepted by {@link suite}: an array of specs, or an `Effect`,
 * generator function, or function producing them (an array or a Promise),
 * which runs when the suite runs.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Children =
  | ReadonlyArray<Spec.Any>
  | Effect.Effect<ReadonlyArray<Spec.Any>, unknown, any>
  | (() =>
    | ReadonlyArray<Spec.Any>
    | Generator<Effect.Effect<any, any, any>, ReadonlyArray<Spec.Any>, any>
    | PromiseLike<ReadonlyArray<Spec.Any>>)

/**
 * The services {@link Children} need, other than `Scope`.
 *
 * @stability unstable
 * @category utility types
 * @since 4.1.8
 */
export type ChildrenServices<C> = C extends ReadonlyArray<infer S> ? Spec.Services<S>
  : C extends Effect.Effect<ReadonlyArray<infer S>, any, infer R> ? Exclude<R, Scope.Scope> | Spec.Services<S>
  : C extends () => infer Out ? (
      Out extends ReadonlyArray<infer S> ? Spec.Services<S>
        : Out extends Generator<infer Eff, ReadonlyArray<infer S>, any> ?
            | Exclude<
              [Eff] extends [never] ? never : Eff extends Effect.Effect<any, any, infer R> ? R : never,
              Scope.Scope
            >
            | Spec.Services<S>
        : Out extends PromiseLike<ReadonlyArray<infer S>> ? Spec.Services<S>
        : never
    )
  : never

const toFailure = <A, R>(effect: Effect.Effect<A, unknown, R>): Effect.Effect<A, Failure, R> =>
  Effect.catchCause(effect, (cause) => Effect.fail(failed(cause)))

const fromChildren = (children: Children): Spec<any> => {
  if (Array.isArray(children)) return multiple(children)
  const produce: Effect.Effect<ReadonlyArray<Spec.Any>, unknown, any> = Effect.isEffect(children)
    ? children
    : Effect.suspend(() => {
      const out = (children as () => unknown)()
      if (Effect.isEffect(out)) {
        return Effect.die(
          new Error(
            "A suite's children function returned an Effect: pass the Effect itself, or use a generator function"
          )
        )
      }
      if (Predicate.isIterator(out) && Predicate.isIterable(out)) {
        return Effect.gen(() => out as Generator<Effect.Effect<any, any, any>, ReadonlyArray<Spec.Any>>)
      }
      if (Predicate.isPromiseLike(out)) return Effect.promise(() => out as PromiseLike<ReadonlyArray<Spec.Any>>)
      return Effect.succeed(out as ReadonlyArray<Spec.Any>)
    })
  return dynamic(toFailure(Effect.map(produce, multiple)))
}

/**
 * Groups specs under a label. Children given as an `Effect` or a function are
 * produced when the suite runs, in a `Scope` that stays open until all of them
 * have run; a failure to produce them fails the suite.
 *
 * **Example** (Static and dynamic suites)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.suite("math", [
 *   Test.test("adds", Effect.void),
 *   Test.suite("division", [Test.test("by zero", Effect.void)])
 * ])
 *
 * Test.suite("dynamic", function*() {
 *   const names = yield* Effect.succeed(["a", "b"])
 *   return names.map((name) => Test.test(name, Effect.void))
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const suite = <const C extends Children>(label: string, children: C): Spec<ChildrenServices<C>> =>
  labeled(label, fromChildren(children))

// -----------------------------------------------------------------------------
// Transformations
// -----------------------------------------------------------------------------

/**
 * Rewrites every test beneath, including the tests a {@link Dynamic} subtree
 * produces when it runs.
 *
 * @stability unstable
 * @category transformations
 * @since 4.1.8
 */
export const map: {
  <R2>(
    f: <R>(test: Effect.Effect<Success, Failure, R>) => Effect.Effect<Success, Failure, R | R2>
  ): <R>(self: Spec<R>) => Spec<R | R2>
  <R, R2>(
    self: Spec<R>,
    f: <R>(test: Effect.Effect<Success, Failure, R>) => Effect.Effect<Success, Failure, R | R2>
  ): Spec<R | R2>
} = dual(2, (
  self: Spec<any>,
  f: (test: Effect.Effect<Success, Failure, any>) => Effect.Effect<Success, Failure, any>
): Spec<any> => transform(self, { test: (testCase) => updateCase(testCase, f(testCase.test)) }))

// Rebuilds a spec bottom-up, letting `cases` replace the cases it handles.
const transform = (
  self: Spec<any>,
  cases: {
    readonly test: (self: Case<any>) => Spec<any>
    readonly around?: (self: Around<any>, spec: Spec<any>) => Spec<any>
    readonly dynamic?: (self: Dynamic<any>, spec: Effect.Effect<Spec<any>, Failure, any>) => Spec<any>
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
      const spec = Effect.map(self.spec, (spec) => transform(spec, cases))
      return cases.dynamic ? cases.dynamic(self, spec) : dynamic(spec)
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
  f: <R>(test: Effect.Effect<Success, Failure, R>) => Effect.Effect<Success, Failure, R | RReq>
): Aspect<RReq> =>
(self) => map(self, f)

/**
 * Sets the longest a single run of each test beneath may take, in real time.
 *
 * **Details**
 *
 * The setting nearest to a test wins, so a test can raise or lower the timeout
 * of its suite. When it passes, the run fails at once with a `TimeoutError`,
 * and the body finishes interrupting in the background. `Duration.infinity`
 * means no timeout.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const timeout = (duration: Duration.Input): Aspect => {
  const value = Duration.fromInputUnsafe(duration)
  return each((test) => Effect.provideService(test, TimeoutSetting, value))
}

/**
 * Sets how many more times the runner runs each test beneath after it fails.
 *
 * **Details**
 *
 * - The setting nearest to a test wins, wherever the aspect is placed among
 *   others.
 * - Each run starts afresh: with a `Scope` and an environment of its own, and
 *   with what {@link provide} and {@link beforeEach} give it built again.
 *   What a suite shares ({@link provideShared}) stays shared.
 * - The result keeps what the run that decided it recorded, such as its
 *   output (`TestAnnotation.output`).
 * - Retries are counted in the `TestAnnotation.retried` annotation.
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
 * Sets how many times in a row the runner runs each test beneath, which has to
 * pass every time.
 *
 * **Details**
 *
 * - The test stops at the first run that fails (after its {@link retries}).
 * - The setting nearest to a test wins, wherever the aspect is placed among
 *   others.
 * - Each run starts afresh, as each retry does, and the result keeps what the
 *   run that decided it recorded.
 * - Extra runs are counted in the `TestAnnotation.repeated` annotation.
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
export const failing = (predicate: (failure: Failure) => boolean = () => true): Aspect =>
  each((test) =>
    Effect.matchEffect(test, {
      onFailure: (failure) =>
        predicate(failure) ? Effect.succeed(succeeded(failure.annotations)) : Effect.fail(failure),
      onSuccess: (success) =>
        success._tag === "Ignored"
          ? Effect.succeed(success)
          : Effect.fail(
            failed(Cause.die(new Error("Expected the test to fail, but it passed")), success.annotations)
          )
    })
  )

/**
 * Ignores every test beneath: none of them runs, and each reports
 * {@link Ignored}. Setup beneath (`provideShared`, `aroundAll`) does not run,
 * and a dynamic suite beneath produces no tests.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const ignore: Aspect = (self) =>
  transform(self, {
    test: (testCase) => updateCase(testCase, Effect.succeed(ignored())),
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
// map that already built one, such as under `it.effect`
const buildLayer = <ROut, E, RIn>(
  layer: Layer.Layer<ROut, E, RIn>
): Effect.Effect<Context.Context<ROut>, Failure, RIn | Scope.Scope> => toFailure(Layer.build(Layer.fresh(layer)))

/**
 * Gives each test beneath its own instance of `layer`, built in the test's
 * `Scope`. A failure to build it fails the test. Setup beneath
 * (`provideShared`, `aroundAll`) and dynamic suites get their own instance too.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const provide: {
  <ROut, E, RIn>(layer: Layer.Layer<ROut, E, RIn>): <R>(self: Spec<R>) => Spec<Exclude<R, ROut> | RIn>
  <R, ROut, E, RIn>(self: Spec<R>, layer: Layer.Layer<ROut, E, RIn>): Spec<Exclude<R, ROut> | RIn>
} = dual(2, (self: Spec<any>, layer: Layer.Layer<any, any, any>): Spec<any> => {
  const withLayer = <A>(effect: Effect.Effect<A, Failure, any>) =>
    Effect.flatMap(buildLayer(layer), (context) => Effect.provide(effect, context))
  return transform(self, {
    test: (testCase) => updateCase(testCase, withLayer(testCase.test)),
    around: (self, spec) => setup(withLayer(self.setup), spec),
    dynamic: (_, spec) => dynamic(withLayer(spec))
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
 * Runs every test, setup and dynamic suite beneath with the live clock and
 * console instead of those of its test environment, as `it.live` does in
 * `@effect/vitest`: `provide(TestEnvironment.live)`.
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
export const live: Aspect = (self) => provide(self, TestEnvironment.live)
