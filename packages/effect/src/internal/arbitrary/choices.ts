import type { GenerationRandom } from "./model.ts"
import { maxChoices } from "./replay.ts"

export interface Recording {
  readonly words: Array<number>
  readonly commands: Array<number>
  closed: boolean
}

// A recorded prefix overrides primitive generation choices, never the
// resulting values. Advance the underlying RNG even on an overridden draw.
// Clones (e.g. flatMap checkpoints) must restore both positions together.
export const playback = (
  source: GenerationRandom,
  prefix: ReadonlyArray<number> | undefined,
  record?: Recording,
  offset = 0
): GenerationRandom => {
  let cursor = offset
  const nextUint32 = () => {
    const position = cursor++
    const generated = source.nextUint32()
    const value = prefix?.[position] ?? generated
    if (record && !record.closed && position < maxChoices) record.words[position] = value
    return value
  }
  const random: GenerationRandom = {
    nextUint32,
    nextDoubleUnsafe: () => ((nextUint32() >>> 5) * 0x4000000 + (nextUint32() >>> 6)) / 0x20000000000000,
    clone: () => playback(source.clone(), prefix, record, cursor),
    snapshot: source.snapshot,
    copyFrom: (other) => {
      source.copyFrom(other)
      cursor = other.position!()
    },
    position: () => cursor,
    markCommand: () => {
      if (record && !record.closed && cursor < maxChoices && record.commands.length < maxChoices) {
        record.commands.push(cursor)
      }
    }
  }
  return random
}
