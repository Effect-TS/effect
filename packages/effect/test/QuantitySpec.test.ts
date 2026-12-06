// The quantity-spec suite of this module (https://github.com/LesCommitters/quantity-spec, profile quantity-ts), vendored
// in test/fixtures/quantity-spec with the specification's vocabulary and codecs: every case's outcome, computed here,
// is the one the suite expects, or one a level the profile declares accepts. Disagreements are triaged in
// fixtures/quantity-spec/disagreements.txt, and the run must find exactly those.
import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Quantity, QuantityPoint, QuantitySI, Result } from "effect"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

const root = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "quantity-spec")
const json = (path: string): any => JSON.parse(readFileSync(join(root, path), "utf8"))
const profile = json("profile.json")
const declared: ReadonlyArray<string> = profile.levels

// The vocabulary cases are read with: the SI as this module ships it (QuantitySI, generated from the specification's
// si.json and checked below to be it), with what the specification adds beyond the SI: each currency its own base
// dimension, the angles of rational factor, and the defining constants of rational factor (none in π)
const definition: Record<string, Record<string, number | string>> = {}
const add = (dimension: string, symbol: string, factor: number | string) => {
  ;(definition[dimension] ??= {})[symbol] = factor
}
// The specification's SI units, but its symbols written as products (`N·m`): not symbols here, a kind of energy
const specSI: Record<string, Record<string, number | string>> = {}
for (const { dimension, units } of json("spec/vocabulary/si.json").vocabulary) {
  for (const [symbol, factor] of units) if (!symbol.includes("·")) (specSI[dimension] ??= {})[symbol] = factor
}
// the SI, as QuantitySI ships it: generated from this file (scripts/quantity-si.ts), so one and the same
for (const [dimension, units] of Object.entries(specSI)) {
  for (const [symbol, factor] of Object.entries(units)) add(dimension, symbol, factor)
}
for (const code of Object.keys(json("spec/vocabulary/currencies.json").currencies)) definition[code] ??= {}
add("1", "rad", 0)
add("1", "sr", 0)
// a factor p/q as the vocabulary reads it; one in π left out
const decimalText = (t: string): string | undefined => /^[0-9.]+(\/[0-9]+)?$/.test(t) ? t : undefined
for (const [symbol, e] of Object.entries<any>(json("spec/vocabulary/constants.json").units)) {
  const f = typeof e.factor === "string" ? decimalText(e.factor) : undefined
  if (f !== undefined && typeof e.dimension === "string") add(e.dimension, symbol, f)
}
const vocabulary = Result.getOrThrow(Quantity.makeVocabulary(definition as Quantity.VocabularyDefinition)) as any

// Every symbol the specification names, in any of its vocabularies: a symbol among them this module lacks is
// `unsupported`; one no vocabulary names is `malformed`
const known = new Set<string>()
for (const f of readdirSync(join(root, "spec", "vocabulary"))) {
  const j = json(join("spec", "vocabulary", f))
  for (const d of j.vocabulary ?? []) for (const [symbol] of d.units ?? []) known.add(symbol)
  for (const key of ["units", "currencies", "points", "levels", "differences", "symbols"]) {
    if (j[key] !== undefined && typeof j[key] === "object") { for (const s of Object.keys(j[key])) known.add(s) }
  }
}

const readingOf = (read: unknown) =>
  read === "strict" ? Quantity.readings.strict : read === "lenient" || read === undefined ? undefined : read
const codecs = new Map<string, Quantity.Codec>()
for (const [name, entry] of Object.entries<any>(json("spec/codecs.json"))) {
  const made = Quantity.makeCodec(vocabulary, { ...entry.options, read: readingOf(entry.options.read) })
  if (Result.isSuccess(made)) codecs.set(name, made.success as Quantity.Codec)
}
// Arguments: the plain codec's amounts, in the specification's unit grammar (a space multiplies too; `p/q u`)
const plainOptions = json("spec/codecs.json").plain.options
const argCodec = Result.getOrThrow(
  Quantity.makeCodec(vocabulary, {
    ...plainOptions,
    read: { ...Quantity.readings.lenient, spaceProduct: true, fractions: true }
  })
) as Quantity.Codec

const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}
const fraction = (n: bigint, d: bigint): string => {
  if (d < 0n) [n, d] = [-n, -d]
  const g = gcd(n, d) || 1n
  return d / g === 1n ? `${n / g}` : `${n / g}/${d / g}`
}
// A quantity's exact value in its dimension's base unit
const exact = (x: Quantity.Quantity): string => {
  // zero, whatever its exponent: no power of ten is built for it
  if (x.amount.value === 0n) return "0"
  let n = x.amount.value * x.unit.numerator
  let d = x.unit.denominator
  const s = x.unit.scale - x.amount.scale
  if (s >= 0) n *= 10n ** BigInt(s)
  else d *= 10n ** BigInt(-s)
  return fraction(n, d)
}
const valueOf = (x: Quantity.Quantity) => ({ dimension: Dimension.format(x.unit.dimension) || "1", value: exact(x) })
const outcome = <A>(r: Quantity.Outcome<A>, f: (a: A) => unknown): unknown => Quantity.isDefined(r) ? f(r) : r
const sameDimension = (a: Quantity.Quantity, b: Quantity.Quantity) =>
  Dimension.equals(a.unit.dimension, b.unit.dimension)
const orders = <A>(xs: ReadonlyArray<A>): Array<Array<A>> =>
  xs.length === 0 ?
    [[]] :
    orders(xs.slice(1)).flatMap((p) =>
      Array.from({ length: p.length + 1 }, (_, i) => [...p.slice(0, i), xs[0], ...p.slice(i)])
    )

// An outcome that ends the case before its operation: `unsupported`, `malformed`, or a reason
class Early {
  constructor(readonly outcome: unknown) {}
}
// where each outcome came from, for the audit (QUANTITY_SPEC_AUDIT)
let origin = "library"
const isDate = (t: string) => /^\d{4}-\d{2}-\d{2}$/.test(t)
const read = (t: string): Quantity.Quantity => {
  const r = Quantity.decode(t, argCodec as any)
  if (Result.isSuccess(r)) return r.success as Quantity.Quantity
  const message = String(r.failure.message)
  if (t.includes("π") || isDate(t)) throw new Early("unsupported")
  // a unit the specification names and this module lacks is unsupported; any other text it cannot read is malformed
  const unknown = /unknown unit "?([^"\s,]+)"?/.exec(message)?.[1]
  throw new Early(unknown !== undefined && known.has(unknown) ? "unsupported" : "malformed")
}
const unitOf = (symbol: string): Quantity.Unit =>
  symbol === "1" || symbol === "" ? Quantity.one : read(`1 ${symbol}`).unit

const modes = new Set([
  "ceil",
  "floor",
  "to-zero",
  "from-zero",
  "half-ceil",
  "half-floor",
  "half-to-zero",
  "half-from-zero",
  "half-even",
  "half-odd"
])
const modeOf = (c: any): BigDecimal.RoundingMode => {
  if (!modes.has(c.mode)) throw new Early("malformed")
  return c.mode
}

// An argument: a text read; `{of, in}`, that quantity in the unit `in` × its base unit; `{digits, exponent, unit}`;
// `{op, args, n, mode}`, an expression; a complex value is unsupported; a value of a declared kind is its value
const argOf = (a: any): Quantity.Quantity => {
  if (typeof a === "string") return read(a)
  if (a.re !== undefined) throw new Early("unsupported")
  if (a.kind !== undefined) return read(a.value)
  if (a.op !== undefined) {
    const xs = (a.args as Array<any>).map(argOf)
    const [x, y] = xs
    const value = (r: Quantity.Outcome<Quantity.Quantity>): Quantity.Quantity => {
      if (!Quantity.isDefined(r)) throw new Early(r)
      return r
    }
    switch (a.op) {
      case "multiply":
        return Quantity.multiply(x, y)
      case "divide":
        return value(Quantity.divide(x, y))
      case "sum":
        if (!sameDimension(x, y)) throw new Error("sum: dimensions differ")
        return Quantity.sum(x, y as any)
      case "subtract":
        if (!sameDimension(x, y)) throw new Error("subtract: dimensions differ")
        return Quantity.subtract(x, y as any)
      case "pow":
        if (!Number.isInteger(a.n)) throw new Early("unsupported")
        return value((Quantity.pow as any)(x, a.n))
      case "round":
        if (!sameDimension(x, y)) throw new Error("round: dimensions differ")
        return value(Quantity.round(x, { quantum: y as any, mode: modeOf(a) }))
    }
    throw new Error(`${a.op}: not an expression`)
  }
  if (a.of !== undefined) {
    const x = read(a.of)
    const [p, q] = String(a.in).split("/")
    // the unit p/q × the base unit: p of the base unit, divided by the dimensionless q
    const top = Quantity.defineUnit(Quantity.make(BigDecimal.fromStringUnsafe(p), Quantity.makeUnit(x.unit.dimension)))
    const bottom = Quantity.defineUnit(Quantity.make(BigDecimal.fromStringUnsafe(q ?? "1"), Quantity.one))
    if (!Quantity.isDefined(top) || !Quantity.isDefined(bottom)) throw new Error(`a unit factor not positive: ${a.in}`)
    const factor = Quantity.divideUnit(top, bottom)
    const r = Quantity.convert(x, factor as any)
    if (!Quantity.isDefined(r)) throw new Error(`${a.of} has no decimal amount in units of ${a.in}`)
    return r
  }
  if (a.digits !== undefined) {
    const u = read(`1 ${a.unit}`).unit
    return Quantity.make(BigDecimal.make(BigInt(a.digits), -a.exponent), u)
  }
  throw new Error(`a malformed argument ${JSON.stringify(a)}`)
}

// Points: temperatures on this module's scales, checked against the specification's point units
const rankine = QuantityPoint.makeScale(
  QuantitySI.fahrenheit.unit,
  Quantity.make(BigDecimal.fromBigInt(0n), QuantitySI.fahrenheit.unit),
  "°R"
)
const scales = new Map<string, QuantityPoint.Scale<any>>([
  ["°C", QuantitySI.celsius],
  ["°F", QuantitySI.fahrenheit],
  ["°R", rankine]
])
const pointJson = (p: QuantityPoint.Point) => ({ dimension: "K", point: true, value: exact(QuantityPoint.absolute(p)) })
const pointSymbol = (t: unknown) => typeof t === "string" ? scales.get(t.split(" ").at(-1)!) : undefined
type Term = { readonly point: QuantityPoint.Point } | { readonly quantity: Quantity.Quantity }
const termOf = (a: any): Term => {
  const scale = pointSymbol(a)
  if (scale !== undefined) {
    const amount = (a as string).split(" ").slice(0, -1).join(" ")
    const p = QuantityPoint.make(read(`${amount} K`).amount, scale)
    if (!Quantity.isDefined(p)) throw new Early(p)
    return { point: p }
  }
  return { quantity: argOf(a) }
}
const operatePoints = (c: any): unknown => {
  const target = c.unit === undefined ? undefined : scales.get(c.unit)
  if (!c.args.some((a: unknown) => pointSymbol(a) !== undefined) && target === undefined) return undefined
  const ts = c.args.map(termOf) as Array<Term>
  const K = (x: Quantity.Quantity) => Dimension.equals(x.unit.dimension, QuantitySI.kelvin.unit.dimension)
  const [a, b] = ts
  const isP = (t: Term | undefined): t is { point: QuantityPoint.Point } => t !== undefined && "point" in t
  const isQ = (t: Term | undefined): t is { quantity: Quantity.Quantity } => t !== undefined && "quantity" in t
  switch (c.op) {
    case "sum": {
      const [p, d] = isP(a) && isQ(b) ? [a.point, b.quantity] : isQ(a) && isP(b) ? [b.point, a.quantity] : []
      if (p === undefined || d === undefined || !K(d)) return "refused"
      return outcome(QuantityPoint.translate(p, d as any), pointJson)
    }
    case "subtract":
      if (isP(a) && isQ(b)) {
        return K(b.quantity)
          ? outcome(QuantityPoint.translate(a.point, Quantity.negate(b.quantity) as any), pointJson)
          : "refused"
      }
      if (isP(a) && isP(b)) return valueOf(QuantityPoint.difference(a.point, b.point))
      return "refused"
    case "compare":
      return isP(a) && isP(b) ? QuantityPoint.Order(a.point, b.point) : "refused"
    case "min":
      return isP(a) && isP(b) ? pointJson(QuantityPoint.Order(b.point, a.point) < 0 ? b.point : a.point) : "refused"
    case "max":
      return isP(a) && isP(b) ? pointJson(QuantityPoint.Order(a.point, b.point) < 0 ? b.point : a.point) : "refused"
    case "convert":
      if (isP(a) && target !== undefined) return outcome(QuantityPoint.convert(a.point, target as any), pointJson)
      if (isQ(a) && target !== undefined && K(a.quantity)) {
        return outcome(Quantity.convert(a.quantity, target.unit as any), valueOf)
      }
      return "refused"
    case "convertRounded":
      if (isP(a) && target !== undefined) {
        return outcome(
          QuantityPoint.convertRounded(a.point, target as any, { scale: c.scale, mode: modeOf(c) }),
          pointJson
        )
      }
      return "refused"
  }
  return "refused"
}

// A case's outcome
const operate = (c: any): unknown => {
  if (["round", "convertRounded", "divideRounded"].includes(c.op) && c.mode === undefined) return "malformed"
  if (c.op === "pow" && c.n !== undefined && !Number.isInteger(c.n)) return "unsupported"
  const viaPoints = operatePoints(c)
  if (viaPoints !== undefined) return viaPoints
  const xs = c.args.map(argOf) as Array<Quantity.Quantity>
  const [a, b] = xs
  if (["sum", "subtract", "compare", "min", "max", "ratio", "round", "allocate", "split", "sumAll"].includes(c.op)) {
    if (!xs.every((x) => sameDimension(x, a))) return "refused"
  }
  const leftUnit = typeof c.args[0] === "string" ? c.args[0].split(" ").at(-1) : undefined
  // a result, then converted into the unit asked when the case gives one; refused first, before any other reason
  const thenIn = (r: Quantity.Outcome<Quantity.Quantity>, dimension: Dimension.Dimension): unknown => {
    const symbol = c.write === "left-operand" ? leftUnit : c.unit
    if (symbol === undefined) return outcome(r, valueOf)
    const u = unitOf(symbol)
    if (!Dimension.equals(u.dimension, dimension)) return "refused"
    if (!Quantity.isDefined(r)) return r
    const y = Quantity.convert(r, u as any)
    if (!Quantity.isDefined(y)) return y
    if (c.write === undefined) return valueOf(y)
    const codec = c.write === "as-given" ?
      Quantity.makeCodec(vocabulary, { ...plainOptions, unit: { [Dimension.format(y.unit.dimension)]: symbol } }) :
      Result.succeed(codecs.get("plain")!)
    const t: Result.Result<string, unknown> = Result.isSuccess(codec) ?
      Quantity.encode(y as any, codec.success as any) :
      (codec as any)
    return Result.isSuccess(t) ? { text: t.success } : "refused"
  }
  switch (c.op) {
    case "sum":
      return thenIn(Quantity.sum(a, b as any), a.unit.dimension)
    case "subtract":
      return thenIn(Quantity.subtract(a, b as any), a.unit.dimension)
    case "multiply":
      return thenIn(Quantity.multiply(a, b), Dimension.multiply(a.unit.dimension, b.unit.dimension))
    case "divide":
      return thenIn(Quantity.divide(a, b), Dimension.divide(a.unit.dimension, b.unit.dimension))
    case "pow":
      return thenIn((Quantity.pow as any)(a, c.n), Dimension.pow(a.unit.dimension, c.n))
    case "convert": {
      const u = unitOf(c.unit)
      return Dimension.equals(u.dimension, a.unit.dimension)
        ? outcome(Quantity.convert(a, u as any), valueOf)
        : "refused"
    }
    case "convertRounded": {
      const u = unitOf(c.unit)
      if (!Dimension.equals(u.dimension, a.unit.dimension)) return "refused"
      return valueOf(Quantity.convertRounded(a as any, u as any, { scale: c.scale, mode: modeOf(c) }))
    }
    case "divideRounded": {
      // to decimals of the unit given, the dimensionless one when empty; another dimension refuses first
      const u = unitOf(c.unit ?? "")
      if (!Dimension.equals(u.dimension, Dimension.divide(a.unit.dimension, b.unit.dimension))) return "refused"
      return outcome(Quantity.divideRounded(a, b, { scale: c.scale, mode: modeOf(c), unit: u as any }), valueOf)
    }
    case "compare":
      return Quantity.Order(a, b as any)
    case "min":
      return valueOf(Quantity.min(a, b as any))
    case "max":
      return valueOf(Quantity.max(a, b as any))
    case "ratio":
      return outcome(Quantity.ratio(a, b as any), valueOf)
    case "round":
      return outcome(Quantity.round(a, { quantum: b as any, mode: modeOf(c) }), valueOf)
    case "allocate":
      return outcome(Quantity.allocate(a, { ratios: c.ratios, quantum: b as any }), (l) => l.map(valueOf))
    case "split":
      return outcome(Quantity.split(a, { parts: c.parts, quantum: b as any }), (l) => l.map(valueOf))
    case "sumAll": {
      if (xs.length === 0) {
        return c.unit === undefined
          ? "out-of-domain"
          : valueOf(Quantity.make(BigDecimal.fromBigInt(0n), unitOf(c.unit)))
      }
      const totals = orders(xs).map((o) => JSON.stringify(valueOf(Quantity.sumAll(o as any))))
      return totals.every((t) => t === totals[0]) ? JSON.parse(totals[0]) : "order-dependent"
    }
    case "roundTrip": {
      // written by the codec, then read by it: the same value, or refused
      const codec = codecs.get(c.codec)
      if (codec === undefined) throw new Error(`no codec ${c.codec}`)
      const t = Quantity.encode(a as any, codec as any)
      if (Result.isFailure(t)) return "refused"
      const back = Quantity.decode(t.success, codec as any)
      if (Result.isFailure(back) || !Quantity.equals(back.success as any, a as any)) return "refused"
      return valueOf(back.success as Quantity.Quantity)
    }
  }
  throw new Error(`${c.op}: unknown operation`)
}

const outcomeOf = (c: any): unknown => {
  origin = "library"
  try {
    return operate(c)
  } catch (e) {
    if (e instanceof Early) {
      origin = "runner:" + String(e.outcome).slice(0, 20)
      return e.outcome
    }
    // a total operation (sum, subtract, …) past this module's bounds throws QuantityError naming the bound: its
    // out-of-range; any other error is a disagreement
    if (Quantity.isQuantityError(e) && /past \d+ digits|exponent past/.test(e.message)) {
      origin = "runner:thrown-bound"
      return "out-of-range"
    }
    return `threw ${e instanceof Error ? e.message : String(e)}`
  }
}

// The library's answer to each case, by its about, kept by the agreement test for the properties
const answers = new Map<string, { readonly group: string | undefined; readonly got: unknown }>()

describe("Quantity against its quantity-spec suite", () => {
  it("ships the specification's SI vocabulary, generated from it (scripts/quantity/generate.ts)", () => {
    // fails, naming the fix (pnpm quantity-codegen), while src/QuantitySI.ts differs from the generator's output
    execFileSync(process.execPath, [
      fileURLToPath(new URL("../scripts/quantity/generate.ts", import.meta.url)),
      "--check"
    ])
  })

  it("runs the pinned release of the suite (scripts/quantity/vendor.ts)", () => {
    const pin = json("pin.json")
    strictEqual(profile.spec, pin.version)
    strictEqual(profile.profile, `urn:quantity-spec:profile:${pin.profile}:${pin.version}`)
    const sha = createHash("sha256").update(gunzipSync(readFileSync(join(root, `${pin.profile}.jsonl.gz`)))).digest(
      "hex"
    )
    strictEqual(sha, pin.sha256)
  })

  it("has this module's scales as the specification's point units", () => {
    for (const [u, e] of Object.entries<any>(json("spec/vocabulary/points.json").points)) {
      const scale = scales.get(u)
      assertTrue(scale !== undefined)
      const ratio = (t: string) => {
        const [p, q] = t.split("/")
        return fraction(
          BigInt(p.replace(".", "")) * 1n,
          q === undefined ? 10n ** BigInt((p.split(".")[1] ?? "").length) : BigInt(q)
        )
      }
      deepStrictEqual(exact(Quantity.make(BigDecimal.fromBigInt(1n), scale!.unit)), ratio(e.factor))
      deepStrictEqual(exact(scale!.origin), ratio(e.origin))
    }
  })

  it("agrees with every case but the triaged disagreements", () => {
    const lines = gunzipSync(readFileSync(join(root, "quantity-ts.jsonl.gz"))).toString("utf8").split("\n")
      .filter((l) => l !== "")
    const found: Array<string> = []
    const audit = new Map<string, number>()
    const detail: Array<string> = []
    for (const line of lines) {
      const c = JSON.parse(line)
      const got = outcomeOf(c)
      answers.set(c.about, { group: c.group, got })
      const accepted = [c.expect, ...declared.flatMap((l) => c.levels?.[l] === undefined ? [] : [c.levels[l]])]
      const same = (x: unknown) => JSON.stringify(x) === JSON.stringify(got)
      const refusable = c.refusable === true && got === "refused"
      const limit = c.expect === "value-or-out-of-range" &&
        (got === "out-of-range" || typeof got === "number" ||
          (typeof got === "object" && got !== null && "value" in got))
      if (process.env.QUANTITY_SPEC_AUDIT) {
        const how = same(c.expect)
          ? "expect"
          : accepted.some(same)
          ? "level"
          : refusable
          ? "refusable"
          : limit
          ? "limit"
          : "disagree"
        audit.set(`${how} ${origin}`, (audit.get(`${how} ${origin}`) ?? 0) + 1)
        if (how === "level") {
          const l = declared.find((l) => c.levels?.[l] !== undefined && same(c.levels[l]))
          audit.set(
            `  via ${l} -> ${JSON.stringify(got).slice(0, 20)}`,
            (audit.get(`  via ${l} -> ${JSON.stringify(got).slice(0, 20)}`) ?? 0) + 1
          )
        }
      }
      if (!accepted.some(same) && !refusable && !limit) {
        found.push(c.about)
        detail.push(`${c.about}: got ${JSON.stringify(got)}, want ${JSON.stringify(c.expect)}`)
      }
    }
    const listed = readFileSync(join(root, "disagreements.txt"), "utf8").split("\n")
      .filter((l) => l !== "" && !l.startsWith("#"))
    if (process.env.QUANTITY_SPEC_REPORT) {
      writeFileSync(process.env.QUANTITY_SPEC_REPORT, detail.join("\n") + "\n")
    }
    if (process.env.QUANTITY_SPEC_AUDIT) {
      writeFileSync(
        process.env.QUANTITY_SPEC_AUDIT,
        [...audit].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join("\n") + "\n"
      )
    }
    assertTrue(lines.length > 0)
    deepStrictEqual({
      new: detail.filter((_, i) => !listed.includes(found[i])),
      fixed: listed.filter((a) => !found.includes(a))
    }, { new: [], fixed: [] })
  })

  it("is held to every property of the specification (spec/properties.json)", () => {
    // How the library is held to each property the release states; a property it adds fails here until decided
    const held: Record<string, string> = {
      groups: "below, on the library's own answers; and QuantityLaws, equal operands give equal results",
      affine: "QuantityPoint: points do not add, scale, or mix with quantities",
      holdable: "a property of the suite's outcomes, which the library's answers equal exactly",
      "level-direction": "a property of the suite's outcomes, which the library's answers equal exactly",
      "profile-levels": "a property of the profile, quantity-ts, checked by the specification's generator",
      "unsupported-first": "a property of the suite's outcomes, which the library's answers equal exactly"
    }
    deepStrictEqual(Object.keys(json("spec/properties.json").properties).sort(), Object.keys(held).sort())
    // groups: every writing of a case's value is answered as the case is, or with a reason
    assertTrue(answers.size > 0)
    const differ: Array<string> = []
    let compared = 0
    for (const [about, { group, got }] of answers) {
      if (group === undefined || typeof got === "string") continue
      compared++
      const h = answers.get(group)
      if (h === undefined || JSON.stringify(h.got) !== JSON.stringify(got)) differ.push(about)
    }
    deepStrictEqual(differ, [])
    // a check that examines nothing is drift
    assertTrue(compared > 10000, `${compared} writings compared`)
  })
})
