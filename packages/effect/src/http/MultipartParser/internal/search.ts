interface SearchState {
  readonly needle: Uint8Array
  readonly needleLength: number
  // for each needle index, the length of the longest proper prefix of the needle
  // that ends there
  readonly prefixLengths: Uint32Array

  previousChunk: Uint8Array | undefined
  previousChunkLength: number
  matchIndex: number
}

// given that the last `matched` bytes are the start of the needle, returns how
// many are after reading `byte`
function advance(
  needle: Uint8Array,
  prefixLengths: Uint32Array,
  matched: number,
  byte: number
): number {
  while (matched > 0 && needle[matched] !== byte) {
    matched = prefixLengths[matched - 1]
  }
  return needle[matched] === byte ? matched + 1 : matched
}

function makeState(needle_: string): SearchState {
  const needle = new TextEncoder().encode(needle_)
  const prefixLengths = new Uint32Array(needle.length)
  for (let i = 1, matched = 0; i < needle.length; i++) {
    matched = advance(needle, prefixLengths, matched, needle[i])
    prefixLengths[i] = matched
  }

  return {
    needle,
    needleLength: needle.length,
    prefixLengths,
    previousChunk: undefined,
    previousChunkLength: 0,
    matchIndex: 0
  }
}

export function make(
  needle: string,
  callback: (index: number, chunk: Uint8Array) => void,
  seed?: Uint8Array,
  minimumChunkLength?: number
) {
  const state = makeState(needle)
  const minChunkLength = minimumChunkLength ?? state.needleLength
  if (seed !== undefined) {
    state.previousChunk = seed
    state.previousChunkLength = seed.length
  }

  function makeIndexOf(): (
    chunk: Uint8Array,
    needle: Uint8Array,
    fromIndex: number
  ) => number {
    // on node.js use the Buffer api
    if (
      "Buffer" in globalThis &&
      !("Bun" in globalThis || "Deno" in globalThis)
    ) {
      return function(chunk, needle, fromIndex) {
        return Buffer.prototype.indexOf.call(chunk, needle, fromIndex)
      }
    }

    const skipTable = new Uint8Array(256).fill(state.needle.length)
    for (let i = 0, lastIndex = state.needle.length - 1; i < lastIndex; ++i) {
      skipTable[state.needle[i]] = lastIndex - i
    }

    return function(chunk, needle, fromIndex) {
      const lengthTotal = chunk.length
      let i = fromIndex + state.needleLength - 1

      while (i < lengthTotal) {
        for (
          let j = state.needleLength - 1, k = i;
          j >= 0 && chunk[k] === needle[j];
          j--, k--
        ) {
          if (j === 0) return k
        }
        i += skipTable[chunk[i]]
      }

      return -1
    }
  }

  const indexOf = makeIndexOf()

  // the earliest position from `pos` where the rest of the chunk is the start of
  // the needle, or the chunk length if there is none
  function partialMatchStart(chunk: Uint8Array, pos: number): number {
    const chunkLength = chunk.length
    let matched = 0
    for (let i = Math.max(pos, chunkLength - state.needleLength + 1); i < chunkLength; i++) {
      matched = advance(state.needle, state.prefixLengths, matched, chunk[i])
    }
    return chunkLength - matched
  }

  function write(chunk: Uint8Array): void {
    let chunkLength = chunk.length

    if (state.previousChunk !== undefined) {
      const newChunk = new Uint8Array(state.previousChunkLength + chunkLength)
      newChunk.set(state.previousChunk)
      newChunk.set(chunk, state.previousChunkLength)
      chunk = newChunk
      chunkLength = state.previousChunkLength + chunkLength
      state.previousChunk = undefined
    }

    let pos = 0
    while (pos < chunkLength) {
      const remaining = chunkLength - pos
      if (remaining < minChunkLength) {
        state.previousChunk = chunk.subarray(pos)
        state.previousChunkLength = remaining
        return
      }

      const match = indexOf(chunk, state.needle, pos)

      if (match > -1) {
        if (match > pos) {
          callback(state.matchIndex, chunk.subarray(pos, match))
        }
        state.matchIndex += 1
        pos = match + state.needleLength
        continue
      }

      const end = partialMatchStart(chunk, pos)
      if (end > pos) {
        callback(state.matchIndex, chunk.subarray(pos, end))
      }
      if (end < chunkLength) {
        state.previousChunk = chunk.subarray(end)
        state.previousChunkLength = chunkLength - end
      }
      break
    }
  }

  function end(): void {
    if (state.previousChunk !== undefined && state.previousChunk !== seed) {
      callback(state.matchIndex, state.previousChunk)
    }

    state.previousChunk = seed
    state.previousChunkLength = seed?.length ?? 0
    state.matchIndex = 0
  }

  return { write, end } as const
}
