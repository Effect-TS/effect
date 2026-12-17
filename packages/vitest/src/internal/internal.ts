/**
 * @since 4.0.0
 */

import * as Arbitrary from "effect/Arbitrary"
import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import { constVoid, flow, pipe } from "effect/Function"
import * as Layer from "effect/Layer"
import * as Schedule from "effect/Schedule"
import type * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as TestClock from "effect/testing/TestClock"
import * as TestConsole from "effect/testing/TestConsole"
import * as V from "vitest"
import type * as Vitest from "../index.ts"

const getCurrentSuite = V.TestRunner.getCurrentSuite

// Vitest reports each error of an `AggregateError` separately, including one
// thrown by a test, so every failure in the cause reaches the test result.
// Errors are kept as they are, for their diffs, classes and inner errors, and
// other values become errors with a name, a message and a stack.
const causeErrors = <E>(cause: Cause.Cause<E>): Array<unknown> => {
  const errors: Array<unknown> = []
  for (const reason of cause.reasons) {
    if (reason._tag === "Interrupt") continue
    const error = reason._tag === "Fail" ? reason.error : reason.defect
    if (error instanceof AggregateError && error.errors.length > 0) {
      for (const inner of error.errors) {
        errors.push(inner instanceof Error ? inner : Cause.prettyErrors(Cause.die(inner))[0])
      }
    } else {
      errors.push(error instanceof Error ? error : Cause.prettyErrors(Cause.fromReasons([reason]))[0])
    }
  }
  return errors
}

// Vitest would split a lone `AggregateError`, so only other errors are thrown
// alone. The message lists the failures for when Vitest nests the
// `AggregateError` in its own, as it does for parallel hooks, and shows it whole.
const toThrown = (errors: ReadonlyArray<unknown>): unknown =>
  errors.length === 1 && !(errors[0] instanceof AggregateError)
    ? errors[0]
    : new AggregateError(errors, `${errors.length} failures:\n${errors.map((error) => `  ${error}`).join("\n")}`)

// The errors of an exit's failures. A cause holding only interruptions is
// reported as an interruption, unless `interruptions` is false because the
// adapter itself interrupted the run.
const exitErrors = (exit: Exit.Exit<unknown, unknown>, interruptions = true): Array<unknown> => {
  if (Exit.isSuccess(exit)) return []
  const errors = causeErrors(exit.cause)
  return errors.length > 0 || !interruptions
    ? errors
    : [Cause.prettyErrors(exit.cause)[0] ?? Cause.squash(exit.cause)]
}

const throwErrors = (errors: ReadonlyArray<unknown>): void => {
  if (errors.length > 0) throw toThrown(errors)
}

const getOrThrow = <A, E>(exit: Exit.Exit<A, E>): A => {
  throwErrors(exitErrors(exit))
  return (exit as Exit.Success<A>).value
}

const runPromiseExit = <A, E>(effect: Effect.Effect<A, E>, ctx?: Pick<V.TestContext, "signal">) =>
  Effect.runPromiseExit(effect, { signal: ctx?.signal })

const runPromise = <A, E>(effect: Effect.Effect<A, E>, ctx?: Pick<V.TestContext, "signal">): Promise<A> =>
  runPromiseExit(effect, ctx).then(getOrThrow)

// A run reports its failures through its own promise while Vitest awaits it.
// Vitest stops awaiting a run once the test's signal aborts, when the test,
// one of its hooks or a hook's cleanup times out, or when the run is
// cancelled. With parallel hooks, it also stops awaiting the cleanups of a
// test once one of them fails. A run that ends after that is detached: an
// `onTestFinished` hook, which Vitest awaits after the cleanups, waits for
// its finalizers and reports each of its failures, and the run itself only
// settles with the abort reason. That reason is the error Vitest already
// reported, and parallel hooks rejecting with it are reported once. A cause
// holding only interruptions adds nothing, so a clean timeout reports only
// the timeout. Only the cleanups register the hook up front: doing so for
// every run would change the teardown of every test.
const settle = <A, E, B>(
  ctx: Vitest.TestContext,
  exit: Promise<Exit.Exit<A, E>>,
  onDetach: (reason: unknown) => B,
  cleanup = false
): Promise<A | B> => {
  const signal = ctx.signal
  let detached = false
  const settled = exit.then((exit) => ({ exit, detached }))
  let registered = false
  const reportOnFinished = () => {
    if (registered) return
    registered = true
    ctx.onTestFinished(() => {
      detached = true
      return settled.then(({ detached, exit }) => {
        if (detached) throwErrors(exitErrors(exit, false))
      })
    })
  }
  const abort = () => {
    detached = true
    reportOnFinished()
  }
  if (cleanup) reportOnFinished()
  if (signal.aborted) {
    // The test timed out before a hook's cleanup, or, before Vitest 5.1.1, a
    // timeout retry reused the signal.
    abort()
  } else {
    signal.addEventListener("abort", abort, { once: true })
    exit.then(() => signal.removeEventListener("abort", abort))
  }
  return settled.then(({ detached, exit }) =>
    !detached ? getOrThrow(exit) : Exit.isSuccess(exit) ? exit.value : onDetach(signal.reason)
  )
}

const rethrow = (reason: unknown): never => {
  throw reason
}

/** @internal */
const runTest = (ctx: Vitest.TestContext) => <E, A>(effect: Effect.Effect<A, E>): Promise<A> =>
  settle(ctx, runPromiseExit(effect, ctx), rethrow)

/** @internal */
export type TestContext = TestConsole.TestConsole | TestClock.TestClock

const TestEnv = Layer.mergeAll(TestConsole.layer, TestClock.layer())

/** @internal */
export const addEqualityTesters = () => {
  V.expect.addEqualityTesters([])
}

/** @internal */
const testOptions = (timeout?: number | V.TestOptions) => typeof timeout === "number" ? { timeout } : timeout ?? {}

const hookTimeout = (timeout?: Duration.Input) =>
  timeout === undefined ? undefined : Duration.toMillis(Duration.fromInputUnsafe(timeout))

type PropertyTimeout =
  | number
  | V.TestOptions & {
    readonly arbitrary?: Arbitrary.CheckOptions | undefined
  }

type ArbitraryInput = Schema.Schema<any> | Arbitrary.Arbitrary<unknown>

type Arbitraries = Array<ArbitraryInput> | { [K in string]: ArbitraryInput }

const propertyTestOptions = (
  timeout: PropertyTimeout | undefined
): Exclude<PropertyTimeout, number> | undefined => typeof timeout === "number" ? undefined : timeout

const checkOptions = (timeout: PropertyTimeout | undefined): Arbitrary.CheckOptions | undefined =>
  propertyTestOptions(timeout)?.arbitrary

const compileArbitraryInput = (input: ArbitraryInput): Arbitrary.Arbitrary<any> =>
  Arbitrary.isArbitrary(input) ? input : Arbitrary.schema(input)

const makeArbitrary = (arbitraries: Arbitraries): Arbitrary.Arbitrary<any> =>
  Arbitrary.all(
    Array.isArray(arbitraries)
      ? arbitraries.map(compileArbitraryInput)
      : Object.fromEntries(Object.entries(arbitraries).map(([key, input]) => [key, compileArbitraryInput(input)]))
  )

const normalizeProperty = <A, E, R>(
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  value: A
): Effect.Effect<boolean, E | Cause.Cause<E>, R> =>
  Effect.catchCause(
    Effect.suspend(() => {
      const output = property(value)
      return Effect.isEffect(output) ? output : Effect.succeed(output)
    }),
    (cause): Effect.Effect<never, E | Cause.Cause<E>> =>
      Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.fail(cause)
  )

const runCheck = <A, E>(
  ctx: V.TestContext,
  arbitrary: Arbitrary.Arbitrary<A>,
  property: (value: A) => boolean | Effect.Effect<boolean, E>,
  options: Arbitrary.CheckOptions | undefined
): Promise<void> =>
  runTest(ctx)(
    Effect.flatMapEager(
      Arbitrary.checkEffect(arbitrary, (value) => normalizeProperty(property, value), options),
      (result) => {
        const failure = Arbitrary.formatCheckFailure(result)
        return failure === undefined ? Effect.void : Effect.die(new Error(failure))
      }
    )
  )

// Vitest decides which fixtures to set up by parsing the source of a test
// function's context parameter, and there is no public API to supply the names
// for a wrapper, so wrappers expose the source of the function they call.
const withFixturesOf = <F extends Function>(source: Function, f: F): F =>
  Object.defineProperty(f, "toString", { value: () => source.toString() })

const runHook = <Args extends Array<any>, R>(
  fn: (...args: Args) => unknown,
  run: (args: Args, effect: Effect.Effect<void, unknown>, scope: Scope.Closeable) => R
) =>
  withFixturesOf(fn, (...args: Args) => {
    const result = fn(...args)
    if (!Effect.isEffect(result)) {
      return result
    }
    const scope = Scope.makeUnsafe()
    // Everything the hook leaves behind lives in the scope: the resources it
    // acquired and, ahead of them, a cleanup function it returned. On failure
    // the scope closes inside the fiber, so interrupting it awaits the release.
    const effect = Scope.provide(result as Effect.Effect<unknown, unknown, Scope.Scope>, scope).pipe(
      Effect.flatMap((cleanup) =>
        typeof cleanup === "function"
          ? Scope.addFinalizer(scope, Effect.promise(async () => await cleanup()))
          : Effect.void
      ),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause)))
    )
    return run(args, effect, scope)
  })

// Reports failures of suite-level runs once the suite and its cleanups have
// run. Vitest skips the remaining cleanups of a suite when one throws, and no
// longer awaits a hook that timed out, so such runs report here instead.
// `release` runs here too, in case Vitest skipped the cleanup running it, so
// that a setup it interrupts settles and its resources are released.
const reportAfterSuite = (timeout: number | undefined, release: () => Promise<void>) => {
  const pending: Array<Promise<ReadonlyArray<unknown>>> = []
  V.aroundAll(async (runSuite) => {
    await runSuite()
    await release()
    throwErrors((await Promise.all(pending.splice(0))).flat())
  }, timeout)
  return (errors: Promise<ReadonlyArray<unknown>>): void => {
    pending.push(errors)
  }
}

const recordedErrors = (task: { readonly result?: V.RunnerTaskResult | undefined }) => task.result?.errors?.length ?? 0

// Runs the setup of a suite-level hook. Vitest records the failure of the
// `beforeAll` hooks as soon as it stops awaiting them, so a setup ending
// after that has outlived its timeout, and only the timeout was reported: its
// failures are reported after the suite instead. An interruption then comes
// from the release, which interrupts the setup. With parallel hooks, Vitest
// records it once every hook has settled, so a setup that ends after its own
// timeout but before a sibling hook is not detected.
const runSetup = (
  suite: V.RunnerTestSuite,
  fiber: Fiber.Fiber<unknown, unknown>,
  report: (errors: Promise<ReadonlyArray<unknown>>) => void
): Promise<void> => {
  const recorded = recordedErrors(suite)
  const settled = runPromiseExit(Fiber.join(fiber)).then((exit) => ({ exit, late: recordedErrors(suite) > recorded }))
  report(settled.then(({ exit, late }) => late ? exitErrors(exit, false) : []))
  return settled.then(({ exit, late }) => {
    if (!late) getOrThrow(exit)
  })
}

// Closing must outlive an already-aborted signal, so it runs without one.
const closeHookScope = (scope: Scope.Closeable) => runPromiseExit(Scope.close(scope, Exit.void))

/** @internal */
export const beforeAll: typeof V.beforeAll = (fn, timeout) => {
  let release = () => Promise.resolve()
  let released: Promise<void> | undefined
  const dispose = () => released ??= release()
  const report = reportAfterSuite(timeout, dispose)
  // Vitest drops the cleanup of a setup that outlives its timeout, so the
  // scope is disposed by the cleanup of a hook registered just before this
  // one. It runs in the same cleanup phase, in the slot next to this hook's,
  // with this hook's timeout.
  V.beforeAll(() => () => dispose(), timeout)
  V.beforeAll(
    runHook(fn, (args, effect, scope) => {
      const fiber = Effect.runFork(effect)
      // A setup still running here outlived its timeout, so interrupting it
      // awaits its release.
      release = () => {
        const closed = runPromiseExit(Effect.andThen(Fiber.interrupt(fiber), Scope.close(scope, Exit.void)))
        report(closed.then((exit) => exitErrors(exit)))
        return closed.then(constVoid)
      }
      return runSetup(args[args.length - 1] as V.RunnerTestSuite, fiber, report)
    }),
    timeout
  )
}

/** @internal */
export const beforeEach: typeof V.beforeEach = (fn, timeout) =>
  V.beforeEach(
    runHook(fn, ([ctx], effect, scope) =>
      // The scope closes when Vitest runs the hook's cleanup after the test,
      // and the next test waits for it even if that cleanup times out.
      runTest(ctx)(effect).then(() => () => settle(ctx, closeHookScope(scope), constVoid, true))),
    timeout
  )

const makeItProxy = <Methods extends object, ExtraContext>(
  it: V.TestAPI<ExtraContext>,
  overrides: Methods
): Methods & V.TestAPI<ExtraContext> =>
  new Proxy(it as Methods & V.TestAPI<ExtraContext>, {
    apply(target, thisArg, argArray) {
      return Reflect.apply(target, thisArg, argArray)
    },
    get(target, property, receiver) {
      if (Object.hasOwn(overrides, property)) {
        return Reflect.get(overrides, property)
      }
      // do not bind: binding would strip vitest's static helpers (e.g. `describe.each`)
      return Reflect.get(target, property, receiver)
    }
  })

type CollectedTask = {
  readonly type: string
  readonly mode?: string
  readonly tasks?: ReadonlyArray<CollectedTask>
}

const collectTasks = (tasks: ReadonlyArray<CollectedTask>, acc: Array<V.TestContext["task"]> = []) => {
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i]
    if (task.type === "test" && task.mode !== "skip" && task.mode !== "todo") {
      acc.push(task as V.TestContext["task"])
    } else if (task.tasks !== undefined) {
      collectTasks(task.tasks, acc)
    }
  }
  return acc
}

const runsMoreThanOnce = (task: V.TestContext["task"]) => {
  const retry = typeof task.retry === "number" ? task.retry : task.retry?.count
  return (retry ?? 0) > 0 || (task.repeats ?? 0) > 0
}

const registerProp = <ExtraContext, A>(
  it: V.TestAPI<ExtraContext>,
  name: string,
  arbitraries: Arbitraries,
  property: (values: A, ctx: V.TestContext) => boolean | Effect.Effect<boolean, unknown>,
  timeout: PropertyTimeout | undefined
) => {
  const arbitrary = makeArbitrary(arbitraries)
  // Property callbacks receive only the base context; the empty source requests no fixtures.
  it(
    name,
    testOptions(timeout),
    withFixturesOf(
      () => {},
      (ctx: V.TestContext) => runCheck(ctx, arbitrary, (values) => property(values, ctx), checkOptions(timeout))
    )
  )
}

const makeTester = <R, ExtraContext>(
  mapEffect: <A, E>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, never>,
  it: V.TestAPI<ExtraContext>
): Vitest.Vitest.Tester<R, ExtraContext> => {
  const run = <A, E, TestArgs extends Array<unknown>>(
    ctx: V.TestContext,
    args: TestArgs,
    self: Vitest.Vitest.TestFunction<A, E, R, TestArgs>
  ) => pipe(Effect.suspend(() => self(...args)), mapEffect, runTest(ctx))

  const register = (
    test: (name: string, options: V.TestOptions, fn: V.TestFunction<ExtraContext>) => void
  ): Vitest.Vitest.Test<R, ExtraContext> =>
  (name, self, timeout) => test(name, testOptions(timeout), withFixturesOf(self, (ctx) => run(ctx, [ctx], self)))

  const each: Vitest.Vitest.Tester<R, ExtraContext>["each"] = (cases) => (name, self, timeout) =>
    it.for(cases)(
      name,
      testOptions(timeout),
      withFixturesOf(self, (args, ctx) => run(ctx, [args, ctx], self).then(constVoid))
    )

  const prop: Vitest.Vitest.Tester<R, ExtraContext>["prop"] = (name, arbitraries, self, timeout) =>
    registerProp(
      it,
      name,
      arbitraries,
      (values, ctx) =>
        Effect.mapEager(
          mapEffect(Effect.suspend(() => self(values as any, ctx))),
          (value) => (value as unknown) !== false
        ),
      timeout
    )

  return Object.assign(register(it), {
    skip: register(it.skip),
    skipIf: (condition: unknown) => register(it.skipIf(condition)),
    runIf: (condition: unknown) => register(it.runIf(condition)),
    only: register(it.only),
    each,
    fails: register(it.fails),
    prop
  })
}

const makeProp =
  <ExtraContext>(it: V.TestAPI<ExtraContext>): Vitest.Vitest.Methods["prop"] => (name, arbitraries, self, timeout) =>
    registerProp(it, name, arbitraries, (values, ctx) => {
      const result = self(values as any, ctx)
      if (result !== undefined && typeof result !== "boolean") {
        throw new TypeError("it.prop callbacks must return boolean or void. Use it.effect.prop for Effect callbacks.")
      }
      return result !== false
    }, timeout)

const makeLayer = <ExtraContext>(it: V.TestAPI<ExtraContext>) =>
<R, E>(
  layer_: Layer.Layer<R, E>,
  options?: {
    readonly concurrent?: boolean
    readonly memoMap?: Layer.MemoMap
    readonly timeout?: Duration.Input
    readonly excludeTestServices?: boolean
    readonly buildPerTest?: boolean
  },
  // Whether an enclosing block is built per test, after the `beforeAll` hooks of nested suites.
  parentPerTest = false
): {
  (f: (it: Vitest.Vitest.MethodsNonLive<R, ExtraContext>) => void): void
  (
    name: string,
    f: (it: Vitest.Vitest.MethodsNonLive<R, ExtraContext>) => void
  ): void
} =>
(
  ...args: [
    name: string,
    f: (
      it: Vitest.Vitest.MethodsNonLive<R, ExtraContext>
    ) => void
  ] | [
    f: (it: Vitest.Vitest.MethodsNonLive<R, ExtraContext>) => void
  ]
) => {
  const excludeTestServices = options?.excludeTestServices ?? false
  const withTestEnv = excludeTestServices
    ? layer_ as Layer.Layer<R, E>
    : Layer.provideMerge(layer_, TestEnv)
  const memoMap = options?.memoMap ?? Effect.runSync(Layer.makeMemoMap)
  const buildPerTest = options?.buildPerTest ?? false
  const suiteOptions = options?.concurrent === undefined ? {} : { concurrent: options.concurrent }
  const timeout = hookTimeout(options?.timeout)
  // Memoized even when the layer is not, so nested blocks reuse the services
  // through the memo map, which keeps them open until every block has closed.
  const blockLayer = buildPerTest
    ? withTestEnv
    : Layer.fromBuildMemo((memoMap, scope) => Layer.buildWithMemoMap(withTestEnv, memoMap, scope))

  const makeBlockMethods = (
    provide: <A, E>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E>,
    perTest: boolean
  ): Vitest.Vitest.MethodsNonLive<R, ExtraContext> =>
    makeItProxy(it, {
      effect: makeTester<R | Scope.Scope, ExtraContext>((effect) => provide(Effect.scoped(effect)), it),
      prop: makeProp<ExtraContext>(it),
      flakyTest,
      layer<R2, E2>(nestedLayer: Layer.Layer<R2, E2, R>, nestedOptions?: {
        readonly concurrent?: boolean
        readonly timeout?: Duration.Input
        readonly buildPerTest?: boolean
      }) {
        return makeLayer(it)(Layer.provideMerge(nestedLayer, blockLayer), {
          ...nestedOptions,
          memoMap: Layer.forkMemoMapUnsafe(memoMap),
          excludeTestServices,
          // The services of a per-test block only exist during a test, so
          // blocks nested in it are built per test as well.
          buildPerTest: buildPerTest || nestedOptions?.buildPerTest === true
        }, perTest)
      }
    })

  if (buildPerTest) {
    // Each test builds into its own fork of the memo map, so it reuses the
    // services of enclosing blocks and releases the rest when it finishes.
    const methods = makeBlockMethods(
      (effect) =>
        Effect.scopedWith((scope) =>
          Layer.buildWithMemoMap(withTestEnv, Layer.forkMemoMapUnsafe(memoMap), scope).pipe(
            Effect.orDie,
            Effect.flatMap((context) => Effect.provide(effect, context))
          )
        ),
      true
    )
    if (args.length === 1) {
      return args[0](methods)
    }
    return V.describe(args[0], suiteOptions, () => args[1](methods))
  }

  const scope = Effect.runSync(Scope.make())
  const contextEffect = Layer.buildWithMemoMap(blockLayer, memoMap, scope).pipe(
    Effect.orDie,
    Effect.cached,
    Effect.runSync
  )
  // The acquisition of a named block, which its release interrupts.
  let acquisition: Fiber.Fiber<unknown, unknown> | undefined
  let report: (errors: Promise<ReadonlyArray<unknown>>) => void = constVoid
  // The release is reported once the suite has run, so that it neither skips
  // the suite's other cleanups nor is lost when it outlives its hook's timeout.
  const release = () => {
    // Layer cleanup must outlive the last test's already-aborted signal.
    const exit = runPromiseExit(Effect.andThen(
      acquisition === undefined ? Effect.void : Fiber.interrupt(acquisition),
      Scope.close(scope, Exit.void)
    ))
    report(exit.then((exit) => exitErrors(exit)))
    return exit.then(constVoid)
  }
  let closed: Promise<void> | undefined
  const closeScope = () => closed ??= release()
  const provide = <A, E>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(contextEffect, (context) => Effect.provide(effect, context))

  // `aroundEach` hooks nest in registration order whatever `sequence.hooks`
  // is, so blocks registered later are built after this one, each within its
  // own timeout.
  const aroundEach = (inBlock: (task: V.TestContext["task"]) => boolean, release: () => Promise<void> | undefined) =>
    V.aroundEach(
      // Destructured so Vitest can parse the hook once the suite defines fixtures.
      async (runTest, { signal, task }) => {
        if (!inBlock(task)) {
          return runTest()
        }
        await runPromise(Effect.asVoid(contextEffect), { signal })
        await runTest()
        await release()
      },
      timeout
    )

  if (args.length === 1) {
    report = reportAfterSuite(timeout, closeScope)
    const currentSuite = getCurrentSuite()
    const previousTasks = new Set(currentSuite.tasks)
    let blockTasks = new Set<unknown>()
    let releaseAfterLastTest = false
    let remaining = 0

    // Registered before the nested blocks' hooks, so they are acquired after
    // this block and released before it.
    aroundEach(
      (task) => {
        // Nested suites are matched through the tests' suites, as they are
        // collected after this block returns.
        for (
          let current: { readonly suite?: V.RunnerTestSuite | undefined } | undefined = task;
          current !== undefined;
          current = current.suite
        ) {
          if (blockTasks.has(current)) {
            return true
          }
        }
        return false
      },
      () => releaseAfterLastTest && --remaining === 0 ? closeScope() : undefined
    )
    V.afterAll(() => closeScope(), timeout)

    args[0](makeBlockMethods(provide, true))

    const added = currentSuite.tasks.filter((task) => !previousTasks.has(task))
    blockTasks = new Set(added.map((task) => task.type === "collector" ? task.suite : task))
    const tests = collectTasks(added as ReadonlyArray<CollectedTask>)
    // Vitest runs hooks once per retry and repeat attempt, so a test's last
    // attempt cannot be counted, and nested suites end after the last test.
    // Such blocks are released by `afterAll`.
    releaseAfterLastTest = added.every((task) => task.type === "test") && !tests.some(runsMoreThanOnce)
    remaining = tests.length
    return
  }

  return V.describe(args[0], suiteOptions, () => {
    report = reportAfterSuite(timeout, closeScope)
    if (parentPerTest) {
      aroundEach(() => true, () => undefined)
    } else {
      // Vitest requires the context, ahead of the suite, to be destructured.
      // oxlint-disable-next-line no-empty-pattern
      V.beforeAll(({}, suite) => {
        acquisition = Effect.runFork(contextEffect)
        return runSetup(suite, acquisition, report)
      }, timeout)
    }
    V.afterAll(() => closeScope(), timeout)
    return args[1](makeBlockMethods(provide, parentPerTest))
  })
}

/** @internal */
export const flakyTest = <A, E, R>(
  self: Effect.Effect<A, E, R | Scope.Scope>,
  timeout: Duration.Input = Duration.seconds(30)
) =>
  pipe(
    self,
    Effect.scoped,
    Effect.sandbox,
    Effect.retry(
      pipe(
        Schedule.recurs(10),
        Schedule.while((_) =>
          Effect.succeed(Duration.isLessThanOrEqualTo(
            Duration.fromInputUnsafe(_.elapsed),
            Duration.fromInputUnsafe(timeout)
          ))
        )
      )
    ),
    Effect.orDie
  )

/** @internal */
export const makeMethods = <ExtraContext>(it: V.TestAPI<ExtraContext>): Vitest.Vitest.Methods<never, ExtraContext> =>
  makeItProxy(it, {
    effect: makeTester<Scope.Scope, ExtraContext>(flow(Effect.scoped, Effect.provide(TestEnv)), it),
    live: makeTester<Scope.Scope, ExtraContext>(Effect.scoped, it),
    flakyTest,
    layer: makeLayer<ExtraContext>(it),
    prop: makeProp<ExtraContext>(it)
  })

/** @internal */
export const it = makeMethods(V.it)

/** @internal */
export const {
  /** @internal */
  effect,
  /** @internal */
  layer,
  /** @internal */
  live,
  /** @internal */
  prop
} = it

/** @internal */
export const describeWrapped = (name: string, f: (it: Vitest.Vitest.Methods) => void): V.SuiteCollector =>
  V.describe(name, () => f(it))
