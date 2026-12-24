interface SearchState {
  readonly needle: Uint8Array
  readonly needleLength: number

  previousChunk: Uint8Array | undefined
  previousChunkLength: number
  matchIndex: number
}

function makeState(needle_: string): SearchState {
  const needle = new TextEncoder().encode(needle_)

  return {
    needle,
    needleLength: needle.length,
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
    let start = Math.max(pos, chunkLength - state.needleLength + 1)
    for (; start < chunkLength; start++) {
      let i = start
      while (i < chunkLength && chunk[i] === state.needle[i - start]) i++
      if (i === chunkLength) break
    }
    return start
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
