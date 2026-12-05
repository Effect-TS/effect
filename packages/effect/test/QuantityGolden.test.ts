// The units-golden dataset (https://github.com/sledorze/units-golden), vendored in test/fixtures/units-golden: texts
// read and quantities written by named codecs over the SI vocabulary, with their exact expectations
import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual } from "@effect/vitest/utils"
import type { BigDecimal } from "effect"
import { Dimension, Quantity, QuantitySI, Result } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "units-golden")
const json = (path: string): any => JSON.parse(readFileSync(join(root, path), "utf8"))
// Cases are JSON lines, one case per line
const caseFiles = (kind: "decode" | "encode") =>
  readdirSync(join(root, "cases", kind)).filter((f) => f.endsWith(".jsonl")).sort().map((f) =>
    [
      f,
      readFileSync(join(root, "cases", kind, f), "utf8").split("\n").filter((l) => l !== "").map((l): any =>
        JSON.parse(l)
      )
    ] as const
  )

const options = json("options.json")
const definition: Record<string, Record<string, number | string>> = {}
for (const { dimension, units } of json("vocabulary/si.json").vocabulary) {
  definition[dimension] = Object.fromEntries(units)
}
const vocabulary = Result.getOrThrow(Quantity.makeVocabulary(definition as Quantity.VocabularyDefinition))

const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}
// A quantity's exact value in its dimension's base unit: an integer or a reduced fraction
const exact = (x: Quantity.Quantity): string => {
  let n = x.amount.value * x.unit.numerator
  let d = x.unit.denominator
  const s = x.unit.scale - x.amount.scale
  if (s >= 0) n *= 10n ** BigInt(s)
  else d *= 10n ** BigInt(-s)
  const g = gcd(n, d) || 1n
  return d / g === 1n ? `${n / g}` : `${n / g}/${d / g}`
}

const codecs = new Map<string, Quantity.Codec>()
const refusedCodecs: Array<string> = []
// The dataset states its readings in full, bounds included (exponents and lengths within 1000, below this module's
// defaults): its texts are read under them
const stated = (read: unknown) =>
  read === "strict" ?
    options.readings.strict :
    read === "lenient" || read === undefined ?
    options.readings.lenient :
    { ...options.readings.lenient, ...(read as object) }
for (const [name, { options: spec, valid }] of Object.entries<any>(json("codecs.json"))) {
  const read = stated(spec.read)
  const made = Quantity.makeCodec(vocabulary as any, { ...spec, read } as any)
  if (valid === false) refusedCodecs.push(name)
  if (Result.isSuccess(made)) codecs.set(name, made.success as Quantity.Codec)
}

// The least cold time of one call, in ns, over rounds of at least 2 ms: the codec's memo tables of inputs read are
// emptied before each call, so it costs a first read
const coldTime = (codec: Quantity.Codec, f: () => unknown): number => {
  const memo = codec as any
  let best = Infinity
  for (let round = 0; round < 5; round++) {
    let k = 0
    const start = performance.now()
    let now = start
    do {
      memo.parsedUnits = undefined
      memo.parsedQuantities = undefined
      memo.recent = undefined
      f()
      k++
      now = performance.now()
    } while (now - start < 2)
    best = Math.min(best, (now - start) * 1e6 / k)
  }
  return best
}
const inputOf = (i: any, n: number): string =>
  i.template !== undefined ? i.template.replaceAll("{n}", String(n)) : i.prefix + i.repeat.repeat(n) + i.suffix

describe("Quantity against the units-golden dataset", () => {
  it("spells out the library's readings and SI vocabulary", () => {
    // the same readings, but the bounds: this module's defaults read the 10 000-digit amounts the dataset bounds out
    const unbounded = ({ maximumExponent: _e, maximumLength: _l, ...rest }: any) => rest
    deepStrictEqual(unbounded(options.readings.lenient), unbounded(Quantity.readings.lenient))
    deepStrictEqual(unbounded(options.readings.strict), unbounded(Quantity.readings.strict))
    deepStrictEqual([options.readings.lenient.maximumExponent, options.readings.lenient.maximumLength], [1000, 1000])
    deepStrictEqual([Quantity.readings.lenient.maximumExponent, Quantity.readings.lenient.maximumLength], [
      10000,
      12000
    ])
    // every unit of the dataset's SI is QuantitySI's, with its factor; QuantitySI, generated from quantity-spec's SI,
    // which supersedes this frozen dataset, has more (dm, l, Gal, au)
    const ours = QuantitySI.units as Record<string, Quantity.Unit>
    for (const [symbol, unit] of Object.entries<Quantity.Unit>(vocabulary.units as any)) {
      assertTrue(ours[symbol] !== undefined && Quantity.UnitEquivalence(ours[symbol], unit), symbol)
    }
  })

  it("makes every valid codec and refuses the others", () => {
    for (const name of refusedCodecs) assertTrue(!codecs.has(name), `${name} was made`)
    deepStrictEqual(codecs.size + refusedCodecs.length, Object.keys(json("codecs.json")).length)
  })

  for (const [file, cases] of caseFiles("decode")) {
    it(`reads the texts of ${file}`, () => {
      const wrong: Array<string> = []
      for (const { text, codec: name, expect: want } of cases) {
        const r = Quantity.decode(text, codecs.get(name)!)
        const got = Result.isSuccess(r)
          ? { dimension: Dimension.format(r.success.unit.dimension) || "1", value: exact(r.success) }
          : null
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          wrong.push(`${name} ${JSON.stringify(text)}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
        }
      }
      deepStrictEqual(wrong, [])
    })
  }

  it("reads back every text it writes, and writes it again the same: fixed points", () => {
    const wrong: Array<string> = []
    for (const [, cases] of caseFiles("encode")) {
      for (const { quantity, codec: name, expect: text } of cases) {
        if (text === null) continue
        const codec = codecs.get(name)!
        const back = Quantity.decode(text, codec)
        const again = Result.isSuccess(back) ? Quantity.encode(back.success, codec) : undefined
        if (again === undefined || !Result.isSuccess(again) || again.success !== text) {
          wrong.push(`${name} ${JSON.stringify(quantity)}: ${JSON.stringify(text)} is not a fixed point`)
        }
      }
    }
    deepStrictEqual(wrong, [])
  })

  it("keeps within the complexity bounds of cases/complexity.jsonl", () => {
    const plain = codecs.get("plain")!
    const over: Array<string> = []
    const families = readFileSync(join(root, "cases", "complexity.jsonl"), "utf8").split("\n").filter((l) => l !== "")
    for (const line of families) {
      const f = JSON.parse(line)
      const codec = codecs.get(f.codec)!
      const decoding = f.direction === "decode"
      const run = (input: string): [number, string | null | undefined] => {
        if (decoding) return [coldTime(codec, () => Quantity.decode(input, codec)), undefined]
        const x = Quantity.decodeUnsafe(input, plain)
        const r = Quantity.encode(x, codec)
        return [coldTime(codec, () => Quantity.encode(x, codec)), Result.isSuccess(r) ? r.success : null]
      }
      const referenceInput: string = f.reference.text ?? f.reference.quantity
      const [reference] = run(referenceInput)
      for (const n of f.sizes) {
        const input = inputOf(f.input, n)
        const [t, got] = run(input)
        const length = [...(f.size === "output" && typeof got === "string" ? got : input)].length
        const x = Math.max(1, length / [...referenceInput].length)
        const bound = f.bound.constant * x ** f.bound.degree * Math.max(1, Math.log2(x)) ** f.bound.log
        if (t / reference > bound) over.push(`${f.family} n=${n}: ${(t / reference).toFixed(1)} > ${bound.toFixed(0)}`)
      }
    }
    deepStrictEqual(over, [])
  })

  it("makes the valid vocabularies of cases/vocabulary.jsonl, merges them in either order, and refuses the others", () => {
    const lines = readFileSync(join(root, "cases", "vocabulary.jsonl"), "utf8").split("\n").filter((l) => l !== "")
    // A vocabulary as the dataset writes one: dimensions in order, each with its symbols and factors in order
    const made = (
      dimensions: ReadonlyArray<{ dimension: string; units: ReadonlyArray<[string, number | string]> }>
    ) => {
      const definition: Record<string, Record<string, number | string>> = {}
      for (const { dimension, units } of dimensions) definition[dimension] = Object.fromEntries(units)
      return Quantity.makeVocabulary(definition as Quantity.VocabularyDefinition)
    }
    const merged = (a: any, b: any): string => {
      const x = made(a)
      const y = made(b)
      if (Result.isFailure(x) || Result.isFailure(y)) return "invalid"
      const cx = Quantity.makeCodec(x.success as any, {})
      const cy = Quantity.makeCodec(y.success as any, {})
      if (Result.isFailure(cx) || Result.isFailure(cy)) return "invalid"
      return Result.isSuccess(Quantity.merge(cx.success as any, cy.success as any)) ? "valid" : "refused"
    }
    const wrong: Array<string> = []
    for (const line of lines) {
      const c = JSON.parse(line)
      let got: string
      if (c.vocabulary !== undefined) got = Result.isSuccess(made(c.vocabulary)) ? "valid" : "refused"
      else {
        const [a, b] = c.merge
        got = merged(a, b) === merged(b, a) ? merged(a, b) : "order-dependent"
      }
      if (got !== c.expect) wrong.push(`${c.about}: ${got}, want ${c.expect}`)
    }
    assertTrue(lines.length > 0)
    deepStrictEqual(wrong, [])
  })

  it("computes every operation of cases/operations.jsonl exactly, or refuses it by meaning", () => {
    const plain = codecs.get("plain")!
    const read = (t: string): any => Quantity.decodeUnsafe(t, plain)
    const valueOf = (x: Quantity.Quantity) => ({
      dimension: Dimension.format(x.unit.dimension) || "1",
      value: exact(x)
    })
    // A dimensionless decimal's exact value, as the dataset writes values
    const decimalOf = (d: BigDecimal.BigDecimal) => {
      let n = d.value
      let m = 1n
      if (d.scale >= 0) m = 10n ** BigInt(d.scale)
      else n *= 10n ** BigInt(-d.scale)
      const g = gcd(n, m) || 1n
      return { dimension: "1", value: m / g === 1n ? `${n / g}` : `${n / g}/${m / g}` }
    }
    const outcome = <A>(r: Quantity.Outcome<A>, f: (a: A) => unknown): unknown => Quantity.isDefined(r) ? f(r) : r
    const shares = (r: Quantity.Outcome<ReadonlyArray<Quantity.Quantity>>) => outcome(r, (l) => l.map(valueOf))
    const sameDimension = (a: Quantity.Quantity, b: Quantity.Quantity) =>
      Dimension.equals(a.unit.dimension, b.unit.dimension)
    // Every order of a list
    const orders = <A>(xs: ReadonlyArray<A>): Array<Array<A>> =>
      xs.length === 0 ?
        [[]] :
        orders(xs.slice(1)).flatMap((p) =>
          Array.from({ length: p.length + 1 }, (_, i) => [...p.slice(0, i), xs[0], ...p.slice(i)])
        )
    // An operation case's outcome: `refused` across dimensions, where the types refuse the operation
    const operate = (c: any): unknown => {
      const xs = c.args.map(read)
      const [a, b] = xs
      if (
        ["sum", "subtract", "compare", "min", "max", "ratio", "round", "allocate", "split", "sumAll"].includes(c.op)
      ) {
        if (!xs.every((x: Quantity.Quantity) => sameDimension(x, a))) return "refused"
      }
      const unit = c.unit === undefined ? undefined : read(`1 ${c.unit}`).unit
      // a quotient or a power, then converted into `unit` when the case gives one
      const thenIn = (r: Quantity.Outcome<Quantity.Quantity>): unknown =>
        unit === undefined || !Quantity.isDefined(r)
          ? outcome(r, valueOf)
          : Dimension.equals(unit.dimension, r.unit.dimension)
          ? outcome(Quantity.convert(r, unit as any), valueOf)
          : "refused"
      if (
        unit !== undefined && !["divide", "pow"].includes(c.op) && !Dimension.equals(unit.dimension, a.unit.dimension)
      ) {
        return "refused"
      }
      switch (c.op) {
        case "sum":
          return valueOf(Quantity.sum(a, b))
        case "subtract":
          return valueOf(Quantity.subtract(a, b))
        case "multiply":
          return valueOf(Quantity.multiply(a, b))
        case "divide":
          return thenIn(Quantity.divide(a, b))
        case "convert":
          return outcome(Quantity.convert(a, unit), valueOf)
        case "convertRounded":
          return outcome(Quantity.convertRounded(a, unit, { scale: c.scale, mode: c.mode }), valueOf)
        case "compare":
          return Quantity.Order(a, b)
        case "min":
          return valueOf(Quantity.min(a, b))
        case "max":
          return valueOf(Quantity.max(a, b))
        case "ratio":
          // the dataset's ratios are decimals: an exact ratio with no finite decimal is its non-terminating
          return outcome(
            Quantity.ratio(a, b),
            (r) => outcome(Quantity.convert(r, Quantity.one), (d) => decimalOf(d.amount))
          )
        case "pow":
          return thenIn((Quantity.pow as any)(a, c.n))
        case "round":
          return outcome(Quantity.round(a, { quantum: b, mode: c.mode }), valueOf)
        case "allocate":
          return shares(Quantity.allocate(a, { ratios: c.ratios, quantum: b }))
        case "split":
          return shares(Quantity.split(a, { parts: c.parts, quantum: b }))
        case "sumAll": {
          // the total in every order of the terms: one value, or `order-dependent`
          const totals = orders(xs).map((o) => JSON.stringify(valueOf(Quantity.sumAll(o as any))))
          return totals.every((t) => t === totals[0]) ? JSON.parse(totals[0]) : "order-dependent"
        }
      }
      return `unknown operation ${c.op}`
    }
    const lines = readFileSync(join(root, "cases", "operations.jsonl"), "utf8").split("\n").filter((l) => l !== "")
    const wrong: Array<string> = []
    for (const line of lines) {
      const c = JSON.parse(line)
      let got: unknown
      try {
        got = operate(c)
      } catch (e) {
        got = `threw ${String(e)}`
      }
      if (JSON.stringify(got) !== JSON.stringify(c.expect)) {
        wrong.push(`${c.about}: ${JSON.stringify(got)}, want ${JSON.stringify(c.expect)}`)
      }
    }
    assertTrue(lines.length > 0)
    deepStrictEqual(wrong, [])
  })

  for (const [file, cases] of caseFiles("encode")) {
    it(`writes the quantities of ${file}`, () => {
      const plain = codecs.get("plain")!
      const wrong: Array<string> = []
      for (const { quantity, codec: name, expect: want } of cases) {
        const r = Quantity.encode(Quantity.decodeUnsafe(quantity, plain), codecs.get(name)!)
        const got = Result.isSuccess(r) ? r.success : null
        if (got !== want) {
          wrong.push(`${name} ${JSON.stringify(quantity)}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
        }
      }
      deepStrictEqual(wrong, [])
    })
  }
})
