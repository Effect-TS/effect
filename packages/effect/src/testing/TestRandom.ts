/**
 * A seeded random generator for tests. Every test gets one with a new seed for
 * each run, recorded on the test the first time it draws a value, so
 * the `seed` option of a test can replay a failure. {@link feedInts} and {@link feedDoubles}
 * queue the values a test draws next.
 *
 * **Example** (Feeding the values a test draws)
 *
 * ```ts
 * import { Random } from "effect"
 * import { Test, TestRandom } from "effect/testing"
 *
 * const spec = Test.test("draws what it was fed")(function*() {
 *   yield* TestRandom.feedDoubles(0.5)
 *   const value = yield* Random.next
 *   if (value !== 0.5) throw new Error(`drew ${value}`)
 * })
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as Random from "../Random.ts"
import { make as create, type State, stateOf } from "./internal/testRandom.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestSettings from "./TestSettings.ts"

/**
 * Creates a test random generator, seeded with `seed`, or with a new seed from
 * the live random generator.
 *
 * **Details**
 *
 * It records its seed on the test it is created for
 * (`TestAnnotation.CurrentRecorder`), the first time a value is drawn from it.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make = (seed?: number): Effect.Effect<Random.Random> =>
  Effect.contextWith((context) => {
    const initial = seed ?? Random.Random.defaultValue().nextIntUnsafe() >>> 0
    return Effect.succeed(create(initial, Context.get(context, TestAnnotation.CurrentRecorder)))
  })

/**
 * Provides a test random generator as `Random.Random` ({@link make}): seeded
 * with `seed`, or with the seed of the test's settings
 * (`TestSettings.CurrentSettings`), or with a new seed each time it is built.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (options?: { readonly seed?: number | undefined }): Layer.Layer<never> =>
  Layer.effect(
    Random.Random,
    Effect.flatMap(Effect.service(TestSettings.CurrentSettings), (settings) => make(options?.seed ?? settings.seed))
  )

// Runs `f` with the state of the current random generator, and dies when it
// is not a test random generator
const withState = <A>(name: string, f: (state: State) => A): Effect.Effect<A> =>
  Effect.withFiber((fiber) => {
    const state = stateOf(fiber.getRef(Random.Random))
    return state === undefined
      ? Effect.die(new Error(`TestRandom.${name}: the current Random is not a TestRandom`))
      : Effect.sync(() => f(state))
  })

/**
 * The seed of the current test random generator.
 *
 * **Details**
 *
 * It reads the current `Random.Random`, as `TestClock.adjust` reads the
 * current clock, and dies when it is not a test random generator: when a
 * layer gives the test the live one (`TestServices.live`).
 *
 * @stability unstable
 * @category accessors
 * @since 4.3.0
 */
export const seed: Effect.Effect<number> = withState("seed", (state) => state.seed)

/**
 * Seeds the current test random generator again: what it draws next is what a
 * generator seeded with `seed` draws first. Values fed to it are kept.
 *
 * @stability unstable
 * @category accessors
 * @since 4.3.0
 */
export const setSeed = (seed: number): Effect.Effect<void> =>
  withState("setSeed", (state) => {
    state.seed = seed
    state.generator = undefined
  })

/**
 * Queues integers that `Random.nextInt` draws, in order, before any from the
 * seed of the current test random generator.
 *
 * **Details**
 *
 * The other draws of `Random`, such as `Random.nextIntBetween`, are made from
 * doubles: feed those with {@link feedDoubles}.
 *
 * @stability unstable
 * @category accessors
 * @since 4.3.0
 */
export const feedInts = (...ints: ReadonlyArray<number>): Effect.Effect<void> =>
  withState("feedInts", (state) => {
    state.ints.push(...ints)
  })

/**
 * Queues doubles, between 0 (inclusive) and 1 (exclusive), that the current
 * test random generator draws, in order, before any from its seed.
 *
 * **Details**
 *
 * Every draw of `Random` but `Random.nextInt` is made from a double, so
 * `Random.nextBoolean`, `Random.nextIntBetween` and `Random.shuffle` draw them
 * too.
 *
 * @stability unstable
 * @category accessors
 * @since 4.3.0
 */
export const feedDoubles = (...doubles: ReadonlyArray<number>): Effect.Effect<void> =>
  withState("feedDoubles", (state) => {
    state.doubles.push(...doubles)
  })
