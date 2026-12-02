/**
 * Declares tests as a tree of specs: suites that group tests, and tests. A
 * spec is data: each suite and test carries its configuration, given as
 * options (its settings, tags and layer) and as hooks, and `TestExecutor`
 * resolves what applies to each test, the nearest winning, and runs it.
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
 *   yield* Test.suite({ label: "math", timeout: "5 seconds" })(function*() {
 *     yield* Test.test("adds")(function*() {
 *       if (1 + 1 !== 2) throw new Error("expected 2")
 *     })
 *
 *     yield* Test.test({ label: "flaky", retries: 2 })(Effect.void)
 *   })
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

const ItemTypeId = "~effect/testing/Test/Item"

const RegisteredTypeId = "~effect/testing/Test/Registered"

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

/**
 * What a suite or a test says about the tests it holds: its settings, tags
 * and layer, from its options, and its hooks.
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
  readonly hooks: ReadonlyArray<Hook>
}

/**
 * What runs around the tests beneath a suite or test.
 *
 * **Details**
 *
 * - `Each`: `before` runs before every run of each test and `after` once it
 *   ends, however it ends ({@link aroundEach}).
 * - `All`: `before` runs once before the tests of a suite and `after` once
 *   they have all run ({@link aroundAll}).
 *
 * When `before` fails, the tests it is before fail without running; when
 * `after` fails, the test fails, or for `All` the suite.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Hook {
  readonly _tag: "Each" | "All"
  readonly before: Effect.Effect<unknown, unknown, any>
  readonly after: Effect.Effect<unknown, unknown, any>
}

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
 * - `layer`: each run of each test gets its own instance of it, and so do
 *   the hooks of the suite and the dynamic suites beneath. It removes what it
 *   provides from the services the spec needs.
 *
 * The nearest suite or test that sets a setting, `failing`, `ignore` or
 * `concurrency` wins; tags and layers add up, from the outermost.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Options<ROut = never, E = never, RIn = never> {
  readonly label?: string | undefined
  readonly timeout?: Duration.Input | undefined
  readonly retries?: number | undefined
  readonly repeats?: number | undefined
  readonly runs?: number | undefined
  readonly shrinks?: number | undefined
  readonly size?: number | undefined
  readonly env?: Readonly<Record<string, string | null>> | undefined
  readonly live?: boolean | undefined
  readonly seed?: number | undefined
  readonly failing?: boolean | undefined
  readonly ignore?: boolean | Effect.Effect<boolean, unknown> | undefined
  readonly concurrency?: number | "unbounded" | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly layer?: Layer.Layer<ROut, E, RIn> | undefined
}

/**
 * {@link Options} of a test, whose label is required.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestOptions<ROut = never, E = never, RIn = never> extends Options<ROut, E, RIn> {
  readonly label: string
}

// The settings that `options` overrides
const overridesOf = (options: Options<any, any, any>): TestSettings.Overrides => {
  const overrides: { -readonly [K in keyof TestSettings.Overrides]: TestSettings.Overrides[K] } = {}
  if (options.timeout !== undefined) overrides.timeout = Duration.fromInputUnsafe(options.timeout)
  if (options.retries !== undefined) overrides.retries = Math.max(0, Math.floor(options.retries))
  if (options.repeats !== undefined) overrides.repeats = Math.max(1, Math.floor(options.repeats))
  if (options.runs !== undefined) overrides.runs = options.runs
  if (options.shrinks !== undefined) overrides.shrinks = options.shrinks
  if (options.size !== undefined) overrides.size = options.size
  if (options.env !== undefined) overrides.env = options.env
  if (options.live !== undefined) overrides.live = options.live
  if (options.seed !== undefined) overrides.seed = options.seed
  return overrides
}

// `config` with what `options` says applied, after what it says already
const configure = (config: Config, options: Options<any, any, any>): Config => ({
  settings: TestSettings.override(config.settings, overridesOf(options)),
  failing: options.failing ?? config.failing,
  ignore: options.ignore ?? config.ignore,
  concurrency: options.concurrency ?? config.concurrency,
  tags: options.tags === undefined ? config.tags : [...config.tags, ...options.tags],
  layer: options.layer ?? config.layer,
  hooks: config.hooks
})

const optionsOf = (labelOrOptions: string | Options<any, any, any> | undefined): Options<any, any, any> =>
  labelOrOptions === undefined ? {} : typeof labelOrOptions === "string" ? { label: labelOrOptions } : labelOrOptions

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
  readonly children: ReadonlyArray<Spec<any>>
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
  readonly make: Effect.Effect<Spec<any>, unknown, any>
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
  [Symbol.iterator](this: Spec<unknown>) {
    return new SingleShotGen(this)
  },
  toJSON(this: Spec<unknown>) {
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

const make = <S extends Spec<any>>(fields: Omit<S, keyof Spec.Proto<any>> & { readonly config: Config }): S =>
  Object.assign(Object.create(SpecProto), fields)

// The same spec with its configuration changed by `f`
const withConfig = <S extends Spec<any>>(self: S, f: (config: Config) => Config): S =>
  Object.assign(Object.create(SpecProto), self, { config: f(self.config) })

// -----------------------------------------------------------------------------
// Items: configuration a pipe applies and a block yields
// -----------------------------------------------------------------------------

/**
 * A hook of a suite or a test, as a value ({@link beforeEach},
 * {@link aroundAll}, …).
 *
 * **Details**
 *
 * An item is applied with `pipe`, to the spec it is piped onto, or yielded
 * in a block of {@link suite} or {@link register}, to that suite, wherever it
 * is yielded. It adds the services it needs (`RReq`).
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Item<out RReq = never> {
  <R>(self: Spec<R>): Spec<R | RReq>
  readonly [ItemTypeId]: { readonly _R: Types.Covariant<RReq> }
  [Symbol.iterator](): Iterator<Item<RReq>, void>
}

/**
 * Companion namespace for {@link Item}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Item {
  /**
   * The services an item needs.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<I> = I extends Item<infer R> ? R : never
}

const isItem = (u: unknown): u is Item<unknown> => Predicate.hasProperty(u, ItemTypeId)

// What each item does to the configuration it is applied to
const updates = new WeakMap<Item<any>, (config: Config) => Config>()

const makeItem = <RReq = never>(update: (config: Config) => Config): Item<RReq> => {
  const item = ((self: Spec<any>) => withConfig(self, update)) as unknown as Item<RReq>
  updates.set(item, update)
  return Object.assign(item, {
    [ItemTypeId]: { _R: identity },
    [Symbol.iterator]() {
      return new SingleShotGen(item)
    }
  })
}

const hook = <RReq>(hook: Hook): Item<RReq> => makeItem((config) => ({ ...config, hooks: [...config.hooks, hook] }))

// -----------------------------------------------------------------------------
// Blocks
// -----------------------------------------------------------------------------

/**
 * Companion namespace for the blocks of {@link suite} and {@link register}.
 *
 * @stability unstable
 * @since 4.1.8
 */
export declare namespace Block {
  /**
   * What a block can yield: specs and items.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Yieldable = Spec.Any | Item<any>

  /**
   * The services of what a block yields.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<Y> = Spec.Services<Y> | Item.Services<Y>
}

type Children = ReadonlyArray<Spec.Any> | (() => Generator<Block.Yieldable, void, never>)

// The specs of a list or of a block, run to its end, and the configuration
// the items it yielded apply, in order
const childrenOf = (
  caller: string,
  children: Children
): { readonly specs: ReadonlyArray<Spec.Any>; readonly update: (config: Config) => Config } => {
  if (typeof children !== "function") return { specs: children, update: identity }
  const specs: Array<Spec.Any> = []
  const updated: Array<(config: Config) => Config> = []
  const iterator = children()
  let state = iterator.next()
  while (!state.done) {
    const value: unknown = state.value
    if (isSpec(value)) {
      specs.push(value)
      state = iterator.next(value as never)
    } else if (isItem(value)) {
      updated.push(updates.get(value)!)
      state = iterator.next()
    } else {
      throw new TypeError(
        `${caller}: a block yields specs and items only, but it yielded ${Inspectable.toStringUnknown(value)}`
      )
    }
  }
  return { specs, update: (config) => updated.reduce((config, update) => update(config), config) }
}

const makeSuite = (options: Options<any, any, any>, children: Children): Suite<any> => {
  const { specs, update } = childrenOf(
    options.label === undefined ? "Test.suite" : `Test.suite("${options.label}")`,
    children
  )
  return make<Suite<any>>({
    _tag: "Suite",
    label: options.label,
    children: specs,
    config: update(configure(emptyConfig, options))
  })
}

// -----------------------------------------------------------------------------
// Constructors
// -----------------------------------------------------------------------------

// The services of the effects a generator function yields
type YieldedServices<Eff> = [Eff] extends [never] ? never
  : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R
  : never

// What a spec needs when its layer provides `ROut` and needs `RIn`
type Provided<R, ROut, RIn> = Exclude<Exclude<R, Scope.Scope>, ROut> | RIn

/**
 * The body a test of {@link test} takes: an `Effect` or a generator function.
 * `ROut` and `RIn` are what the layer of its options provides and needs.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestBody<ROut = never, RIn = never> {
  <A, E, R>(body: Effect.Effect<A, E, R>): Spec<Provided<R, ROut, RIn>>
  <Eff extends Effect.Effect<any, any, any>, AEff>(
    body: () => Generator<Eff, AEff, never>
  ): Spec<Provided<YieldedServices<Eff>, ROut, RIn>>
}

/**
 * Creates a test from its label, or its options, and then its body: an
 * `Effect` or a generator function.
 *
 * **Details**
 *
 * Each run gets its own `Scope`, services, layers and fiber, so fibers the
 * body forks end with it. A body that fails, dies or is interrupted fails the
 * test.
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
export const test = <ROut = never, E = never, RIn = never>(
  labelOrOptions: string | TestOptions<ROut, E, RIn>
): TestBody<ROut, RIn> => {
  const options = optionsOf(labelOrOptions) as TestOptions<any, any, any>
  return ((body: Effect.Effect<unknown, unknown, any> | (() => Generator<any, unknown, never>)) =>
    make<Case<any>>({
      _tag: "Case",
      label: options.label,
      body: Effect.asVoid(typeof body === "function" ? Effect.gen(body) : body),
      config: configure(emptyConfig, options)
    })) as TestBody<ROut, RIn>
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
 * What a suite of {@link suite} takes: a list of specs, or a block. `ROut`
 * and `RIn` are what the layer of its options provides and needs.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface SuiteBody<ROut = never, RIn = never> {
  <const S extends ReadonlyArray<Spec.Any>>(children: S): Spec<Provided<Spec.Services<S[number]>, ROut, RIn>>
  <Y extends Block.Yieldable>(block: () => Generator<Y, void, never>): Spec<Provided<Block.Services<Y>, ROut, RIn>>
}

/**
 * Groups specs, from a list or from a block, under a label and with options
 * when given them first.
 *
 * **Details**
 *
 * A block is a generator function that yields the suite's specs, in order,
 * and its hooks ({@link beforeEach}, {@link aroundAll}, …), which apply to
 * the whole suite wherever they are yielded. It runs once, when the suite is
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
  <const S extends ReadonlyArray<Spec.Any>>(children: S): Spec<Spec.Services<S[number]>>
  <Y extends Block.Yieldable>(block: () => Generator<Y, void, never>): Spec<Block.Services<Y>>
  <ROut = never, E = never, RIn = never>(labelOrOptions: string | Options<ROut, E, RIn>): SuiteBody<ROut, RIn>
} = (arg: Children | string | Options<any, any, any>): any =>
  typeof arg === "function" || Array.isArray(arg)
    ? makeSuite({}, arg as Children)
    : (children: Children) => makeSuite(optionsOf(arg as string | Options<any, any, any>), children)

/**
 * The specs of a test file, as {@link register} makes them.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Registered extends Suite<never> {
  readonly [RegisteredTypeId]: typeof RegisteredTypeId
}

/**
 * What {@link register} takes: a block whose specs and hooks need no
 * services but those the layer of its options provides.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface RegisterBody<ROut = never> {
  <Y extends Spec<ROut> | Item<ROut>>(block: () => Generator<Y, void, never>): Registered
}

/**
 * Registers the specs of a test file, which it exports as its default export,
 * with options for all of them when given them first.
 *
 * **Details**
 *
 * The block yields the file's specs and hooks, as a block of {@link suite}
 * does, and runs once, when the file is loaded. Each spec it yields must have
 * every service it needs provided, by its own layers or by the layer of the
 * options: one that still needs a service is a type error. The runner reads a
 * file's default export only (`TestLoader.fromModule`), so a file can export
 * anything else.
 *
 * **Example** (A test file)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export default Test.register(function*() {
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
export const register: {
  <Y extends Spec<never> | Item<never>>(block: () => Generator<Y, void, never>): Registered
  <ROut = never, E = never>(options: Omit<Options<ROut, E, never>, "label">): RegisterBody<ROut>
} = (arg: (() => Generator<Block.Yieldable, void, never>) | Options<any, any, any>): any => {
  const build = (options: Options<any, any, any>, block: () => Generator<Block.Yieldable, void, never>): Registered => {
    const { specs, update } = childrenOf("Test.register", block)
    return make<Registered>({
      _tag: "Suite",
      label: undefined,
      children: specs,
      config: update(configure(emptyConfig, options)),
      [RegisteredTypeId]: RegisteredTypeId
    })
  }
  return typeof arg === "function" ?
    build({}, arg) :
    (block: () => Generator<Block.Yieldable, void, never>) => build({ ...arg, label: undefined }, block)
}

/**
 * Checks whether a value is the specs of a test file ({@link register}).
 *
 * @stability unstable
 * @category guards
 * @since 4.1.8
 */
export const isRegistered = (u: unknown): u is Registered => Predicate.hasProperty(u, RegisteredTypeId)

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
 * one spec or an iterable of specs. `ROut` and `RIn` are what the layer of
 * its options provides and needs.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface DynamicBody<ROut = never, RIn = never> {
  <S extends Made, E, R>(make: Effect.Effect<S, E, R>): Spec<Provided<R | MadeServices<S>, ROut, RIn>>
  <Eff extends Effect.Effect<any, any, any>, S extends Made>(
    make: () => Generator<Eff, S, never>
  ): Spec<Provided<YieldedServices<Eff> | MadeServices<S>, ROut, RIn>>
}

const makeDynamic = (options: Options<any, any, any>, maker: Maker): Dynamic<any> =>
  make<Dynamic<any>>({
    _tag: "Dynamic",
    label: options.label,
    make: Effect.map(
      typeof maker === "function" ? Effect.gen(maker) : maker,
      (made): Spec<any> => isSpec(made) ? made : makeSuite({}, Array.from(made))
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
 * It runs once, with the live services and its own instance of the layers of
 * the suites above it, in a `Scope` that stays open until what it made has
 * run. What it makes takes its place in the tree, its tests are discovered
 * then (`TestEvent.Discovered`), and the configuration above it applies to
 * them. When it fails, the suite fails.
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
  <S extends Made, E, R>(make: Effect.Effect<S, E, R>): Spec<Exclude<R, Scope.Scope> | MadeServices<S>>
  <Eff extends Effect.Effect<any, any, any>, S extends Made>(
    make: () => Generator<Eff, S, never>
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope> | MadeServices<S>>
  <ROut = never, E = never, RIn = never>(labelOrOptions: string | Options<ROut, E, RIn>): DynamicBody<ROut, RIn>
} = (arg: Maker | string | Options<any, any, any>): any =>
  typeof arg === "function" || Effect.isEffect(arg)
    ? makeDynamic({}, arg as Maker)
    : (maker: Maker) => makeDynamic(optionsOf(arg as string | Options<any, any, any>), maker)

/**
 * What {@link prop} takes: the arbitraries and the property they draw values
 * for. `ROut` and `RIn` are what the layer of its options provides and needs.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface PropBody<ROut = never, RIn = never> {
  <const Arbs extends TestProperty.Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Spec<Provided<YieldedServices<Eff>, ROut, RIn>>
  <const Arbs extends TestProperty.Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Spec<Provided<NoInfer<R>, ROut, RIn>>
}

/**
 * Creates a test that checks a property with `TestProperty.check`, from its
 * label, or its options, and then its arbitraries and property. `runs`,
 * `shrinks` and `seed` are options.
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
export const prop = <ROut = never, E = never, RIn = never>(
  labelOrOptions: string | TestOptions<ROut, E, RIn>
): PropBody<ROut, RIn> =>
  ((arbitraries: TestProperty.Arbitraries, property: (values: any) => any, options?: Arbitrary.CheckOptions) =>
    test(labelOrOptions)(TestProperty.check(arbitraries, property, options))) as PropBody<ROut, RIn>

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
  typeof body === "function" ? Effect.gen(body) : body

/**
 * Runs `before` before every run of each test beneath and `after` once it
 * ends, however it ends. Each is an `Effect` or a generator function.
 *
 * **Details**
 *
 * When `before` fails, the test fails without running; when `after` fails,
 * the test fails, with the failure of its body too when it failed. Hooks run
 * after the layer of the suite or test they are on, the outermost first, and
 * in the order they were given; `after` runs in the reverse order, before the
 * layers are released.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const aroundEach = <Before extends HookBody, After extends HookBody>(
  before: Before,
  after: After
): Item<HookServices<Before> | HookServices<After>> =>
  hook({ _tag: "Each", before: hookEffect(before), after: hookEffect(after) })

/**
 * Runs `effect` before every run of each test beneath ({@link aroundEach}).
 * When it fails, the test fails without running.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const beforeEach = <H extends HookBody>(body: H): Item<HookServices<H>> => aroundEach(body, Effect.void)

/**
 * Runs `effect` after every run of each test beneath, however it ends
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
export const afterEach = <H extends HookBody>(body: H): Item<HookServices<H>> => aroundEach(Effect.void, body)

/**
 * Runs `before` once before the tests of the suite it is on, and `after`
 * once they have all run, however they ended. Each is an `Effect` or a
 * generator function.
 *
 * **Details**
 *
 * They run when the run reaches the suite and something beneath it is
 * selected, with the live services and their own instance of the layers of
 * the suite and those above it: they share nothing with the tests but what
 * they do outside, such as a schema they create. When `before` fails, every
 * test beneath fails without running; when `after` fails, the suite fails.
 * An outer suite's run first, and its `after` last.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const aroundAll = <Before extends HookBody, After extends HookBody>(
  before: Before,
  after: After
): Item<HookServices<Before> | HookServices<After>> =>
  hook({ _tag: "All", before: hookEffect(before), after: hookEffect(after) })

/**
 * Runs `effect` once before the tests of the suite it is on
 * ({@link aroundAll}).
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const beforeAll = <H extends HookBody>(body: H): Item<HookServices<H>> => aroundAll(body, Effect.void)

/**
 * Runs `effect` once after the tests of the suite it is on have all run
 * ({@link aroundAll}). When it fails, the suite fails.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const afterAll = <H extends HookBody>(body: H): Item<HookServices<H>> => aroundAll(Effect.void, body)
