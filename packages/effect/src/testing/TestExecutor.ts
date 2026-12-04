/**
 * Runs specs in one process, as a {@link stream} of events or to a
 * {@link Summary} ({@link run}). A {@link Selection} picks the tests that run.
 * Selections, options and events are Schemas, so a host can send them to a
 * worker and back (`TestRpc`).
 *
 * **Example** (Running specs)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestExecutor } from "effect/testing"
 *
 * const spec = Test.suite("math")([Test.test("adds")(Effect.void)])
 *
 * const program = Effect.gen(function*() {
 *   const summary = yield* TestExecutor.run(spec)
 *   console.log(summary.passed, summary.failed)
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as ConfigProvider from "../ConfigProvider.ts"
import * as Console from "../Console.ts"
import * as Context from "../Context.ts"
import * as Data from "../Data.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Layer from "../Layer.ts"
import * as Logger from "../Logger.ts"
import * as Option from "../Option.ts"
import * as Queue from "../Queue.ts"
import * as Random from "../Random.ts"
import * as References from "../References.ts"
import * as Schema from "../Schema.ts"
import * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import type * as Types from "../Types.ts"
import * as Test from "./Test.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestConsole from "./TestConsole.ts"
import * as TestEnvironment from "./TestEnvironment.ts"
import type * as TestEvent from "./TestEvent.ts"
import * as TestLogger from "./TestLogger.ts"
import * as TestResult from "./TestResult.ts"
import * as TestServices from "./TestServices.ts"
import * as TestSettings from "./TestSettings.ts"

const liveClock = Clock.Clock.defaultValue()

// -----------------------------------------------------------------------------
// Files and selection
// -----------------------------------------------------------------------------

/**
 * What {@link run} and {@link stream} take: one spec, such as the specs of a
 * file (`TestLoader.fromModule`), or specs by name.
 *
 * **Details**
 *
 * Given by name, the specs form one group, and each name is the id of its spec,
 * so the ids beneath stay the same when the specs are reordered.
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export type Specs = Test.Spec.Any | { readonly [name: string]: Test.Spec.Any }

/**
 * The services {@link Specs} need.
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export type SpecsServices<S> = S extends Test.Spec.Any ? Test.Spec.Services<S> | Test.Spec.SharedServices<S>
  : S extends { readonly [name: string]: infer X } ? Test.Spec.Services<X> | Test.Spec.SharedServices<X>
  : never

/**
 * Which tests to run. A test runs when it matches every field given.
 *
 * **Details**
 *
 * - `ids`: the test or a group above it has one of these ids.
 * - `tags`: the test has at least one of these tags.
 * - `excludeTags`: the test has none of these tags.
 * - `name`: the test's labels, joined with spaces, contain this text.
 *
 * Tests that are not selected are left out, with no events, and the
 * `beforeAll` hooks of a suite with nothing selected beneath do not run. Ids are positions in the whole spec,
 * so a test keeps its id however it is selected.
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export const Selection = Schema.Struct({
  ids: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  excludeTags: Schema.optional(Schema.Array(Schema.String)),
  name: Schema.optional(Schema.String)
})

/**
 * Which tests to run.
 *
 * @stability unstable
 * @category files
 * @since 4.1.8
 */
export interface Selection extends Schema.Schema.Type<typeof Selection> {}

const isNonEmpty = (array: ReadonlyArray<string> | undefined): array is ReadonlyArray<string> =>
  array !== undefined && array.length > 0

const isWithin = (id: string, ancestor: string) => ancestor === "" || id === ancestor || id.startsWith(`${ancestor}/`)

// -----------------------------------------------------------------------------
// Configuration of a test: the suites above it and its own, the outermost first
// -----------------------------------------------------------------------------

type Path = ReadonlyArray<Test.Config>

// The tags of a test: those of the suites above it and its own
const tagsOf = (path: Path): ReadonlyArray<string> => Array.from(new Set(path.flatMap((config) => config.tags)))

// The settings a test overrides, the nearest winning
const overridesOf = (path: Path): TestSettings.Overrides =>
  path.reduce<TestSettings.Overrides>((overrides, config) => TestSettings.override(overrides, config.settings), {})

// Whether the nearest `ignore` above a test or its own is `true`, which is
// known before anything runs
const isIgnoredNow = (path: Path): boolean => nearest(path, (config) => config.ignore) === true

// The value the nearest suite or test sets
const nearest = <A>(path: Path, get: (config: Test.Config) => A | undefined): A | undefined => {
  for (let index = path.length - 1; index >= 0; index--) {
    const value = get(path[index])
    if (value !== undefined) return value
  }
  return undefined
}

// The annotations a test has before it runs: its tags
const annotationsOf = (path: Path): TestAnnotation.AnnotationMap => {
  const tags = tagsOf(path)
  return tags.length === 0
    ? TestAnnotation.empty
    : TestAnnotation.add(TestAnnotation.empty, TestAnnotation.tagged, tags)
}

const labelsOf = (labels: ReadonlyArray<string>, label: string | undefined): ReadonlyArray<string> =>
  label === undefined ? labels : [...labels, label]

const isTestSelected = (
  selection: Selection,
  id: string,
  labels: ReadonlyArray<string>,
  tags: ReadonlyArray<string>
): boolean => {
  if (isNonEmpty(selection.ids) && !selection.ids.some((selected) => isWithin(id, selected))) return false
  if (isNonEmpty(selection.tags) && !selection.tags.some((tag) => tags.includes(tag))) return false
  if (isNonEmpty(selection.excludeTags) && selection.excludeTags.some((tag) => tags.includes(tag))) return false
  return selection.name === undefined || labels.join(" ").includes(selection.name)
}

// Whether `spec`, at `id`, has a selected test.
const hasSelected = (
  spec: Test.Spec.Any,
  id: string,
  labels: ReadonlyArray<string>,
  path: Path,
  selection: Selection
): boolean => {
  switch (spec._tag) {
    case "Suite": {
      const inner = labelsOf(labels, spec.label)
      const innerPath = [...path, spec.config]
      return spec.children.some((child, index) => hasSelected(child, childId(id, index), inner, innerPath, selection))
    }
    case "Dynamic":
      return mayBeSelected(selection, id)
    case "Case":
      return isTestSelected(selection, id, [...labels, spec.label], tagsOf([...path, spec.config]))
  }
}

// Whether the selection could pick a test a dynamic suite at `id` makes: by
// ids only when one is within it or above it; by tags or name, always, as its
// tests are not known yet
const mayBeSelected = (selection: Selection, id: string): boolean =>
  !isNonEmpty(selection.ids) || selection.ids.some((selected) => isWithin(id, selected) || isWithin(selected, id))

const childId = (parent: string, key: string | number) => parent === "" ? `${key}` : `${parent}/${key}`

// The children of the root group when specs are given by name.
const rootEntries = (specs: Specs): ReadonlyArray<readonly [string, Test.Spec.Any]> | undefined =>
  Test.isSpec(specs) ? undefined : Object.entries(specs)

// -----------------------------------------------------------------------------
// Running
// -----------------------------------------------------------------------------

/**
 * Options for {@link run} and {@link stream}, as data, so a host can send them
 * to a worker.
 *
 * **Details**
 *
 * - `concurrency`: how many children of a suite run at once, unless the
 *   suite or one above it says otherwise (its `concurrency` option). One at a
 *   time by default.
 * - `select`: which tests run ({@link Selection}). All of them by default.
 * - `bail`: after this many failed tests and suites, nothing new starts. What
 *   is already running finishes and is reported.
 * - `failOnNoTests`: specs that define no tests, such as a test file that
 *   exports none, fail with a {@link NoTestsError}. On by default. Specs whose
 *   tests are all left out by `select` do not fail: they define tests.
 * - `settings`: overrides of the settings every test starts with
 *   (`TestSettings.defaults`), which the overrides of each test, set by
 *   suites and tests above them (their options) override in turn.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const RunOptions = Schema.Struct({
  concurrency: Schema.optional(Schema.Union([Schema.Number, Schema.Literal("unbounded")])),
  select: Schema.optional(Selection),
  bail: Schema.optional(Schema.Number),
  failOnNoTests: Schema.optional(Schema.Boolean),
  settings: Schema.optional(TestSettings.Overrides)
})

/**
 * Options for {@link run} and {@link stream}.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface RunOptions extends Schema.Schema.Type<typeof RunOptions> {}

/**
 * The services each run of a test gets, built for it alone:
 * `TestServices.layer` by default. What a suite runs itself, its `shared`
 * layer, its hooks and its dynamic suites, gets none of them: it runs with
 * the live clock and random generator, a logger and a `TestConsole` of the
 * suite, and the environment variables of the suite's settings (its `env`
 * option and those above it).
 *
 * **Details**
 *
 * What a spec's layers provide wins over it. It is not part of {@link RunOptions},
 * which cross process boundaries, so a worker runs files with the default.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface ServicesOptions {
  readonly services?: Layer.Layer<never> | undefined
}

// An event before it is stamped with when it happened
type Unstamped = TestEvent.Event extends infer E ? E extends unknown ? Omit<E, "timestamp"> : never : never

// Stamps an event with the live clock, whatever clock the tests run with
const stamp = (event: Unstamped): TestEvent.Event =>
  ({ ...event, timestamp: liveClock.currentTimeMillisUnsafe() }) as TestEvent.Event

// What every part of one run shares.
interface RunState {
  readonly services: Layer.Layer<never>
  // what a suite runs itself runs with, whatever suite it is: the live clock,
  // console and random generator, and the environment variables of the
  // settings in place (`env`)
  readonly live: Context.Context<never>
  readonly selection: Selection | undefined
  readonly bail: number | undefined
  readonly settings: TestSettings.Settings
  failures: number
  readonly emit: (event: Unstamped) => Effect.Effect<void>
}

// What a suite holds while it runs
interface SuiteState {
  // what its `shared` layer provides
  readonly shared: Context.Context<never>
  // the layers its `shared` layer and those above it built: a layer among
  // them is that instance wherever it is built again beneath
  readonly memoMap: Layer.MemoMap
  // its logger and console, which keep what it runs itself logs and writes
  readonly environment: Context.Context<never>
  // what it runs itself records on it
  readonly recorder: TestAnnotation.Recorder
}

interface Position {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  // the configuration of the suites above, the outermost first
  readonly path: Path
  // what each of them holds, by its position in `path`
  readonly suites: ReadonlyArray<SuiteState>
  // that of the suite this is in: the last of them, or, with none, what holds
  // the specs of a run
  readonly suite: SuiteState
  readonly concurrency: Types.Concurrency
  readonly run: RunState
  // Set beneath a suite whose `shared` layer or `beforeAll` failed: nothing
  // beneath runs, and every test fails with this
  readonly setupFailure: Cause.Cause<unknown> | undefined
}

const hasBailed = (run: RunState) => run.bail !== undefined && run.failures >= run.bail

// The result of a test, from how its last run ended
const resultOf = (exit: Exit.Exit<TestResult.Success, TestResult.Failure>): TestResult.Result =>
  Exit.isSuccess(exit)
    ? exit.value
    : Option.getOrElse(Cause.findErrorOption(exit.cause), () => TestResult.failed(exit.cause))

// How a test's runs went: the recorder of the run going on, which decides the
// result when it is the last, and how often the test was retried and repeated
interface Runs {
  recorder: TestAnnotation.Recorder
  retried: number
  repeated: number
}

// What was recorded on a test: the annotations it had before it ran, those of
// the run that decided its result, which win over the same keys, and its runs
const recordedOf = (annotations: TestAnnotation.AnnotationMap, runs: Runs): TestAnnotation.AnnotationMap =>
  TestAnnotation.add(
    TestAnnotation.add(
      TestAnnotation.merge(annotations, runs.recorder.annotations()),
      TestAnnotation.retried,
      runs.retried
    ),
    TestAnnotation.repeated,
    runs.repeated
  )

// The services of one run of a test, built for it alone
const buildServices = (run: RunState): Effect.Effect<Context.Context<never>, unknown, Scope.Scope> =>
  Layer.build(Layer.fresh(run.services))

// What `layer` provides, built with `context` into `memoMap`, for as long as
// the scope lasts
const buildLayer = (
  layer: Layer.Layer<any, any, any> | undefined,
  context: Context.Context<never>,
  memoMap: Layer.MemoMap
): Effect.Effect<Context.Context<never>, unknown, Scope.Scope> =>
  layer === undefined
    ? Effect.succeed(Context.empty())
    : Effect.provide(
      Effect.flatMap(Effect.scope, (scope) => Layer.buildWithMemoMap(layer, memoMap, scope)),
      context
    ) as Effect.Effect<Context.Context<never>, unknown, Scope.Scope>

// What the `shared` layers of suites provide, the nearest winning
const sharedOf = (suites: ReadonlyArray<SuiteState>): Context.Context<never> =>
  suites.reduce((context, suite) => Context.merge(context, suite.shared), Context.empty())

// The default clock, console and random generator: the live ones, set here
// so that what a suite runs gets them whatever runs the specs, a test included
const liveServices: Context.Context<never> = Context.make(Clock.Clock, liveClock).pipe(
  Context.add(Console.Console, Console.Console.defaultValue()),
  Context.add(Random.Random, Random.Random.defaultValue())
) as Context.Context<never>

// What a suite holds when the run reaches it, before its `shared` layer is
// built: a logger and a console of its own, and a memo map that reads the
// one above
// A memo map that reads what `shared` built, then what `run` built: what a
// layer of a run builds is memoized in a fork of it
const readBoth = (shared: Layer.MemoMap, run: Layer.MemoMap): Layer.MemoMap => {
  const memoMap: Layer.MemoMap = {
    "~effect/Layer/MemoMap": "~effect/Layer/MemoMap",
    get: (layer, scope) => shared.get(layer, scope) ?? run.get(layer, scope),
    getOrElseMemoize: (layer, scope, build) =>
      Effect.suspend(() => memoMap.get(layer, scope) ?? run.getOrElseMemoize(layer, scope, build))
  }
  return memoMap
}

const makeSuiteState = (above: Layer.MemoMap): Effect.Effect<SuiteState> =>
  Effect.map(
    Effect.all([TestLogger.make, TestConsole.make]),
    ([logger, console]): SuiteState => ({
      shared: Context.empty(),
      memoMap: Layer.forkMemoMapUnsafe(above),
      environment: Context.make(Logger.CurrentLoggers, new Set([logger])).pipe(
        Context.add(Console.Console, console)
      ) as Context.Context<never>,
      recorder: TestAnnotation.makeRecorder()
    })
  )

// What `suite` runs itself with, its `shared` layer, its hooks and its
// dynamic suites: the live clock and random generator, the environment
// variables of its settings, its logger and console, and what the `shared`
// layers of `suites` provide. A layer it builds itself is the instance a
// `shared` layer built, when it is among them.
const suiteContext = (
  run: RunState,
  suite: SuiteState,
  suites: ReadonlyArray<SuiteState>
): Context.Context<never> =>
  Context.merge(
    Context.add(Context.merge(run.live, suite.environment), Layer.CurrentMemoMap, suite.memoMap),
    sharedOf(suites)
  )

// Runs `effect` on a fiber of its own, so that the fibers it forks with
// `Effect.forkChild` end with it, for at most `timeout` on the live clock,
// whatever clock `effect` runs with. The fiber is detached from the caller,
// so a timeout can return without waiting for it to finish interrupting;
// interrupting the caller interrupts it and waits for it. The timeout's
// error says what it ended when given `during`.
const attempt = <A>(
  effect: Effect.Effect<A, unknown, any>,
  timeout: Duration.Duration,
  during?: string
): Effect.Effect<Exit.Exit<A, unknown>, never, any> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Effect.forkDetach(restore(effect), { startImmediately: true }), (fiber) => {
      // Interrupting this only stops the wait: the timeout uses that to return at once.
      const awaitEffect = restore(Fiber.await(fiber))
      const result = !Duration.isFinite(timeout)
        ? Effect.map(awaitEffect, Option.some)
        : Effect.provideService(Effect.timeoutOption(awaitEffect, timeout), Clock.Clock, liveClock)
      return result.pipe(
        Effect.onInterrupt(() => Fiber.interrupt(fiber)),
        Effect.flatMap(Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            Effect.as(
              Effect.forkDetach(Fiber.interrupt(fiber)),
              Exit.fail(
                new Cause.TimeoutError(
                  `Timeout of ${Duration.format(timeout)} exceeded${during === undefined ? "" : ` while ${during}`}`
                )
              )
            )
        }))
      )
    })
  )

// Runs `afters` in the reverse order, each however the others ended, for at
// most `timeout` together, and fails with every failure among them
const runAfters = (
  afters: Array<Effect.Effect<unknown, unknown, any>>,
  timeout: Duration.Duration,
  during?: string
): Effect.Effect<Exit.Exit<void, unknown>, never, any> =>
  attempt(
    Effect.interruptible(Effect.gen(function*() {
      let cause: Cause.Cause<unknown> = Cause.empty
      for (const after of afters.reverse()) {
        const ended = yield* Effect.exit(after)
        if (Exit.isFailure(ended)) cause = Cause.combine(cause, ended.cause)
      }
      if (cause.reasons.length > 0) return yield* Effect.failCause(cause)
    })),
    timeout,
    during
  )

// A scope beneath the one in place, for what is released within a timeout:
// `release` closes it, and `abandon` closes it without waiting, so that what
// a timeout left releasing goes on in the background
const forkScope = Effect.map(
  Effect.flatMap(Effect.scope, (scope) => Scope.fork(scope)),
  (scope) => ({
    scope,
    release: Effect.uninterruptible(Scope.close(scope, Exit.void)),
    abandon: Effect.asVoid(Effect.forkDetach(Scope.close(scope, Exit.void), { startImmediately: true }))
  })
)

// Runs `main` and then `afters` in the reverse order, however `main` ended,
// interrupted included, for at most `timeout` together, and fails with every
// failure among them
const withAfters = <A>(
  main: (afters: Array<Effect.Effect<unknown, unknown, any>>) => Effect.Effect<A, unknown, any>,
  timeout: Duration.Duration
): Effect.Effect<A, unknown, any> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function*() {
      const afters: Array<Effect.Effect<unknown, unknown, any>> = []
      const exit = yield* Effect.exit(restore(main(afters)))
      const ended = yield* runAfters(afters, timeout)
      const cause = Cause.combine(
        Exit.isFailure(exit) ? exit.cause : Cause.empty,
        Exit.isFailure(ended) ? ended.cause : Cause.empty
      )
      return cause.reasons.length > 0 ? yield* Effect.failCause(cause) : (exit as Exit.Success<A>).value
    })
  )

// One run of a test. First the `before` of the `each` hooks of the suites
// above it, the outermost first, each with what its suite runs with, its
// `shared` layers and the settings of that suite, never what the test runs
// with, and recording on that suite. Then, in a scope of its own, the test's
// services, the layers of the suites above it, each built for this run with
// what is above it, and its own, and its body, on a fiber of its own. All of
// that within the test's timeout. Then, however it ended and once the layers
// are released, the `after` of the hooks, within the timeout again, and what
// the hooks acquired is released, within the timeout again.
const runOnce = (
  testCase: Test.Case<any, any>,
  path: Path,
  at: Position,
  settings: TestSettings.Settings
): Effect.Effect<TestResult.Success, TestResult.Failure, any> =>
  Effect.scoped(Effect.flatMap(forkScope, (acquired) =>
    Effect.ensuring(
      withAfters((afters) =>
        Effect.gen(function*() {
          const { run, suites } = at
          // released last, once the `after` of every hook has run
          afters.push(acquired.release)
          const exit = yield* attempt(
            Effect.gen(function*() {
              for (let index = 0; index < suites.length; index++) {
                const hooks = path[index].hooks.filter((hook) => hook._tag === "Each")
                if (hooks.length === 0) continue
                const suite = suites[index]
                const context = suiteContext(run, suite, suites.slice(0, index + 1))
                const within = TestSettings.override(run.settings, overridesOf(path.slice(0, index + 1)))
                const hooked = (effect: Effect.Effect<unknown, unknown, any>) =>
                  Effect.provide(effect, context).pipe(
                    Effect.provideService(TestSettings.CurrentSettings, within),
                    Effect.provideService(TestAnnotation.CurrentRecorder, suite.recorder),
                    Effect.provideService(Scope.Scope, acquired.scope)
                  )
                for (const hook of hooks) {
                  yield* hooked(hook.before)
                  afters.push(hooked(hook.after))
                }
              }
              const ended = yield* Effect.scoped(Effect.gen(function*() {
                // every layer of the run is built into a memo map of its own, which
                // reads what the `shared` layers at and above it built and what the
                // layers of the run above it built, as the body's does
                let memoMap: Layer.MemoMap | undefined
                const next = (shared: Layer.MemoMap) =>
                  memoMap = Layer.forkMemoMapUnsafe(memoMap === undefined ? shared : readBoth(shared, memoMap))
                let context = yield* buildServices(run)
                for (let index = 0; index < suites.length; index++) {
                  context = Context.merge(context, suites[index].shared)
                  const layer = path[index].layer
                  if (layer === undefined) continue
                  context = Context.merge(context, yield* buildLayer(layer, context, next(suites[index].memoMap)))
                }
                const own = next(at.suite.memoMap)
                const built = yield* buildLayer(testCase.config.layer, context, own)
                context = Context.add(Context.merge(context, built), Layer.CurrentMemoMap, own)
                return yield* attempt(Effect.provide(testCase.body, context), Duration.infinity)
              }))
              if (Exit.isFailure(ended)) return yield* Effect.failCause(ended.cause)
            }),
            settings.timeout
          )
          if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause)
          return TestResult.succeeded
        }), settings.timeout),
      acquired.abandon
    ))).pipe(Effect.catchCause((cause) => Effect.fail(TestResult.failed(cause))))

// Whether everything beneath a suite is ignored now (`isIgnoredNow`): then it
// sets nothing up. A test or dynamic suite that undoes the suite's `ignore`
// needs its setup.
const isAllIgnoredNow = (spec: Test.Spec.Any, above: Path): boolean => {
  const path = [...above, spec.config]
  return spec._tag === "Suite"
    ? spec.children.every((child) => isAllIgnoredNow(child, path))
    : isIgnoredNow(path)
}

// Whether a test or dynamic suite is ignored: by the nearest `ignore` above
// it or its own, which an `Effect` decides with the live services and the
// environment variables of the settings in place
const isIgnored = (path: Path, run: RunState): Effect.Effect<boolean, TestResult.Failure> => {
  const ignore = nearest(path, (config) => config.ignore)
  return ignore === undefined || typeof ignore === "boolean"
    ? Effect.succeed(ignore === true)
    : Effect.provide(ignore, run.live).pipe(
      Effect.catchCause((cause) => Effect.fail(TestResult.failed(cause)))
    )
}

// A run of a test that was expected to fail: it passes when it fails, and
// fails when it passes. An ignored test stays ignored.
const expectFailure = (
  effect: Effect.Effect<TestResult.Success, TestResult.Failure, any>
): Effect.Effect<TestResult.Success, TestResult.Failure, any> =>
  Effect.matchEffect(effect, {
    onFailure: () => Effect.succeed(TestResult.succeeded),
    onSuccess: (success) =>
      success._tag === "Ignored"
        ? Effect.succeed(success)
        : Effect.fail(TestResult.failed(Cause.die(new Error("Expected the test to fail, but it passed"))))
  })

// Runs a test as often as its retries and repeats say. Each run starts
// afresh, with a scope, test services and layers of its own, and its hooks, and
// records into a recorder of its own: the test keeps what the run that
// decided its result recorded.
const runAttempts = (
  testCase: Test.Case<any, any>,
  path: Path,
  at: Position,
  runs: Runs
): Effect.Effect<TestResult.Success, TestResult.Failure, any> =>
  Effect.gen(function*() {
    const run = at.run
    const settings = TestSettings.override(run.settings, overridesOf(path))
    const ignored = yield* isIgnored(path, run).pipe(Effect.provideService(TestSettings.CurrentSettings, settings))
    if (ignored) return TestResult.ignored
    const failing = nearest(path, (config) => config.failing) === true
    const retries = Math.max(0, Math.floor(settings.retries))
    const repeats = Math.max(1, Math.floor(settings.repeats))
    let last: TestResult.Success = TestResult.succeeded
    for (let repeat = 0; repeat < repeats; repeat++) {
      runs.repeated = repeat
      for (let retry = 0;; retry++) {
        runs.recorder = TestAnnotation.makeRecorder()
        const once = runOnce(testCase, path, at, settings)
        const exit = yield* Effect.exit((failing ? expectFailure(once) : once).pipe(
          Effect.provideService(TestAnnotation.CurrentRecorder, runs.recorder),
          Effect.provideService(TestSettings.CurrentSettings, settings)
        ))
        if (Exit.isSuccess(exit)) {
          last = exit.value
          break
        }
        if (retry >= retries) return yield* Effect.failCause(exit.cause)
        runs.retried++
      }
      if (last._tag === "Ignored") return last
    }
    return last
  })

// The tree of suites and tests of `spec` at `id`, and whether the run reaches
// each: a test when the selection picks it, a group when it picks a test
// beneath
const discover = (
  spec: Test.Spec.Any,
  id: string,
  labels: ReadonlyArray<string>,
  path: Path,
  selection: Selection | undefined
): TestEvent.Node => {
  switch (spec._tag) {
    case "Suite":
      return discoverGroup(
        spec.children.map((child, index) => [String(index), child] as const),
        id,
        labelsOf(labels, spec.label),
        [...path, spec.config],
        selection
      )
    case "Dynamic": {
      // an ignored dynamic suite makes nothing, which is known now
      const ignored = isIgnoredNow([...path, spec.config])
      return {
        _tag: "Suite",
        id,
        labels: labelsOf(labels, spec.label),
        selected: selection === undefined || mayBeSelected(selection, id),
        ...(ignored ? {} : { dynamic: true }),
        children: []
      }
    }
    case "Case": {
      const testPath = [...path, spec.config]
      const testLabels = [...labels, spec.label]
      return {
        _tag: "Test",
        id,
        labels: testLabels,
        selected: selection === undefined || isTestSelected(selection, id, testLabels, tagsOf(testPath)),
        annotations: annotationsOf(testPath),
        settings: overridesOf(testPath)
      }
    }
  }
}

const discoverGroup = (
  entries: ReadonlyArray<readonly [string, Test.Spec.Any]>,
  id: string,
  labels: ReadonlyArray<string>,
  path: Path,
  selection: Selection | undefined
): TestEvent.SuiteNode => {
  const children = entries.map(([key, child]) => discover(child, childId(id, key), labels, path, selection))
  return {
    _tag: "Suite",
    id,
    labels,
    selected: selection === undefined || children.some((child) => child.selected),
    children
  }
}

// Walks `spec` when it has a selected test.
const walkSelected = (spec: Test.Spec.Any, at: Position): Effect.Effect<void, never, any> =>
  at.run.selection === undefined || hasSelected(spec, at.id, at.labels, at.path, at.run.selection)
    ? walk(spec, at)
    : Effect.void

const walkGroup = (
  entries: ReadonlyArray<readonly [string, Test.Spec.Any]>,
  at: Position,
  around: (walk: (at: Position) => Effect.Effect<void, never, any>) => Effect.Effect<void, never, any> = (walk) =>
    walk(at)
): Effect.Effect<void, never, any> => {
  const { id, labels, path, run } = at
  const recorder = at.suite.recorder
  const selection = run.selection
  const children = selection === undefined
    ? entries
    : entries.filter(([key, child]) => hasSelected(child, childId(id, key), labels, path, selection))
  if (selection !== undefined && children.length === 0) return Effect.void
  return Effect.suspend(() => {
    if (hasBailed(run)) return Effect.void
    return Effect.uninterruptibleMask((restore) =>
      run.emit({ _tag: "SuiteStarted", id, labels }).pipe(
        Effect.andThen(restore(around((at) =>
          Effect.forEach(
            children,
            ([key, child]) => walk(child, { ...at, id: childId(id, key) }),
            { concurrency: at.concurrency, discard: true }
          )
        ))),
        // with what the suite ran itself recorded, which is all in by now
        Effect.ensuring(
          Effect.suspend(() => run.emit({ _tag: "SuiteEnded", id, labels, annotations: recorder.annotations() }))
        )
      )
    )
  })
}

// A dynamic suite that failed with `cause` without what it made running:
// started, failed and ended, with what it recorded
const failDynamic = (
  at: Position,
  cause: Cause.Cause<unknown>,
  annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty
): Effect.Effect<void> => {
  const { id, labels, run } = at
  return Effect.forEach(
    [
      { _tag: "SuiteStarted", id, labels },
      { _tag: "SuiteFailed", id, labels, cause },
      { _tag: "SuiteEnded", id, labels, annotations }
    ] as const,
    run.emit,
    { discard: true }
  )
}

// A dynamic suite is discovered without tests until it has made them
const discoverEmpty = (at: Position): Effect.Effect<void> =>
  at.run.emit({
    _tag: "Discovered",
    root: { _tag: "Suite", id: at.id, labels: at.labels, selected: true, children: [] }
  })

// Makes a dynamic suite's suite and walks it. It is a suite of the one it is
// in: it runs with what that one's `shared` layers provide and its own, a
// logger and a console of its own, and records on itself. Making it is its
// setup, within its timeout, and releasing what that acquired its cleanup,
// within its timeout again, once what it made has run. The suite it made
// takes its place, at its id, and is the same suite: it records on it too.
const makeDynamic = (spec: Test.Dynamic<any, any>, at: Position): Effect.Effect<void, never, any> => {
  const { id, labels, path, run } = at
  // discovered with no children already
  if (isIgnoredNow(path)) return Effect.void
  if (at.setupFailure !== undefined) {
    return Effect.andThen(discoverEmpty(at), failDynamic(at, at.setupFailure))
  }
  const settings = TestSettings.override(run.settings, overridesOf(path))
  return Effect.scoped(Effect.gen(function*() {
    const state = yield* makeSuiteState(at.suite.memoMap)
    const acquired = yield* forkScope
    const made = yield* attempt(
      Effect.gen(function*() {
        if (yield* isIgnored(path, run)) return undefined
        const shared = yield* buildLayer(spec.config.shared, suiteContext(run, state, at.suites), state.memoMap)
        const suite: SuiteState = { ...state, shared }
        const suites = [...at.suites, suite]
        const made = yield* Effect.provide(spec.make, suiteContext(run, suite, suites))
        return { made, suite, suites }
      }).pipe(
        Effect.provideService(TestAnnotation.CurrentRecorder, state.recorder),
        Effect.provideService(TestSettings.CurrentSettings, settings),
        Effect.provideService(Scope.Scope, acquired.scope)
      ),
      settings.timeout,
      "setting up"
    )
    if (Exit.isFailure(made)) {
      yield* acquired.abandon
      return yield* Effect.andThen(discoverEmpty(at), failDynamic(at, made.cause, state.recorder.annotations()))
    }
    // an ignored one made nothing
    if (made.value === undefined) return yield* discoverEmpty(at)
    const { suite, suites } = made.value
    yield* run.emit({ _tag: "Discovered", root: discover(made.value.made, id, labels, path, run.selection) })
    let released: Exit.Exit<void, unknown> | undefined
    const release = Effect.suspend(() =>
      Effect.flatMap(attempt(acquired.release, settings.timeout, "cleaning up"), (exit) => {
        released = exit
        return acquired.abandon
      })
    )
    yield* walkSuite(
      made.value.made,
      { ...at, suite, suites },
      // the same suite, with the `shared` layer and the layers that it has itself
      { ...suite, shared: Context.empty(), memoMap: Layer.forkMemoMapUnsafe(suite.memoMap) },
      // released before the suite ends, which fails when that fails
      Effect.andThen(
        release,
        Effect.suspend(() =>
          released !== undefined && Exit.isFailure(released)
            ? run.emit({ _tag: "SuiteFailed", id, labels, cause: released.cause })
            : Effect.void
        )
      )
    )
    // the suite did not run: nothing beneath was selected, or the run bailed
    if (released === undefined) {
      yield* release
      if (released !== undefined && Exit.isFailure(released)) {
        yield* failDynamic(at, (released as Exit.Failure<void, unknown>).cause, state.recorder.annotations())
      }
    }
  }))
}

// Sets a suite up around what `walk` runs beneath it, once, within its
// timeout: builds its `shared` layer, with what the suite runs with and the
// `shared` layers above, and runs the `before` of its `all` hooks with them.
// When either fails, the tests beneath fail with its cause without running.
// Then cleans it up, within its timeout again: runs the `after` of its hooks
// and releases what the setup acquired. When that fails, the suite fails.
const setUp = (
  config: Test.Config,
  hooks: ReadonlyArray<Test.Hook<any>>,
  at: Position,
  walk: (at: Position) => Effect.Effect<void, never, any>
): Effect.Effect<void, never, any> => {
  const { id, labels, path, run, suite, suites } = at
  const settings = TestSettings.override(run.settings, overridesOf(path))
  return Effect.scoped(
    Effect.gen(function*() {
      const acquired = yield* forkScope
      // released last, once the `after` of every hook has run
      const afters: Array<Effect.Effect<unknown, unknown, any>> = [acquired.release]
      let inner = at
      const before = yield* attempt(
        Effect.gen(function*() {
          const shared = yield* buildLayer(config.shared, suiteContext(run, suite, suites), suite.memoMap)
          const built: SuiteState = { ...suite, shared }
          inner = { ...at, suite: built, suites: [...suites.slice(0, -1), built] }
          if (hooks.length === 0) return
          const context = suiteContext(run, built, inner.suites)
          for (const hook of hooks) {
            yield* Effect.provide(hook.before, context)
            afters.push(Effect.provide(hook.after, context))
          }
        }).pipe(Effect.provideService(Scope.Scope, acquired.scope)),
        settings.timeout,
        "setting up"
      )
      yield* Exit.isFailure(before) ? walk({ ...inner, setupFailure: before.cause }) : walk(inner)
      const after = yield* runAfters(
        afters.map(Effect.provideService(Scope.Scope, acquired.scope)),
        settings.timeout,
        "cleaning up"
      )
      yield* acquired.abandon
      if (Exit.isFailure(after)) yield* run.emit({ _tag: "SuiteFailed", id, labels, cause: after.cause })
    }).pipe(
      Effect.provideService(TestAnnotation.CurrentRecorder, suite.recorder),
      Effect.provideService(TestSettings.CurrentSettings, settings)
    )
  )
}

// Walks a suite that has a selected test, with the state `suite`: sets it up
// around its children when it has a `shared` layer or `all` hooks, and runs
// `after` once they have run, before it ends.
const walkSuite = (
  spec: Test.Suite<any, any>,
  at: Position,
  suite: SuiteState,
  after?: Effect.Effect<void, never, any>
): Effect.Effect<void, never, any> => {
  if (at.run.selection !== undefined && !hasSelected(spec, at.id, at.labels, at.path, at.run.selection)) {
    return Effect.void
  }
  const inner: Position = {
    ...at,
    labels: labelsOf(at.labels, spec.label),
    path: [...at.path, spec.config],
    suites: [...at.suites, suite],
    suite,
    concurrency: spec.config.concurrency ?? at.concurrency
  }
  const hooks = spec.config.hooks.filter((hook) => hook._tag === "All")
  const entries = spec.children.map((child, index) => [String(index), child] as const)
  const setsUp = (hooks.length > 0 || spec.config.shared !== undefined) && at.setupFailure === undefined &&
    !isAllIgnoredNow(spec, at.path)
  return walkGroup(entries, inner, (walk) => {
    const walked = setsUp ? setUp(spec.config, hooks, inner, walk) : walk(inner)
    return after === undefined ? walked : Effect.andThen(walked, after)
  })
}

const walk = (spec: Test.Spec.Any, at: Position): Effect.Effect<void, never, any> => {
  const { id, run } = at
  switch (spec._tag) {
    case "Suite":
      return Effect.flatMap(makeSuiteState(at.suite.memoMap), (suite) => walkSuite(spec, at, suite))
    case "Dynamic":
      return Effect.suspend(() =>
        hasBailed(run) ? Effect.void : makeDynamic(spec, {
          ...at,
          labels: labelsOf(at.labels, spec.label),
          path: [...at.path, spec.config]
        })
      )
    case "Case": {
      const path = [...at.path, spec.config]
      const labels = [...at.labels, spec.label]
      if (run.selection !== undefined && !isTestSelected(run.selection, id, labels, tagsOf(path))) {
        return Effect.void
      }
      const annotations = annotationsOf(path)
      return Effect.suspend(() => {
        if (hasBailed(run)) return Effect.void
        if (at.setupFailure !== undefined) {
          return run.emit({
            _tag: "TestEnded",
            id,
            labels,
            result: TestResult.failed(at.setupFailure),
            duration: Duration.zero,
            annotations
          })
        }
        return Effect.uninterruptibleMask((restore) => {
          const runs: Runs = { recorder: TestAnnotation.makeRecorder(), retried: 0, repeated: 0 }
          let start = BigInt(0)
          return run.emit({ _tag: "TestStarted", id, labels, annotations }).pipe(
            Effect.andThen(Effect.sync(() => {
              start = liveClock.currentTimeNanosUnsafe()
            })),
            Effect.andThen(
              restore(runAttempts(spec, path, at, runs)).pipe(
                // Runs however the test ends, including when the run is interrupted.
                Effect.onExit((exit) =>
                  run.emit({
                    _tag: "TestEnded",
                    id,
                    labels,
                    result: resultOf(exit),
                    duration: Duration.nanos(liveClock.currentTimeNanosUnsafe() - start),
                    annotations: recordedOf(annotations, runs)
                  })
                ),
                Effect.exit
              )
            ),
            Effect.asVoid
          )
        })
      })
    }
  }
}

/**
 * Specs define no tests (`RunOptions.failOnNoTests`).
 *
 * @stability unstable
 * @category errors
 * @since 4.1.8
 */
export class NoTestsError extends Data.TaggedError("NoTestsError")<{}> {
  override get message(): string {
    return "no tests are defined"
  }
}

// Whether `spec` has a test
const definesTests = (spec: Test.Spec.Any): boolean => {
  switch (spec._tag) {
    case "Suite":
      return spec.children.some(definesTests)
    case "Dynamic":
    case "Case":
      return true
  }
}

const walkSpecs = (
  specs: Specs,
  options: (RunOptions & ServicesOptions) | undefined,
  emit: (event: TestEvent.Event) => Effect.Effect<void>
): Effect.Effect<void, never, any> => {
  const entries = rootEntries(specs)
  const children = entries === undefined ? [specs as Test.Spec.Any] : entries.map(([, spec]) => spec)
  if ((options?.failOnNoTests ?? true) && !children.some(definesTests)) {
    return Effect.forEach(
      [
        { _tag: "Discovered", root: { _tag: "Suite", id: "", labels: [], selected: true, children: [] } },
        { _tag: "SuiteStarted", id: "", labels: [] },
        { _tag: "SuiteFailed", id: "", labels: [], cause: Cause.fail(new NoTestsError()) },
        { _tag: "SuiteEnded", id: "", labels: [], annotations: TestAnnotation.empty }
      ] as const,
      (event) => Effect.suspend(() => emit(stamp(event))),
      { discard: true }
    )
  }
  // Specs get a layer memo map of their own, not that of whatever hosts the
  // run, which would hand their `Layer.build`s the host's own instances
  const memoMap = Layer.makeMemoMapUnsafe()
  return Effect.flatMap(Effect.all([TestEnvironment.make, makeSuiteState(memoMap)]), ([configProvider, suite]) => {
    const run: RunState = {
      services: options?.services ?? TestServices.layer,
      live: Context.add(liveServices, ConfigProvider.ConfigProvider, configProvider),
      selection: options?.select,
      bail: options?.bail,
      settings: TestSettings.override(TestSettings.defaults, options?.settings),
      failures: 0,
      emit: (event) =>
        Effect.suspend(() => {
          if (event._tag === "SuiteFailed" || (event._tag === "TestEnded" && event.result._tag === "Failed")) {
            run.failures++
          }
          return emit(stamp(event))
        })
    }
    const at: Position = {
      id: "",
      labels: [],
      path: [],
      suites: [],
      // what holds specs given by name, which form a group without a suite
      suite,
      concurrency: options?.concurrency ?? 1,
      run,
      setupFailure: undefined
    }
    // Specs get their own stack frames, not those of whatever hosts the run,
    // such as an RPC handler, which would annotate every cause they create
    const root = entries === undefined
      ? discover(specs as Test.Spec.Any, "", [], [], run.selection)
      : discoverGroup(entries, "", [], [], run.selection)
    return run.emit({ _tag: "Discovered", root }).pipe(
      Effect.andThen(entries === undefined ? walkSelected(specs as Test.Spec.Any, at) : walkGroup(entries, at)),
      Effect.provideService(References.CurrentStackFrame, undefined),
      Effect.provideService(Layer.CurrentMemoMap, memoMap)
    )
  })
}

/**
 * The outcome of a run of specs: how many tests passed and were ignored, how
 * many tests and suites failed, and every failed test and suite.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface Summary<out A = TestAnnotation.AnnotationMap> {
  readonly passed: number
  readonly failed: number
  readonly ignored: number
  readonly failures: ReadonlyArray<TestEvent.TestEnded<A> | TestEvent.SuiteFailed>
}

/**
 * The summary of a run in which nothing has happened yet.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const emptySummary: Summary<never> = { passed: 0, failed: 0, ignored: 0, failures: [] }

/**
 * Adds an event to a summary. Folding the events of a run, in any order,
 * gives the summary {@link run} returns.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const summarize = <A>(summary: Summary<A>, event: TestEvent.Event<A>): Summary<A> => {
  if (event._tag === "SuiteFailed") {
    return { ...summary, failed: summary.failed + 1, failures: [...summary.failures, event] }
  }
  if (event._tag !== "TestEnded") return summary
  switch (event.result._tag) {
    case "Succeeded":
      return { ...summary, passed: summary.passed + 1 }
    case "Ignored":
      return { ...summary, ignored: summary.ignored + 1 }
    case "Failed":
      return { ...summary, failed: summary.failed + 1, failures: [...summary.failures, event] }
  }
}

/**
 * The summary of a run's events, in any order: {@link summarize} folded over
 * them from {@link emptySummary}.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const summarizeAll = <A>(events: Iterable<TestEvent.Event<A>>): Summary<A> => {
  let summary: Summary<A> = emptySummary
  for (const event of events) summary = summarize(summary, event)
  return summary
}

/**
 * Runs specs and returns their {@link Summary}.
 *
 * **Details**
 *
 * Each run of a test gets its own `Scope`, services and layers, and its
 * `each` hooks around it, which run with what their suite runs with. The
 * `shared` layer of a suite is built and its `all` hooks run once, when the
 * run reaches it. What a suite's layer and hooks log is recorded on the
 * suite (`TestEvent.SuiteEnded`); when its setup fails, every test
 * beneath fails with its cause. `onEvent` sees every event as it happens,
 * starting with `TestEvent.Discovered`, and every start is followed by its end,
 * even when the run is interrupted.
 *
 * **Example** (Running a suite)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestExecutor } from "effect/testing"
 *
 * const spec = Test.suite("math")([
 *   Test.test("adds")(function*() {
 *     if (1 + 1 !== 2) throw new Error("expected 2")
 *   })
 * ])
 *
 * const program = Effect.gen(function*() {
 *   const summary = yield* TestExecutor.run(spec)
 *   summary.passed // => 1
 * })
 * ```
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = <S extends Specs>(
  specs: S,
  options?: RunOptions & ServicesOptions & {
    readonly onEvent?: ((event: TestEvent.Event) => Effect.Effect<void>) | undefined
  }
): Effect.Effect<Summary, never, SpecsServices<S>> =>
  Effect.suspend(() => {
    let summary: Summary = emptySummary
    const onEvent = options?.onEvent
    return Effect.andThen(
      walkSpecs(specs, options, (event) =>
        Effect.suspend(() => {
          summary = summarize(summary, event)
          return onEvent === undefined ? Effect.void : onEvent(event)
        })),
      Effect.sync(() => summary)
    )
  })

/**
 * Runs specs as a stream of their `TestEvent.Event`s.
 *
 * **Details**
 *
 * The specs run as {@link run} runs them. Events wait in a buffer until they
 * are pulled; it is unbounded by default, so a slow consumer never holds tests
 * back. With `bufferSize`, the run pauses between events while the buffer is
 * full. When the stream stops being pulled, the run is interrupted.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const stream = <S extends Specs>(
  specs: S,
  options?: RunOptions & ServicesOptions & {
    readonly bufferSize?: number | undefined
  }
): Stream.Stream<TestEvent.Event, never, SpecsServices<S>> =>
  Stream.callback<TestEvent.Event, never, SpecsServices<S>>(
    (queue) =>
      Effect.andThen(
        walkSpecs(specs, options, (event) => Effect.asVoid(Queue.offer(queue, event))),
        Queue.end(queue)
      ),
    { bufferSize: options?.bufferSize }
  )
