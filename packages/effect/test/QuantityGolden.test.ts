// The units-golden dataset (https://github.com/sledorze/units-golden), vendored in test/fixtures/units-golden: texts
// read and quantities written by named codecs over the SI vocabulary, with their exact expectations
import { describe, it } from "@effect/vitest"
import { assertTrue, deepStrictEqual } from "@effect/vitest/utils"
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
for (const [name, { options: spec, valid }] of Object.entries<any>(json("codecs.json"))) {
  const read = spec.read === "strict" ? Quantity.readings.strict : spec.read === "lenient" ? undefined : spec.read
  const made = Quantity.makeCodec(vocabulary as any, { ...spec, read } as any)
  if (valid === false) refusedCodecs.push(name)
  if (Result.isSuccess(made)) codecs.set(name, made.success as Quantity.Codec)
}

describe("Quantity against the units-golden dataset", () => {
  it("spells out the library's readings and SI vocabulary", () => {
    deepStrictEqual(options.readings.lenient, { ...Quantity.readings.lenient })
    deepStrictEqual(options.readings.strict, { ...Quantity.readings.strict })
    for (const [symbol, unit] of Object.entries(QuantitySI.units)) {
      const read = Quantity.parseUnit(symbol, vocabulary)
      assertTrue(Result.isSuccess(read) && Quantity.UnitEquivalence(read.success, unit), symbol)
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
