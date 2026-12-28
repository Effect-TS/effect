/**
 * Bounded linearizability checks for small histories of Effect operations.
 * A pure specification is evaluated against observations, never against the
 * live implementation during speculative search.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Arbitrary from "../Arbitrary.ts"
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Effect from "../Effect.ts"
import * as Equal from "../Equal.ts"
import * as Exit from "../Exit.ts"
import type * as Layer from "../Layer.ts"
import * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
import * as CheckOutcome from "./internal/checkOutcome.ts"
import type * as Recipe from "./internal/checkRecipe.ts"
import { concurrent, ConcurrentFailure, Expected } from "./internal/concurrentFailure.ts"
import * as Interleaving from "./internal/interleaving.ts"
import * as TestClock from "./TestClock.ts"
import * as TestProperty from "./TestProperty.ts"
import * as TestSearch from "./TestSearch.ts"

/**
 * An observable return value or typed application error.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Outcome<A, E = never> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly error: E }

/**
 * An invocation and its optional response. Event positions are unique within
 * the history. An actor has at most one outstanding call.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Operation<I, A, E = never> {
  readonly id: number
  readonly actor: number
  readonly input: I
  readonly start: number
  readonly end?: number | undefined
  readonly result?: Outcome<A, E> | undefined
}

/**
 * Pure, deterministic sequential semantics. Return a fresh state and expected
 * result, including expected errors. Returning undefined means unsupported.
 * Do not mutate states, inputs or results, which are shared between branches.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Specification<M, I, A, E = never> {
  readonly initial: M
  readonly step: (state: M, input: I) => { readonly state: M; readonly result: Outcome<A, E> } | undefined
  readonly matches?: ((expected: Outcome<A, E>, actual: Outcome<A, E>) => boolean) | undefined
}

/**
 * Limits for one oracle invocation. Defaults are 16 calls, 10,000 candidate
 * transitions and 100 live milliseconds. At most 24 calls are supported.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Limits {
  readonly maxOperations?: number | undefined
  readonly maxStates?: number | undefined
  readonly timeLimitMs?: number | undefined
}

/**
 * A witness lists operation IDs. A conflict describes the longest compatible
 * prefix and one observation that prevented its extension.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Verdict<A, E = never> =
  | { readonly _tag: "Linearizable"; readonly order: ReadonlyArray<number>; readonly states: number }
  | {
    readonly _tag: "NonLinearizable"
    readonly prefix: ReadonlyArray<number>
    readonly operation: number
    readonly expected: Outcome<A, E>
    readonly states: number
  }
  | {
    readonly _tag: "Inconclusive"
    readonly reason: "InvalidHistory" | "Incomplete" | "Unsupported" | "Operations" | "States" | "Time"
    readonly states: number
  }

const natural = (n: number) => Number.isSafeInteger(n) && n >= 0

/**
 * Look for a sequential ordering that respects both actor order and responses
 * preceding another invocation. Overlapping operations can linearize in either
 * order. Only an exhaustive rejection proves a violation. Time is checked
 * between calls to the synchronous specification.
 *
 * @stability unstable
 * @category checking
 * @since 4.3.0
 */
export const linearize = <M, I, A, E = never>(
  history: ReadonlyArray<Operation<I, A, E>>,
  spec: Specification<M, I, A, E>,
  limits?: Limits
): Verdict<A, E> => {
  const calls = limits?.maxOperations ?? 16
  const maxStates = limits?.maxStates ?? 10000
  const time = limits?.timeLimitMs ?? 100
  const clock = Clock.Clock.defaultValue()
  const start = clock.monotonicTimeNanosUnsafe()
  const expired = () => Number(clock.monotonicTimeNanosUnsafe() - start) >= time * 1e6
  let states = 0
  type Unknown = Extract<Verdict<A, E>, { _tag: "Inconclusive" }>
  const unknown = (reason: Unknown["reason"]): Unknown => ({ _tag: "Inconclusive", reason, states })
  if (!natural(calls) || history.length > Math.min(calls, 24)) return unknown("Operations")
  if (!natural(maxStates)) return unknown("States")
  if (!Number.isFinite(time) || time <= 0) return unknown("Time")
  const events = new Set<number>()
  const ids = new Set<number>()
  const predecessors: Array<number> = []
  for (const op of history) {
    if (op.end === undefined || op.result === undefined) return unknown("Incomplete")
    if (op.result._tag !== "Success" && op.result._tag !== "Failure") return unknown("InvalidHistory")
    if (
      !natural(op.actor) || !natural(op.id) || !natural(op.start) || !natural(op.end) ||
      op.end <= op.start || events.has(op.start) || events.has(op.end) || ids.has(op.id)
    ) {
      return unknown("InvalidHistory")
    }
    ids.add(op.id)
    events.add(op.start)
    events.add(op.end)
  }
  for (const op of history) {
    let mask = 0
    for (const [i, other] of history.entries()) {
      if (other.end! < op.start) mask |= 1 << i
      else if (other !== op && other.actor === op.actor && other.start < op.end!) return unknown("InvalidHistory")
    }
    predecessors.push(mask)
  }
  const order: Array<number> = []
  let conflict: Extract<Verdict<A, E>, { _tag: "NonLinearizable" }> | undefined
  let unsupported = false
  const search = (state: M, used: number): Verdict<A, E> | undefined => {
    if (expired()) return unknown("Time")
    if (order.length === history.length) return { _tag: "Linearizable", order: order.slice(), states }
    for (let i = 0; i < history.length; i++) {
      const bit = 1 << i
      if ((used & bit) || (predecessors[i] & ~used)) continue
      if (states >= maxStates) return unknown("States")
      states++
      const op = history[i]
      const next = spec.step(state, op.input)
      if (next === undefined) {
        unsupported = true
      } else if ((spec.matches ?? Equal.equals)(next.result, op.result!)) {
        order.push(op.id)
        const witness = search(next.state, used | bit)
        if (witness) return witness
        order.pop()
      } else if (!conflict || conflict.prefix.length < order.length) {
        conflict = { _tag: "NonLinearizable", prefix: order.slice(), operation: op.id, expected: next.result, states }
      }
      if (expired()) return unknown("Time")
    }
    return undefined
  }
  const witness = search(spec.initial, 0)
  return witness ?? (unsupported || !conflict ? unknown("Unsupported") : { ...conflict, states })
}

/**
 * Generated programs contain independent actor inputs and an editable stream
 * of choices. Setup runs before the actors and final reads run after they join.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Scenario<I> {
  readonly setup?: ReadonlyArray<I> | undefined
  readonly actors: ReadonlyArray<ReadonlyArray<I>>
  readonly final?: ReadonlyArray<I> | undefined
  readonly choices: ReadonlyArray<number>
}

/**
 * Generate and shrink actor programs, individual arguments and decisions.
 * For dependent programs use an arbitrary of scenarios built with
 * `Arbitrary.unfold` to retain only calls with available dependencies.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const scenarios = <I>(input: Arbitrary.Arbitrary<I>, options?: {
  readonly setup?: ReadonlyArray<NoInfer<I>> | undefined
  readonly final?: ReadonlyArray<NoInfer<I>> | undefined
  readonly maxActors?: number | undefined
  readonly maxCalls?: number | undefined
  readonly maxChoices?: number | undefined
}): Arbitrary.Arbitrary<Scenario<I>> => {
  const actors = options?.maxActors ?? 2
  const calls = options?.maxCalls ?? 3
  const choices = options?.maxChoices ?? 16
  if (
    !natural(actors) || actors < 1 || actors > 4 || !natural(calls) || calls < 1 ||
    actors * calls + (options?.setup?.length ?? 0) + (options?.final?.length ?? 0) > 24 ||
    !natural(choices) || choices > 256
  ) throw new RangeError("Invalid concurrent scenario limits")
  return Arbitrary.all({
    setup: Arbitrary.Constant(options?.setup ?? []),
    actors: Arbitrary.array(Arbitrary.array(input, { minLength: 1, maxLength: calls }), {
      minLength: 1,
      maxLength: actors
    }),
    final: Arbitrary.Constant(options?.final ?? []),
    choices: Arbitrary.array(
      Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: actors - 1 }))),
      {
        maxLength: choices
      }
    )
  })
}

/**
 * Versioned logical schedule. Each pair holds the runnable actor bitmask
 * and selected actor. A zero mask records the next virtual timestamp in ms.
 * Actors 4 and 5 are reserved for setup and final observations.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Schedule = Recipe.Schedule

/**
 * Resolve a successful setup or same-actor result by its zero-based index.
 * Resolution runs before invocation. Missing, failed or forward references
 * invalidate the scenario.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Resolve<A> = (from: "setup" | "actor", index: number) => A

/**
 * Each call executes exactly once. The specification sees its resolved
 * input. Invariants observe only quiescent boundaries. Keep inputs and
 * observed results immutable.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Model<M, I, A, E = never, R = never> extends Specification<M, I, A, E> {
  readonly execute: (input: I) => Effect.Effect<A, E, R>
  readonly bind?: ((input: I, resolve: Resolve<A>) => I) | undefined
  readonly invariant?: ((phase: "setup" | "final") => Effect.Effect<boolean, never, R>) | undefined
}

/**
 * Incomplete exploration is distinct from a proven counterexample.
 * Defects and interruption propagate through the ordinary Effect cause.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Report<I, A, E = never> {
  readonly history: ReadonlyArray<Operation<I, A, E>>
  readonly schedule: Schedule
  readonly verdict:
    | Verdict<A, E>
    | { readonly _tag: "Invariant"; readonly phase: "setup" | "final" }
    | { readonly _tag: "Inconclusive"; readonly reason: Interleaving.Stop | "InvalidReference" | "InvalidScenario" }
}

const invalidReference = Symbol("InvalidReference")

/**
 * Execute one scenario under a private scheduler and TestClock. Only advance
 * time when no actor is runnable. Pass a previous schedule to require exactly
 * the same runnable sets, decisions and time advances.
 *
 * @stability unstable
 * @category running
 * @since 4.3.0
 */
export const run = Effect.fnUntraced(function*<M, I, A, E, R>(
  scenario: Scenario<I>,
  model: Model<M, I, A, E, R>,
  options?: Limits & { readonly replay?: Schedule | undefined; readonly maxSteps?: number | undefined }
): Effect.fn.Return<Report<I, A, E>, never, R | Scope.Scope> {
  const plan: Interleaving.Plan = {
    choices: scenario.choices,
    choice: 0,
    steps: [],
    replay: options?.replay,
    limit: options?.maxSteps ?? 128
  }
  const history: Array<Operation<I, A, E>> = []
  const report = (verdict: Report<I, A, E>["verdict"]): Report<I, A, E> => ({
    history,
    schedule: { version: 1, steps: plan.steps },
    verdict
  })
  const setup = scenario.setup ?? []
  const final = scenario.final ?? []
  if (
    !natural(plan.limit) || plan.limit > 256 || !scenario.actors.length || scenario.actors.length > 4 ||
    scenario.choices.length > 256 || !scenario.choices.every(natural)
  ) {
    return report({ _tag: "Inconclusive", reason: "InvalidScenario" })
  }
  const count = setup.length + final.length + scenario.actors.reduce((n, calls) => n + calls.length, 0)
  if (count > Math.min(24, options?.maxOperations ?? 16)) {
    return report({ _tag: "Inconclusive", reason: "Operations", states: 0 })
  }
  if (plan.replay && (plan.replay.version !== 1 || plan.replay.steps.length > 256)) {
    return report({ _tag: "Inconclusive", reason: "StaleSchedule" })
  }
  const clock = yield* TestClock.make()
  // The driver owns the sleeps. Disable the live warning task before actors start.
  yield* clock.adjust(0)
  return yield* Interleaving.scoped(
    clock,
    Effect.gen(function*(): Effect.fn.Return<Report<I, A, E>, never, R> {
      let event = 0
      let invalid = false
      const shared: Array<Outcome<A, E>> = []
      const actor = (id: number, calls: ReadonlyArray<I>) => ({
        id,
        body: Effect.gen(function*() {
          const local: Array<Outcome<A, E>> = []
          const resolve: Resolve<A> = (from, index) => {
            const result = (from === "setup" ? shared : local)[index]
            if (!natural(index) || result?._tag !== "Success") throw invalidReference
            return result.value
          }
          for (const [position, call] of calls.entries()) {
            if (position > 0) yield* Effect.yieldNow
            if (invalid) return
            let input = call
            if (model.bind) {
              try {
                input = model.bind(call, resolve)
              } catch (error) {
                if (error !== invalidReference) throw error
                invalid = true
                return
              }
            }
            const op = { id: history.length, actor: id, input, start: event++ }
            history.push(op)
            const exit = yield* Effect.exit(model.execute(input))
            let result: Outcome<A, E>
            if (Exit.isSuccess(exit)) {
              result = { _tag: "Success", value: exit.value }
            } else {
              const reason = exit.cause.reasons[0]
              if (exit.cause.reasons.length !== 1 || !Cause.isFailReason(reason)) {
                return yield* Effect.orDie(Effect.failCause(exit.cause))
              }
              result = { _tag: "Failure", error: reason.error }
            }
            history[op.id] = { ...op, end: event++, result }
            local.push(result)
            if (id === 4) shared.push(result)
          }
        })
      })
      for (const phase of ["setup", "actors", "final"] as const) {
        const group = phase === "actors" ?
          scenario.actors.map((calls, i) => actor(i, calls)) :
          phase === "setup" ?
          setup.length ? [actor(4, setup)] : [] :
          final.length
          ? [actor(5, final)]
          : []
        if (group.length) {
          const stop = yield* Interleaving.drive(plan, clock, group)
          if (stop) return report({ _tag: "Inconclusive", reason: stop })
          if (invalid) return report({ _tag: "Inconclusive", reason: "InvalidReference" })
        }
        const invariant = model.invariant
        if (phase !== "actors" && invariant) {
          // Invariants can sleep too. Drive them with the same clock, replay
          // cursor and step budget as the commands in their phase.
          let valid = false
          const stop = yield* Interleaving.drive(plan, clock, [{
            id: phase === "setup" ? 4 : 5,
            body: Effect.gen(function*() {
              valid = yield* invariant(phase)
            })
          }])
          if (stop) return report({ _tag: "Inconclusive", reason: stop })
          if (valid) continue
          if (plan.replay && plan.steps.length !== plan.replay.steps.length) {
            return report({ _tag: "Inconclusive", reason: "StaleSchedule" })
          }
          return report({ _tag: "Invariant", phase })
        }
      }
      if (plan.replay && plan.steps.length !== plan.replay.steps.length) {
        return report({ _tag: "Inconclusive", reason: "StaleSchedule" })
      }
      return report(linearize(history, model, options))
    })
  )
}, Effect.scoped)

/**
 * A fixture is rebuilt for every attempt, accepted or rejected shrink, and
 * replay. The step limit covers the entire scenario, including clock advances.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Options<Out = never, F = never, In = never> extends TestProperty.Options {
  readonly fixture?: Layer.Layer<Out, F, In> | undefined
  readonly limits?: (Limits & { readonly maxSteps?: number | undefined }) | undefined
}

/**
 * Check generated scenarios. The ordinary property shrinker reduces the
 * scenario and choices, rerunning the driver and oracle for every candidate.
 * With opt-in search, runnable sets and actor switches provide feedback.
 *
 * @stability unstable
 * @category checking
 * @since 4.3.0
 */
export function check<M, I, A, E, R, O extends [options?: Options<never, unknown, unknown> | undefined]>(
  programs: Arbitrary.Arbitrary<Scenario<I>>,
  model: Model<M, I, A, E, R>,
  ...options: O
): Effect.Effect<void, TestProperty.CheckError, CheckOutcome.Requirements<Exclude<R, Scope.Scope>, O[0]>>
export function check<M, I, A, E, R>(
  programs: Arbitrary.Arbitrary<Scenario<I>>,
  model: Model<M, I, A, E, R>,
  options?: Options<never, unknown, unknown>
): Effect.Effect<void, TestProperty.CheckError, unknown> {
  const settings = { ...options, [concurrent]: true }
  return TestProperty.check({ scenario: programs }, ({ scenario }) =>
    Effect.gen(function*() {
      const replay = yield* Expected
      const result = yield* CheckOutcome.at(run(scenario, model, { ...options?.limits, replay }), "Operation")
      if (options?.search && !replay) {
        let previous = -1
        for (const [mask, actor] of result.schedule.steps) {
          if (!mask) {
            TestSearch.cover("clock")
            continue
          }
          TestSearch.cover("ready/" + mask + "/" + previous + "/" + actor)
          previous = actor
        }
      }
      if (result.verdict._tag !== "Linearizable") {
        return yield* Effect.fail(new ConcurrentFailure(result))
      }
    }), settings)
}
