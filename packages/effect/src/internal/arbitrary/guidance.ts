import type { Recording } from "./choices.ts"
import type { Attempt, GenerationRandom } from "./model.ts"
import * as Recipe from "./replay.ts"

export interface Draw {
  readonly seed: string | number
  readonly size: number
  readonly attempt: number
  readonly choices?: ReadonlyArray<number> | undefined
}

interface Parent extends Draw {
  readonly words: ReadonlyArray<number>
  readonly commands: ReadonlyArray<number>
}

export interface Input {
  readonly recipe: string
  readonly inputHash: string
}

const mutate = (parent: Parent, command: boolean, random: GenerationRandom) => {
  const pick = (length: number) => Math.floor(random.nextDoubleUnsafe() * length)
  const words = parent.words.slice()
  const starts = parent.commands
  if (command && starts.length) {
    const a = pick(starts.length)
    const b = a + 1 + pick(Math.min(4, starts.length - a))
    const start = starts[a]
    const end = starts[b] ?? words.length
    // Splice decisions rather than command objects. Rebuilding runs choose,
    // args, preconditions and next again with fresh symbolic references.
    switch (pick(4)) {
      case 0: {
        const block = words.slice(start, end)
        words.splice(starts[pick(starts.length)], 0, ...block)
        break
      }
      case 1:
        words.splice(start, end - start)
        break
      case 2:
        words.splice(start, end - start, ...words.slice(starts[0], starts[1] ?? words.length))
        break
      default:
        words[start] = random.nextUint32()
    }
  } else {
    const index = pick(words.length)
    words[index] = random.nextUint32()
  }
  if (words.length === 0) words.push(random.nextUint32())
  return words.slice(0, Recipe.maxChoices)
}

// Private state for a single sequential check. Neither the corpus nor feedback
// is consulted when regenerating, shrinking or replaying a failure.
export class Guidance {
  readonly features = new Set<string>()
  readonly corpus: Array<Parent> = []
  readonly exported: Array<Input> = []
  readonly options: {
    readonly strategy: "random" | "choices" | "commands"
    readonly initial?: ReadonlyArray<Input> | undefined
    readonly onFeatures?: ((keys: ReadonlyArray<string>) => void) | undefined
    readonly onCorpus?: ((corpus: ReadonlyArray<Input>) => void) | undefined
  }
  readonly fingerprint: (value: unknown) => string
  readonly expired: () => boolean
  readonly initial: Array<Recipe.Recipe & { readonly inputHash: string }> = []
  current: Draw | undefined
  recording: Recording | undefined
  hash: string | undefined
  imported = 0
  mutations = 0
  commandMutations = 0
  runs = 0
  discards = 0
  timed = false
  stale = false
  signals = new Set<string>()

  constructor(options: Guidance["options"], fingerprint: (value: unknown) => string, expired: () => boolean) {
    this.options = options
    this.fingerprint = fingerprint
    this.expired = expired
    if (options.initial) {
      if (options.initial.length > 64) throw new Error("Too many campaign inputs")
      for (const entry of options.initial) {
        const data = Recipe.decode(entry.recipe)
        if (
          !/^[a-f0-9]{16}$/.test(entry.inputHash) || typeof data === "string" || data.path.length ||
          data.failureTag !== "case"
        ) {
          throw new Error("Invalid campaign input")
        }
        this.initial.push({ ...data, inputHash: entry.inputHash })
      }
    }
  }

  begin(fresh: Draw, random: GenerationRandom): Draw {
    const recording = { words: [], commands: [], closed: false }
    this.recording = recording
    this.signals = new Set()
    const input = this.initial[this.imported]
    this.hash = input?.inputHash
    if (input) {
      this.imported++
      return this.current = { seed: input.seed, size: input.size, attempt: input.attempt, choices: input.choices }
    }
    // Spend at least one draw in four exploring independently.
    if (this.options.strategy === "random" || !this.corpus.length || (this.runs + this.discards) % 4 === 0) {
      return this.current = fresh
    }
    const index = random.nextUint32() % 2 ? this.corpus.length - 1 : random.nextUint32() % this.corpus.length
    const parent = this.corpus[index]
    const command = this.options.strategy === "commands" && parent.commands.length > 0
    if (command) this.commandMutations++
    this.mutations++
    return this.current = {
      seed: parent.seed,
      size: Math.max(parent.size, fresh.size),
      attempt: parent.attempt,
      choices: mutate(parent, command, random)
    }
  }

  // Validate and fingerprint before user code gets a chance to mutate the input.
  generated(sample: Attempt<unknown>): void {
    this.recording!.closed = true
    if (this.hash !== undefined) {
      this.stale = sample._tag === "Discarded" || this.fingerprint(sample.value) !== this.hash
    } else if (sample._tag === "Discarded") {
      this.discards++
    } else if (this.options.onCorpus) {
      this.hash = this.fingerprint(sample.value)
    }
  }

  finish(passed: boolean) {
    this.runs++
    const recording = this.recording!
    const current = this.current!
    this.recording = undefined
    let novel = false
    for (const signal of this.signals) {
      if (this.features.size >= 4096) break
      if (this.features.has(signal)) continue
      this.features.add(signal)
      novel = true
    }
    if (passed && this.options.onFeatures) this.options.onFeatures(Array.from(this.signals, this.fingerprint))
    if (!passed || !novel || !recording.words.length || this.options.strategy === "random") return
    if (this.corpus.length >= 64) this.corpus.shift()
    const { words, commands } = recording
    this.corpus.push({ ...current, words, commands })
    // Observing the corpus must not change which parents get mutated.
    if (this.options.onCorpus) {
      const recipe = Recipe.tryEncode({ ...current, path: [], failureTag: "case" })
      if (recipe === null) return
      if (this.exported.length >= 64) this.exported.shift()
      this.exported.push({ recipe, inputHash: this.hash! })
    }
  }
}
