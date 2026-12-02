/**
 * Compiles the writers of `Quantity` profiles: the same text, written by code
 * specialized to each profile's options.
 *
 * Profiles are interpreted by default. `compile` generates a profile's writer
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
        ? `while (f > ${precision.minimum} && c % 10 === 0) { c /= 10; f-- }`
        : ""
    }`
  const group = notation.group
  const integer = group === ""
    ? `out += f === 0 ? t : t.slice(0, w)`
    : `let i = w % 3 || 3
      out += t.slice(0, i)
      for (; i < w; i += 3) out += ${literal(group)} + t.slice(i, i + 3)`
  return `const resolved = new Map()
  return function write(self) {
    const chosen = ${chosen}
    let e = resolved.get(chosen)
    if (e === undefined) { e = R.resolve(lexicon, chosen); if (resolved.size < 1024) resolved.set(chosen, e) }
    const d = self.digits
    if (typeof d !== "number") return R.fallback(lexicon, self)
    const x = self.exponent + self.unit.scale - e[0].scale
    ${rounding}
    const negative = c < 0
    let t = String(negative ? -c : c)
    if (f > 0 && t.length <= f) t = "0".repeat(f - t.length + 1) + t
    const w = t.length - f
    let out = negative ? "-" : ""
    ${integer}
    if (f > 0) out += ${literal(notation.decimal)} + t.slice(w)
    return e[1] === undefined ? out : out + ${literal(notation.space)} + e[1]
  }`
}

let compilable: boolean | undefined = undefined

/**
 * Compiles a profile's writer at runtime: the same text, written by code
 * specialized to the profile's options.
 *
 * **When to use**
 *
 * Use to write many quantities with one profile, where the writer is hot;
 * where dynamic code is not allowed, generate a module with
 * {@link compileModule} instead.
 *
 * **Details**
 *
 * Opt-in, as `SchemaJITCompiler.enable` is for schemas. Where dynamic code is
 * refused, as by a Content Security Policy, and for options the compiler
 * does not cover (`unit: "compact"`, a precision per dimension or of
 * negative scale), the profile keeps its interpreted writer. Amounts beyond
 * plain numbers are written by the interpreter in either case.
 *
 * **Example** (Compiling a profile)
 *
 * ```ts import.meta.vitest
 * import { BigDecimal, Quantity, QuantityCompiler, Result } from "effect"
 *
 * const Billing = Quantity.vocabulary({ EUR: { "€": 0 } })
 * const invoice = Quantity.profile(Billing, { ...Quantity.notations.de, precision: { scale: 2, mode: "half-even" } })
 * QuantityCompiler.compile(invoice)
 *
 * const total = Quantity.make(BigDecimal.fromStringUnsafe("1234.5"), Billing.units["€"])
 * Quantity.formatWith(total, invoice) // => Result.succeed("1.234,50 €")
 * ```
 *
 * @stability unstable
 * @category compiling
 * @since 4.2.1
 */
export const compile = (profile: Quantity.Vocabulary): void => {
  const access = Quantity.compilerAccess(profile)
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

/**
 * Generates the source of a JavaScript module that installs compiled writers
 * for profiles, with no dynamic code at runtime.
 *
 * **When to use**
 *
 * Use when building for environments that refuse dynamic code, as
 * `SchemaAOTCompiler.compile` is used for schemas.
 *
 * **Details**
 *
 * The module exports `install(profiles)`: call it with the same profiles, in
 * the same order, before writing with them. Profiles whose options the
 * compiler does not cover keep their interpreted writer, as with
 * {@link compile}. Regenerate the module when the profiles or the Effect
 * version change.
 *
 * @see {@link installCompiled} for what the module calls
 * @stability unstable
 * @category compiling
 * @since 4.2.1
 */
export const compileModule = (profiles: ReadonlyArray<Quantity.Vocabulary>): string => {
  const writers = profiles.map((profile) => {
    const source = writerSource(Quantity.compilerAccess(profile).notation)
    return source === undefined ? "undefined" : `(R, lexicon) => {\n  ${source}\n}`
  })
  return `// Generated by QuantityCompiler.compileModule: regenerate when the profiles or the Effect version change
import { installCompiled } from "effect/QuantityCompiler"

const writers = [
${writers.join(",\n")}
]

export const install = (profiles) => installCompiled(profiles, writers)
`
}

/**
 * Installs writers generated by {@link compileModule}; called by the
 * generated module's `install`.
 *
 * **Gotchas**
 *
 * The profiles must be those the module was generated for, in the same
 * order: fails with `QuantityError` when their number differs.
 *
 * @stability unstable
 * @category compiling
 * @since 4.2.1
 */
export const installCompiled = (
  profiles: ReadonlyArray<Quantity.Vocabulary>,
  writers: ReadonlyArray<Quantity.CompiledWriter | undefined>
): Result.Result<void, Quantity.QuantityError> => {
  if (profiles.length !== writers.length) {
    return Result.fail(
      new Quantity.QuantityError({
        message: `the module compiled ${writers.length} profiles, received ${profiles.length}`
      })
    )
  }
  for (let i = 0; i < profiles.length; i++) {
    const writer = writers[i]
    if (writer !== undefined) Quantity.compilerAccess(profiles[i]).install(writer)
  }
  return Result.void
}
