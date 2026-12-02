import type * as Schema from "../../Schema.ts"
import * as Str from "../../String.ts"
import * as Model from "./model.ts"

type Pattern = Schema.Annotations.ToArbitrary.Pattern

type Node = Literal | Character | Concatenation | Alternation | Repetition

interface Literal {
  readonly _tag: "Literal"
  readonly value: string
}

interface Character {
  readonly _tag: "Character"
  readonly intervals: ReadonlyArray<Interval>
  readonly preferred: readonly [ReadonlyArray<number>, ReadonlyArray<number>]
  readonly counts: readonly [number, number]
}

interface Concatenation {
  readonly _tag: "Concatenation"
  readonly nodes: ReadonlyArray<Node>
}

interface Alternation {
  readonly _tag: "Alternation"
  readonly nodes: ReadonlyArray<Node>
}

interface Repetition {
  readonly _tag: "Repetition"
  readonly node: Node
  readonly minimum: number
  readonly maximum: number | undefined
}

interface Interval {
  readonly minimum: number
  readonly maximum: number
}

/** @internal */
export interface Compiled {
  readonly minimumLength: number
  readonly generate: (
    state: Model.GenerationState,
    minimumLength: number,
    maximumLength: number
  ) => string | undefined
  readonly shrink: (value: string, minimumLength: number) => ReadonlyArray<string>
  readonly test: (value: string) => boolean
}

const empty: Literal = { _tag: "Literal", value: "" }
const maximumCodePoint = 0x10ffff
const highSurrogateMinimum = 0xd800
const lowSurrogateMaximum = 0xdfff
function interval(minimum: number, maximum = minimum): Interval {
  return { minimum, maximum }
}
const digitIntervals: ReadonlyArray<Interval> = [interval(48, 57)]
const wordIntervals: ReadonlyArray<Interval> = [
  interval(48, 57),
  interval(65, 90),
  interval(95),
  interval(97, 122)
]
const whitespaceIntervals: ReadonlyArray<Interval> = [
  interval(9, 13),
  interval(32),
  interval(160),
  interval(0x1680),
  interval(0x2000, 0x200a),
  interval(0x2028, 0x2029),
  interval(0x202f),
  interval(0x205f),
  interval(0x3000),
  interval(0xfeff)
]
const lineTerminatorIntervals: ReadonlyArray<Interval> = [
  interval(10),
  interval(13),
  interval(0x2028, 0x2029)
]
const codePointIntervals: ReadonlyArray<Interval> = [interval(0, maximumCodePoint)]
const printableAsciiIntervals: ReadonlyArray<Interval> = [interval(32, 126)]
const preferredCodePoints = [
  ...globalThis.Array.from({ length: 95 }, (_, index) => index + 32),
  9,
  10,
  11,
  12,
  13,
  0,
  0x80,
  0xe9,
  0x3a9,
  0x1f600
]

function characterMetadata(intervals: ReadonlyArray<Interval>, length: number) {
  return {
    preferred: preferredCodePoints.filter((codePoint) =>
      codePointLength(codePoint) === length && codePointInIntervals(codePoint, intervals)
    ),
    count: intervals.reduce((count, interval) => count + countCodePointsInInterval(interval, length), 0)
  }
}

function character(intervals: ReadonlyArray<Interval>): Character {
  const one = characterMetadata(intervals, 1)
  const two = characterMetadata(intervals, 2)
  return {
    _tag: "Character",
    intervals,
    preferred: [one.preferred, two.preferred],
    counts: [one.count, two.count]
  }
}

function literal(value: string): Literal {
  return value.length === 0 ? empty : { _tag: "Literal", value }
}

function concatenation(nodes: ReadonlyArray<Node>): Node {
  const flattened: Array<Node> = []
  let pending = ""
  const flush = () => {
    if (pending.length === 0) return
    flattened.push(literal(pending))
    pending = ""
  }
  const append = (node: Node) => {
    if (node._tag === "Literal") {
      pending += node.value
    } else {
      flush()
      flattened.push(node)
    }
  }
  for (const node of nodes) {
    if (node._tag === "Concatenation") {
      for (const child of node.nodes) append(child)
    } else append(node)
  }
  flush()
  return flattened.length === 0 ? empty : flattened.length === 1 ? flattened[0] : {
    _tag: "Concatenation",
    nodes: flattened
  }
}

function alternation(nodes: ReadonlyArray<Node>, wellFormed = false): Node {
  const flattened: Array<Node> = []
  for (const node of nodes) {
    if (node._tag === "Alternation") flattened.push(...node.nodes)
    else flattened.push(node)
  }
  const choices = wellFormed && flattened.length > 1
    ? flattened.filter((node) => node._tag !== "Literal" || Str.isWellFormed(node.value))
    : flattened
  return choices.length === 1 ? choices[0] : { _tag: "Alternation", nodes: choices }
}

function normalizeIntervals(intervals: ReadonlyArray<Interval>): ReadonlyArray<Interval> {
  if (intervals.length <= 1) return intervals
  const sorted = intervals.slice().sort((a, b) => a.minimum - b.minimum || a.maximum - b.maximum)
  const out: Array<Interval> = []
  for (const interval of sorted) {
    const previous = out[out.length - 1]
    if (previous === undefined || interval.minimum > previous.maximum + 1) {
      out.push(interval)
    } else if (interval.maximum > previous.maximum) {
      out[out.length - 1] = { minimum: previous.minimum, maximum: interval.maximum }
    }
  }
  return out
}

function complementIntervals(intervals: ReadonlyArray<Interval>): ReadonlyArray<Interval> {
  const normalized = normalizeIntervals(intervals)
  const out: Array<Interval> = []
  let minimum = 0
  for (const interval of normalized) {
    if (minimum < interval.minimum) out.push({ minimum, maximum: interval.minimum - 1 })
    minimum = Math.max(minimum, interval.maximum + 1)
  }
  if (minimum <= maximumCodePoint) out.push({ minimum, maximum: maximumCodePoint })
  return out
}

function codePointInIntervals(codePoint: number, intervals: ReadonlyArray<Interval>): boolean {
  for (const interval of intervals) {
    if (codePoint < interval.minimum) return false
    if (codePoint <= interval.maximum) return true
  }
  return false
}

function isSurrogate(codePoint: number): boolean {
  return codePoint >= highSurrogateMinimum && codePoint <= lowSurrogateMaximum
}

function codePointLength(codePoint: number): number {
  return codePoint > 0xffff ? 2 : 1
}

function countCodePointsInInterval(interval: Interval, length: number): number {
  const minimum = length === 1 ? interval.minimum : Math.max(interval.minimum, 0x10000)
  const maximum = length === 1 ? Math.min(interval.maximum, 0xffff) : interval.maximum
  if (minimum > maximum) return 0
  if (length === 1 && minimum <= lowSurrogateMaximum && maximum >= highSurrogateMinimum) {
    return maximum - minimum + 1 -
      (Math.min(maximum, lowSurrogateMaximum) - Math.max(minimum, highSurrogateMinimum) + 1)
  }
  return maximum - minimum + 1
}

function codePointAtOffset(interval: Interval, length: number, offset: number): number {
  let codePoint = (length === 1 ? interval.minimum : Math.max(interval.minimum, 0x10000)) + offset
  if (length === 1 && codePoint >= highSurrogateMinimum) codePoint += lowSurrogateMaximum - highSurrogateMinimum + 1
  return codePoint
}

function generateCharacter(node: Character, length: number, state: Model.GenerationState): string | undefined {
  const preferred = node.preferred[length - 1]
  if (preferred.length > 0 && Model.randomInt(state, 1, state.biasFactor) === 1) {
    return globalThis.String.fromCodePoint(preferred[Model.randomIndex(state, preferred.length)])
  }
  const count = node.counts[length - 1]
  if (count === 0) return undefined
  let offset = Model.randomInt(state, 0, count - 1)
  for (const interval of node.intervals) {
    const size = countCodePointsInInterval(interval, length)
    if (offset < size) return globalThis.String.fromCodePoint(codePointAtOffset(interval, length, offset))
    offset -= size
  }
  return undefined
}

function canonicalCharacter(node: Character, length: number): string | undefined {
  const preferred = node.preferred[length - 1][0]
  if (preferred !== undefined) return globalThis.String.fromCodePoint(preferred)
  for (const interval of node.intervals) {
    if (countCodePointsInInterval(interval, length) > 0) {
      return globalThis.String.fromCodePoint(codePointAtOffset(interval, length, 0))
    }
  }
  return undefined
}

function isDecimal(value: string | undefined): boolean {
  return value !== undefined && value >= "0" && value <= "9"
}

function parse(source: string, flags: string, wellFormed: boolean): Node | undefined {
  let index = 0
  let supported = true
  const dotAll = flags.includes("s")
  const unicode = flags.includes("u")
  const alphabetMaximum = unicode ? maximumCodePoint : 0xffff
  const node = parseAlternation(true)
  return supported && index === source.length ? node : undefined

  function characterClass(intervals: ReadonlyArray<Interval>): Character {
    // Limit character classes to the alphabet selected by the Unicode flag.
    return character(
      intervals.flatMap(({ minimum, maximum }) =>
        minimum > alphabetMaximum ? [] : [interval(minimum, Math.min(maximum, alphabetMaximum))]
      )
    )
  }

  function parseAlternation(root = false): Node {
    const nodes = [parseConcatenation()]
    while (peek() === "|") {
      index++
      nodes.push(parseConcatenation())
    }
    // Without the Unicode flag, a surrogate can pair with a literal outside its group.
    return alternation(nodes, wellFormed && (root || unicode))
  }

  function parseConcatenation(): Node {
    const nodes: Array<Node> = []
    while (index < source.length && peek() !== ")" && peek() !== "|") {
      // Leave the final UTF-16 code unit for a possible quantifier.
      const text = consume(/[^.*+?^${}()|[\]\\]+/y)?.[0]
      if (text !== undefined && text.length > 1) nodes.push(literal(text.slice(0, -1)))
      const atom = text === undefined ? parseAtom() : literal(text.slice(-1))
      if (atom === undefined) {
        supported = false
        break
      }
      nodes.push(parseQuantifier(atom))
    }
    return concatenation(nodes)
  }

  function parseAtom(): Node | undefined {
    const token = source[index++]
    switch (token) {
      case "^":
      case "$":
        return empty
      case ".":
        return characterClass(dotAll ? codePointIntervals : complementIntervals(lineTerminatorIntervals))
      case "[":
        return parseCharacterClass()
      case "(":
        return parseGroup()
      case "\\":
        return parseEscape(false)
      case "*":
      case "+":
      case "?":
      case "{":
      case ")":
        return undefined
      default:
        return literal(token)
    }
  }

  function parseGroup(): Node | undefined {
    // Only noncapturing and named groups have a supported prefix.
    if (peek() === "?" && consume(/\?:|\?<(?![=!])[^>]*>/y) === null) return undefined
    const node = parseAlternation()
    if (peek() !== ")") return undefined
    index++
    return node
  }

  // A sticky expression matches only at the current position in the pattern.
  function consume(token: RegExp): RegExpExecArray | null {
    token.lastIndex = index
    const match = token.exec(source)
    if (match) index = token.lastIndex
    return match
  }

  function parseQuantifier(node: Node): Node {
    const match = consume(/(?:[*+?]|\{(\d+)(?:,(\d*))?\})\??/y)
    if (match === null) return node
    let minimum = 0
    let maximum: number | undefined
    switch (match[0][0]) {
      case "+":
        minimum = 1
        break
      case "?":
        maximum = 1
        break
      case "{": {
        minimum = Number(match[1])
        if (!Number.isSafeInteger(minimum)) supported = false
        const upper = match[2] === undefined ? minimum : Number(match[2])
        if (match[2] !== "" && Number.isSafeInteger(upper)) maximum = upper
        break
      }
    }
    return { _tag: "Repetition", node, minimum, maximum }
  }

  function parseCharacterClass(): Node | undefined {
    const negative = peek() === "^"
    if (negative) index++
    const intervals: Array<Interval> = []
    let first = true
    while (index < source.length && (peek() !== "]" || first)) {
      first = false
      const left = parseClassAtom()
      if (left === undefined) return undefined
      if (peek() === "-" && source[index + 1] !== "]") {
        index++
        const right = parseClassAtom()
        if (
          right === undefined || left.length !== 1 || right.length !== 1 ||
          left[0].minimum !== left[0].maximum || right[0].minimum !== right[0].maximum ||
          left[0].minimum > right[0].minimum
        ) return undefined
        intervals.push(interval(left[0].minimum, right[0].minimum))
      } else {
        intervals.push(...left)
      }
    }
    if (peek() !== "]") return undefined
    index++
    return characterClass(negative ? complementIntervals(intervals) : normalizeIntervals(intervals))
  }

  function parseClassAtom(): ReadonlyArray<Interval> | undefined {
    let token = source[index++]
    if (token === "\\") {
      const escaped = parseEscape(true)
      if (escaped?._tag === "Character") return escaped.intervals
      if (escaped?._tag !== "Literal") return undefined
      token = escaped.value
    }
    if (token === undefined) return undefined
    const codePoint = token.codePointAt(0)!
    return [interval(codePoint)]
  }

  function parseEscape(inClass: boolean): Node | undefined {
    const token = source[index++]
    switch (token) {
      case "d":
        return characterClass(digitIntervals)
      case "D":
        return characterClass(complementIntervals(digitIntervals))
      case "w":
        return characterClass(wordIntervals)
      case "W":
        return characterClass(complementIntervals(wordIntervals))
      case "s":
        return characterClass(whitespaceIntervals)
      case "S":
        return characterClass(complementIntervals(whitespaceIntervals))
      case "b":
        return inClass ? literal("\b") : undefined
      case "B":
        return undefined
      case "n":
        return literal("\n")
      case "r":
        return literal("\r")
      case "t":
        return literal("\t")
      case "v":
        return literal("\v")
      case "f":
        return literal("\f")
      case "0":
        return isDecimal(peek()) ? undefined : literal("\0")
      case "c": {
        const control = source[index++]
        if (control === undefined || !/[A-Za-z]/.test(control)) return undefined
        return literal(globalThis.String.fromCharCode(control.toUpperCase().charCodeAt(0) % 32))
      }
      case "x":
        return parseCodePoint(/[\da-f]{2}/iy)
      case "u":
        return parseCodePoint(/\{([\da-f]+)\}|[\da-f]{4}/iy)
      case "p":
      case "P":
      case "k":
        return undefined
      case undefined:
        return undefined
      default:
        return isDecimal(token) ? undefined : literal(token)
    }
  }

  function parseCodePoint(token: RegExp): Node | undefined {
    const match = consume(token)
    if (match === null) return undefined
    const value = Number.parseInt(match[1] ?? match[0], 16)
    if (match[1] !== undefined && (value > maximumCodePoint || isSurrogate(value))) return undefined
    return literal(globalThis.String.fromCodePoint(value))
  }

  function peek(): string | undefined {
    return source[index]
  }
}

interface Lengths {
  // One bit per attainable UTF-16 length keeps cached repetition tables compact.
  readonly words: Array<number>
  // Earlier lengths are complete and never need to be recomputed when this limit grows.
  limit: number
  // Attainable bounds let concatenation skip lengths outside both input domains.
  minimum: number
  maximum: number
}

interface LengthCache {
  readonly nodes: Map<Node, Lengths>
  readonly sequences: Map<ReadonlyArray<Node>, ReadonlyArray<Lengths>>
  readonly sharedRepetitions: Map<Lengths, Array<Lengths>>
  readonly temporaryRepetitions: Map<Lengths, Array<Lengths>>
}

// Zero repetitions (or an empty suffix) can only produce length zero.
const zeroLength: Lengths = { words: [1], limit: Infinity, minimum: 0, maximum: 0 }
// Up to 256 code units, a repetition needs at most 257 rows of nine words each.
const sharedRepetitionLimit = 256

function emptyLengths(): Lengths {
  return { words: [], limit: -1, minimum: Infinity, maximum: -Infinity }
}

function hasLength(lengths: Lengths, length: number): boolean {
  return ((lengths.words[length >>> 5] ?? 0) & (1 << (length & 31))) !== 0
}

function lengthsInRange(lengths: Lengths, minimum: number, maximum: number): Array<number> {
  const values: Array<number> = []
  const upper = Math.min(maximum, lengths.maximum)
  for (let length = Math.max(minimum, lengths.minimum); length <= upper; length++) {
    if (hasLength(lengths, length)) values.push(length)
  }
  return values
}

function hasSingleWidth(lengths: Lengths, limit: number): boolean {
  if (lengths.maximum <= limit) return lengths.minimum === lengths.maximum
  // A previous, larger request may have found other widths. Only count the ones that fit now.
  for (let width = lengths.minimum + 1; width <= limit; width++) {
    if (hasLength(lengths, width)) return false
  }
  return lengths.minimum <= limit
}

function addLength(lengths: Lengths, length: number): void {
  const index = length >>> 5
  lengths.words[index] = (lengths.words[index] ?? 0) | (1 << (length & 31))
  lengths.minimum = Math.min(lengths.minimum, length)
  lengths.maximum = Math.max(lengths.maximum, length)
}

function mergeLengths(out: Lengths, source: Lengths): void {
  out.minimum = Math.min(out.minimum, source.minimum)
  out.maximum = Math.max(out.maximum, source.maximum)
  for (let index = 0; index < source.words.length; index++) {
    out.words[index] = (out.words[index] ?? 0) | (source.words[index] ?? 0)
  }
}

function concatenateLengths(left: Lengths, right: Lengths, limit: number, out = emptyLengths()): Lengths {
  let lower = Math.max(out.limit + 1, left.minimum + right.minimum)
  let upper = Math.min(limit, left.maximum + right.maximum)
  const last = Math.min(left.maximum, upper - right.minimum)
  for (let first = Math.max(left.minimum, lower - right.maximum); first <= last && lower <= upper; first++) {
    if (!hasLength(left, first)) continue
    const end = Math.min(right.maximum, upper - first)
    for (let second = Math.max(right.minimum, lower - first); second <= end; second++) {
      if (hasLength(right, second)) addLength(out, first + second)
    }
    // Later left lengths cannot produce a sum at or below first + right.minimum.
    lower = Math.max(lower, first + right.minimum + 1)
    while (lower <= upper && hasLength(out, lower)) lower++
    while (lower <= upper && hasLength(out, upper)) upper--
  }
  out.limit = limit
  return out
}

function repeatedLengths(child: Lengths, count: number, limit: number, cache: LengthCache): ReadonlyArray<Lengths> {
  const repetitions = limit <= sharedRepetitionLimit ? cache.sharedRepetitions : cache.temporaryRepetitions
  let rows = repetitions.get(child)
  if (rows === undefined) {
    rows = [zeroLength]
    repetitions.set(child, rows)
  }
  for (let index = 1; index <= count; index++) {
    const row = rows[index] ??= emptyLengths()
    if (row.limit < limit) concatenateLengths(child, rows[index - 1], limit, row)
  }
  return rows
}

// Two groups of n repetitions give exactly 2n repetitions. Add one child for an odd count.
function repeatExactly(child: Lengths, count: number, limit: number): Lengths {
  if (count === 0) return zeroLength
  if (count === 1) return child
  const half = repeatExactly(child, Math.floor(count / 2), limit)
  const pairs = concatenateLengths(half, half, limit)
  return count % 2 === 0 ? pairs : concatenateLengths(child, pairs, limit)
}

function repetitionBounds(node: Repetition, child: Lengths, limit: number): readonly [number, number] {
  let smallestPositive = Math.max(1, child.minimum)
  while (smallestPositive <= limit && !hasLength(child, smallestPositive)) smallestPositive++
  const relevant = smallestPositive > limit ? 0 : Math.floor(limit / smallestPositive)
  return [hasLength(child, 0) ? 0 : node.minimum, Math.min(node.maximum ?? relevant, relevant)]
}

function possibleLengths(node: Node, limit: number, cache: LengthCache): Lengths {
  let out = cache.nodes.get(node)
  if (out === undefined) {
    out = emptyLengths()
    cache.nodes.set(node, out)
  }
  if (out.limit >= limit) return out
  switch (node._tag) {
    case "Literal": {
      if (node.value.length <= limit) addLength(out, node.value.length)
      break
    }
    case "Character": {
      if (node.counts[0] > 0 && limit >= 1) addLength(out, 1)
      if (node.counts[1] > 0 && limit >= 2) addLength(out, 2)
      break
    }
    case "Alternation": {
      for (const child of node.nodes) {
        const lengths = possibleLengths(child, limit, cache)
        mergeLengths(out, lengths)
      }
      break
    }
    case "Concatenation": {
      out = sequenceSuffixLengths(node.nodes, limit, cache)[0]
      cache.nodes.set(node, out)
      break
    }
    case "Repetition": {
      const child = possibleLengths(node.node, limit, cache)
      const [minimum, maximum] = repetitionBounds(node, child, limit)
      if (minimum > maximum) break
      if (hasSingleWidth(child, limit)) {
        const width = child.minimum
        const first = width === 0 ? 0 : Math.max(minimum, Math.ceil((out.limit + 1) / width))
        for (let count = first; count <= maximum; count++) addLength(out, count * width)
        break
      }
      if (limit <= sharedRepetitionLimit) {
        const rows = repeatedLengths(child, maximum, limit, cache)
        for (let count = minimum; count <= maximum; count++) mergeLengths(out, rows[count])
        break
      }
      // Discover large ranges without storing a row per count: a{2,5} is aa followed by three optional a's.
      const required = repeatExactly(child, minimum, limit)
      if (minimum === maximum) {
        mergeLengths(out, required)
      } else {
        const optional = emptyLengths()
        mergeLengths(optional, child)
        addLength(optional, 0)
        const tail = repeatExactly(optional, maximum - minimum, limit)
        concatenateLengths(required, tail, limit, out)
      }
      break
    }
  }
  out.limit = limit
  return out
}

function sequenceSuffixLengths(
  nodes: ReadonlyArray<Node>,
  length: number,
  cache: LengthCache
): ReadonlyArray<Lengths> {
  let rows = cache.sequences.get(nodes)
  if (rows === undefined) {
    rows = [...nodes.map(() => emptyLengths()), zeroLength]
    cache.sequences.set(nodes, rows)
  }
  for (let index = nodes.length - 1; index >= 0; index--) {
    if (rows[index].limit < length) {
      concatenateLengths(possibleLengths(nodes[index], length, cache), rows[index + 1], length, rows[index])
    }
  }
  return rows
}

// Shrinking takes the first match. Generation chooses among all matches in the same order.
function chooseInRange(
  minimum: number,
  maximum: number,
  matches: (value: number) => boolean,
  state: Model.GenerationState | undefined
): number | undefined {
  let first = minimum
  while (first <= maximum && !matches(first)) first++
  if (first > maximum) return undefined
  if (state === undefined || first === maximum) return first
  const candidates = [first]
  for (let value = first + 1; value <= maximum; value++) {
    if (matches(value)) candidates.push(value)
  }
  return candidates[Model.randomIndex(state, candidates.length)]
}

function generateSequence(
  nodes: ReadonlyArray<Node>,
  length: number,
  state: Model.GenerationState | undefined,
  cache: LengthCache,
  suffixLengths = sequenceSuffixLengths(nodes, length, cache)
): string | undefined {
  let remaining = length
  let out = ""
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    const nodeLengths = possibleLengths(node, remaining, cache)
    const tailLengths = suffixLengths[index + 1]
    const nodeLength = chooseInRange(
      Math.max(nodeLengths.minimum, remaining - tailLengths.maximum),
      Math.min(nodeLengths.maximum, remaining - tailLengths.minimum),
      (split) => hasLength(nodeLengths, split) && hasLength(tailLengths, remaining - split),
      state
    )
    if (nodeLength === undefined) return undefined
    const value = generateExact(node, nodeLength, state, cache)
    if (value === undefined) return undefined
    out += value
    remaining -= nodeLength
  }
  return remaining === 0 ? out : undefined
}

function generateExact(
  node: Node,
  length: number,
  state: Model.GenerationState | undefined,
  cache: LengthCache
): string | undefined {
  switch (node._tag) {
    case "Literal":
      return node.value.length === length ? node.value : undefined
    case "Character":
      return state === undefined ? canonicalCharacter(node, length) : generateCharacter(node, length, state)
    case "Alternation": {
      const index = chooseInRange(
        0,
        node.nodes.length - 1,
        (i) => hasLength(possibleLengths(node.nodes[i], length, cache), length),
        state
      )
      return index === undefined ? undefined : generateExact(node.nodes[index], length, state, cache)
    }
    case "Concatenation":
      return generateSequence(node.nodes, length, state, cache)
    case "Repetition": {
      const child = possibleLengths(node.node, length, cache)
      const [minimum, maximum] = repetitionBounds(node, child, length)
      if (minimum > maximum) return undefined
      if (hasSingleWidth(child, length)) {
        // Only one count and split are possible. Neither would consume a random choice.
        if (maximum * child.minimum !== length) return undefined
        if (node.node._tag === "Literal") return node.node.value.repeat(maximum)
        let out = ""
        for (let i = 0; i < maximum; i++) {
          const value = generateExact(node.node, child.minimum, state, cache)
          if (value === undefined) return undefined
          out += value
        }
        return out
      }
      const rows = repeatedLengths(child, maximum, length, cache)
      const count = chooseInRange(minimum, maximum, (n) => hasLength(rows[n], length), state)
      if (count === undefined) return undefined
      return generateSequence(
        globalThis.Array(count).fill(node.node),
        length,
        state,
        cache,
        rows.slice(0, count + 1).reverse()
      )
    }
  }
}

function structuralShrinks(
  node: Node,
  regExp: globalThis.RegExp,
  value: string,
  minimumLength: number,
  cache: LengthCache
): ReadonlyArray<string> {
  const lengths = possibleLengths(node, value.length, cache)
  const smaller = lengthsInRange(lengths, minimumLength, value.length - 1)
  const last = smaller.length - 1
  const candidates = last > 2 ? [smaller[0], smaller[Math.floor(last / 2)], smaller[last]] : smaller
  candidates.push(value.length)
  const out: Array<string> = []
  for (const length of candidates) {
    const candidate = generateExact(node, length, undefined, cache)
    if (candidate !== undefined && candidate !== value && !out.includes(candidate) && test(regExp, candidate)) {
      out.push(candidate)
    }
  }
  return out
}

function minimumLength(node: Node): number {
  switch (node._tag) {
    case "Literal":
      return node.value.length
    case "Character":
      return node.intervals.length === 0 ? Number.POSITIVE_INFINITY : node.intervals[0].minimum > 0xffff ? 2 : 1
    case "Alternation":
      return Math.min(...node.nodes.map(minimumLength))
    case "Concatenation":
      return node.nodes.reduce((sum, child) => sum + minimumLength(child), 0)
    case "Repetition":
      return node.minimum === 0 ? 0 : minimumLength(node.node) * node.minimum
  }
}

function test(regExp: RegExp, value: string): boolean {
  regExp.lastIndex = 0
  return regExp.test(value)
}

function hasTrailingAnchor(source: string): boolean {
  if (!source.endsWith("$")) return false
  let backslashes = 0
  for (let index = source.length - 2; index >= 0 && source[index] === "\\"; index--) backslashes++
  return backslashes % 2 === 0
}

function addUnanchoredSurroundings(node: Node, source: string, flags: string): Node {
  const nodes: Array<Node> = []
  const anyCharacters: Repetition = {
    _tag: "Repetition",
    node: character(printableAsciiIntervals),
    minimum: 0,
    maximum: undefined
  }
  if (!flags.includes("y") && !source.startsWith("^")) nodes.push(anyCharacters)
  nodes.push(node)
  if (!hasTrailingAnchor(source)) nodes.push(anyCharacters)
  return concatenation(nodes)
}

/**
 * The private regular-expression AST and its structural translation into generators follow the broad strategy used by
 * fast-check v4.9.0's `stringMatching` arbitrary (MIT). This implementation uses Effect's generation state and an
 * exact UTF-16 length analysis; no fast-check parser or arbitrary is included.
 * https://github.com/dubzzz/fast-check/blob/v4.9.0/packages/fast-check/src/arbitrary/stringMatching.ts
 */
/** @internal */
export function compile(pattern: Pattern, wellFormed = false): Compiled | undefined {
  const { flags, source } = pattern
  // Case folding, multiline assertions, and Unicode sets require dedicated AST semantics. Falling back preserves the
  // contract that a constructively supported pattern never silently ignores one of its flags.
  if (flags.includes("i") || flags.includes("m") || flags.includes("v")) return undefined
  const parsed = parse(source, flags, wellFormed)
  if (parsed === undefined) return undefined
  const node = addUnanchoredSurroundings(parsed, source, flags)
  const regExp = new globalThis.RegExp(source, flags)
  const minimum = minimumLength(node)
  const nodes: LengthCache["nodes"] = new Map()
  const sequences: LengthCache["sequences"] = new Map()
  const sharedRepetitions: LengthCache["sharedRepetitions"] = new Map()
  const operationCache = (): LengthCache => ({ nodes, sequences, sharedRepetitions, temporaryRepetitions: new Map() })
  return {
    minimumLength: minimum,
    generate: (state, minimumLength, maximumLength) => {
      if (minimum === Number.POSITIVE_INFINITY) return undefined
      const cache = operationCache()
      const lengths = possibleLengths(node, maximumLength, cache)
      const candidates = lengthsInRange(lengths, minimumLength, maximumLength)
      if (candidates.length === 0) return undefined
      const offset = Model.randomLength(state, 0, candidates.length - 1)
      const length = candidates[offset]
      const value = generateExact(node, length, state, cache)
      return value !== undefined && test(regExp, value) ? value : undefined
    },
    shrink: (value, minimumLength) => structuralShrinks(node, regExp, value, minimumLength, operationCache()),
    test: (value) => test(regExp, value)
  }
}
