/**
 * Compiles the writers of `Quantity` encoders: the same text, written by code
 * specialized to each encoder's options.
 *
 * Encoders are interpreted by default. `compile` generates an encoder's writer
 * at runtime, falling back to the interpreter where dynamic code is refused;
 * `compileModule` generates the source of a module that installs compiled
 * writers with no dynamic code, for environments that refuse it. Code that
 * does not import this module does not carry the compiler.
 *
 * @stability unstable
 * @since 4.2.1
 */
import * as Quantity from "./Quantity.ts"
import * as Result from "./Result.ts"

// One precision for every dimension, rather than one per dimension
// As Quantity decides it: a record of precisions per dimension has no mode of its own
const isPrecision = (value: unknown): value is Quantity.Precision =>
  typeof value === "object" && value !== null && typeof (value as Quantity.Precision).mode === "string"

// The source of a writer specialized to a notation, or undefined where only the interpreter applies.
// Only validated constants are inlined: separators and modes come from fixed lists, tokens stay at runtime.
const writerSource = (notation: Quantity.Notation): string | undefined => {
  const precision = notation.precision
  if (notation.unit === "compact" || notation.grouping === "indian") return undefined
  if (notation.position === "before" || notation.negative === "parentheses") return undefined
  if (precision !== undefined && !isPrecision(precision)) return undefined
  if (precision !== undefined && precision.scale < 0) return undefined
  const literal = JSON.stringify
  const chosen = notation.unit === "as-is"
    ? "self.unit"
    : notation.unit === "base"
    ? "R.base(self.unit)"
    : `R.preferred(lexicon, ${literal(notation.unit)}, self.unit)`
  const rounding = precision === undefined
    ? `let c = d, f = 0
      if (x > 0) { if (x > 15) return R.fallback(lexicon, self); c = d * R.powersOfTen[x]; if (!Number.isSafeInteger(c)) return R.fallback(lexicon, self) }
      else f = -x
      while (f > 0 && c % 10 === 0) { c /= 10; f-- }`
    : `const k = x + ${precision.scale}
      let c, f = ${precision.scale}
      if (k >= 0) { if (k > 15) return R.fallback(lexicon, self); c = d * R.powersOfTen[k]; if (!Number.isSafeInteger(c)) return R.fallback(lexicon, self) }
      else { if (k < -15) return R.fallback(lexicon, self); c = R.divide(d, R.powersOfTen[-k], ${
      literal(precision.mode)
    }) }
      ${
      precision.minimum !== undefined && precision.minimum < precision.scale
        ? `while (f > ${Math.max(precision.minimum, 0)} && c % 10 === 0) { c /= 10; f-- }`
        : ""
    }`
  const group = notation.group
  const integer = group === ""
    ? `out += t`
    : `let i = w % 3 || 3
      out += t.slice(0, i)
      for (; i < w; i += 3) out += ${literal(group)} + t.slice(i, i + 3)`
  return `const resolved = new Map()
  return function write(self) {
    const chosen = ${chosen}
    let e = resolved.get(chosen)
    if (e === undefined) {
      const r = R.resolve(lexicon, chosen)
      // The symbol a codec chose for the dimension, rather than the first alias of its unit
      const t = ${
    typeof notation.unit === "object"
      ? `(r[0] === chosen ? R.chosenToken(lexicon, ${literal(notation.unit)}, chosen) : undefined) ?? r[1]`
      : "r[1]"
  }
      // What follows the amount, joined once
      e = [r[0], t === undefined ? "" : ${literal(notation.space)} + t]
      if (resolved.size < 1024) resolved.set(chosen, e)
    }
    const d = self.digits
    // Units with a factor other than a power of ten convert exactly in the interpreted writer
    if (typeof d !== "number" || !self.unit.decimal || !e[0].decimal) return R.fallback(lexicon, self)
    const x = self.exponent + self.unit.scale - e[0].scale
    ${rounding}
    const negative = c < 0
    const m = negative ? -c : c
    // Whole and fractional parts by exact integer arithmetic: no digit string to slice
    let whole = m, fraction = 0
    if (f > 0) {
      if (f > 15) return R.fallback(lexicon, self)
      const p = R.powersOfTen[f]
      whole = Math.trunc(m / p)
      fraction = m - whole * p
      if (fraction < 0) { whole -= 1; fraction += p } else if (fraction >= p) { whole += 1; fraction -= p }
    }
    const t = \`\${whole}\`
    const w = t.length
    let out = negative ? "-" : ""
    ${integer}
    if (f > 0) out += ${
    literal(notation.decimal)
  } + (fraction >= R.powersOfTen[f - 1] ? \`\${fraction}\` : \`\${fraction}\`.padStart(f, "0"))
    return out + e[1]
  }`
}

let compilable: boolean | undefined = undefined

/**
 * Compiles an encoder's writer at runtime: the same text, written by code
 * specialized to the encoder's options.
 *
 * **When to use**
 *
 * Use to write many quantities with one encoder, where the writer is hot;
 * where dynamic code is not allowed, generate a module with
 * {@link compileModule} instead.
 *
 * **Details**
 *
 * Opt-in, as `SchemaJITCompiler.enable` is for schemas. Where dynamic code is
 * refused, as by a Content Security Policy, and for options the compiler
 * does not cover (`unit: "compact"`, a precision per dimension or of
 * negative scale), the encoder keeps its interpreted writer. Amounts beyond
 * plain numbers are written by the interpreter in either case.
 *
 * **Example** (Compiling an encoder)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, QuantityCompiler, Result } from "effect"
 *
 * const Billing = Quantity.vocabulary({ EUR: { "€": 0 } })
 * const invoice = Quantity.codec(Billing, { ...Quantity.notations.de, precision: { scale: 2, mode: "half-even" } })
 * QuantityCompiler.compile(invoice)
 *
 * const total = Quantity.make(BigDecimal.fromStringUnsafe("1234.5"), Billing.units["€"])
 * Quantity.encode(total, invoice) // => Result.succeed("1.234,50 €")
 * ```
 *
 * @stability unstable
 * @category compiling
 * @since 4.2.1
 */
export const compile = (encoder: Quantity.Encoder): void => {
  const access = Quantity.compilerAccess(encoder)
  const source = writerSource(access.notation)
  if (source === undefined) return
  if (compilable === undefined) {
    try {
      compilable = globalThis.Function("return true")() === true
    } catch {
      compilable = false
    }
  }
  if (!compilable) return
  try {
    access.install(globalThis.Function("R", "lexicon", source) as Quantity.CompiledWriter)
  } catch {
    // Refused at this point too: the interpreted writer stays
  }
}

// A notation's options as text, its keys sorted: what a generated writer was made for
const notationKey = (notation: unknown): string =>
  JSON.stringify(notation, (_, value) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => [k, value[k]]))
      : value)

/**
 * Generates the source of a JavaScript module that installs compiled writers
 * for encoders, with no dynamic code at runtime.
 *
 * **When to use**
 *
 * Use when building for environments that refuse dynamic code, as
 * `SchemaAOTCompiler.compile` is used for schemas.
 *
 * **Details**
 *
 * The module exports `install(encoders)`: call it with the same encoders, in
 * the same order, before writing with them. Encoders whose options the
 * compiler does not cover keep their interpreted writer, as with
 * {@link compile}. Regenerate the module when the encoders or the Effect
 * version change.
 *
 * @see {@link installCompiled} for what the module calls
 * @stability unstable
 * @category compiling
 * @since 4.2.1
 */
export const compileModule = (encoders: ReadonlyArray<Quantity.Encoder>): string => {
  const writers = encoders.map((encoder) => {
    const source = writerSource(Quantity.compilerAccess(encoder).notation)
    return source === undefined ? "undefined" : `(R, lexicon) => {\n  ${source}\n}`
  })
  return `// Generated by QuantityCompiler.compileModule: regenerate when the encoders or the Effect version change
import { installCompiled } from "effect/QuantityCompiler"

const writers = [
${writers.join(",\n")}
]

const notations = ${JSON.stringify(encoders.map((encoder) => notationKey(Quantity.compilerAccess(encoder).notation)))}

export const install = (encoders) => installCompiled(encoders, writers, notations)
`
}

/**
 * Installs writers generated by {@link compileModule}; called by the
 * generated module's `install`.
 *
 * **Gotchas**
 *
 * The encoders must be those the module was generated for, in the same
 * order: fails with `QuantityError`, installing nothing, when their number
 * or, given `notations`, one of their notations differs.
 *
 * @stability unstable
 * @category compiling
 * @since 4.2.1
 */
export const installCompiled = (
  encoders: ReadonlyArray<Quantity.Encoder>,
  // The generated module's functions: their parameters are internal to Quantity
  writers: ReadonlyArray<((runtime: never, lexicon: never) => unknown) | undefined>,
  // The notations the writers were generated for, as the module records them
  notations?: ReadonlyArray<string> | undefined
): Result.Result<void, Quantity.QuantityError> => {
  if (encoders.length !== writers.length) {
    return Result.fail(
      new Quantity.QuantityError({
        message: `the module compiled ${writers.length} encoders, received ${encoders.length}`
      })
    )
  }
  // Each encoder's notation is the one its writer was generated for: swapped encoders would write each other's
  if (notations !== undefined) {
    for (let i = 0; i < encoders.length; i++) {
      if (notations[i] !== notationKey(Quantity.compilerAccess(encoders[i]).notation)) {
        return Result.fail(
          new Quantity.QuantityError({
            message: `encoder ${i} is not the one the module compiled: regenerate it, or pass the encoders in order`
          })
        )
      }
    }
  }
  for (let i = 0; i < encoders.length; i++) {
    const writer = writers[i]
    if (writer !== undefined) Quantity.compilerAccess(encoders[i]).install(writer as Quantity.CompiledWriter)
  }
  return Result.void
}
