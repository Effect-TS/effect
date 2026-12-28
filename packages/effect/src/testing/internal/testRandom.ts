import * as Effect from "../../Effect.ts"
import { makeSeeded } from "../../internal/seededRandom.ts"
import * as Random from "../../Random.ts"
import * as TestAnnotation from "../TestAnnotation.ts"

export interface State {
  seed: number
  generator: Random.Random | undefined
  readonly ints: Array<number>
  readonly doubles: Array<number>
  readonly recorder: TestAnnotation.Recorder | undefined
}

type Feed = Pick<State, "ints" | "doubles">

// An evaluation can leave a child holding its context. Give each evaluation
// its own service, but defer all seed work and queue copies until first use.
class TestGenerator implements Random.Random {
  readonly #init: () => State
  #state: State | undefined
  constructor(init: () => State) {
    this.#init = init
  }
  get state(): State {
    return this.#state ??= this.#init()
  }
  nextIntUnsafe(): number {
    const state = this.state
    return state.ints.length > 0 ? state.ints.shift()! : generator(state).nextIntUnsafe()
  }
  nextDoubleUnsafe(): number {
    const state = this.state
    return state.doubles.length > 0 ? state.doubles.shift()! : generator(state).nextDoubleUnsafe()
  }
}

const generator = (state: State): Random.Random => {
  if (state.generator === undefined) {
    state.generator = makeSeeded(state.seed)
    state.recorder?.record(TestAnnotation.seed, state.seed)
  }
  return state.generator
}

export const make = (seed: number, recorder: TestAnnotation.Recorder): Random.Random =>
  new TestGenerator(() => ({ seed, recorder, generator: undefined, ints: [], doubles: [] }))

export const stateOf = (random: Random.Random) => random instanceof TestGenerator ? random.state : undefined

const trial = (seed: string | number, attempt: number, feed: Feed) =>
  new TestGenerator(() => {
    const key = `trial/${typeof seed}/${seed}/${attempt}`
    let hash = 0x811c9dc5
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193)
    return {
      seed: hash >>> 0,
      recorder: undefined,
      generator: undefined,
      ints: feed.ints.slice(),
      doubles: feed.doubles.slice()
    }
  })

// Snapshot queued draws before search takes its master seed. Each trial
// and each reduction gets the same prefix and its own generator. Explicit
// replacement Random services retain their own lifetime and semantics.
export const trials = (random: Random.Random) => {
  const state = stateOf(random)
  if (!state) return
  const feed = { ints: state.ints.slice(), doubles: state.doubles.slice() }
  return <A, E, R>(body: Effect.Effect<A, E, R>, seed: string | number, attempt: number) => {
    return Effect.provideService(body, Random.Random, trial(seed, attempt, feed))
  }
}
