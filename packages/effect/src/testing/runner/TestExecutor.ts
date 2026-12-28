/**
 * Runs specs in one process, as a {@link stream} of events or to their end
 * ({@link run}). A {@link Selection} picks the tests that run. `Test.run`
 * returns what they reported, which `TestReport` reads.
 * Selections, options and events are Schemas, so a host can send them to a
 * worker and back (`TestRpc`).
 *
 * **Example** (Running specs)
 *
 * ```ts
 * import { Effect, Stream } from "effect"
 * import { Test } from "effect/testing"
 * import { TestExecutor } from "effect/testing/runner"
 *
 * const spec = Test.suite("math")([Test.test("adds")(Effect.void)])
 *
 * const program = Stream.runForEach(TestExecutor.stream(spec), (event) => Effect.log(event._tag))
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as ConfigProvider from "../../ConfigProvider.ts"
import * as Console from "../../Console.ts"
import * as Context from "../../Context.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as FiberDiagnostics from "../../FiberDiagnostics.ts"
import * as Layer from "../../Layer.ts"
import * as Logger from "../../Logger.ts"
import * as Metric from "../../Metric.ts"
import { SpanImpl } from "../../observability/internal/otlpSpan.ts"
import type * as OtlpTracer from "../../observability/OtlpTracer.ts"
import * as Option from "../../Option.ts"
import * as Queue from "../../Queue.ts"
import * as Random from "../../Random.ts"
import * as References from "../../References.ts"
import * as Schema from "../../Schema.ts"
import * as Scope from "../../Scope.ts"
import * as Stream from "../../Stream.ts"
import * as Supervisor from "../../Supervisor.ts"
import * as Tracer from "../../Tracer.ts"
import type * as Types from "../../Types.ts"
import * as CheckReplay from "../internal/checkReplay.ts"
import { publicSettings } from "../internal/discovery.ts"
import * as HookValues from "../internal/hookValues.ts"
import * as Ids from "../internal/ids.ts"
import * as Location from "../internal/location.ts"
import * as LogCapture from "../internal/logCapture.ts"
import * as Regression from "../internal/regression.ts"
import * as InternalSnapshot from "../internal/snapshot.ts"
import { isSpec, normalizeCount } from "../internal/spec.ts"
import * as InternalTelemetry from "../internal/telemetry.ts"
import * as TestTelemetry from "../internal/telemetryAnnotations.ts"
import * as TestClock from "../internal/testClock.ts"
import type * as Test from "../Test.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestConsole from "../TestConsole.ts"
import * as TestEnvironment from "../TestEnvironment.ts"
import * as TestFailure from "../TestFailure.ts"
import * as TestLogger from "../TestLogger.ts"
import * as TestProperty from "../TestProperty.ts"
import * as TestRandom from "../TestRandom.ts"
import * as TestSettings from "../TestSettings.ts"
import type * as TestEvent from "./TestEvent.ts"
import * as TestResult from "./TestResult.ts"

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
 * Given by name, the specs form one group, as a suite without a label does:
 * the names take no part in their ids or labels.
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export type Specs = Test.Spec.Any | { readonly [name: string]: Test.Spec.Any }

/**
 * The services {@link Specs} need.
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export type SpecsServices<S> = S extends Test.Spec.Any ? Test.Spec.Services<S> | Test.Spec.SharedServices<S>
  : S extends { readonly [name: string]: infer X } ? Test.Spec.Services<X> | Test.Spec.SharedServices<X>
  : never

/**
 * Which tests to run. A test runs when it matches every field given.
 *
 * **Details**
 *
 * - `ids`: the test, or a suite or dynamic spec above it, has one of these
 *   ids.
 * - `tags`: the test has at least one of these tags.
 * - `excludeTags`: the test has none of these tags.
 * - `name`: the test's labels, joined with spaces, contain this text.
 *
 * Tests that are not selected are left out, with no events, and the
 * `beforeAll` hooks of a suite with nothing selected beneath do not run. The
 * id of a spec is a hash of its labels, so a test keeps its id however it is
 * selected, and when the specs around it change. A dynamic spec is made
 * whatever the selection, as what it makes is not known before.
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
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
 * @since 4.3.0
 */
export interface Selection extends Schema.Schema.Type<typeof Selection> {}

/**
 * The id of a test or suite from its label path, from the outermost suite
 * down (for example `["math", "adds"]`): the same 16-character hex hash the
 * executor assigns when it plans the file.
 *
 * **When to use**
 *
 * Use to select a test or suite by its labels before running the file
 * (`Selection.ids`), or to look up its seed (`RunOptions.seeds`).
 *
 * @stability unstable
 * @category files
 * @since 4.3.0
 */
export const idOf = (labels: ReadonlyArray<string>): string => Ids.idOf(labels)

const isNonEmpty = (array: ReadonlyArray<string> | undefined): array is ReadonlyArray<string> =>
  array !== undefined && array.length > 0

// Whether the selection names this id
const isSelectedId = (selection: Selection | undefined, id: string): boolean =>
  selection?.ids !== undefined && selection.ids.includes(id)

const mergeTags = (above: ReadonlyArray<string>, own: ReadonlyArray<string>): ReadonlyArray<string> =>
  own.length === 0 ? above : Array.from(new Set([...above, ...own]))

const annotationsOf = (tags: ReadonlyArray<string>): TestAnnotation.AnnotationMap =>
  tags.length === 0
    ? TestAnnotation.empty
    : TestAnnotation.add(TestAnnotation.empty, TestAnnotation.tagged, tags)

// Whether the selection picks a test. `within`: a spec above it has a
// selected id.
const isTestSelected = (
  selection: Selection,
  id: string,
  within: boolean,
  labels: ReadonlyArray<string>,
  tags: ReadonlyArray<string>
): boolean => {
  if (isNonEmpty(selection.ids) && !within && !selection.ids.includes(id)) return false
  if (isNonEmpty(selection.tags) && !selection.tags.some((tag) => tags.includes(tag))) return false
  if (isNonEmpty(selection.excludeTags) && selection.excludeTags.some((tag) => tags.includes(tag))) return false
  return selection.name === undefined || labels.join(" ").includes(selection.name)
}

// -----------------------------------------------------------------------------
// Running
// -----------------------------------------------------------------------------

/**
 * How a run handles missing and mismatched snapshots (`TestSnapshot.check`).
 *
 * **Details**
 *
 * - `"none"`: fails on missing or mismatched snapshots without writing to the
 *   store (default).
 * - `"new"`: writes missing snapshots and fails on mismatches.
 * - `"all"`: writes both missing and mismatched snapshots.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const UpdateSnapshots = Schema.Literals(["none", "new", "all"])

/**
 * How a run handles missing and mismatched snapshots.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export type UpdateSnapshots = typeof UpdateSnapshots.Type

/**
 * The identity (`id` and `labels`) of the test currently running, or
 * `undefined` outside a test body (including in hooks, shared layers, and
 * `Test.dynamic` makers).
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const CurrentTest: Context.Reference<
  {
    readonly id: string
    readonly labels: ReadonlyArray<string>
  } | undefined
> = CheckReplay.CurrentTest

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
 *   exports none, fail with a `TestFailure.NoTestsError`. On by default.
 *   Specs whose tests are all left out by `select` do not fail: they define
 *   tests.
 * - `settings`: overrides of the settings every test starts with
 *   (`TestSettings.defaults`), which the overrides of each test, set by
 *   suites and tests above them (their options) override in turn.
 * - `failOnLeaks`: a file that leaves resources open (timers, sockets) or
 *   fibers running when it ends fails: its root suite fails with a
 *   `TestFailure.LeakError`. Off by default, when what it left is only
 *   recorded (`TestAnnotation.leaks`). Workers check it (`TestRpc`): fibers
 *   on every worker, resources on those whose platform says what it has
 *   open (`TestRpc.ActiveResources`). `run` and `stream` in this process do
 *   not.
 * - `trackFibers`: workers observe every fiber a file's specs start
 *   (`FiberDiagnostics`), to report those still alive when it ends. On by
 *   default; `false` turns it off, so no fibers are reported or fail the
 *   file, and its fibers run without that bookkeeping. That includes the
 *   telemetry's: no fibers are recorded when a test or a suite times out
 *   (`TestTelemetry.fibers`), while spans, logs and metrics are captured as
 *   before.
 * - `regressions`: previously saved inputs for this file, checked before fresh generation.
 * - `checkReplay`: an exact property or model replay resolved by the host.
 *   Selects only the given test id and runs one attempt without repeats.
 * - `seeds`: a seed per test id, applied over `settings.seed` for the tests
 *   named, so replaying several tests of one file with different seeds is one
 *   run of the file. A spec's own `seed` option still wins.
 * - `updateSnapshots`: whether the run writes missing or mismatched snapshots
 *   ({@link UpdateSnapshots}). `"none"` by default.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const RunOptions = Schema.Struct({
  concurrency: Schema.optional(Schema.Union([Schema.Number, Schema.Literal("unbounded")])),
  select: Schema.optional(Selection),
  bail: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  failOnNoTests: Schema.optional(Schema.Boolean),
  failOnLeaks: Schema.optional(Schema.Boolean),
  trackFibers: Schema.optional(Schema.Boolean),
  settings: Schema.optional(TestSettings.Overrides),
  checkReplay: Schema.optional(CheckReplay.Target),
  regressions: Schema.optional(Regression.Cases),
  seeds: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  updateSnapshots: Schema.optional(UpdateSnapshots)
})

/**
 * Options for {@link run} and {@link stream}.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export interface RunOptions extends Schema.Schema.Type<typeof RunOptions> {}

/**
 * The services each run of a test gets, built for it alone:
 * `TestServices.layer` by default. What a suite runs itself, its `shared`
 * layer, its hooks and its dynamic specs, gets none of them: it runs with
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
 * @since 4.3.0
 */
export interface ServicesOptions {
  readonly services?: Layer.Layer<never> | undefined
}

/**
 * The file the specs come from, as a path or a `file:` URL, such as
 * `import.meta.url`.
 *
 * **Details**
 *
 * The location of a suite or a test (`TestEvent.Node`) is the first frame of
 * the stack of its declaration in `file`, so a spec that a loop or a helper
 * of another module makes points at where the file makes it. Without `file`,
 * or when the stack does not reach it, it is the first frame outside
 * `effect/testing`. A worker runs each file with its own
 * (`TestRpc.layerHandlers`).
 *
 * `link` is a span of whatever runs the file, such as the span of the file in
 * the trace of a run on its host (`TestEvent.FileEnded`): the root span of
 * each top suite, and of each attempt of a test in no suite, links to it, as
 * the root span of a suite links to that of the suite above it
 * (`TestTelemetry`). A worker gives the span its host sends
 * (`TestRpc.WorkerRpcs`).
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export interface FileOptions {
  /** Reads declaration stacks using the evaluator's source maps for this file. */
  readonly readStack?: ((site: Error) => string | undefined) | undefined
  readonly file?: string | undefined
  readonly link?: Tracer.AnySpan | undefined
}

// An event before it is stamped with when it happened
type Unstamped = TestEvent.Event extends infer E ? E extends unknown ? Omit<E, "timestamp"> : never : never

// Stamps an event with the live clock, whatever clock the tests run with
const stamp = (event: Unstamped): TestEvent.Event =>
  ({ ...event, timestamp: liveClock.currentTimeMillisUnsafe() }) as TestEvent.Event

// The private clock and its scheduler share the lifetime of the attempt.
// An explicit services layer still uses regular layer memoization.
const makeClock = TestClock.makeServiceMap()
const defaultServices = Effect.flatMap(
  makeClock,
  (services) =>
    Effect.flatMap(
      TestLogger.make,
      (logger) =>
        Effect.flatMap(Logger.CurrentLoggers, (currentLoggers) =>
          Effect.flatMap(TestConsole.make, (console) =>
            Effect.flatMap(TestSettings.CurrentSettings, (settings) =>
              Effect.flatMap(TestRandom.make(settings.seed), (random) =>
                Effect.map(TestEnvironment.make, (environment) =>
                  services
                    .set(Logger.CurrentLoggers.key, LogCapture.withTestLogger(currentLoggers, logger))
                    .set(Console.Console.key, console)
                    .set(Random.Random.key, random)
                    .set(ConfigProvider.ConfigProvider.key, environment))))))
    )
)

// The default clock, console and random generator: the live ones, set here
// so that what a suite runs gets them whatever runs the specs, a test included
const liveServices: Context.Context<never> = Context.make(Clock.Clock, liveClock).pipe(
  Context.add(Console.Console, Console.Console.defaultValue()),
  Context.add(Random.Random, Random.Random.defaultValue()),
  Context.add(CurrentTest, undefined),
  Context.add(InternalSnapshot.CurrentSnapshot, undefined)
) as Context.Context<never>

// What is the same wherever the run is in the specs, and how many tests and
// suites have failed so far
interface Run {
  readonly services: Layer.Layer<never> | undefined
  // the live clock, console and random generator, and the environment
  // variables of the settings in place (`env`)
  readonly live: Context.Context<never>
  readonly selection: Selection | undefined
  readonly locate: ReturnType<typeof Location.makeResolver>
  // what the top suites' root spans link to (`FileOptions`)
  readonly link: Tracer.AnySpan | undefined
  readonly settings: TestSettings.Settings
  readonly checkReplay: CheckReplay.Target | undefined
  readonly regressions: ReadonlyArray<Regression.Case> | undefined
  readonly seeds: Readonly<Record<string, number>> | undefined
  readonly bail: number | undefined
  // whether the telemetry tracks the fibers of each attempt and suite, to
  // record those alive when it times out (`trackFibers`)
  readonly trackFibers: boolean
  readonly updateSnapshots: UpdateSnapshots
  readonly snapshotKeys: Map<string, InternalSnapshot.RunOwner>
  readonly failures: Set<string>
  // The root that still needs a declaration after its dynamic makers run.
  checkEmpty: string | undefined
  unsettled: boolean
  // the ids of the specs planned so far, with the paths they hash
  readonly ids: Map<string, string>
  readonly emit: (event: Unstamped) => Effect.Effect<void>
}

// -----------------------------------------------------------------------------
// The plan: the specs, each with what it inherits resolved. Planning runs
// nothing, and a plan holds nothing the executor composed: only values, and
// the Effects and layers the specs were declared with.
// -----------------------------------------------------------------------------

// What a spec inherits from the suites above it
interface Inherited {
  readonly labels: ReadonlyArray<string>
  // the labels of the specs side by side with it so far: those of the nearest
  // suite with a label, as a suite without one adds none
  readonly siblings: Set<string>
  // a suite or dynamic spec above it has a selected id
  readonly within: boolean
  readonly overrides: TestSettings.Overrides
  readonly tags: ReadonlyArray<string>
  readonly failing: boolean
  readonly ignore: boolean | Effect.Effect<boolean, unknown>
  readonly concurrency: Types.Concurrency
}

type Plan = SuitePlan | TestPlan | DynamicPlan

interface SuitePlan {
  readonly _tag: "Suite"
  readonly ownLabel: string | undefined
  readonly node: TestEvent.SuiteNode
  // runs alone among the children of its suite
  readonly sequential: boolean
  // every selected test beneath is ignored, whatever runs
  readonly ignored: boolean
  readonly settings: TestSettings.Settings
  readonly concurrency: Types.Concurrency
  readonly shared: Layer.Layer<any, any, any> | undefined
  readonly layer: Layer.Layer<any, any, any> | undefined
  readonly allHooks: ReadonlyArray<Test.Hook<any>>
  readonly eachHooks: ReadonlyArray<Test.Hook<any>>
  readonly children: ReadonlyArray<Plan>
}

interface TestPlan {
  readonly _tag: "Test"
  readonly node: TestEvent.TestNode
  // runs alone among the children of its suite
  readonly sequential: boolean
  readonly settings: TestSettings.Settings
  readonly failing: boolean
  readonly ignore: boolean | Effect.Effect<boolean, unknown>
  readonly layer: Layer.Layer<any, any, any> | undefined
  readonly body: Effect.Effect<void, unknown, any>
}

interface DynamicPlan {
  readonly _tag: "Dynamic"
  readonly node: TestEvent.DynamicNode
  readonly settings: TestSettings.Settings
  readonly ignore: boolean | Effect.Effect<boolean, unknown>
  readonly make: Effect.Effect<Test.Suite<any, any> | Test.Case<any, any>, unknown, any>
  // what the spec it makes inherits, and the path it takes without a label,
  // as it takes its place
  readonly inherited: Inherited
  readonly path: Ids.Path
}

// What a spec with this label and configuration, and what is beneath it,
// inherits: labels, settings and tags add up, and the nearest `failing`,
// `ignore` and `concurrency` win
const inherit = (above: Inherited, label: string | undefined, config: Test.Config | undefined): Inherited => ({
  labels: label === undefined ? above.labels : [...above.labels, label],
  siblings: label === undefined ? above.siblings : new Set(),
  within: above.within,
  overrides: TestSettings.override(above.overrides, config?.settings),
  tags: config === undefined ? above.tags : mergeTags(above.tags, config.tags),
  failing: config?.failing ?? above.failing,
  ignore: config?.ignore ?? above.ignore,
  concurrency: config?.concurrency ?? above.concurrency
})

// A maker defers the empty-file decision until it has produced its subtree.
const hasDynamic = (plan: Plan): boolean =>
  plan._tag === "Dynamic" || (plan._tag === "Suite" && plan.children.some(hasDynamic))

// The id of a spec with this label among its siblings, and this path, which
// is its labels when it has a label. Two specs side by side with the same
// label, or two ids alike, are an `InvalidSpecError`.
const resolveId = (run: Run, above: Inherited, label: string | undefined, path: Ids.Path): string => {
  if (label !== undefined) {
    if (above.siblings.has(label)) {
      throw new TestFailure.InvalidSpecError({
        rule: "DuplicateLabel",
        message: `two specs side by side are labelled ${JSON.stringify(label)}${
          above.labels.length === 0 ? "" : ` in ${above.labels.join(" › ")}`
        }, but the labels of the specs of a suite must differ, as they identify its tests`
      })
    }
    above.siblings.add(label)
  }
  const key = JSON.stringify(path)
  const id = Ids.idFromKey(key)
  const other = run.ids.get(id)
  if (other !== undefined && other !== key) {
    throw new TestFailure.InvalidSpecError({
      rule: "IdCollision",
      message: `the specs ${other} and ${key} have the same id ${id}; relabel one of them`
    })
  }
  run.ids.set(id, key)
  return id
}

const labelOf = (spec: Test.Spec.Any): string | undefined => spec._tag === "Dynamic" ? undefined : spec.label

// Where a spec was declared, from the stack captured then, as a field of its
// node, when that is known
const locationOf = (run: Run, site: Error | undefined): { readonly location?: TestFailure.Location } => {
  const location = site === undefined ? undefined : run.locate(site)
  return location === undefined ? {} : { location }
}

// `path` is the path of the spec when it has no label: that of its parent and
// its position among the children of the parent without a label
const planSuite = (
  specs: ReadonlyArray<Test.Spec.Any>,
  config: Test.Config | undefined,
  label: string | undefined,
  site: Error | undefined,
  above: Inherited,
  path: Ids.Path,
  run: Run
): SuitePlan => {
  const own = inherit(above, label, config)
  const ownPath = label === undefined ? path : own.labels
  const id = resolveId(run, above, label, ownPath)
  const inner = { ...own, within: own.within || isSelectedId(run.selection, id) }
  let unlabelled = 0
  const children = specs.map((child) =>
    planSpec(child, inner, labelOf(child) === undefined ? [...ownPath, unlabelled++] : ownPath, run)
  )
  const hooks = config?.hooks ?? []
  return {
    _tag: "Suite",
    ownLabel: label,
    sequential: config?.sequential ?? false,
    node: {
      _tag: "Suite",
      id,
      labels: own.labels,
      selected: run.selection === undefined || children.some((child) => child.node.selected),
      children: children.map((child) => child.node),
      ...locationOf(run, site)
    },
    // only the selected tests count: setting up for tests that do not run is
    // wasted
    ignored: children.every((child) =>
      !child.node.selected || (child._tag === "Suite" ? child.ignored : child.ignore === true)
    ),
    settings: TestSettings.override(run.settings, own.overrides),
    concurrency: own.concurrency,
    shared: config?.shared,
    layer: config?.layer,
    allHooks: hooks.filter((hook) => hook._tag === "All"),
    eachHooks: hooks.filter((hook) => hook._tag === "Each"),
    children
  }
}

const planSpec = (spec: Test.Spec.Any, above: Inherited, path: Ids.Path, run: Run): Plan => {
  switch (spec._tag) {
    case "Suite":
      return planSuite(spec.children, spec.config, spec.label, Location.siteOf(spec), above, path, run)
    case "Case": {
      run.checkEmpty = undefined
      const own = inherit(above, spec.label, spec.config)
      const id = resolveId(run, above, spec.label, own.labels)
      const seed = run.seeds !== undefined && Object.hasOwn(run.seeds, id) ? run.seeds[id] : undefined
      const base = seed === undefined ? run.settings : { ...run.settings, seed }
      return {
        _tag: "Test",
        sequential: spec.config.sequential,
        node: {
          _tag: "Test",
          id,
          labels: own.labels,
          selected: run.checkReplay !== undefined ? run.checkReplay.id === id : run.selection === undefined ||
            isTestSelected(run.selection, id, own.within, own.labels, own.tags),
          annotations: annotationsOf(own.tags),
          settings: publicSettings(own.overrides),
          ...locationOf(run, Location.siteOf(spec))
        },
        settings: run.checkReplay === undefined ? TestSettings.override(base, own.overrides) : {
          ...TestSettings.override(base, own.overrides),
          retries: 0,
          repeats: 1,
          ...(run.checkReplay.seed === undefined ? {} : { seed: run.checkReplay.seed })
        },
        failing: run.checkReplay === undefined && own.failing,
        ignore: own.ignore,
        layer: spec.config.layer,
        body: spec.body
      }
    }
    case "Dynamic": {
      const id = resolveId(run, above, undefined, path)
      return {
        _tag: "Dynamic",
        // made whatever the selection, as what it makes is not known yet
        node: {
          _tag: "Dynamic",
          id,
          labels: above.labels,
          selected: true,
          ...locationOf(run, Location.siteOf(spec))
        },
        settings: TestSettings.override(run.settings, above.overrides),
        ignore: above.ignore,
        make: spec.make,
        inherited: { ...above, within: above.within || isSelectedId(run.selection, id) },
        path
      }
    }
  }
}

// -----------------------------------------------------------------------------
// Primitives: timeouts, and work with a release
// -----------------------------------------------------------------------------

// A phase owns its detached fiber and its nested work. Both a deadline and
// caller cancellation interrupt the phase and allow this much live time for
// cleanup. A deadline also reports whether the phase is safe to retry.
const interruptionGrace = Duration.millis(50)

const cleanupCause = <E>(exit: Exit.Exit<unknown, E>): Cause.Cause<E> =>
  Exit.isSuccess(exit)
    ? Cause.empty
    : Cause.fromReasons(exit.cause.reasons.filter((reason) => !Cause.isInterruptReason(reason)))

// The phase is already running. Observe its exit directly instead of
// forking two more fibers to race a join against a live clock sleep.
const joinWithDeadline = <A, E>(
  fiber: Fiber.Fiber<A, E>,
  duration: Duration.Duration
): Effect.Effect<Option.Option<A>, E> => {
  const millis = Duration.toMillis(duration)
  // Preserve the live clock's yield for zero and chunking for long sleeps.
  if (millis <= 0 || millis > 2 ** 31 - 1) {
    return Effect.raceFirst(
      Effect.asSome(Fiber.join(fiber)),
      Effect.as(liveClock.sleep(duration), Option.none())
    )
  }
  return Effect.callback<Option.Option<A>, E>((resume) => {
    // Use live time even when the body installs TestClock. The observer
    // can run immediately if the fiber finished before registration.
    const timer = setTimeout(() => {
      remove()
      resume(Effect.succeed(Option.none()))
    }, millis)
    const remove = fiber.addObserver((exit) => {
      clearTimeout(timer)
      resume(Exit.map(exit, Option.some))
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      remove()
    })
  }, { blockedOn: fiber })
}

// Join nested fibers until they stop and keep any failures raised while
// interrupting them. The owning phase bounds the wait for the entire tree.
const joinNested = <A, E, R = never>(
  fiber: Fiber.Fiber<A, E>,
  wait: Effect.Effect<A, E, R> = Fiber.join(fiber) as Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.onExit(wait, (exit) => {
    if (Exit.isSuccess(exit) || !Cause.hasInterrupts(exit.cause)) return Effect.void
    fiber.interruptUnsafe()
    return Effect.flatMap(Fiber.await(fiber), (exit) => {
      const cleanup = cleanupCause(exit)
      return cleanup.reasons.length === 0 ? Effect.void : Effect.failCause(cleanup)
    })
  })

// Install the tracker only for the fork. The caller waiting on a deadline
// must stay outside the attempt's diagnostics.
const trackFork = <A, R>(
  fork: Effect.Effect<A, never, R>,
  diagnostics: FiberDiagnostics.FiberDiagnostics | undefined
): Effect.Effect<A, never, R> =>
  diagnostics === undefined ? fork : Effect.updateService(
    fork,
    Supervisor.Supervisor,
    (current) => current === undefined ? diagnostics : Supervisor.combine(current, diagnostics)
  )

// Effect.withSupervisor interrupts its child and discards the child's exit.
// A failed cleanup must be observable with or without diagnostics.
const supervise = <A, E, R>(effect: Effect.Effect<A, E, R>, diagnostics: FiberDiagnostics.FiberDiagnostics) =>
  Effect.flatMap(
    trackFork(Effect.forkChild(effect, { startImmediately: true, uninterruptible: "inherit" }), diagnostics),
    (child) => joinNested(child)
  )

const withTimeout = <A>(
  run: Run,
  effect: Effect.Effect<A, unknown, any>,
  timeout: Duration.Duration,
  phase: TestFailure.TimeoutPhase,
  onTimeout?: () => void,
  owner: "phase" | "nested" = "phase",
  diagnostics?: FiberDiagnostics.FiberDiagnostics
): Effect.Effect<A, unknown, any> => {
  // Nested infinite timeouts still need a detached fiber. It is the boundary
  // used for cancellation, fiber diagnostics and scope cleanup. They do not
  // need the deadline timer or timeout bookkeeping used by phases and finite
  // nested timeouts, so keep the smaller join-only path here.
  if (owner === "nested" && !Duration.isFinite(timeout)) {
    return Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(
        trackFork(Effect.forkDetach(restore(effect), { startImmediately: true }), diagnostics),
        (fiber) => {
          const completed = fiber.pollUnsafe()
          if (completed !== undefined && Exit.isSuccess(completed)) return restore(completed)
          return joinNested(fiber, restore(Fiber.join(fiber)))
        }
      )
    )
  }
  return Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(trackFork(Effect.forkDetach(restore(effect), { startImmediately: true }), diagnostics), (fiber) => {
      // A synchronously completed phase has no work left to interrupt.
      // Restore the caller's interruptibility even on this path.
      const completed = fiber.pollUnsafe()
      if (completed !== undefined && Exit.isSuccess(completed)) return restore(completed)
      const stop = Effect.suspend(() => {
        fiber.interruptUnsafe()
        return Effect.timeoutOption(Fiber.await(fiber), interruptionGrace).pipe(
          Effect.provideService(Clock.Clock, liveClock)
        )
      })
      const waited = !Duration.isFinite(timeout)
        ? Fiber.join(fiber)
        : Effect.flatMap(
          joinWithDeadline(fiber, timeout),
          (option): Effect.Effect<A, unknown, any> => {
            if (Option.isSome(option)) return Effect.succeed(option.value)
            onTimeout?.()
            return Effect.gen(function*() {
              // Waiting on the exit does not own the fiber. A stuck finalizer
              // must neither hold the scheduler nor overlap another attempt.
              const stopped = yield* stop
              const unsettled = Option.isNone(stopped)
              if (unsettled) run.unsettled = true
              const failure = Cause.fail(
                new TestFailure.TimeoutError({
                  timeout,
                  phase,
                  ...(unsettled ? { unsettled: true } : {})
                })
              )
              if (Option.isSome(stopped) && Exit.isFailure(stopped.value)) {
                return yield* Effect.failCause(Cause.combine(failure, cleanupCause(stopped.value)))
              }
              return yield* Effect.failCause(failure)
            })
          }
        )
      return owner === "phase"
        ? Effect.onInterrupt(restore(waited), () =>
          Effect.flatMap(stop, (stopped) => {
            if (Option.isNone(stopped)) return Effect.void
            const cleanup = cleanupCause(stopped.value)
            return cleanup.reasons.length === 0 ? Effect.void : Effect.failCause(cleanup)
          }))
        : joinNested(fiber, restore(waited))
    })
  )
}

const causeOf = (exit: Exit.Exit<unknown, unknown>): Cause.Cause<unknown> =>
  Exit.isFailure(exit) ? exit.cause : Cause.empty

// A part of a hook, bounded by the hook's own timeout when it has one, which
// calls `onTimeout` when it fires, as the timeout around the hook would
const hookPart = (
  run: Run,
  effect: Effect.Effect<unknown, unknown, any>,
  timeout: Duration.Duration | undefined,
  phase: TestFailure.TimeoutPhase,
  onTimeout?: () => void
): Effect.Effect<unknown, unknown, any> =>
  timeout === undefined || effect === HookValues.missingPart
    ? effect
    : withTimeout(run, effect, timeout, phase, onTimeout, "nested")

// The one shape everything with a release has: a run of a test with its
// `each` hooks, a suite's setup and cleanup, and a dynamic spec.
//
// Runs `acquire` in a scope of its own, for at most `timeout`, then `use`
// with how that ended. Then, however they ended, interrupted included, runs
// what `acquire` pushed onto `afters`, in the reverse order, each however the
// others ended, and closes the scope, for at most `timeout` together again.
// Each phase also gets the explicit timeouts of the hook parts it runs.
// If interruption does not finish cleanup within the grace period, the
// phase reports unsettled work. Returns how acquiring and releasing ended.
const bracket = <A>(run: Run, options: {
  readonly timeout: Duration.Duration
  readonly hooks?: ReadonlyArray<Test.Hook<any>> | undefined
  readonly phases: readonly [acquire: TestFailure.TimeoutPhase, release: TestFailure.TimeoutPhase]
  readonly acquire: (afters: Array<Effect.Effect<unknown, unknown, any>>) => Effect.Effect<A, unknown, any>
  readonly use?: ((acquired: Exit.Exit<A, unknown>) => Effect.Effect<void, never, any>) | undefined
  readonly onAcquireTimeout?: (() => void) | undefined
  readonly onReleaseTimeout?: (() => void) | undefined
  readonly wrapRelease?: ((release: Effect.Effect<void, unknown, any>) => Effect.Effect<void, unknown, any>) | undefined
}): Effect.Effect<
  { readonly acquired: Exit.Exit<A, unknown>; readonly released: Exit.Exit<void, unknown> },
  never,
  any
> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      let acquireTimeout = options.timeout
      let releaseTimeout = options.timeout
      for (const hook of options.hooks ?? []) {
        if (hook.timeout === undefined) continue
        if (hook.before !== HookValues.missingPart) acquireTimeout = Duration.sum(acquireTimeout, hook.timeout)
        if (hook.after !== HookValues.missingPart) releaseTimeout = Duration.sum(releaseTimeout, hook.timeout)
      }
      const inScope = Scope.provide(scope)
      const afters: Array<Effect.Effect<unknown, unknown, any>> = []
      const acquired = yield* Effect.exit(
        restore(
          withTimeout(
            run,
            inScope(options.acquire(afters)),
            acquireTimeout,
            options.phases[0],
            options.onAcquireTimeout
          )
        )
      )
      const used = options.use === undefined ? Exit.void : yield* Effect.exit(restore(options.use(acquired)))
      const runAfters = Effect.gen(function*() {
        let cause: Cause.Cause<unknown> = Cause.empty
        for (const after of afters.reverse()) {
          cause = Cause.combine(cause, causeOf(yield* Effect.exit(inScope(after))))
        }
        if (cause.reasons.length > 0) return yield* Effect.failCause(cause)
      })
      // Scope closure belongs to the same phase even when a hook times out.
      // Detaching it would let a retry race the previous attempt's finalizers.
      const releaseBody = Effect.interruptible(Effect.ensuring(runAfters, Scope.close(scope, Exit.void)))
      const released = yield* Effect.exit(
        withTimeout(
          run,
          options.wrapRelease === undefined ? releaseBody : options.wrapRelease(releaseBody),
          releaseTimeout,
          options.phases[1],
          options.onReleaseTimeout
        )
      )
      // A pending caller interrupt would replace the returned exits when the
      // mask is restored. Recheck after cleanup, including when there was no
      // use phase. An interrupted child alone is an ordinary test result.
      if (Exit.isFailure(used) || Exit.isFailure(acquired) || Exit.isFailure(released)) {
        const completed = Exit.isFailure(used) ? used : yield* Effect.exit(restore(Effect.void))
        if (Exit.isFailure(completed)) {
          const cleanup = Cause.combine(cleanupCause(acquired), cleanupCause(released))
          // No result can be delivered to the interrupted caller. Preserve
          // each error as a defect alongside the interruption.
          const defects = Cause.fromReasons<never>(cleanup.reasons.map((reason) =>
            Cause.isFailReason(reason)
              ? Cause.makeDieReason(reason.error).annotate(Cause.reasonAnnotations(reason))
              : reason
          ))
          return yield* Effect.failCause(Cause.combine(completed.cause, defects))
        }
      }
      return { acquired, released }
    })
  )

// -----------------------------------------------------------------------------
// Running: one function per kind of spec, each read from top to bottom
// -----------------------------------------------------------------------------

// Telemetry capture state for one suite
interface SuiteTelemetry {
  readonly policy: "on" | "always"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly startTime: bigint
  readonly rootSpan: SpanImpl
  readonly setup: InternalTelemetry.SpanCapture
  readonly cleanup: InternalTelemetry.SpanCapture
  readonly dynamic: InternalTelemetry.SpanCapture
  readonly hooksBuffer: InternalTelemetry.RingBuffer<OtlpTracer.OtlpSpan>
  readonly logs: InternalTelemetry.LogCapture
  activeTracer: Tracer.Tracer
  setupSpan: Tracer.Span | undefined
  cleanupSpan: Tracer.Span | undefined
  readonly phaseTracer: Tracer.Tracer
  hasFailure: boolean
  failedCause: Cause.Cause<unknown> | undefined
  timedOut: boolean
  // sees the fibers of the suite's own work: its setup, cleanup and dynamic
  // makers, unless the run tracks no fibers
  readonly diagnostics: FiberDiagnostics.FiberDiagnostics | undefined
  // the fibers alive when the suite's own work first timed out
  fibers: InternalTelemetry.FiberSnapshot | undefined
}

const makeSuiteTelemetry = (
  policy: "on" | "always",
  id: string,
  labels: ReadonlyArray<string>,
  ownLabel: string | undefined,
  parentRootSpan: Tracer.AnySpan | undefined,
  trackFibers: boolean
): SuiteTelemetry => {
  const startTime = liveClock.currentTimeNanosUnsafe()
  const rootSpan = new SpanImpl({
    name: ownLabel ?? "suite",
    parent: Option.none(),
    annotations: Context.empty(),
    links: parentRootSpan === undefined ? [] : [{ span: parentRootSpan, attributes: {} }],
    startTime,
    kind: "internal",
    sampled: true
  })
  const setup = InternalTelemetry.makeSpanCapture()
  const cleanup = InternalTelemetry.makeSpanCapture()
  const dynamic = InternalTelemetry.makeSpanCapture()
  const hooksBuffer = InternalTelemetry.makeRingBuffer<OtlpTracer.OtlpSpan>(InternalTelemetry.MAX_SPANS)
  const logs = InternalTelemetry.makeLogCapture()
  const state: SuiteTelemetry = {
    policy,
    id,
    labels,
    startTime,
    rootSpan,
    setup,
    cleanup,
    dynamic,
    hooksBuffer,
    logs,
    activeTracer: setup.tracer,
    setupSpan: undefined,
    cleanupSpan: undefined,
    phaseTracer: Tracer.make({
      span(options) {
        // A `shared` layer's release finalizer captures its build context (whose
        // ParentSpan was `setupSpan`). During cleanup, re-parent those release
        // spans under `cleanupSpan`.
        if (
          state.cleanupSpan !== undefined &&
          state.setupSpan !== undefined &&
          Option.isSome(options.parent) &&
          options.parent.value.spanId === state.setupSpan.spanId
        ) {
          return state.activeTracer.span({ ...options, parent: Option.some(state.cleanupSpan) })
        }
        return state.activeTracer.span(options)
      }
    }),
    hasFailure: false,
    failedCause: undefined,
    timedOut: false,
    diagnostics: trackFibers ? FiberDiagnostics.makeUnsafe({ trackDefects: false }) : undefined,
    fibers: undefined
  }
  return state
}

// Runs the suite's own work where its fiber tracker sees it
const superviseSuite = <A, E, R>(
  suiteTelemetry: SuiteTelemetry | undefined,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  suiteTelemetry?.diagnostics === undefined ? effect : supervise(effect, suiteTelemetry.diagnostics)

// Records the fibers alive when the suite's own work first timed out, once
// its open spans are ended
const snapshotSuiteFibers = (suiteTelemetry: SuiteTelemetry): void => {
  if (suiteTelemetry.diagnostics === undefined) return
  suiteTelemetry.fibers ??= InternalTelemetry.snapshotFibers(
    suiteTelemetry.diagnostics,
    InternalTelemetry.spanIdsOf(
      [
        suiteTelemetry.setup.buffer,
        suiteTelemetry.cleanup.buffer,
        suiteTelemetry.dynamic.buffer,
        suiteTelemetry.hooksBuffer
      ],
      [suiteTelemetry.rootSpan]
    )
  )
}

// Per-attempt hook capture for one declaring suite
interface AttemptHookCapture {
  readonly suiteTelemetry: SuiteTelemetry
  readonly spans: InternalTelemetry.SpanCapture
  readonly logs: InternalTelemetry.LogCapture
}

// Telemetry capture state for one attempt of a test
interface AttemptTelemetry {
  readonly policy: "on" | "always"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly attemptIndex: number
  readonly startTime: bigint
  readonly buffer: InternalTelemetry.RingBuffer<OtlpTracer.OtlpSpan>
  readonly childCapture: InternalTelemetry.LazySpanCapture
  readonly rootSpan: SpanImpl
  readonly logCapture: InternalTelemetry.LogCapture
  readonly hookCaptures: Array<AttemptHookCapture>
  // sees the fibers of the attempt: its hooks, layers and body, unless the
  // run tracks no fibers
  readonly diagnostics: FiberDiagnostics.FiberDiagnostics | undefined
  // the fibers alive when the attempt first timed out
  fibers: InternalTelemetry.FiberSnapshot | undefined
  timedOut: boolean
  finalized: boolean
}

const makeAttemptTelemetry = (
  policy: "on" | "always",
  plan: TestPlan,
  attemptIndex: number,
  startTime: bigint,
  suiteRootSpan: Tracer.AnySpan | undefined,
  trackFibers: boolean
): AttemptTelemetry => {
  const childCapture = InternalTelemetry.makeLazySpanCapture()
  const rootSpan = new SpanImpl({
    name: plan.node.labels[plan.node.labels.length - 1],
    parent: Option.none(),
    annotations: Context.empty(),
    links: suiteRootSpan === undefined ? [] : [{ span: suiteRootSpan, attributes: {} }],
    startTime,
    kind: "internal",
    sampled: true
  })
  if (plan.node.location !== undefined) {
    rootSpan.attribute("code.file.path", plan.node.location.file)
    rootSpan.attribute("code.line.number", plan.node.location.line)
  }
  return {
    policy,
    id: plan.node.id,
    labels: plan.node.labels,
    attemptIndex,
    startTime,
    buffer: childCapture.buffer,
    childCapture,
    rootSpan,
    logCapture: InternalTelemetry.makeLogCapture(),
    hookCaptures: [],
    diagnostics: trackFibers ? FiberDiagnostics.makeUnsafe({ trackDefects: false }) : undefined,
    fibers: undefined,
    timedOut: false,
    finalized: false
  }
}

// `each` hooks grouped by the suite that declared them
interface SuiteEachHooks {
  readonly suiteTelemetry: SuiteTelemetry | undefined
  readonly context: Context.Context<never>
  // what the `shared` layers at and above the declaring suite built, over
  // the runner's tracer of the hooks
  readonly shared: Context.Context<never>
  // what the `all` hooks at and above the declaring suite returned, which
  // `context` holds
  readonly values: HookValues.HookValues
  readonly hooks: ReadonlyArray<Test.Hook<any>>
}

// What a suite gives what runs beneath it, once it is set up
interface Suite {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  // why the tests beneath fail without running: the suite or one above it
  // failed to set up
  readonly failure: Cause.Cause<unknown> | undefined
  // the suite's memo map, which its `shared` layer was built in
  readonly memoMap: Layer.MemoMap
  // what the `shared` layers at and above the suite built
  readonly shared: Context.Context<never>
  // what the suite runs itself, its hooks and dynamic makers, runs with: the
  // live services, its settings, logger, console, recorder and memo map, and
  // `shared`, and `values`
  readonly context: Context.Context<never>
  // what the `all` hooks at and above the suite returned, by hook
  readonly values: HookValues.HookValues
  // the `each` hooks at and above the suite, the outermost first, grouped by
  // declaring suite
  readonly eachHooks: ReadonlyArray<SuiteEachHooks>
  // what a run of a test beneath is provided with, the outermost first
  readonly levels: ReadonlyArray<Level>
  // telemetry capture for this suite, or undefined when off / synthetic root
  readonly telemetry: SuiteTelemetry | undefined
  // marks this suite and its ancestors as having a failure beneath
  readonly markFailed: () => void
}

// What a suite adds to a run of a test: what its `shared` layer built, with
// the memo map it was built in, or its `layer`, built for the run
type Level =
  | { readonly shared: Context.Context<never>; readonly memoMap: Layer.MemoMap }
  | { readonly layer: Layer.Layer<any, any, any> }

// What a suite runs itself with, before what the `shared` layers built: the
// live services, a logger and a console of its own, and its settings, memo
// map and recorder
const makeSuiteContext = (
  run: Run,
  settings: TestSettings.Settings,
  memoMap: Layer.MemoMap,
  recorder: TestAnnotation.Recorder,
  suiteLogger: Logger.Logger<unknown, void>,
  metricRegistry: Metric.MetricRegistry,
  suiteTelemetry: SuiteTelemetry | undefined
): Effect.Effect<Context.Context<never>> =>
  Effect.map(TestConsole.make, (console) => {
    let ctx = run.live.pipe(
      // next to the live loggers, which keep logging
      Context.add(
        Logger.CurrentLoggers,
        new Set([...Context.getReferenceUnsafe(run.live, Logger.CurrentLoggers), suiteLogger])
      ),
      Context.add(Console.Console, console),
      Context.add(Layer.CurrentMemoMap, memoMap),
      Context.add(TestSettings.CurrentSettings, settings),
      Context.add(TestAnnotation.CurrentRecorder, recorder),
      Context.add(Metric.MetricRegistry, metricRegistry)
    ) as Context.Context<never>
    if (suiteTelemetry !== undefined) {
      ctx = ctx.pipe(
        Context.add(Tracer.Tracer, suiteTelemetry.phaseTracer),
        Context.add(LogCapture.CurrentLogCapture, suiteTelemetry.logs.logger)
      ) as Context.Context<never>
    }
    return ctx
  })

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

// Provides a run of a test with a level: a `layer` as `Effect.provide` does,
// built beneath the attempt's root span when it is built with the runner's
// tracer, and a `shared` layer as it was built, with a memo map that also
// reads the suite's, so that the layers beneath reuse what it built
const provideLevel = <A, E>(
  inner: Effect.Effect<A, E, any>,
  level: Level,
  attemptTelemetry: AttemptTelemetry | undefined
): Effect.Effect<A, unknown, any> =>
  "layer" in level
    ? Effect.withFiber((fiber) =>
      Effect.provide(
        inner,
        attemptTelemetry !== undefined && fiber.cache.tracer === attemptTelemetry.childCapture.tracer
          ? Layer.provide(level.layer, Layer.parentSpan(attemptTelemetry.rootSpan))
          : level.layer
      )
    )
    : Effect.flatMap(Effect.service(Layer.CurrentMemoMap), (memoMap) =>
      Effect.provide(
        inner,
        Context.add(level.shared, Layer.CurrentMemoMap, Layer.forkMemoMapUnsafe(readBoth(level.memoMap, memoMap)))
      ))

// `effect` reading `values` as what the hooks that have run returned, unless
// none has. Provided innermost to what a hook runs, and around the levels of
// a run, whose contexts never hold them, so nothing shadows them.
const withHookValues = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  values: HookValues.HookValues
): Effect.Effect<A, E, R> =>
  values.size === 0 ? effect : Effect.provideService(effect, HookValues.CurrentHookValues, values)

// `values` and then `more`, as they are now: `values` itself when there is
// no more
const withMore = (
  values: HookValues.HookValues,
  more: HookValues.HookValues
): HookValues.HookValues => {
  if (more.size === 0) return values
  const merged = new Map(values)
  for (const [hook, value] of more) merged.set(hook, value)
  return merged
}

// Creates and runs a span without pushing an Effect stack frame onto
// `References.CurrentStackFrame`, so runner spans never appear in `Cause.pretty`
// or leak into `Services` stack-frame isolation checks.
const withRunnerSpan = <A, E, R>(
  name: string,
  options: Tracer.SpanOptionsNoTrace | undefined,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, Exclude<R, Tracer.ParentSpan>> =>
  Effect.useSpan(name, options ?? {}, (span) => Effect.provideService(effect, Tracer.ParentSpan, span))

// Runs `effect` beneath the runner's `span` when it runs with the runner's
// `tracer`. A tracer of the user's, which a `shared` layer provides, gets no
// span of the runner as a parent.
const underRunnerSpan = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  tracer: Tracer.Tracer,
  span: () => Tracer.Span | undefined
): Effect.Effect<A, E, R> =>
  Effect.withFiber((fiber) => {
    const parent = span()
    return parent !== undefined && fiber.cache.tracer === tracer
      ? Effect.provideService(effect, Tracer.ParentSpan, parent)
      : effect
  })

// Cause.combine merges equal reasons. Mark body reasons before releasing
// resources so even a finalizer that raises the very same defect is distinct.
// The actual error and the failed exit remain visible to every finalizer.
const BodyFailure = Context.Reference<symbol | undefined>("effect/testing/TestExecutor/BodyFailure", {
  defaultValue: () => undefined
})

// One run of a test: its `each` hooks, fresh test services, the levels above
// it, its own `layer` and its body share `timeout`; the `after` of its hooks
// and the release of what they acquired get as long again
interface AttemptState {
  body: "pending" | "running" | "finished"
  expected?: symbol | undefined
  bodyTimeout?: boolean | undefined
}

const attemptResult = (state: AttemptState, exit: Exit.Exit<void, unknown>, failing: boolean): TestResult.Result => {
  if (Exit.isSuccess(exit)) {
    return failing
      ? TestResult.failed(Cause.fail(new TestFailure.UnexpectedPassError()))
      : TestResult.succeeded
  }
  if (failing) {
    // Only the body's own failure is expected. A release or hook failure
    // alongside it must retain the entire cause.
    const reasons = exit.cause.reasons
    if (
      state.expected !== undefined && reasons.length > 0 &&
      reasons.every((reason) => Context.get(Cause.reasonAnnotations(reason), BodyFailure) === state.expected)
    ) return TestResult.succeeded
    const first = reasons[0]
    if (
      state.bodyTimeout && reasons.length === 1 && Cause.isFailReason(first) &&
      first.error instanceof TestFailure.TimeoutError && !first.error.unsettled
    ) return TestResult.succeeded
  }
  return TestResult.failed(exit.cause)
}

const runOnce = (
  state: AttemptState,
  run: Run,
  plan: TestPlan,
  suite: Suite,
  metricRegistry: Metric.MetricRegistry,
  attemptTelemetry: AttemptTelemetry | undefined,
  hookCaptures: Array<AttemptHookCapture>,
  snapshot: InternalSnapshot.SnapshotContext
): Effect.Effect<void, unknown, any> => {
  const testCaseName = plan.node.labels.join(" › ")
  // on a fiber and in a scope of its own, so that the fibers it forked and
  // its finalizers end before its layers are released
  const observed = plan.failing ?
    Effect.suspend(() => {
      state.body = "running"
      return Effect.matchCauseEffect(plan.body, {
        onSuccess: () => {
          state.body = "finished"
          return Effect.void
        },
        onFailure: (cause) => {
          state.body = "finished"
          // Only a genuine violation can satisfy an expected check failure.
          if (
            Cause.hasInterrupts(cause) ||
            cause.reasons.some((reason) =>
              reason._tag === "Fail" && reason.error instanceof TestProperty.CheckError && !reason.error.isViolation
            )
          ) return Effect.failCause(cause)
          state.expected = Symbol()
          return Effect.failCause(Cause.annotate(cause, Context.make(BodyFailure, state.expected), { overwrite: true }))
        }
      })
    }) :
    plan.body
  const cases = run.regressions?.filter((item) => item.id === plan.node.id)
  let saved: CheckReplay.State | undefined
  const checked = run.checkReplay ?
    Effect.andThen(observed, () =>
      Effect.fail(
        new TestProperty.CheckError({
          result: { _tag: "ReplayMismatch", reason: "CheckNotReached" }
        })
      )) :
    cases?.length ?
    Effect.andThen(
      observed,
      () => saved?.matches === cases.length ? Effect.void : Effect.die(new Error("Stale regression: check not reached"))
    ) :
    observed
  const rawBodyUnscoped = withTimeout(run, checked, Duration.infinity, "test", undefined, "nested")
  // the runner's spans are a parent only of what its own tracer makes: the
  // body and the layers built with the runner's tracer are beneath the
  // attempt's root span, and a tracer the levels provide gets no parent
  const withAttemptSpan = (effect: Effect.Effect<void, unknown, any>) =>
    attemptTelemetry === undefined
      ? effect
      : Effect.withFiber((fiber) =>
        fiber.cache.tracer === attemptTelemetry.childCapture.tracer
          ? withRunnerSpan("body", { parent: attemptTelemetry.rootSpan }, effect)
          : effect
      )
  const levels = plan.layer === undefined ? suite.levels : [...suite.levels, { layer: plan.layer }]
  const identify = (services: Map<string, unknown>) => {
    const test = { id: plan.node.id, labels: plan.node.labels }
    if (run.checkReplay !== undefined) CheckReplay.start(test, run.checkReplay)
    if (cases?.length) saved = CheckReplay.saved(test, cases)
    return services.set(InternalSnapshot.CurrentSnapshot.key, snapshot).set(CurrentTest.key, test)
  }
  const instrument = (services: Map<string, unknown>) => {
    services.set(Layer.CurrentMemoMap.key, Layer.makeMemoMapUnsafe())
    if (attemptTelemetry !== undefined) {
      services.set(LogCapture.CurrentLogCapture.key, attemptTelemetry.logCapture.logger)
      services.set(Tracer.Tracer.key, attemptTelemetry.childCapture.tracer)
    }
    return services.set(Metric.MetricRegistry.key, metricRegistry)
  }

  let provided: Effect.Effect<void, unknown, any>
  if (run.services === undefined && levels.length === 0 && suite.eachHooks.length === 0) {
    // Only the body consumes the overrides. Finish the attempt's private map
    // before publishing it as a Context. Never mutate it after that point.
    // The outer scope closes the body fiber before the clock finalizer.
    const body = withAttemptSpan(rawBodyUnscoped)
    provided = Effect.scoped(
      Effect.flatMap(
        defaultServices,
        (services) => Effect.provideContext(body, Context.makeUnsafe(instrument(identify(services))))
      )
    )
  } else {
    // Custom services can read the test identity. User layers share a fresh
    // memo map independent of the services layer and release after the body.
    const body = withAttemptSpan(Effect.scoped(rawBodyUnscoped))
    const inner = levels.reduceRight((inner, level) => provideLevel(inner, level, attemptTelemetry), body)
    const instrumented = Effect.provideContext(inner, Context.makeUnsafe(instrument(new Map())))
    const serviced = run.services === undefined
      ? Effect.scopedWith((scope) =>
        Effect.flatMap(
          Scope.provide(defaultServices, scope),
          (services) => Effect.provideContext(instrumented, Context.makeUnsafe(services))
        )
      )
      : Effect.provide(instrumented, run.services, { local: true })
    provided = Effect.provideContext(serviced, Context.makeUnsafe(identify(new Map())))
  }

  // what the attempt runs, its hooks included, is seen by its fiber
  // tracker; the runner's fibers that wait on it are not
  const supervised = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    attemptTelemetry?.diagnostics === undefined ? effect : supervise(effect, attemptTelemetry.diagnostics)

  const onTimeout = () => {
    if (state.body === "running") state.bodyTimeout = true
    const now = liveClock.currentTimeNanosUnsafe()
    if (attemptTelemetry !== undefined) {
      attemptTelemetry.timedOut = true
      attemptTelemetry.childCapture.closeOpen(now, true)
      attemptTelemetry.childCapture.materialize()
      attemptTelemetry.logCapture.close()
      if (attemptTelemetry.diagnostics !== undefined) {
        attemptTelemetry.fibers ??= InternalTelemetry.snapshotFibers(
          attemptTelemetry.diagnostics,
          InternalTelemetry.spanIdsOf([attemptTelemetry.buffer], [attemptTelemetry.rootSpan])
        )
      }
    }
    for (const hc of hookCaptures) {
      hc.spans.closeOpen(now, true)
      hc.logs.close()
    }
  }

  // Without hooks the entire phase belongs to the attempt. Track its
  // existing fiber directly, keeping the nested body and its scope intact.
  if (suite.eachHooks.length === 0) {
    return withTimeout(
      run,
      withHookValues(provided, suite.values),
      plan.settings.timeout,
      "test",
      onTimeout,
      "phase",
      attemptTelemetry?.diagnostics
    )
  }

  const attemptLink = attemptTelemetry === undefined
    ? []
    : [{ span: attemptTelemetry.rootSpan, attributes: {} }]

  return Effect.flatMap(
    bracket(run, {
      timeout: plan.settings.timeout,
      hooks: suite.eachHooks.flatMap((group) => group.hooks),
      phases: ["test", "cleanup"],
      onAcquireTimeout: onTimeout,
      onReleaseTimeout: onTimeout,
      wrapRelease: supervised,
      acquire: Effect.fnUntraced(function*(afters) {
        // what the `each` hooks of this run returned, by hook
        const each = new Map<object, unknown>()
        for (const group of suite.eachHooks) {
          // what the group's hooks read: what the `all` hooks of their suite
          // returned and what the `each` hooks of the run have returned so far
          const values = () => withMore(group.values, each)
          const suiteTel = group.suiteTelemetry
          let hookCap: AttemptHookCapture | undefined = undefined
          let hookContext = group.context
          if (suiteTel !== undefined) {
            hookCap = {
              suiteTelemetry: suiteTel,
              spans: InternalTelemetry.makeSpanCapture(),
              logs: InternalTelemetry.makeLogCapture()
            }
            hookCaptures.push(hookCap)
            // a tracer of the user's, from a `shared` layer, wins over the
            // runner's tracer of the hooks
            hookContext = Context.merge(
              group.context.pipe(
                Context.add(Tracer.Tracer, hookCap.spans.tracer),
                Context.add(LogCapture.CurrentLogCapture, hookCap.logs.logger)
              ),
              group.shared
            ) as Context.Context<never>
          }

          const runInHook = (spanName: "beforeEach" | "afterEach", effect: Effect.Effect<void, unknown, any>) => {
            const capture = hookCap
            if (capture === undefined) {
              return Effect.provide(effect, hookContext)
            }
            return Effect.provide(
              Effect.withFiber((fiber) =>
                fiber.cache.tracer === capture.spans.tracer
                  ? withRunnerSpan(spanName, {
                    parent: capture.suiteTelemetry.rootSpan,
                    links: attemptLink,
                    attributes: { "test.case.name": testCaseName }
                  }, effect)
                  : effect
              ),
              hookContext
            )
          }

          const ranAfters: Array<Effect.Effect<unknown, unknown, any>> = []
          afters.push(
            Effect.suspend(() => {
              if (ranAfters.length === 0) return Effect.void
              return runInHook(
                "afterEach",
                Effect.gen(function*() {
                  let cause: Cause.Cause<unknown> = Cause.empty
                  for (const after of ranAfters.reverse()) {
                    cause = Cause.combine(cause, causeOf(yield* Effect.exit(after)))
                  }
                  if (cause.reasons.length > 0) return yield* Effect.failCause(cause)
                })
              )
            })
          )

          yield* runInHook(
            "beforeEach",
            Effect.gen(function*() {
              for (const hook of group.hooks) {
                each.set(
                  hook,
                  yield* withHookValues(hookPart(run, hook.before, hook.timeout, "test", onTimeout), values())
                )
                // reads what every `each` hook of the run returned
                ranAfters.push(
                  Effect.suspend(() =>
                    withHookValues(hookPart(run, hook.after, hook.timeout, "cleanup", onTimeout), values())
                  )
                )
              }
            })
          )
        }
        yield* withHookValues(provided, withMore(suite.values, each))
      }, supervised)
    }),
    ({ acquired, released }) => {
      const cause = Cause.combine(causeOf(acquired), causeOf(released))
      return cause.reasons.length > 0 ? Effect.failCause(cause) : Effect.void
    }
  )
}

// How a test's runs went: the recorder of the run going on and when it
// started, which decide the result and its duration when it is the last, and
// the runs before it
interface Attempts {
  recorder: TestAnnotation.Recorder
  start: bigint
  finalizeCurrent: ((result: TestResult.Result) => void) | undefined
  readonly before: Array<TestEvent.Attempt>
}

// Whether a spec is ignored. An `ignore` Effect runs with the live services
// and the environment variables of the spec's settings.
const isIgnored = (
  run: Run,
  ignore: boolean | Effect.Effect<boolean, unknown>,
  settings: TestSettings.Settings
): Effect.Effect<boolean, unknown> =>
  typeof ignore === "boolean"
    ? Effect.succeed(ignore)
    : Effect.provide(ignore, Context.add(run.live, TestSettings.CurrentSettings, settings))

const finalizeAttempt = (
  suite: Suite,
  recorder: TestAnnotation.Recorder,
  metricRegistry: Metric.MetricRegistry,
  attemptTelemetry: AttemptTelemetry | undefined,
  hookCaptures: Array<AttemptHookCapture>,
  result: TestResult.Result
): void => {
  const now = liveClock.currentTimeNanosUnsafe()
  const failed = result._tag === "Failed"
  if (failed) {
    suite.markFailed()
  }
  for (const hc of hookCaptures) {
    hc.spans.closeOpen(now, false)
    hc.logs.close()
    if (hc.suiteTelemetry.policy === "always" || (hc.suiteTelemetry.policy === "on" && failed)) {
      hc.suiteTelemetry.hooksBuffer.pushAll(hc.spans.buffer.toArray())
      hc.suiteTelemetry.hooksBuffer.addDropped(hc.spans.buffer.dropped)
      hc.suiteTelemetry.logs.buffer.pushAll(hc.logs.buffer.toArray())
      hc.suiteTelemetry.logs.buffer.addDropped(hc.logs.buffer.dropped)
    }
  }
  if (attemptTelemetry === undefined || attemptTelemetry.finalized) return
  attemptTelemetry.finalized = true
  attemptTelemetry.childCapture.closeOpen(now, false)
  attemptTelemetry.logCapture.close()

  attemptTelemetry.rootSpan.attribute("test.case.result.status", failed ? "fail" : "pass")
  if (attemptTelemetry.timedOut) {
    attemptTelemetry.rootSpan.attribute(InternalTelemetry.ATTR_TIMED_OUT, true)
  }
  // The result is final, including hooks and cleanup. A successful
  // failure-only capture still exposes an ended parent to the test.
  attemptTelemetry.rootSpan.end(now, failed ? Exit.failCause(result.cause) : Exit.void)
  if (!failed && attemptTelemetry.policy === "on") return attemptTelemetry.childCapture.discard()
  attemptTelemetry.childCapture.materialize(attemptTelemetry.rootSpan)

  const identity: InternalTelemetry.ResourceIdentity = {
    kind: "attempt",
    id: attemptTelemetry.id,
    labels: attemptTelemetry.labels,
    attempt: attemptTelemetry.attemptIndex
  }
  recorder.record(
    TestTelemetry.traces,
    InternalTelemetry.makeTraceData(
      attemptTelemetry.buffer.toArray(),
      identity,
      attemptTelemetry.buffer.dropped
    )
  )
  if (attemptTelemetry.logCapture.buffer.size > 0 || attemptTelemetry.logCapture.buffer.dropped > 0) {
    recorder.record(
      TestTelemetry.logs,
      InternalTelemetry.makeLogsData(
        attemptTelemetry.logCapture.buffer.toArray(),
        identity,
        attemptTelemetry.logCapture.buffer.dropped
      )
    )
  }
  const metricsData = InternalTelemetry.makeMetricsData(metricRegistry, identity, attemptTelemetry.startTime, now)
  if (metricsData !== undefined) {
    recorder.record(TestTelemetry.metrics, metricsData)
  }
  if (attemptTelemetry.fibers !== undefined) {
    recorder.record(TestTelemetry.fibers, attemptTelemetry.fibers)
  }
}

// The ordinary path runs this directly, without a retry generator. Only
// repeated attempts share snapshots from earlier successful repeats.
const runAttempt = (
  run: Run,
  plan: TestPlan,
  suite: Suite,
  attempts: Attempts,
  repeats?: {
    readonly keys: Map<string, string | Uint8Array>
    duration: Duration.Duration
  }
): Effect.Effect<TestResult.Result, never, any> => {
  const start = liveClock.currentTimeNanosUnsafe()
  const recorder = TestAnnotation.makeRecorder(start)
  const attemptKeys = new Map<string, InternalSnapshot.AttemptEntry>()
  const snapshot: InternalSnapshot.SnapshotContext = {
    updateSnapshots: run.updateSnapshots,
    attemptKeys,
    repeatKeys: repeats?.keys ?? new Map(),
    runKeys: run.snapshotKeys
  }
  attempts.recorder = recorder
  attempts.start = start
  const metricRegistry: Metric.MetricRegistry = new Map()
  const policy = plan.settings.telemetry
  const attemptTelemetry = policy === "off"
    ? undefined
    : makeAttemptTelemetry(
      policy,
      plan,
      attempts.before.length,
      start,
      suite.telemetry?.rootSpan ?? run.link,
      run.trackFibers
    )
  const hookCaptures: Array<AttemptHookCapture> = []
  let finalized = false
  const finish = (result: TestResult.Result) => {
    if (finalized) return
    finalized = true
    finalizeAttempt(suite, recorder, metricRegistry, attemptTelemetry, hookCaptures, result)
  }
  attempts.finalizeCurrent = finish
  const state: AttemptState = { body: "pending" }
  return Effect.map(
    Effect.exit(
      Effect.provideService(
        runOnce(state, run, plan, suite, metricRegistry, attemptTelemetry, hookCaptures, snapshot),
        TestAnnotation.CurrentRecorder,
        recorder
      )
    ),
    (exit) => {
      if (repeats !== undefined) repeats.duration = Duration.nanos(liveClock.currentTimeNanosUnsafe() - start)
      const result = attemptResult(state, exit, plan.failing)
      if (repeats !== undefined && result._tag === "Succeeded") {
        for (const [key, entry] of attemptKeys) {
          if (!repeats.keys.has(key)) repeats.keys.set(key, entry.value)
        }
      }
      finish(result)
      attempts.finalizeCurrent = undefined
      return result
    }
  )
}

// Runs a test as often as its retries and repeats say, unless it is ignored,
// and returns its result: a failure is what a failing `ignore` Effect or its
// last run failed with.
const runAttempts = (
  run: Run,
  plan: TestPlan,
  suite: Suite,
  attempts: Attempts
): Effect.Effect<TestResult.Result, never, any> => {
  // This is the normal path for declarative tests. Keep the general generator
  // for retries, repeats, dynamic ignore effects and expected-failure cases.
  if (
    plan.ignore === false &&
    plan.failing === false &&
    plan.settings.retries === 0 &&
    plan.settings.repeats === 1
  ) {
    return runAttempt(run, plan, suite, attempts).pipe(
      Effect.provideService(TestSettings.CurrentSettings, plan.settings)
    )
  }
  return Effect.gen(function*() {
    const ignored = yield* Effect.exit(isIgnored(run, plan.ignore, plan.settings))
    if (Exit.isFailure(ignored)) {
      suite.markFailed()
      return TestResult.failed(ignored.cause)
    }
    if (ignored.value) return TestResult.ignored
    const { retries, repeats } = plan.settings
    const history = { keys: new Map<string, string | Uint8Array>(), duration: Duration.zero }
    for (let repeat = 0;; repeat++) {
      for (let retry = 0;; retry++) {
        const result = yield* runAttempt(run, plan, suite, attempts, history)
        // the last repeat that passes, or the last retry that fails, decides
        if (run.unsettled) return result
        if (result._tag === "Succeeded" ? repeat + 1 >= repeats : retry >= retries) return result
        attempts.before.push({ result, duration: history.duration, annotations: attempts.recorder.annotations() })
        if (result._tag === "Succeeded") break
      }
    }
  }).pipe(Effect.provideService(TestSettings.CurrentSettings, plan.settings))
}

const runTest = (run: Run, plan: TestPlan, suite: Suite): Effect.Effect<void, never, any> => {
  const { annotations, id, labels } = plan.node
  if (suite.failure !== undefined) {
    suite.markFailed()
    const result = TestResult.failed(suite.failure)
    return run.emit({ _tag: "TestEnded", id, labels, result, duration: Duration.zero, annotations, attempts: [] })
  }
  const attempts: Attempts = {
    recorder: TestAnnotation.makeRecorder(),
    start: BigInt(0),
    finalizeCurrent: undefined,
    before: []
  }
  // `TestEnded` follows `TestStarted` however the test ends, including when
  // the run is interrupted
  return Effect.asVoid(Effect.acquireUseRelease(
    Effect.andThen(
      run.emit({ _tag: "TestStarted", id, labels, annotations }),
      Effect.sync(() => {
        attempts.start = liveClock.currentTimeNanosUnsafe()
      })
    ),
    () => runAttempts(run, plan, suite, attempts),
    (_, exit) => {
      const result = Exit.isSuccess(exit) ? exit.value : TestResult.failed(exit.cause)
      if (attempts.finalizeCurrent !== undefined) {
        attempts.finalizeCurrent(result)
        attempts.finalizeCurrent = undefined
      }
      return run.emit({
        _tag: "TestEnded",
        id,
        labels,
        // the result of its last run, or why it stopped
        result,
        duration: Duration.nanos(liveClock.currentTimeNanosUnsafe() - attempts.start),
        // the annotations it had before it ran, and those of the run that
        // decided its result, which win over the same keys
        annotations: TestAnnotation.merge(annotations, attempts.recorder.annotations()),
        attempts: attempts.before
      })
    }
  ))
}

// The children of a suite in the groups they run in, one after the other: a
// sequential child alone, the others between them together
const groupsOf = (children: ReadonlyArray<Plan>): ReadonlyArray<ReadonlyArray<Plan>> => {
  const groups: Array<Array<Plan>> = []
  let current: Array<Plan> = []
  for (const child of children) {
    if (child._tag !== "Dynamic" && child.sequential) {
      if (current.length > 0) groups.push(current)
      groups.push([child])
      current = []
    } else {
      current.push(child)
    }
  }
  if (current.length > 0) groups.push(current)
  return groups
}

const runSuite = (run: Run, plan: SuitePlan, parent: Suite): Effect.Effect<void, never, any> =>
  Effect.gen(function*() {
    const { id, labels } = plan.node
    const recorder = TestAnnotation.makeRecorder()
    const memoMap = Layer.forkMemoMapUnsafe(parent.memoMap)
    const suiteLogger = yield* TestLogger.make
    const suiteMetricRegistry: Metric.MetricRegistry = new Map()
    const policy = plan.settings.telemetry
    const suiteTelemetry = policy === "off"
      ? undefined
      : makeSuiteTelemetry(
        policy,
        id,
        labels,
        plan.ownLabel,
        parent.telemetry?.rootSpan ?? run.link,
        run.trackFibers
      )
    const markFailed = () => {
      if (suiteTelemetry !== undefined) {
        suiteTelemetry.hasFailure = true
      }
      parent.markFailed()
    }
    const base = yield* makeSuiteContext(
      run,
      plan.settings,
      memoMap,
      recorder,
      suiteLogger,
      suiteMetricRegistry,
      suiteTelemetry
    )
    // The suite, with what its own `shared` layer built, once it is built, and
    // what its `all` hooks returned, as they return it
    const suiteOf = (own?: Context.Context<never>, values = parent.values): Suite => {
      const shared = own === undefined ? parent.shared : Context.merge(parent.shared, own)
      const merged = Context.merge(base, shared) as Context.Context<never>
      const context = values.size === 0 ? merged : Context.add(merged, HookValues.CurrentHookValues, values)
      return {
        id,
        labels,
        failure: parent.failure,
        memoMap,
        shared,
        context,
        values,
        eachHooks: plan.eachHooks.length === 0
          ? parent.eachHooks
          : [
            ...parent.eachHooks,
            {
              suiteTelemetry,
              context,
              shared,
              values,
              hooks: plan.eachHooks
            }
          ],
        levels: [
          ...parent.levels,
          ...(own === undefined ? [] : [{ shared: own, memoMap }]),
          ...(plan.layer === undefined ? [] : [{ layer: plan.layer }])
        ],
        telemetry: suiteTelemetry,
        markFailed
      }
    }
    // Nothing is set up when no test beneath needs it, or a suite above
    // failed to set up
    const setsUp = (plan.shared !== undefined || plan.allHooks.length > 0) && !plan.ignored &&
      parent.failure === undefined
    const notSetUp = suiteOf()
    let activeSuite = notSetUp
    // when the setup or the cleanup times out, or a hook in it on its own timeout
    const onSetupTimeout = () => {
      markFailed()
      if (suiteTelemetry !== undefined) {
        suiteTelemetry.timedOut = true
        suiteTelemetry.setup.closeOpen(liveClock.currentTimeNanosUnsafe(), true)
        snapshotSuiteFibers(suiteTelemetry)
      }
    }
    const onCleanupTimeout = () => {
      markFailed()
      if (suiteTelemetry !== undefined) {
        suiteTelemetry.timedOut = true
        suiteTelemetry.cleanup.closeOpen(liveClock.currentTimeNanosUnsafe(), true)
        snapshotSuiteFibers(suiteTelemetry)
      }
    }
    const ran = bracket<Suite>(run, {
      timeout: plan.settings.timeout,
      hooks: plan.allHooks,
      phases: ["setup", "cleanup"],
      onAcquireTimeout: onSetupTimeout,
      onReleaseTimeout: onCleanupTimeout,
      acquire: Effect.fnUntraced(function*(afters) {
        let suite = notSetUp
        if (!setsUp) {
          if (suiteTelemetry !== undefined) suiteTelemetry.activeTracer = suiteTelemetry.dynamic.tracer
          return suite
        }
        // beneath the setup or the cleanup span when it runs with the
        // runner's tracer, not with a tracer of the user's
        const inPhase = (effect: Effect.Effect<unknown, unknown, any>, span: () => Tracer.Span | undefined) =>
          Effect.provide(
            suiteTelemetry === undefined ? effect : underRunnerSpan(effect, suiteTelemetry.phaseTracer, span),
            suite.context
          )
        const setupSpan = () => suiteTelemetry?.setupSpan
        const cleanupSpan = () => suiteTelemetry?.cleanupSpan
        const doSetup = Effect.gen(function*() {
          let own: Context.Context<never> | undefined = undefined
          if (plan.shared !== undefined) {
            const shared = plan.shared
            own = yield* inPhase(
              Effect.flatMap(Effect.scope, (scope) => Layer.buildWithMemoMap(shared, memoMap, scope)),
              setupSpan
            ) as Effect.Effect<Context.Context<never>, unknown, any>
            suite = suiteOf(own)
            activeSuite = suite
          }
          for (const hook of plan.allHooks) {
            const value = yield* inPhase(hookPart(run, hook.before, hook.timeout, "setup", onSetupTimeout), setupSpan)
            // what runs after the hook reads what it returned
            suite = suiteOf(own, new Map(suite.values).set(hook, value))
            // with what every hook that ran returned, once they all have
            afters.push(
              Effect.suspend(() =>
                inPhase(hookPart(run, hook.after, hook.timeout, "cleanup", onCleanupTimeout), cleanupSpan)
              )
            )
          }
          return suite
        })
        if (suiteTelemetry === undefined) return yield* doSetup
        suiteTelemetry.activeTracer = suiteTelemetry.setup.tracer
        return yield* Effect.provideService(
          Effect.useSpan("setup", { parent: suiteTelemetry.rootSpan }, (span) => {
            suiteTelemetry.setupSpan = span
            return superviseSuite(suiteTelemetry, doSetup)
          }),
          Tracer.Tracer,
          suiteTelemetry.setup.tracer
        ).pipe(
          // however setting up ended. Not when the cleanup has begun by then:
          // a setup that timed out is still being interrupted in the background
          Effect.ensuring(Effect.sync(() => {
            if (suiteTelemetry.activeTracer === suiteTelemetry.setup.tracer) {
              suiteTelemetry.activeTracer = suiteTelemetry.dynamic.tracer
            }
          }))
        )
      }),
      // when setting up failed, the tests beneath fail with its cause
      use: (setUp) => {
        if (Exit.isFailure(setUp)) {
          markFailed()
          if (suiteTelemetry !== undefined) {
            suiteTelemetry.failedCause = setUp.cause
          }
        }
        const suite = Exit.isSuccess(setUp) ? setUp.value : { ...notSetUp, failure: setUp.cause }
        activeSuite = suite
        // a sequential child runs alone: the children before it end first,
        // and those after it start once it has ended
        return Effect.forEach(
          groupsOf(plan.children),
          (group) =>
            Effect.forEach(group, (child) => runNode(run, child, suite), {
              concurrency: plan.concurrency,
              discard: true
            }),
          { discard: true }
        )
      },
      wrapRelease: !setsUp || suiteTelemetry === undefined
        ? undefined
        : (release) =>
          Effect.suspend(() => {
            suiteTelemetry.activeTracer = suiteTelemetry.cleanup.tracer
            // what is released runs beneath the cleanup span as it was
            // acquired: the hooks with the runner's tracer by `inPhase`, the
            // release of the `shared` layer by `phaseTracer`; with a tracer
            // of the user's when the suite has one
            return Effect.provide(
              Effect.useSpan("cleanup", { parent: suiteTelemetry.rootSpan }, (span) => {
                suiteTelemetry.cleanupSpan = span
                return Effect.provide(superviseSuite(suiteTelemetry, release), activeSuite.context)
              }),
              Context.add(activeSuite.context, Tracer.Tracer, suiteTelemetry.cleanup.tracer)
            )
          })
    })
    yield* Effect.acquireUseRelease(
      run.emit({ _tag: "SuiteStarted", id, labels }),
      () => ran,
      (_, exit) => {
        let failure: Cause.Cause<unknown> | undefined
        if (Exit.isSuccess(exit)) {
          if (Exit.isFailure(exit.value.released)) failure = exit.value.released.cause
          else if (run.checkEmpty === id && run.failures.size === 0) {
            failure = Cause.fail(new TestFailure.NoTestsError())
          }
        }
        const cause = Exit.isFailure(exit) ? exit.cause : failure
        if (cause !== undefined) {
          markFailed()
          if (suiteTelemetry !== undefined) {
            suiteTelemetry.failedCause = suiteTelemetry.failedCause === undefined
              ? cause
              : Cause.combine(suiteTelemetry.failedCause, cause)
          }
        }
        if (suiteTelemetry !== undefined) {
          const now = liveClock.currentTimeNanosUnsafe()
          suiteTelemetry.setup.closeOpen(now, false)
          suiteTelemetry.cleanup.closeOpen(now, false)
          suiteTelemetry.dynamic.closeOpen(now, false)
          suiteTelemetry.logs.close()
          if (suiteTelemetry.timedOut) {
            suiteTelemetry.rootSpan.attribute(InternalTelemetry.ATTR_TIMED_OUT, true)
          }
          suiteTelemetry.rootSpan.end(
            now,
            suiteTelemetry.failedCause !== undefined ? Exit.failCause(suiteTelemetry.failedCause) : Exit.void
          )
          const keep = suiteTelemetry.policy === "always" || suiteTelemetry.hasFailure
          if (keep) {
            const allSpans = [
              ...suiteTelemetry.setup.buffer.toArray(),
              ...suiteTelemetry.dynamic.buffer.toArray(),
              ...suiteTelemetry.hooksBuffer.toArray(),
              ...suiteTelemetry.cleanup.buffer.toArray(),
              InternalTelemetry.exportSpan(suiteTelemetry.rootSpan)
            ]
            const droppedSpans = suiteTelemetry.setup.buffer.dropped +
              suiteTelemetry.dynamic.buffer.dropped +
              suiteTelemetry.hooksBuffer.dropped +
              suiteTelemetry.cleanup.buffer.dropped
            const identity: InternalTelemetry.ResourceIdentity = {
              kind: "suite",
              id,
              labels
            }
            recorder.record(
              TestTelemetry.traces,
              InternalTelemetry.makeTraceData(allSpans, identity, droppedSpans)
            )
            if (suiteTelemetry.logs.buffer.size > 0 || suiteTelemetry.logs.buffer.dropped > 0) {
              recorder.record(
                TestTelemetry.logs,
                InternalTelemetry.makeLogsData(
                  suiteTelemetry.logs.buffer.toArray(),
                  identity,
                  suiteTelemetry.logs.buffer.dropped
                )
              )
            }
            const metricsData = InternalTelemetry.makeMetricsData(
              suiteMetricRegistry,
              identity,
              suiteTelemetry.startTime,
              now
            )
            if (metricsData !== undefined) {
              recorder.record(TestTelemetry.metrics, metricsData)
            }
            if (suiteTelemetry.fibers !== undefined) {
              recorder.record(TestTelemetry.fibers, suiteTelemetry.fibers)
            }
          }
        }
        return Effect.andThen(
          failure !== undefined
            ? run.emit({ _tag: "SuiteFailed", id, labels, cause: failure })
            : Effect.void,
          // with what the suite ran itself recorded, which is all in by now
          run.emit({ _tag: "SuiteEnded", id, labels, annotations: recorder.annotations() })
        )
      }
    )
  })

// Makes a dynamic spec, as work of the suite it is in, and runs what it made
// in its place. Whatever fails, fails that suite.
const runDynamic = (run: Run, plan: DynamicPlan, suite: Suite): Effect.Effect<void, never, any> => {
  const failSuite = (cause: Cause.Cause<unknown>) => {
    suite.markFailed()
    if (suite.telemetry !== undefined) {
      suite.telemetry.failedCause = suite.telemetry.failedCause === undefined
        ? cause
        : Cause.combine(suite.telemetry.failedCause, cause)
    }
    return run.emit({ _tag: "SuiteFailed", id: suite.id, labels: suite.labels, cause })
  }
  if (plan.ignore === true) {
    run.checkEmpty = undefined
    return Effect.void
  }
  if (suite.failure !== undefined) return failSuite(suite.failure)
  const onDynamicTimeout = () => {
    suite.markFailed()
    if (suite.telemetry !== undefined) {
      suite.telemetry.timedOut = true
      suite.telemetry.dynamic.closeOpen(liveClock.currentTimeNanosUnsafe(), true)
      snapshotSuiteFibers(suite.telemetry)
    }
  }
  return Effect.flatMap(
    bracket(run, {
      timeout: plan.settings.timeout,
      phases: ["setup", "cleanup"],
      onAcquireTimeout: onDynamicTimeout,
      onReleaseTimeout: onDynamicTimeout,
      // a failure of the `ignore` Effect is the suite's, like one of the maker
      acquire: Effect.fnUntraced(function*() {
        if (yield* isIgnored(run, plan.ignore, plan.settings)) {
          run.checkEmpty = undefined
          return undefined
        }
        const telemetry = suite.telemetry
        // beneath the suite's root span when it runs with the runner's tracer
        const make = telemetry === undefined
          ? plan.make
          : underRunnerSpan(plan.make, telemetry.phaseTracer, () => telemetry.rootSpan)
        return yield* superviseSuite(telemetry, Effect.provide(make, suite.context))
      }),
      use: Effect.fnUntraced(function*(made) {
        if (Exit.isFailure(made)) return yield* failSuite(made.cause)
        const spec = made.value
        if (spec === undefined) return
        // a label it repeats fails the suite, as its other failures do
        const planned = yield* Effect.exit(Effect.sync(() => planSpec(spec, plan.inherited, plan.path, run)))
        if (Exit.isFailure(planned)) return yield* failSuite(planned.cause)
        yield* run.emit({ _tag: "Discovered", root: planned.value.node, replaces: plan.node.id })
        yield* runNode(run, planned.value, suite)
      }),
      wrapRelease: suite.telemetry === undefined
        ? undefined
        // what the maker acquired is released with the context it was
        // acquired with, beneath the suite's root span when it was
        : (release) => Effect.provide(superviseSuite(suite.telemetry, release), suite.context)
    }),
    ({ released }) => Exit.isFailure(released) ? failSuite(released.cause) : Effect.void
  )
}

// Runs a spec that has a selected test, unless the run has bailed
const runNode = (run: Run, plan: Plan, suite: Suite): Effect.Effect<void, never, any> =>
  Effect.suspend(() => {
    if (
      (run.unsettled && suite.failure === undefined) || !plan.node.selected ||
      (run.bail !== undefined && run.failures.size >= run.bail)
    ) return Effect.void
    switch (plan._tag) {
      case "Suite":
        return runSuite(run, plan, suite)
      case "Test":
        return runTest(run, plan, suite)
      case "Dynamic":
        return runDynamic(run, plan, suite)
    }
  })

const walk = (
  specs: Specs,
  options: (RunOptions & ServicesOptions & FileOptions) | undefined,
  emit: (event: TestEvent.Event) => Effect.Effect<void>
): Effect.Effect<void, never, any> =>
  Effect.gen(function*() {
    const settings = TestSettings.override(TestSettings.defaults, options?.settings)
    const run: Run = {
      services: options?.services,
      live: Context.add(liveServices, ConfigProvider.ConfigProvider, yield* TestEnvironment.make),
      selection: options?.select,
      locate: Location.makeResolver(
        options?.file === undefined ? undefined : Location.pathOf(options.file),
        options?.readStack
      ),
      link: options?.link,
      settings: {
        ...settings,
        retries: normalizeCount(settings.retries, 0),
        repeats: normalizeCount(settings.repeats, 1)
      },
      seeds: options?.seeds,
      checkReplay: options?.checkReplay,
      regressions: options?.checkReplay ? undefined : options?.regressions,
      bail: options?.bail,
      trackFibers: options?.trackFibers !== false,
      updateSnapshots: options?.updateSnapshots ?? "none",
      snapshotKeys: new Map(),
      failures: new Set(),
      checkEmpty: options?.failOnNoTests === false ? undefined : Ids.rootId,
      unsettled: false,
      ids: new Map(),
      emit: (event) =>
        Effect.suspend(() => {
          if (event._tag === "SuiteFailed" || (event._tag === "TestEnded" && event.result._tag === "Failed")) {
            run.failures.add(event.id)
          }
          return emit(stamp(event))
        })
    }
    const above: Inherited = {
      labels: [],
      siblings: new Set(),
      within: false,
      overrides: {},
      tags: [],
      failing: false,
      ignore: false,
      concurrency: options?.concurrency ?? 1
    }
    // Specs that cannot run fail as a root suite without children
    const failRoot = (cause: Cause.Cause<unknown>) => {
      const id = Ids.rootId
      return Effect.forEach(
        [
          { _tag: "Discovered", root: { _tag: "Suite", id, labels: [], selected: true, children: [] } },
          { _tag: "SuiteStarted", id, labels: [] },
          { _tag: "SuiteFailed", id, labels: [], cause },
          { _tag: "SuiteEnded", id, labels: [], annotations: TestAnnotation.empty }
        ] as const,
        run.emit,
        { discard: true }
      )
    }
    const planned = yield* Effect.exit(Effect.sync(() => {
      // A standalone maker needs a stable owner for failures after replacement.
      if (isSpec(specs) && specs._tag !== "Dynamic") return planSpec(specs, above, [], run)
      return planSuite(isSpec(specs) ? [specs] : Object.values(specs), undefined, undefined, undefined, above, [], run)
    }))
    if (Exit.isFailure(planned)) return yield* failRoot(planned.cause)
    const plan = planned.value
    if (run.checkEmpty !== undefined) {
      if (!hasDynamic(plan)) return yield* failRoot(Cause.fail(new TestFailure.NoTestsError()))
      run.checkEmpty = plan.node.id
    }
    // Specs get a layer memo map of their own, not that of whatever hosts the
    // run, which would hand their `Layer.build`s the host's own instances
    const memoMap = Layer.makeMemoMapUnsafe()
    const rootLogger = yield* TestLogger.make
    // What is above every suite: the suite a spec that is not in one is in
    const root: Suite = {
      id: Ids.rootId,
      labels: [],
      failure: undefined,
      memoMap,
      shared: Context.empty(),
      context: yield* makeSuiteContext(
        run,
        run.settings,
        memoMap,
        TestAnnotation.makeRecorder(),
        rootLogger,
        new Map(),
        undefined
      ),
      values: HookValues.empty,
      eachHooks: [],
      levels: [],
      telemetry: undefined,
      markFailed: () => {}
    }
    // Specs get their own stack frames, not those of whatever hosts the run,
    // such as an RPC handler, which would annotate every cause they create
    return yield* run.emit({
      _tag: "Discovered",
      root: plan.node,
      ...(run.regressions ? { regressions: true as const } : {})
    }).pipe(
      Effect.andThen(runNode(run, plan, root)),
      Effect.provideService(References.CurrentStackFrame, undefined),
      // nor what the hooks of a run that hosts this one returned
      Effect.provideService(HookValues.CurrentHookValues, HookValues.empty),
      Effect.provideService(Layer.CurrentMemoMap, memoMap)
    )
  })

/**
 * Runs specs to their end, reporting each event as it happens to `onEvent`.
 * `Test.run` runs them as this does and returns what they reported
 * (`TestReport.Report`), which `TestReport.summarize` counts.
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
 * import { Console, Effect } from "effect"
 * import { Test } from "effect/testing"
 * import { TestExecutor } from "effect/testing/runner"
 *
 * const spec = Test.suite("math")([
 *   Test.test("adds")(function*() {
 *     if (1 + 1 !== 2) throw new Error("expected 2")
 *   })
 * ])
 *
 * const program = TestExecutor.run(spec, {
 *   onEvent: (event) => event._tag === "TestEnded" ? Console.log(event.labels, event.result._tag) : Effect.void
 * })
 * ```
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const run = <S extends Specs>(
  specs: S,
  options?: RunOptions & ServicesOptions & FileOptions & {
    readonly onEvent?: ((event: TestEvent.Event) => Effect.Effect<void>) | undefined
  }
): Effect.Effect<void, never, SpecsServices<S>> => {
  const onEvent = options?.onEvent
  return walk(specs, options, onEvent === undefined ? () => Effect.void : onEvent)
}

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
 * @since 4.3.0
 */
export const stream = <S extends Specs>(
  specs: S,
  options?: RunOptions & ServicesOptions & FileOptions & {
    readonly bufferSize?: number | undefined
  }
): Stream.Stream<TestEvent.Event, never, SpecsServices<S>> =>
  Stream.callback<TestEvent.Event, never, SpecsServices<S>>(
    (queue) =>
      Effect.andThen(
        // walk calls the sink inside suspend. Only a full buffer needs a
        // waiting offer. It must be cancellable even in a release hook
        // because a stopped consumer will never make space for it.
        walk(specs, options, (event) =>
          Queue.offerUnsafe(queue, event)
            ? Effect.void
            : Effect.interruptible(Effect.asVoid(Queue.offer(queue, event)))),
        Queue.end(queue)
      ),
    { bufferSize: options?.bufferSize }
  )
