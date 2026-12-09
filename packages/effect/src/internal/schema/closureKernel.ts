/**
 * Closure kernels: synchronous fast paths for interpreted Schema ASTs,
 * assembled only from closures. They never construct code at runtime (no
 * `new Function`, no `eval`), so they remain available under a strict Content
 * Security Policy.
 *
 * Three families share the leaf dispatch and the registry links:
 *
 * - **Guards** (`compileIs`) answer whether the interpreter accepts an input.
 * - **Decoders** (`compileDecode`) return the interpreter's output, or
 *   `invalid` on failure.
 * - **Single-pass parsers** (`compileParse`) return the interpreter's output, or
 *   a {@link SyncFailure} carrying the interpreter's exact failure.
 *
 * **Native nodes and delegation**
 *
 * Objects, Arrays, Unions and leaves free of encodings are native: kernels
 * implement them. Every other node (a Declaration, a node with an encoding, a
 * TemplateLiteral with unsupported parts, a node with installed operations) is
 * delegated to its registry entry's `parser`, settled synchronously. A Suspend
 * links its target when it first runs, so recursive schemas compile into cyclic
 * kernels.
 *
 * - Guards delegate every non-native child. A guard's answer is final, so a
 *   delegated child runs once.
 * - Decoders back adapters that may run the detailed parser after `invalid`.
 *   They only accept trees whose every reachable node, through Suspend targets,
 *   is free of encodings and Declarations: returning `invalid` can then only
 *   be followed by a repetition of pure validation.
 * - Single-pass parsers delegate every non-native child and never repeat any
 *   work: they read each input value once, run each transformation and check
 *   once, and build the interpreter's exact issue from the values already read.
 *
 * **Semantics**
 *
 * Guards and decoders accept exactly the inputs the interpreter accepts and
 * produce the same outputs, under every `ParseOptions` value. With
 * `errors: "all"` they stop at the first failure. Exceptions thrown by getters,
 * proxies or checks propagate as defects.
 *
 * A single-pass parser is equivalent to settling the interpreter's result
 * synchronously, under every `ParseOptions` value except `concurrency`, which
 * callers route to the interpreter. It reproduces the interpreter's issues,
 * defects and exception boundaries. A child whose parser returns an effect is
 * settled where the interpreter would resume it, which is equivalent for
 * synchronous adapters.
 *
 * **Structure**
 *
 * - Each Objects, Arrays and Union node compiles to one closure. Children are
 *   linked through the registry on the first invocation of their parent (Union
 *   members on their first use), so unused branches are never compiled, an
 *   invalid root never compiles its children, and decoders installed in the
 *   registry for a child are honored with the interpreter's timing.
 * - Leaf children are not closures: a {@link Slot} carries a small integer kind
 *   that parents dispatch with a `switch`.
 * - Struct kernels first walk the input with `for...in`, which lets V8 read fields
 *   through its enum cache, and resume with keyed reads at the first key that
 *   does not follow the declared order. No property is read twice on any path.
 * - `is` kernels allocate nothing for native nodes, on valid and invalid inputs
 *   alike. Single-pass parsers allocate nothing but their outputs on valid
 *   inputs.
 * - Internally, failure is a module-private sentinel, so a valid value equal to
 *   the public `invalid` marker can never be mistaken for a failure.
 *
 * @internal
 */
import * as Cause from "../../Cause.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import type { Decode, Is } from "../../schema/SchemaCompiler.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import type { Parser } from "../../SchemaParser.ts"
import { effectIsExit } from "../effect.ts"
import { ownEnumerableKeys } from "../record.ts"
import { getSchemaIssue } from "./cause.ts"
import { getCheckInlineSpec, type InlineCheckSpec } from "./checkInlineRegistry.ts"
// `invalid` is only read inside functions, so the registry may import this
// module without a circular initialization hazard.
import { type Entry, invalid, type Resolve } from "./compilerRegistry.ts"
import * as InternalParser from "./parser.ts"

type AST = SchemaAST.AST
type Options = SchemaAST.ParseOptions
type DecodeKernel = (input: unknown, options: Options) => unknown
type IsKernel = (input: unknown, options: Options) => boolean
type ParseKernel = (input: unknown, options: Options) => unknown
type CheckRunner = (value: any, options: Options) => boolean
type Input = Record<PropertyKey, unknown>
type Failure = Exit.Failure<unknown, SchemaIssue.Issue>

// A present value equal to `missing` is treated as absent by every parser.
const MISSING: unknown = InternalParser.missing
const FAIL: unique symbol = Symbol("effect/schema/closureKernel/fail")

// -----------------------------------------------------------------------------
// Scope
// -----------------------------------------------------------------------------

const maxTemplateDepth = 64

// `matchPart` segments a template literal without enforcing `oneOf`.
function templatePartsSupported(parts: ReadonlyArray<AST>, depth: number): boolean {
  if (depth > maxTemplateDepth) return false
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.encoding !== undefined) return false
    switch (part._tag) {
      case "Declaration":
      case "Suspend":
        return false
      case "TemplateLiteral":
        if (!templatePartsSupported(part.parts, depth + 1)) return false
        break
      case "Union":
        if (part.options?.mode === "oneOf" || !templatePartsSupported(part.types, depth + 1)) return false
        break
    }
  }
  return true
}

/** Whether the kernels implement `ast` itself; its children may still be delegated. */
function isNative(ast: AST): boolean {
  if (ast.encoding !== undefined) return false
  switch (ast._tag) {
    case "Declaration":
    case "Suspend":
      return false
    case "TemplateLiteral":
      return templatePartsSupported(ast.parts, 0)
    default:
      return true
  }
}

/** A Suspend that only defers its target: kernels link the target directly. */
function isPlainSuspend(ast: AST): ast is SchemaAST.Suspend {
  return ast._tag === "Suspend" && ast.encoding === undefined
}

function childrenOf(ast: AST): ReadonlyArray<AST> {
  switch (ast._tag) {
    case "Objects": {
      const children: Array<AST> = []
      for (const property of ast.propertySignatures) children.push(property.type)
      for (const signature of ast.indexSignatures) {
        children.push(SchemaAST.parameterFromPropertyKey(signature.parameter), signature.type)
      }
      return children
    }
    case "Arrays":
      return ast.rest.length === 0 ? ast.elements : [...ast.elements, ...ast.rest]
    case "Union":
      return ast.types
    default:
      return []
  }
}

// A thunk that throws is left to the interpreter, which reports it when the
// Suspend first runs.
function suspendTarget(ast: SchemaAST.Suspend): AST | undefined {
  try {
    return ast.thunk()
  } catch {
    return undefined
  }
}

const strictCache = new WeakMap<AST, boolean>()

/**
 * The decoders' scope: every node reachable from `root`, through Suspend
 * targets, is native or a plain Suspend. The search is iterative and tracks
 * visited nodes, so deep and recursive schemas are analysed in linear time. A
 * supported root proves every node it reaches, so those are memoized too.
 */
function isStrictlySupported(root: AST): boolean {
  const cached = strictCache.get(root)
  if (cached !== undefined) return cached
  const visited = new Set<AST>()
  const stack: Array<AST> = [root]
  let supported = true
  while (stack.length > 0) {
    const ast = stack.pop()!
    if (visited.has(ast)) continue
    visited.add(ast)
    const status = strictCache.get(ast)
    if (status === true) continue
    if (status === false) {
      supported = false
      break
    }
    if (isPlainSuspend(ast)) {
      const target = suspendTarget(ast)
      if (target === undefined) {
        supported = false
        break
      }
      stack.push(target)
      continue
    }
    if (!isNative(ast)) {
      supported = false
      break
    }
    const children = childrenOf(ast)
    for (let i = 0; i < children.length; i++) stack.push(children[i])
  }
  if (supported) {
    for (const ast of visited) strictCache.set(ast, true)
  } else {
    strictCache.set(root, false)
  }
  return supported
}

// -----------------------------------------------------------------------------
// Checks
// -----------------------------------------------------------------------------

const getEncodingChecks = (ast: AST): SchemaAST.Checks | undefined =>
  "encodingChecks" in ast ? ast.encodingChecks : undefined

function flattenFilters(
  checks: ReadonlyArray<SchemaAST.Check<any>>,
  out: Array<SchemaAST.Filter<any>>
): Array<SchemaAST.Filter<any>> {
  for (let i = 0; i < checks.length; i++) {
    const check = checks[i]
    if (check._tag === "FilterGroup") flattenFilters(check.checks, out)
    else out.push(check)
  }
  return out
}

type NumericSpec = NonNullable<Extract<InlineCheckSpec, { _tag: "predicate" }>["numeric"]>

/**
 * The comparison of a numeric predicate on a number. `Order.Number` puts `NaN`
 * below every other value, which these forms reproduce for a `NaN` input. A
 * `NaN` bound keeps the predicate.
 */
function compileNumeric(numeric: NumericSpec): CheckRunner | undefined {
  switch (numeric.op) {
    case "gt": {
      const bound = numeric.value
      return Number.isNaN(bound) ? undefined : (value) => value > bound
    }
    case "gte": {
      const bound = numeric.value
      return Number.isNaN(bound) ? undefined : (value) => value >= bound
    }
    case "lt": {
      const bound = numeric.value
      return Number.isNaN(bound) ? undefined : (value) => !(value >= bound)
    }
    case "lte": {
      const bound = numeric.value
      return Number.isNaN(bound) ? undefined : (value) => !(value > bound)
    }
    case "between": {
      const min = numeric.min
      const max = numeric.max
      if (Number.isNaN(min) || Number.isNaN(max)) return undefined
      const exclusiveMin = numeric.exclusiveMin === true
      const exclusiveMax = numeric.exclusiveMax === true
      return (value) =>
        (exclusiveMin ? value > min : value >= min) &&
        (exclusiveMax ? value < max : value <= max)
    }
  }
}

/**
 * Pass/fail semantics of `collectIssues`: a filter fails when its `run` returns
 * a truthy value. A FilterGroup fails when any of its filters fails, and the
 * `aborted` flag only affects which issues are reported.
 */
function compileFilter(filter: SchemaAST.Filter<any>, ast: AST): CheckRunner {
  const run = filter.run
  const spec = getCheckInlineSpec(run)
  if (spec === undefined) return (value, options) => !run(value, ast, options)
  switch (spec._tag) {
    case "minLength": {
      const min = spec.min
      return (value) => value.length >= min
    }
    case "maxLength": {
      const max = spec.max
      return (value) => value.length <= max
    }
    case "length": {
      const exact = spec.exact
      return (value) => value.length === exact
    }
    case "lengthBetween": {
      const min = spec.min
      const max = spec.max
      return (value) => value.length >= min && value.length <= max
    }
    case "pattern": {
      const regExp = spec.regExp
      return (value) => {
        regExp.lastIndex = 0
        return regExp.test(value)
      }
    }
    case "startsWith": {
      const prefix = spec.prefix
      return (value) => value.startsWith(prefix)
    }
    case "endsWith": {
      const suffix = spec.suffix
      return (value) => value.endsWith(suffix)
    }
    case "includes": {
      const search = spec.search
      return (value) => value.includes(search)
    }
    case "trimmed":
      return (value) => value.trim() === value
    case "lowercased":
      return (value) => value.toLowerCase() === value
    case "uppercased":
      return (value) => value.toUpperCase() === value
    case "int":
      return (value) => Number.isSafeInteger(value)
    case "int32":
      return (value) => Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647
    case "uint32":
      return (value) => Number.isSafeInteger(value) && value >= 0 && value <= 4294967295
    case "finite":
      return (value) => Number.isFinite(value)
    case "gt": {
      const bound = spec.value
      return (value) => value > bound
    }
    case "gte": {
      const bound = spec.value
      return (value) => value >= bound
    }
    case "lt": {
      const bound = spec.value
      return (value) => value < bound
    }
    case "lte": {
      const bound = spec.value
      return (value) => value <= bound
    }
    case "between": {
      const min = spec.min
      const max = spec.max
      const exclusiveMin = spec.exclusiveMin === true
      const exclusiveMax = spec.exclusiveMax === true
      return (value) =>
        (exclusiveMin ? value > min : value >= min) &&
        (exclusiveMax ? value < max : value <= max)
    }
    case "predicate": {
      // A `Number` node only checks numbers.
      if (spec.numeric !== undefined && ast._tag === "Number") {
        const numeric = compileNumeric(spec.numeric)
        if (numeric !== undefined) return numeric
      }
      const fn = spec.fn
      return (value, options) => {
        const result: unknown = fn(value)
        // Any other filter output takes the exact path.
        return result === true ? true : result === false ? false : !run(value, ast, options)
      }
    }
  }
}

function combineRunners(runners: ReadonlyArray<CheckRunner>): CheckRunner | undefined {
  switch (runners.length) {
    case 0:
      return undefined
    case 1:
      return runners[0]
    case 2: {
      const first = runners[0]
      const second = runners[1]
      return (value, options) => first(value, options) && second(value, options)
    }
    default:
      return (value, options) => {
        for (let i = 0; i < runners.length; i++) {
          if (!runners[i](value, options)) return false
        }
        return true
      }
  }
}

/**
 * Compiles a check list into one runner. The runner ignores `disableChecks`;
 * call sites test the option first.
 */
function compileChecks(ast: AST, checks: SchemaAST.Checks | undefined): CheckRunner | undefined {
  if (checks === undefined) return undefined
  return combineRunners(flattenFilters(checks, []).map((filter) => compileFilter(filter, ast)))
}

/** Checks for a node whose output is its input: `encodingChecks`, then `checks`. */
function compileIdentityChecks(ast: AST): CheckRunner | undefined {
  const encodingChecks = getEncodingChecks(ast)
  if (encodingChecks === undefined) return compileChecks(ast, ast.checks)
  if (ast.checks === undefined) return compileChecks(ast, encodingChecks)
  return compileChecks(ast, [...encodingChecks, ...ast.checks])
}

/**
 * Whether the checks are all built-in filters with an inline form. Those are
 * pure, so running one again to report a rejection is unobservable.
 */
function hasInlineChecks(checks: SchemaAST.Checks | undefined): boolean {
  return checks === undefined ||
    flattenFilters(checks, []).every((filter) => getCheckInlineSpec(filter.run) !== undefined)
}

const lengthSpecs = new Set(["minLength", "maxLength", "length", "lengthBetween"])

// An Arrays output always has the input's length, so these checks can run on the input.
function hasOnlyLengthChecks(checks: SchemaAST.Checks): boolean {
  return flattenFilters(checks, []).every((filter) => {
    const spec = getCheckInlineSpec(filter.run)
    return spec !== undefined && lengthSpecs.has(spec._tag)
  })
}

// -----------------------------------------------------------------------------
// Leaves
// -----------------------------------------------------------------------------

const K_FN = 0
const K_STRING = 1
const K_NUMBER = 2
const K_BOOLEAN = 3
const K_BIGINT = 4
const K_SYMBOL = 5
const K_NULL = 6
const K_UNDEFINED = 7
const K_VOID = 8
const K_NEVER = 9
const K_ANY = 10
const K_OBJECT = 11
const K_LITERAL = 12
const K_ENUM = 13
const K_TEMPLATE = 14
const K_NON_NULLISH = 15

function getLeafKind(ast: AST): number {
  switch (ast._tag) {
    case "String":
      return K_STRING
    case "Number":
      return K_NUMBER
    case "Boolean":
      return K_BOOLEAN
    case "BigInt":
      return K_BIGINT
    case "Symbol":
      return K_SYMBOL
    case "Null":
      return K_NULL
    case "Undefined":
      return K_UNDEFINED
    case "Void":
      return K_VOID
    case "Never":
      return K_NEVER
    case "Any":
    case "Unknown":
      return K_ANY
    case "ObjectKeyword":
      return K_OBJECT
    case "Literal":
      return K_LITERAL
    case "UniqueSymbol":
      return ast.symbol === MISSING ? K_NEVER : K_LITERAL
    case "Enum":
      return K_ENUM
    case "TemplateLiteral":
      return K_TEMPLATE
    case "Objects":
      return ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0 ? K_NON_NULLISH : K_FN
    default:
      return K_FN
  }
}

function getLeafConstant(ast: AST): unknown {
  switch (ast._tag) {
    case "Literal":
      return ast.literal
    case "UniqueSymbol":
      return ast.symbol
    case "Enum":
      return new Set<unknown>(ast.enums.map((entry) => entry[1]))
    default:
      return undefined
  }
}

const OPTIONAL = 1
const OWN = 2
const PROTO = 4
// The child is delegated: its parser also decides what an absent value means.
const DELEGATE = 8

/**
 * A linked child: either a leaf, checked inline by `kind`, or a kernel `fn`.
 * Property and element metadata live here too, so hot loops read one object.
 * In a single-pass parser, the `fn` of a leaf runs the interpreter's parser on
 * a value that the leaf rejects, to report the exact issue, and `entry` is the
 * entry of a child whose parser runs every time, so a union can read its exit.
 */
class Slot {
  readonly kind: number
  readonly constant: unknown
  readonly check: CheckRunner | undefined
  readonly ast: AST
  readonly fn: ((input: unknown, options: Options) => unknown) | undefined
  readonly name: PropertyKey
  readonly flags: number
  readonly entry: Entry | undefined
  constructor(
    kind: number,
    constant: unknown,
    check: CheckRunner | undefined,
    ast: AST,
    fn: ((input: unknown, options: Options) => unknown) | undefined,
    name: PropertyKey,
    flags: number,
    entry: Entry | undefined
  ) {
    this.kind = kind
    this.constant = constant
    this.check = check
    this.ast = ast
    this.fn = fn
    this.name = name
    this.flags = flags
    this.entry = entry
  }
}

function makeLeafSlot(ast: AST, name: PropertyKey, flags: number): Slot {
  return new Slot(
    getLeafKind(ast),
    getLeafConstant(ast),
    compileIdentityChecks(ast),
    ast,
    undefined,
    name,
    flags,
    undefined
  )
}

function makeFnSlot(
  ast: AST,
  fn: (input: unknown, options: Options) => unknown,
  name: PropertyKey,
  flags: number
): Slot {
  return new Slot(K_FN, undefined, undefined, ast, fn, name, flags, undefined)
}

function decodeSlot(slot: Slot, value: unknown, options: Options): unknown {
  switch (slot.kind) {
    case K_FN:
      return slot.fn!(value, options)
    case K_STRING:
      if (typeof value !== "string") return FAIL
      break
    case K_NUMBER:
      if (typeof value !== "number") return FAIL
      break
    case K_BOOLEAN:
      if (typeof value !== "boolean") return FAIL
      break
    case K_BIGINT:
      if (typeof value !== "bigint") return FAIL
      break
    case K_SYMBOL:
      if (typeof value !== "symbol" || value === MISSING) return FAIL
      break
    case K_NULL:
      if (value !== null) return FAIL
      break
    case K_UNDEFINED:
      if (value !== undefined) return FAIL
      break
    case K_VOID:
      if (value === MISSING) return FAIL
      value = undefined
      break
    case K_NEVER:
      return FAIL
    case K_ANY:
      if (value === MISSING) return FAIL
      break
    case K_OBJECT:
      if (value === null || (typeof value !== "object" && typeof value !== "function")) return FAIL
      break
    case K_LITERAL:
      if (value !== slot.constant) return FAIL
      break
    case K_ENUM:
      if (!(slot.constant as Set<unknown>).has(value)) return FAIL
      break
    case K_TEMPLATE:
      if (
        typeof value !== "string" ||
        (slot.ast as SchemaAST.TemplateLiteral).matchPart(value, options) === undefined
      ) return FAIL
      break
    case K_NON_NULLISH:
      if (value === null || value === undefined || value === MISSING) return FAIL
      break
  }
  const check = slot.check
  if (check !== undefined && !options.disableChecks && !check(value, options)) return FAIL
  return value
}

function isSlot(slot: Slot, value: unknown, options: Options): boolean {
  switch (slot.kind) {
    case K_FN:
      return slot.fn!(value, options) as boolean
    case K_STRING:
      if (typeof value !== "string") return false
      break
    case K_NUMBER:
      if (typeof value !== "number") return false
      break
    case K_BOOLEAN:
      if (typeof value !== "boolean") return false
      break
    case K_BIGINT:
      if (typeof value !== "bigint") return false
      break
    case K_SYMBOL:
      if (typeof value !== "symbol" || value === MISSING) return false
      break
    case K_NULL:
      if (value !== null) return false
      break
    case K_UNDEFINED:
      if (value !== undefined) return false
      break
    case K_VOID:
      if (value === MISSING) return false
      value = undefined
      break
    case K_NEVER:
      return false
    case K_ANY:
      if (value === MISSING) return false
      break
    case K_OBJECT:
      if (value === null || (typeof value !== "object" && typeof value !== "function")) return false
      break
    case K_LITERAL:
      if (value !== slot.constant) return false
      break
    case K_ENUM:
      if (!(slot.constant as Set<unknown>).has(value)) return false
      break
    case K_TEMPLATE:
      if (
        typeof value !== "string" ||
        (slot.ast as SchemaAST.TemplateLiteral).matchPart(value, options) === undefined
      ) return false
      break
    case K_NON_NULLISH:
      if (value === null || value === undefined || value === MISSING) return false
      break
  }
  const check = slot.check
  return check === undefined || !!options.disableChecks || check(value, options)
}

// -----------------------------------------------------------------------------
// Registry links
// -----------------------------------------------------------------------------

interface Kernels {
  readonly resolve: Resolve
  /** Decoders of the strict scope, see {@link isStrictlySupported}. */
  readonly decode: WeakMap<AST, DecodeKernel>
  /** Decoders that delegate, for guards that decode a node to check it. */
  readonly decodeDelegating: WeakMap<AST, DecodeKernel>
  readonly is: WeakMap<AST, IsKernel>
  /**
   * The unnamed single-pass link of a node, for the entry it was linked with.
   * It holds the parse kernel of the node, which `compileParse` also uses.
   */
  readonly parseLinks: WeakMap<AST, ParseLink>
}

const kernelsByResolve = new WeakMap<Resolve, Kernels>()

function getKernels(resolve: Resolve): Kernels {
  let kernels = kernelsByResolve.get(resolve)
  if (kernels === undefined) {
    kernels = {
      resolve,
      decode: new WeakMap(),
      decodeDelegating: new WeakMap(),
      is: new WeakMap(),
      parseLinks: new WeakMap()
    }
    kernelsByResolve.set(resolve, kernels)
  }
  return kernels
}

// An entry with installed operations replaces the interpreter for its AST.
const isInstalled = (entry: Entry): boolean => entry.compiled !== undefined

/**
 * Whether a child must run through its entry: installed operations replace
 * the interpreter, and an entry bound to another resolver links its own
 * children.
 */
const mustDelegate = (entry: Entry, kernels: Kernels): boolean =>
  isInstalled(entry) || (entry.resolve !== undefined && entry.resolve !== kernels.resolve)

/**
 * Mirrors the interpreter's use of an installed child: its `parser`, which
 * tries `decode` before `decodeEffect`. The child AST is free of
 * transformations, so a later fallback only repeats its validation.
 */
function installedDecode(entry: Entry): DecodeKernel {
  let decode: Decode | null | undefined
  return (input, options) => {
    if (input === MISSING) return FAIL
    if (decode === undefined) decode = entry.decode ?? null
    if (decode !== null) {
      const output = decode(input, options)
      return output === invalid ? FAIL : output
    }
    const exit = entry.decodeEffect(input, options)
    if (!effectIsExit(exit) || exit._tag !== "Success") return FAIL
    const output = InternalParser.isSameExit(exit)
      ? input
      : (exit as InternalParser.Success<unknown>)[InternalParser.args]
    return output === MISSING ? FAIL : output
  }
}

function installedIs(entry: Entry): IsKernel {
  let decode: Decode | null | undefined
  return (input, options) => {
    if (input === MISSING) return false
    if (decode === undefined) decode = entry.decode ?? null
    if (decode !== null && decode(input, options) !== invalid) return true
    // `invalid` is ambiguous for `decode`, and `false` is final for a guard.
    const effect = entry.decodeEffect(input, options)
    // Parsers complete synchronously; a guard reports anything else as a defect.
    const exit = effectIsExit(effect) ? effect : Effect.runSyncExit(effect as Effect.Effect<unknown, SchemaIssue.Issue>)
    if (exit._tag === "Success") return true
    if (getSchemaIssue(exit.cause) !== undefined) return false
    throw Cause.squash(exit.cause)
  }
}

/** Runs the parser of a delegated child and settles its result synchronously. */
function settleDelegated(parser: Parser, input: unknown, options: Options): Exit.Exit<unknown, SchemaIssue.Issue> {
  const result = parser(input, options)
  return effectIsExit(result)
    ? result as Exit.Exit<unknown, SchemaIssue.Issue>
    : Effect.runSyncExit(result as Effect.Effect<unknown, SchemaIssue.Issue>)
}

/**
 * A delegated child of a guard. Its answer is final, so the child runs once.
 * An absent optional value is never passed here; a present value whose output
 * is missing is accepted only for an optional child.
 */
function delegatedIs(entry: Entry, flags: number): IsKernel {
  const optional = (flags & OPTIONAL) !== 0
  let parser: Parser | undefined
  return (input, options) => {
    const exit = settleDelegated(parser ??= entry.parser, input, options)
    if (exit._tag === "Success") {
      return optional || InternalParser.isSameExit(exit) ||
        (exit as InternalParser.Success<unknown>)[InternalParser.args] !== MISSING
    }
    if (getSchemaIssue(exit.cause) !== undefined) return false
    throw Cause.squash(exit.cause)
  }
}

/** A delegated child of a decoder whose `invalid` is final (see `decodingIs`). */
function delegatedDecode(entry: Entry): DecodeKernel {
  let parser: Parser | undefined
  return (input, options) => {
    const exit = settleDelegated(parser ??= entry.parser, input, options)
    if (exit._tag === "Success") {
      const output = InternalParser.isSameExit(exit)
        ? input
        : (exit as InternalParser.Success<unknown>)[InternalParser.args]
      return output === MISSING ? FAIL : output
    }
    if (getSchemaIssue(exit.cause) !== undefined) return FAIL
    throw Cause.squash(exit.cause)
  }
}

const STRICT = 0
const DELEGATING = 1
type DecodeMode = typeof STRICT | typeof DELEGATING

function linkDecode(ast: AST, kernels: Kernels, mode: DecodeMode, name: PropertyKey = "", flags = 0): Slot {
  const entry = kernels.resolve(ast)
  if (mustDelegate(entry, kernels)) return makeFnSlot(ast, installedDecode(entry), name, flags)
  if (isPlainSuspend(ast)) {
    let target: Slot | undefined
    return makeFnSlot(
      ast,
      (input, options) => decodeSlot(target ??= linkDecode(ast.thunk(), kernels, mode), input, options),
      name,
      flags
    )
  }
  // Unreachable in the strict scope.
  if (!isNative(ast)) return makeFnSlot(ast, delegatedDecode(entry), name, flags)
  if (getLeafKind(ast) !== K_FN) return makeLeafSlot(ast, name, flags)
  return makeFnSlot(ast, getDecodeKernel(ast, kernels, mode), name, flags)
}

function linkIs(ast: AST, kernels: Kernels, name: PropertyKey = "", flags = 0): Slot {
  const entry = kernels.resolve(ast)
  if (mustDelegate(entry, kernels)) return makeFnSlot(ast, installedIs(entry), name, flags)
  if (isPlainSuspend(ast)) {
    let target: Slot | undefined
    return makeFnSlot(
      ast,
      (input, options) => isSlot(target ??= linkIs(ast.thunk(), kernels, "", flags), input, options),
      name,
      flags
    )
  }
  if (!isNative(ast)) return makeFnSlot(ast, delegatedIs(entry, flags), name, flags)
  if (getLeafKind(ast) !== K_FN) return makeLeafSlot(ast, name, flags)
  return makeFnSlot(ast, getIsKernel(ast, kernels), name, flags)
}

function getDecodeKernel(ast: AST, kernels: Kernels, mode: DecodeMode): DecodeKernel {
  const cache = mode === STRICT ? kernels.decode : kernels.decodeDelegating
  let kernel = cache.get(ast)
  if (kernel === undefined) {
    kernel = buildDecode(ast, kernels, mode)
    cache.set(ast, kernel)
  }
  return kernel
}

function getIsKernel(ast: AST, kernels: Kernels): IsKernel {
  let kernel = kernels.is.get(ast)
  if (kernel === undefined) {
    kernel = buildIs(ast, kernels)
    kernels.is.set(ast, kernel)
  }
  return kernel
}

// -----------------------------------------------------------------------------
// Objects
// -----------------------------------------------------------------------------

const isIndexLike = /^(?:0|[1-9]\d*)$/

// Only a name starting with a digit can be an array index.
function isIndexLikeName(name: string): boolean {
  const code = name.charCodeAt(0)
  return code >= 48 && code <= 57 && isIndexLike.test(name)
}
const propertyIsEnumerable = Object.prototype.propertyIsEnumerable

function defineProto(out: object, value: unknown): void {
  Object.defineProperty(out, "__proto__", { value, writable: true, enumerable: true, configurable: true })
}

function assignProperty(out: Input, key: PropertyKey, value: unknown): void {
  if (key === "__proto__") defineProto(out, value)
  else out[key] = value
}

interface ObjectsLayout {
  readonly n: number
  readonly flags: ReadonlyArray<number>
  /** Declared keys as reported by `ownEnumerableKeys`. */
  readonly expected: ReadonlyArray<PropertyKey>
  /** Whether the declared keys can be matched against `for...in` order. */
  readonly enumerable: boolean
}

function propertyFlags(property: SchemaAST.PropertySignature, own: boolean): number {
  return (SchemaAST.isOptional(property.type) ? OPTIONAL : 0) | (own ? OWN : 0) |
    (property.name === "__proto__" ? PROTO : 0)
}

// `for...in` yields array indices first, and inherited keys that must be own.
const isEnumerableName = (name: PropertyKey, own: boolean): boolean =>
  typeof name === "string" && !own && !isIndexLikeName(name)

/** Declared keys as reported by `ownEnumerableKeys`. */
const getExpectedKeys = (ast: SchemaAST.Objects): Array<PropertyKey> =>
  ast.propertySignatures.map(({ name }) => typeof name === "number" ? String(name) : name)

function getObjectsLayout(ast: SchemaAST.Objects): ObjectsLayout {
  const properties = ast.propertySignatures
  const n = properties.length
  const flags: Array<number> = []
  let enumerable = n > 0
  for (let i = 0; i < n; i++) {
    const property = properties[i]
    const own = SchemaAST.requiresOwnProperty(property.name)
    flags.push(propertyFlags(property, own))
    if (enumerable && !isEnumerableName(property.name, own)) enumerable = false
  }
  return { n, flags, expected: getExpectedKeys(ast), enumerable }
}

/**
 * `onExcessProperty: "error"` for a struct: an own enumerable string or symbol
 * key that is not declared. Runs before any property is read, like the
 * interpreter. In declared order, string keys need no Set lookup.
 */
function makeStructExcess(keys: { readonly expected: ReadonlyArray<PropertyKey> }): (input: object) => boolean {
  let expected: ReadonlyArray<PropertyKey> | undefined
  let declared: Set<PropertyKey> | undefined
  return (input) => {
    expected ??= keys.expected
    const n = expected.length
    let i = 0
    for (const key in input) {
      if (i < n && key === expected[i]) {
        i++
        continue
      }
      if (!(declared ??= new Set(expected)).has(key) && Object.hasOwn(input, key)) return true
    }
    const symbols = Object.getOwnPropertySymbols(input)
    for (let j = 0; j < symbols.length; j++) {
      const symbol = symbols[j]
      if (!(declared ??= new Set(expected)).has(symbol) && propertyIsEnumerable.call(input, symbol)) return true
    }
    return false
  }
}

function structDecode(ast: SchemaAST.Objects, kernels: Kernels, mode: DecodeMode): DecodeKernel {
  const layout = getObjectsLayout(ast)
  const n = layout.n
  const enumerable = layout.enumerable
  const hasExcess = makeStructExcess(layout)
  let slots: Array<Slot> | undefined
  const link = (): Array<Slot> =>
    ast.propertySignatures.map((property, i) =>
      linkDecode(property.type, kernels, mode, property.name, layout.flags[i])
    )
  return (input, options) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return FAIL
    if (options.onExcessProperty === "error" && hasExcess(input)) return FAIL
    const s = slots ?? (slots = link())
    const record = input as Input
    const out: Input = {}
    let i = 0
    if (enumerable) {
      let reading = false
      try {
        for (const key in record) {
          const slot = s[i]
          if (key !== slot.name) break
          reading = true
          const value = record[key]
          if (value !== MISSING || (slot.flags & OPTIONAL) === 0) {
            const output = decodeSlot(slot, value, options)
            if (output === FAIL) return FAIL
            out[key] = output
          }
          reading = false
          if (++i === n) break
        }
      } catch (error) {
        // Only enumeration failures (e.g. a Proxy `ownKeys` trap) resume with
        // keyed reads, which never enumerate, like the interpreter.
        if (reading) throw error
      }
    }
    for (; i < n; i++) {
      const slot = s[i]
      const name = slot.name
      const flags = slot.flags
      let value: unknown
      if ((flags & OWN) !== 0) {
        if (!Object.hasOwn(record, name)) {
          if ((flags & OPTIONAL) !== 0) continue
          return FAIL
        }
        value = record[name]
      } else {
        value = record[name]
        if (value === undefined && !(name in record)) {
          if ((flags & OPTIONAL) !== 0) continue
          return FAIL
        }
      }
      if (value === MISSING && (flags & OPTIONAL) !== 0) continue
      const output = decodeSlot(slot, value, options)
      if (output === FAIL) return FAIL
      if ((flags & PROTO) !== 0) defineProto(out, output)
      else out[name] = output
    }
    return out
  }
}

function structIs(ast: SchemaAST.Objects, kernels: Kernels): IsKernel {
  const layout = getObjectsLayout(ast)
  const n = layout.n
  const enumerable = layout.enumerable
  const hasExcess = makeStructExcess(layout)
  let slots: Array<Slot> | undefined
  const link = (): Array<Slot> =>
    ast.propertySignatures.map((property, i) => linkIs(property.type, kernels, property.name, layout.flags[i]))
  return (input, options) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return false
    if (options.onExcessProperty === "error" && hasExcess(input)) return false
    const s = slots ?? (slots = link())
    const record = input as Input
    let i = 0
    if (enumerable) {
      let reading = false
      try {
        for (const key in record) {
          const slot = s[i]
          if (key !== slot.name) break
          reading = true
          const value = record[key]
          if ((value !== MISSING || (slot.flags & OPTIONAL) === 0) && !isSlot(slot, value, options)) return false
          reading = false
          if (++i === n) break
        }
      } catch (error) {
        if (reading) throw error
      }
    }
    for (; i < n; i++) {
      const slot = s[i]
      const name = slot.name
      const flags = slot.flags
      let value: unknown
      if ((flags & OWN) !== 0) {
        if (!Object.hasOwn(record, name)) {
          if ((flags & OPTIONAL) !== 0) continue
          return false
        }
        value = record[name]
      } else {
        value = record[name]
        if (value === undefined && !(name in record)) {
          if ((flags & OPTIONAL) !== 0) continue
          return false
        }
      }
      if (value === MISSING && (flags & OPTIONAL) !== 0) continue
      if (!isSlot(slot, value, options)) return false
    }
    return true
  }
}

interface IndexLayout {
  readonly parameter: SchemaAST.IndexSignature["parameter"]
  /** Plain string keys select `Object.keys` and need no key validation. */
  readonly plain: boolean
  readonly key: AST
  readonly type: AST
}

function getIndexLayouts(ast: SchemaAST.Objects): ReadonlyArray<IndexLayout> {
  return ast.indexSignatures.map((signature) => {
    const parameter = signature.parameter
    return {
      parameter,
      plain: parameter._tag === "String" && parameter.checks === undefined && parameter.encoding === undefined,
      key: SchemaAST.parameterFromPropertyKey(parameter),
      type: signature.type
    }
  })
}

interface RecordLinks {
  readonly properties: ReadonlyArray<Slot>
  readonly keys: ReadonlyArray<Slot | undefined>
  readonly values: ReadonlyArray<Slot>
}

/**
 * The keys of every index signature under `onExcessProperty: "error"`, or
 * `undefined` when an own enumerable key is covered by neither a declared
 * property nor an index signature. Matches the interpreter's order: key
 * selection, then the excess check, before any property is read.
 */
function getStrictIndexKeys(
  record: Input,
  indexes: ReadonlyArray<IndexLayout>,
  expected: ReadonlyArray<PropertyKey>,
  options: Options
): ReadonlyArray<ReadonlyArray<PropertyKey>> | undefined {
  const indexKeys = indexes.map((index) => SchemaAST.getIndexSignatureKeys(record, index.parameter, options))
  const covered = new Set<PropertyKey>(expected)
  for (const keys of indexKeys) {
    for (const key of keys) covered.add(key)
  }
  const inputKeys = ownEnumerableKeys(record)
  for (let i = 0; i < inputKeys.length; i++) {
    if (!covered.has(inputKeys[i])) return undefined
  }
  return indexKeys
}

function selectIndexKeys(
  record: Input,
  index: IndexLayout,
  strict: ReadonlyArray<ReadonlyArray<PropertyKey>> | undefined,
  j: number,
  options: Options
): ReadonlyArray<PropertyKey> {
  if (strict !== undefined) return strict[j]
  return index.plain ? Object.keys(record) : SchemaAST.getIndexSignatureKeys(record, index.parameter, options)
}

function recordDecode(ast: SchemaAST.Objects, kernels: Kernels, mode: DecodeMode): DecodeKernel {
  const layout = getObjectsLayout(ast)
  const n = layout.n
  const indexes = getIndexLayouts(ast)
  const declared = new Set<PropertyKey>(layout.expected)
  let links: RecordLinks | undefined
  const link = (): RecordLinks => ({
    properties: ast.propertySignatures.map((property, i) =>
      linkDecode(property.type, kernels, mode, property.name, layout.flags[i])
    ),
    keys: indexes.map((index) => index.plain ? undefined : linkIs(index.key, kernels)),
    values: indexes.map((index) => linkDecode(index.type, kernels, mode))
  })
  return (input, options) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return FAIL
    const record = input as Input
    let strict: ReadonlyArray<ReadonlyArray<PropertyKey>> | undefined
    if (options.onExcessProperty === "error") {
      strict = getStrictIndexKeys(record, indexes, layout.expected, options)
      if (strict === undefined) return FAIL
    }
    const l = links ?? (links = link())
    const out: Input = {}
    const properties = l.properties
    for (let i = 0; i < n; i++) {
      const slot = properties[i]
      const name = slot.name
      const flags = slot.flags
      let value: unknown
      if ((flags & OWN) !== 0) {
        if (!Object.hasOwn(record, name)) {
          if ((flags & OPTIONAL) !== 0) continue
          return FAIL
        }
        value = record[name]
      } else {
        value = record[name]
        if (value === undefined && !(name in record)) {
          if ((flags & OPTIONAL) !== 0) continue
          return FAIL
        }
      }
      if (value === MISSING && (flags & OPTIONAL) !== 0) continue
      const output = decodeSlot(slot, value, options)
      if (output === FAIL) return FAIL
      if ((flags & PROTO) !== 0) defineProto(out, output)
      else out[name] = output
    }
    for (let j = 0; j < indexes.length; j++) {
      const keys = selectIndexKeys(record, indexes[j], strict, j, options)
      const keySlot = l.keys[j]
      const valueSlot = l.values[j]
      for (let x = 0; x < keys.length; x++) {
        const key = keys[x]
        if (keySlot !== undefined && !isSlot(keySlot, key, options)) return FAIL
        const value = record[key]
        // The interpreter skips a value that equals `missing`.
        if (value === MISSING) continue
        const output = decodeSlot(valueSlot, value, options)
        if (output === FAIL) return FAIL
        if (n === 0 || !declared.has(key)) assignProperty(out, key, output)
      }
    }
    return out
  }
}

function recordIs(ast: SchemaAST.Objects, kernels: Kernels): IsKernel {
  const layout = getObjectsLayout(ast)
  const n = layout.n
  const indexes = getIndexLayouts(ast)
  let links: RecordLinks | undefined
  const link = (): RecordLinks => ({
    properties: ast.propertySignatures.map((property, i) =>
      linkIs(property.type, kernels, property.name, layout.flags[i])
    ),
    keys: indexes.map((index) => index.plain ? undefined : linkIs(index.key, kernels)),
    values: indexes.map((index) => linkIs(index.type, kernels))
  })
  return (input, options) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return false
    const record = input as Input
    let strict: ReadonlyArray<ReadonlyArray<PropertyKey>> | undefined
    if (options.onExcessProperty === "error") {
      strict = getStrictIndexKeys(record, indexes, layout.expected, options)
      if (strict === undefined) return false
    }
    const l = links ?? (links = link())
    const properties = l.properties
    for (let i = 0; i < n; i++) {
      const slot = properties[i]
      const name = slot.name
      const flags = slot.flags
      let value: unknown
      if ((flags & OWN) !== 0) {
        if (!Object.hasOwn(record, name)) {
          if ((flags & OPTIONAL) !== 0) continue
          return false
        }
        value = record[name]
      } else {
        value = record[name]
        if (value === undefined && !(name in record)) {
          if ((flags & OPTIONAL) !== 0) continue
          return false
        }
      }
      if (value === MISSING && (flags & OPTIONAL) !== 0) continue
      if (!isSlot(slot, value, options)) return false
    }
    for (let j = 0; j < indexes.length; j++) {
      const keys = selectIndexKeys(record, indexes[j], strict, j, options)
      const keySlot = l.keys[j]
      const valueSlot = l.values[j]
      for (let x = 0; x < keys.length; x++) {
        const key = keys[x]
        if (keySlot !== undefined && !isSlot(keySlot, key, options)) return false
        const value = record[key]
        if (value !== MISSING && !isSlot(valueSlot, value, options)) return false
      }
    }
    return true
  }
}

// -----------------------------------------------------------------------------
// Arrays
// -----------------------------------------------------------------------------

interface ArraysLayout {
  readonly elementLength: number
  readonly minLength: number
  readonly maxLength: number
  readonly hasRest: boolean
  readonly tailLength: number
}

function getArraysLayout(ast: SchemaAST.Arrays): ArraysLayout {
  const elementLength = ast.elements.length
  const firstOptional = ast.elements.findIndex(SchemaAST.isOptional)
  const requiredElements = firstOptional === -1 ? elementLength : firstOptional
  const hasRest = ast.rest.length > 0
  // The constructor forbids optional elements together with post-rest elements.
  const tailLength = hasRest ? ast.rest.length - 1 : 0
  return {
    elementLength,
    minLength: requiredElements + tailLength,
    maxLength: hasRest ? Infinity : elementLength,
    hasRest,
    tailLength
  }
}

interface ArraysLinks {
  readonly elements: ReadonlyArray<Slot>
  readonly rest: Slot | undefined
  readonly tail: ReadonlyArray<Slot>
}

function linkArrays(
  ast: SchemaAST.Arrays,
  link: (ast: AST, name: PropertyKey, flags: number) => Slot
): ArraysLinks {
  const flagsOf = (element: AST) => SchemaAST.isOptional(element) ? OPTIONAL : 0
  return {
    elements: ast.elements.map((element, i) => link(element, i, flagsOf(element))),
    rest: ast.rest.length > 0 ? link(ast.rest[0], 0, flagsOf(ast.rest[0])) : undefined,
    tail: ast.rest.slice(1).map((element, i) => link(element, i + 1, 0))
  }
}

/** Decodes `input[start..end)` into `out` with one rest slot; loops are unswitched by kind. */
function decodeRest(
  slot: Slot,
  input: ReadonlyArray<unknown>,
  out: Array<unknown>,
  start: number,
  end: number,
  options: Options
): boolean {
  if (slot.check === undefined && slot.flags === 0) {
    switch (slot.kind) {
      case K_STRING:
        for (let i = start; i < end; i++) {
          const value = input[i]
          if (typeof value !== "string") return false
          out[i] = value
        }
        return true
      case K_NUMBER:
        for (let i = start; i < end; i++) {
          const value = input[i]
          if (typeof value !== "number") return false
          out[i] = value
        }
        return true
      case K_BOOLEAN:
        for (let i = start; i < end; i++) {
          const value = input[i]
          if (typeof value !== "boolean") return false
          out[i] = value
        }
        return true
      case K_FN: {
        const fn = slot.fn!
        for (let i = start; i < end; i++) {
          const output = fn(input[i], options)
          if (output === FAIL) return false
          out[i] = output
        }
        return true
      }
    }
  }
  for (let i = start; i < end; i++) {
    // An optional rest element equal to `missing` would leave a hole.
    const output = decodeSlot(slot, input[i], options)
    if (output === FAIL) return false
    out[i] = output
  }
  return true
}

function isRest(
  slot: Slot,
  input: ReadonlyArray<unknown>,
  start: number,
  end: number,
  options: Options
): boolean {
  if (slot.check === undefined && slot.flags === 0) {
    switch (slot.kind) {
      case K_STRING:
        for (let i = start; i < end; i++) {
          if (typeof input[i] !== "string") return false
        }
        return true
      case K_NUMBER:
        for (let i = start; i < end; i++) {
          if (typeof input[i] !== "number") return false
        }
        return true
      case K_BOOLEAN:
        for (let i = start; i < end; i++) {
          if (typeof input[i] !== "boolean") return false
        }
        return true
      case K_FN: {
        const fn = slot.fn as IsKernel
        for (let i = start; i < end; i++) {
          if (!fn(input[i], options)) return false
        }
        return true
      }
    }
  }
  const optional = (slot.flags & OPTIONAL) !== 0
  for (let i = start; i < end; i++) {
    const value = input[i]
    if ((value !== MISSING || !optional) && !isSlot(slot, value, options)) return false
  }
  return true
}

function arraysDecode(ast: SchemaAST.Arrays, kernels: Kernels, mode: DecodeMode): DecodeKernel {
  const { elementLength, hasRest, maxLength, minLength, tailLength } = getArraysLayout(ast)
  let links: ArraysLinks | undefined
  const link = (element: AST, name: PropertyKey, flags: number) => linkDecode(element, kernels, mode, name, flags)
  return (input, options) => {
    if (!Array.isArray(input)) return FAIL
    const len = input.length
    if (len < minLength || len > maxLength) return FAIL
    const l = links ?? (links = linkArrays(ast, link))
    const out = new Array(len)
    const elements = l.elements
    const end = len < elementLength ? len : elementLength
    for (let i = 0; i < end; i++) {
      // An optional element equal to `missing` would leave a hole: let the
      // interpreter build that output.
      const output = decodeSlot(elements[i], input[i], options)
      if (output === FAIL) return FAIL
      out[i] = output
    }
    if (hasRest) {
      const restEnd = len - tailLength
      if (elementLength < restEnd && !decodeRest(l.rest!, input, out, elementLength, restEnd, options)) return FAIL
      const tail = l.tail
      for (let i = 0; i < tailLength; i++) {
        const index = restEnd + i
        const output = decodeSlot(tail[i], input[index], options)
        if (output === FAIL) return FAIL
        out[index] = output
      }
    }
    return out
  }
}

function arraysIs(ast: SchemaAST.Arrays, kernels: Kernels): IsKernel {
  const { elementLength, hasRest, maxLength, minLength, tailLength } = getArraysLayout(ast)
  let links: ArraysLinks | undefined
  const link = (element: AST, name: PropertyKey, flags: number) => linkIs(element, kernels, name, flags)
  return (input, options) => {
    if (!Array.isArray(input)) return false
    const len = input.length
    if (len < minLength || len > maxLength) return false
    const l = links ?? (links = linkArrays(ast, link))
    const elements = l.elements
    const end = len < elementLength ? len : elementLength
    for (let i = 0; i < end; i++) {
      const slot = elements[i]
      const value = input[i]
      if ((value !== MISSING || (slot.flags & OPTIONAL) === 0) && !isSlot(slot, value, options)) return false
    }
    if (hasRest) {
      const restEnd = len - tailLength
      if (elementLength < restEnd && !isRest(l.rest!, input, elementLength, restEnd, options)) return false
      const tail = l.tail
      for (let i = 0; i < tailLength; i++) {
        if (!isSlot(tail[i], input[restEnd + i], options)) return false
      }
    }
    return true
  }
}

// -----------------------------------------------------------------------------
// Unions
// -----------------------------------------------------------------------------

function getConstantValues(ast: AST): ReadonlyArray<unknown> | undefined {
  if (ast.checks !== undefined || ast.encoding !== undefined) return undefined
  switch (ast._tag) {
    case "Null":
      return [null]
    case "Undefined":
      return [undefined]
    case "Literal":
      return [ast.literal]
    case "UniqueSymbol":
      return ast.symbol === MISSING ? [] : [ast.symbol]
    case "Enum":
      return [...new Set<unknown>(ast.enums.map((entry) => entry[1]))]
    default:
      return undefined
  }
}

const maxUnionDepth = 64

/** Conservative: whether `ast` might accept the present `value`. */
function mayAccept(ast: AST, value: null | undefined, depth = 0): boolean {
  if (ast.encoding !== undefined || depth > maxUnionDepth) return true
  switch (ast._tag) {
    case "Null":
      return value === null
    case "Undefined":
      return value === undefined
    case "Union":
      return ast.types.some((type) => mayAccept(type, value, depth + 1))
    case "String":
    case "Number":
    case "Boolean":
    case "BigInt":
    case "Symbol":
    case "Never":
    case "ObjectKeyword":
    case "Literal":
    case "UniqueSymbol":
    case "Enum":
    case "TemplateLiteral":
    case "Arrays":
    case "Objects":
      return false
    default:
      return true
  }
}

/** Whether a decoded value is always the input itself. */
function hasIdentityOutput(ast: AST, depth = 0): boolean {
  if (ast.encoding !== undefined) return false
  switch (ast._tag) {
    case "Void":
    case "Arrays":
    case "Declaration":
    case "Suspend":
      return false
    case "Objects":
      return ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0
    case "Union":
      return depth <= maxUnionDepth && ast.types.every((type) => hasIdentityOutput(type, depth + 1))
    default:
      return true
  }
}

type UnionPlan =
  | { readonly _tag: "Constants"; readonly values: ReadonlyArray<ReadonlyArray<unknown>> }
  | { readonly _tag: "Nullable"; readonly constant: null | undefined; readonly other: AST }
  | { readonly _tag: "Members" }

const membersPlan: UnionPlan = { _tag: "Members" }

/**
 * Members whose registry entry has installed operations go through the
 * general path, which links each member on first use like the interpreter.
 */
function getUnionPlan(ast: SchemaAST.Union, kernels: Kernels): UnionPlan {
  const types = ast.types
  if (types.length === 0) return membersPlan
  const values = types.map(getConstantValues)
  const constants = values.filter((v): v is ReadonlyArray<unknown> => v !== undefined)
  if (constants.length === types.length) {
    return types.some((type) => mustDelegate(kernels.resolve(type), kernels))
      ? membersPlan
      : { _tag: "Constants", values: constants }
  }
  if (types.length === 2) {
    for (let i = 0; i < 2; i++) {
      const own = values[i]
      const other = types[1 - i]
      if (
        own !== undefined && own.length === 1 && (own[0] === null || own[0] === undefined) &&
        !mayAccept(other, own[0]) && !mustDelegate(kernels.resolve(types[i]), kernels)
      ) {
        return { _tag: "Nullable", constant: own[0] as null | undefined, other }
      }
    }
  }
  return membersPlan
}

function constantsLookup(
  values: ReadonlyArray<ReadonlyArray<unknown>>,
  oneOf: boolean
): (input: unknown) => boolean {
  if (!oneOf) {
    const set = new Set<unknown>()
    for (const members of values) for (const value of members) set.add(value)
    return (input) => set.has(input)
  }
  const counts = new Map<unknown, number>()
  for (const members of values) {
    for (const value of members) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return (input) => counts.get(input) === 1
}

function unionDecode(ast: SchemaAST.Union, kernels: Kernels, mode: DecodeMode): DecodeKernel {
  const oneOf = ast.options?.mode === "oneOf"
  const plan = getUnionPlan(ast, kernels)
  switch (plan._tag) {
    case "Constants": {
      const lookup = constantsLookup(plan.values, oneOf)
      return (input) => lookup(input) ? input : FAIL
    }
    case "Nullable": {
      // The other member rejects the constant, so `oneOf` and `anyOf` agree.
      const constant = plan.constant
      const other = plan.other
      let slot: Slot | undefined
      return (input, options) =>
        input === constant ? input : decodeSlot(slot ?? (slot = linkDecode(other, kernels, mode)), input, options)
    }
  }
  const types = ast.types
  const members: Array<Slot | undefined> = new Array(types.length)
  let index: SchemaAST.CandidateIndex | undefined
  if (!oneOf) {
    return (input, options) => {
      if (input === MISSING) return FAIL
      const candidates = (index ?? (index = SchemaAST.getCandidateIndex(types)))(input, false)
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        const output = decodeSlot(members[c] ?? (members[c] = linkDecode(types[c], kernels, mode)), input, options)
        if (output !== FAIL) return output
      }
      return FAIL
    }
  }
  return (input, options) => {
    if (input === MISSING) return FAIL
    const candidates = (index ?? (index = SchemaAST.getCandidateIndex(types)))(input, false)
    let out: unknown = FAIL
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      const output = decodeSlot(members[c] ?? (members[c] = linkDecode(types[c], kernels, mode)), input, options)
      if (output !== FAIL) {
        if (out !== FAIL) return FAIL
        out = output
      }
    }
    return out
  }
}

function unionIs(ast: SchemaAST.Union, kernels: Kernels): IsKernel {
  const oneOf = ast.options?.mode === "oneOf"
  const plan = getUnionPlan(ast, kernels)
  switch (plan._tag) {
    case "Constants":
      return constantsLookup(plan.values, oneOf)
    case "Nullable": {
      const constant = plan.constant
      const other = plan.other
      let slot: Slot | undefined
      return (input, options) => input === constant || isSlot(slot ?? (slot = linkIs(other, kernels)), input, options)
    }
  }
  const types = ast.types
  const members: Array<Slot | undefined> = new Array(types.length)
  let index: SchemaAST.CandidateIndex | undefined
  if (!oneOf) {
    return (input, options) => {
      if (input === MISSING) return false
      const candidates = (index ?? (index = SchemaAST.getCandidateIndex(types)))(input, false)
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        if (isSlot(members[c] ?? (members[c] = linkIs(types[c], kernels)), input, options)) return true
      }
      return false
    }
  }
  return (input, options) => {
    if (input === MISSING) return false
    const candidates = (index ?? (index = SchemaAST.getCandidateIndex(types)))(input, false)
    let found = false
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      if (isSlot(members[c] ?? (members[c] = linkIs(types[c], kernels)), input, options)) {
        if (found) return false
        found = true
      }
    }
    return found
  }
}

// -----------------------------------------------------------------------------
// Assembly
// -----------------------------------------------------------------------------

/** `encodingChecks` run on the input and `checks` on the output, after a success. */
function withDecodeChecks(ast: AST, base: DecodeKernel): DecodeKernel {
  const encodingChecks = compileChecks(ast, getEncodingChecks(ast))
  const checks = compileChecks(ast, ast.checks)
  if (encodingChecks === undefined && checks === undefined) return base
  return (input, options) => {
    const output = base(input, options)
    if (output === FAIL || options.disableChecks) return output
    if (encodingChecks !== undefined && !encodingChecks(input, options)) return FAIL
    if (checks !== undefined && !checks(output, options)) return FAIL
    return output
  }
}

/** For guards whose `checks` may run on the input: see {@link buildIs}. */
function withIsChecks(ast: AST, base: IsKernel): IsKernel {
  const checks = compileIdentityChecks(ast)
  if (checks === undefined) return base
  return (input, options) => base(input, options) && (!!options.disableChecks || checks(input, options))
}

function buildDecode(ast: AST, kernels: Kernels, mode: DecodeMode): DecodeKernel {
  switch (ast._tag) {
    case "Objects":
      if (ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0) break
      return withDecodeChecks(
        ast,
        ast.indexSignatures.length === 0 ? structDecode(ast, kernels, mode) : recordDecode(ast, kernels, mode)
      )
    case "Arrays":
      return withDecodeChecks(ast, arraysDecode(ast, kernels, mode))
    case "Union":
      return withDecodeChecks(ast, unionDecode(ast, kernels, mode))
  }
  const slot = makeLeafSlot(ast, "", 0)
  return (input, options) => decodeSlot(slot, input, options)
}

/**
 * A guard runs a node's `checks` on the input only when they would observe the
 * same value as on the decoded output. Otherwise it decodes that node, so a
 * struct check sees the object without excess properties.
 */
function buildIs(ast: AST, kernels: Kernels): IsKernel {
  switch (ast._tag) {
    case "Objects":
      if (ast.propertySignatures.length === 0 && ast.indexSignatures.length === 0) break
      if (ast.checks !== undefined) return decodingIs(ast, kernels)
      return withIsChecks(ast, ast.indexSignatures.length === 0 ? structIs(ast, kernels) : recordIs(ast, kernels))
    case "Arrays":
      if (ast.checks !== undefined && !hasOnlyLengthChecks(ast.checks)) return decodingIs(ast, kernels)
      return withIsChecks(ast, arraysIs(ast, kernels))
    case "Union":
      if (ast.checks !== undefined && !hasIdentityOutput(ast)) return decodingIs(ast, kernels)
      return withIsChecks(ast, unionIs(ast, kernels))
  }
  const slot = makeLeafSlot(ast, "", 0)
  return (input, options) => isSlot(slot, input, options)
}

function decodingIs(ast: AST, kernels: Kernels): IsKernel {
  const decode = getDecodeKernel(ast, kernels, DELEGATING)
  return (input, options) => decode(input, options) !== FAIL
}

/**
 * Compiles a type guard for `ast`, or returns `undefined` when the root is not
 * native. Non-native children are delegated, and children resolve through
 * `resolve` when their parent first runs.
 *
 * @internal
 */
export function compileIs(ast: AST, resolve: Resolve): Is | undefined {
  const kernels = getKernels(resolve)
  if (isPlainSuspend(ast)) {
    let target: Slot | undefined
    return (input, options) => isSlot(target ??= linkIs(ast.thunk(), kernels), input, options)
  }
  if (!isNative(ast)) return undefined
  return getIsKernel(ast, kernels)
}

/**
 * Compiles a decoder for `ast` that returns `invalid` on failure, or returns
 * `undefined` when the AST is outside the strict scope (see
 * {@link isStrictlySupported}). The caller handles the `missing` root input.
 * Children resolve through `resolve` when their parent first runs.
 *
 * @internal
 */
export function compileDecode(ast: AST, resolve: Resolve): Decode | undefined {
  if (!isStrictlySupported(ast)) return undefined
  const kernels = getKernels(resolve)
  let kernel: DecodeKernel
  if (isPlainSuspend(ast)) {
    let target: Slot | undefined
    kernel = (input, options) => decodeSlot(target ??= linkDecode(ast.thunk(), kernels, STRICT), input, options)
  } else {
    kernel = getDecodeKernel(ast, kernels, STRICT)
  }
  return (input, options) => {
    const output = kernel(input, options)
    return output === FAIL ? invalid : output
  }
}

// -----------------------------------------------------------------------------
// Single-pass parsers
// -----------------------------------------------------------------------------

/**
 * A rejected single-pass parse: the failure the interpreter returns for the
 * same input.
 *
 * @internal
 */
export class SyncFailure {
  readonly exit: Failure
  constructor(exit: Failure) {
    this.exit = exit
  }
}

/**
 * A single-pass parser: the interpreter's output, or a {@link SyncFailure}.
 * Callers pass a present input and route `concurrency` to the interpreter.
 *
 * @internal
 */
export type SyncParse = (input: unknown, options: Options) => unknown

// The output of a delegated child that returned `sameExit` for an absent
// value: a struct then skips the property, an array keeps the read element.
const SAME_MISSING: unique symbol = Symbol("effect/schema/closureKernel/sameMissing")

const fail = (issue: SchemaIssue.Issue): SyncFailure => new SyncFailure(Exit.fail(issue) as Failure)

const die = (error: unknown): SyncFailure => new SyncFailure(Exit.die(error) as Failure)

/** Runs a delegated child: its parser, settled synchronously. */
function delegatedParse(entry: Entry): ParseKernel {
  let parser: Parser | undefined
  return (input, options) => {
    const exit = settleDelegated(parser ??= entry.parser, input, options)
    if (exit._tag === "Failure") return new SyncFailure(exit)
    if (InternalParser.isSameExit(exit)) return input === MISSING ? SAME_MISSING : input
    return (exit as InternalParser.Success<unknown>)[InternalParser.args]
  }
}

interface ParseLink {
  readonly entry: Entry
  readonly slot: Slot
}

/**
 * Links a child of a single-pass parser. The link of a node only depends on
 * its entry, so one link serves every parent while the entry stays the same:
 * schemas often reuse a node, such as a checked string, for many properties.
 */
function linkParse(ast: AST, kernels: Kernels, name: PropertyKey = "", flags = 0): Slot {
  const entry = kernels.resolve(ast)
  let link = kernels.parseLinks.get(ast)
  if (link === undefined || link.entry !== entry) {
    link = { entry, slot: linkParseNode(ast, entry, kernels) }
    kernels.parseLinks.set(ast, link)
  }
  const slot = link.slot
  return name === "" && flags === 0
    ? slot
    : new Slot(slot.kind, slot.constant, slot.check, ast, slot.fn, name, slot.flags | flags, slot.entry)
}

/**
 * Whether a native leaf is parsed inline. A template literal may run checks
 * while matching, a void output differs from its input, and other filters run
 * exactly once: the interpreter's parsers of those leaves run every time.
 */
function isInlineLeaf(ast: AST, kind: number): boolean {
  return kind !== K_TEMPLATE && kind !== K_VOID && hasInlineChecks(ast.checks) &&
    hasInlineChecks(getEncodingChecks(ast))
}

/**
 * Whether a native node with children gets a single-pass kernel. A union whose
 * members all run the interpreter's parser gains nothing from one: the
 * interpreter's union is as direct.
 */
function hasParseKernel(ast: AST): boolean {
  if (ast._tag !== "Union" || ast.types.length === 0) return true
  const types = ast.types
  for (let i = 0; i < types.length; i++) {
    const type = types[i]
    if (isPlainSuspend(type)) return true
    if (!isNative(type)) continue
    const kind = getLeafKind(type)
    if (kind === K_FN || isInlineLeaf(type, kind)) return true
  }
  return false
}

function linkParseNode(ast: AST, entry: Entry, kernels: Kernels): Slot {
  if (!mustDelegate(entry, kernels)) {
    if (isPlainSuspend(ast)) return makeFnSlot(ast, suspendParse(ast, kernels), "", DELEGATE)
    if (isNative(ast)) {
      const kind = getLeafKind(ast)
      if (kind === K_FN) {
        if (hasParseKernel(ast)) return makeFnSlot(ast, buildParse(ast, kernels), "", 0)
      } else if (isInlineLeaf(ast, kind)) {
        return new Slot(
          kind,
          getLeafConstant(ast),
          compileIdentityChecks(ast),
          ast,
          delegatedParse(entry),
          "",
          0,
          undefined
        )
      }
    }
  }
  return new Slot(K_FN, undefined, undefined, ast, delegatedParse(entry), "", DELEGATE, entry)
}

/** Links the target of a Suspend when it first runs, like its interpreter parser. */
function suspendParse(ast: SchemaAST.Suspend, kernels: Kernels): ParseKernel {
  let target: Slot | undefined
  return (input, options) => {
    const slot = target ??= linkParse(ast.thunk(), kernels)
    return input === MISSING && (slot.flags & DELEGATE) === 0 ? MISSING : parseSlot(slot, input, options)
  }
}

/**
 * The output of a child for a present value, or a {@link SyncFailure}. A leaf
 * accepts or rejects inline; only a rejected value reaches the interpreter's
 * parser, which reports the issue. Callers handle an absent value.
 */
function parseSlot(slot: Slot, value: unknown, options: Options): unknown {
  switch (slot.kind) {
    case K_FN:
      return slot.fn!(value, options)
    case K_STRING:
      if (typeof value !== "string") return slot.fn!(value, options)
      break
    case K_NUMBER:
      if (typeof value !== "number") return slot.fn!(value, options)
      break
    case K_BOOLEAN:
      if (typeof value !== "boolean") return slot.fn!(value, options)
      break
    case K_BIGINT:
      if (typeof value !== "bigint") return slot.fn!(value, options)
      break
    case K_SYMBOL:
      if (typeof value !== "symbol" || value === MISSING) return slot.fn!(value, options)
      break
    case K_NULL:
      if (value !== null) return slot.fn!(value, options)
      break
    case K_UNDEFINED:
      if (value !== undefined) return slot.fn!(value, options)
      break
    case K_NEVER:
      return slot.fn!(value, options)
    case K_ANY:
      if (value === MISSING) return slot.fn!(value, options)
      break
    case K_OBJECT:
      if (value === null || (typeof value !== "object" && typeof value !== "function")) {
        return slot.fn!(value, options)
      }
      break
    case K_LITERAL:
      if (value !== slot.constant) return slot.fn!(value, options)
      break
    case K_ENUM:
      if (!(slot.constant as Set<unknown>).has(value)) return slot.fn!(value, options)
      break
    case K_NON_NULLISH:
      if (value === null || value === undefined || value === MISSING) return slot.fn!(value, options)
      break
  }
  const check = slot.check
  if (check !== undefined && !options.disableChecks && !check(value, options)) return slot.fn!(value, options)
  return value
}

/** A value read for `slot`: an absent value of a native child is missing without a call. */
function parseValue(slot: Slot, value: unknown, options: Options): unknown {
  return value === MISSING && (slot.flags & DELEGATE) === 0 ? MISSING : parseSlot(slot, value, options)
}

/**
 * `addIssue`: the failure that ends the parse, or `undefined` once `issue` is
 * collected under `errors: "all"`.
 */
function addIssue(
  ast: AST,
  issue: SchemaIssue.Issue,
  input: unknown,
  options: Options,
  issues: Array<SchemaIssue.Issue>
): SyncFailure | undefined {
  if (options.errors !== "all") return fail(new SchemaIssue.Composite(ast, [issue], input, options))
  issues.push(issue)
  return undefined
}

/** `wrapPropertyKeyIssue`: a child failure at `key`, see {@link addIssue}. */
function addFailure(
  ast: AST,
  key: PropertyKey,
  failure: SyncFailure,
  input: unknown,
  options: Options,
  issues: Array<SchemaIssue.Issue>
): SyncFailure | undefined {
  const cause = failure.exit.cause
  if (cause.reasons.length === 0) return failure
  const issue = getSchemaIssue(cause)
  if (issue === undefined) {
    return new SyncFailure(
      Exit.failCause(
        Cause.map(
          cause,
          (issue) => new SchemaIssue.Composite(ast, [new SchemaIssue.Pointer([key], issue)], input, options)
        )
      ) as Failure
    )
  }
  return addIssue(ast, new SchemaIssue.Pointer([key], issue), input, options, issues)
}

function addMissingKey(
  ast: AST,
  key: PropertyKey,
  type: AST,
  input: unknown,
  options: Options,
  issues: Array<SchemaIssue.Issue>
): SyncFailure | undefined {
  return addIssue(
    ast,
    new SchemaIssue.Pointer([key], new SchemaIssue.MissingKey(type.context?.annotations)),
    input,
    options,
    issues
  )
}

function readValue(record: Input, name: PropertyKey, flags: number): unknown {
  if ((flags & OWN) !== 0) return Object.hasOwn(record, name) ? record[name] : MISSING
  const value = record[name]
  return value === undefined && !(name in record) ? MISSING : value
}

/** The declared keys of an Objects node, built when the parse first needs them. */
class ObjectsPlan {
  readonly ast: SchemaAST.Objects
  readonly indexes: ReadonlyArray<SchemaAST.IndexSignature>
  private expectedKeys: ReadonlyArray<PropertyKey> | undefined
  private declaredKeys: Set<PropertyKey> | undefined
  constructor(ast: SchemaAST.Objects) {
    this.ast = ast
    this.indexes = ast.indexSignatures
    this.expectedKeys = undefined
    this.declaredKeys = undefined
  }
  get expected(): ReadonlyArray<PropertyKey> {
    return this.expectedKeys ??= getExpectedKeys(this.ast)
  }
  get declared(): Set<PropertyKey> {
    return this.declaredKeys ??= new Set(this.expected)
  }
}

/**
 * The links of an Objects node. A property shares the slot of its type with
 * every other use of that type: its name and flags are kept apart.
 */
interface ObjectsLinks {
  readonly properties: ReadonlyArray<Slot>
  readonly names: ReadonlyArray<PropertyKey>
  /** `OPTIONAL`, `OWN` and `PROTO` of each property. */
  readonly flags: ReadonlyArray<number>
  /** Whether the declared keys can be matched against `for...in` order. */
  readonly enumerable: boolean
  /** `undefined` for the plain `string` parameter, whose keys parse unchanged. */
  readonly keys: ReadonlyArray<Slot | undefined>
  readonly values: ReadonlyArray<Slot>
}

const noSlots: ReadonlyArray<never> = []

function linkObjects(plan: ObjectsPlan, kernels: Kernels): ObjectsLinks {
  const propertySignatures = plan.ast.propertySignatures
  const indexes = plan.indexes
  let enumerable = propertySignatures.length > 0
  const flags = propertySignatures.map((property) => {
    const own = SchemaAST.requiresOwnProperty(property.name)
    if (enumerable && !isEnumerableName(property.name, own)) enumerable = false
    return propertyFlags(property, own)
  })
  const names = propertySignatures.map((property) => property.name)
  const properties = propertySignatures.map((property) => linkParse(property.type, kernels))
  if (indexes.length === 0) return { properties, names, flags, enumerable, keys: noSlots, values: noSlots }
  return {
    properties,
    names,
    flags,
    enumerable,
    keys: indexes.map((index) =>
      index.parameter === SchemaAST.string
        ? undefined
        : linkParse(SchemaAST.parameterFromPropertyKey(index.parameter), kernels)
    ),
    values: indexes.map((index) => linkParse(index.type, kernels))
  }
}

/**
 * The interpreter's general object parse (`parseRecord`, then `parseFrom`):
 * excess properties, the properties from `start`, then the index signatures.
 * It resumes a struct parse after a property failure under `errors: "all"`,
 * with the issues collected so far, after the struct ruled out excess
 * properties.
 */
function parseObjectsFrom(
  plan: ObjectsPlan,
  links: ObjectsLinks,
  record: Input,
  options: Options,
  out: Input,
  start: number,
  issues: Array<SchemaIssue.Issue> | undefined
): unknown {
  const ast = plan.ast
  const indexCount = plan.indexes.length
  let indexKeys: ReadonlyArray<ReadonlyArray<PropertyKey>> | undefined
  if (start === 0 && options.onExcessProperty === "error") {
    let covered = plan.declared
    if (indexCount > 0) {
      indexKeys = plan.indexes.map((index) => SchemaAST.getIndexSignatureKeys(record, index.parameter, options))
      covered = new Set(covered)
      for (const keys of indexKeys) {
        for (const key of keys) covered.add(key)
      }
    }
    // Only enumerable own properties can be excess.
    const inputKeys = ownEnumerableKeys(record)
    for (let i = 0; i < inputKeys.length; i++) {
      const key = inputKeys[i]
      if (!covered.has(key)) {
        const unexpected = new SchemaIssue.UnexpectedKey(ast, record[key], options)
        const failure = addIssue(ast, new SchemaIssue.Pointer([key], unexpected), record, options, issues ??= [])
        if (failure) return failure
      }
    }
  }
  const properties = links.properties
  const names = links.names
  const flags = links.flags
  for (let p = start; p < properties.length; p++) {
    const slot = properties[p]
    const name = names[p]
    const output = parseValue(slot, readValue(record, name, flags[p]), options)
    if (output instanceof SyncFailure) {
      const failure = addFailure(ast, name, output, record, options, issues ??= [])
      if (failure) return failure
      continue
    }
    if (output === SAME_MISSING) continue
    if (output !== MISSING) {
      if ((flags[p] & PROTO) !== 0) defineProto(out, output)
      else out[name] = output
      continue
    }
    if ((flags[p] & OPTIONAL) === 0) {
      const failure = addMissingKey(ast, name, slot.ast, record, options, issues ??= [])
      if (failure) return failure
    }
  }
  const hasProperties = properties.length > 0
  for (let i = 0; i < indexCount; i++) {
    const keySlot = links.keys[i]
    const valueSlot = links.values[i]
    const keys = indexKeys?.[i] ?? (keySlot === undefined
      ? Object.keys(record)
      : SchemaAST.getIndexSignatureKeys(record, plan.indexes[i].parameter, options))
    for (let j = 0; j < keys.length; j++) {
      const key = keys[j]
      let k2: unknown = key
      if (keySlot !== undefined) {
        const output = parseValue(keySlot, key, options)
        if (output instanceof SyncFailure) {
          const failure = addFailure(ast, key, output, record, options, issues ??= [])
          if (failure) return failure
          continue
        }
        if (output !== SAME_MISSING) k2 = output
      }
      const inputValue = record[key]
      const output = parseValue(valueSlot, inputValue, options)
      if (output instanceof SyncFailure) {
        const failure = addFailure(ast, key, output, record, options, issues ??= [])
        if (failure) return failure
        continue
      }
      const value = output === SAME_MISSING ? inputValue : output
      if (k2 !== MISSING && value !== MISSING) {
        if (
          hasProperties &&
          (plan.declared.has(key) || plan.declared.has(typeof k2 === "number" ? String(k2) : k2 as PropertyKey))
        ) continue
        assignProperty(out, k2 as PropertyKey, value)
      }
    }
  }
  if (issues !== undefined) return fail(new SchemaIssue.Composite(ast, issues as [SchemaIssue.Issue], record, options))
  return out
}

/**
 * A struct: the interpreter's fast path, reading each property once, first
 * through `for...in`. A failure ends the parse, or under `errors: "all"`
 * resumes the general parse at the next property. `onExcessProperty: "error"`
 * only takes the general path when an excess property exists.
 */
function structParse(ast: SchemaAST.Objects, kernels: Kernels): ParseKernel {
  const plan = new ObjectsPlan(ast)
  const n = ast.propertySignatures.length
  const hasExcess = makeStructExcess(plan)
  let links: ObjectsLinks | undefined

  // The result of property `i` other than an output to assign: the failure
  // that ends the parse, or the general parse from `i + 1`.
  const settle = (
    s: ObjectsLinks,
    record: Input,
    options: Options,
    out: Input,
    i: number,
    output: unknown
  ): unknown => {
    const name = s.names[i]
    const issues: Array<SchemaIssue.Issue> = []
    if (output instanceof SyncFailure) {
      const failure = addFailure(ast, name, output, record, options, issues)
      if (failure) return failure
    } else if (output === MISSING && (s.flags[i] & OPTIONAL) === 0) {
      const failure = addMissingKey(ast, name, s.properties[i].ast, record, options, issues)
      if (failure) return failure
    }
    return parseObjectsFrom(plan, s, record, options, out, i + 1, issues.length === 0 ? undefined : issues)
  }

  return (input, options) => {
    if (input === MISSING) return MISSING
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return fail(new SchemaIssue.InvalidType(ast, input, options))
    }
    const record = input as Input
    try {
      const s = links ?? (links = linkObjects(plan, kernels))
      if (options.onExcessProperty === "error" && hasExcess(record)) {
        return parseObjectsFrom(plan, s, record, options, {}, 0, undefined)
      }
      const slots = s.properties
      const names = s.names
      const flags = s.flags
      const out: Input = {}
      let i = 0
      if (s.enumerable) {
        let reading = false
        try {
          for (const key in record) {
            if (key !== names[i]) break
            reading = true
            const output = parseValue(slots[i], record[key], options)
            if (output instanceof SyncFailure || output === MISSING || output === SAME_MISSING) {
              if (output !== SAME_MISSING && (output !== MISSING || (flags[i] & OPTIONAL) === 0)) {
                return settle(s, record, options, out, i, output)
              }
            } else {
              out[key] = output
            }
            reading = false
            if (++i === n) break
          }
        } catch (error) {
          // Only enumeration failures (e.g. a Proxy `ownKeys` trap) resume with
          // keyed reads, which never enumerate.
          if (reading) throw error
        }
      }
      for (; i < n; i++) {
        const name = names[i]
        const f = flags[i]
        const output = parseValue(slots[i], readValue(record, name, f), options)
        if (output instanceof SyncFailure || output === MISSING || output === SAME_MISSING) {
          if (output !== SAME_MISSING && (output !== MISSING || (f & OPTIONAL) === 0)) {
            return settle(s, record, options, out, i, output)
          }
          continue
        }
        if ((f & PROTO) !== 0) defineProto(out, output)
        else out[name] = output
      }
      return out
    } catch (error) {
      return die(error)
    }
  }
}

/** Objects with index signatures: the interpreter's general parse. */
function recordParse(ast: SchemaAST.Objects, kernels: Kernels): ParseKernel {
  const plan = new ObjectsPlan(ast)
  let links: ObjectsLinks | undefined
  return (input, options) => {
    if (input === MISSING) return MISSING
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return fail(new SchemaIssue.InvalidType(ast, input, options))
    }
    try {
      const s = links ?? (links = linkObjects(plan, kernels))
      return parseObjectsFrom(plan, s, input as Input, options, {}, 0, undefined)
    } catch (error) {
      return die(error)
    }
  }
}

/**
 * The result of element `i` other than an output to assign (`stepArray`), then
 * the remaining elements of `Array(item)` under `errors: "all"`.
 */
function parseItemsFrom(
  ast: SchemaAST.Arrays,
  slot: Slot,
  input: ReadonlyArray<unknown>,
  len: number,
  options: Options,
  out: Array<unknown>,
  i: number,
  item: unknown,
  output: unknown
): unknown {
  const issues: Array<SchemaIssue.Issue> = []
  for (;;) {
    if (output instanceof SyncFailure) {
      const failure = addFailure(ast, i, output, input, options, issues)
      if (failure) return failure
    } else {
      const value = output === SAME_MISSING ? item : output
      if (value !== MISSING) out[i] = value
      else if ((slot.flags & OPTIONAL) === 0) {
        const failure = addMissingKey(ast, i, slot.ast, input, options, issues)
        if (failure) return failure
      }
    }
    if (++i >= len) break
    item = input[i]
    output = parseValue(slot, item, options)
  }
  return issues.length === 0
    ? out
    : fail(new SchemaIssue.Composite(ast, issues as [SchemaIssue.Issue], input, options))
}

/** `Array(item)`: reads the length once and each item once. */
function parseItems(
  ast: SchemaAST.Arrays,
  slot: Slot,
  input: ReadonlyArray<unknown>,
  options: Options
): unknown {
  const len = input.length
  const out: Array<unknown> = []
  if (slot.check === undefined && slot.flags === 0) {
    switch (slot.kind) {
      case K_STRING:
        for (let i = 0; i < len; i++) {
          const item = input[i]
          if (typeof item === "string") out[i] = item
          else return parseItemsFrom(ast, slot, input, len, options, out, i, item, parseValue(slot, item, options))
        }
        return out
      case K_NUMBER:
        for (let i = 0; i < len; i++) {
          const item = input[i]
          if (typeof item === "number") out[i] = item
          else return parseItemsFrom(ast, slot, input, len, options, out, i, item, parseValue(slot, item, options))
        }
        return out
      case K_FN: {
        // A native kernel maps an absent item to `missing`, a delegate decides.
        const fn = slot.fn!
        for (let i = 0; i < len; i++) {
          const item = input[i]
          const output = fn(item, options)
          if (output instanceof SyncFailure || output === MISSING || output === SAME_MISSING) {
            return parseItemsFrom(ast, slot, input, len, options, out, i, item, output)
          }
          out[i] = output
        }
        return out
      }
    }
  }
  for (let i = 0; i < len; i++) {
    const item = input[i]
    const output = parseValue(slot, item, options)
    if (output instanceof SyncFailure || output === MISSING || output === SAME_MISSING) {
      return parseItemsFrom(ast, slot, input, len, options, out, i, item, output)
    }
    out[i] = output
  }
  return out
}

/**
 * Tuples and arrays with post-rest elements, like the interpreter's
 * `parseElements`: every position up to `end` is read once, including the
 * missing elements of a short input, then excess elements are unexpected.
 */
function parseElements(
  ast: SchemaAST.Arrays,
  links: ArraysLinks,
  elementLength: number,
  tailLength: number,
  input: ReadonlyArray<unknown>,
  options: Options
): unknown {
  const len = input.length
  const hasRest = links.rest !== undefined
  const tailThreshold = Math.max(elementLength, len - tailLength)
  const end = hasRest ? Math.max(len, elementLength + tailLength) : elementLength
  const out: Array<unknown> = []
  let issues: Array<SchemaIssue.Issue> | undefined
  for (let i = 0; i < end; i++) {
    const item = input[i]
    const slot = i < elementLength
      ? links.elements[i]
      : i >= tailThreshold
      ? links.tail[i - tailThreshold]
      : links.rest!
    const output = parseValue(slot, i < len ? item : MISSING, options)
    if (output instanceof SyncFailure) {
      const failure = addFailure(ast, i, output, input, options, issues ??= [])
      if (failure) return failure
      continue
    }
    const value = output === SAME_MISSING ? item : output
    if (value !== MISSING) {
      out[i] = value
      continue
    }
    if ((slot.flags & OPTIONAL) === 0) {
      const failure = addMissingKey(ast, i, slot.ast, input, options, issues ??= [])
      if (failure) return failure
    }
  }
  if (!hasRest && len > elementLength) {
    for (let i = elementLength; i < len; i++) {
      const unexpected = new SchemaIssue.UnexpectedKey(ast, input[i], options)
      const failure = addIssue(ast, new SchemaIssue.Pointer([i], unexpected), input, options, issues ??= [])
      if (failure) return failure
    }
  }
  return issues === undefined
    ? out
    : fail(new SchemaIssue.Composite(ast, issues as [SchemaIssue.Issue], input, options))
}

function arraysParse(ast: SchemaAST.Arrays, kernels: Kernels): ParseKernel {
  const elementLength = ast.elements.length
  const tailLength = Math.max(0, ast.rest.length - 1)
  const isItems = elementLength === 0 && ast.rest.length === 1
  let links: ArraysLinks | undefined
  const link = (element: AST, name: PropertyKey, flags: number) => linkParse(element, kernels, name, flags)
  return (input, options) => {
    if (input === MISSING) return MISSING
    try {
      if (!Array.isArray(input)) return fail(new SchemaIssue.InvalidType(ast, input, options))
      const l = links ?? (links = linkArrays(ast, link))
      return isItems
        ? parseItems(ast, l.rest!, input, options)
        : parseElements(ast, l, elementLength, tailLength, input, options)
    } catch (error) {
      return die(error)
    }
  }
}

/**
 * For a union of literals without checks or encodings, the member each value
 * selects: the candidate index of such a union selects exactly the members
 * equal to the input. A value of several members is left out under `oneOf`.
 * `null` for other unions.
 */
function getLiteralMembers(types: ReadonlyArray<AST>, oneOf: boolean): Map<unknown, number> | null {
  const members = new Map<unknown, number>()
  let shared: Array<unknown> | undefined
  for (let i = 0; i < types.length; i++) {
    const type = types[i]
    if (type.checks !== undefined || type.encoding !== undefined) return null
    let value: unknown
    if (type._tag === "Literal") value = type.literal
    else if (type._tag === "UniqueSymbol" && type.symbol !== MISSING) value = type.symbol
    else return null
    if (!members.has(value)) members.set(value, i)
    else if (oneOf) (shared ??= []).push(value)
  }
  if (shared !== undefined) { for (const value of shared) members.delete(value) }
  return members
}

/**
 * The interpreter's union: candidates by index, the first success for
 * `anyOf`, the only success for `oneOf`, every member issue otherwise. Like the
 * interpreter, a union has no exception boundary of its own.
 */
function unionParse(ast: SchemaAST.Union, kernels: Kernels): ParseKernel {
  const types = ast.types
  const oneOf = ast.options?.mode === "oneOf"
  const members: Array<Slot | undefined> = new Array(types.length)
  const parse = unionMembersParse(ast, kernels, members)
  const literals = getLiteralMembers(types, oneOf)
  if (literals === null) return parse
  return (input, options) => {
    if (input !== MISSING) {
      const c = literals.get(input)
      if (c === undefined) {
        // No member is a candidate.
        if (!oneOf) return fail(new SchemaIssue.AnyOf(ast, [], input, options))
      } else if ((members[c] ??= linkParse(types[c], kernels)).kind === K_LITERAL) {
        // The only candidate accepts its literal unchanged, unless it delegates.
        return input
      }
    }
    return parse(input, options)
  }
}

/** The union's members tried by candidate index, linking each on first use into `members`. */
function unionMembersParse(
  ast: SchemaAST.Union,
  kernels: Kernels,
  members: Array<Slot | undefined>
): ParseKernel {
  const types = ast.types
  const oneOf = ast.options?.mode === "oneOf"
  let index: SchemaAST.CandidateIndex | undefined
  return (input, options) => {
    if (input === MISSING) return MISSING
    const candidates = (index ??= SchemaAST.getCandidateIndex(types))(input, false)
    if (candidates.length === 0) return fail(new SchemaIssue.AnyOf(ast, [], input, options))
    if (candidates.length === 1) {
      const c = candidates[0]
      const output = parseSlot(members[c] ??= linkParse(types[c], kernels), input, options)
      if (!(output instanceof SyncFailure)) return output
      const issue = getSchemaIssue(output.exit.cause)
      return issue === undefined
        ? new SyncFailure(Exit.failCause(output.exit.cause) as Failure)
        : fail(new SchemaIssue.AnyOf(ast, [issue], input, options))
    }
    let out: unknown
    let found = false
    let successes: Array<AST> | undefined
    let issues: Array<SchemaIssue.Issue> | undefined
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      const slot = members[c] ??= linkParse(types[c], kernels)
      const entry = slot.entry
      let output: unknown
      if (entry !== undefined) {
        // A delegated member: read its exit, as `delegatedParse` does, without
        // wrapping a failure that only contributes its issue.
        const exit = settleDelegated(entry.parser, input, options)
        if (exit._tag === "Failure") {
          const issue = getSchemaIssue(exit.cause)
          if (issue === undefined) return new SyncFailure(exit)
          ;(issues ??= []).push(issue)
          continue
        }
        output = InternalParser.isSameExit(exit)
          ? input
          : (exit as InternalParser.Success<unknown>)[InternalParser.args]
      } else {
        output = parseSlot(slot, input, options)
        if (output instanceof SyncFailure) {
          const issue = getSchemaIssue(output.exit.cause)
          if (issue === undefined) return output
          ;(issues ??= []).push(issue)
          continue
        }
      }
      if (!oneOf) return output
      if (found) {
        successes!.push(types[c])
        return fail(new SchemaIssue.OneOf(ast, successes!, input, options))
      }
      found = true
      out = output
      ;(successes ??= []).push(types[c])
    }
    return found ? out : fail(new SchemaIssue.AnyOf(ast, issues ?? [], input, options))
  }
}

/**
 * The interpreter's checks of a node: `encodingChecks` on the input, then
 * `checks` on the output, after a success. The base runs outside the exception
 * boundary of the checks. Inline forms decide when every filter has one, and
 * `collectIssues` reports a rejection; other filters run once, through
 * `collectIssues`.
 */
function withParseChecks(ast: AST, base: ParseKernel): ParseKernel {
  const encodingChecks = getEncodingChecks(ast)
  const checks = ast.checks
  if (encodingChecks === undefined && checks === undefined) return base
  const encodingRunner = hasInlineChecks(encodingChecks) ? compileChecks(ast, encodingChecks) : undefined
  const runner = hasInlineChecks(checks) ? compileChecks(ast, checks) : undefined
  return (input, options) => {
    const output = base(input, options)
    if (output instanceof SyncFailure || options.disableChecks) return output
    try {
      if (
        encodingChecks !== undefined && input !== MISSING && output !== MISSING &&
        (encodingRunner === undefined || !encodingRunner(input, options))
      ) {
        const issues = SchemaAST.collectIssues(encodingChecks, input, undefined, ast, options)
        if (issues) return fail(new SchemaIssue.Composite(ast, issues, input, options))
      }
      if (checks !== undefined && output !== MISSING && (runner === undefined || !runner(output, options))) {
        const issues = SchemaAST.collectIssues(checks, output, undefined, ast, options)
        if (issues) return fail(new SchemaIssue.Composite(ast, issues, output, options))
      }
      return output
    } catch (error) {
      return die(error)
    }
  }
}

function buildParse(ast: AST, kernels: Kernels): ParseKernel {
  switch (ast._tag) {
    case "Objects":
      return withParseChecks(
        ast,
        ast.indexSignatures.length === 0 ? structParse(ast, kernels) : recordParse(ast, kernels)
      )
    case "Arrays":
      return withParseChecks(ast, arraysParse(ast, kernels))
    case "Union":
      return withParseChecks(ast, unionParse(ast, kernels))
  }
  // Only Objects with properties, Arrays and Unions are linked here.
  throw new Error(`Unexpected single-pass node ${ast._tag}`)
}

/**
 * Compiles a single-pass parser for `ast`, or returns `undefined` when the
 * root is neither a native Objects, Arrays or Union node nor a plain Suspend:
 * the interpreter's parser is then as direct. Non-native children are
 * delegated, and children resolve through `resolve` when their parent first
 * runs. A missing root output is rejected like the adapters do.
 *
 * @internal
 */
export function compileParse(ast: AST, resolve: Resolve): SyncParse | undefined {
  const kernels = getKernels(resolve)
  let kernel: ParseKernel
  if (isPlainSuspend(ast)) kernel = suspendParse(ast, kernels)
  else if (isNative(ast) && getLeafKind(ast) === K_FN && hasParseKernel(ast)) {
    // The kernel the node's link holds, so that a recursive schema runs one
    // kernel for its root and the targets of its Suspend nodes. A node whose
    // entry has installed operations is outside the kernels' scope.
    const slot = linkParse(ast, kernels)
    if ((slot.flags & DELEGATE) !== 0) return undefined
    kernel = slot.fn!
  } else return undefined
  return (input, options) => {
    const output = kernel(input, options)
    return output === MISSING ? fail(new SchemaIssue.InvalidValue()) : output
  }
}
