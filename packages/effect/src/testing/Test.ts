/**
 * Declares tests as a tree of specs: suites that group tests, and tests. A
 * spec is data: each suite and test carries its configuration (its settings,
 * tags, layers and hooks), and `TestExecutor` resolves what applies to each
 * test, the nearest winning, and runs it.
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
 * What a suite or a test says about the tests it holds: settings, tags, the
 * layers each test gets, and the hooks around each test.
 *
 * **Details**
 *
 * The configuration of every suite above a test applies to it, the nearest
 * winning: a setting, `failing`, `ignore` and `concurrency` are those of the
 * nearest that sets them; tags, layers and hooks add up, from the outermost.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Config {
  readonly settings: TestSettings.Overrides
  readonly failing: boolean | undefined
  readonly ignore: boolean | undefined
  readonly concurrency: Types.Concurrency | undefined
  readonly tags: ReadonlyArray<string>
  readonly layers: ReadonlyArray<Layer.Layer<any, any, any>>
  readonly hooks: ReadonlyArray<Hook>
}

/**
 * What runs around each test beneath a suite or test, every time it runs.
 *
 * **Details**
 *
 * - `Around`: `before` runs before the test and `after` once it ends, however
 *   it ends ({@link aroundEach}). When `before` fails, the test fails.
 * - `Verify`: `check` runs after the test passes; when it fails, the test
 *   fails ({@link verify}).
 * - `When`: the test runs only when `condition` holds, and is ignored
 *   otherwise ({@link when}).
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Hook =
  | {
    readonly _tag: "Around"
    readonly before: Effect.Effect<unknown, unknown, any>
    readonly after: Effect.Effect<unknown, never, any>
  }
  | { readonly _tag: "Verify"; readonly check: Effect.Effect<unknown, unknown, any> }
  | { readonly _tag: "When"; readonly condition: Effect.Effect<boolean, unknown, any> }

const emptyConfig: Config = {
  settings: {},
  failing: undefined,
  ignore: undefined,
  concurrency: undefined,
  tags: [],
  layers: [],
  hooks: []
}

/**
 * The label of a suite or test, or its label and configuration as data.
 *
 * **Details**
 *
 * The settings are those of `TestSettings`, with `timeout` as a
 * `Duration.Input`. `failing` expects each test to fail, `ignore` keeps it
 * from running, `concurrency` is how many children of a suite run at once,
 * and `tags` tag each test. The nearest suite or test that sets them wins.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Options {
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
  readonly ignore?: boolean | undefined
  readonly concurrency?: number | "unbounded" | undefined
  readonly tags?: ReadonlyArray<string> | undefined
}

/**
 * {@link Options} of a test, whose label is required.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestOptions extends Options {
  readonly label: string
}

// The settings that `options` overrides
const overridesOf = (options: Options): TestSettings.Overrides => {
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
const configure = (config: Config, options: Options): Config => ({
  settings: TestSettings.override(config.settings, overridesOf(options)),
  failing: options.failing ?? config.failing,
  ignore: options.ignore ?? config.ignore,
  concurrency: options.concurrency ?? config.concurrency,
  tags: options.tags === undefined ? config.tags : [...config.tags, ...options.tags],
  layers: config.layers,
  hooks: config.hooks
})

const optionsOf = (labelOrOptions: string | Options | undefined): Options =>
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
  ...(config.ignore === undefined ? {} : { ignore: config.ignore }),
  ...(config.concurrency === undefined ? {} : { concurrency: config.concurrency }),
  tags: config.tags,
  layers: config.layers.length,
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
 * Configuration of a suite or a test, as a value: settings, tags and hooks.
 *
 * **Details**
 *
 * An item is applied with `pipe`, to the spec it is piped onto, or yielded
 * in a block of {@link suite} or {@link register}, to that suite, wherever it
 * is yielded. It only adds the services it needs (`RReq`); {@link provide},
 * which removes services, is not an item and is piped.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Item<out RReq = never> {
  <R>(self: Spec<R>): Spec<R | RReq>
  readonly [ItemTypeId]: { readonly _R: Types.Covariant<RReq> }
  readonly update: (config: Config) => Config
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

const makeItem = <RReq = never>(update: (config: Config) => Config): Item<RReq> => {
  const item = ((self: Spec<any>) => withConfig(self, update)) as unknown as Item<RReq>
  return Object.assign(item, {
    [ItemTypeId]: { _R: identity },
    update,
    [Symbol.iterator]() {
      return new SingleShotGen(item)
    }
  })
}

const setting = (options: Options): Item => makeItem((config) => configure(config, options))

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
  const updates: Array<(config: Config) => Config> = []
  const iterator = children()
  let state = iterator.next()
  while (!state.done) {
    const value: unknown = state.value
    if (isSpec(value)) {
      specs.push(value)
      state = iterator.next(value as never)
    } else if (isItem(value)) {
      updates.push(value.update)
      state = iterator.next()
    } else {
      throw new TypeError(
        `${caller}: a block yields specs and items only, but it yielded ${Inspectable.toStringUnknown(value)}`
      )
    }
  }
  return { specs, update: (config) => updates.reduce((config, update) => update(config), config) }
}

const makeSuite = (options: Options, children: Children): Suite<any> => {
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

/**
 * The body a test of {@link test} takes: an `Effect` or a generator function.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestBody {
  <A, E, R>(body: Effect.Effect<A, E, R>): Spec<Exclude<R, Scope.Scope>>
  <Eff extends Effect.Effect<any, any, any>, AEff>(
    body: () => Generator<Eff, AEff, never>
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope>>
}

/**
 * Creates a test from its label, or its label and configuration, and then its
 * body: an `Effect` or a generator function.
 *
 * **Details**
 *
 * Each run gets its own `Scope`, services and fiber, so fibers the body forks
 * end with it. A body that fails, dies or is interrupted fails the test.
 *
 * **Example** (Tests with each kind of body)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.test("an Effect")(Effect.void)
 * Test.test({ label: "a generator function", timeout: "1 second" })(function*() {
 *   yield* Effect.void
 * })
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const test = (labelOrOptions: string | TestOptions): TestBody => {
  const options = optionsOf(labelOrOptions) as TestOptions
  return ((body: Effect.Effect<unknown, unknown, any> | (() => Generator<any, unknown, never>)) =>
    make<Case<any>>({
      _tag: "Case",
      label: options.label,
      body: Effect.asVoid(typeof body === "function" ? Effect.gen(body) : body),
      config: configure(emptyConfig, options)
    })) as TestBody
}

/**
 * Creates a test from its label, or its label and configuration, and then a
 * plain or `async` function, and waits for the Promise it returns. A function
 * that throws or rejects fails the test.
 *
 * **Example** (Plain and async tests)
 *
 * ```ts
 * import { Test } from "effect/testing"
 *
 * Test.fn("adds")(() => {
 *   if (1 + 1 !== 2) throw new Error("1 + 1 is not 2")
 * })
 * Test.fn("fetches")(async () => {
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
 * What a suite of {@link suite} takes: a list of specs, or a block.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface SuiteBody {
  <const S extends ReadonlyArray<Spec.Any>>(children: S): Spec<Spec.Services<S[number]>>
  <Y extends Block.Yieldable>(block: () => Generator<Y, void, never>): Spec<Block.Services<Y>>
}

/**
 * Groups specs, from a list or from a block, under a label and with
 * configuration when given them first.
 *
 * **Details**
 *
 * A block is a generator function that yields the suite's specs, in order,
 * and items that configure it: settings, tags and hooks, which apply to the
 * whole suite wherever they are yielded. It runs once, when the suite is
 * built, so the suite is known then, as a list is: values its tests share are
 * its locals, and loops yield a test for each input. It cannot yield an
 * `Effect`: a suite that needs one to make its tests is {@link dynamic}.
 * Layers are given with {@link provide}, on `pipe`.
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
  (labelOrOptions: string | Options): SuiteBody
} = (arg: Children | string | Options): any =>
  typeof arg === "function" || Array.isArray(arg)
    ? makeSuite({}, arg as Children)
    : (children: Children) => makeSuite(optionsOf(arg as string | Options), children)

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
 * What {@link register} takes: a block whose specs and items need no
 * services.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface RegisterBody {
  <Y extends Spec<never> | Item<never>>(block: () => Generator<Y, void, never>): Registered
}

/**
 * Registers the specs of a test file, which it exports as its default export,
 * with configuration for all of them when given it first.
 *
 * **Details**
 *
 * The block yields the file's specs and items, as a block of {@link suite}
 * does, and runs once, when the file is loaded. Each spec it yields must
 * provide every service it needs: one that still needs a service is a type
 * error. The runner reads a file's default export only (`TestLoader.fromModule`),
 * so a file can export anything else.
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
  (options: Omit<Options, "label">): RegisterBody
} = (arg: (() => Generator<Block.Yieldable, void, never>) | Options): any => {
  const build = (options: Options, block: () => Generator<Block.Yieldable, void, never>): Registered => {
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
 * one spec or an iterable of specs.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface DynamicBody {
  <S extends Made, E, R>(make: Effect.Effect<S, E, R>): Spec<Exclude<R, Scope.Scope> | MadeServices<S>>
  <Eff extends Effect.Effect<any, any, any>, S extends Made>(
    make: () => Generator<Eff, S, never>
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope> | MadeServices<S>>
}

const makeDynamic = (options: Options, maker: Maker): Dynamic<any> =>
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
 * reaches it, under a label and with configuration when given them first: one
 * spec, or an iterable of specs, which form a group.
 *
 * **Details**
 *
 * It runs once, with the live services and the layers of the suites above
 * it, in a `Scope` that stays open until what it made has run. What it makes
 * takes its place in the tree, its tests are discovered then
 * (`TestEvent.Discovered`), and the configuration above it applies to them.
 * When it fails, the suite fails.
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
  (labelOrOptions: string | Options): DynamicBody
} = (arg: Maker | string | Options): any =>
  typeof arg === "function" || Effect.isEffect(arg)
    ? makeDynamic({}, arg as Maker)
    : (maker: Maker) => makeDynamic(optionsOf(arg as string | Options), maker)

/**
 * What {@link prop} takes: the arbitraries and the property they draw values
 * for.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface PropBody {
  <const Arbs extends TestProperty.Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Spec<Exclude<YieldedServices<Eff>, Scope.Scope>>
  <const Arbs extends TestProperty.Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Spec<Exclude<NoInfer<R>, Scope.Scope>>
}

/**
 * Creates a test that checks a property with `TestProperty.check`, from its
 * label, or its label and configuration, and then its arbitraries and
 * property. `runs`, `shrinks` and `seed` are settings, given as options.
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
export const prop = (labelOrOptions: string | TestOptions): PropBody =>
  ((arbitraries: TestProperty.Arbitraries, property: (values: any) => any, options?: Arbitrary.CheckOptions) =>
    test(labelOrOptions)(TestProperty.check(arbitraries, property, options))) as PropBody

// -----------------------------------------------------------------------------
// Settings and tags
// -----------------------------------------------------------------------------

/**
 * Sets the longest a single run of each test beneath may take, in real time.
 *
 * **Details**
 *
 * The setting nearest to a test wins over its suite's and its run's
 * (`TestSettings`). When it passes, the run fails at once with a
 * `TimeoutError`, and the body finishes interrupting in the background.
 * `Duration.infinity` means no timeout.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const timeout = (duration: Duration.Input): Item => setting({ timeout: duration })

/**
 * Sets how many more times each test beneath runs after it fails.
 *
 * **Details**
 *
 * The setting nearest to a test wins over its suite's and its run's
 * (`TestSettings`). Each run starts with a fresh `Scope`, services, layers
 * and hooks, and the result keeps what the deciding run recorded. Retries are
 * counted in `TestAnnotation.retried`.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const retries = (count: number): Item => setting({ retries: count })

/**
 * Sets how many times in a row each test beneath has to pass.
 *
 * **Details**
 *
 * The setting nearest to a test wins over its suite's and its run's
 * (`TestSettings`). Each run starts afresh, as a retry does, and extra runs
 * are counted in `TestAnnotation.repeated`.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const repeats = (count: number): Item => setting({ repeats: count })

/**
 * Runs each test beneath again until it passes: {@link retries} without a
 * limit. A {@link timeout} limits each run, not all of them.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const eventually: Item = retries(Infinity)

/**
 * Sets how many values the property checks of each test beneath try
 * (`TestProperty.check`).
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const runs = (count: number): Item => setting({ runs: count })

/**
 * Sets how many times the property checks of each test beneath shrink a
 * failing value (`TestProperty.check`).
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const shrinks = (count: number): Item => setting({ shrinks: count })

/**
 * Sets environment variables for each test beneath, which it reads through
 * `Config`, over those of its suite, its run and the process, one variable at
 * a time. `null` unsets a variable.
 *
 * **Example** (Variables for a test)
 *
 * ```ts
 * import { Config } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.test("reads its region")(function*() {
 *   if ((yield* Config.String("REGION")) !== "eu") throw new Error("wrong region")
 * }).pipe(Test.env({ REGION: "eu" }))
 * ```
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const env = (variables: Readonly<Record<string, string | null>>): Item => setting({ env: variables })

/**
 * Seeds the random generator of each test beneath (`TestRandom`), so it draws
 * the same values in every run.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const seed = (seed: number): Item => setting({ seed })

/**
 * Runs each test beneath with the live clock, console and random generator,
 * instead of their test services.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const live: Item = setting({ live: true })

/**
 * Expects each test beneath to fail: it passes when it fails, timing out
 * included, and fails when it passes. An ignored test stays ignored.
 * `failing(false)` turns it off for the tests beneath.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const failing = (expected: boolean = true): Item => setting({ failing: expected })

/**
 * Ignores every test beneath: none of them runs, and each reports
 * `TestResult.Ignored`. A dynamic suite beneath makes no tests.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const ignore: Item = setting({ ignore: true })

/**
 * Tags every test beneath.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const tag = (...tags: ReadonlyArray<string>): Item => setting({ tags })

/**
 * Runs the children of each suite beneath one at a time.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const sequential: Item = setting({ concurrency: 1 })

/**
 * Runs up to `concurrency` children of each suite beneath at once, all of
 * them by default.
 *
 * @stability unstable
 * @category settings
 * @since 4.1.8
 */
export const concurrent = (concurrency: number | "unbounded" = "unbounded"): Item => setting({ concurrency })

// -----------------------------------------------------------------------------
// Hooks
// -----------------------------------------------------------------------------

/**
 * Runs `before` before each run of each test beneath and `after` once it
 * ends, however it ends. When `before` fails, the test fails without running.
 *
 * **Details**
 *
 * Hooks run after the layers of the suite or test they are on, the outermost
 * first, and in the order they were given; `after` runs in the reverse order.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const aroundEach = <R0>(
  before: Effect.Effect<unknown, unknown, R0>,
  after: Effect.Effect<unknown, never, R0>
): Item<Exclude<R0, Scope.Scope>> => hook({ _tag: "Around", before, after })

/**
 * Runs `effect` before each run of each test beneath. When it fails, the test
 * fails without running.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const beforeEach = <R0>(effect: Effect.Effect<unknown, unknown, R0>): Item<Exclude<R0, Scope.Scope>> =>
  aroundEach(effect, Effect.void)

/**
 * Runs `effect` after each run of each test beneath, however it ends.
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const afterEach = <R0>(effect: Effect.Effect<unknown, never, R0>): Item<Exclude<R0, Scope.Scope>> =>
  aroundEach(Effect.void, effect)

/**
 * Checks `condition` after each test beneath passes, with the test's services.
 * When it fails or dies, the test fails.
 *
 * **Example** (Checking that every test logged nothing)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestLogger } from "effect/testing"
 *
 * Test.suite("quiet")(function*() {
 *   yield* Test.verify(Effect.gen(function*() {
 *     const entries = yield* TestLogger.entries
 *     if (entries.length > 0) throw new Error(`logged ${entries.length} times`)
 *   }))
 *
 *   yield* Test.test("adds")(Effect.void)
 * })
 * ```
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const verify = <R0>(condition: Effect.Effect<unknown, unknown, R0>): Item<Exclude<R0, Scope.Scope>> =>
  hook({ _tag: "Verify", check: condition })

/**
 * Runs each test beneath only when `condition` holds, and ignores it otherwise.
 *
 * **Details**
 *
 * A boolean decides when the spec is built ({@link ignore}). An `Effect`
 * decides before each run of a test, with the live services and the test's
 * layers; when it fails, the test fails.
 *
 * **Example** (Running a test on CI only)
 *
 * ```ts
 * import { Config, Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * Test.test("talks to the database")(Effect.void).pipe(
 *   Test.when(Config.Boolean("CI").pipe(Config.withDefault(false)))
 * )
 * ```
 *
 * @stability unstable
 * @category hooks
 * @since 4.1.8
 */
export const when = <E = never, R = never>(
  condition: boolean | Effect.Effect<boolean, E, R>
): Item<Exclude<R, Scope.Scope>> =>
  typeof condition === "boolean" ? setting(condition ? {} : { ignore: true }) : hook({ _tag: "When", condition })

// -----------------------------------------------------------------------------
// Layers
// -----------------------------------------------------------------------------

/**
 * Gives each run of each test beneath its own instance of `layer`, built in
 * the run's `Scope`, and the dynamic suites beneath their own.
 *
 * **Details**
 *
 * The layers of a suite are built before those of the suites and tests inside
 * it, which can use them, and before its hooks. A failure to build it fails
 * the test. It is piped, not yielded: it removes what it provides from the
 * services the spec needs.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const provide = <ROut, E, RIn>(
  layer: Layer.Layer<ROut, E, RIn>
) =>
<R>(self: Spec<R>): Spec<Exclude<R, ROut> | RIn> =>
  withConfig(self, (config) => ({ ...config, layers: [...config.layers, layer] })) as Spec<any>
