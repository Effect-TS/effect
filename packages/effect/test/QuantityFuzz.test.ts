import { describe, it } from "@effect/vitest"
import { assertTrue } from "@effect/vitest/utils"
import { BigDecimal, Equal, Quantity, Result } from "effect"
import * as fc from "fast-check"

const runs = { numRuns: Number(process.env.QUANTITY_RUNS ?? 10000) }
const Billing = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {}, "1": { "%": -2 } })

// An independent reader of the documented rules: a character scanner, no regular expressions
type Notation = {
  decimal: "." | ","
  group: string
  grouping: "thousands" | "indian"
  space: string
  read: typeof Quantity.readings.lenient
}
const spaces = [" ", " ", " ", " "]
const whitespace = [...spaces, "\t"]
const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹"
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9"

const reference = (
  input: string,
  { decimal, group, grouping, read, space }: Notation
): Quantity.Quantity | undefined => {
  if (input.length > read.maximumLength) return undefined
  let s = input
  if (read.extraSpace) {
    let a = 0
    let b = s.length
    while (a < b && whitespace.includes(s[a])) a++
    while (b > a && whitespace.includes(s[b - 1])) b--
    s = s.slice(a, b)
  }
  let i = 0
  let negative = false
  if (s[i] === "-" || (read.unicodeMinus && s[i] === "−")) negative = (i++, true)
  else if (read.plus && s[i] === "+") i++
  // The integer part: grouped by three, or plain
  const separators = group === ""
    ? []
    : read.lookalikes && spaces.includes(group)
    ? spaces
    : read.lookalikes && (group === "'" || group === "’")
    ? ["'", "’"]
    : [group]
  const start = i
  while (isDigit(s[i])) i++
  let integer = s.slice(start, i)
  let grouped = false
  if (separators.length > 0 && grouping === "indian" && integer.length >= 1 && integer.length <= 2) {
    // Runs after separators: groups of two, the last of three
    let j = i
    const runs: Array<string> = []
    while (separators.includes(s[j]) && isDigit(s[j + 1])) {
      let k = j + 1
      while (isDigit(s[k])) k++
      runs.push(s.slice(j + 1, k))
      j = k
    }
    // The longest prefix of runs that is two-digit groups closed by a three-digit one
    let take = -1
    for (let r = 0; r < runs.length; r++) {
      if (runs[r].length === 3) take = r
      if (runs[r].length !== 2) break
    }
    if (take >= 0) {
      integer += runs.slice(0, take + 1).join("")
      for (let r = 0; r <= take; r++) i += 1 + runs[r].length
      grouped = true
    }
  } else if (separators.length > 0 && grouping === "thousands" && integer.length >= 1 && integer.length <= 3) {
    // Greedy groups of exactly three digits after a separator
    let j = i
    let chunks = ""
    while (
      separators.includes(s[j]) && isDigit(s[j + 1]) && isDigit(s[j + 2]) && isDigit(s[j + 3]) && !isDigit(s[j + 4])
    ) {
      chunks += s.slice(j + 1, j + 4)
      j += 4
    }
    if (chunks !== "") {
      integer += chunks
      i = j
      grouped = true
    }
  }
  const head = s.slice(start, start + 1)
  if (!grouped && integer !== "") {
    if (separators.length > 0 && !read.ungrouped && integer.length > 3) return undefined
    if (!read.leadingZeros && head === "0" && integer.length > 1) return undefined
  }
  if (grouped && !read.leadingZeros && head === "0") return undefined
  let fraction = ""
  let hasPoint = false
  if (s[i] === decimal) {
    let j = i + 1
    while (isDigit(s[j])) j++
    fraction = s.slice(i + 1, j)
    if (fraction !== "" || read.trailingPoint) {
      hasPoint = true
      i = j
    }
  }
  void hasPoint
  if (integer === "" && (!read.bareFraction || fraction === "")) return undefined
  // The exponent
  let exponent = 0
  const before = () => i
  const startOfExponent = i
  const signs = (c: string | undefined) => c === "-" || (read.plus && c === "+") || (read.unicodeMinus && c === "−")
  const readSigned = (j: number): [number, number] | undefined => {
    let k = j
    const minus = s[k] === "-" || s[k] === "−"
    if (signs(s[k])) k++
    const from = k
    while (isDigit(s[k])) k++
    if (k === from) return undefined
    return [(minus ? -1 : 1) * Number(s.slice(from, k)), k]
  }
  if (read.scientific && (s[i] === "e" || s[i] === "E")) {
    const r = readSigned(i + 1)
    if (r !== undefined) [exponent, i] = r
  }
  // One exponent form at most
  if (before() === startOfExponent && read.timesTen) {
    let j = i
    if (read.extraSpace) { while (whitespace.includes(s[j])) j++ }
    if (s[j] === "×" || s[j] === "·" || s[j] === "*") {
      j++
      if (read.extraSpace) { while (whitespace.includes(s[j])) j++ }
      if (s[j] === "1" && s[j + 1] === "0") {
        j += 2
        if (s[j] === "^") {
          const r = readSigned(j + 1)
          if (r !== undefined) [exponent, i] = r
        } else {
          let k = j
          const minus = s[k] === "⁻"
          if (minus) k++
          let text = ""
          while (s[k] !== undefined && superscripts.includes(s[k])) text += superscripts.indexOf(s[k++])
          if (text !== "") [exponent, i] = [(minus ? -1 : 1) * Number(text), k]
        }
      }
    }
  }
  if (!(Math.abs(exponent) <= read.maximumExponent)) return undefined
  // The gap, then the unit
  let rest = s.slice(i)
  if (rest !== "") {
    let gap = 0
    while (gap < rest.length && whitespace.includes(rest[gap])) gap++
    const exact = space === "" ? 0 : (rest.startsWith(space) ? space.length : -1)
    let skip: number
    if (read.extraSpace) {
      skip = gap
      if (gap === 0 && space !== "" && !read.attachedUnit) return undefined
    } else if (exact >= 0) skip = exact
    else if (read.attachedUnit && space !== "") skip = 0
    else return undefined
    rest = rest.slice(skip)
    if (rest === "") return undefined
  }
  const digits = BigInt(integer.replace(/\D/g, "") + fraction || "0")
  const amount = BigDecimal.make(negative ? -digits : digits, fraction.length - exponent)
  if (rest === "") return read.unitless ? Quantity.make(amount, Quantity.one) : undefined
  const unit = Quantity.parseUnit(rest, Billing)
  // A unit's power of ten is bounded like an exponent, though never below the vocabulary's own (k€: 3)
  if (Result.isFailure(unit) || Math.abs(unit.success.scale) > Math.max(read.maximumExponent, 3)) return undefined
  return Quantity.make(amount, unit.success)
}

// Mostly on, so that texts are often accepted and each switch is still seen off
const often = fc.integer({ min: 0, max: 7 }).map((n) => n > 0)

const notation = fc.record({
  decimal: fc.constantFrom(".", ","),
  group: fc.constantFrom("", " ", " ", ".", ",", "'", "’"),
  grouping: fc.constantFrom("thousands", "thousands", "indian"),
  space: fc.constantFrom(" ", "", " "),
  read: fc.record({
    scientific: often,
    timesTen: often,
    plus: often,
    unicodeMinus: often,
    bareFraction: often,
    trailingPoint: fc.boolean(),
    leadingZeros: often,
    extraSpace: often,
    attachedUnit: often,
    lookalikes: often,
    ungrouped: often,
    unitless: often,
    maximumExponent: fc.constantFrom(0, 3, 1000, 1000, 1000),
    maximumLength: fc.constantFrom(8, 1000, 1000, 1000)
  })
}).filter((n) => n.group !== n.decimal) as fc.Arbitrary<Notation>

// Texts shaped like amounts: each part drawn from valid and near-valid variants, sometimes corrupted
const integerPart = (group: string) =>
  fc.oneof(
    fc.stringMatching(/^[1-9]\d{0,8}$/),
    fc.constantFrom("0", "00", "007", ""),
    fc.tuple(
      fc.stringMatching(/^[1-9]\d{0,2}$/),
      fc.constantFrom(group, group, group, " ", "\u00A0", "\u202F", "\u2009", ".", ",", "'", "’"),
      fc.array(fc.oneof(fc.stringMatching(/^\d{3}$/), fc.stringMatching(/^\d{3}$/), fc.stringMatching(/^\d{2,4}$/)), {
        minLength: 1,
        maxLength: 3
      })
    ).map(([head, separator, chunks]) => head + chunks.map((chunk) => separator + chunk).join(""))
  )
const amountText = (n: Notation) =>
  fc.tuple(
    fc.constantFrom("", "", "", "-", "+", "−"),
    integerPart(n.group),
    fc.constantFrom("", "", n.decimal, n.decimal, ".", ","),
    fc.constantFrom("", "", "5", "25", "125", "0"),
    fc.constantFrom(
      "",
      "",
      "",
      "e3",
      "E-2",
      "e+1",
      "e−4",
      "e1001",
      "e",
      "×10^3",
      "×10³",
      " × 10^2",
      "*10⁻¹",
      "×10^",
      "×10"
    ),
    fc.constantFrom("", " ", " ", "", "  ", "\t", "\u00A0"),
    fc.constantFrom("€", "k€", "%", "m", "m/s", "€", "", "", "x", "1", "€ €", "EUR"),
    fc.constantFrom("", "", "", " ", "\t")
  ).map(([sign, integer, point, fraction, exponent, gap, unit, tail]) =>
    sign + integer + point + fraction + exponent + gap + unit + tail
  )
const corrupted = (n: Notation) =>
  fc.tuple(amountText(n), fc.nat(), fc.constantFrom("", "", "0", " ", ".", ",", "-", "e", "'")).map(
    ([text, at, insert]) => {
      const i = at % (text.length + 1)
      return text.slice(0, i) + insert + text.slice(i + (insert === "" ? 1 : 0))
    }
  )
// Clean texts in the notation's own form: sign, digits grouped as it groups them, its decimal, its space, a unit
const cleanText = (n: Notation) =>
  fc.tuple(
    fc.constantFrom("", "-"),
    fc.oneof(fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.bigInt({ min: 10n ** 13n, max: 10n ** 19n })),
    fc.constantFrom("", "5", "25", "125"),
    fc.constantFrom("", "", "e3", "e-2"),
    fc.constantFrom("€", "k€", "%", "m/s", "")
  ).map(([sign, integer, fraction, exponent, unit]) => {
    const digits = integer.toString()
    const grouped = n.group === ""
      ? digits
      : n.grouping === "indian"
      ? digits.replace(/\B(?=\d{3}$)/, n.group).replace(/\B(?=(\d{2})+\D)/g, n.group)
      : digits.replace(/\B(?=(\d{3})+$)/g, n.group)
    return sign + grouped + (fraction === "" ? "" : n.decimal + fraction) + exponent +
      (unit === "" ? "" : n.space + unit)
  })

// For each switch, the form it governs, so that every switch is tried both ways on its own form
const lookalike = (group: string) =>
  group === "'" ? "’" : group === "’" ? "'" : spaces.includes(group) ? (group === " " ? "\u00A0" : " ") : group
const switchText = (n: Notation) =>
  fc.constantFrom(
    `1${lookalike(n.group)}234${n.decimal}5 €`,
    `${n.decimal}5 €`,
    `5${n.decimal} €`,
    "007 €",
    " 5 €",
    "5  €",
    "5\t€",
    "5€",
    "1234567 €",
    "+5 €",
    "−5 €",
    "5e3 €",
    "5×10^3 €",
    "5×10³ €",
    "5",
    `${n.decimal}5`,
    "5e1001 €",
    "123456789 €"
  )

// A notation, then a text written for it
const case_ = notation.chain((n) =>
  fc.tuple(
    fc.oneof(
      { weight: 3, arbitrary: cleanText(n) },
      { weight: 2, arbitrary: switchText(n) },
      { weight: 2, arbitrary: amountText(n) },
      { weight: 1, arbitrary: corrupted(n) }
    ),
    fc.constant(n)
  )
)

describe("Quantity reading, against an independent reader", () => {
  it("agrees on every text: same acceptance, same value, never a throw", () => {
    fc.assert(
      fc.property(case_, ([input, n]) => {
        const profile = Quantity.profile(Billing, {
          decimal: n.decimal,
          group: n.group as any,
          grouping: n.grouping,
          space: n.space as any,
          read: n.read
        })
        // Units read before, as in use: reading then takes its fast path where it can
        for (const unit of ["€", "k€", "%", "m", "m/s", "EUR", "x", "1", "€ €"]) Quantity.parseUnit(unit, profile)
        let actual: Result.Result<Quantity.Quantity, Quantity.QuantityError>
        try {
          actual = Quantity.parse(input, profile)
        } catch (error) {
          throw new Error(`threw on ${JSON.stringify(input)}: ${error}`, { cause: error })
        }
        const expected = reference(input, n)
        const show = `${JSON.stringify(input)} ${JSON.stringify(n)}: ${
          Result.isSuccess(actual) ? Quantity.format(actual.success) : actual.failure.message
        } / ${expected === undefined ? "rejected" : Quantity.format(expected)}`
        assertTrue(Result.isSuccess(actual) === (expected !== undefined), show)
        if (expected !== undefined && Result.isSuccess(actual)) assertTrue(Equal.equals(actual.success, expected), show)
      }),
      runs
    )
  }, 600_000)

  it("generates texts that are often accepted", () => {
    let accepted = 0
    const total = 2000
    fc.sample(case_, { numRuns: total, seed: 42 }).forEach(([input, n]) => {
      if (reference(input, n) !== undefined) accepted++
      else if (process.env.FUZZ_DEBUG && Math.random() < 0.02) {
        console.log(
          JSON.stringify(input),
          n.decimal,
          JSON.stringify(n.group),
          JSON.stringify(n.space),
          Object.entries(n.read).filter(([, v]) => v === false || v === 0 || v === 3 || v === 8).map(([k, v]) =>
            k + "=" + v
          ).join(" ")
        )
      }
    })
    assertTrue(accepted / total > 0.15, `only ${accepted} of ${total} texts are accepted`)
  })

  it("reads adversarial texts in linear time", () => {
    const profile = Quantity.profile(Billing, { ...Quantity.notations.fr, read: { maximumLength: 1_000_000 } })
    for (
      const input of [
        "1" + " 000".repeat(50_000) + "x",
        "1" + " ".repeat(200_000) + "x",
        "1".repeat(200_000) + ",",
        "1e" + "1".repeat(200_000),
        "1 " + "€ ".repeat(100_000),
        "-".repeat(200_000)
      ]
    ) {
      const start = performance.now()
      Quantity.parse(input, profile)
      const elapsed = performance.now() - start
      assertTrue(elapsed < 500, `${elapsed.toFixed(0)} ms on ${JSON.stringify(input.slice(0, 20))}…`)
    }
  })
})
