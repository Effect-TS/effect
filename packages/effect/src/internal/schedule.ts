import type * as Cause from "../Cause.ts"
import type { Effect, Repeat, Retry } from "../Effect.ts"
import type * as Exit from "../Exit.ts"
import type * as Fiber from "../Fiber.ts"
import { dual, identity } from "../Function.ts"
import * as Option from "../Option.ts"
import * as Pull from "../Pull.ts"
import * as Schedule from "../Schedule.ts"
import type { NoInfer } from "../Types.ts"
import { internalCall } from "../Utils.ts"
import * as core from "./core.ts"
import * as effect from "./effect.ts"

/** @internal */
export const repeatOrElse: {
  <R2, A, B, E, E2, E3, R3>(
    schedule: Schedule.Schedule<B, A, E2, R2>,
    orElse: (error: E | E2, meta: Option.Option<Schedule.Metadata<B, A>>) => Effect<B, E3, R3>
  ): <R>(
    self: Effect<A, E, R>
  ) => Effect<B, E3, R | R2 | R3>
  <A, E, R, R2, B, E2, E3, R3>(
    self: Effect<A, E, R>,
    schedule: Schedule.Schedule<B, A, E2, R2>,
    orElse: (error: E | E2, meta: Option.Option<Schedule.Metadata<B, A>>) => Effect<B, E3, R3>
  ): Effect<B, E3, R | R2 | R3>
} = dual(3, <A, E, R, R2, B, E2, E3, R3>(
  self: Effect<A, E, R>,
  schedule: Schedule.Schedule<B, A, E2, R2>,
  orElse: (error: E | E2, meta: Option.Option<Schedule.Metadata<B, A>>) => Effect<B, E3, R3>
): Effect<B, E3, R | R2 | R3> =>
  effect.flatMap(Schedule.toStepWithMetadata(schedule), (step) => {
    let meta = Schedule.CurrentMetadata.defaultValue()
    const loop = (input: A): Effect<B, E | E2, R | R2> =>
      Pull.matchEffect(step(input), {
        onSuccess(meta_) {
          meta = meta_
          return effect.flatMap(effect.provideService(self, Schedule.CurrentMetadata, meta), loop)
        },
        onFailure: effect.failCause,
        onDone: effect.succeed
      })
    return effect.catchCauseFilter(
      effect.flatMap(effect.provideService(self, Schedule.CurrentMetadata, meta), loop),
      effect.findRecoverableError,
      (error) => orElse(error, meta.attempt === 0 ? Option.none() : Option.some(meta as any))
    )
  }))

/** @internal */
export const hedge: {
  <SO, SE, SR, E = unknown>(options: {
    readonly schedule: Schedule.Schedule<SO, unknown, SE, SR>
    readonly while?: ((error: E) => boolean) | undefined
  }): <A, E1 extends E, R>(self: Effect<A, E1, R>) => Effect<A, E1 | SE, R | SR>
  <A, E, R, SO, SE, SR>(
    self: Effect<A, E, R>,
    options: {
      readonly schedule: Schedule.Schedule<SO, unknown, SE, SR>
      readonly while?: ((error: NoInfer<E>) => boolean) | undefined
    }
  ): Effect<A, E | SE, R | SR>
} = dual(2, <A, E, R, SO, SE, SR>(
  self: Effect<A, E, R>,
  options: {
    readonly schedule: Schedule.Schedule<SO, unknown, SE, SR>
    readonly while?: ((error: E) => boolean) | undefined
  }
): Effect<A, E | SE, R | SR> => {
  const canHedge = (cause: Cause.Cause<E>) =>
    cause.reasons.length > 0 &&
    cause.reasons.every((reason) => reason._tag === "Fail" && (options.while?.(reason.error) ?? true))

  return effect.clockWith((clock) =>
    effect.flatMap(Schedule.toStep(options.schedule), (step) =>
      core.withFiber<A, E | SE, R | SR>((parent) => {
        const running = new Set<Fiber.Fiber<A, E>>()
        const exits: Array<Exit.Exit<A, E>> = []
        const exited = effect.makeLatchUnsafe()
        const failures: Array<Cause.Reason<E>> = []

        const start = () => {
          const fiber = new effect.FiberImpl<A, E>(parent.context)
          running.add(fiber)
          fiber.addObserver((exit) => {
            running.delete(fiber)
            exits.push(exit)
            exited.openUnsafe()
          })
          fiber.evaluate(self as any)
        }

        // Returns the exit that decides the result, if one has arrived.
        const decide = (): Exit.Exit<A, E> | undefined => {
          exited.closeUnsafe()
          for (const exit of exits.splice(0)) {
            if (exit._tag === "Success" || !canHedge(exit.cause)) return exit
            failures.push(...exit.cause.reasons)
          }
        }

        const awaitRemaining: Effect<A, E> = effect.suspend(() =>
          decide() ??
            (running.size === 0
              ? effect.failCause(core.causeFromReasons(failures))
              : effect.flatMap(exited.await, () => awaitRemaining))
        )

        const loop: Effect<A, E | SE, R | SR> = effect.suspend(() => {
          start()
          return decide() ?? Pull.matchEffect(step(clock.currentTimeMillisUnsafe(), undefined), {
            // Wait for the next delay, cut short by any attempt exiting.
            onSuccess: ([, delay]) =>
              effect.flatMap(
                effect.raceFirst(effect.sleep(delay), exited.await),
                () => decide() ?? loop
              ),
            onFailure: effect.failCause,
            onDone: () => awaitRemaining
          })
        })

        return effect.onExit(loop, () => effect.fiberInterruptAll(running))
      }))
  )
})

/** @internal */
export const retryOrElse: {
  <A1, E, E1, R1, A2, E2, R2>(
    policy: Schedule.Schedule<A1, NoInfer<E>, E1, R1>,
    orElse: (e: NoInfer<E>, out: A1) => Effect<A2, E2, R2>
  ): <A, R>(self: Effect<A, E, R>) => Effect<A | A2, E1 | E2, R | R1 | R2>
  <A, E, R, A1, E1, R1, A2, E2, R2>(
    self: Effect<A, E, R>,
    policy: Schedule.Schedule<A1, NoInfer<E>, E1, R1>,
    orElse: (e: NoInfer<E>, out: A1) => Effect<A2, E2, R2>
  ): Effect<A | A2, E1 | E2, R | R1 | R2>
} = dual(3, <A, E, R, A1, E1, R1, A2, E2, R2>(
  self: Effect<A, E, R>,
  policy: Schedule.Schedule<A1, NoInfer<E>, E1, R1>,
  orElse: (e: NoInfer<E>, out: A1) => Effect<A2, E2, R2>
): Effect<A | A2, E1 | E2, R | R1 | R2> =>
  effect.flatMap(Schedule.toStepWithMetadata(policy), (step) => {
    let meta = Schedule.CurrentMetadata.defaultValue()
    let lastError!: E
    const loop: Effect<A, E1 | Cause.Done<A1>, R | R1> = effect.catchCauseFilter(
      effect.suspend(() => effect.provideService(self, Schedule.CurrentMetadata, meta)),
      effect.findRecoverableError,
      (error) => {
        lastError = error
        return effect.flatMap(step(error), (meta_) => {
          meta = meta_
          return loop
        })
      }
    )
    return Pull.catchDone(loop, (out) => internalCall(() => orElse(lastError, out as A1)))
  }))

/** @internal */
export const repeat = dual<{
  <O extends Repeat.Options<A>, A>(
    options: O
  ): <E, R>(self: Effect<A, E, R>) => Repeat.Return<R, E, A, O>
  <Output, Input, Error, Env>(
    schedule: Schedule.Schedule<Output, NoInfer<Input>, Error, Env>
  ): <E, R>(self: Effect<Input, E, R>) => Effect<Output, E | Error, R | Env>
  <Output, Input, Error, Env>(
    builder: (
      $: <O, E, R>(_: Schedule.Schedule<O, NoInfer<Input>, E, R>) => Schedule.Schedule<O, Input, E, R>
    ) => Schedule.Schedule<Output, NoInfer<Input>, Error, Env>
  ): <E, R>(self: Effect<Input, E, R>) => Effect<Output, E | Error, R | Env>
}, {
  <A, E, R, O extends Repeat.Options<A>>(
    self: Effect<A, E, R>,
    options: O
  ): Repeat.Return<R, E, A, O>
  <Input, E, R, Output, Error, Env>(
    self: Effect<Input, E, R>,
    schedule: Schedule.Schedule<Output, NoInfer<Input>, Error, Env>
  ): Effect<Output, E | Error, R | Env>
  <Input, E, R, Output, Error, Env>(
    self: Effect<Input, E, R>,
    builder: (
      $: <O, E, R>(_: Schedule.Schedule<O, NoInfer<Input>, E, R>) => Schedule.Schedule<O, Input, E, R>
    ) => Schedule.Schedule<Output, NoInfer<Input>, Error, Env>
  ): Effect<Output, E | Error, R | Env>
}>(
  2,
  (
    self: Effect<any, any, any>,
    options:
      | Repeat.Options<any>
      | Schedule.Schedule<any, any, any, any>
      | ((
        $: <O, E, R>(_: Schedule.Schedule<O, any, E, R>) => Schedule.Schedule<O, any, E, R>
      ) => Schedule.Schedule<any, any, any, any>)
  ) => {
    const schedule = typeof options === "function"
      ? options(identity)
      : Schedule.isSchedule(options)
      ? options
      : buildFromOptions(options)
    return repeatOrElse(self, schedule, effect.fail)
  }
)

/** @internal */
export const retry = dual<{
  <E, O extends Retry.Options<E>>(
    options: O
  ): <A, R>(
    self: Effect<A, E, R>
  ) => Retry.Return<R, E, A, O>
  <B, E, Error, Env>(
    policy: Schedule.Schedule<B, NoInfer<E>, Error, Env>
  ): <A, R>(self: Effect<A, E, R>) => Effect<A, E | Error, R | Env>
  <B, E, Error, Env>(
    builder: (
      $: <O, SE, R>(_: Schedule.Schedule<O, NoInfer<E>, SE, R>) => Schedule.Schedule<O, E, SE, R>
    ) => Schedule.Schedule<B, NoInfer<E>, Error, Env>
  ): <A, R>(self: Effect<A, E, R>) => Effect<A, E | Error, R | Env>
}, {
  <A, E, R, O extends Retry.Options<E>>(
    self: Effect<A, E, R>,
    options: O
  ): Retry.Return<R, E, A, O>
  <A, E, R, B, Error, Env>(
    self: Effect<A, E, R>,
    policy: Schedule.Schedule<B, NoInfer<E>, Error, Env>
  ): Effect<A, E | Error, R | Env>
  <A, E, R, B, Error, Env>(
    self: Effect<A, E, R>,
    builder: (
      $: <O, SE, R>(_: Schedule.Schedule<O, NoInfer<E>, SE, R>) => Schedule.Schedule<O, E, SE, R>
    ) => Schedule.Schedule<B, NoInfer<E>, Error, Env>
  ): Effect<A, E | Error, R | Env>
}>(
  2,
  (
    self: Effect<any, any, any>,
    options:
      | Retry.Options<any>
      | Schedule.Schedule<any, any, any, any>
      | ((
        $: <O, SE, R>(_: Schedule.Schedule<O, any, SE, R>) => Schedule.Schedule<O, any, SE, R>
      ) => Schedule.Schedule<any, any, any, any>)
  ) => {
    const schedule = typeof options === "function"
      ? options(identity)
      : Schedule.isSchedule(options)
      ? options
      : buildFromOptions(options)
    return retryOrElse(self, schedule, effect.fail)
  }
)

/** @internal */
export const scheduleFrom = dual<
  <Input, Output, Error, Env>(
    initial: Input,
    schedule: Schedule.Schedule<Output, Input, Error, Env>
  ) => <E, R>(
    self: Effect<Input, E, R>
  ) => Effect<Output, E | Error, R | Env>,
  <Input, E, R, Output, Error, Env>(
    self: Effect<Input, E, R>,
    initial: Input,
    schedule: Schedule.Schedule<Output, Input, Error, Env>
  ) => Effect<Output, E | Error, R | Env>
>(3, <Input, E, R, Output, Error, Env>(
  self: Effect<Input, E, R>,
  initial: Input,
  schedule: Schedule.Schedule<Output, Input, Error, Env>
): Effect<Output, E | Error, R | Env> =>
  effect.flatMap(Schedule.toStepWithMetadata(schedule), (step) => {
    const loop = (input: Input): Effect<Output, E | Error, R | Env> =>
      Pull.matchEffect(step(input), {
        onSuccess: (meta) => effect.flatMap(effect.provideService(self, Schedule.CurrentMetadata, meta), loop),
        onFailure: effect.failCause,
        onDone: effect.succeed
      })
    return loop(initial)
  }))

const passthroughForever = Schedule.passthrough(Schedule.forever)

/** @internal */
export const buildFromOptions = <Input>(options: {
  schedule?: Schedule.Schedule<any, Input, any, any> | undefined
  while?: ((input: Input) => boolean | Effect<boolean, any, any>) | undefined
  until?: ((input: Input) => boolean | Effect<boolean, any, any>) | undefined
  times?: number | undefined
}) => {
  let schedule: Schedule.Schedule<any, Input, any, any> = options.schedule
    ? Schedule.passthrough(options.schedule)
    : passthroughForever
  if (options.while) {
    schedule = Schedule.while(schedule, ({ input }) => {
      const applied = options.while!(input)
      return core.isEffect(applied) ? applied : effect.succeed(applied)
    })
  }
  if (options.until) {
    schedule = Schedule.while(schedule, ({ input }) => {
      const applied = options.until!(input)
      return core.isEffect(applied) ? effect.map(applied, (b) => !b) : effect.succeed(!applied)
    })
  }
  if (options.times !== undefined) {
    schedule = Schedule.while(schedule, ({ attempt }) => effect.succeed(attempt <= options.times!))
  }
  return schedule
}
