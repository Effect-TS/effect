import { describe, it } from "@effect/vitest"
import { assertTrue } from "@effect/vitest/utils"
import { Arbitrary, BigDecimal, Effect, Equal, Quantity, QuantityCompiler, QuantitySI, Result, Schema } from "effect"
import * as fc from "fast-check"

const runs = { numRuns: Number(process.env.QUANTITY_RUNS ?? 10000) }
const Billing = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {}, "1": { "%": -2 } })

// An independent reader of the documented rules: a character scanner, no regular expressions
type Notation = {
  decimal: "." | ","
  group: string
  grouping: "thousands" | "indian"
  space: string
  position: "after" | "before"
  negative: "minus" | "parentheses"
  read: typeof Quantity.readings.lenient
}
const spaces = [" ", " ", " ", " "]
const whitespace = [...spaces, "\t"]
const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹"
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9"

const isSign = (c: string | undefined) => c === "-" || c === "+" || c === "−"
const isBlank = (c: string | undefined) => c !== undefined && whitespace.includes(c)
const amountAt = (s: string, i: number) => isDigit(s[i]) || ((s[i] === "." || s[i] === ",") && isDigit(s[i + 1]))

// The documented forms with parentheses or a unit before the amount, in the usual form; else the text itself
const rearrange = (input: string, n: Notation): string => {
  const { read } = n
  let s = input
  if (read.extraSpace) {
    while (isBlank(s[0])) s = s.slice(1)
    while (isBlank(s[s.length - 1])) s = s.slice(0, -1)
  }
  let negative = false
  if (read.parentheses || n.negative === "parentheses") {
    const opens = [...s].flatMap((c, i) => c === "(" ? [i] : [])
    const closes = [...s].flatMap((c, i) => c === ")" ? [i] : [])
    if (opens.length > 0) {
      if (opens.length !== 1 || closes.length !== 1 || closes[0] < opens[0]) return input
      const [open, close] = [opens[0], closes[0]]
      const inner = s.slice(open + 1, close)
      const whole = open === 0 && close === s.length - 1
      const end = inner[inner.length - 1]
      if (!whole && !(amountAt(inner, 0) && (isDigit(end) || superscripts.includes(end ?? "x")))) return input
      if (isSign(inner[0])) return input
      s = s.slice(0, open) + inner + s.slice(close + 1)
      negative = true
    }
  }
  if (read.unitBefore || n.position === "before") {
    const from = isSign(s[0]) ? 1 : 0
    if (from < s.length && !amountAt(s, from) && !isBlank(s[from])) {
      let unit = ""
      let k = from
      let exponent = false
      while (k < s.length && !isBlank(s[k])) {
        const c = s[k]
        if (c === "(" || c === ")") return input
        if (c === "^") exponent = true
        else if (exponent && (isDigit(c) || (c === "-" && isDigit(s[k + 1])))) {
          // still the exponent
        } else {
          exponent = false
          if (amountAt(s, k) || (isSign(c) && amountAt(s, k + 1))) break
        }
        unit += c
        k++
      }
      let gap = ""
      while (isBlank(s[k])) gap += s[k++]
      const rest = s.slice(k)
      if (!amountAt(rest, isSign(rest[0]) ? 1 : 0)) return input
      if (!(gap === n.space || read.extraSpace || (gap === "" && read.attachedUnit))) return input
      // attached, a unit ending in a letter would be a power (`cm3`), unless the codec writes it so
      if (gap === "" && n.space !== "" && /[\p{L}\p{M}]$/u.test(unit)) return input
      s = s.slice(0, from) + rest + n.space + unit
    }
  }
  if (!negative) return s
  return isSign(s[0]) ? input : "-" + s
}

const reference = (input: string, n: Notation): Quantity.Quantity | undefined =>
  input.length > n.read.maximumLength ? undefined : core(rearrange(input, n), n)

const core = (
  input: string,
  { decimal, group, grouping, read, space }: Notation
): Quantity.Quantity | undefined => {
  // The length bound applies to the text as given, in `reference`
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
  // a grouped integer starts with 1 to 9 whatever the reading: `0,500` is refused
  if (grouped && head === "0") return undefined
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
  position: fc.constantFrom("after", "after", "before"),
  negative: fc.constantFrom("minus", "minus", "parentheses"),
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
    unitBefore: often,
    parentheses: fc.boolean(),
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
    const magnitude = grouped + (fraction === "" ? "" : n.decimal + fraction) + exponent
    const text = unit === ""
      ? magnitude
      : n.position === "before"
      ? unit + n.space + magnitude
      : magnitude + n.space + unit
    return sign === "" ? text : n.negative === "parentheses" ? "(" + text + ")" : sign + text
  })
// The unit before the amount and parentheses, in their variants and near misses
const layoutText = (n: Notation) =>
  fc.tuple(
    fc.constantFrom("", "", "-", "−", "+"),
    fc.constantFrom("€", "k€", "%", "m", "m/s", "m^2", "m^-1", "x", "", "€€"),
    fc.constantFrom("", n.space, n.space, " ", "  ", "\t"),
    fc.constantFrom("", "", "-", "+"),
    fc.constantFrom("12", "1" + n.group + "234", "0" + n.decimal + "5", n.decimal + "5", "5e3", "5×10³", "12x"),
    fc.constantFrom("none", "none", "whole", "amount", "open", "close", "twice", "unit")
  ).map(([sign, unit, gap, inner, amount, parens]) => {
    const a = inner + amount
    switch (parens) {
      case "whole":
        return "(" + sign + unit + gap + a + ")"
      case "amount":
        return sign + unit + gap + "(" + a + ")"
      case "open":
        return "(" + sign + unit + gap + a
      case "close":
        return sign + unit + gap + a + ")"
      case "twice":
        return "((" + unit + gap + a + "))"
      case "unit":
        return a + gap + "(" + unit + ")"
      default:
        return sign + unit + gap + a
    }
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
      { weight: 2, arbitrary: layoutText(n) },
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
        // Options drawn at runtime: makeCodec checks them
        const profile = Result.getOrThrow(Quantity.makeCodec(Billing, {
          decimal: n.decimal,
          group: n.group as any,
          grouping: n.grouping,
          space: n.space as any,
          position: n.position,
          negative: n.negative,
          read: n.read
        }))
        // Units read before, as in use: reading then takes its fast path where it can
        for (const unit of ["€", "k€", "%", "m", "m/s", "EUR", "x", "1", "€ €"]) Quantity.parseUnit(unit, profile)
        let actual: Result.Result<Quantity.Quantity, Quantity.QuantityError>
        try {
          actual = Quantity.decode(input, profile)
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
          Object.entries(n.read).filter(([, v]: [string, unknown]) => v === false || v === 0 || v === 3 || v === 8).map(
            ([k, v]) => k + "=" + v
          ).join(" ")
        )
      }
    })
    assertTrue(accepted / total > 0.15, `only ${accepted} of ${total} texts are accepted`)
  })

  it("reads adversarial texts in linear time", () => {
    const profile = Quantity.codec(Billing, { ...Quantity.notations.fr, read: { maximumLength: 1_000_000 } })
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
      Quantity.decode(input, profile)
      const elapsed = performance.now() - start
      assertTrue(elapsed < 500, `${elapsed.toFixed(0)} ms on ${JSON.stringify(input.slice(0, 20))}…`)
    }
  })

  it("writes every unit built of up to three symbols, in any notation, so that it reads back, compiled or not", () => {
    const symbols = Object.keys(QuantitySI.units)
    const layouts: ReadonlyArray<Quantity.CodecOptions> = [
      {},
      Quantity.notations.fr,
      Quantity.notations.de,
      { ...Quantity.notations.en, position: "before" },
      { ...Quantity.notations.ch, space: "" },
      { ...Quantity.notations.in, negative: "parentheses" },
      { unit: "compact" },
      { unit: "base" },
      { fractions: true },
      { ...Quantity.notations.fr, unit: { "m·s^-1": "km/h" } as never },
      { ...Quantity.notations.de, fractions: true, position: "before", negative: "parentheses" }
    ]
    const pairs = layouts.map((options) => {
      const plain = Quantity.codec(QuantitySI.vocabulary, options)
      const compiled = Quantity.codec(QuantitySI.vocabulary, options)
      QuantityCompiler.compile(compiled)
      return [plain, compiled] as const
    })
    const factor = fc.tuple(fc.constantFrom(...symbols), fc.constantFrom(1, 2, 3, -1, -2, -3))
    fc.assert(
      fc.property(
        fc.array(factor, { minLength: 1, maxLength: 3 }),
        fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }),
        fc.integer({ min: -3, max: 8 }),
        fc.nat(pairs.length - 1),
        (factors, digits, scale, layout) => {
          const text = factors.map(([s, e]) => `${s}^${e}`).join("·")
          const unit = Quantity.parseUnit(text, QuantitySI.vocabulary)
          if (Result.isFailure(unit)) return
          const x = Quantity.make(BigDecimal.make(digits, scale), unit.success)
          const [plain, compiled] = pairs[layout]
          const written = Quantity.encode(x, plain)
          const again = Quantity.encode(x, compiled)
          assertTrue(
            Result.isSuccess(written) === Result.isSuccess(again) &&
              (Result.isFailure(written) || written.success === (again as typeof written).success),
            `${text} (layout ${layout}): plain and compiled differ`
          )
          // a quantity with no finite decimal in any unit the codec can name is refused, never rounded
          if (Result.isFailure(written)) return
          const back = Quantity.decode(written.success, plain)
          assertTrue(
            Result.isSuccess(back) && Equal.equals(back.success, x),
            `${text} (layout ${layout}): ${JSON.stringify(written.success)} reads back otherwise`
          )
        }
      ),
      { numRuns: Number(process.env.QUANTITY_UNIT_RUNS ?? 3000) }
    )
  }, 600_000)

  it("writes and reads back every quantity a codec's schema arbitrary generates, compiled or not", async () => {
    const layouts: ReadonlyArray<Quantity.CodecOptions> = [
      {},
      Quantity.notations.fr,
      Quantity.notations.de,
      { ...Quantity.notations.en, position: "before", negative: "parentheses" },
      { ...Quantity.notations.ch, space: "" },
      Quantity.notations.in,
      { fractions: true },
      { ...Quantity.notations.si, fractions: true, position: "before" },
      { precision: { scale: 3, mode: "half-even" } }
    ]
    for (const options of layouts) {
      const codec = Quantity.codec(QuantitySI.vocabulary, options)
      const compiled = Quantity.codec(QuantitySI.vocabulary, options)
      QuantityCompiler.compile(compiled)
      const schema = Schema.QuantityFromString(codec)
      const encode = Schema.encodeSync(schema)
      const decode = Schema.decodeSync(schema)
      const result = await Effect.runPromise(Arbitrary.checkEffect(
        Arbitrary.schema(schema),
        (x) => {
          const text = encode(x)
          if (Result.getOrThrow(Quantity.encode(x, compiled)) !== text) return false
          const back = decode(text)
          // a precision rounds what it writes: the text then reads back as the rounded amount
          return options.precision !== undefined || Equal.equals(back, x)
        },
        { runs: Number(process.env.QUANTITY_RUNS ?? 2000) }
      ))
      const failure = Arbitrary.formatCheckFailure(result)
      assertTrue(failure === undefined, `${JSON.stringify(options)}: ${failure}`)
    }
  }, 600_000)
})
