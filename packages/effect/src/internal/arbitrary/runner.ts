import type {
  Arbitrary,
  ArrayOptions,
  CheckOptions,
  CheckResult,
  Exhausted,
  GenerationDiagnostic,
  GlobalOptions,
  Passed,
  PropertyError,
  PropertyFailure,
  ReturnedFalse,
  SampleError,
  SampleOptions,
  SchemaOptions,
  unfold as unfoldArbitrary
} from "../../Arbitrary.ts"
import * as Cause from "../../Cause.ts"
import * as Effect from "../../Effect.ts"
import * as Fiber from "../../Fiber.ts"
import * as Option from "../../Option.ts"
import { pipeArguments } from "../../Pipeable.ts"
import * as Queue from "../../Queue.ts"
import * as Random from "../../Random.ts"
import type * as Result from "../../Result.ts"
import * as Scheduler from "../../Scheduler.ts"
import type * as Schema from "../../Schema.ts"
import * as Scope from "../../Scope.ts"
import * as Semaphore from "../../Semaphore.ts"
import { done } from "../core.ts"
import * as InternalRecord from "../record.ts"
import * as Arrays from "./array.ts"
import * as Choices from "./choices.ts"
import type { Draw, Guidance } from "./guidance.ts"
import * as Model from "./model.ts"
import * as Recipe from "./replay.ts"
import * as Compiler from "./schema.ts"

/** @internal */
export const TypeId = "~effect/arbitrary/Arbitrary"

let globalOptions: GlobalOptions = {}

export const configureGlobal = (options: GlobalOptions) => {
  globalOptions = { check: { ...options.check }, sample: { ...options.sample } }
}

// A model can distinguish failures more precisely than PropertyError. Keep the
// existing replay format for ordinary properties. Only the token needs the key.
const failureKeys = new WeakMap<object, string>()

/** @internal */
export function registerFailureKey(failure: object, key: string): void {
  failureKeys.set(failure, key)
}

/** @internal */
export const hasFailureKey = (error: unknown): error is object =>
  typeof error === "object" && error !== null && failureKeys.has(error)

function failureTag(outcome: PropertyFailure<unknown>): string {
  if (outcome._tag !== "PropertyError") return outcome._tag
  const error = outcome.error
  // TestProperty preserves the whole cause, while checkEffect sees the typed error.
  if (Cause.isCause(error)) {
    // A failed release must not shrink a command failure into a cleanup-only error.
    for (const reason of error.reasons) {
      if (reason._tag === "Interrupt") continue
      // Finalization can promote a typed failure to a defect.
      const failed = reason._tag === "Fail" ? reason.error : reason.defect
      if (typeof failed !== "object" || failed === null) continue
      const key = failureKeys.get(failed)
      if (key !== undefined) return error.reasons.length === 1 ? key : JSON.stringify([key, "cleanup"])
    }
  }
  return typeof error === "object" && error !== null ? failureKeys.get(error) ?? outcome._tag : outcome._tag
}

const ArbitraryProto = {
  [TypeId]: TypeId,
  pipe() {
    return pipeArguments(this, arguments)
  }
}

function make<A>(generator: Model.Generator<A>): Arbitrary<A> {
  return Object.create(ArbitraryProto, {
    gen: { value: generator }
  })
}

// Each enabled command gets equal weight regardless of its argument cost.
/** @internal */
export function chooseAvailable<A>(choices: ReadonlyArray<Arbitrary<A>>): Arbitrary<A> | undefined {
  if (choices.length === 0) return undefined
  return make(Model.makeGenerator(0, (state) => {
    state.random.markCommand?.()
    const generator = choices[Model.randomIndex(state, choices.length)].gen
    return generator.generate({
      ...state,
      budget: { remaining: generator.minCost + state.size }
    })
  }))
}

function natural(value: number | undefined, fallback: number, label: string): number {
  const out = value ?? fallback
  if (!Number.isSafeInteger(out) || out < 0) throw new Error(`${label} must be a non-negative safe integer`)
  return out
}

function positive(value: number | undefined, fallback: number, label: string): number {
  const out = natural(value, fallback, label)
  if (out === 0) throw new Error(`${label} must be greater than zero`)
  return out
}

interface SeedState {
  readonly first: number
  readonly second: number
}

function mix32(value: number): number {
  // MurmurHash3 fmix32 by Austin Appleby, dedicated to the public domain.
  value ^= value >>> 16
  value = Math.imul(value, 0x85ebca6b)
  value ^= value >>> 13
  value = Math.imul(value, 0xc2b2ae35)
  return (value ^ value >>> 16) >>> 0
}

function hashSeed(seed: string | number): SeedState {
  const value = `${typeof seed}:${seed}`
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code ^ index, 0x85ebca6b)
  }
  return {
    first: mix32(first),
    second: mix32(second ^ value.length)
  }
}

function rotateLeft(value: number, shift: number): number {
  return (value << shift | value >>> (32 - shift)) >>> 0
}

function makeGenerationRandom(
  initialState0: number,
  initialState1: number,
  initialState2: number,
  initialState3: number
): Model.GenerationRandom {
  let state0 = initialState0
  let state1 = initialState1
  let state2 = initialState2
  let state3 = initialState3
  // xoshiro128** 1.1 by David Blackman and Sebastiano Vigna, dedicated to the public domain.
  // https://prng.di.unimi.it/xoshiro128starstar.c
  const nextUint32 = () => {
    const result = Math.imul(rotateLeft(Math.imul(state1, 5), 7), 9) >>> 0
    const temporary = state1 << 9
    state2 ^= state0
    state3 ^= state1
    state1 ^= state2
    state0 ^= state3
    state2 ^= temporary
    state3 = rotateLeft(state3, 11)
    return result
  }
  const nextDoubleUnsafe = () => {
    const high = nextUint32() >>> 5
    const low = nextUint32() >>> 6
    return (high * 0x4000000 + low) / 0x20000000000000
  }
  return {
    nextUint32,
    nextDoubleUnsafe,
    clone: () => makeGenerationRandom(state0, state1, state2, state3),
    copyFrom: (source) => {
      const snapshot = source.snapshot()
      state0 = snapshot[0]
      state1 = snapshot[1]
      state2 = snapshot[2]
      state3 = snapshot[3]
    },
    snapshot: () => [state0, state1, state2, state3]
  }
}

function makeAttemptRandom(seed: SeedState, attempt: number): Model.GenerationRandom {
  // This provides the same per-run isolation targeted by fast-check v4.9.0's jump-before-toss strategy (MIT), while
  // deriving the attempt state directly so replay can jump to it without executing preceding attempts.
  // https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/check/runner/Tosser.ts
  const attemptLow = attempt >>> 0
  const attemptHigh = Math.floor(attempt / 0x100000000) >>> 0
  let state0 = mix32(seed.first ^ attemptLow ^ Math.imul(attemptHigh, 0x9e3779b9))
  const state1 = mix32(seed.second ^ attemptHigh ^ Math.imul(attemptLow, 0x85ebca6b))
  const state2 = mix32(seed.first ^ attemptHigh ^ Math.imul(attemptLow, 0xc2b2ae35) ^ 0x243f6a88)
  const state3 = mix32(seed.second ^ attemptLow ^ Math.imul(attemptHigh, 0x27d4eb2f) ^ 0xb7e15162)
  if ((state0 | state1 | state2 | state3) === 0) state0 = 0x9e3779b9
  return makeGenerationRandom(state0, state1, state2, state3)
}

const generateAttempt = <A>(
  generator: Model.Generator<A>,
  random: Model.GenerationRandom,
  attempt: number,
  size: number,
  shrinks: boolean,
  diagnostics?: Array<GenerationDiagnostic>
): Model.Generation<A> => {
  const biasFactor = 2 + Math.floor(Math.log10(attempt + 1))
  return generator.generate({
    size,
    shrinks,
    diagnostics,
    diagnosticPath: [],
    sequencePath: diagnostics !== undefined && generator.hasSequence ? [] : undefined,
    // This is fast-check v4.9.0's run-dependent numeric bias schedule (MIT). It makes short checks edge-heavy while
    // progressively dedicating more attempts to the complete domain, without becoming part of the public API.
    // https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/check/property/IRawProperty.ts#L92-L95
    biasFactor,
    nullPrototype: (attempt + 1) % (biasFactor * 4) === 0,
    random,
    budget: { remaining: generator.minCost + size }
  })
}

// Only a campaign or a recipe can override the independent per-attempt stream.
const recordedAttempt = <A>(
  generator: Model.Generator<A>,
  draw: Draw,
  recording?: Choices.Recording,
  diagnostics?: Array<GenerationDiagnostic>,
  seed = hashSeed(draw.seed)
) => {
  const random = makeAttemptRandom(seed, draw.attempt)
  return generateAttempt(
    generator,
    draw.choices || recording ? Choices.playback(random, draw.choices, recording) : random,
    draw.attempt,
    draw.size,
    true,
    diagnostics
  )
}

const resolveMasterSeed = (seed: string | number | undefined): Effect.Effect<string | number> =>
  seed === undefined ? Random.nextInt : Effect.succeed(seed)

/** @internal */
export function schema<S extends Schema.Constraint>(
  schema: S,
  options?: SchemaOptions<S["Type"]>
): Arbitrary<S["Type"]> {
  const compiled = Compiler.compile(schema)
  const shrink = options?.shrink
  if (shrink === undefined) return make(compiled)
  const validate = Compiler.compileValidator(schema)
  return make(Model.makeGenerator(
    compiled.minCost,
    (state) =>
      Model.mapGeneration(compiled.generate(state), (attempt) =>
        attempt._tag === "Discarded" || !state.shrinks
          ? attempt
          : Model.sampleFromValidatedShrink(attempt.value, shrink, validate))
  ))
}

/** @internal */
export function constant<A>(value: A): Arbitrary<A> {
  return make(Model.makeGenerator(0, () => Model.makeSample(value)))
}

/** @internal */
export function map<A, B>(self: Arbitrary<A>, f: (value: A) => B): Arbitrary<B> {
  return make(Model.makeGenerator(
    self.gen.minCost,
    (state) =>
      Model.mapGeneration(
        self.gen.generate(state),
        (attempt) => attempt._tag === "Discarded" ? attempt : Model.mapSample(attempt, f)
      ),
    self.gen.hasSequence
  ))
}

/** @internal */
export function filter<A>(self: Arbitrary<A>, predicate: (value: A) => boolean): Arbitrary<A> {
  return make(Model.makeGenerator(
    self.gen.minCost,
    (state) =>
      Model.mapGeneration(self.gen.generate(state), (attempt) => {
        if (attempt._tag === "Discarded") return attempt
        if (!state.shrinks) return predicate(attempt.value) ? attempt : Model.discarded
        const sample = Model.filterSample(attempt, predicate)
        return sample ?? Model.discarded
      }),
    self.gen.hasSequence
  ))
}

/** @internal */
export function filterMap<A, B, X>(
  self: Arbitrary<A>,
  f: (value: A) => Result.Result<B, X>
): Arbitrary<B> {
  const apply = (value: A): Option.Option<B> => {
    const result = f(value)
    return result._tag === "Success" ? Option.some(result.success) : Option.none()
  }
  return make(Model.makeGenerator(
    self.gen.minCost,
    (state) =>
      state.shrinks
        ? Model.filterMapGeneration(self.gen.generate(state), apply)
        : Model.mapGeneration(self.gen.generate(state), (attempt) => {
          if (attempt._tag === "Discarded") return attempt
          const result = apply(attempt.value)
          return Option.isSome(result) ? Model.makeSample(result.value) : Model.discarded
        }),
    self.gen.hasSequence
  ))
}

function lengthBounds(name: string, options?: ArrayOptions) {
  const minimum = options?.minLength ?? 0
  const maximum = options?.maxLength ?? 0xffffffff
  if (
    !Number.isInteger(minimum) || minimum < 0 || minimum > 0xffffffff ||
    !Number.isInteger(maximum) || maximum < minimum || maximum > 0xffffffff
  ) {
    throw new RangeError(`Arbitrary.${name}: expected 0 <= minLength <= maxLength <= 4294967295 with integer lengths`)
  }
  return { minimum, maximum }
}

/** @internal */
export function array<A>(item: Arbitrary<A>, options?: ArrayOptions): Arbitrary<Array<A>> {
  const { minimum, maximum } = lengthBounds("array", options)
  const child = item.gen
  const minCost = minimum === 0 ? 0 : minimum * child.minCost
  return make(Model.makeGenerator(minCost, (state) => {
    const upper = Math.min(
      maximum,
      Math.max(minimum, state.size),
      child.minCost > 0 ? Math.floor(state.budget.remaining / child.minCost) : maximum
    )
    if (upper < minimum) return Model.discarded
    const length = Model.randomLength(state, minimum, upper)
    const children = Array.from({ length }, () => child)
    const order = length < 2 ? undefined : Model.shuffle(state, children.keys())
    const itemState = state.size >= length ? state : { ...state, size: length }
    return Model.mapComputation(
      Model.generateProduct(children, itemState, order, length === 0 ? 0 : length * child.minCost),
      (samples) =>
        samples === undefined ? Model.discarded : Arrays.sample<A>(samples, {
          fixedCount: 0,
          optionalCount: 0,
          repeatCount: length,
          tailCount: 0,
          minimum
        }, state.shrinks)
    )
  }, child.hasSequence))
}

function recordInsufficientLength(
  { diagnostics, sequencePath }: Model.GenerationState,
  minimum: number,
  length: number
): void {
  if (diagnostics === undefined) return
  const path = sequencePath ?? []
  for (let i = 0; i < diagnostics.length; i++) {
    const previous = diagnostics[i]
    if (
      previous._tag === "InsufficientLength" && previous.minimum === minimum &&
      previous.path.length === path.length && previous.path.every((key, index) => key === path[index])
    ) {
      if (previous.length < length) diagnostics[i] = { ...previous, length }
      return
    }
  }
  diagnostics.push({ _tag: "InsufficientLength", path: path.slice(), minimum, length })
}

const maxUnfoldRejections = 100

/** @internal */
export function unfold<S, C extends Arbitrary<any>, A>(
  options: Parameters<typeof unfoldArbitrary<S, C, A>>[0]
): Arbitrary<Array<A>> {
  const { initial, choose, step } = options
  type D = Parameters<typeof step>[1]
  const { minimum, maximum } = lengthBounds("unfold", options)

  const shrink = (items: ReadonlyArray<Model.Retained<D>>, start = 0): Model.ShrinkPull<Model.Attempt<Array<A>>> =>
    Arrays.shrinkEdits(
      items,
      minimum,
      (next, nextStart) => {
        // Compact the fresh edit in place so later edits cannot resurrect skipped decisions.
        const values: Array<A> = []
        let current = initial()
        let ready = false
        for (const item of next) {
          if (!ready) {
            if (choose(current, values.length) === undefined) break
            ready = true
          }
          const result = step(current, item.value, values.length)
          if (Option.isNone(result)) continue
          next[values.length] = item
          values.push(result.value[0])
          current = result.value[1]
          ready = false
        }
        if (values.length < minimum) return Model.discarded
        // Dropping a decision can make an earlier shrink viable again, just like a block deletion.
        const start = values.length < next.length ? 0 : nextStart
        next.length = values.length
        const nextShrinks = next.length > minimum || next.some((item) => item.shrinks !== undefined)
          ? shrink(next, start)
          : undefined
        return Model.makeSample(values, nextShrinks)
      },
      start
    )

  return make(Model.makeGenerator(0, (state) => {
    const length = Model.randomLength(state, minimum, Math.min(maximum, Math.max(minimum, state.size)))
    if (length === 0) return Model.makeSample([])
    const decisions: Array<Model.Sample<D>> | undefined = state.shrinks ? [] : undefined
    const values: Array<A> = []
    let current = initial()
    let rejections = 0
    let child: Model.Generator<D> | undefined
    const childState = makeGenerationState(state, state.random, 0)

    const loop = (attempt?: Model.Attempt<D>): Model.Generation<Array<A>> => {
      while (values.length < length && rejections < maxUnfoldRejections) {
        if (attempt === undefined) {
          child ??= choose(current, values.length)?.gen
          if (child === undefined) break
          childState.budget.remaining = state.budget.remaining + child.minCost
          const generated = child.generate(childState)
          if (!Model.isAttempt(generated)) return Model.flatMapGeneration(generated, loop)
          attempt = generated
        }
        if (attempt._tag === "Discarded") {
          if (values.length < minimum) recordInsufficientLength(state, minimum, values.length)
          return attempt
        }
        const result = step(current, attempt.value, values.length)
        if (Option.isNone(result)) {
          rejections++
        } else {
          state.budget.remaining = Math.min(state.budget.remaining, childState.budget.remaining)
          decisions?.push(attempt)
          values.push(result.value[0])
          current = result.value[1]
          child = undefined
          rejections = 0
        }
        attempt = undefined
      }
      if (values.length < minimum) {
        recordInsufficientLength(state, minimum, values.length)
        return Model.discarded
      }
      if (
        decisions === undefined ||
        (decisions.length <= minimum && !decisions.some((decision) => decision.shrinks !== undefined))
      ) {
        return Model.makeSample(values)
      }
      return Model.makeSampleWithLazyShrinks(values, () => shrink(decisions.map(Model.retain)))
    }

    return loop()
  }, true))
}

/** @internal */
export function all(
  input: Iterable<Arbitrary<any>> | Record<PropertyKey, Arbitrary<any>>
): Arbitrary<any> {
  const iterable = Symbol.iterator in input
  const keys = iterable ? undefined : InternalRecord.ownEnumerableKeys(input)
  const members = iterable
    ? Array.from(input as Iterable<Arbitrary<any>>)
    : keys!.map((key) => (input as Record<PropertyKey, Arbitrary<any>>)[key])
  const generators = members.map((member) => member.gen)
  let minCost = 0
  let hasSequence = false
  for (let index = 0; index < generators.length; index++) {
    minCost += generators[index].minCost
    if (generators[index].hasSequence) hasSequence = true
  }
  const indexes = generators.map((_, index) => index)
  const pathKeys = hasSequence ? (keys ?? indexes) : undefined
  return make(Model.makeGenerator(
    minCost,
    (state) => {
      const order = indexes.length < 2 ? undefined : Model.shuffle(state, indexes)
      return Model.mapComputation(
        Model.generateProduct(generators, state, order, minCost, pathKeys),
        (samples) => {
          if (samples === undefined) return Model.discarded
          return Model.productSample(samples, (samples) => {
            if (keys === undefined) return samples.map((sample) => sample.value)
            const out = Model.makeObject(state.nullPrototype)
            for (let index = 0; index < keys.length; index++) {
              InternalRecord.assignProperty(out, keys[index], samples[index].value)
            }
            return out
          })
        }
      )
    },
    hasSequence
  ))
}

function makeGenerationState(
  state: Model.GenerationState,
  random: Model.GenerationRandom,
  remaining: number
): Model.GenerationState {
  return {
    ...state,
    random,
    budget: { remaining }
  }
}

function flatMapSourcePull<A, B>(
  source: Model.ShrinkPull<Model.Attempt<A>>,
  f: (value: A) => Arbitrary<B>,
  checkpoint: Model.GenerationRandom,
  state: Model.GenerationState,
  residual: number
): Model.ShrinkPull<Model.Attempt<B>> {
  const stack: Array<Model.ShrinkPull<Model.Attempt<A>>> = [source]
  const loop = (): Model.ShrinkPull<Model.Attempt<B>> =>
    Effect.suspend(() => {
      const current = stack[stack.length - 1]
      if (current === undefined) return done()
      return Effect.matchCauseEffect(current, {
        onFailure: Model.onTypedFailure(() => {
          stack.pop()
          return loop()
        }),
        onSuccess: (sourceAttempt) => {
          if (sourceAttempt._tag === "Discarded") return Effect.succeed<Model.Attempt<B>>(sourceAttempt)
          const sourceSample = sourceAttempt
          const target = f(sourceSample.value).gen
          const targetState = makeGenerationState(state, checkpoint.clone(), residual + target.minCost)
          return Effect.flatMapEager(Model.toEffectGeneration(target.generate(targetState)), (attempt) => {
            if (attempt._tag === "Discarded") {
              if (sourceSample.shrinks !== undefined) stack.push(sourceSample.shrinks)
              return Effect.succeed<Model.Attempt<B>>(Model.discarded)
            }
            return Effect.succeed<Model.Attempt<B>>(
              flatMapSample(sourceSample, attempt, f, checkpoint, state, residual)
            )
          })
        }
      })
    })
  return loop()
}

function flatMapSample<A, B>(
  source: Model.Sample<A>,
  target: Model.Sample<B>,
  f: (value: A) => Arbitrary<B>,
  checkpoint: Model.GenerationRandom,
  state: Model.GenerationState,
  residual: number
): Model.Sample<B> {
  // Source-first shrinking followed by permanently closing the source after a dependent shrink follows fast-check
  // v4.9.0's ChainArbitrary topology (MIT).
  // https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/check/arbitrary/definition/Arbitrary.ts#L147-L228
  if (source.shrinks === undefined) return target
  const sourceShrinks = flatMapSourcePull(source.shrinks, f, checkpoint, state, residual)
  const shrinks = target.shrinks === undefined
    ? sourceShrinks
    : Model.concatPulls([sourceShrinks, target.shrinks])
  return Model.makeSample(target.value, shrinks)
}

/** @internal */
export function flatMap<A, B>(self: Arbitrary<A>, f: (value: A) => Arbitrary<B>): Arbitrary<B> {
  return make(Model.makeGenerator(self.gen.minCost, (state) => {
    if (!state.shrinks) {
      return Model.flatMapGeneration(self.gen.generate(state), (source) => {
        if (source._tag === "Discarded") return source
        const target = f(source.value).gen
        const residual = state.budget.remaining
        state.budget.remaining = residual + target.minCost
        return Model.mapGeneration(target.generate(state), (attempt) => {
          state.budget.remaining = Math.min(residual, state.budget.remaining)
          return attempt
        })
      })
    }

    // Unlike fast-check's pre-source checkpoint, Effect captures the isolated PRNG after source generation so a
    // smaller source changes the dependent constraint without rerolling its choices.
    const sourceState = makeGenerationState(state, state.random.clone(), state.budget.remaining)
    return Model.flatMapGeneration(self.gen.generate(sourceState), (source) => {
      if (source._tag === "Discarded") {
        state.random.copyFrom(sourceState.random)
        state.budget.remaining = sourceState.budget.remaining
        return source
      }
      const target = f(source.value).gen
      const residual = sourceState.budget.remaining
      const checkpoint = sourceState.random.clone()
      const targetState = makeGenerationState(state, checkpoint.clone(), residual + target.minCost)
      return Model.mapGeneration(target.generate(targetState), (attempt) => {
        state.random.copyFrom(targetState.random)
        state.budget.remaining = Math.min(residual, targetState.budget.remaining)
        return attempt._tag === "Discarded" ? attempt : flatMapSample(source, attempt, f, checkpoint, state, residual)
      })
    })
  }, true))
}

/** @internal */
export const sampleEffect = Effect.fnUntraced(function*<A>(self: Arbitrary<A>, options?: SampleOptions) {
  const defaults = globalOptions.sample
  const count = natural(options?.count ?? defaults?.count, 10, "count")
  const size = natural(options?.size ?? defaults?.size, 10, "size")
  const maxDiscards = natural(options?.maxDiscards ?? defaults?.maxDiscards, Math.max(100, count * 10), "maxDiscards")
  const seedOption = options?.seed ?? defaults?.seed
  const maxOpsBeforeYield = yield* Scheduler.MaxOpsBeforeYield
  const seed = yield* resolveMasterSeed(seedOption)
  const seedState = hashSeed(seed)
  const values: Array<A> = []
  const diagnostics: Array<GenerationDiagnostic> = []
  let discards = 0
  let attemptIndex = 0
  let attemptsSinceYield = 0
  while (values.length < count) {
    const generated = generateAttempt(
      self.gen,
      makeAttemptRandom(seedState, attemptIndex),
      attemptIndex,
      size,
      false,
      diagnostics
    )
    attemptIndex++
    const attempt = Model.isAttempt(generated) ? generated : yield* generated
    if (attempt._tag === "Generated") {
      values.push(attempt.value)
    } else if (++discards > maxDiscards) {
      const error: SampleError = {
        _tag: "SampleError",
        generated: values.length,
        discards,
        seed,
        diagnostics: diagnostics.slice()
      }
      return yield* Effect.fail(error)
    }
    if (++attemptsSinceYield >= maxOpsBeforeYield) {
      attemptsSinceYield = 0
      yield* Effect.yieldNow
    }
  }
  return values
})

const passedProperty = { _tag: "Passed" } as const
const returnedFalse: ReturnedFalse = { _tag: "ReturnedFalse" }

const evaluateProperty = <A, E, R>(
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  value: A
): Effect.Effect<typeof passedProperty | PropertyFailure<E>, never, R> => {
  const output = property(value)
  if (!Effect.isEffect(output)) return Effect.succeed(output === true ? passedProperty : returnedFalse)
  return Effect.matchCauseEffectEager(output, {
    onFailure: Model.onTypedFailure((error: E) => Effect.succeed<PropertyError<E>>({ _tag: "PropertyError", error })),
    onSuccess: (success) => Effect.succeed(success === true ? passedProperty : returnedFalse)
  })
}

const pullNext = <A>(pull: Model.ShrinkPull<Model.Attempt<A>>): Effect.Effect<Model.Attempt<A> | undefined> =>
  Effect.catchCause(pull, Model.onTypedFailure(() => Effect.succeed(undefined)))

export type Phase = "Search" | "Shrink" | "Root" | "Intermediate" | "Terminal"

/** @internal */
export interface ShrinkObserver {
  /** Some errors (such as exhausted exploration budgets) are not counterexamples. */
  shouldShrink?: (error: unknown) => boolean
  attempts: number
  replayRoot?: "Generated" | "Discarded"
  replayed: number
  readonly record?: (
    outcome: "Discarded" | "Skipped" | "Passed" | "DifferentFailure" | "Accepted",
    input?: unknown
  ) => void
}

export type Evaluation<E> = typeof passedProperty | PropertyFailure<E>

// Normalize once at the API boundary. Only the testing evaluator needs
// traversal coordinates, and they never reach the public property callback.
export type Evaluator<A, E, R> = (
  value: A,
  seed: string | number,
  attempt: number,
  phase: Phase
) => Effect.Effect<Evaluation<E>, never, R>

const shrink = Effect.fnUntraced(function*<A, E, R>(
  initial: Model.Sample<A>,
  initialFailure: PropertyFailure<E>,
  evaluate: (value: A) => Effect.Effect<Evaluation<E>, never, R>,
  maximum: number,
  observer?: ShrinkObserver
) {
  // The first-failing-child traversal and its sibling-index path follow fast-check v4.9.0's counterexample-path model
  // (MIT).
  // https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/check/runner/RunnerIterator.ts
  // https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/check/runner/utils/PathWalker.ts
  if (initialFailure._tag === "PropertyError" && observer?.shouldShrink?.(initialFailure.error) === false) {
    return { current: initial, failure: initialFailure, shrinks: 0, path: [], pulls: 0 }
  }
  const target = failureTag(initialFailure)
  let current = initial
  let failure = initialFailure
  let inspected = 0
  let pulls = 0
  const path: Array<number> = []
  while (inspected < maximum) {
    let index = 0
    let found: Model.Sample<A> | undefined
    while (inspected < maximum) {
      if (current.shrinks === undefined) break
      const candidate = yield* pullNext(current.shrinks)
      if (candidate === undefined) break
      inspected++
      if (observer) observer.attempts = inspected
      if (candidate._tag === "Discarded") {
        observer?.record?.("Discarded")
        continue
      }
      const outcome = yield* evaluate(candidate.value)
      const accepted = outcome._tag !== "Passed" && failureTag(outcome) === target &&
        (outcome._tag !== "PropertyError" || observer?.shouldShrink?.(outcome.error) !== false)
      observer?.record?.(
        accepted ? "Accepted" : outcome._tag === "Passed" ? "Passed" : "DifferentFailure",
        candidate.value
      )
      if (accepted) {
        found = candidate
        failure = outcome
        pulls = inspected
        path.push(index)
        break
      }
      index++
    }
    if (found === undefined) break
    current = found
  }
  return { current, failure, shrinks: path.length, path, pulls }
})

// Exact replay checks each ancestor. A saved regression only needs the
// terminal value, even when the original failure has since been fixed.
const followPath = Effect.fnUntraced(function*<A, R>(
  initial: Model.Sample<A>,
  path: ReadonlyArray<number>,
  accept?: (value: A, terminal: boolean) => Effect.Effect<boolean | "Stop", never, R>,
  observer?: ShrinkObserver
) {
  let current = initial
  let remaining = Recipe.maxPulls
  for (const [depth, targetIndex] of path.entries()) {
    if (current.shrinks === undefined) return { _tag: "ReplayMismatch", reason: "ShrinkPathUnavailable" } as const
    let selected: Model.Sample<A> | undefined
    let index = 0
    while (index <= targetIndex) {
      if (--remaining < 0) return { _tag: "ReplayMismatch", reason: "ReplayLimit" } as const
      const candidate = yield* pullNext(current.shrinks)
      if (candidate === undefined) return { _tag: "ReplayMismatch", reason: "ShrinkPathUnavailable" } as const
      if (observer) observer.attempts++
      if (candidate._tag === "Discarded") {
        observer?.record?.("Discarded")
        continue
      }
      if (index === targetIndex) selected = candidate
      else observer?.record?.("Skipped", candidate.value)
      index++
    }
    current = selected!
    if (accept) {
      const decision = yield* accept(current.value, depth + 1 === path.length)
      if (decision === "Stop") break
      if (!decision) return { _tag: "ReplayMismatch", reason: "ShrinkPassed" } as const
    }
  }
  return { _tag: "Replayed", current } as const
})

const replayRoot = Effect.fnUntraced(function*<A>(self: Arbitrary<A>, recipe: string, observer?: ShrinkObserver) {
  const data = Recipe.decode(recipe)
  if (typeof data === "string") return { _tag: "ReplayMismatch", reason: data } as const
  const generated = recordedAttempt(self.gen, data)
  const attempt = Model.isAttempt(generated) ? generated : yield* generated
  if (observer) observer.replayRoot = attempt._tag
  if (attempt._tag === "Discarded") return { _tag: "ReplayMismatch", reason: "AttemptDiscarded" } as const
  return { _tag: "Root", attempt, data } as const
})

/** @internal */
export const regenerate = Effect.fnUntraced(function*<A>(self: Arbitrary<A>, recipe: string) {
  const root = yield* replayRoot(self, recipe)
  if (root._tag === "ReplayMismatch") return root
  return yield* followPath<A, never>(root.attempt, root.data.path)
})

interface SearchOptions {
  readonly runs: number
  readonly size: number
  readonly maxDiscards: number
  readonly seed: string | number
  readonly maxOpsBeforeYield: number
}

interface SearchCase<A> {
  readonly sample: Model.Sample<A>
  readonly attempt: number
  readonly size: number
  readonly runs: number
  readonly discards: number
}

interface Found<A, E> extends SearchCase<A> {
  readonly _tag: "Found"
  readonly failure: PropertyFailure<E>
}

type SearchResult<A, E> = Passed | Exhausted | Found<A, E>

const largerRetryInterval = 4

// Ordinary sequential and concurrent checks draw in the same order. Only sequential campaigns use feedback.
const makeSearch = <A>(self: Arbitrary<A>, options: SearchOptions, guide?: Guidance) => {
  const seed = hashSeed(options.seed)
  const lastRunIndex = options.runs - 1
  const diagnostics: Array<GenerationDiagnostic> = []
  let runs = 0
  let discards = 0
  let swapBackAt = -1
  let smallestAcceptedSize = 0
  let attemptsSinceYield = 0
  return function*(): Effect.fn.Return<SearchCase<A> | Exhausted | Passed> {
    const scheduledSize = runs === lastRunIndex ? options.size : Math.round(runs * options.size / lastRunIndex)
    let size = scheduledSize
    let largerRetrySize = 1
    while (true) {
      // Both generation and a successful predicate can be fully synchronous.
      // Bound consecutive attempts even when the iterator never yields an Effect.
      if (attemptsSinceYield >= options.maxOpsBeforeYield) {
        attemptsSinceYield = 0
        yield* Effect.yieldNow
      }
      attemptsSinceYield++
      let index = runs + discards
      if (index === swapBackAt) {
        // Use the displaced candidate even if an earlier attempt already succeeded.
        index -= index % largerRetryInterval
      } else if (runs === 0 && size > scheduledSize && index % largerRetryInterval === 0) {
        // Give the larger size to a seeded candidate so it can also produce null-prototype objects.
        index += mix32(seed.first ^ index) % largerRetryInterval
        swapBackAt = index
      }
      let sample: Model.Attempt<A>
      if (guide === undefined) {
        const generated = generateAttempt(self.gen, makeAttemptRandom(seed, index), index, size, true, diagnostics)
        sample = Model.isAttempt(generated) ? generated : yield* generated
      } else {
        if (guide.expired()) {
          guide.timed = true
          return runs > 0 ?
            { _tag: "Passed", runs, discards } :
            { _tag: "Exhausted", runs, discards, seed: options.seed, diagnostics: diagnostics.slice() }
        }
        // Keep mutation decisions independent of the generator's own stream.
        const draw = guide.begin(
          { seed: options.seed, attempt: index, size },
          makeAttemptRandom(seed, index + 0x100000000)
        )
        const generated = recordedAttempt(
          self.gen,
          draw,
          guide.recording,
          diagnostics,
          draw.seed === options.seed ? seed : undefined
        )
        sample = Model.isAttempt(generated) ? generated : yield* generated
        guide.generated(sample)
        if (guide.stale) return { _tag: "Exhausted", runs, discards, seed: options.seed, diagnostics: [] }
      }
      if (sample._tag === "Generated") {
        if (runs === 0 || size < smallestAcceptedSize) smallestAcceptedSize = size
        return { sample, attempt: index, size, runs: ++runs, discards }
      }
      if (++discards > options.maxDiscards) {
        return { _tag: "Exhausted", runs, discards, seed: options.seed, diagnostics: diagnostics.slice() }
      }
      if (runs === 0 && scheduledSize < options.size && (discards === 2 || discards % largerRetryInterval === 0)) {
        // Double at 4, 8, 16, ... discards and reuse that size on intervening larger retries.
        if (discards === largerRetryInterval * largerRetrySize) largerRetrySize *= 2
        size = Math.min(largerRetrySize, options.size)
      } else {
        size = Math.max(scheduledSize, smallestAcceptedSize)
      }
    }
  }
}

const searchSequential = Effect.fnUntraced(function*<A, E, R>(
  next: () => Effect.fn.Return<SearchCase<A> | Exhausted | Passed>,
  evaluate: Evaluator<A, E, R>,
  runs: number,
  seed: string | number,
  guide?: Guidance
): Effect.fn.Return<SearchResult<A, E>, never, R> {
  while (true) {
    const current = yield* next()
    if ("_tag" in current) return current
    const outcome = yield* evaluate(
      current.sample.value,
      guide?.current?.seed ?? seed,
      guide?.current?.attempt ?? current.attempt,
      "Search"
    )
    guide?.finish(outcome._tag === "Passed")
    if (outcome._tag !== "Passed") return { ...current, _tag: "Found", failure: outcome }
    if (current.runs === runs) return { _tag: "Passed", runs, discards: current.discards }
  }
})

const searchConcurrent = Effect.fnUntraced(function*<A, E, R>(
  next: () => Effect.fn.Return<SearchCase<A> | Exhausted | Passed>,
  evaluate: Evaluator<A, E, R>,
  runs: number,
  concurrency: number,
  seed: string | number
): Effect.fn.Return<SearchResult<A, E>, never, R> {
  interface Pending extends SearchCase<A> {
    readonly fiber: Fiber.Fiber<typeof passedProperty | PropertyFailure<E>>
  }
  const queue = yield* Queue.make<Pending | Exhausted | Passed>()
  const window = yield* Semaphore.make(concurrency)
  const scope = yield* Scope.make("parallel")
  const produce = Effect.gen(function*() {
    for (let index = 0; index < runs; index++) {
      // Hold each permit until its result is consumed, bounding both work and buffered results.
      yield* window.take(1)
      const current = yield* next()
      if ("_tag" in current) {
        yield* Queue.offer(queue, current)
        return
      }
      const fiber = yield* Effect.forkIn(
        Effect.suspend(() => evaluate(current.sample.value, seed, current.attempt, "Search")),
        scope
      )
      yield* Queue.offer(queue, { ...current, fiber })
    }
  }).pipe(
    // Queue failure follows already queued cases, so speculative generation defects cannot overtake them.
    Effect.catchCause((cause) => Queue.failCause(queue, cause)),
    Effect.awaitAllChildren
  )
  return yield* Effect.acquireUseRelease(
    Effect.forkIn(produce, scope),
    () =>
      Effect.gen(function*(): Effect.fn.Return<SearchResult<A, E>, never, R> {
        while (true) {
          const current = yield* Queue.take(queue)
          if ("_tag" in current) return current
          const outcome = yield* Fiber.join(current.fiber)
          if (outcome._tag !== "Passed") return { ...current, _tag: "Found", failure: outcome }
          if (current.runs === runs) return { _tag: "Passed", runs, discards: current.discards }
          yield* window.release(1)
        }
      }),
    // Generator and evaluation finalizers can depend on each other, so interrupt them independently before awaiting.
    (_, exit) => Scope.close(scope, exit)
  )
})

/** @internal */
export const checkEffect = <A, E, R>(
  self: Arbitrary<A>,
  property: (value: A) => boolean | Effect.Effect<boolean, E, R>,
  options?: CheckOptions
) => checkEvaluated(self, (value) => evaluateProperty(property, value), options)

/** @internal */
export const checkEvaluated = Effect.fnUntraced(function*<A, E, R>(
  self: Arbitrary<A>,
  evaluate: Evaluator<A, E, R>,
  options?: CheckOptions,
  observer?: ShrinkObserver,
  guide?: Guidance
): Effect.fn.Return<CheckResult<A, E>, never, R> {
  const replay = options?.replay
  if (replay !== undefined) {
    if (replay === null) return { _tag: "ReplayMismatch", reason: "InvalidReplay" }
    const root = yield* replayRoot(self, replay, observer)
    if (root._tag === "ReplayMismatch") return root
    const { attempt, data } = root
    const outcome = yield* evaluate(attempt.value, data.seed, data.attempt, data.path.length ? "Root" : "Terminal")
    if (outcome._tag === "Passed") return { _tag: "ReplayMismatch", reason: "PropertyPassed" }
    // Infrastructure failures terminate traversal immediately. Return the
    // original error so the testing layer can report its stage and cause.
    const stop = outcome._tag === "PropertyError" && observer?.shouldShrink?.(outcome.error) === false
    if (!stop && failureTag(outcome) !== data.failureTag) return { _tag: "ReplayMismatch", reason: "ShrinkPassed" }
    let failure = outcome
    const replayed = yield* followPath(
      attempt,
      stop ? [] : data.path,
      (value, terminal) =>
        Effect.map(evaluate(value, data.seed, data.attempt, terminal ? "Terminal" : "Intermediate"), (next) => {
          if (next._tag === "PropertyError" && observer?.shouldShrink?.(next.error) === false) {
            failure = next
            return "Stop" as const
          }
          if (next._tag === "Passed" || failureTag(next) !== data.failureTag) {
            observer?.record?.(next._tag === "Passed" ? "Passed" : "DifferentFailure", value)
            return false
          }
          failure = next
          if (observer) observer.replayed++
          observer?.record?.("Accepted", value)
          return true
        }),
      observer
    )
    if (replayed._tag === "ReplayMismatch") return replayed
    return {
      _tag: "Falsified",
      initialInput: attempt.value,
      shrunkInput: replayed.current.value,
      failure,
      runs: 1,
      discards: 0,
      shrinks: observer?.replayed ?? data.path.length,
      replay
    }
  }

  const defaults = globalOptions.check
  const runsTarget = positive(options?.runs ?? defaults?.runs, 100, "runs")
  const concurrency = guide ? 1 : positive(options?.concurrency ?? defaults?.concurrency, 1, "concurrency")
  const size = natural(options?.size ?? defaults?.size, 10, "size")
  const maxDiscards = natural(
    options?.maxDiscards ?? defaults?.maxDiscards,
    Math.max(100, runsTarget * 10),
    "maxDiscards"
  )
  const maxShrinks = natural(options?.maxShrinks ?? defaults?.maxShrinks, 100, "maxShrinks")
  const seedOption = options?.seed ?? defaults?.seed
  const maxOpsBeforeYield = yield* Scheduler.MaxOpsBeforeYield
  const seed = yield* resolveMasterSeed(seedOption)
  const next = makeSearch(self, { runs: runsTarget, size, maxDiscards, seed, maxOpsBeforeYield }, guide)
  const result = yield* concurrency === 1
    ? searchSequential(next, evaluate, runsTarget, seed, guide)
    : searchConcurrent(next, evaluate, runsTarget, concurrency, seed)
  if (result._tag !== "Found") return result
  const draw = guide?.current ?? { seed, attempt: result.attempt, size: result.size }
  const minimized = yield* shrink(
    result.sample,
    result.failure,
    (value) => evaluate(value, draw.seed, draw.attempt, "Shrink"),
    maxShrinks,
    observer
  )
  return {
    _tag: "Falsified",
    initialInput: result.sample.value,
    shrunkInput: minimized.current.value,
    failure: minimized.failure,
    runs: result.runs,
    discards: result.discards,
    shrinks: minimized.shrinks,
    replay: minimized.pulls > Recipe.maxPulls ? null : Recipe.tryEncode({
      ...draw,
      path: minimized.path,
      failureTag: failureTag(result.failure)
    })
  }
})
