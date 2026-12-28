import * as Context from "../../Context.ts"
import * as Base64Url from "../../encoding/Base64Url.ts"
import * as Option from "../../Option.ts"
import * as Result from "../../Result.ts"
import * as Schema from "../../Schema.ts"
import * as Recipe from "./checkRecipe.ts"
import type { Case } from "./regression.ts"

// Keep the generic engine recipe opaque to the worker transport. The host binds
// it to a discovered test. Only the worker knows the check and its inputs.
const hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/))
export const evidenceVersion = 3
export const Check = Schema.Struct({
  kind: Schema.Literals(["property", "model"]),
  name: Schema.optional(Schema.NonEmptyString),
  revision: Schema.optional(Schema.String),
  phase: Schema.optional(Schema.Literals(["Postcondition", "Invariant"])),
  inputHash: Schema.optional(hash),
  evidence: Schema.optional(Schema.Literals([2, evidenceVersion])),
  fingerprint: hash
})
export type Check = typeof Check.Type

export const Target = Schema.Struct({
  version: Schema.Literal(1),
  project: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
  id: hash,
  seed: Schema.optional(Schema.Finite),
  check: Check,
  recipe: Schema.String.check(
    Schema.makeFilter((value) => typeof Recipe.decode(value) !== "string" || "Invalid replay recipe")
  )
})
export type Target = typeof Target.Type
const parse = Schema.decodeUnknownOption(Target, { onExcessProperty: "error" })

export const maxLength = 131072
export const encode = (target: Target): string => Base64Url.encode(JSON.stringify(target))

export const decode = (token: string): Target | string => {
  if (token.length > maxLength) return "replay token too large"
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return "invalid replay token"
  const decoded = Base64Url.decodeString(token)
  if (Result.isFailure(decoded) || Base64Url.encode(decoded.success) !== token) return "invalid replay encoding"
  let raw: unknown
  try {
    raw = JSON.parse(decoded.success)
  } catch {
    return "invalid replay JSON"
  }
  if (typeof raw === "object" && raw !== null && "version" in raw && raw.version !== 1) {
    return "unsupported replay version"
  }
  if (typeof raw === "object" && raw !== null && "recipe" in raw && typeof raw.recipe === "string") {
    const recipe = Recipe.decode(raw.recipe)
    if (typeof recipe === "string") return recipe
  }
  const parsed = parse(raw)
  if (Option.isNone(parsed)) return "invalid replay target"
  const target = parsed.value
  if (/^(?:[a-z]+:|[\\/])/i.test(target.file) || target.file.split(/[\\/]/).includes("..")) {
    return "expected a relative replay file"
  }
  return target
}

// Direct declarations have an implicit target. A nested check needs an explicit
// name. Keep declaration metadata out of Arbitrary's public options.
const declaration = Symbol.for("effect/testing/checkDeclaration")
export const direct = <A extends object>(options: A) => ({ ...options, [declaration]: true })
const modelCheck = Symbol.for("effect/testing/modelCheck")
export const model = <A extends object>(options: A, decode: (value: Schema.Json) => unknown) => ({
  ...options,
  [modelCheck]: decode
})
export const modelExample = (options: object, value: Schema.Json): unknown => {
  if (modelCheck in options && typeof options[modelCheck] === "function") return options[modelCheck](value)
  throw new Error("Missing model definition")
}
export const identity = (options: { readonly name?: string | undefined } | undefined) => ({
  direct: options !== undefined && declaration in options,
  kind: options !== undefined && modelCheck in options ? "model" as const : "property" as const,
  addressable: options !== undefined && (declaration in options || options.name !== undefined)
})

export const CurrentTest = Context.Reference<
  {
    readonly id: string
    readonly labels: ReadonlyArray<string>
  } | undefined
>("effect/testing/runner/TestExecutor/CurrentTest", { defaultValue: () => undefined })

// Allocated for named checks, replay and regressions.
export interface State {
  readonly names: Set<string>
  readonly regressions?: ReadonlyArray<Case>
  readonly target?: Target
  matches: number
}
const attempts = new WeakMap<object, State>()
export const start = (test: object, target: Target): void => {
  attempts.set(test, { names: new Set(), target, matches: 0 })
}
export const saved = (test: object, regressions: ReadonlyArray<Case>): State => {
  const state = { names: new Set<string>(), regressions, matches: 0 }
  attempts.set(test, state)
  return state
}
export const state = (test: object, named: boolean): State | undefined => {
  let value = attempts.get(test)
  if (value === undefined && named) {
    value = { names: new Set(), matches: 0 }
    attempts.set(test, value)
  }
  return value
}
