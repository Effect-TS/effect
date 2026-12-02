/**
 * Tests as a tree of specs, configured with aspects.
 *
 * **Details**
 *
 * - A {@link Spec} is a tree of a few cases: {@link Labeled} names a subtree,
 *   {@link Multiple} groups children, {@link Exec} sets how many children run
 *   at once, {@link Around} wraps a subtree in setup that runs once in a
 *   `Scope`, {@link Dynamic} makes its children when it runs, and
 *   {@link Case} is a test.
 * - The tree is known as soon as it is built: every test in it exists before
 *   anything runs, but those of a {@link dynamic} suite, which exist once it
 *   has made them.
 * - A test is an `Effect` that succeeds with a `TestResult.Success` or fails with
 *   a `TestResult.Failure`. {@link test} builds one from a body, and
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
import * as Arbitrary from "../Arbitrary.ts"
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Console from "../Console.ts"
import * as Context from "../Context.ts"
import * as Data from "../Data.ts"
import * as Deferred from "../Deferred.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Formatter from "../Formatter.ts"
import { dual, identity } from "../Function.ts"
import * as Inspectable from "../Inspectable.ts"
import * as Latch from "../Latch.ts"
import * as Layer from "../Layer.ts"
import * as Logger from "../Logger.ts"
import * as Option from "../Option.ts"
import * as Pipeable from "../Pipeable.ts"
import * as Predicate from "../Predicate.ts"
import * as PubSub from "../PubSub.ts"
import * as Queue from "../Queue.ts"
import * as References from "../References.ts"
import type * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
import * as Semaphore from "../Semaphore.ts"
import * as Supervisor from "../Supervisor.ts"
import type * as Types from "../Types.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestEnvironment from "./TestEnvironment.ts"
import * as TestRandom from "./TestRandom.ts"
import * as TestResult from "./TestResult.ts"

const TypeId = "~effect/testing/Test/Spec"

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
 * A group whose children are made when the run reaches it, by an `Effect`
 * that runs once, in a `Scope` that stays open until they have all run.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Dynamic<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Dynamic"
  readonly specs: Effect.Effect<ReadonlyArray<Spec<any>>, TestResult.Failure, R | Scope.Scope>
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
  effect: Effect.Effect<Context.Context<ROut>, TestResult.Failure, R2>,
  spec: Spec<R>
): Spec<Exclude<R2, Scope.Scope> | Exclude<R, ROut>> =>
  make<Around<any>>({ _tag: "Around", setup: effect as Around<any>["setup"], spec })

// A group of the specs `specs` makes when it runs
const makeDynamic = <R>(
  specs: Effect.Effect<ReadonlyArray<Spec<any>>, TestResult.Failure, R>
): Spec<Exclude<R, Scope.Scope>> => make<Dynamic<any>>({ _tag: "Dynamic", specs })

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

// Read by the test itself when it runs, around its body only. Aspects provide
// it around every test beneath, so the one provided nearest to a test wins.
const TimeoutSetting = Context.Reference<Duration.Duration | undefined>("effect/testing/Test/TimeoutSetting", {
  defaultValue: () => undefined
})

// How long a run of a test may take before the fibers of its body are dumped,
// read as the timeout is
const DiagnoseSetting = Context.Reference<Duration.Duration | undefined>("effect/testing/Test/DiagnoseSetting", {
  defaultValue: () => undefined
})

// Whether a test writes what it logs and writes to its console to the live
// console as well, read as the timeout is
const DebugSetting = Context.Reference<boolean>("effect/testing/Test/DebugSetting", {
  defaultValue: () => false
})

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

// Runs `effect` with `supervisor` added to the Supervisor in place
const supervised = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  supervisor: Supervisor.Supervisor | undefined
): Effect.Effect<A, E, R> =>
  supervisor === undefined ? effect : Effect.withFiber((fiber) => {
    const current = fiber.getRef(Supervisor.Supervisor)
    return Effect.provideService(
      effect,
      Supervisor.Supervisor,
      current === undefined ? supervisor : Supervisor.combine(current, supervisor)
    )
  })

// One run of the body, on a fiber of its own so that the fibers it forks with
// `Effect.forkChild` end with it. The fiber is detached from the caller, so a
// timeout can return without waiting for the body to finish interrupting;
// interrupting the caller interrupts the body and waits for it. The timeout
// runs on the live clock: the body keeps the clock it was forked with.
const attempt = (
  body: Effect.Effect<void, unknown, any>,
  timeout: Duration.Duration | undefined,
  supervisor: Supervisor.Supervisor | undefined
): Effect.Effect<Exit.Exit<void, unknown>, never, any> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(supervised(Effect.forkDetach(restore(body), { startImmediately: true }), supervisor), (fiber) => {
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

// The console of a test, which also writes everything to the live console
const echoConsole = (console: Console.Console): Console.Console => {
  const live = Console.Console.defaultValue()
  if (console === live) return console
  const echoed: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(console)) {
    echoed[key] = typeof value === "function"
      ? (...args: ReadonlyArray<unknown>) => {
        value(...args)
        ;(live as unknown as Record<string, (...args: ReadonlyArray<unknown>) => void>)[key]?.(...args)
      }
      : value
  }
  return echoed as unknown as Console.Console
}

// Writes each log to the live console
const echoLogger = Logger.make<unknown, void>(({ cause, logLevel, message }) => {
  const parts = Array.isArray(message) ? message : [message]
  Console.Console.defaultValue().log(
    `${logLevel.toUpperCase()}:`,
    ...parts,
    ...(cause.reasons.length === 0 ? [] : [Cause.pretty(cause)])
  )
})

// The body, writing its logs and console to the live console as well
const debugging = <A, E, R>(body: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.withFiber((fiber) =>
    body.pipe(
      Effect.provideService(Console.Console, echoConsole(fiber.getRef(Console.Console))),
      Effect.provideService(
        References.CurrentLoggers,
        new Set([...fiber.getRef(References.CurrentLoggers), echoLogger])
      )
    )
  )

// What a blocked fiber waits on, as a Supervisor sees it
const describeWait = (blockedOn: object | undefined): string => {
  if (blockedOn === undefined) return "something outside the program, such as a promise, I/O or a live timer"
  if (blockedOn === Effect.never) return "nothing, forever (Effect.never)"
  if (Fiber.isFiber(blockedOn)) return `fiber #${blockedOn.id}`
  if (Array.isArray(blockedOn) || blockedOn instanceof Set) {
    const fibers = Array.from(blockedOn as Iterable<unknown>).filter(Fiber.isFiber)
    if (fibers.length > 0) return `fibers ${fibers.map((fiber) => `#${fiber.id}`).join(", ")}`
  }
  if (Deferred.isDeferred(blockedOn)) return "a Deferred"
  if (Queue.isQueue(blockedOn)) return "a Queue"
  if (Latch.isLatch(blockedOn)) return "a Latch (such as a sleep on the TestClock)"
  if (Semaphore.isSemaphore(blockedOn)) return "a Semaphore"
  if (PubSub.isPubSub(blockedOn) || PubSub.isSubscription(blockedOn)) return "a PubSub"
  return blockedOn.constructor?.name ?? "an object"
}

// The stack frames of a fiber (`Effect.fn`), innermost first, as `Cause.pretty` renders them
const framesOf = (fiber: Fiber.Fiber<unknown, unknown>): Array<string> => {
  const lines: Array<string> = []
  for (let frame = fiber.getRef(References.CurrentStackFrame); frame !== undefined; frame = frame.parent) {
    const stack = frame.stack()
    const location = stack === undefined ? undefined : /\((.*)\)/.exec(stack)?.[1] ?? stack.replace(/^at /, "")
    lines.push(location === undefined ? `at ${frame.name}` : `at ${frame.name} (${location})`)
  }
  return lines
}

interface Tracked {
  readonly blocked: boolean
  readonly blockedOn: object | undefined
}

// Runs `run` with a Supervisor that tracks the fibers of the body it forks, and
// records what they are doing when it takes longer than `after`
const diagnosing = <A, E, R>(
  after: Duration.Duration,
  run: (supervisor: Supervisor.Supervisor) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const fibers = new Map<Fiber.Fiber<unknown, unknown>, Tracked>()
    const supervisor: Supervisor.Supervisor = {
      onStart: (fiber) => {
        fibers.set(fiber, { blocked: false, blockedOn: undefined })
      },
      onEnd: (fiber) => {
        fibers.delete(fiber)
      },
      onBlock: (fiber, blockedOn) => {
        if (fibers.has(fiber)) fibers.set(fiber, { blocked: true, blockedOn })
      },
      onUnblock: (fiber) => {
        if (fibers.has(fiber)) fibers.set(fiber, { blocked: false, blockedOn: undefined })
      }
    }
    const dump = Effect.suspend(() => {
      const lines = [`Still running after ${Duration.format(after)}, with ${fibers.size} fiber(s):`]
      for (const [fiber, { blocked, blockedOn }] of fibers) {
        lines.push(
          `  #${fiber.id} ${blocked ? `waiting on ${describeWait(blockedOn)}` : "running"}`,
          ...framesOf(fiber).map((frame) => `    ${frame}`)
        )
      }
      return TestAnnotation.record(TestAnnotation.output, [{ level: "Warn", message: lines.join("\n") }])
    })
    const timer = Effect.sleep(after).pipe(
      Effect.andThen(dump),
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())
    )
    return Effect.flatMap(
      Effect.forkChild(timer, { startImmediately: true }),
      (fiber) => Effect.ensuring(run(supervisor), Fiber.interrupt(fiber))
    )
  })

// One run of the body, within its timeout, diagnosed when it takes too long
const runBody = (body: Effect.Effect<void, unknown, any>): Effect.Effect<TestResult.Success, TestResult.Failure, any> =>
  Effect.gen(function*() {
    const run = (yield* DebugSetting) ? debugging(body) : body
    const timeout = yield* TimeoutSetting
    const after = yield* DiagnoseSetting
    const exit = yield* (after === undefined
      ? attempt(run, timeout, undefined)
      : diagnosing(after, (supervisor) => attempt(run, timeout, supervisor)))
    return Exit.isSuccess(exit) ? TestResult.succeeded : yield* Effect.fail(TestResult.failed(exit.cause))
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
 *   `TestResult.Failure`.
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

const toFailure = <A, R>(effect: Effect.Effect<A, unknown, R>): Effect.Effect<A, TestResult.Failure, R> =>
  Effect.catchCause(effect, (cause) => Effect.fail(TestResult.failed(cause)))

/**
 * Groups specs under a label.
 *
 * **Details**
 *
 * A suite is a list of specs, known when it is built. To share values between
 * its tests, declare them before it.
 *
 * **Example** (Declaring a suite)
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
 * ])
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const suite = <const S extends ReadonlyArray<Spec.Any>>(
  label: string,
  children: S
): Spec<Spec.Services<S[number]>> => labeled(label, multiple(children))

/**
 * Groups specs under a label, made when the run reaches them by `specs`: an
 * `Effect`, or a generator function as `Effect.gen` takes, as ZIO's suites
 * of an effect.
 *
 * **Details**
 *
 * - `specs` runs once, when the run reaches the suite, with an environment
 *   of its own, as setup does, in a `Scope` that stays open until every spec
 *   it made has run. Use it for tests that come from data only known then,
 *   such as files or a service.
 * - Until then the suite has no known tests: the run discovers them when they
 *   are made (`TestEvent.Discovered`, for the suite). Selecting tests by tag
 *   or name makes every dynamic suite that could hold them run `specs`.
 * - When `specs` fails, the suite fails (`TestEvent.SuiteFailed`), and no
 *   test runs.
 * - Aspects apply to the specs it makes, as to any beneath. {@link ignore}
 *   does not run `specs`: an ignored dynamic suite has no tests.
 *
 * **Example** (A test for each fixture)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * declare const listFixtures: Effect.Effect<ReadonlyArray<string>>
 *
 * export const fixtures = Test.dynamic("fixtures", function*() {
 *   const names = yield* listFixtures
 *   return names.map((name) => Test.test(name, Effect.void))
 * }) satisfies Test.Spec<never>
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const dynamic: {
  <const S extends ReadonlyArray<Spec.Any>, E, R>(
    label: string,
    specs: Effect.Effect<S, E, R>
  ): Spec<Exclude<R, Scope.Scope> | Spec.Services<S[number]>>
  <Eff extends Effect.Effect<any, any, any>, const S extends ReadonlyArray<Spec.Any>>(
    label: string,
    specs: () => Generator<Eff, S, never>
  ): Spec<
    | Exclude<
      [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never,
      Scope.Scope
    >
    | Spec.Services<S[number]>
  >
} = (
  label: string,
  specs:
    | Effect.Effect<ReadonlyArray<Spec.Any>, unknown, any>
    | (() => Generator<Effect.Effect<any, any, any>, ReadonlyArray<Spec.Any>, never>)
): Spec<any> => labeled(label, makeDynamic(toFailure(typeof specs === "function" ? Effect.gen(specs) : specs)))

// -----------------------------------------------------------------------------
// Properties
// -----------------------------------------------------------------------------

/**
 * What a property draws its values from: Schemas, whose `Arbitrary` is
 * derived (`Arbitrary.schema`), or `Arbitrary` values, in a tuple or a
 * record.
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export type Arbitraries =
  | ReadonlyArray<Schema.Schema<any> | Arbitrary.Arbitrary<any>>
  | { readonly [name: string]: Schema.Schema<any> | Arbitrary.Arbitrary<any> }

/**
 * The values a property draws from {@link Arbitraries}: a tuple or a record
 * of the same shape.
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export type ArbitraryValues<Arbs extends Arbitraries> = {
  -readonly [K in keyof Arbs]: Arbs[K] extends Schema.Schema<infer A> ? A
    : Arbs[K] extends Arbitrary.Arbitrary<infer A> ? A
    : never
}

/**
 * A property {@link check} found does not hold: the result of the check
 * (`Arbitrary.CheckResult`), which is falsified, with the input it shrank to
 * and the replay to reach it again, exhausted, or a replay that did not
 * match.
 *
 * **Details**
 *
 * When the property failed or threw for the input it shrank to, as a failed
 * assertion does, its `cause` is that failure.
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export class CheckError extends Data.TaggedError("CheckError")<{
  readonly result: Exclude<Arbitrary.CheckResult<unknown, unknown>, Arbitrary.Passed>
  readonly cause?: unknown
}> {
  override get message(): string {
    const result = this.result
    if (result._tag !== "Falsified") return Arbitrary.formatCheckFailure(result) ?? result._tag
    return [
      `Property falsified after ${result.runs} run(s) and ${result.shrinks} shrink(s)`,
      `Shrunk input: ${Formatter.format(result.shrunkInput, { space: 2 })}`,
      ...(result.failure._tag === "ReturnedFalse" ? ["It returned false"] : []),
      `Replay: ${result.replay}`
    ].join("\n")
  }
}

const toArbitrary = (input: Schema.Schema<any> | Arbitrary.Arbitrary<any>): Arbitrary.Arbitrary<any> =>
  Arbitrary.isArbitrary(input) ? input : Arbitrary.schema(input as Schema.Schema<any>)

// A property's outcome for some values: it holds when it returns or produces
// `true` or nothing, and it is falsified by `false`, a failure, a defect such
// as a failed assertion, or a generator function that throws
const evaluate = <A>(
  property: (values: A) => unknown,
  values: A
): Effect.Effect<boolean, unknown, any> =>
  Effect.catchCause(
    Effect.suspend(() => {
      const output = property(values)
      const effect: Effect.Effect<unknown, unknown, any> = Effect.isEffect(output)
        ? output
        : Predicate.isIterator(output)
        ? Effect.gen(() => output as Generator<Effect.Effect<unknown, unknown, any>, unknown, never>)
        : Effect.succeed(output)
      return Effect.map(effect, (result) => result !== false)
    }),
    (cause) => Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.fail(cause)
  )

/**
 * Checks that a property holds for values drawn from `arbitraries`, and
 * shrinks the first values it does not hold for, as ZIO's `check` does, with
 * `Arbitrary.checkEffect`.
 *
 * **Details**
 *
 * - The property is a function of the values, as a tuple or a record of the
 *   shape of `arbitraries`. It holds when it returns `true` or nothing, or an
 *   `Effect` or a generator function that produces either. It does not hold
 *   when it returns `false`, fails, or throws, as a failed assertion does.
 * - When it does not hold, the check fails with a {@link CheckError}, whose
 *   message has the values it shrank to and how to replay it
 *   (`options.replay`).
 * - The values are drawn from a seed drawn from the current random
 *   generator, so in a test they come from the test's seed (`TestRandom`):
 *   {@link seed} replays them. `options` sets the number of runs, shrinks and
 *   the seed (`Arbitrary.CheckOptions`).
 * - The property runs again for each value, in the same environment: it
 *   should not depend on what its earlier runs changed.
 *
 * **Example** (Checking a property in a test)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.test("addition commutes", function*() {
 *   yield* Test.check([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)
 * })
 * ```
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export const check: {
  <const Arbs extends Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Effect.Effect<
    void,
    CheckError,
    [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never
  >
  <const Arbs extends Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Effect.Effect<void, CheckError, R>
} = (
  arbitraries: Arbitraries,
  property: (values: any) => unknown,
  options?: Arbitrary.CheckOptions
): Effect.Effect<void, CheckError, any> =>
  Effect.suspend(() => {
    const arbitrary = Arbitrary.all(
      Array.isArray(arbitraries)
        ? arbitraries.map(toArbitrary)
        : Object.fromEntries(Object.entries(arbitraries).map(([key, input]) => [key, toArbitrary(input)]))
    )
    return Effect.flatMap(
      Arbitrary.checkEffect(arbitrary, (values) => evaluate(property, values), options),
      (result) =>
        result._tag === "Passed"
          ? Effect.void
          : Effect.fail(
            result._tag === "Falsified" && result.failure._tag === "PropertyError"
              ? new CheckError({ result, cause: Cause.squash(result.failure.error as Cause.Cause<unknown>) })
              : new CheckError({ result })
          )
    )
  })

/**
 * Creates a test that checks a property ({@link check}), as `it.prop` does
 * in `@effect/vitest`.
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
  <const Arbs extends Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    label: string,
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Spec<
    Exclude<
      [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never,
      Scope.Scope
    >
  >
  <const Arbs extends Arbitraries, E = never, R = never>(
    label: string,
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Spec<Exclude<R, Scope.Scope>>
} = (
  label: string,
  arbitraries: Arbitraries,
  property: (values: any) => any,
  options?: Arbitrary.CheckOptions
): Spec<any> => test(label, check(arbitraries, property, options))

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
      const spec = makeDynamic(
        Effect.map(self.specs, (specs) => specs.map((spec) => transform(spec, cases)))
      ) as Dynamic<
        any
      >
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
 * Runs each test beneath again after it fails, until it passes, as ZIO's
 * `TestAspect.eventually`: {@link retries} without a limit.
 *
 * **Details**
 *
 * Each run starts afresh, as each retry does, and is counted in the
 * `TestAnnotation.retried` annotation. A test that never passes runs until
 * the run is interrupted, so give it a reason to pass: a {@link timeout}
 * limits each run, not all of them.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const eventually: Aspect = (self) => retries(Infinity)(self)

/**
 * Runs each test beneath only when `condition` holds, and ignores it
 * otherwise (`TestResult.Ignored`), as ZIO's `TestAspect.ifEnv` and
 * `TestAspect.os` do.
 *
 * **Details**
 *
 * - A boolean decides when the spec is built: `when(false)` is {@link ignore}.
 * - An `Effect` decides as each test runs, before its body, with the live
 *   clock, console and random generator (`TestEnvironment.live`), and reads
 *   the environment variables of the process (`Config`). When it fails, the
 *   test fails.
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
        toFailure(Effect.provide(condition, TestEnvironment.live)),
        (holds) => holds ? test : Effect.succeed(TestResult.ignored)
      )
    )

/**
 * Checks `condition` after each test beneath passes, as ZIO's
 * `TestAspect.verify`: when it fails or dies, as an assertion does, the test
 * fails.
 *
 * **Details**
 *
 * It runs in the test's `Scope` and environment, so it can check what the
 * test left there, such as what it wrote to its `TestConsole`. A test that
 * failed or was ignored is not checked.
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
 * Writes what each test beneath logs, and writes to its console, to the live
 * console as well, as it runs, as ZIO's `TestAspect.debug` does.
 *
 * **Details**
 *
 * The test still records its logs (`TestAnnotation.output`), and its
 * `TestConsole` still keeps what it writes. The setting nearest to a test
 * wins: {@link silent} turns it off beneath.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const debug: Aspect = each((test) => Effect.provideService(test, DebugSetting, true))

/**
 * Keeps what each test beneath logs and writes to its console to the test,
 * as tests do unless {@link debug} says otherwise, as ZIO's
 * `TestAspect.silent` does. The setting nearest to a test wins.
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const silent: Aspect = each((test) => Effect.provideService(test, DebugSetting, false))

/**
 * Records what the fibers of each test beneath are doing when a run of it
 * takes longer than `after`, in real time, as ZIO's `TestAspect.diagnose`
 * dumps them.
 *
 * **Details**
 *
 * - The dump lists every fiber the test started that is still running: what
 *   it waits on, such as a `Deferred`, a `Queue` or another fiber, and its
 *   stack frames (`Effect.fn`).
 * - It is recorded on the test as its output (`TestAnnotation.output`), at
 *   level `Warn`, so it is reported with the test when it fails, as when a
 *   {@link timeout} ends it. A run that ends sooner records nothing.
 * - The setting nearest to a test wins, as for {@link timeout}.
 *
 * **Example** (Seeing where a test hangs)
 *
 * ```ts
 * import { Deferred } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.test("waits", function*() {
 *   const deferred = yield* Deferred.make<void>()
 *   yield* Deferred.await(deferred)
 * }).pipe(Test.diagnose("1 second"), Test.timeout("5 seconds"))
 * ```
 *
 * @stability unstable
 * @category aspects
 * @since 4.1.8
 */
export const diagnose = (after: Duration.Input): Aspect => {
  const value = Duration.fromInputUnsafe(after)
  return each((test) => Effect.provideService(test, DiagnoseSetting, value))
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
 * Seeds the random generator of each test and setup beneath with `seed`
 * (`TestRandom`), so they draw the same values in every run, as ZIO's
 * `TestAspect.setSeed`.
 *
 * **Details**
 *
 * A test that draws random values records the seed it drew them from
 * (`TestAnnotation.seed`), and the runner reports it with a failure: this
 * aspect replays it. The setting nearest to a test wins.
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
    dynamic: (self) => makeDynamic(withLayer(self.specs))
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
 * Runs every test and setup beneath with the live clock and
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
