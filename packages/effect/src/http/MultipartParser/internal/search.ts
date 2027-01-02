const textEncoder = new TextEncoder()

interface SearchState {
  readonly needle: Uint8Array
  readonly needleLength: number
  readonly firstByte: number
  // 256-bit mask of bytes appearing in needle[0 .. needleLength - 2]
  readonly prefixMask: Uint32Array
  // lazily populated: for each needle index, the length of the longest proper
  // prefix of the needle that ends there
  prefixLengths: Uint32Array | undefined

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

function getPrefixLengths(state: SearchState): Uint32Array {
  if (state.prefixLengths === undefined) {
    const needle = state.needle
    const prefixLengths = new Uint32Array(state.needleLength)
    for (let i = 1, matched = 0; i < state.needleLength; i++) {
      matched = advance(needle, prefixLengths, matched, needle[i])
      prefixLengths[i] = matched
    }
    state.prefixLengths = prefixLengths
  }
  return state.prefixLengths
}

function makeState(needle_: string): SearchState {
  const needle = textEncoder.encode(needle_)
  const needleLength = needle.length
  const prefixMask = new Uint32Array(8)
  for (let i = 0; i < needleLength - 1; i++) {
    const b = needle[i]
    prefixMask[b >>> 5] |= 1 << (b & 31)
  }

  return {
    needle,
    needleLength,
    firstByte: needle[0],
    prefixMask,
    prefixLengths: undefined,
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
    const windowStart = Math.max(pos, chunkLength - state.needleLength + 1)
    const firstPos = chunk.indexOf(state.firstByte, windowStart)
    if (firstPos === -1) return chunkLength

    let i = firstPos + 1
    let matched = 1
    while (i < chunkLength && chunk[i] === state.needle[matched]) {
      i++
      matched++
    }
    if (i === chunkLength) return firstPos

    const prefixLengths = getPrefixLengths(state)
    for (; i < chunkLength; i++) {
      matched = advance(state.needle, prefixLengths, matched, chunk[i])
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

      const lastByte = chunk[chunkLength - 1]
      if ((state.prefixMask[lastByte >>> 5] & (1 << (lastByte & 31))) === 0) {
        callback(state.matchIndex, pos === 0 ? chunk : chunk.subarray(pos))
        break
      }

      const end = partialMatchStart(chunk, pos)
      if (end > pos) {
        callback(
          state.matchIndex,
          pos === 0 && end === chunkLength ? chunk : chunk.subarray(pos, end)
        )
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
