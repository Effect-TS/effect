/**
 * Declares tests as a tree of specs: suites that group tests, and tests. A
 * spec is data: each suite and test carries its configuration, given as
 * options (its settings, tags and layers) and as hooks, and `TestExecutor`
 * resolves what applies to each test, the nearest winning, and runs it.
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
import * as TestProperty from "./TestProperty.ts"
import * as TestSettings from "./TestSettings.ts"

const TypeId = "~effect/testing/Test/Spec"

const HookTypeId = "~effect/testing/Test/Hook"

const RootTypeId = "~effect/testing/Test/Root"

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

/**
 * What a suite or a test says about the tests it holds: its settings, tags
 * and layer, from its options, and, for a suite, its hooks.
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
 * wherever it is in it. It sees the layers of that suite and of those above
 * it, never the layer of a test, so only they provide what it needs. When
 * `before` fails, the tests it is before fail without running; when `after`
 * fails, the test fails, or for `All` the suite.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Hook<out R = never> {
  readonly [HookTypeId]: { readonly _R: Types.Covariant<R> }
  readonly _tag: "Each" | "All"
  readonly before: Effect.Effect<unknown, unknown, any>
  readonly after: Effect.Effect<unknown, unknown, any>
  [Symbol.iterator](): Iterator<Hook<R>, void>
}

/**
 * Companion namespace for {@link Hook}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Hook {
  /**
   * The services a hook needs.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<H> = H extends Hook<infer R> ? R : never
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
 * - `layer`: a layer that provides services to what is beneath, and lives
 *   as long as the suite or test it is on:
 *   - on a suite or a dynamic suite, it is built once, when the run reaches
 *     it, with the live clock, console and random generator, and released
 *     once everything beneath has run: its tests, each of their runs, and its
 *     hooks and dynamic suites share it;
 *   - on a test, it is built for each run of the test, with the run's test
 *     services, and only the test sees it.
 *
 * A layer removes what it provides from the services the spec needs, and it
 * is built with the layers above it, so it can need what they provide. A
 * test sees its test services, the layers of the suites above it over them,
 * from the outermost, and its own layer over all of them: the nearest layer
 * that provides a service wins. A test that needs an instance of its own of
 * a service gets it from its own layer: give the layer to each test that
 * needs it.
 *
 * Tests run with their test services, and a suite's layer is built with the
 * live clock, console and random generator, unless a layer provides others:
 * a layer of `TestServices.live` runs what sees it on the live ones.
 *
 * - On a suite, `layer: TestServices.live`: the tests beneath and their hooks
 *   run live.
 * - On a test, `layer: TestServices.live`: the test runs live, its hooks not.
 * - On a test, `Layer.provideMerge(Db.layer, TestServices.live)`: `Db` is
 *   built on the live clock, and the test runs live too.
 * - On a test, `Layer.provide(Db.layer, TestServices.live)`: only `Db` is
 *   built on the live clock.
 *
 * A suite's layer that provides a clock, a console or a random generator
 * replaces those of every test beneath, which then share it: provide one
 * that a suite's layer is built with by `Layer.provide`, not
 * `Layer.provideMerge`, to keep it to that layer.
 *
 * The nearest suite or test that sets a setting, `failing`, `ignore` or
 * `concurrency` wins; tags and layers add up, from the outermost.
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

// The settings that `options` overrides
const overridesOf = (options: Options<any>): TestSettings.Overrides => {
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
const configure = (config: Config, options: Options<any>): Config => ({
  settings: TestSettings.override(config.settings, overridesOf(options)),
  failing: options.failing ?? config.failing,
  ignore: options.ignore ?? config.ignore,
  concurrency: options.concurrency ?? config.concurrency,
  tags: options.tags === undefined ? config.tags : [...config.tags, ...options.tags],
  layer: options.layer ?? config.layer,
  hooks: config.hooks
})

const optionsOf = (labelOrOptions: string | Options<any> | undefined): Options<any> =>
  labelOrOptions === undefined ? {} : typeof labelOrOptions === "string" ? { label: labelOrOptions } : labelOrOptions

// -----------------------------------------------------------------------------
// Spec
// -----------------------------------------------------------------------------

/**
 * A tree of tests.
 *
 * **Details**
 *
 * `R` is the services its tests, hooks, dynamic suites and layers need,
 * which a layer above provides. It has no `Scope`, which whoever runs a test
 * provides to it.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Spec<R = never> = Suite<R> | Case<R> | Dynamic<R>

/**
 * A group of specs, under a label when it has one.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Suite<out R = never> extends Spec.Proto<R> {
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
export interface Case<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Case"
  readonly label: string
  readonly body: Effect.Effect<void, unknown, any>
}

/**
 * A spec made when the run reaches it, by an `Effect` that runs once, in a
 * `Scope` that stays open until what it made has run. What it makes takes its
 * place in the tree, under its label when it has one.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Dynamic<out R = never> extends Spec.Proto<R> {
  readonly _tag: "Dynamic"
  readonly label: string | undefined
  readonly make: Effect.Effect<Spec.Any, unknown, any>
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
  export interface Proto<out R> extends Pipeable.Pipeable, Inspectable.Inspectable {
    readonly [TypeId]: { readonly _R: Types.Covariant<R> }
    readonly config: Config
    [Symbol.iterator](): Iterator<Spec<R>, Spec<R>>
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

const configJson = (config: Config) => ({
  settings: config.settings,
  ...(config.failing === undefined ? {} : { failing: config.failing }),
  ...(config.ignore === undefined ? {} : { ignore: typeof config.ignore === "boolean" ? config.ignore : "Effect" }),
  ...(config.concurrency === undefined ? {} : { concurrency: config.concurrency }),
  tags: config.tags,
  layer: config.layer !== undefined,
  hooks: config.hooks.map((hook) => hook._tag)
})

const SpecProto = {
  ...Pipeable.Prototype,
  ...Inspectable.BaseProto,
  [TypeId]: { _R: identity },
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
      case "Dynamic":
        return { _id: "Spec", _tag: this._tag, label: this.label, config: configJson(this.config) }
    }
  }
}

const make = <S extends Spec.Any>(fields: Omit<S, keyof Spec.Proto<any>> & { readonly config: Config }): S =>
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
export type Child<R = never> = Spec<R> | Hook<R>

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
  export type Any = Child<any>

  /**
   * The services children need.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<C> = Spec.Services<C> | Hook.Services<C>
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
      throw new TypeError(
        `${caller}: a suite holds specs and hooks only, but it was given ${Inspectable.toStringUnknown(value)}`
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

const makeSuite = (options: Options<any>, children: Children, name = "Test.suite"): Suite<any> => {
  const { hooks, specs } = childrenOf(options.label === undefined ? name : `${name}("${options.label}")`, children)
  return make<Suite<any>>({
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

// A spec that needs `R`, but what the layer `L` of its options provides, and
// what `L` needs
type Provided<R, L extends Layer.Any> = Spec<Exclude<Exclude<R, Scope.Scope>, Layer.Success<L>> | Layer.Services<L>>

/**
 * The body a test of {@link test} takes: an `Effect` or a generator function.
 * `L` is the layer of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestBody<L extends Layer.Any = never> {
  <A, E, R>(body: Effect.Effect<A, E, R>): Provided<R, L>
  <Eff extends Effect.Effect<any, any, any>, AEff>(body: () => Generator<Eff, AEff, never>): Provided<
    YieldedServices<Eff>,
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
    make<Case<any>>({
      _tag: "Case",
      label: options.label,
      body: Effect.asVoid(Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<any, unknown, never>)),
      config: configure(emptyConfig, options)
    })) as TestBody<L>
}

/**
 * Creates a test from its label, or its options, and then a plain or `async`
 * function, and waits for the Promise it returns. A function that throws or
 * rejects fails the test.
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
  (labelOrOptions: string | TestOptions) => <Out extends void | PromiseLike<unknown>>(f: () => Out): Spec<never> =>
    test(labelOrOptions)(Effect.suspend(() => {
      const out = f()
      return Predicate.isPromiseLike(out) ? Effect.asVoid(Effect.promise(() => out)) : Effect.void
    }))

/**
 * What a suite of {@link suite} takes: a list of specs and hooks, or a block.
 * `L` is the layer of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface SuiteBody<L extends Layer.Any = never> {
  <const C extends ReadonlyArray<Child.Any>>(children: C): Provided<Child.Services<C[number]>, L>
  <Y extends Child.Any>(block: () => Generator<Y, void, never>): Provided<Child.Services<Y>, L>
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
 * `Effect`: a suite that needs one to make its tests is {@link dynamic}.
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
  <const C extends ReadonlyArray<Child.Any>>(children: C): Spec<Child.Services<C[number]>>
  <Y extends Child.Any>(block: () => Generator<Y, void, never>): Spec<Child.Services<Y>>
  <L extends Layer.Any = never>(labelOrOptions: string | Options<L>): SuiteBody<L>
} = (arg: Children | string | Options<any>): any =>
  typeof arg === "function" || Array.isArray(arg)
    ? makeSuite({}, arg as Children)
    : (children: Children) => makeSuite(optionsOf(arg as string | Options<any>), children)

/**
 * The root suite of a test file, as {@link root} makes it.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Root extends Suite<never> {
  readonly [RootTypeId]: typeof RootTypeId
}

/**
 * What {@link root} takes after its options: a list or a block whose specs
 * and hooks need no services but those the layer `L` of the options provides.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface RootBody<L extends Layer.Any = never> {
  <const C extends ReadonlyArray<Child<Layer.Success<L>>>>(children: C): Root
  <Y extends Child<Layer.Success<L>>>(block: () => Generator<Y, void, never>): Root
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
 * layer of the root's options: one that still needs a service is a type
 * error, and so is a root layer that needs any. The runner reads a file's
 * default export only
 * (`TestLoader.fromModule`), so a file can export anything else.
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
  <L extends Layer.Layer<any, any, never> = never>(labelOrOptions: string | Options<L>): RootBody<L>
} = (arg: Children | string | Options<any>): any => {
  const build = (options: Options<any>, children: Children): Root =>
    Object.assign(makeSuite(options, children, "Test.root"), { [RootTypeId]: RootTypeId }) as Root
  return typeof arg === "function" || Array.isArray(arg)
    ? build({}, arg as Children)
    : (children: Children) => build(optionsOf(arg as string | Options<any>), children)
}

/**
 * Checks whether a value is the root suite of a test file ({@link root}).
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isRoot = (u: unknown): u is Root => Predicate.hasProperty(u, RootTypeId)

// What a dynamic spec makes: one spec, or an iterable of specs
type Made = Spec.Any | Iterable<Spec.Any>

// The services of what a dynamic spec makes
type MadeServices<S> = S extends Spec.Any ? Spec.Services<S>
  : S extends Iterable<infer X> ? Spec.Services<X>
  : never

type Maker =
  | Effect.Effect<Made, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, Made, never>)

/**
 * What {@link dynamic} takes: an `Effect` or a generator function that makes
 * one spec or an iterable of specs. `L` is the layer of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface DynamicBody<L extends Layer.Any = never> {
  <M extends Made, E, R>(make: Effect.Effect<M, E, R>): Provided<R | MadeServices<M>, L>
  <Eff extends Effect.Effect<any, any, any>, M extends Made>(
    make: () => Generator<Eff, M, never>
  ): Provided<YieldedServices<Eff> | MadeServices<M>, L>
}

const makeDynamic = (options: Options<any>, maker: Maker): Dynamic<any> =>
  make<Dynamic<any>>({
    _tag: "Dynamic",
    label: options.label,
    make: Effect.map(
      Effect.isEffect(maker) ? maker : Effect.gen(maker),
      (made): Spec.Any => isSpec(made) ? made : makeSuite({}, Array.from(made))
    ),
    config: configure(emptyConfig, options)
  })

/**
 * Creates a spec that an `Effect` or a generator function makes when the run
 * reaches it, under a label and with options when given them first: one spec,
 * or an iterable of specs, which form a group.
 *
 * **Details**
 *
 * It runs once, with the live clock, console and random generator and the
 * layers of the suites above it and its own, which what it makes shares, in
 * a `Scope` that stays open until what it made has run. What it makes takes its place in
 * the tree, its tests are discovered then (`TestEvent.Discovered`), and the
 * configuration above it applies to them. When it fails, the suite fails.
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
 *   yield* Test.dynamic("fixtures")(function*() {
 *     const names = yield* listFixtures
 *     return names.map((name) => Test.test(name)(Effect.void))
 *   })
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const dynamic: {
  <M extends Made, E, R>(make: Effect.Effect<M, E, R>): Spec<Exclude<R, Scope.Scope> | MadeServices<M>>
  <Eff extends Effect.Effect<any, any, any>, M extends Made>(
    make: () => Generator<Eff, M, never>
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope> | MadeServices<M>>
  <L extends Layer.Any = never>(labelOrOptions: string | Options<L>): DynamicBody<L>
} = (arg: Maker | string | Options<any>): any =>
  typeof arg === "function" || Effect.isEffect(arg)
    ? makeDynamic({}, arg as Maker)
    : (maker: Maker) => makeDynamic(optionsOf(arg as string | Options<any>), maker)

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
  ): Provided<YieldedServices<Eff>, L>
  <const Arbs extends TestProperty.Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Provided<NoInfer<R>, L>
}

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
  [HookTypeId]: { _R: identity },
  [Symbol.iterator](this: Hook<unknown>) {
    return new SingleShotGen(this)
  }
}

const makeHook = <R>(_tag: Hook["_tag"], before: HookBody, after: HookBody): Hook<R> =>
  Object.assign(Object.create(HookProto), { _tag, before: hookEffect(before), after: hookEffect(after) })

/**
 * Runs `before` before every run of each test of the suite it is in and
 * `after` once it ends, however it ends. Each is an `Effect` or a generator
 * function.
 *
 * **Details**
 *
 * They run in the test's scope, with its test services and the layers of the
 * suite and those above it, never the test's own layer, which only the test
 * sees. When `before` fails, the test fails without running; when `after`
 * fails, the test fails, with the failure of its body too when it failed.
 * The hooks of the outermost suite run first, each suite's in the order
 * they were given, and the test's layer is built after them; `after` runs
 * in the reverse order, once the test's layer is released.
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
 * test left behind.
 *
 * **Example** (Checking that no test logged a warning)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestLogger } from "effect/testing"
 *
 * Test.suite("quiet")(function*() {
 *   yield* Test.afterEach(function*() {
 *     const entries = yield* TestLogger.entries
 *     if (entries.some((entry) => entry.level === "Warn")) throw new Error("logged a warning")
 *   })
 *
 *   yield* Test.test("adds")(Effect.void)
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
 * selected, with the live clock, console and random generator and the
 * layers of the suite and those above it, the same instances the tests get,
 * so what `before` puts in one of their services, the tests see. When
 * `before` fails, every test beneath fails without running; when `after` fails, the suite fails.
 * An outer suite's run first, and its `after` last.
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
