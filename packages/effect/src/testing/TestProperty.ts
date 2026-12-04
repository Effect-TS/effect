/**
 * Checks properties: that something holds for values drawn from Schemas or
 * `Arbitrary` values, shrinking the first values it does not hold for.
 * {@link check} runs in any test, and `Test.prop` is a test of one property.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Arbitrary from "../Arbitrary.ts"
import * as Cause from "../Cause.ts"
import * as Data from "../Data.ts"
import * as Effect from "../Effect.ts"
import * as Formatter from "../Formatter.ts"
import * as Predicate from "../Predicate.ts"
import type * as Schema from "../Schema.ts"
import * as TestSettings from "./TestSettings.ts"

/**
 * What a property draws its values from: Schemas, whose `Arbitrary` is
 * derived (`Arbitrary.schema`), or `Arbitrary` values, in a tuple or a
 * record.
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export type Arbitraries =
  | ReadonlyArray<Schema.Schema<any> | Arbitrary.Arbitrary<any>>
  | { readonly [name: string]: Schema.Schema<any> | Arbitrary.Arbitrary<any> }

/**
 * The values a property draws from {@link Arbitraries}: a tuple or a record
 * of the same shape.
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export type ArbitraryValues<Arbs extends Arbitraries> = {
  -readonly [K in keyof Arbs]: Arbs[K] extends Schema.Schema<infer A> ? A
    : Arbs[K] extends Arbitrary.Arbitrary<infer A> ? A
    : never
}

const CheckErrorMarker = "~effect/testing/TestProperty/CheckError"

/**
 * A property checked with {@link check} does not hold.
 *
 * **Details**
 *
 * `result` is the outcome of the check: falsified, with the input it shrank to
 * and a replay, exhausted, or a replay that did not match. When the property
 * failed or threw, `cause` is that failure.
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export class CheckError extends Data.TaggedError("CheckError")<{
  readonly result: Exclude<Arbitrary.CheckResult<unknown, unknown>, Arbitrary.Passed>
  readonly cause?: unknown
}> {
  override get message(): string {
    const result = this.result
    if (result._tag !== "Falsified") return Arbitrary.formatCheckFailure(result) ?? result._tag
    return [
      `Property falsified after ${result.runs} run(s) and ${result.shrinks} shrink(s)`,
      `Shrunk input: ${Formatter.format(result.shrunkInput, { space: 2 })}`,
      ...(result.failure._tag === "ReturnedFalse" ? ["It returned false"] : []),
      `Replay: ${result.replay}`
    ].join("\n")
  }
}

Object.defineProperty(CheckError.prototype, CheckErrorMarker, {
  value: {},
  enumerable: false,
  configurable: true
})

const markCheckError = (error: CheckError, site: Error): CheckError => {
  Object.defineProperty(error, CheckErrorMarker, {
    value: { result: error.result, site },
    enumerable: false,
    configurable: true
  })
  return error
}

const toArbitrary = (input: Schema.Schema<any> | Arbitrary.Arbitrary<any>): Arbitrary.Arbitrary<any> =>
  Arbitrary.isArbitrary(input) ? input : Arbitrary.schema(input as Schema.Schema<any>)

// A property's outcome for some values: it holds when it returns or produces
// `true` or nothing, and it is falsified by `false`, a failure, a defect such
// as a failed assertion, or a generator function that throws
const evaluate = <A>(
  property: (values: A) => unknown,
  values: A
): Effect.Effect<boolean, unknown, any> =>
  Effect.catchCause(
    Effect.suspend(() => {
      const output = property(values)
      const effect: Effect.Effect<unknown, unknown, any> = Effect.isEffect(output)
        ? output
        : Predicate.isIterator(output)
        ? Effect.gen(() => output as Generator<Effect.Effect<unknown, unknown, any>, unknown, never>)
        : Effect.succeed(output)
      return Effect.map(effect, (result) => result !== false)
    }),
    (cause) => Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.fail(cause)
  )

/**
 * Checks that a property holds for values drawn from `arbitraries`, and shrinks
 * the first values it does not hold for.
 *
 * **Details**
 *
 * The property holds when it returns `true` or nothing, as an `Effect` or a
 * generator function may too. Returning `false`, failing or throwing falsifies
 * it, and the check fails with a {@link CheckError}. Values are drawn from the
 * current random generator, so a test's `seed` option replays them. How many values it
 * tries and how far it shrinks come from the test's settings (`TestSettings`,
 * `runs` and `shrinks` options), unless `options` say.
 *
 * **Example** (Checking a property in a test)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { Test, TestProperty } from "effect/testing"
 *
 * const spec = Test.test("addition commutes")(function*() {
 *   yield* TestProperty.check([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)
 * })
 * ```
 *
 * @stability unstable
 * @category properties
 * @since 4.1.8
 */
export const check: {
  <const Arbs extends Arbitraries, Eff extends Effect.Effect<any, any, any>>(
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    options?: Arbitrary.CheckOptions
  ): Effect.Effect<
    void,
    CheckError,
    [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never
  >
  <const Arbs extends Arbitraries, E = never, R = never>(
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    options?: Arbitrary.CheckOptions
  ): Effect.Effect<void, CheckError, R>
} = (
  arbitraries: Arbitraries,
  property: (values: any) => unknown,
  options?: Arbitrary.CheckOptions
): Effect.Effect<void, CheckError, any> => {
  // Capture the call site lazily (no stack formatting unless the check fails)
  const site = new Error()
  return Effect.suspend(() => {
    const arbitrary = Arbitrary.all(
      Array.isArray(arbitraries)
        ? arbitraries.map(toArbitrary)
        : Object.fromEntries(Object.entries(arbitraries).map(([key, input]) => [key, toArbitrary(input)]))
    )
    return Effect.flatMap(
      Effect.flatMap(
        Effect.service(TestSettings.CurrentSettings),
        (settings) =>
          Arbitrary.checkEffect(arbitrary, (values) => evaluate(property, values), {
            runs: settings.runs,
            maxShrinks: settings.shrinks,
            size: settings.size,
            ...options
          })
      ),
      (result) =>
        result._tag === "Passed"
          ? Effect.void
          : Effect.fail(
            markCheckError(
              result._tag === "Falsified" && result.failure._tag === "PropertyError"
                ? new CheckError({ result, cause: Cause.squash(result.failure.error as Cause.Cause<unknown>) })
                : new CheckError({ result }),
              site
            )
          )
    )
  })
}
