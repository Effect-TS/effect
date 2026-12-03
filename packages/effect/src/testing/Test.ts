/**
 * Declares tests as a tree of specs: suites that group tests, and tests. A
 * spec is data: each suite and test carries its configuration, given as
 * options (its settings, tags and layers) and as hooks, and `TestExecutor`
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
import * as TestServices from "./TestServices.ts"
import * as TestSettings from "./TestSettings.ts"

const TypeId = "~effect/testing/Test/Spec"

const HookTypeId = "~effect/testing/Test/Hook"

const RegisteredTypeId = "~effect/testing/Test/Registered"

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
  readonly local: Layer.Layer<any, any, any> | undefined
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
 * wherever it is in it. It sees the shared layers of that suite and of
 * those above it, never a local one, so only they provide what it needs. When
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
  local: undefined,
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
 * - `local`: a layer each run of each test beneath gets an instance of its
 *   own, which only the test sees.
 * - `shared`: a layer built once, when the run reaches the suite or test, and
 *   released when it ends: every test beneath, each of its runs, and the
 *   hooks and dynamic suites beneath share it. On a test, its runs share it.
 *   It opens a shared domain, which it is built in, with the live clock,
 *   console and random generator, and a `TestLogger` of its own; the
 *   `beforeAll` hooks and dynamic suites beneath run in it, and a test reaches
 *   it with {@link shared}.
 *
 * The layers remove what they provide from the services the spec needs. A
 * shared layer can only need what shared layers above it provide; a local
 * one, what any layer above it or the shared layer beside it provides.
 *
 * The nearest suite or test that sets a setting, `failing`, `ignore` or
 * `concurrency` wins; tags and layers add up, from the outermost.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Options<L extends Layer.Any = never, S extends Layer.Any = never> {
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
  readonly local?: L | undefined
  readonly shared?: S | undefined
}

/**
 * {@link Options} of a test, whose label is required.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestOptions<L extends Layer.Any = never, S extends Layer.Any = never> extends Options<L, S> {
  readonly label: string
}

// The settings that `options` overrides
const overridesOf = (options: Options<any, any>): TestSettings.Overrides => {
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
const configure = (config: Config, options: Options<any, any>): Config => ({
  settings: TestSettings.override(config.settings, overridesOf(options)),
  failing: options.failing ?? config.failing,
  ignore: options.ignore ?? config.ignore,
  concurrency: options.concurrency ?? config.concurrency,
  tags: options.tags === undefined ? config.tags : [...config.tags, ...options.tags],
  local: options.local ?? config.local,
  shared: options.shared ?? config.shared,
  hooks: config.hooks
})

const optionsOf = (labelOrOptions: string | Options<any, any> | undefined): Options<any, any> =>
  labelOrOptions === undefined ? {} : typeof labelOrOptions === "string" ? { label: labelOrOptions } : labelOrOptions

// -----------------------------------------------------------------------------
// Spec
// -----------------------------------------------------------------------------

/**
 * A tree of tests.
 *
 * **Details**
 *
 * `R` is the services its tests need, which a local or shared layer above
 * provides. `RShared` is what its hooks, dynamic suites and shared layers
 * need, which only a shared layer above provides, as they see no local
 * layer. Neither has `Scope`, which whoever runs a test provides to it.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Spec<R = never, RShared = never> = Suite<R, RShared> | Case<R, RShared> | Dynamic<R, RShared>

/**
 * A group of specs, under a label when it has one.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Suite<out R = never, out RShared = never> extends Spec.Proto<R, RShared> {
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
export interface Case<out R = never, out RShared = never> extends Spec.Proto<R, RShared> {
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
export interface Dynamic<out R = never, out RShared = never> extends Spec.Proto<R, RShared> {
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
  export interface Proto<out R, out RShared> extends Pipeable.Pipeable, Inspectable.Inspectable {
    readonly [TypeId]: { readonly _R: Types.Covariant<R>; readonly _RShared: Types.Covariant<RShared> }
    readonly config: Config
    [Symbol.iterator](): Iterator<Spec<R, RShared>, Spec<R, RShared>>
  }

  /**
   * The services a spec needs.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<S> = S extends Proto<infer R, infer _> ? R : never

  /**
   * What the hooks, dynamic suites and shared layers of a spec need.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type SharedServices<S> = S extends Proto<infer _, infer RShared> ? RShared : never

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
  local: config.local !== undefined,
  shared: config.shared !== undefined,
  hooks: config.hooks.map((hook) => hook._tag)
})

const SpecProto = {
  ...Pipeable.Prototype,
  ...Inspectable.BaseProto,
  [TypeId]: { _R: identity, _RShared: identity },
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

const make = <S extends Spec.Any>(fields: Omit<S, keyof Spec.Proto<any, any>> & { readonly config: Config }): S =>
  Object.assign(Object.create(SpecProto), fields)

// -----------------------------------------------------------------------------
// Children
// -----------------------------------------------------------------------------

/**
 * What a suite holds: specs, and hooks, which apply to all of its tests and
 * need what shared layers provide (`RShared`).
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type Child<R = never, RShared = never> = Spec<R, RShared> | Hook<RShared>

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
   * The services the tests of children need.
   *
   * @stability unstable
   * @category utility types
   * @since 4.1.8
   */
  export type Services<C> = Spec.Services<C>

  /**
   * The services the hooks, dynamic suites and shared layers of children
   * need.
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

const makeSuite = (options: Options<any, any>, children: Children): Suite<any, any> => {
  const { hooks, specs } = childrenOf(
    options.label === undefined ? "Test.suite" : `Test.suite("${options.label}")`,
    children
  )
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

// A spec whose tests need `R` and whose hooks, dynamic suites and shared
// layers need `RShared`, when the local layer `L` and the shared layer `S` of
// its options provide for them: a local layer provides for the tests only,
// a shared one for both, and the local layer can need what the shared provides
type Provided<R, RShared, L extends Layer.Any, S extends Layer.Any> = Spec<
  | Exclude<Exclude<R, Scope.Scope>, Layer.Success<L> | Layer.Success<S>>
  | Exclude<Layer.Services<L>, Layer.Success<S>>,
  Exclude<Exclude<RShared, Scope.Scope>, Layer.Success<S>> | Layer.Services<S>
>

/**
 * The body a test of {@link test} takes: an `Effect` or a generator function.
 * `L` and `S` are the local and shared layers of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface TestBody<L extends Layer.Any = never, S extends Layer.Any = never> {
  <A, E, R>(body: Effect.Effect<A, E, R>): Provided<R, never, L, S>
  <Eff extends Effect.Effect<any, any, any>, AEff>(
    body: () => Generator<Eff, AEff, never>
  ): Provided<YieldedServices<Eff>, never, L, S>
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
export const test = <L extends Layer.Any = never, S extends Layer.Any = never>(
  labelOrOptions: string | TestOptions<L, S>
): TestBody<L, S> => {
  const options = optionsOf(labelOrOptions) as TestOptions<any, any>
  return ((body: Effect.Effect<unknown, unknown, any> | (() => Generator<any, unknown, never>)) =>
    make<Case<any, any>>({
      _tag: "Case",
      label: options.label,
      body: Effect.asVoid(Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<any, unknown, never>)),
      config: configure(emptyConfig, options)
    })) as TestBody<L, S>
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
 * `L` and `S` are the local and shared layers of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface SuiteBody<L extends Layer.Any = never, S extends Layer.Any = never> {
  <const C extends ReadonlyArray<Child.Any>>(
    children: C
  ): Provided<Child.Services<C[number]>, Child.SharedServices<C[number]>, L, S>
  <Y extends Child.Any>(
    block: () => Generator<Y, void, never>
  ): Provided<Child.Services<Y>, Child.SharedServices<Y>, L, S>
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
  <const C extends ReadonlyArray<Child.Any>>(
    children: C
  ): Spec<Child.Services<C[number]>, Child.SharedServices<C[number]>>
  <Y extends Child.Any>(block: () => Generator<Y, void, never>): Spec<Child.Services<Y>, Child.SharedServices<Y>>
  <L extends Layer.Any = never, S extends Layer.Any = never>(labelOrOptions: string | Options<L, S>): SuiteBody<L, S>
} = (arg: Children | string | Options<any, any>): any =>
  typeof arg === "function" || Array.isArray(arg)
    ? makeSuite({}, arg as Children)
    : (children: Children) => makeSuite(optionsOf(arg as string | Options<any, any>), children)

/**
 * The specs of a test file, as {@link register} makes them.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Registered extends Suite<never, never> {
  readonly [RegisteredTypeId]: typeof RegisteredTypeId
}

/**
 * What {@link register} takes: a block whose specs and hooks need no
 * services but those the layers of its options provide: the local layer `L`
 * to tests, the shared layer `S` to everything.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface RegisterBody<L extends Layer.Any = never, S extends Layer.Any = never> {
  <Y extends Child<Layer.Success<L> | Layer.Success<S>, Layer.Success<S>>>(
    block: () => Generator<Y, void, never>
  ): Registered
}

/**
 * Registers the specs of a test file, which it exports as its default export,
 * with options for all of them when given them first.
 *
 * **Details**
 *
 * The block yields the file's specs and hooks, as a block of {@link suite}
 * does, and runs once, when the file is loaded. Each spec it yields must have
 * every service it needs provided, by its own layers or by the layers of the
 * options: one that still needs a service is a type error, and so is a local
 * layer that needs more than the shared layer provides, or a shared layer
 * that needs anything. The runner reads a file's default export only
 * (`TestLoader.fromModule`), so a file can export anything else.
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
  <Y extends Child<never>>(block: () => Generator<Y, void, never>): Registered
  <S extends Layer.Layer<any, any, never> = never, L extends Layer.Layer<any, any, Layer.Success<S>> = never>(
    options: Omit<Options<L, S>, "label">
  ): RegisterBody<L, S>
} = (arg: (() => Generator<Child.Any, void, never>) | Options<any, any>): any => {
  const build = (options: Options<any, any>, block: () => Generator<Child.Any, void, never>): Registered => {
    const { hooks, specs } = childrenOf("Test.register", block)
    return make<Registered>({
      _tag: "Suite",
      label: undefined,
      children: specs,
      config: { ...configure(emptyConfig, options), hooks },
      [RegisteredTypeId]: RegisteredTypeId
    })
  }
  return typeof arg === "function" ?
    build({}, arg) :
    (block: () => Generator<Child.Any, void, never>) => build({ ...arg, label: undefined }, block)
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

type MadeSharedServices<S> = S extends Spec.Any ? Spec.SharedServices<S>
  : S extends Iterable<infer X> ? Spec.SharedServices<X>
  : never

type Maker =
  | Effect.Effect<Made, unknown, any>
  | (() => Generator<Effect.Effect<any, any, any>, Made, never>)

/**
 * What {@link dynamic} takes: an `Effect` or a generator function that makes
 * one spec or an iterable of specs, with the shared layers only. `L` and `S`
 * are the local and shared layers of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface DynamicBody<L extends Layer.Any = never, S extends Layer.Any = never> {
  <M extends Made, E, R>(
    make: Effect.Effect<M, E, R>
  ): Provided<MadeServices<M>, R | MadeSharedServices<M>, L, S>
  <Eff extends Effect.Effect<any, any, any>, M extends Made>(
    make: () => Generator<Eff, M, never>
  ): Provided<MadeServices<M>, YieldedServices<Eff> | MadeSharedServices<M>, L, S>
}

const makeDynamic = (options: Options<any, any>, maker: Maker): Dynamic<any, any> =>
  make<Dynamic<any, any>>({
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
 * It runs once, with the live services and the shared layers above it and
 * its own, never a local one, in a `Scope` that stays open until what it
 * made has run. What it makes takes its place in the tree, its tests are discovered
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
  <M extends Made, E, R>(
    make: Effect.Effect<M, E, R>
  ): Spec<MadeServices<M>, Exclude<R, Scope.Scope> | MadeSharedServices<M>>
  <Eff extends Effect.Effect<any, any, any>, M extends Made>(
    make: () => Generator<Eff, M, never>
  ): Spec<MadeServices<M>, Exclude<YieldedServices<Eff>, Scope.Scope> | MadeSharedServices<M>>
  <L extends Layer.Any = never, S extends Layer.Any = never>(labelOrOptions: string | Options<L, S>): DynamicBody<L, S>
} = (arg: Maker | string | Options<any, any>): any =>
  typeof arg === "function" || Effect.isEffect(arg)
    ? makeDynamic({}, arg as Maker)
    : (maker: Maker) => makeDynamic(optionsOf(arg as string | Options<any, any>), maker)

/**
 * What {@link prop} takes: the arbitraries and the property they draw values
 * for. `L` and `S` are the local and shared layers of its options.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface PropBody<L extends Layer.Any = never, S extends Layer.Any = never> {
  <const Arbs extends TestProperty.Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Provided<YieldedServices<Eff>, never, L, S>
  <const Arbs extends TestProperty.Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: TestProperty.ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Provided<NoInfer<R>, never, L, S>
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
export const prop = <L extends Layer.Any = never, S extends Layer.Any = never>(
  labelOrOptions: string | TestOptions<L, S>
): PropBody<L, S> =>
  ((arbitraries: TestProperty.Arbitraries, property: (values: any) => any, options?: Arbitrary.CheckOptions) =>
    test(labelOrOptions)(TestProperty.check(arbitraries, property, options))) as PropBody<L, S>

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
 * They run in the test's scope, with its services and the shared layers of
 * the suite and those above it, never a local layer, which only the test
 * sees. When `before` fails, the test fails without running; when `after`
 * fails, the test fails, with the failure of its body too when it failed.
 * The hooks of the outermost suite run first, each suite's in the order
 * they were given, and the local layers are built after them; `after` runs
 * in the reverse order, once the local layers are released.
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
 * selected, with the live services and the shared layers of the suite and
 * those above it, the same instances the tests get, so what `before` puts in
 * a shared service, the tests see. When `before` fails, every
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
// Shared domain
// -----------------------------------------------------------------------------

/**
 * Runs an `Effect` or a generator function in the shared domain of the test
 * it runs in: with the services of the nearest shared layer's domain over
 * those of the test, so with the live clock, console and random generator,
 * and the `TestLogger` the shared layer, `beforeAll` hooks and dynamic suites
 * log to. Everything else, the test's layers included, stays as it is.
 *
 * **Details**
 *
 * Each spec with a `shared` layer opens a shared domain, and a run has one
 * for what is above them all (`TestServices.CurrentShared`). Outside a run,
 * it runs the `Effect` as it is.
 *
 * **Example** (Reading what a shared server logged)
 *
 * ```ts
 * import { Context, Effect, Layer } from "effect"
 * import { Test, TestLogger } from "effect/testing"
 *
 * class Server extends Context.Service<Server, {
 *   readonly handle: (path: string) => Effect.Effect<void>
 * }>()("Server") {}
 *
 * const server = Layer.succeed(Server, {
 *   handle: (path) => Effect.log(`handled ${path}`)
 * })
 *
 * Test.suite({ label: "server", shared: server })(function*() {
 *   yield* Test.test("logs the requests it handles")(function*() {
 *     yield* Test.shared((yield* Server).handle("/"))
 *     const logged = yield* Test.shared(TestLogger.entries)
 *     if (logged.length !== 1) throw new Error("expected one log")
 *   })
 * })
 * ```
 *
 * @stability unstable
 * @category shared
 * @since 4.1.8
 */
export const shared: {
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>
  <Eff extends Effect.Effect<any, any, any>, A>(
    body: () => Generator<Eff, A, never>
  ): Effect.Effect<
    A,
    [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer E, infer _R>] ? E : never,
    YieldedServices<Eff>
  >
} = (body: Effect.Effect<any, any, any> | (() => Generator<any, any, never>)): Effect.Effect<any, any, any> => {
  const effect = Effect.isEffect(body) ? body : Effect.gen(body as () => Generator<any, any, never>)
  return Effect.withFiber((fiber) => Effect.provide(effect, fiber.getRef(TestServices.CurrentShared)))
}
