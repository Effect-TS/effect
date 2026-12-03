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
 * @since 4.1.8
 */
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as Random from "../Random.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestSettings from "./TestSettings.ts"

interface State {
  seed: number
  generator: Random.Random
  // Whether a value has been drawn from the seed since it was set
  drawn: boolean
  readonly ints: Array<number>
  readonly doubles: Array<number>
  readonly recorder: TestAnnotation.Recorder
}

// The state of each test random generator, by generator
const states = new WeakMap<Random.Random, State>()

const seeded = (seed: number): Effect.Effect<Random.Random> => Random.withSeed(Effect.service(Random.Random), seed)

// Draws from the seed, recording it on the test the first time
const draw = <A>(state: State, f: (generator: Random.Random) => A): A => {
  if (!state.drawn) {
    state.drawn = true
    state.recorder.record(TestAnnotation.seed, state.seed)
  }
  return f(state.generator)
}

/**
 * Creates a test random generator, seeded with `seed`, or with a new seed from
 * the live random generator.
 *
 * **Details**
 *
 * It records its seed on the test or `beforeAll` hook it is created for
 * (`TestAnnotation.CurrentRecorder`), the first time a value is drawn from it.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make = (seed?: number): Effect.Effect<Random.Random> =>
  Effect.gen(function*() {
    const initial = seed ?? Random.Random.defaultValue().nextIntUnsafe() >>> 0
    const state: State = {
      seed: initial,
      generator: yield* seeded(initial),
      drawn: false,
      ints: [],
      doubles: [],
      recorder: yield* TestAnnotation.CurrentRecorder
    }
    const random: Random.Random = {
      nextIntUnsafe: () =>
        state.ints.length > 0 ? state.ints.shift()! : draw(state, (generator) => generator.nextIntUnsafe()),
      nextDoubleUnsafe: () =>
        state.doubles.length > 0 ? state.doubles.shift()! : draw(state, (generator) => generator.nextDoubleUnsafe())
    }
    states.set(random, state)
    return random
  })

/**
 * Provides a test random generator as `Random.Random` ({@link make}): seeded
 * with `seed`, or with the seed of the test's settings
 * (`TestSettings.CurrentSettings`), or with a new seed each time it is built.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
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
    const state = states.get(fiber.getRef(Random.Random))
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
 * @since 4.1.8
 */
export const seed: Effect.Effect<number> = withState("seed", (state) => state.seed)

/**
 * Seeds the current test random generator again: what it draws next is what a
 * generator seeded with `seed` draws first. Values fed to it are kept.
 *
 * @stability unstable
 * @category accessors
 * @since 4.1.8
 */
export const setSeed = (seed: number): Effect.Effect<void> =>
  Effect.flatMap(seeded(seed), (generator) =>
    withState("setSeed", (state) => {
      state.seed = seed
      state.generator = generator
      state.drawn = false
    }))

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
 * @since 4.1.8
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
 * @since 4.1.8
 */
export const feedDoubles = (...doubles: ReadonlyArray<number>): Effect.Effect<void> =>
  withState("feedDoubles", (state) => {
    state.doubles.push(...doubles)
  })
