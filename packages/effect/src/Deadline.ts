/**
 * Propagates a point in time by which a piece of work must finish.
 *
 * `Effect.timeout` limits a single effect. A deadline instead travels with the
 * fiber, so every call made inside {@link within} can see how much time is left
 * and give up early instead of starting work that cannot finish. Deadlines
 * nest, and a nested one can only tighten the deadline it inherits.
 *
 * @stability experimental
 * @since 4.2.2
 */
import * as Context from "./Context.ts"
import * as Data from "./Data.ts"
import * as Duration from "./Duration.ts"
import * as Effect from "./Effect.ts"
import { dual } from "./Function.ts"
import * as Option from "./Option.ts"
import { hasProperty } from "./Predicate.ts"

const ErrorTypeId = "~effect/Deadline/DeadlineExceededError"

/**
 * The error raised when work does not finish before its deadline.
 *
 * **Details**
 *
 * `deadline` is the instant that was missed, in milliseconds on the context's
 * `Clock`. It can belong to an enclosing region rather than the one that
 * failed, since a nested deadline never extends its parent's.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.2
 */
export class DeadlineExceededError extends Data.TaggedError("DeadlineExceededError")<{
  readonly deadline: number
}> {
  readonly [ErrorTypeId]: typeof ErrorTypeId = ErrorTypeId

  override get message(): string {
    return `Deadline exceeded at ${this.deadline}`
  }
}

/**
 * Checks whether a value is a {@link DeadlineExceededError}.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.2
 */
export const isDeadlineExceededError = (u: unknown): u is DeadlineExceededError => hasProperty(u, ErrorTypeId)

const CurrentDeadline = Context.Reference<number | undefined>("effect/Deadline/CurrentDeadline", {
  defaultValue: () => undefined
})

/**
 * Runs an effect that must finish before an absolute point in time.
 *
 * **When to use**
 *
 * Use when a deadline arrives from outside, such as a timestamp in a request
 * header. Use {@link within} when you have a duration.
 *
 * **Details**
 *
 * - `deadline` is in milliseconds on the context's `Clock`.
 * - If the deadline is earlier than one already in force, the earlier one
 *   applies. A deadline is never extended.
 * - If the deadline has passed, the effect does not run and fails at once.
 * - When time runs out, the effect is interrupted, and its finalizers finish
 *   before the returned effect fails with {@link DeadlineExceededError}.
 * - Child fibers forked inside the region inherit the deadline.
 *
 * @see {@link within} for a deadline relative to now
 * @stability experimental
 * @category combinators
 * @since 4.2.2
 */
export const at: {
  (deadline: number): <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E | DeadlineExceededError, R>
  <A, E, R>(self: Effect.Effect<A, E, R>, deadline: number): Effect.Effect<A, E | DeadlineExceededError, R>
} = dual(2, <A, E, R>(
  self: Effect.Effect<A, E, R>,
  deadline: number
): Effect.Effect<A, E | DeadlineExceededError, R> =>
  Effect.clockWith((clock) =>
    Effect.flatMap(Effect.service(CurrentDeadline), (inherited) => {
      const effective = inherited === undefined ? deadline : Math.min(inherited, deadline)
      const timeLeft = effective - clock.currentTimeMillisUnsafe()
      const exceeded = Effect.fail(new DeadlineExceededError({ deadline: effective }))
      if (timeLeft <= 0) return exceeded
      return Effect.timeoutOrElse(Effect.provideService(self, CurrentDeadline, effective), {
        duration: Duration.millis(timeLeft),
        orElse: () => exceeded
      })
    })
  ))

/**
 * Runs an effect that must finish within a duration from now.
 *
 * **When to use**
 *
 * Use at the edge of a request or job to bound the whole operation, so that
 * everything it calls shares one time limit.
 *
 * **Details**
 *
 * The limit is measured on the context's `Clock`. Everything else works as for
 * {@link at}: a deadline already in force can only be tightened, never
 * extended, and the effect fails with {@link DeadlineExceededError} when time
 * runs out.
 *
 * **Gotchas**
 *
 * - The deadline interrupts the effect. It does not stop work the effect
 *   cannot cancel, such as a `Promise` that ignores its abort signal.
 * - Code that does not read the deadline is still bounded, but only by the
 *   interruption at the end. Call {@link check} or read {@link remaining} to
 *   stop early.
 *
 * **Example** (Bounding a whole operation)
 *
 * ```ts import.meta.vitest
 * import { Deadline, Effect } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const left = yield* Deadline.remaining
 *   return left
 * }).pipe(Deadline.within("1 second"))
 *
 * const left = await Effect.runPromise(program)
 * left._tag // => "Some"
 * ```
 *
 * @see {@link at} for an absolute deadline
 * @see {@link remaining} for reading the time that is left
 * @stability experimental
 * @category combinators
 * @since 4.2.2
 */
export const within: {
  (
    duration: Duration.Input
  ): <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E | DeadlineExceededError, R>
  <A, E, R>(self: Effect.Effect<A, E, R>, duration: Duration.Input): Effect.Effect<A, E | DeadlineExceededError, R>
} = dual(2, <A, E, R>(
  self: Effect.Effect<A, E, R>,
  duration: Duration.Input
): Effect.Effect<A, E | DeadlineExceededError, R> =>
  Effect.clockWith((clock) => at(self, clock.currentTimeMillisUnsafe() + Duration.toMillis(duration))))

/**
 * Reads the time left before the current deadline.
 *
 * **Details**
 *
 * Returns `Option.none` when no deadline is in force. Once the deadline has
 * passed the remaining time is zero, never negative.
 *
 * @see {@link check} for failing when no time is left
 * @stability experimental
 * @category getters
 * @since 4.2.2
 */
export const remaining: Effect.Effect<Option.Option<Duration.Duration>> = Effect.clockWith((clock) =>
  Effect.map(Effect.service(CurrentDeadline), (deadline) =>
    deadline === undefined
      ? Option.none()
      : Option.some(Duration.millis(Math.max(0, deadline - clock.currentTimeMillisUnsafe()))))
)

/**
 * Fails with {@link DeadlineExceededError} if the current deadline has passed.
 *
 * **When to use**
 *
 * Use before starting a costly step, or between retries, to stop early rather
 * than do work whose result nobody can use.
 *
 * **Details**
 *
 * Succeeds when no deadline is in force.
 *
 * @stability experimental
 * @category combinators
 * @since 4.2.2
 */
export const check: Effect.Effect<void, DeadlineExceededError> = Effect.clockWith((clock) =>
  Effect.flatMap(Effect.service(CurrentDeadline), (deadline) =>
    deadline !== undefined && deadline <= clock.currentTimeMillisUnsafe()
      ? Effect.fail(new DeadlineExceededError({ deadline }))
      : Effect.void)
)
