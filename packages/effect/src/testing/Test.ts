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
 * @since 4.1.8
 */
import type * as Arbitrary from "../Arbitrary.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import { identity } from "../Function.ts"
import * as Inspectable from "../Inspectable.ts"
import type * as Layer from "../Layer.ts"
import * as Pipeable from "../Pipeable.ts"
import * as Predicate from "../Predicate.ts"
import type * as Scope from "../Scope.ts"
import type * as Types from "../Types.ts"
import { SingleShotGen } from "../Utils.ts"
import type * as TestEvent from "./TestEvent.ts"
import * as TestExecutor from "./TestExecutor.ts"
import * as TestProperty from "./TestProperty.ts"
import * as TestReport from "./TestReport.ts"
import * as TestSettings from "./TestSettings.ts"

const TypeId = "~effect/testing/Test/Spec"

const HookTypeId = "~effect/testing/Test/Hook"

const RootTypeId = "~effect/testing/Test/Root"

const InvalidSpecMarker = "~effect/testing/TestFailure/InvalidSpec"

const markInvalidSpec = <E extends Error>(
  error: E,
  payload: {
    readonly rule: "SuiteChild" | "DynamicResult"
    readonly given: string
    readonly site?: Error | undefined
  }
): E => {
  Object.defineProperty(error, InvalidSpecMarker, {
    value: payload,
    enumerable: false,
    configurable: true
  })
  return error
}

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
 * them; tags, layers and hooks add up, from the outermost.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Config {
  readonly settings: TestSettings.Overrides
  readonly failing: boolean | undefined
  readonly ignore: boolean | Effect.Effect<boolean, unknown> | undefined
  readonly concurrency: Types.Concurrency | undefined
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
 * suite.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Hook<out S = never> {
  readonly [HookTypeId]: { readonly _S: Types.Covariant<S> }
  readonly _tag: "Each" | "All"
  readonly before: Effect.Effect<unknown, unknown, any>
  readonly after: Effect.Effect<unknown, unknown, any>
  [Symbol.iterator](): Iterator<Hook<S>, void>
}

/**
 * Companion namespace for {@link Hook}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Hook {
  /**
   * The services a hook needs, which `shared` layers provide.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<H> = H extends Hook<infer S> ? S : never
}

/**
 * Checks whether a value is a {@link Hook}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isHook = (u: unknown): u is Hook<unknown> => Predicate.hasProperty(u, HookTypeId)

const emptyConfig: Config = {
  settings: {},
  failing: undefined,
  ignore: undefined,
  concurrency: undefined,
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
 *   (`retries: Infinity` runs a test until it passes).
 * - `failing`: each test is expected to fail. It passes when it fails,
 *   timing out included, and fails when it passes.
 * - `ignore`: each test is ignored, or, given an `Effect`, ignored when it
 *   succeeds with `true`; it runs once per test, with the live services, and
 *   when it fails, the test fails.
 * - `concurrency`: how many children of a suite run at once.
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
 * @since 4.1.8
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
  readonly failing?: boolean | undefined
  readonly ignore?: boolean | Effect.Effect<boolean, unknown> | undefined
  readonly concurrency?: number | "unbounded" | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly layer?: L | undefined
}

/**
 * {@link Options} of a test, whose label is required.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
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
 * @since 4.1.8
 */
export interface SuiteOptions<S extends Layer.Any = never, L extends Layer.Any = never> extends Options<L> {
  readonly shared?: S | undefined
}

// The settings that `options` overrides
const overridesOf = (options: SuiteOptions<any, any>): TestSettings.Overrides => {
  const overrides: { -readonly [K in keyof TestSettings.Overrides]: TestSettings.Overrides[K] } = {}
  if (options.timeout !== undefined) overrides.timeout = Duration.fromInputUnsafe(options.timeout)
  if (options.retries !== undefined) overrides.retries = Math.max(0, Math.floor(options.retries))
  if (options.repeats !== undefined) overrides.repeats = Math.max(1, Math.floor(options.repeats))
  if (options.runs !== undefined) overrides.runs = options.runs
  if (options.shrinks !== undefined) overrides.shrinks = options.shrinks
  if (options.size !== undefined) overrides.size = options.size
  if (options.env !== undefined) overrides.env = options.env
  if (options.seed !== undefined) overrides.seed = options.seed
  return overrides
}

// `config` with what `options` says applied, after what it says already
const configure = (config: Config, options: SuiteOptions<any, any>): Config => ({
  settings: TestSettings.override(config.settings, overridesOf(options)),
  failing: options.failing ?? config.failing,
  ignore: options.ignore ?? config.ignore,
  concurrency: options.concurrency ?? config.concurrency,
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
 * @since 4.1.8
 */
export type Spec<R = never, S = never> = Suite<R, S> | Case<R, S> | Dynamic<R, S>

/**
 * A group of specs, under a label when it has one.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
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
 * @since 4.1.8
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
 * @since 4.1.8
 */
export interface Dynamic<out R = never, out S = never> extends Spec.Proto<R, S> {
  readonly _tag: "Dynamic"
  readonly make: Effect.Effect<Suite<any, any> | Case<any, any>, unknown, any>
}

/**
 * Companion namespace for {@link Spec}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Spec {
  /**
   * What every kind of {@link Spec} shares: the services it needs, its
   * configuration, being pipeable and inspectable, and yielding itself once,
   * so that a block of {@link suite} can yield it, and getting it back.
   *
   * @stability unstable
   * @category models
   * @since 4.1.8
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
   * @since 4.1.8
   */
  export type Services<T> = T extends Proto<infer R, infer _S> ? R : never

  /**
   * The services a spec needs once, outside every run of its tests.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type SharedServices<T> = T extends Proto<infer _R, infer S> ? S : never

  /**
   * A constraint matching any spec.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Any = Spec<any, any>
}

/**
 * Checks whether a value is a {@link Spec}.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isSpec = (u: unknown): u is Spec<unknown, unknown> => Predicate.hasProperty(u, TypeId)

const configJson = (config: Config) => ({
  settings: config.settings,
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

const make = <T extends Spec.Any>(fields: Omit<T, keyof Spec.Proto<any, any>> & { readonly config: Config }): T =>
  Object.assign(Object.create(SpecProto), fields)

// -----------------------------------------------------------------------------
// Children
// -----------------------------------------------------------------------------

/**
 * What a suite holds: specs, and hooks, which apply to all of its tests.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Child<R = never, S = never> = Spec<R, S> | Hook<S>

/**
 * Companion namespace for {@link Child}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Child {
  /**
   * A constraint matching any child.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Any = Child<any, any>

  /**
   * The services the tests among children need.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<C> = Spec.Services<C>

  /**
   * The services the suites and hooks among children need themselves.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type SharedServices<C> = Spec.SharedServices<C> | Hook.Services<C>
}

type Children = ReadonlyArray<Child.Any> | (() => Generator<Child.Any, void, never>)

// The specs and the hooks of a list or of a block, run to its end, in order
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
      const given = Inspectable.toStringUnknown(value)
      throw markInvalidSpec(
        new TypeError(`${caller}: a suite holds specs and hooks only, but it was given ${given}`),
        { rule: "SuiteChild", given }
      )
    }
  }
  if (typeof children !== "function") {
    children.forEach(add)
    return { specs, hooks }
  }
  const iterator = children()
  let state = iterator.next()
  while (!state.done) {
    add(state.value)
    state = iterator.next(state.value as never)
  }
  return { specs, hooks }
}

const makeSuite = (options: SuiteOptions<any, any>, children: Children, name = "Test.suite"): Suite<any, any> => {
  const { hooks, specs } = childrenOf(options.label === undefined ? name : `${name}("${options.label}")`, children)
  return make<Suite<any, any>>({
    _tag: "Suite",
    label: options.label,
    children: specs,
    config: { ...configure(emptyConfig, options), hooks }
  })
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
 * @since 4.1.8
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
 * @since 4.1.8
 */
export const test = <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>): TestBody<L> => {
  const options = optionsOf(labelOrOptions) as TestOptions<any>
  return ((body: Effect.Effect<unknown, unknown, any> | (() => Generator<any, unknown, never>)) =>
    make<Case<any, any>>({
      _tag: "Case",
      label: options.label,
      body: Effect.asVoid(Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<any, unknown, never>)),
      config: configure(emptyConfig, options)
    })) as TestBody<L>
}

/**
 * Creates a test from its label, or its options, and then a plain or `async`
 * function, and waits for the Promise it returns. A function that throws or
 * rejects fails the test. A `layer` of its options is built around it, as
 * around any test, for what the layer does, such as running live.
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
 * @since 4.1.8
 */
export const fn =
  <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>) =>
  <Out extends void | PromiseLike<unknown>>(f: () => Out): Provided<never, never, never, L> =>
    test(labelOrOptions)(Effect.suspend(() => {
      const out = f()
      return Predicate.isPromiseLike(out) ? Effect.asVoid(Effect.promise(() => out)) : Effect.void
    }))

/**
 * What a suite of {@link suite} takes: a list of specs and hooks, or a block.
 * `S` is the `shared` layer of its options and `L` their `layer`.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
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
 * its locals, and loops yield a test for each input. It cannot yield an
 * `Effect`: a suite that needs one to make its tests is made by {@link dynamic}.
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
 * @since 4.1.8
 */
export const suite: {
  <const C extends ReadonlyArray<Child.Any>>(
    children: C
  ): Spec<Child.Services<C[number]>, Child.SharedServices<C[number]>>
  <Y extends Child.Any>(block: () => Generator<Y, void, never>): Spec<Child.Services<Y>, Child.SharedServices<Y>>
  <S extends Layer.Any = never, L extends Layer.Any = never>(
    labelOrOptions: string | SuiteOptions<S, L>
  ): SuiteBody<S, L>
} = (arg: Children | string | SuiteOptions<any, any>): any =>
  typeof arg === "function" || Array.isArray(arg)
    ? makeSuite({}, arg as Children)
    : (children: Children) => makeSuite(optionsOf(arg as string | SuiteOptions<any, any>), children)

/**
 * The root suite of a test file, as {@link root} makes it.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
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
 * @since 4.1.8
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
 * @since 4.1.8
 */
export const root: {
  <const C extends ReadonlyArray<Child>>(children: C): Root
  <Y extends Child>(block: () => Generator<Y, void, never>): Root
  <
    S extends Layer.Layer<never, any, never> = never,
    L extends Layer.Layer<never, any, Layer.Success<S>> = never
  >(labelOrOptions: string | SuiteOptions<S, L>): RootBody<S, L>
} = (arg: Children | string | SuiteOptions<any, any>): any => {
  const build = (options: SuiteOptions<any, any>, children: Children): Root =>
    Object.assign(makeSuite(options, children, "Test.root"), { [RootTypeId]: RootTypeId }) as Root
  return typeof arg === "function" || Array.isArray(arg)
    ? build({}, arg as Children)
    : (children: Children) => build(optionsOf(arg as string | SuiteOptions<any, any>), children)
}

/**
 * Checks whether a value is the root suite of a test file ({@link root}).
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isRoot = (u: unknown): u is Root => Predicate.hasProperty(u, RootTypeId)

// What a dynamic spec makes: a suite or a test. Its type is any spec, as the
// constructors return `Spec`; one that makes a dynamic spec fails when it runs
type Made = Spec.Any

type Maker =
  | Effect.Effect<Made, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, Made, never>)

const notMade = (made: unknown, site: Error) => {
  const given = isSpec(made) ? `a ${made._tag}` : Inspectable.toStringUnknown(made)
  return markInvalidSpec(
    new Error(
      `Test.dynamic made ${isSpec(made) ? `a ${made._tag}` : typeof made}, but a dynamic spec makes a suite or a test`
    ),
    { rule: "DynamicResult", given, site }
  )
}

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
 * @since 4.1.8
 */
export const dynamic: {
  <M extends Made, E, R>(
    make: Effect.Effect<M, E, R>
  ): Spec<Spec.Services<M>, Exclude<R, Scope.Scope> | Spec.SharedServices<M>>
  <Eff extends Effect.Effect<any, any, any>, M extends Made>(
    make: () => Generator<Eff, M, never>
  ): Spec<Spec.Services<M>, Exclude<YieldedServices<Eff>, Scope.Scope> | Spec.SharedServices<M>>
} = (maker: Maker): any => {
  const site = new Error()
  return make<Dynamic<any, any>>({
    _tag: "Dynamic",
    make: Effect.flatMap(
      Effect.isEffect(maker) ? maker : Effect.gen(maker),
      (made) =>
        isSpec(made) && (made._tag === "Suite" || made._tag === "Case")
          ? Effect.succeed(made)
          : Effect.die(notMade(made, site))
    ),
    config: emptyConfig
  })
}

/**
 * What {@link prop} takes: the arbitraries and the property they draw values
 * for. `L` is the layer of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface PropBody<L extends Layer.Any = never> {
  <const Arbs extends TestProperty.Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Provided<YieldedServices<Eff>, never, never, L>
  <const Arbs extends TestProperty.Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Provided<Inferred<R>, never, never, L>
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
 * @since 4.1.8
 */
export const prop = <L extends Layer.Any = never>(labelOrOptions: string | TestOptions<L>): PropBody<L> =>
  ((arbitraries: TestProperty.Arbitraries, property: (values: any) => any, options?: Arbitrary.CheckOptions) =>
    test(labelOrOptions)(TestProperty.check(arbitraries, property, options))) as PropBody<L>

// -----------------------------------------------------------------------------
// Hooks
// -----------------------------------------------------------------------------

/**
 * What a hook runs: an `Effect`, or a generator function, as the body of a
 * test.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type HookBody =
  | Effect.Effect<unknown, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, unknown, never>)

/**
 * The services a {@link HookBody} needs, other than `Scope`.
 *
 * @stability unstable
 * @category utility types
 * @since 4.1.8
 */
export type HookServices<H> = Exclude<
  H extends Effect.Effect<infer _A, infer _E, infer R> ? R
    : H extends () => Generator<infer Eff, infer _A, infer _N> ? YieldedServices<Eff>
    : never,
  Scope.Scope
>

const hookEffect = (body: HookBody): Effect.Effect<unknown, unknown, any> =>
  Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<Effect.Effect<any, any, any>, unknown, never>)

const HookProto = {
  [HookTypeId]: { _S: identity },
  [Symbol.iterator](this: Hook<unknown>) {
    return new SingleShotGen(this)
  }
}

const makeHook = <S>(_tag: Hook["_tag"], before: HookBody, after: HookBody): Hook<S> =>
  Object.assign(Object.create(HookProto), { _tag, before: hookEffect(before), after: hookEffect(after) })

/**
 * Runs `before` before every run of each test of the suite it is in and
 * `after` once it ends, however it ends. Each is an `Effect` or a generator
 * function.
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
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const aroundEach = <Before extends HookBody, After extends HookBody>(
  before: Before,
  after: After
): Hook<HookServices<Before> | HookServices<After>> => makeHook("Each", before, after)

/**
 * Runs `effect` before every run of each test of the suite it is in ({@link aroundEach}).
 * When it fails, the test fails without running.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const beforeEach = <H extends HookBody>(body: H): Hook<HookServices<H>> => aroundEach(body, Effect.void)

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
 * @since 4.1.8
 */
export const afterEach = <H extends HookBody>(body: H): Hook<HookServices<H>> => aroundEach(Effect.void, body)

/**
 * Runs `before` once before the tests of the suite it is in, and `after`
 * once they have all run, however they ended. Each is an `Effect` or a
 * generator function.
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
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const aroundAll = <Before extends HookBody, After extends HookBody>(
  before: Before,
  after: After
): Hook<HookServices<Before> | HookServices<After>> => makeHook("All", before, after)

/**
 * Runs `effect` once before the tests of the suite it is in
 * ({@link aroundAll}).
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const beforeAll = <H extends HookBody>(body: H): Hook<HookServices<H>> => aroundAll(body, Effect.void)

/**
 * Runs `effect` once after the tests of the suite it is in have all run
 * ({@link aroundAll}). When it fails, the suite fails.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const afterAll = <H extends HookBody>(body: H): Hook<HookServices<H>> => aroundAll(Effect.void, body)

// -----------------------------------------------------------------------------
// Running
// -----------------------------------------------------------------------------

/**
 * Runs specs in this process and returns what they reported, as data
 * (`TestReport.Report`): the tree as it ran, with each test's result and
 * each suite's failure and output, and the summary.
 *
 * **Details**
 *
 * It runs them as `TestExecutor.run` does, with the same options, and needs
 * what they need. `onEvent` sees each event as it happens.
 *
 * **Example** (Running a spec)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestReport } from "effect/testing"
 *
 * const program = Effect.gen(function*() {
 *   const report = yield* Test.run(Test.suite("math")([
 *     Test.test("adds")(Effect.void),
 *     Test.test("divides")(Effect.fail("not a number"))
 *   ]))
 *   report.summary.failed // => 1
 *   TestReport.test(report, ["math", "divides"])?.result?._tag // => "Failed"
 * })
 * ```
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const run = <S extends TestExecutor.Specs>(
  specs: S,
  options?: TestExecutor.RunOptions & TestExecutor.ServicesOptions & {
    readonly onEvent?: ((event: TestEvent.Event) => Effect.Effect<void>) | undefined
  }
): Effect.Effect<TestReport.Report, never, TestExecutor.SpecsServices<S>> =>
  Effect.suspend(() => {
    const events: Array<TestEvent.Event> = []
    const onEvent = options?.onEvent
    return Effect.map(
      TestExecutor.run(specs, {
        ...options,
        onEvent: (event) => {
          events.push(event)
          return onEvent === undefined ? Effect.void : onEvent(event)
        }
      }),
      () => TestReport.fromEvents(events)
    )
  })
