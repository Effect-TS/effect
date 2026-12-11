/**
 * Runtime helpers used by generated schema modules. This module contains no
 * source generator or dynamic function construction. Generated modules must
 * use the same Effect version as their generator.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Effect from "../../Effect.ts"
import type * as Exit from "../../Exit.ts"
import { effectIsExit, resolveConcurrency } from "../../internal/effect.ts"
import * as InternalRecord from "../../internal/record.ts"
import { getCheckInlineSpec } from "../../internal/schema/checkInlineRegistry.ts"
import {
  lazyParser,
  type Resolve,
  resolve,
  setCompiler,
  setCompilerDependency,
  withDecode
} from "../../internal/schema/compilerRegistry.ts"
import * as Interpreter from "../../internal/schema/interpreter.ts"
import * as InternalParser from "../../internal/schema/parser.ts"
import * as Option from "../../Option.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import type { Compiler } from "../../SchemaParser.ts"
import { type Decode, invalid } from "../SchemaCompiler.ts"

type SchemaIssueParser = ReturnType<typeof Interpreter.compile>
type ObjectParserState = Parameters<typeof SchemaAST.stepProperty>[0]
type ParsedProperty = Parameters<typeof SchemaAST.stepProperty>[1]
type ArrayParserState = Parameters<typeof SchemaAST.stepArray>[0]
type GenerateObject = (context: {
  readonly ast: SchemaAST.Objects
  readonly getProperties: () => ReadonlyArray<ParsedProperty>
  readonly fallback: SchemaIssueParser
  readonly resume: (
    state: ObjectParserState,
    index: number,
    pending: Effect.Effect<unknown, SchemaIssue.Issue, any>
  ) => Effect.Effect<unknown, SchemaIssue.Issue, any>
  readonly step: typeof SchemaAST.stepProperty
  readonly getIndexes: () => ReadonlyArray<ParsedIndex>
  readonly stepEntry: (
    input: Record<PropertyKey, unknown>,
    options: SchemaAST.ParseOptions,
    key: PropertyKey,
    exit: Exit.Failure<unknown, SchemaIssue.Issue>
  ) => Effect.Effect<unknown, SchemaIssue.Issue, any>
  readonly resumeEntry: (
    input: Record<PropertyKey, unknown>,
    options: SchemaAST.ParseOptions,
    out: Record<PropertyKey, unknown>,
    keys: ReadonlyArray<PropertyKey>,
    index: number,
    key: PropertyKey,
    decodedKey: PropertyKey | typeof InternalParser.missing,
    value: unknown,
    pending: Effect.Effect<unknown, SchemaIssue.Issue, any>,
    run: RunEntries
  ) => Effect.Effect<unknown, SchemaIssue.Issue, any>
}) => SchemaIssueParser
/** The parsers of an index signature, like the interpreter's. */
type ParsedIndex = { readonly key: SchemaIssueParser; readonly value: SchemaIssueParser }
/**
 * Parses the entries of a generated Record from `index`, into `out`. Returns
 * `undefined` after the last entry, or the effect that ends or continues the
 * parse.
 */
type RunEntries = (
  input: Record<PropertyKey, unknown>,
  options: SchemaAST.ParseOptions,
  out: Record<PropertyKey, unknown>,
  keys: ReadonlyArray<PropertyKey>,
  index: number
) => Effect.Effect<unknown, SchemaIssue.Issue, any> | undefined
/**
 * Parses every element of `input` into `output`. Returns `undefined` when
 * every element succeeds, a failure, or an effect that completes the parse
 * after a suspended element. The parse state is created on demand.
 */
type RunArray = (
  input: ReadonlyArray<unknown>,
  options: SchemaAST.ParseOptions,
  output: Array<unknown>
) => Effect.Effect<unknown, SchemaIssue.Issue, any> | undefined
type GenerateArray = (context: {
  readonly getElement: () => SchemaIssueParser
  readonly makeState: (
    input: ReadonlyArray<unknown>,
    options: SchemaAST.ParseOptions,
    output: Array<unknown>
  ) => ArrayParserState
  readonly step: typeof SchemaAST.stepArray
  readonly resume: (
    state: ArrayParserState,
    item: unknown,
    index: number,
    pending: Effect.Effect<unknown, SchemaIssue.Issue, any>,
    end: number
  ) => Effect.Effect<unknown, SchemaIssue.Issue, any>
  readonly finish: (state: ArrayParserState) => Effect.Effect<unknown, SchemaIssue.Issue>
}) => RunArray
const makeObjectBase = (
  ast: SchemaAST.Objects,
  compile: Compiler,
  compileField: Compiler,
  generate: GenerateObject
): SchemaIssueParser => {
  let properties: Array<ParsedProperty> | undefined
  const getProperties = (): Array<ParsedProperty> => {
    if (properties !== undefined) return properties
    const parsers = new Map<SchemaAST.AST, SchemaIssueParser>()
    return properties = ast.propertySignatures.map((property) => {
      let parser = parsers.get(property.type)
      if (parser === undefined) {
        parser = compileField(property.type)
        parsers.set(property.type, parser)
      }
      return {
        parser,
        name: property.name,
        type: property.type,
        ownOnly: SchemaAST.requiresOwnProperty(property.name)
      }
    })
  }
  let fallback: SchemaIssueParser | undefined
  const runFallback: SchemaIssueParser = (input, options) =>
    (fallback ??= ast.getParser(compile, compileField))(input, options)
  const resume = (
    snapshot: ObjectParserState,
    index: number,
    pending: Effect.Effect<unknown, SchemaIssue.Issue, any>
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    const property = properties![index]
    return Effect.flatMap(Effect.exit(pending), (exit): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
      // Each execution gets its own output; `issues` is still undefined here
      // because `errors: "all"` is routed to the fallback before suspending.
      const state: ObjectParserState = { ...snapshot, out: { ...snapshot.out } }
      const terminal = SchemaAST.stepProperty(state, property, exit)
      if (terminal) return terminal
      const done = () => InternalParser.succeed(state.out)
      const effect = SchemaAST.parseProperties(state, properties!.slice(index + 1))
      return effect ? Effect.flatMapEager(effect, done) : done()
    })
  }
  let indexes: Array<ParsedIndex> | undefined
  const getIndexes = (): Array<ParsedIndex> =>
    indexes ??= ast.indexSignatures.map((signature) => ({
      key: compile(SchemaAST.parameterFromPropertyKey(signature.parameter)),
      value: compileField(signature.type)
    }))
  // The failure of the entry under `key`, which ends the parse: generated
  // Records route `errors: "all"` to the fallback.
  const stepEntry = (
    input: Record<PropertyKey, unknown>,
    options: SchemaAST.ParseOptions,
    key: PropertyKey,
    exit: Exit.Failure<unknown, SchemaIssue.Issue>
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    const state: ObjectParserState = { ast, input, out: {}, issues: undefined, options }
    return SchemaAST.stepProperty(state, { name: key } as ParsedProperty, exit) ??
      Effect.fail(new SchemaIssue.Composite(ast, state.issues!, input, options))
  }
  const resumeEntry = (
    input: Record<PropertyKey, unknown>,
    options: SchemaAST.ParseOptions,
    snapshot: Record<PropertyKey, unknown>,
    keys: ReadonlyArray<PropertyKey>,
    index: number,
    key: PropertyKey,
    decodedKey: PropertyKey | typeof InternalParser.missing,
    value: unknown,
    pending: Effect.Effect<unknown, SchemaIssue.Issue, any>,
    run: RunEntries
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> =>
    Effect.flatMap(Effect.exit(pending), (exit): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
      if (exit._tag === "Failure") return stepEntry(input, options, key, exit)
      // Each execution gets its own output.
      const out = { ...snapshot }
      const output = InternalParser.isSameExit(exit)
        ? value
        : (exit as InternalParser.Success<unknown>)[InternalParser.args]
      if (decodedKey !== InternalParser.missing && output !== InternalParser.missing) {
        InternalRecord.assignProperty(out, decodedKey, output)
      }
      const terminal = run(input, options, out, keys, index + 1)
      return terminal === undefined ? InternalParser.succeed(out) : terminal
    })
  return generate({
    ast,
    getProperties,
    fallback: runFallback,
    resume,
    step: SchemaAST.stepProperty,
    getIndexes,
    stepEntry,
    resumeEntry
  })
}

const makeArrayBase = (
  ast: SchemaAST.Arrays,
  compile: Compiler,
  compileField: Compiler,
  generate: GenerateArray
): SchemaIssueParser => {
  let element: { readonly ast: SchemaAST.AST; readonly parser: SchemaIssueParser } | undefined
  const getElement = () => (element ??= {
    ast: ast.rest[0],
    parser: compileField(ast.rest[0])
  })
  let fallback: SchemaIssueParser | undefined
  const runFallback: SchemaIssueParser = (input, options) =>
    (fallback ??= ast.getParser(compile, compileField))(input, options)
  const makeState = (
    input: ReadonlyArray<unknown>,
    options: SchemaAST.ParseOptions,
    output: Array<unknown>
  ): ArrayParserState => ({
    ast,
    getParser: getElement,
    input,
    len: input.length,
    tailThreshold: input.length,
    output,
    issues: undefined,
    options
  })
  const finish = (state: ArrayParserState): Effect.Effect<unknown, SchemaIssue.Issue> =>
    state.issues
      ? Effect.fail(new SchemaIssue.Composite(ast, state.issues, state.input, state.options))
      : InternalParser.succeed(state.output)
  const run = generate({
    getElement: () => getElement().parser,
    makeState,
    step: SchemaAST.stepArray,
    resume: (state, item, index, pending, end) =>
      Effect.flatMap(
        Effect.flatMap(
          Effect.exit(pending),
          (exit) =>
            SchemaAST.stepArray(state, item, exit, index) ??
              SchemaAST.parseArray(state, state.input, index + 1, end) ?? Effect.void
        ),
        () => finish(state)
      ),
    finish
  })
  const specialized = (
    input: unknown,
    options: SchemaAST.ParseOptions
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    if (input === InternalParser.missing) return InternalParser.missingExit
    try {
      if (!Array.isArray(input)) return Effect.fail(new SchemaIssue.InvalidType(ast, input, options))
      const output = new globalThis.Array(input.length)
      const effect = run(input, options, output)
      if (effect === undefined) return InternalParser.succeed(output)
      // Only failures end the parse synchronously.
      if (effectIsExit(effect)) return effect
      // Reparse on later runs to avoid reusing mutable traversal state.
      let first = true
      return Effect.suspend(() => {
        if (!first) return specialized(input, options)
        first = false
        return effect
      })
    } catch (error) {
      return Effect.die(error)
    }
  }
  return (input, options) =>
    options.concurrency !== undefined && resolveConcurrency(options.concurrency) !== 1
      ? runFallback(input, options)
      : specialized(input, options)
}

/**
 * Continues the parse of a generated Array whose elements before `index`
 * succeeded into `output`, after `result` did not, like the interpreter. A
 * later run of a suspended parse parses `input` again with `full`.
 */
const continueArray = (
  ast: SchemaAST.Arrays,
  parser: SchemaIssueParser,
  input: ReadonlyArray<unknown>,
  options: SchemaAST.ParseOptions,
  output: Array<unknown>,
  index: number,
  result: Effect.Effect<unknown, SchemaIssue.Issue, any>,
  full: SchemaIssueParser
): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
  const len = input.length
  const element = { ast: ast.rest[0], parser }
  const state: ArrayParserState = {
    ast,
    getParser: () => element,
    input,
    len,
    tailThreshold: len,
    output,
    issues: undefined,
    options
  }
  const finish = (): Effect.Effect<unknown, SchemaIssue.Issue> =>
    state.issues
      ? Effect.fail(new SchemaIssue.Composite(ast, state.issues, input, options))
      : InternalParser.succeed(output)
  const suspend = (effect: Effect.Effect<unknown, SchemaIssue.Issue, any>) => {
    let first = true
    return Effect.suspend(() => {
      if (!first) return full(input, options)
      first = false
      return Effect.flatMap(effect, finish)
    })
  }
  try {
    if (!effectIsExit(result)) {
      return suspend(Effect.flatMap(
        Effect.exit(result),
        (exit) =>
          SchemaAST.stepArray(state, input[index], exit, index) ??
            SchemaAST.parseArray(state, input, index + 1, len) ?? Effect.void
      ))
    }
    const effect = SchemaAST.stepArray(state, input[index], result, index) ??
      SchemaAST.parseArray(state, input, index + 1, len)
    if (effect === undefined) return finish()
    if (effectIsExit(effect)) return effect._tag === "Failure" ? effect : finish()
    return suspend(effect)
  } catch (error) {
    return Effect.die(error)
  }
}

const decodeWith = (
  ast: SchemaAST.AST,
  resolve: Resolve,
  generate: GenerateObject | undefined,
  detailed: boolean,
  makeDecode: (() => Decode) | undefined,
  generateArray: GenerateArray | undefined,
  onLocal: ((local: SchemaIssueParser) => void) | undefined
): SchemaIssueParser => {
  const child = (ast: SchemaAST.AST) => lazyParser(resolve, ast, detailed ? "decodeEffect" : "parser")
  const localChild = makeDecode === undefined
    ? child
    : (ast: SchemaAST.AST) => lazyParser(resolve, ast, "decodeEffect")
  const base = ast._tag === "Objects" && generate !== undefined ?
    makeObjectBase(ast, localChild, localChild, generate)
    : ast._tag === "Arrays" && generateArray !== undefined
    ? makeArrayBase(ast, localChild, localChild, generateArray)
    : makeDecode !== undefined
    ? ast.getParser(localChild)
    : undefined
  const specialize = makeDecode === undefined && onLocal === undefined
    ? undefined
    : (local: SchemaIssueParser): SchemaIssueParser => {
      let specialized = local
      if (makeDecode !== undefined) {
        try {
          specialized = withDecode(makeDecode(), () => local)
        } catch {
          // Initialization failure selects the local interpreter, without parsing again.
        }
      }
      onLocal?.(specialized)
      return specialized
    }
  return Interpreter.compile(ast, child, undefined, base, specialize)
}

const decode = (
  ast: SchemaAST.AST,
  resolve: Resolve,
  generate?: GenerateObject,
  detailed = false,
  makeDecode?: () => Decode,
  generateArray?: GenerateArray
): SchemaIssueParser => decodeWith(ast, resolve, generate, detailed, makeDecode, generateArray, undefined)

/**
 * Decodes an AST whose only encoding is a Middleware over an AST without
 * encodings, like the interpreter, without its intermediate results: the
 * source is decoded by its fast decoder, and a synchronous `Some` from the
 * Middleware goes straight to the local parser. Any other source result
 * selects the interpreter before the Middleware runs; any other Middleware
 * result continues like the interpreter, so the Middleware runs once.
 */
const decodeMiddleware = (
  ast: SchemaAST.AST & { readonly encoding: SchemaAST.Encoding },
  resolve: Resolve,
  generate?: GenerateObject,
  makeDecode?: () => Decode,
  generateArray?: GenerateArray
): SchemaIssueParser => {
  let local: SchemaIssueParser | undefined
  const full = decodeWith(ast, resolve, generate, false, makeDecode, generateArray, (parser) => {
    local = parser
  })
  if (local === undefined) return full
  const parseLocal = local
  const link = ast.encoding[0]
  const transformation = link.transformation as SchemaAST.Link["transformation"] & { readonly _tag: "Middleware" }
  // Mirrors the interpreter after the transformation of the only link.
  const afterTransformation = (
    result: Effect.Effect<unknown, SchemaIssue.Issue, any>,
    input: unknown,
    options: SchemaAST.ParseOptions
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    if ((result as { readonly _tag?: string })._tag === "Success") {
      const value = (result as InternalParser.Success<unknown>)[InternalParser.args]
      const output = parseLocal(value, options)
      return InternalParser.isSameExit(output) ? result : output
    }
    return Effect.flatMapEager(Interpreter.wrapEncoding(ast, input, options, result), (value) => {
      const output = parseLocal(value, options)
      return InternalParser.isSameExit(output) ? InternalParser.succeed(value) : output
    })
  }
  const transform = (
    result: Effect.Effect<unknown, SchemaIssue.Issue, any>,
    options: SchemaAST.ParseOptions
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    try {
      return Effect.flatMapEager(
        transformation.decode(Effect.mapEager(result, InternalParser.toOption), options),
        InternalParser.fromOptionExit
      )
    } catch (error) {
      return Effect.die(error)
    }
  }
  let source: Decode | null | undefined
  return (input, options) => {
    if (input === InternalParser.missing) return full(input, options)
    const decodeSource = source === undefined ? source = resolve(link.to).decode ?? null : source
    if (decodeSource === null) return full(input, options)
    let value: unknown
    try {
      value = decodeSource(input, options)
    } catch (error) {
      return afterTransformation(transform(Effect.die(error), options), input, options)
    }
    if (value === invalid || value === InternalParser.missing) return full(input, options)
    let result: Effect.Effect<unknown, SchemaIssue.Issue, any>
    try {
      const transformed = transformation.decode(InternalParser.succeed(Option.some(value)), options)
      if (effectIsExit(transformed) && transformed._tag === "Success") {
        const option = (transformed as InternalParser.Success<unknown>)[InternalParser.args]
        if (Option.isOption(option) && option._tag === "Some") {
          const output = parseLocal(option.value, options)
          return InternalParser.isSameExit(output) ? InternalParser.succeed(option.value) : output
        }
      }
      result = Effect.flatMapEager(transformed, InternalParser.fromOptionExit)
    } catch (error) {
      result = Effect.die(error)
    }
    return afterTransformation(result, input, options)
  }
}

const make = (
  ast: SchemaAST.AST,
  resolve: Resolve,
  generate?: GenerateObject,
  generateArray?: GenerateArray
): SchemaIssueParser => {
  const child = (ast: SchemaAST.AST) => lazyParser(resolve, ast, "makeEffect")
  const field = (ast: SchemaAST.AST) => Interpreter.compileField(ast, child)
  const base = generate !== undefined && ast._tag === "Objects" ?
    makeObjectBase(ast, child, field, generate)
    : generateArray !== undefined && ast._tag === "Arrays"
    ? makeArrayBase(ast, child, field, generateArray)
    : undefined
  return Interpreter.compile(ast, child, field, base)
}

const getCheckIssues = (
  ast: SchemaAST.AST,
  value: unknown,
  encoded: boolean,
  options: SchemaAST.ParseOptions
): ReturnType<typeof SchemaAST.collectIssues> => {
  const checks = encoded ? "encodingChecks" in ast ? ast.encodingChecks : undefined : ast.checks
  return !options.disableChecks && checks !== undefined
    ? SchemaAST.collectIssues(checks, value, undefined, ast, options)
    : undefined
}

const check = (
  ast: SchemaAST.AST,
  value: unknown,
  options: SchemaAST.ParseOptions
): Effect.Effect<unknown, SchemaIssue.Issue> => {
  const issues = getCheckIssues(ast, value, false, options)
  return issues === undefined
    ? InternalParser.succeed(value)
    : Effect.fail(new SchemaIssue.Composite(ast, issues, value, options))
}

const getExpectedKeySet = (ast: SchemaAST.Objects): ReadonlySet<PropertyKey> =>
  new Set(ast.propertySignatures.map((p) => typeof p.name === "number" ? String(p.name) : p.name))

/**
 * Reports whether `input` has an own enumerable key that is neither declared
 * (`covered`, precomputed once per schema) nor matched by an index signature.
 */
const hasExcessKeys = (
  covered: ReadonlySet<PropertyKey>,
  input: Record<PropertyKey, unknown>,
  indexKeys?: ReadonlyArray<ReadonlyArray<PropertyKey>>
): boolean => {
  if (indexKeys !== undefined) {
    const all = new Set(covered)
    for (const keys of indexKeys) {
      for (const key of keys) all.add(key)
    }
    covered = all
  }
  const keys = Object.keys(input)
  for (let i = 0; i < keys.length; i++) {
    if (!covered.has(keys[i])) return true
  }
  const symbols = Object.getOwnPropertySymbols(input)
  for (let i = 0; i < symbols.length; i++) {
    const key = symbols[i]
    if (Object.prototype.propertyIsEnumerable.call(input, key) && !covered.has(key)) return true
  }
  return false
}

const hasExcessProperties = (
  ast: SchemaAST.Objects,
  input: Record<PropertyKey, unknown>,
  indexKeys?: ReadonlyArray<ReadonlyArray<PropertyKey>>
): boolean => hasExcessKeys(getExpectedKeySet(ast), input, indexKeys)

const invalidType = (ast: SchemaAST.AST, input: unknown, options: SchemaAST.ParseOptions) =>
  Effect.fail(new SchemaIssue.InvalidType(ast, input, options))

const encodingFailure = (
  ast: SchemaAST.AST,
  input: unknown,
  issue: SchemaIssue.Issue,
  options: SchemaAST.ParseOptions
) => Effect.fail(new SchemaIssue.Encoding(ast, issue, input, options))

const invalidEncoding = (
  ast: SchemaAST.AST & { readonly encoding: SchemaAST.Encoding },
  index: number,
  input: unknown,
  value: unknown,
  options: SchemaAST.ParseOptions
) =>
  index === 0
    ? invalidType(ast, value, options)
    : encodingFailure(ast, input, new SchemaIssue.InvalidType(ast.encoding[index - 1].to, value, options), options)

const invalidEncodingChecks = (
  ast: SchemaAST.AST & { readonly encoding: SchemaAST.Encoding },
  input: unknown,
  issues: readonly [SchemaIssue.Issue, ...Array<SchemaIssue.Issue>],
  options: SchemaAST.ParseOptions
) => {
  const source = ast.encoding[ast.encoding.length - 1].to
  return encodingFailure(ast, input, new SchemaIssue.Composite(source, issues, input, options), options)
}

/**
 * @internal
 */
export const runtime = {
  decode,
  decodeMiddleware,
  continueArray,
  lazyParser,
  make,
  resolve,
  setCompiler,
  setCompilerDependency,
  invalid,
  missing: InternalParser.missing,
  missingExit: InternalParser.missingExit,
  isSameExit: InternalParser.isSameExit,
  args: InternalParser.args,
  succeed: InternalParser.succeed,
  effectIsExit,
  die: Effect.die,
  invalidType,
  invalidEncoding,
  invalidEncodingChecks,
  getCheckIssues,
  check,
  getExpectedKeys: (ast: SchemaAST.Objects) =>
    ast.propertySignatures.map((p) => typeof p.name === "number" ? String(p.name) : p.name),
  getExpectedKeySet,
  hasExcessProperties,
  hasExcessKeys,
  getCheckInlineSpec,
  matchesTemplateLiteral: (ast: SchemaAST.TemplateLiteral, input: unknown, options: SchemaAST.ParseOptions) =>
    typeof input === "string" && ast.matchPart(input, options) !== undefined,
  getCandidateIndex: SchemaAST.getCandidateIndex,
  getIndexSignatureKeys: SchemaAST.getIndexSignatureKeys,
  parameterFromPropertyKey: SchemaAST.parameterFromPropertyKey,
  getConstructorDescriptor: SchemaAST.getConstructorDescriptor,
  defaultParseOptions: SchemaAST.defaultParseOptions
}
