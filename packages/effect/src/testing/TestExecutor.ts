/**
 * Executes specs in one process: which tests it selects, and the execution
 * itself. A test runner runs this on its workers (`TestRpc`).
 *
 * **Details**
 *
 * - {@link run} walks specs and returns a {@link Summary}; {@link stream}
 *   walks them as a stream of `TestEvent.Event`s. Ids are positions in the
 *   spec, so they are the same in every run of the same specs.
 * - A {@link Selection} picks which tests run.
 * - Selections and options are Schemas, and events cross as
 *   `TestEvent.PartialEvent`s, so a host and a worker can exchange them
 *   (`TestRpc`).
 *
 * **Example** (Running specs)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestExecutor } from "effect/testing"
 *
 * const spec = Test.suite("math", [Test.test("adds", Effect.void)])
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
import * as Context from "../Context.ts"
import * as Data from "../Data.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Layer from "../Layer.ts"
import * as Option from "../Option.ts"
import * as Queue from "../Queue.ts"
import * as References from "../References.ts"
import * as Schema from "../Schema.ts"
import * as Stream from "../Stream.ts"
import type * as Types from "../Types.ts"
import * as Test from "./Test.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestEnvironment from "./TestEnvironment.ts"
import type * as TestEvent from "./TestEvent.ts"
import * as TestResult from "./TestResult.ts"

const liveClock = Clock.Clock.defaultValue()

// -----------------------------------------------------------------------------
// Files and selection
// -----------------------------------------------------------------------------

/**
 * What {@link run} and {@link stream} take: one spec, or the specs of a file
 * by name.
 *
 * **Details**
 *
 * Given by name, the specs form one group, and each name is the id of its spec,
 * so the ids beneath stay the same when the specs are reordered.
 * `TestLoader.fromModule` reads them from a test file.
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
export type SpecsServices<S> = S extends Test.Spec.Any ? Test.Spec.Services<S>
  : S extends { readonly [name: string]: infer X } ? Test.Spec.Services<X>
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
 * Tests that are not selected are left out, with no events, and setup with
 * nothing selected beneath does not run. Ids are positions in the whole spec,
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

const isTestSelected = (
  selection: Selection,
  id: string,
  labels: ReadonlyArray<string>,
  annotations: TestAnnotation.AnnotationMap
): boolean => {
  if (isNonEmpty(selection.ids) && !selection.ids.some((selected) => isWithin(id, selected))) return false
  if (isNonEmpty(selection.tags) || isNonEmpty(selection.excludeTags)) {
    const tags = TestAnnotation.get(annotations, TestAnnotation.tagged)
    if (isNonEmpty(selection.tags) && !selection.tags.some((tag) => tags.includes(tag))) return false
    if (isNonEmpty(selection.excludeTags) && selection.excludeTags.some((tag) => tags.includes(tag))) return false
  }
  return selection.name === undefined || labels.join(" ").includes(selection.name)
}

// Whether `spec`, at `id`, has a selected test.
const hasSelected = (
  spec: Test.Spec<any>,
  id: string,
  labels: ReadonlyArray<string>,
  selection: Selection
): boolean => {
  switch (spec._tag) {
    case "Labeled":
      return hasSelected(spec.spec, id, [...labels, spec.label], selection)
    case "Exec":
    case "Around":
      return hasSelected(spec.spec, id, labels, selection)
    case "Multiple":
      return spec.specs.some((child, index) => hasSelected(child, childId(id, index), labels, selection))
    case "Dynamic":
      return mayBeSelected(selection, id)
    case "Case":
      return isTestSelected(selection, id, labels, spec.annotations)
  }
}

// Whether the selection could pick a test a dynamic suite at `id` makes: by
// ids only when one is within it or above it; by tags or name, always, as its
// tests are not known yet
const mayBeSelected = (selection: Selection, id: string): boolean =>
  !isNonEmpty(selection.ids) || selection.ids.some((selected) => isWithin(id, selected) || isWithin(selected, id))

const childId = (parent: string, key: string | number) => parent === "" ? `${key}` : `${parent}/${key}`

// The children of the root group when specs are given by name.
const rootEntries = (specs: Specs): ReadonlyArray<readonly [string, Test.Spec<any>]> | undefined =>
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
 * - `concurrency`: how many children of a group run at once, unless an aspect
 *   such as {@link Test.concurrent} says otherwise. One at a time by default.
 * - `select`: which tests run ({@link Selection}). All of them by default.
 * - `bail`: after this many failed tests and suites, nothing new starts. What
 *   is already running finishes and is reported.
 * - `failOnNoTests`: specs that define no tests, such as a test file that
 *   exports none, fail with a {@link NoTestsError}. On by default. Specs whose
 *   tests are all left out by `select` do not fail: they define tests.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const RunOptions = Schema.Struct({
  concurrency: Schema.optional(Schema.Union([Schema.Number, Schema.Literal("unbounded")])),
  select: Schema.optional(Selection),
  bail: Schema.optional(Schema.Number),
  failOnNoTests: Schema.optional(Schema.Boolean)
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
 * The environment each test and each setup of a run gets, built for it alone:
 * `environment`, `TestEnvironment.layer` by default (`TestClock`,
 * `TestConsole`, `TestLogger`).
 *
 * **Details**
 *
 * What a spec provides wins over it, whether to one test
 * ({@link Test.provide}) or shared by the tests of a suite
 * ({@link Test.provideShared}): the environment a run gives is the default
 * beneath.
 *
 * It can't fail to build. Services that can, such as a database, are
 * provided to specs with {@link Test.provide} or {@link Test.provideShared}.
 *
 * It is not part of {@link RunOptions}, which cross process boundaries: a
 * worker runs files with the default, and a spec changes what its tests get
 * by providing layers, such as `TestEnvironment.live` with {@link Test.live}.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface EnvironmentOptions {
  readonly environment?: Layer.Layer<never> | undefined
}

// An event before it is stamped with when it happened
type Unstamped = TestEvent.Event extends infer E ? E extends unknown ? Omit<E, "timestamp"> : never : never

// Stamps an event with the live clock, whatever clock the tests run with
const stamp = (event: Unstamped): TestEvent.Event =>
  ({ ...event, timestamp: liveClock.currentTimeMillisUnsafe() }) as TestEvent.Event

// What every part of one run shares.
interface RunState {
  readonly environment: Layer.Layer<never>
  readonly selection: Selection | undefined
  readonly bail: number | undefined
  failures: number
  readonly emit: (event: Unstamped) => Effect.Effect<void>
}

interface Position {
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly concurrency: Types.Concurrency
  // Set beneath setup that failed: nothing beneath runs, and every test fails with this,
  // and with what the setup recorded.
  readonly setupFailure: Cause.Cause<unknown> | undefined
  readonly setupAnnotations: TestAnnotation.AnnotationMap
  // What the setup above provides, which wins over the services of the run
  readonly provided: Context.Context<never>
  readonly run: RunState
}

const hasBailed = (run: RunState) => run.bail !== undefined && run.failures >= run.bail

// The cause inside a `Failure`, or the whole cause when it died or was interrupted.
const causeOf = (cause: Cause.Cause<TestResult.Failure>): Cause.Cause<unknown> =>
  Option.match(Cause.findErrorOption(cause), { onNone: () => cause, onSome: (failure) => failure.cause })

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

// What was recorded on a test: its own annotations, those of the run that
// decided its result, which win over the same keys, and its runs
const annotationsOf = (testCase: Test.Case<any>, runs: Runs): TestAnnotation.AnnotationMap =>
  TestAnnotation.add(
    TestAnnotation.add(
      TestAnnotation.merge(testCase.annotations, runs.recorder.annotations()),
      TestAnnotation.retried,
      runs.retried
    ),
    TestAnnotation.repeated,
    runs.repeated
  )

// Runs `effect` with the environment of the run built for it alone, beneath
// what the setup above provides, recording into `recorder`
const withEnvironment = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  at: Position,
  recorder: TestAnnotation.Recorder
): Effect.Effect<A, E, any> =>
  Effect.flatMap(
    Layer.build(Layer.fresh(at.run.environment)),
    (context) => Effect.provide(Effect.provide(effect, at.provided), context)
  ).pipe(Effect.provideService(TestAnnotation.CurrentRecorder, recorder))

// Runs a test as often as its retries and repeats say. Each run starts afresh,
// with a scope and an environment of its own, beneath what the spec provides,
// so that `Test.provide`, `Test.provideShared` and `Test.live` replace them,
// and records into a recorder of its own: the test keeps what the run that
// decided its result recorded.
const runAttempts = (
  testCase: Test.Case<any>,
  at: Position,
  runs: Runs
): Effect.Effect<TestResult.Success, TestResult.Failure, any> =>
  Effect.gen(function*() {
    const retries = testCase.retries ?? 0
    const repeats = testCase.repeats ?? 1
    let last: TestResult.Success = TestResult.succeeded
    for (let run = 0; run < repeats; run++) {
      runs.repeated = run
      for (let retry = 0;; retry++) {
        runs.recorder = TestAnnotation.makeRecorder()
        const exit = yield* Effect.exit(Effect.scoped(withEnvironment(testCase.test, at, runs.recorder)))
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
// each, as `walk` and `walkGroup` do: a test when the selection picks it, a
// group when it picks a test beneath
const discover = (
  spec: Test.Spec<any>,
  id: string,
  labels: ReadonlyArray<string>,
  selection: Selection | undefined
): TestEvent.Node => {
  switch (spec._tag) {
    case "Labeled":
      return discover(spec.spec, id, [...labels, spec.label], selection)
    case "Exec":
    case "Around":
      return discover(spec.spec, id, labels, selection)
    case "Multiple":
      return discoverGroup(spec.specs.map((child, index) => [String(index), child] as const), id, labels, selection)
    case "Dynamic":
      return {
        _tag: "Suite",
        id,
        labels,
        selected: selection === undefined || mayBeSelected(selection, id),
        dynamic: true,
        children: []
      }
    case "Case":
      return {
        _tag: "Test",
        id,
        labels,
        selected: selection === undefined || isTestSelected(selection, id, labels, spec.annotations),
        annotations: spec.annotations
      }
  }
}

const discoverGroup = (
  entries: ReadonlyArray<readonly [string, Test.Spec<any>]>,
  id: string,
  labels: ReadonlyArray<string>,
  selection: Selection | undefined
): TestEvent.SuiteNode => {
  const children = entries.map(([key, child]) => discover(child, childId(id, key), labels, selection))
  return {
    _tag: "Suite",
    id,
    labels,
    selected: selection === undefined || children.some((child) => child.selected),
    children
  }
}

// Walks `spec` when it has a selected test.
const walkSelected = (spec: Test.Spec<any>, at: Position): Effect.Effect<void, never, any> =>
  at.run.selection === undefined || hasSelected(spec, at.id, at.labels, at.run.selection)
    ? walk(spec, at)
    : Effect.void

const walkGroup = (
  entries: ReadonlyArray<readonly [string, Test.Spec<any>]>,
  at: Position
): Effect.Effect<void, never, any> => {
  const { id, labels, run } = at
  const selection = run.selection
  const children = selection === undefined
    ? entries
    : entries.filter(([key, child]) => hasSelected(child, childId(id, key), labels, selection))
  if (selection !== undefined && children.length === 0) return Effect.void
  return Effect.suspend(() => {
    if (hasBailed(run)) return Effect.void
    return Effect.uninterruptibleMask((restore) =>
      run.emit({ _tag: "SuiteStarted", id, labels }).pipe(
        Effect.andThen(restore(Effect.forEach(
          children,
          ([key, child]) => walk(child, { ...at, id: childId(id, key) }),
          { concurrency: at.concurrency, discard: true }
        ))),
        Effect.ensuring(run.emit({ _tag: "SuiteEnded", id, labels }))
      )
    )
  })
}

// A dynamic suite that could not make its specs: discovered without tests,
// and failed with `cause`
const failDynamic = (at: Position, cause: Cause.Cause<unknown>): Effect.Effect<void> => {
  const { id, labels, run } = at
  return Effect.forEach(
    [
      { _tag: "Discovered", root: { _tag: "Suite", id, labels, selected: true, children: [] } },
      { _tag: "SuiteStarted", id, labels },
      { _tag: "SuiteFailed", id, labels, cause },
      { _tag: "SuiteEnded", id, labels }
    ] as const,
    run.emit,
    { discard: true }
  )
}

const walk = (spec: Test.Spec<any>, at: Position): Effect.Effect<void, never, any> => {
  const { id, labels, run } = at
  switch (spec._tag) {
    case "Labeled":
      return walk(spec.spec, { ...at, labels: [...labels, spec.label] })
    case "Exec":
      return walk(spec.spec, { ...at, concurrency: spec.concurrency })
    case "Multiple":
      return walkGroup(spec.specs.map((child, index) => [String(index), child] as const), at)
    case "Around":
      if (at.setupFailure !== undefined) return walk(spec.spec, at)
      return Effect.suspend(() => {
        if (hasBailed(run)) return Effect.void
        const recorder = TestAnnotation.makeRecorder()
        return Effect.scoped(Effect.matchCauseEffect(withEnvironment(spec.setup, at, recorder), {
          onFailure: (cause) =>
            walk(spec.spec, { ...at, setupFailure: causeOf(cause), setupAnnotations: recorder.annotations() }),
          onSuccess: (context) => walk(spec.spec, { ...at, provided: Context.merge(at.provided, context) })
        }))
      })
    case "Dynamic":
      if (at.setupFailure !== undefined) return failDynamic(at, at.setupFailure)
      return Effect.suspend(() => {
        if (hasBailed(run)) return Effect.void
        return Effect.scoped(Effect.matchCauseEffect(withEnvironment(spec.specs, at, TestAnnotation.makeRecorder()), {
          onFailure: (cause) => failDynamic(at, causeOf(cause)),
          onSuccess: (specs) => {
            const entries = specs.map((child, index) => [String(index), child] as const)
            return run.emit({ _tag: "Discovered", root: discoverGroup(entries, id, labels, run.selection) }).pipe(
              Effect.andThen(walkGroup(entries, at))
            )
          }
        }))
      })
    case "Case":
      if (run.selection !== undefined && !isTestSelected(run.selection, id, labels, spec.annotations)) {
        return Effect.void
      }
      return Effect.suspend(() => {
        if (hasBailed(run)) return Effect.void
        if (at.setupFailure !== undefined) {
          return run.emit({
            _tag: "TestEnded",
            id,
            labels,
            result: TestResult.failed(at.setupFailure),
            duration: Duration.zero,
            annotations: TestAnnotation.merge(spec.annotations, at.setupAnnotations)
          })
        }
        return Effect.uninterruptibleMask((restore) => {
          const runs: Runs = { recorder: TestAnnotation.makeRecorder(), retried: 0, repeated: 0 }
          let start = BigInt(0)
          return run.emit({ _tag: "TestStarted", id, labels, annotations: spec.annotations }).pipe(
            Effect.andThen(Effect.sync(() => {
              start = liveClock.currentTimeNanosUnsafe()
            })),
            Effect.andThen(
              restore(runAttempts(spec, at, runs)).pipe(
                // Runs however the test ends, including when the run is interrupted.
                Effect.onExit((exit) =>
                  run.emit({
                    _tag: "TestEnded",
                    id,
                    labels,
                    result: resultOf(exit),
                    duration: Duration.nanos(liveClock.currentTimeNanosUnsafe() - start),
                    annotations: annotationsOf(spec, runs)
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
const definesTests = (spec: Test.Spec<any>): boolean => {
  switch (spec._tag) {
    case "Labeled":
    case "Exec":
    case "Around":
      return definesTests(spec.spec)
    case "Multiple":
      return spec.specs.some(definesTests)
    case "Dynamic":
    case "Case":
      return true
  }
}

const walkSpecs = (
  specs: Specs,
  options: (RunOptions & EnvironmentOptions) | undefined,
  emit: (event: TestEvent.Event) => Effect.Effect<void>
): Effect.Effect<void, never, any> => {
  const entries = rootEntries(specs)
  const children = entries === undefined ? [specs as Test.Spec<any>] : entries.map(([, spec]) => spec)
  if ((options?.failOnNoTests ?? true) && !children.some(definesTests)) {
    return Effect.forEach(
      [
        { _tag: "Discovered", root: { _tag: "Suite", id: "", labels: [], selected: true, children: [] } },
        { _tag: "SuiteStarted", id: "", labels: [] },
        { _tag: "SuiteFailed", id: "", labels: [], cause: Cause.fail(new NoTestsError()) },
        { _tag: "SuiteEnded", id: "", labels: [] }
      ] as const,
      (event) => Effect.suspend(() => emit(stamp(event))),
      { discard: true }
    )
  }
  const run: RunState = {
    environment: options?.environment ?? TestEnvironment.layer,
    selection: options?.select,
    bail: options?.bail,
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
    concurrency: options?.concurrency ?? 1,
    setupFailure: undefined,
    setupAnnotations: TestAnnotation.empty,
    provided: Context.empty(),
    run
  }
  // Specs get their own stack frames and layer memo map, not those of whatever
  // hosts the run, such as an RPC handler: its stack frames would annotate every
  // cause they create, and its memo map would hand their `Layer.build`s the
  // host's own instances
  const root = entries === undefined
    ? discover(specs as Test.Spec<any>, "", [], run.selection)
    : discoverGroup(entries, "", [], run.selection)
  return run.emit({ _tag: "Discovered", root }).pipe(
    Effect.andThen(entries === undefined ? walkSelected(specs as Test.Spec<any>, at) : walkGroup(entries, at)),
    Effect.provideService(References.CurrentStackFrame, undefined),
    Effect.provideServiceEffect(Layer.CurrentMemoMap, Layer.makeMemoMap)
  )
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
 * Runs specs and returns their {@link Summary}.
 *
 * **Details**
 *
 * - The children of a group run one at a time, unless {@link RunOptions} or an
 *   aspect such as {@link Test.concurrent} says otherwise; the setting nearest to a
 *   group wins.
 * - Each test runs in its own `Scope`, with its own environment
 *   ({@link EnvironmentOptions}: `TestEnvironment.layer` by default), beneath
 *   what the spec provides, such as `TestEnvironment.live` with
 *   {@link Test.live}. What it records
 *   while it runs (`TestAnnotation.record`), such as its output, is added to
 *   its result.
 * - Setup ({@link Test.setup}, {@link Test.provideShared}, {@link Test.aroundAll}) runs once,
 *   when the run reaches it, with its own environment ({@link EnvironmentOptions}),
 *   and its `Scope` closes as soon as everything beneath has run. When it
 *   fails, nothing beneath runs and every test beneath fails with its cause
 *   and with what it recorded.
 * - A dynamic suite ({@link Test.dynamic}) makes its specs when the run
 *   reaches it, as setup runs, and the run discovers them then
 *   (`TestEvent.Discovered`). When it fails to make them, the suite fails.
 * - `onEvent` sees every `TestEvent.Event` as it happens, starting with the
 *   tree of suites and tests of the specs, and which of them the run selected
 *   (`TestEvent.Discovered`); events from groups running at once interleave.
 *   Every `TestEvent.TestStarted` and `TestEvent.SuiteStarted` is followed by
 *   its end, even when the run is interrupted.
 *
 * **Example** (Running a suite)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestExecutor } from "effect/testing"
 *
 * const spec = Test.suite("math", [
 *   Test.test("adds", function*() {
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
  options?: RunOptions & EnvironmentOptions & {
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
  options?: RunOptions & EnvironmentOptions & {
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
