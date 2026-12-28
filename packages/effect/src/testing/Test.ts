/**
 * Declares tests as a tree of specs: suites that group tests, and tests. A
 * spec is data: each suite and test carries its configuration, given as
 * options (its settings, tags and layers) and as hooks, and `TestExecutor`
 * resolves what applies to each test, the nearest winning, and runs it.
 *
 * A `layer` is built for every run of every test beneath it, for the tests
 * alone, and a suite's `shared` layer once, for everything beneath it and
 * for its hooks ({@link Options}).
 *
 * A test file's specs are its default export, its root suite ({@link root}),
 * which must provide every service they need.
 *
 * **Example** (A test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export default Test.root({ label: "math", timeout: "5 seconds" })(function*() {
 *   yield* Test.test("adds")(function*() {
 *     if (1 + 1 !== 2) throw new Error("expected 2")
 *   })
 *
 *   yield* Test.test({ label: "flaky", retries: 2 })(Effect.void)
 * })
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import type * as Arbitrary from "../Arbitrary.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import { identity } from "../Function.ts"
import * as Inspectable from "../Inspectable.ts"
import { getStackTraceLimit, setStackTraceLimit } from "../internal/stackTraceLimit.ts"
import type * as Layer from "../Layer.ts"
import * as Pipeable from "../Pipeable.ts"
import * as Predicate from "../Predicate.ts"
import type * as Scope from "../Scope.ts"
import type * as Types from "../Types.ts"
import { SingleShotGen } from "../Utils.ts"
import type { Requirements } from "./internal/checkOutcome.ts"
import * as CheckReplay from "./internal/checkReplay.ts"
import { publicSettings } from "./internal/discovery.ts"
import * as HookValues from "./internal/hookValues.ts"
import * as Location from "./internal/location.ts"
import * as Fold from "./internal/reportFold.ts"
import type * as TestEvent from "./runner/TestEvent.ts"
import * as TestExecutor from "./runner/TestExecutor.ts"
import type * as TestReport from "./runner/TestReport.ts"
import * as TestConcurrent from "./TestConcurrent.ts"
import * as TestFailure from "./TestFailure.ts"
import * as TestModel from "./TestModel.ts"
import * as TestProperty from "./TestProperty.ts"
import * as TestSettings from "./TestSettings.ts"

import { isSpec as hasSpecBrand, normalizeCount, TypeId } from "./internal/spec.ts"

const HookTypeId = "~effect/testing/Test/Hook"

const RootTypeId = "~effect/testing/Test/Root"

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

/**
 * What a suite or a test says about the tests it holds: its settings, tags
 * and layers, from its options, and, for a suite, its hooks.
 *
 * **Details**
 *
 * The configuration of every suite above a test applies to it: a setting,
 * `failing`, `ignore` and `concurrency` are those of the nearest that sets
 * them; tags, layers and hooks add up, from the outermost. `sequential` is the
 * spec's own: it is not inherited.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Config {
  readonly settings: TestSettings.Overrides
  readonly failing: boolean | undefined
  readonly ignore: boolean | Effect.Effect<boolean, unknown> | undefined
  readonly concurrency: Types.Concurrency | undefined
  readonly sequential: boolean
  readonly tags: ReadonlyArray<string>
  readonly layer: Layer.Layer<any, any, any> | undefined
  readonly shared: Layer.Layer<any, any, any> | undefined
  readonly hooks: ReadonlyArray<Hook<any>>
}

/**
 * What runs around the tests of a suite, as a value ({@link beforeEach},
 * {@link aroundAll}, …), which a suite takes among its children.
 *
 * **Details**
 *
 * - `Each`: `before` runs before every run of each test and `after` once it
 *   ends, however it ends ({@link aroundEach}).
 * - `All`: `before` runs once before the tests of a suite and `after` once
 *   they have all run ({@link aroundAll}).
 *
 * A hook applies to every test of the suite whose list or block it is in,
 * wherever it is in it. It is the suite's, not a test's: it runs with what
 * the suite runs with, the live clock and random generator, the environment
 * variables of the suite's settings and the `shared` layers of the suite and
 * of those above it. It sees no `layer` and none of the test services of a
 * run, which are the tests'. `S` is the services it needs, which only a
 * `shared` layer provides. When `before` fails, the tests it is before fail
 * without running; when `after` fails, the test fails, or for `All` the
 * suite. `timeout` is the hook's own ({@link HookOptions}).
 *
 * `A` is what `before` returns, and `value` an `Effect` that succeeds with
 * it where the hook has run: in the tests of its suite, and in the hooks,
 * layers and dynamic specs that run after it, for `Each` in the same run of
 * the same test. Read anywhere else, it dies. In a block, `yield*` on a hook
 * gives back its `value`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Hook<out S = never, out A = unknown> {
  readonly [HookTypeId]: { readonly _S: Types.Covariant<S>; readonly _A: Types.Covariant<A> }
  readonly _tag: "Each" | "All"
  readonly before: Effect.Effect<unknown, unknown, any>
  readonly after: Effect.Effect<unknown, unknown, any>
  readonly timeout: Duration.Duration | undefined
  readonly value: Effect.Effect<A>
  [Symbol.iterator](): Iterator<Hook<S, A>, [A] extends [void] ? void : Effect.Effect<A>>
}

/**
 * Companion namespace for {@link Hook}.
 *
 * @stability unstable
 * @since 4.3.0
 */
export declare namespace Hook {
  /**
   * The services a hook needs, which `shared` layers provide.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type Services<H> = H extends Hook<infer S> ? S : never
}

/**
 * Checks whether a value is a {@link Hook}.
 *
 * @stability unstable
 * @category guards
 * @since 4.3.0
 */
export const isHook = (u: unknown): u is Hook<unknown> => Predicate.hasProperty(u, HookTypeId)

const emptyConfig: Config = {
  settings: {},
  failing: undefined,
  ignore: undefined,
  concurrency: undefined,
  sequential: false,
  tags: [],
  layer: undefined,
  shared: undefined,
  hooks: []
}

/**
 * The label of a suite or test, and its configuration as data.
 *
 * **Details**
 *
 * - The settings of `TestSettings`, with `timeout` as a `Duration.Input`
 *   (30 seconds by default, and `Duration.infinity` bounds nothing;
 *   `retries: Infinity` runs a test until it passes). `TestSettings.TelemetryPolicy`
 *   says what a test can see of `telemetry` while it is on.
 * - `failing`: the test body is expected to fail, including a timeout that
 *   settles. Setup, cleanup and unfinished work still fail the test.
 * - `ignore`: each test is ignored, or, given an `Effect`, ignored when it
 *   succeeds with `true`; it runs once per test, with the live services, and
 *   when it fails, the test fails. A dynamic maker first checks its inherited
 *   predicate with the suite environment. If allowed to run, each generated
 *   test checks its own effective predicate with its test environment.
 * - `concurrency`: how many children of a suite run at once.
 * - `sequential`: the spec runs alone among the children of its suite, even
 *   when they run concurrently: the specs before it end before it starts,
 *   and the specs after it start once it has ended. It is the spec's own, not
 *   inherited: a suite marked `sequential` runs alone among its siblings, and
 *   its own children run as its `concurrency` says.
 * - `tags`: tags of each test.
 * - `layer`: a layer that provides services to every test beneath, and to
 *   the tests alone. It is built for every run of every one of them, with
 *   the run's test services, and released when the test ends, so no two
 *   tests, and no two runs of a test, share what it builds.
 *
 * A layer removes what it provides from the services the spec needs, and it
 * is built with the layers above it, so it can need what they provide. A
 * test sees its test services, the layers of the suites above it over them,
 * from the outermost, and its own layer over all of them: the nearest layer
 * that provides a service wins.
 *
 * Every run builds its layers again, as nested `Effect.provide` calls
 * would: a layer that is, or holds, a layer already built above it gets
 * that instance, as it would in an application, whether a `shared` layer
 * of its suite or of a suite above built it, or a `layer` above it in the
 * same run. So does a layer the test builds itself (`Effect.provide`).
 * `Layer.fresh` builds one of its own instead. Nothing a run built is
 * reused by another.
 *
 * The layers of a run are built once its `beforeEach` hooks have run, the
 * outermost suite's first, and released before its `afterEach` hooks run: no
 * hook sees a layer, and a layer sees what the hooks prepared in a `shared`
 * one.
 *
 * Tests run with their test services unless a layer provides others: a layer
 * of `TestServices.live` runs the tests that see it on the live clock,
 * console and random generator.
 *
 * - `layer: TestServices.live`, on a suite or a test: the tests run live.
 * - `Layer.provide(Db.layer, TestServices.live)`: only `Db` is built on the
 *   live clock.
 *
 * The nearest suite or test that sets a setting, `failing`, `ignore` or
 * `concurrency` wins; tags and layers add up, from the outermost.
 *
 * @see {@link SuiteOptions} for the `shared` layer of a suite
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Options<L extends Layer.Any = never> {
  readonly label?: string | undefined
  readonly timeout?: Duration.Input | undefined
  readonly retries?: number | undefined
  readonly repeats?: number | undefined
  readonly runs?: number | undefined
  readonly shrinks?: number | undefined
  readonly size?: number | undefined
  readonly env?: Readonly<Record<string, string | null>> | undefined
  readonly seed?: number | undefined
  readonly telemetry?: TestSettings.TelemetryPolicy | undefined
  readonly failing?: boolean | undefined
  readonly ignore?: boolean | Effect.Effect<boolean, unknown> | undefined
  readonly concurrency?: number | "unbounded" | undefined
  readonly sequential?: boolean | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly layer?: L | undefined
}

/**
 * {@link Options} of a test, whose label is required.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface TestOptions<L extends Layer.Any = never> extends Options<L> {
  readonly label: string
}

/**
 * {@link Options} of a suite or a root, which can share a layer among
 * everything beneath it.
 *
 * **Details**
 *
 * - `shared`: a layer built once, when the run reaches the suite and a test
 *   beneath is selected, and released once everything beneath has run. Its
 *   tests, each of their runs, its hooks, its dynamic specs and the layers
 *   beneath all see the one instance.
 *
 * It is built outside every run of a test, so it is built with the live
 * clock and random generator, the environment variables of the suite's
 * settings (`env`) and the `shared` layers above it, never with a `layer`,
 * which exists only in a run. On one suite, `layer` is built with what
 * `shared` provides. Hooks are the suite's too, and see `shared` layers
 * only, as does what makes a dynamic spec.
 *
 * What a suite runs itself, its `shared` layer, its hooks and what makes its
 * dynamic specs, logs to a logger of the suite and writes to a
 * `TestConsole` of the suite, which its hooks can read (`TestLogger.entries`,
 * `TestConsole.logLines`). The logs are recorded on the suite
 * (`TestEvent.SuiteEnded`), those of its `beforeEach` and `afterEach` hooks
 * too, for every test they ran around: none of them is on a test.
 *
 * A service of a `shared` layer that reads the clock when it is called uses
 * the clock of the test calling it; what it does while it is built, such as
 * a fiber it forks, uses the live one. A `shared` layer that provides a
 * clock, a console or a random generator replaces those of every test and
 * hook beneath, which then share it; a `layer` of `TestServices.layer`
 * gives the tests that see it their own again.
 *
 * **Example** (One database for a file, and a fresh app for every test)
 *
 * ```ts
 * import { Context, Effect, Layer } from "effect"
 * import { Test } from "effect/testing"
 *
 * class Database extends Context.Service<Database, { readonly rows: Array<string> }>()("Database") {
 *   static readonly layer = Layer.sync(Database, () => ({ rows: [] }))
 * }
 *
 * class Orders extends Context.Service<Orders, { readonly place: (name: string) => Effect.Effect<void> }>()("Orders") {
 *   static readonly layer = Layer.effect(
 *     Orders,
 *     Effect.map(Effect.service(Database), (db) => ({
 *       place: (name: string) => Effect.sync(() => void db.rows.push(name))
 *     }))
 *   )
 * }
 *
 * export default Test.root({ label: "shop", shared: Database.layer, layer: Orders.layer })(function*() {
 *   yield* Test.beforeEach(Database.use((db) => Effect.sync(() => void (db.rows.length = 0))))
 *
 *   yield* Test.test("places an order")(Orders.use((orders) => orders.place("mug")))
 * })
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SuiteOptions<S extends Layer.Any = never, L extends Layer.Any = never> extends Options<L> {
  readonly shared?: S | undefined
}

// The settings that `options` overrides
const overridesOf = (options: SuiteOptions<any, any>): TestSettings.Overrides => {
  const overrides: { -readonly [K in keyof TestSettings.Overrides]: TestSettings.Overrides[K] } = {}
  if (options.timeout !== undefined) overrides.timeout = Duration.fromInputUnsafe(options.timeout)
  if (options.retries !== undefined) overrides.retries = normalizeCount(options.retries, 0)
  if (options.repeats !== undefined) overrides.repeats = normalizeCount(options.repeats, 1)
  if (options.runs !== undefined) overrides.runs = options.runs
  if (options.shrinks !== undefined) overrides.shrinks = options.shrinks
  if (options.size !== undefined) overrides.size = options.size
  if (options.env !== undefined) overrides.env = options.env
  if (options.seed !== undefined) overrides.seed = options.seed
  if (options.telemetry !== undefined) overrides.telemetry = options.telemetry
  return overrides
}

// `config` with what `options` says applied, after what it says already
const configure = (config: Config, options: SuiteOptions<any, any>): Config => ({
  settings: TestSettings.override(config.settings, overridesOf(options)),
  failing: options.failing ?? config.failing,
  ignore: options.ignore ?? config.ignore,
  concurrency: options.concurrency ?? config.concurrency,
  sequential: options.sequential ?? config.sequential,
  tags: options.tags === undefined ? config.tags : [...config.tags, ...options.tags],
  layer: options.layer ?? config.layer,
  shared: options.shared ?? config.shared,
  hooks: config.hooks
})

const optionsOf = (labelOrOptions: string | SuiteOptions<any, any> | undefined): SuiteOptions<any, any> =>
  labelOrOptions === undefined ? {} : typeof labelOrOptions === "string" ? { label: labelOrOptions } : labelOrOptions

// -----------------------------------------------------------------------------
// Spec
// -----------------------------------------------------------------------------

/**
 * A tree of tests.
 *
 * **Details**
 *
 * `R` is the services its tests need, they and its layers, which a `layer`
 * or a `shared` layer above provides. `S` is the services its suites need
 * themselves, for their hooks, dynamic specs and `shared` layers, which
 * only a `shared` layer above provides. Neither has a `Scope`, which whoever
 * runs a test provides to it.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Spec<R = never, S = never> = Suite<R, S> | Case<R, S> | Dynamic<R, S>

/**
 * A group of specs, under a label when it has one.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Suite<out R = never, out S = never> extends Spec.Proto<R, S> {
  readonly _tag: "Suite"
  readonly label: string | undefined
  readonly children: ReadonlyArray<Spec.Any>
}

/**
 * A test: its label and its body, which runs once each time the test runs.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Case<out R = never, out S = never> extends Spec.Proto<R, S> {
  readonly _tag: "Case"
  readonly label: string
  readonly body: Effect.Effect<void, unknown, any>
}

/**
 * A spec made when the run reaches it, by an `Effect` that runs once, in a
 * `Scope` that stays open until what it made has run: a suite or a test,
 * which takes its place in the tree.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Dynamic<out R = never, out S = never> extends Spec.Proto<R, S> {
  readonly _tag: "Dynamic"
  readonly make: Effect.Effect<Suite<any, any> | Case<any, any>, unknown, any>
}

/**
 * Companion namespace for {@link Spec}.
 *
 * @stability unstable
 * @since 4.3.0
 */
export declare namespace Spec {
  /**
   * What every kind of {@link Spec} shares: the services it needs, its
   * configuration, being pipeable and inspectable, and yielding itself once,
   * so that a block of {@link suite} can yield it, and getting it back.
   *
   * @stability unstable
   * @category models
   * @since 4.3.0
   */
  export interface Proto<out R, out S = never> extends Pipeable.Pipeable, Inspectable.Inspectable {
    readonly [TypeId]: { readonly _R: Types.Covariant<R>; readonly _S: Types.Covariant<S> }
    readonly config: Config
    [Symbol.iterator](): Iterator<Spec<R, S>, Spec<R, S>>
  }

  /**
   * The services a spec needs in every run of its tests.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type Services<T> = T extends Proto<infer R, infer _S> ? R : never

  /**
   * The services a spec needs once, outside every run of its tests.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type SharedServices<T> = T extends Proto<infer _R, infer S> ? S : never

  /**
   * A constraint matching any spec.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type Any = Spec<any, any>
}

/**
 * Checks whether a value is a {@link Spec}.
 *
 * @stability unstable
 * @category guards
 * @since 4.3.0
 */
export const isSpec = (u: unknown): u is Spec<unknown, unknown> => hasSpecBrand(u)

const configJson = (config: Config) => ({
  settings: publicSettings(config.settings),
  ...(config.failing === undefined ? {} : { failing: config.failing }),
  ...(config.ignore === undefined ? {} : { ignore: typeof config.ignore === "boolean" ? config.ignore : "Effect" }),
  ...(config.concurrency === undefined ? {} : { concurrency: config.concurrency }),
  tags: config.tags,
  layer: config.layer !== undefined,
  shared: config.shared !== undefined,
  hooks: config.hooks.map((hook) => hook._tag)
})

const SpecProto = {
  ...Pipeable.Prototype,
  ...Inspectable.BaseProto,
  [TypeId]: { _R: identity, _S: identity },
  [Symbol.iterator](this: Spec.Any) {
    return new SingleShotGen(this)
  },
  toJSON(this: Spec.Any) {
    switch (this._tag) {
      case "Suite":
        return {
          _id: "Spec",
          _tag: this._tag,
          label: this.label,
          config: configJson(this.config),
          children: this.children.map((child) => Inspectable.toJson(child))
        }
      case "Case":
        return { _id: "Spec", _tag: this._tag, label: this.label, config: configJson(this.config) }
      case "Dynamic":
        return { _id: "Spec", _tag: this._tag }
    }
  }
}

const make = <T extends Spec.Any>(
  fields: Omit<T, keyof Spec.Proto<any, any>> & { readonly config: Config },
  site: Error | undefined
): T => Object.assign(Object.create(SpecProto), fields, site === undefined ? undefined : { [Location.siteKey]: site })

// The stack where a spec is declared, read only when a run reports the spec:
// its top frame is this function's, below it those of the
// `Test` function that declares the spec and of the code that called it. Ten
// frames, the default limit, whatever the limit is set to.
const captureSite = (): Error => {
  const limit = getStackTraceLimit()
  if (limit === 10) return new Error()
  setStackTraceLimit(10)
  const site = new Error()
  setStackTraceLimit(limit)
  return site
}

// -----------------------------------------------------------------------------
// Children
// -----------------------------------------------------------------------------

/**
 * What a suite holds: specs, and hooks, which apply to all of its tests.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Child<R = never, S = never> = Spec<R, S> | Hook<S>

/**
 * Companion namespace for {@link Child}.
 *
 * @stability unstable
 * @since 4.3.0
 */
export declare namespace Child {
  /**
   * A constraint matching any child.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type Any = Child<any, any>

  /**
   * The services the tests among children need.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type Services<C> = Spec.Services<C>

  /**
   * The services the suites and hooks among children need themselves.
   *
   * @stability unstable
   * @category utility types
   * @since 4.3.0
   */
  export type SharedServices<C> = Spec.SharedServices<C> | Hook.Services<C>
}

type Children = ReadonlyArray<Child.Any> | (() => Generator<Child.Any, void, never>)

// The labels specs side by side give the suite they are in, in order: a
// suite without a label gives those of its specs, and a dynamic spec none
// until it is made
const labelsOf = (specs: ReadonlyArray<Spec.Any>, labels: Array<string> = []): Array<string> => {
  for (const spec of specs) {
    if (spec._tag === "Case") labels.push(spec.label)
    else if (spec._tag === "Suite") {
      if (spec.label === undefined) labelsOf(spec.children, labels)
      else labels.push(spec.label)
    }
  }
  return labels
}

// The specs and the hooks of a list or of a block, run to its end, in order.
// The labels of the specs must differ, those of suites without a label
// included: a test's labels identify it.
const childrenOf = (
  caller: string,
  children: Children
): { readonly specs: ReadonlyArray<Spec.Any>; readonly hooks: ReadonlyArray<Hook<any>> } => {
  const specs: Array<Spec.Any> = []
  const hooks: Array<Hook<any>> = []
  const add = (value: unknown) => {
    if (isSpec(value)) specs.push(value)
    else if (isHook(value)) hooks.push(value)
    else {
      throw new TypeError(
        `${caller}: a suite holds specs and hooks only, but it was given ${Inspectable.toStringUnknown(value)}`
      )
    }
  }
  if (typeof children !== "function") children.forEach(add)
  else {
    const iterator = children()
    let state = iterator.next()
    while (!state.done) {
      const value = state.value
      add(value)
      // a hook gives back its value, a spec itself
      state = iterator.next((isHook(value) ? value.value : value) as never)
    }
  }
  const seen = new Set<string>()
  for (const label of labelsOf(specs)) {
    if (seen.has(label)) {
      throw new TestFailure.InvalidSpecError({
        rule: "DuplicateLabel",
        message: `${caller}: two specs side by side are labelled ${
          JSON.stringify(label)
        }, but the labels of the specs of a suite must differ, as they identify its tests`
      })
    }
    seen.add(label)
  }
  return { specs, hooks }
}

const makeSuite = (
  options: SuiteOptions<any, any>,
  children: Children,
  site: Error | undefined,
  name = "Test.suite"
): Suite<any, any> => {
  const { hooks, specs } = childrenOf(options.label === undefined ? name : `${name}("${options.label}")`, children)
  return make<Suite<any, any>>({
    _tag: "Suite",
    label: options.label,
    children: specs,
    config: { ...configure(emptyConfig, options), hooks }
  }, site)
}

// -----------------------------------------------------------------------------
// Constructors
// -----------------------------------------------------------------------------

// The services of the effects a generator function yields
type YieldedServices<Eff> = [Eff] extends [never] ? never
  : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R
  : never

// A spec whose tests need `R` in every run, and `S` once, under the layers of
// its options: `L`, built in every run, provides for `R` only, and `SL`,
// built once, for both. `L` is built with what `SL` provides.
type Provided<R, S, SL extends Layer.Any, L extends Layer.Any> = Spec<
  Exclude<Exclude<Exclude<R, Scope.Scope>, Layer.Success<L>> | Layer.Services<L>, Layer.Success<SL>>,
  Exclude<Exclude<S, Scope.Scope>, Layer.Success<SL>> | Layer.Services<SL>
>

/**
 * The body a test of {@link test} takes: an `Effect` or a generator function.
 * `L` is the layer of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface TestBody<L extends Layer.Any = never> {
  <A, E, R>(body: Effect.Effect<A, E, R>): Provided<R, never, never, L>
  <Eff extends Effect.Effect<any, any, any>, AEff>(body: () => Generator<Eff, AEff, never>): Provided<
    YieldedServices<Eff>,
    never,
    never,
    L
  >
}

/**
 * Creates a test from its label, or its options, and then its body: an
 * `Effect` or a generator function.
 *
 * **Details**
 *
 * Each run gets its own `Scope`, test services, layer and fiber, so fibers
 * the body forks end with it. A body that fails, dies or is interrupted fails
 * the test.
 *
 * **Example** (Tests with each kind of body)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.test("an Effect")(Effect.void)
 * Test.test({ label: "a generator function", timeout: "1 second", retries: 2 })(function*() {
 *   yield* Effect.void
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const test = <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>): TestBody<L> => {
  const site = captureSite()
  const options = optionsOf(labelOrOptions) as TestOptions<any>
  return ((body: Effect.Effect<unknown, unknown, any> | (() => Generator<any, unknown, never>)) =>
    make<Case<any, any>>({
      _tag: "Case",
      label: options.label,
      body: Effect.asVoid(Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<any, unknown, never>)),
      config: typeof labelOrOptions === "string" ? emptyConfig : configure(emptyConfig, options)
    }, site)) as TestBody<L>
}

/**
 * Creates a test from its label, or its options, and then a plain or `async`
 * function, and waits for the Promise it returns. A function that throws or
 * rejects fails the test. A `layer` of its options is built around it, as
 * around any test, for what the layer does, such as running live.
 *
 * **Details**
 *
 * The function starts from a microtask of its own, outside any fiber, as a
 * test of a runner that knows nothing of Effect would: code that looks for
 * the current fiber (`Fiber.getCurrent()`) finds none, and an `Effect` it
 * runs (`Effect.runPromise`) sees none of the test's services, such as its
 * `TestClock`. A timeout cannot cancel a plain promise. If it is still
 * pending after the interruption grace period, the file admits no more
 * tests or retries and the runner retires its worker.
 *
 * **Example** (Plain and async tests)
 *
 * ```ts
 * import { Test } from "effect/testing"
 *
 * Test.fn("adds")(() => {
 *   if (1 + 1 !== 2) throw new Error("1 + 1 is not 2")
 * })
 * Test.fn({ label: "fetches", timeout: "1 second" })(async () => {
 *   await Promise.resolve()
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const fn =
  <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>) =>
  <Out extends void | PromiseLike<unknown>>(f: () => Out): Provided<never, never, never, L> =>
    // A plain promise cannot be cancelled. Keep the body fiber alive until
    // it settles so the owning phase can detect work surviving its grace.
    test(labelOrOptions)(Effect.uninterruptible(Effect.promise(() => outsideAnyFiber(f))))

// Calls `f` from a microtask of its own, once the fiber that waits for it has
// suspended, so that no fiber is current while it runs, as in a test runner
// that knows nothing of Effect. What it throws or rejects with rejects.
const outsideAnyFiber = (f: () => unknown): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    queueMicrotask(() => {
      try {
        const out = f()
        if (Predicate.isPromiseLike(out)) out.then(() => resolve(), reject)
        else resolve()
      } catch (error) {
        reject(error)
      }
    })
  })

/**
 * What a suite of {@link suite} takes: a list of specs and hooks, or a block.
 * `S` is the `shared` layer of its options and `L` their `layer`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface SuiteBody<S extends Layer.Any = never, L extends Layer.Any = never> {
  <const C extends ReadonlyArray<Child.Any>>(
    children: C
  ): Provided<Child.Services<C[number]>, Child.SharedServices<C[number]>, S, L>
  <Y extends Child.Any>(
    block: () => Generator<Y, void, never>
  ): Provided<Child.Services<Y>, Child.SharedServices<Y>, S, L>
}

/**
 * Groups specs, from a list or from a block, under a label and with options
 * when given them first.
 *
 * **Details**
 *
 * A list or a block holds the suite's specs, in order, and its hooks
 * ({@link beforeEach}, {@link aroundAll}, …), which apply to every test of
 * the suite wherever they are in it. A block is a generator function that
 * yields them. It runs once, when the suite is
 * built, so the suite is known then, as a list is: values its tests share are
 * its locals, and loops yield a test for each input. What a hook returns is
 * read through what `yield*` on the hook gives back ({@link Hook}). It
 * cannot yield an `Effect`: a suite that needs one to make its tests is made
 * by {@link dynamic}.
 *
 * **Example** (A suite as a list, and as a block)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * const inputs = [1, 2, 3]
 *
 * Test.suite("math")([
 *   Test.beforeEach(Effect.log("starting")),
 *   Test.test("adds")(Effect.void),
 *   ...inputs.map((input) => Test.test(`doubles ${input}`)(Effect.void))
 * ])
 *
 * Test.suite({ label: "math", timeout: "5 seconds" })(function*() {
 *   yield* Test.beforeEach(Effect.log("starting"))
 *
 *   yield* Test.test("adds")(Effect.void)
 *
 *   for (const input of inputs) yield* Test.test(`doubles ${input}`)(Effect.void)
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const suite: {
  <const C extends ReadonlyArray<Child.Any>>(
    children: C
  ): Spec<Child.Services<C[number]>, Child.SharedServices<C[number]>>
  <Y extends Child.Any>(block: () => Generator<Y, void, never>): Spec<Child.Services<Y>, Child.SharedServices<Y>>
  <S extends Layer.Any = never, L extends Layer.Any = never>(
    labelOrOptions: string | SuiteOptions<S, L>
  ): SuiteBody<S, L>
} = (arg: Children | string | SuiteOptions<any, any>): any => {
  const site = captureSite()
  return typeof arg === "function" || Array.isArray(arg)
    ? makeSuite({}, arg as Children, site)
    : (children: Children) => makeSuite(optionsOf(arg as string | SuiteOptions<any, any>), children, site)
}

/**
 * The root suite of a test file, as {@link root} makes it.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Root extends Suite<never, never> {
  readonly [RootTypeId]: typeof RootTypeId
}

/**
 * What {@link root} takes after its options: a list or a block whose specs
 * and hooks need no services but those the layers of the options provide:
 * its tests, those of `S` and `L`; its suites and hooks, those of `S` only.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface RootBody<S extends Layer.Any = never, L extends Layer.Any = never> {
  <const C extends ReadonlyArray<Child<Layer.Success<S> | Layer.Success<L>, Layer.Success<S>>>>(children: C): Root
  <Y extends Child<Layer.Success<S> | Layer.Success<L>, Layer.Success<S>>>(
    block: () => Generator<Y, void, never>
  ): Root
}

/**
 * The root suite of a test file, which it exports as its default export: a
 * {@link suite} of the file's specs and hooks, from a list or a block, under a
 * label and with options when given them first.
 *
 * **Details**
 *
 * A block runs once, when the file is loaded. Every spec and hook of the root
 * must have every service it needs provided, by its own layers or by the
 * layers of the root's options: one that still needs a service is a type
 * error. So is a hook or a dynamic spec that needs a service only a
 * `layer` provides, as a `layer` is the tests' alone; a `shared` layer of
 * the root that needs any service; and a `layer` of the root that needs one
 * its `shared` layer does not provide. The runner reads
 * a file's default export only (`TestLoader.fromModule`), so a file can
 * export anything else.
 *
 * **Example** (A test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export default Test.root({ label: "math", timeout: "5 seconds" })(function*() {
 *   yield* Test.test("adds")(Effect.void)
 *
 *   yield* Test.suite("division")(function*() {
 *     yield* Test.test("by zero")(Effect.void)
 *   })
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const root: {
  <const C extends ReadonlyArray<Child>>(children: C): Root
  <Y extends Child>(block: () => Generator<Y, void, never>): Root
  <
    S extends Layer.Layer<never, any, never> = never,
    L extends Layer.Layer<never, any, Layer.Success<S>> = never
  >(labelOrOptions: string | SuiteOptions<S, L>): RootBody<S, L>
} = (arg: Children | string | SuiteOptions<any, any>): any => {
  const site = captureSite()
  const build = (options: SuiteOptions<any, any>, children: Children): Root =>
    Object.assign(makeSuite(options, children, site, "Test.root"), { [RootTypeId]: RootTypeId }) as Root
  return typeof arg === "function" || Array.isArray(arg)
    ? build({}, arg as Children)
    : (children: Children) => build(optionsOf(arg as string | SuiteOptions<any, any>), children)
}

/**
 * Checks whether a value is the root suite of a test file ({@link root}).
 *
 * @stability unstable
 * @category guards
 * @since 4.3.0
 */
export const isRoot = (u: unknown): u is Root => Predicate.hasProperty(u, RootTypeId)

// What a dynamic spec makes: a suite or a test. Its type is any spec, as the
// constructors return `Spec`; one that makes a dynamic spec fails when it runs
type Made = Spec.Any

type Maker =
  | Effect.Effect<Made, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, Made, never>)

const notMade = (made: unknown) =>
  new Error(
    `Test.dynamic made ${isSpec(made) ? `a ${made._tag}` : typeof made}, but a dynamic spec makes a suite or a test`
  )

/**
 * Creates a spec that an `Effect` or a generator function makes when the run
 * reaches it: a suite or a test, which takes its place in the tree.
 *
 * **Details**
 *
 * It has no label and no options of its own: what it makes has them, and the
 * options of the suites above apply to it. It runs once, as work of the
 * suite it is in: with the live clock, console and random generator, the
 * `shared` layers above it, and the suite's logger, so what it logs is the
 * suite's (`TestEvent.SuiteEnded`), within the suite's `timeout`. What it
 * acquires is released once what it made has run. When it fails, as when it
 * makes another dynamic spec, the suite it is in fails.
 *
 * **Example** (A test for each fixture)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * declare const listFixtures: Effect.Effect<ReadonlyArray<string>>
 *
 * export default Test.root(function*() {
 *   yield* Test.dynamic(function*() {
 *     const names = yield* listFixtures
 *     return Test.suite("fixtures")(names.map((name) => Test.test(name)(Effect.void)))
 *   })
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const dynamic: {
  <M extends Made, E, R>(
    make: Effect.Effect<M, E, R>
  ): Spec<Spec.Services<M>, Exclude<R, Scope.Scope> | Spec.SharedServices<M>>
  <Eff extends Effect.Effect<any, any, any>, M extends Made>(
    make: () => Generator<Eff, M, never>
  ): Spec<Spec.Services<M>, Exclude<YieldedServices<Eff>, Scope.Scope> | Spec.SharedServices<M>>
} = (maker: Maker): any =>
  make<Dynamic<any, any>>({
    _tag: "Dynamic",
    make: Effect.flatMap(
      Effect.isEffect(maker) ? maker : Effect.gen(maker),
      (made) =>
        isSpec(made) && (made._tag === "Suite" || made._tag === "Case")
          ? Effect.succeed(made)
          : Effect.die(notMade(made))
    ),
    config: emptyConfig
  }, captureSite())

/**
 * What {@link prop} takes: the arbitraries and the property they draw values
 * for. `L` is the layer of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface PropBody<L extends Layer.Any = never> {
  <
    const Arbs extends TestProperty.Arbitraries,
    Eff extends Effect.Effect<any, any, any>,
    O extends [options?: TestProperty.PropertyOptions<Arbs, never, unknown, unknown> | undefined]
  >(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    ...options: O
  ): Provided<Requirements<YieldedServices<Eff>, O[0]>, never, never, L>
  <
    const Arbs extends TestProperty.Arbitraries,
    O extends [options?: TestProperty.PropertyOptions<Arbs, never, unknown, unknown> | undefined],
    E = never,
    R = never
  >(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    ...options: O
  ): Provided<Requirements<Inferred<R>, O[0]>, never, never, L>
}

// `R` as inferred from the arguments only: a conditional type is not inferred
// through, so the type a list of specs expects (`Spec<any, any>`) cannot make
// `R` of a property that returns a boolean `any`. `NoInfer` would block that
// too, but keep `Exclude` from distributing over `R`
type Inferred<R> = [R] extends [infer Inferred] ? Inferred : never

/**
 * Creates a test that checks a property with `TestProperty.check`, from its
 * label, or its options, and then its arbitraries and property. `runs`,
 * `shrinks` and `seed` are options. Its samples run in one run of the test,
 * so they share the instance of its layer that run gets.
 *
 * **Example** (A property test)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.prop({ label: "reversing twice is the same", runs: 200 })(
 *   { list: Schema.Array(Schema.Int) },
 *   ({ list }) => [...list].reverse().reverse().join() === list.join()
 * )
 * ```
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export const prop = <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>): PropBody<L> =>
  ((arbitraries: TestProperty.Arbitraries, property: (values: any) => any, options?: TestProperty.Options) =>
    test(labelOrOptions)(TestProperty.check(arbitraries, property, CheckReplay.direct(options ?? {})))) as PropBody<L>

/**
 * Checks a model against generated command sequences. A `layer` on the test is shared by
 * its sequences. A `fixture` passed with the commands is built for each evaluation.
 *
 * @see {@link TestModel.commands}
 * @see {@link TestModel.check}
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export const model = <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>) => {
  function declare<M, R, O extends [options?: TestModel.Options<NoInfer<M>, never, unknown, unknown> | undefined]>(
    sequences: Arbitrary.Arbitrary<TestModel.Commands<M, R>>,
    ...options: O
  ): Provided<Requirements<R, O[0]>, never, never, L>
  function declare<M, R>(
    sequences: Arbitrary.Arbitrary<TestModel.Commands<M, R>>,
    options?: TestModel.Options<NoInfer<M>, never, unknown, unknown>
  ): Spec<any> {
    return test(labelOrOptions)(TestModel.check(sequences, CheckReplay.direct(options ?? {})))
  }
  return declare
}

/**
 * Check concurrent scenarios with independent fixture scopes and exact
 * schedule replay. Use `TestConcurrent.scenarios` or a custom arbitrary.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export const concurrent = <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>) => {
  function declare<M, I, A, E, R, O extends [options?: TestConcurrent.Options<never, unknown, unknown> | undefined]>(
    programs: Arbitrary.Arbitrary<TestConcurrent.Scenario<I>>,
    model: TestConcurrent.Model<M, I, A, E, R>,
    ...options: O
  ): Provided<Requirements<R, O[0]>, never, never, L>
  function declare<M, I, A, E, R>(
    programs: Arbitrary.Arbitrary<TestConcurrent.Scenario<I>>,
    model: TestConcurrent.Model<M, I, A, E, R>,
    options?: TestConcurrent.Options<never, unknown, unknown>
  ): Spec<any> {
    return test(labelOrOptions)(TestConcurrent.check(programs, model, CheckReplay.direct(options ?? {})))
  }
  return declare
}

// -----------------------------------------------------------------------------
// Hooks
// -----------------------------------------------------------------------------

/**
 * What a hook runs: an `Effect`, or a generator function, as the body of a
 * test.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type HookBody =
  | Effect.Effect<unknown, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, unknown, never>)

/**
 * The services a {@link HookBody} needs, other than `Scope`.
 *
 * @stability unstable
 * @category utility types
 * @since 4.3.0
 */
export type HookServices<H> = Exclude<
  H extends Effect.Effect<infer _A, infer _E, infer R> ? R
    : H extends () => Generator<infer Eff, infer _A, infer _N> ? YieldedServices<Eff>
    : never,
  Scope.Scope
>

/**
 * What a {@link HookBody} succeeds with: the success of an `Effect`, or what a
 * generator function returns. It is the value of a hook whose `before` it is
 * ({@link Hook}).
 *
 * @stability unstable
 * @category utility types
 * @since 4.3.0
 */
export type HookSuccess<H> = H extends Effect.Effect<infer A, infer _E, infer _R> ? A
  : H extends () => Generator<infer _Eff, infer A, infer _N> ? A
  : never

const hookEffect = (body: HookBody): Effect.Effect<unknown, unknown, any> =>
  Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<Effect.Effect<any, any, any>, unknown, never>)

const HookProto = {
  [HookTypeId]: { _S: identity, _A: identity },
  [Symbol.iterator](this: Hook<unknown>) {
    return new SingleShotGen(this)
  }
}

// Where a hook's value is read and the hook has not run
const notRun = (hook: Hook<unknown>) =>
  new Error(
    `The value of a Test.${
      hook._tag === "Each" ? "beforeEach/aroundEach" : "beforeAll/aroundAll"
    } hook was read where that hook has not run: it is readable in the tests of the hook's suite and in the hooks that run after it`
  )

// What the hook's `before` returned, from the values of the hooks that have
// run for the current fiber
const hookValue = (hook: Hook<unknown>): Effect.Effect<unknown> =>
  Effect.withFiber((fiber) => {
    const values = fiber.getRef(HookValues.CurrentHookValues)
    return values.has(hook) ? Effect.succeed(values.get(hook)) : Effect.die(notRun(hook))
  })

/**
 * The options of a hook.
 *
 * **Details**
 *
 * - `timeout`: bounds each of `before` and `after` on its own, on the live
 *   clock, instead of the `timeout` of the suite or test it runs for, and
 *   adds itself to that one, so the hook's time is not taken from the rest
 *   of the test's run or of the suite's setup or cleanup. Exceeding it fails
 *   as exceeding that one does (`TestFailure.TimeoutError`, with the same
 *   `phase`). It is the hook's own: no other hook or spec gets it. What the
 *   hook forks with `Effect.forkChild` ends with it.
 *
 * **Example** (A slow cleanup with a timeout of its own)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * declare const dropDatabase: Effect.Effect<void>
 *
 * Test.suite("migrations")(function*() {
 *   yield* Test.afterAll(dropDatabase, { timeout: "1 minute" })
 *
 *   yield* Test.test("applies")(Effect.void)
 * })
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface HookOptions {
  readonly timeout?: Duration.Input | undefined
}

const makeHook = <S, A>(
  _tag: Hook["_tag"],
  before: HookBody,
  after: HookBody,
  options?: HookOptions
): Hook<S, A> => {
  const hook: Hook<S, A> = Object.assign(Object.create(HookProto), {
    _tag,
    before: hookEffect(before),
    after: hookEffect(after),
    timeout: options?.timeout === undefined ? undefined : Duration.fromInputUnsafe(options.timeout)
  })
  return Object.assign(hook, { value: hookValue(hook) as Effect.Effect<A> })
}

/**
 * Runs `before` before every run of each test of the suite it is in and
 * `after` once it ends, however it ends. Each is an `Effect` or a generator
 * function, and `options` may give the hook a `timeout` of its own
 * ({@link HookOptions}).
 *
 * **Details**
 *
 * They run around every run of a test, outside it: with the live clock and
 * random generator, the environment variables of the suite's settings and
 * the `shared` layers of the suite and those above it, never a `layer` or
 * the test services of the run, which are the test's. So they prepare and
 * check what tests share: what `before` puts in a `shared` service, the
 * layers of the run and the test see. When `before` fails, the test fails
 * without running; when `after` fails, the test fails, with the failure of
 * its body too when it failed. The hooks of the outermost suite run first,
 * each suite's in the order they were given, before the layers of the run
 * are built; `after` runs in the reverse order, once they are released.
 * What they log is recorded on the suite, as what its other hooks log.
 *
 * What `before` returns is the hook's value ({@link Hook}), one for every run
 * of each test: that run's test body, its layers, the `beforeEach` hooks
 * after this one and the `after` of every `each` hook of the run read it, and
 * no other run does.
 *
 * @stability unstable
 * @category hooks
 * @since 4.3.0
 */
export const aroundEach = <Before extends HookBody, After extends HookBody>(
  before: Before,
  after: After,
  options?: HookOptions
): Hook<HookServices<Before> | HookServices<After>, HookSuccess<Before>> => makeHook("Each", before, after, options)

/**
 * Runs `effect` before every run of each test of the suite it is in ({@link aroundEach}).
 * When it fails, the test fails without running. What it returns is the
 * hook's value, a fresh one for every run of each test, which the run reads
 * through the hook ({@link Hook}).
 *
 * **Example** (A server for the suite, and a directory for every test)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * declare const startServer: Effect.Effect<{ readonly url: string }>
 * declare const makeTempDir: Effect.Effect<string>
 *
 * export default Test.root("orders")(function*() {
 *   const server = yield* Test.beforeAll(startServer)
 *
 *   const dir = yield* Test.beforeEach(makeTempDir)
 *
 *   yield* Test.test("responds")(function*() {
 *     const { url } = yield* server
 *     const path = yield* dir
 *     yield* Effect.log(url, path)
 *   })
 * })
 * ```
 *
 * @stability unstable
 * @category hooks
 * @since 4.3.0
 */
export const beforeEach = <H extends HookBody>(
  body: H,
  options?: HookOptions
): Hook<HookServices<H>, HookSuccess<H>> => aroundEach(body, HookValues.missingPart, options)

/**
 * Runs `effect` after every run of each test of the suite it is in, however it ends
 * ({@link aroundEach}). When it fails, the test fails: it can check what the
 * test left behind in what the suite shares.
 *
 * **Example** (Checking that no test leaves a connection open)
 *
 * ```ts
 * import { Context, Effect, Layer } from "effect"
 * import { Test } from "effect/testing"
 *
 * class Pool extends Context.Service<Pool, { readonly open: Effect.Effect<number> }>()("Pool") {
 *   static readonly layer = Layer.succeed(Pool, { open: Effect.succeed(0) })
 * }
 *
 * Test.suite({ label: "queries", shared: Pool.layer })(function*() {
 *   yield* Test.afterEach(function*() {
 *     const open = yield* Pool.use((pool) => pool.open)
 *     if (open > 0) throw new Error(`left ${open} connections open`)
 *   })
 *
 *   yield* Test.test("selects")(Effect.void)
 * })
 * ```
 *
 * @stability unstable
 * @category hooks
 * @since 4.3.0
 */
export const afterEach = <H extends HookBody>(body: H, options?: HookOptions): Hook<HookServices<H>, void> =>
  aroundEach(HookValues.missingPart, body, options)

/**
 * Runs `before` once before the tests of the suite it is in, and `after`
 * once they have all run, however they ended. Each is an `Effect` or a
 * generator function, and `options` may give the hook a `timeout` of its own
 * ({@link HookOptions}).
 *
 * **Details**
 *
 * They run when the run reaches the suite and something beneath it is
 * selected, with the live clock and random generator, the environment
 * variables of the suite's settings and the `shared` layers of the suite
 * and those above it, the same instances the tests get, so what `before`
 * puts in one of their services, the tests see. They see no `layer`, which
 * is built in a run of a test. When `before` fails, every test beneath
 * fails without running; when `after` fails, the suite fails. An outer
 * suite's run first, and its `after` last. What they log is recorded on the
 * suite.
 *
 * What `before` returns is the hook's value ({@link Hook}), the one instance
 * for the suite: every test beneath reads it, as do the hooks, layers and
 * dynamic specs beneath, the `beforeAll` hooks after this one and the
 * `after` of the suite's `all` hooks.
 *
 * @stability unstable
 * @category hooks
 * @since 4.3.0
 */
export const aroundAll = <Before extends HookBody, After extends HookBody>(
  before: Before,
  after: After,
  options?: HookOptions
): Hook<HookServices<Before> | HookServices<After>, HookSuccess<Before>> => makeHook("All", before, after, options)

/**
 * Runs `effect` once before the tests of the suite it is in
 * ({@link aroundAll}). What it returns is the hook's value, the one instance
 * every test beneath reads through the hook ({@link Hook}, {@link beforeEach}).
 *
 * @stability unstable
 * @category hooks
 * @since 4.3.0
 */
export const beforeAll = <H extends HookBody>(
  body: H,
  options?: HookOptions
): Hook<HookServices<H>, HookSuccess<H>> => aroundAll(body, HookValues.missingPart, options)

/**
 * Runs `effect` once after the tests of the suite it is in have all run
 * ({@link aroundAll}). When it fails, the suite fails.
 *
 * @stability unstable
 * @category hooks
 * @since 4.3.0
 */
export const afterAll = <H extends HookBody>(body: H, options?: HookOptions): Hook<HookServices<H>, void> =>
  aroundAll(HookValues.missingPart, body, options)

// -----------------------------------------------------------------------------
// Running
// -----------------------------------------------------------------------------

/**
 * Runs specs in this process and returns what they reported, as data
 * (`TestReport.Report`): the tree as it ran, with each test's status and
 * result and each suite's failure and output, and the events of the run.
 *
 * **Details**
 *
 * It runs them as `TestExecutor.run` does, with the same options, and needs
 * what they need. `onEvent` sees each event as it happens. `TestReport`
 * reads the report: `summarize` counts what passed and failed, and `test`
 * and `suite` find a node. A standalone dynamic spec runs in an unlabelled
 * root suite so the maker can report failures even after its child ends.
 *
 * **Example** (Running a spec)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 * import { TestReport } from "effect/testing/runner"
 *
 * const program = Effect.gen(function*() {
 *   const report = yield* Test.run(Test.suite("math")([
 *     Test.test("adds")(Effect.void),
 *     Test.test("divides")(Effect.fail("not a number"))
 *   ]))
 *   TestReport.summarize(report).failed // => 1
 *   TestReport.test(report, ["math", "divides"])?.status // => "failed"
 * })
 * ```
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const run = <S extends TestExecutor.Specs>(
  specs: S,
  options?: TestExecutor.RunOptions & TestExecutor.ServicesOptions & TestExecutor.FileOptions & {
    readonly onEvent?: ((event: TestEvent.Event) => Effect.Effect<void>) | undefined
  }
): Effect.Effect<TestReport.Report, never, TestExecutor.SpecsServices<S>> =>
  Effect.suspend(() => {
    const events: Array<TestEvent.Event> = []
    const onEvent = options?.onEvent
    return Effect.andThen(
      TestExecutor.run(specs, {
        ...options,
        onEvent: (event) => {
          events.push(event)
          return onEvent === undefined ? Effect.void : onEvent(event)
        }
      }),
      Effect.sync(() => Fold.fromEvents(events))
    )
  })
