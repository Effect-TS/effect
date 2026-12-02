import { describe, it } from "@effect/vitest"
import { assertTrue, strictEqual } from "@effect/vitest/utils"
import { BigDecimal, Dimension, Quantity, QuantityCompiler, Result } from "effect"
import * as fc from "fast-check"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const V = Quantity.vocabulary({ EUR: { "€": 0, "k€": 3 }, m: {}, s: {}, "1": { "%": -2 } })
const EUR = Dimension.make("EUR")
const runs = { numRuns: Number(process.env.QUANTITY_RUNS ?? 2000) }

const options = fc.record({
  decimal: fc.constantFrom(".", ","),
  group: fc.constantFrom("", " ", " ", ".", ",", "'"),
  space: fc.constantFrom(" ", "", " "),
  unit: fc.constantFrom("as-is", "base", { EUR: "k€" }),
  precision: fc.option(
    fc.record({
      scale: fc.integer({ min: 0, max: 6 }),
      mode: fc.constantFrom("half-even", "floor", "ceil", "half-from-zero", "to-zero"),
      minimum: fc.option(fc.integer({ min: 0, max: 3 }), { nil: undefined })
    }).filter((p) => p.minimum === undefined || p.minimum <= p.scale),
    { nil: undefined }
  )
}).filter((o) => o.group !== o.decimal) as fc.Arbitrary<Quantity.CodecOptions>

const quantity = fc.record({
  digits: fc.oneof(
    fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }),
    fc.bigInt({ min: -(2n ** 80n), max: 2n ** 80n }),
    fc.constantFrom(0n, 1n, -1n, 999n, 1000n, -1000n)
  ),
  scale: fc.integer({ min: -8, max: 8 }),
  unit: fc.constantFrom(0, 3, 0)
}).map(({ digits, scale, unit }) => Quantity.make(BigDecimal.make(digits, scale), Quantity.makeUnit(EUR, unit)))

const write = (q: Quantity.Quantity, v: Quantity.Codec) => Result.getOrThrow(Quantity.encode(q, v))

describe("Quantity compiled profiles", () => {
  it("write exactly what interpreted profiles write", () => {
    fc.assert(
      fc.property(options, fc.array(quantity, { minLength: 1, maxLength: 8 }), (o, qs) => {
        const interpreted = Quantity.codec(V, o as any)
        const compiled = Quantity.codec(V, o as any)
        QuantityCompiler.compile(compiled)
        for (const q of qs) strictEqual(write(q, compiled), write(q, interpreted))
      }),
      runs
    )
  })

  it("installs ahead-of-time modules that write the same", async () => {
    const profiles = [
      Quantity.codec(V, { ...Quantity.notations.fr, precision: { scale: 2, mode: "half-even" } }),
      Quantity.codec(V, { unit: "compact" }),
      Quantity.codec(V, Quantity.notations.en)
    ]
    const twins = [
      Quantity.codec(V, { ...Quantity.notations.fr, precision: { scale: 2, mode: "half-even" } }),
      Quantity.codec(V, { unit: "compact" }),
      Quantity.codec(V, Quantity.notations.en)
    ]
    const source = QuantityCompiler.compileModule(profiles)
    assertTrue(!source.includes("eval") && !source.includes("Function("), "no dynamic code in the module")
    const directory = mkdtempSync(fileURLToPath(new URL("../.quantity-aot-test-", import.meta.url)))
    try {
      const file = join(directory, "profiles.mjs")
      writeFileSync(file, source)
      const module = await import(/* @vite-ignore */ `${pathToFileURL(file).href}?t=${Date.now()}`)
      module.install(profiles)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
    for (const q of [Quantity.decodeUnsafe("1234.567 €", V), Quantity.decodeUnsafe("-0.5 k€", V)]) {
      for (let i = 0; i < profiles.length; i++) strictEqual(write(q, profiles[i]), write(q, twins[i]))
    }
  })

  it("refuses an install that does not match the module", () => {
    const source = QuantityCompiler.compileModule([Quantity.codec(V, Quantity.notations.de)])
    assertTrue(source.length > 0)
    // never throws: the wrong number of profiles is a failure
    assertTrue(Result.isFailure(QuantityCompiler.installCompiled([], [undefined])))
  })

  it("keeps Indian grouping interpreted", () => {
    const p = Quantity.codec(V, Quantity.notations.in)
    QuantityCompiler.compile(p)
    strictEqual(write(Quantity.decodeUnsafe("1234567.5 €", V), p), "12,34,567.5 €")
  })

  it("keeps interpreting where dynamic code is refused", () => {
    const original = globalThis.Function
    const p = Quantity.codec(V, Quantity.notations.fr)
    try {
      ;(globalThis as any).Function = function() {
        throw new EvalError("refused by policy")
      }
      QuantityCompiler.compile(p)
    } finally {
      ;(globalThis as any).Function = original
    }
    strictEqual(write(Quantity.decodeUnsafe("1234.5 €", V), p), "1 234,5 €")
  })
})

describe("Quantity compiled writers, installed", () => {
  // A generated writer is named `write`: a source that does not compile would leave the interpreted one silently
  it("installs generated code for the options it covers", () => {
    for (
      const options of [
        {},
        { decimal: ",", group: "." },
        { ...Quantity.notations.fr, precision: { scale: 2, mode: "half-even" } },
        { group: ",", precision: { scale: 3, minimum: 1, mode: "floor" } },
        { unit: "base" }
      ] as const
    ) {
      const codec = Quantity.codec(V, options as any)
      QuantityCompiler.compile(codec)
      strictEqual((codec as any).writer?.name, "write", JSON.stringify(options))
    }
  })
})
