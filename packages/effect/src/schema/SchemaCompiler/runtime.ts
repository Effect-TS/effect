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
import * as InternalSchemaCause from "../../internal/schema/cause.ts"
import {
  hasCustomDecoders,
  lazyParser,
  type Resolve,
  resolve,
  setCompiler,
  setCompilerDependency,
  withDecode
} from "../../internal/schema/compilerRegistry.ts"
import * as Interpreter from "../../internal/schema/interpreter.ts"
import * as InternalParser from "../../internal/schema/parser.ts"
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
}) => SchemaIssueParser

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
      const effect = SchemaAST.parseProperties(state, properties!, index + 1)
      return effect ? Effect.flatMapEager(effect, done) : done()
    })
  }
  return generate({ ast, getProperties, fallback: runFallback, resume, step: SchemaAST.stepProperty })
}

// Only synchronous object completion can write directly into the array. Checks,
// transformations and suspended work must still receive the actual parsed value.
const written = InternalParser.succeed(undefined)
const succeed = (value: unknown, output?: Array<unknown>, index?: number) => {
  if (output === undefined) return InternalParser.succeed(value)
  output[index!] = value
  return written
}

const makeArrayBase = (
  ast: SchemaAST.Arrays,
  compile: Compiler,
  compileField: Compiler
): SchemaIssueParser => {
  let element: { readonly ast: SchemaAST.AST; readonly parser: SchemaIssueParser } | undefined
  const getParser = () => element!
  let fallback: SchemaIssueParser | undefined
  const resume = (
    state: ArrayParserState,
    item: unknown,
    index: number,
    pending: Effect.Effect<unknown, SchemaIssue.Issue, any>
  ): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    // Keep the item across suspension so an accessor is only read once.
    // Only the first execution owns this output and the collected issues.
    let first = true
    return Effect.suspend(() => {
      if (!first) return parse(state.input, state.options)
      first = false
      return Effect.flatMap(
        Effect.exit(pending),
        (exit) => SchemaAST.stepArray(state, item, exit, index) ?? run(state, index + 1)
      )
    })
  }
  const run = (state: ArrayParserState, start: number): Effect.Effect<unknown, SchemaIssue.Issue, any> => {
    const parser = getParser().parser
    for (let i = start; i < state.len; i++) {
      const item = state.input[i]
      const result = parser(item, state.options, state.mode, state.output, i)
      if (result === written) continue
      if (!effectIsExit(result)) return resume(state, item, i, result)
      const terminal = SchemaAST.stepArray(state, item, result, i)
      if (terminal) return terminal
    }
    return state.issues
      ? Effect.fail(new SchemaIssue.Composite(ast, state.issues, state.input, state.options))
      : InternalParser.succeed(state.output)
  }
  const parse: SchemaIssueParser = (input, options, mode) => {
    if (options.concurrency !== undefined && resolveConcurrency(options.concurrency) !== 1) {
      return (fallback ??= ast.getParser(compile, compileField))(input, options)
    }
    if (input === InternalParser.missing) return InternalParser.missingExit
    try {
      if (!Array.isArray(input)) return invalidType(ast, input, options)
      element ??= { ast: ast.rest[0], parser: compileField(ast.rest[0]) }
      const len = input.length
      const state: ArrayParserState = {
        ast,
        getParser,
        input,
        len,
        tailThreshold: len,
        mode,
        // A missing optional element still occupies its slot in a compiled array.
        output: new globalThis.Array(len),
        issues: undefined,
        options
      }
      return run(state, 0)
    } catch (e) {
      return Effect.die(e)
    }
  }
  return parse
}

const makeBase = (
  ast: SchemaAST.AST,
  compile: Compiler,
  field: Compiler,
  generate: GenerateObject | undefined
): SchemaIssueParser | undefined => {
  if (ast._tag === "Objects" && generate !== undefined) return makeObjectBase(ast, compile, field, generate)
  if (ast._tag === "Arrays" && ast.elements.length === 0 && ast.rest.length === 1) {
    return makeArrayBase(ast, compile, field)
  }
}

const decode = (
  ast: SchemaAST.AST,
  resolve: Resolve,
  generate?: GenerateObject,
  detailed = false,
  makeDecode?: () => Decode
): SchemaIssueParser => {
  const child = (ast: SchemaAST.AST) => lazyParser(resolve, ast, detailed ? "decodeEffect" : "parser")
  const localChild = makeDecode === undefined
    ? child
    : (ast: SchemaAST.AST) => lazyParser(resolve, ast, "decodeEffect")
  const base = makeBase(ast, localChild, localChild, generate) ??
    (makeDecode === undefined ? undefined : ast.getParser(localChild))
  const specialize = makeDecode === undefined ? undefined : (local: SchemaIssueParser): SchemaIssueParser => {
    try {
      return withDecode(makeDecode(), () => local)
    } catch {
      // Initialization failure selects the local interpreter, without parsing again.
      return local
    }
  }
  return Interpreter.compile(ast, child, undefined, base, specialize)
}

const make = (
  ast: SchemaAST.AST,
  resolve: Resolve,
  generate?: GenerateObject
): SchemaIssueParser => {
  const child = (ast: SchemaAST.AST) => lazyParser(resolve, ast, "makeEffect")
  const field = (ast: SchemaAST.AST) => Interpreter.compileField(ast, child)
  return Interpreter.compile(ast, child, field, makeBase(ast, child, field, generate))
}

interface Scope {
  readonly parse: SchemaIssueParser
  readonly child?: (ast: SchemaAST.AST) => Scope
  readonly init?: () => void
}

// Capture child parsers on first use, just as the detailed parser would. A later
// registration can still affect a union branch that we have not taken.
/** @internal */
export const singlePass = (
  ast: SchemaAST.AST,
  resolve: Resolve,
  build: (root: Scope, fail: typeof failParse) => SchemaIssueParser
): SchemaIssueParser => {
  const bind = (node: SchemaAST.AST): Scope => {
    const children = new Map<SchemaAST.AST, Scope>()
    const child = (t: SchemaAST.AST, fallback = false) => {
      let cached = children.get(t)
      if (!cached) {
        cached = fallback && hasCustomDecoders || t._tag !== "Objects" && t._tag !== "Arrays" && t._tag !== "Union"
          ? { parse: lazyParser(resolve, t, "parser") } :
          bind(t)
        children.set(t, cached)
      }
      return cached
    }
    const compile: Compiler = (t) => child(t, true).parse
    // Capture the children now. Only fallback and union resolution need a parser.
    let parse: SchemaIssueParser | undefined
    return {
      get parse() {
        return parse ??= node._tag === "Arrays" ? makeArrayBase(node, compile, compile) : node.getParser(compile)
      },
      child,
      init: () => {
        if (node._tag === "Objects") {
          for (const p of node.propertySignatures) child(p.type)
          for (const p of node.indexSignatures) {
            child(SchemaAST.parameterFromPropertyKey(p.parameter))
            child(p.type)
          }
        } else if (node._tag === "Arrays") child(node.rest[0])
      }
    }
  }
  const root = bind(ast)
  const fast = build(root, failParse)
  return (input, options, mode, output, index) =>
    mode && options === SchemaAST.defaultParseOptions && input !== InternalParser.missing
      ? fast(input, options, mode, output, index)
      : root.parse(input, options, mode)
}

// On a rejected alternative, record only what the generated code has already
// read. Materialize issues only when the entire choice fails. A skipped member
// is undefined.
type Rejection = readonly [
  node: SchemaAST.AST,
  value: unknown,
  reason:
    | "type"
    | "source"
    | "check"
    | "sourceCheck"
    | Exit.Failure<unknown, SchemaIssue.Issue>
    | Array<Rejection | undefined>,
  ...parents: Array<readonly [SchemaAST.Objects | SchemaAST.Arrays, unknown, PropertyKey]>
]

const failParse = (options: SchemaAST.ParseOptions, ...args: Rejection) => {
  const make = ([node, value, reason, ...parents]: Rejection): SchemaIssue.Issue => {
    let issue: SchemaIssue.Issue
    if (value === InternalParser.missing) {
      issue = new SchemaIssue.MissingKey(node.context?.annotations)
    } else if (Array.isArray(reason)) {
      const union = node as SchemaAST.Union
      const issues = reason.flatMap((r) => r === undefined ? [] : [make(r)])
      issue = new SchemaIssue.AnyOf(union, issues, value, options)
    } else if (typeof reason !== "string") {
      issue = InternalSchemaCause.getSchemaIssueOrThrow(reason.cause, "Invalid union failure")
    } else {
      const encoded = reason === "source" || reason === "sourceCheck"
      const source = encoded ? node.encoding![0].to : node
      issue = reason === "check" || reason === "sourceCheck" ?
        new SchemaIssue.Composite(source, getCheckIssues(source, value, false, options)!, value, options) :
        new SchemaIssue.InvalidType(source, value, options)
      if (encoded) issue = new SchemaIssue.Encoding(node, issue, value, options)
    }
    for (const [parent, input, key] of parents) {
      issue = new SchemaIssue.Composite(parent, [new SchemaIssue.Pointer([key], issue)], input, options)
    }
    return issue
  }
  return Effect.fail(make(args))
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

const hasExcessProperties = (
  ast: SchemaAST.Objects,
  input: Record<PropertyKey, unknown>,
  indexKeys?: ReadonlyArray<ReadonlyArray<PropertyKey>>
): boolean => {
  const covered = new Set<PropertyKey>(
    ast.propertySignatures.map((p) => typeof p.name === "number" ? String(p.name) : p.name)
  )
  if (indexKeys) {
    for (const keys of indexKeys) {
      for (const key of keys) covered.add(key)
    }
  }
  return InternalRecord.ownEnumerableKeys(input).some((key) => !covered.has(key))
}

const invalidType = (ast: SchemaAST.AST, input: unknown, options: SchemaAST.ParseOptions) =>
  Effect.fail(new SchemaIssue.InvalidType(ast, input, options))

const invalidEncoding = (
  ast: SchemaAST.AST & { readonly encoding: SchemaAST.Encoding },
  index: number,
  input: unknown,
  value: unknown,
  options: SchemaAST.ParseOptions,
  mode?: InternalParser.Mode
) =>
  index === 0
    ? invalidType(ast, value, options)
    : Interpreter.wrapEncoding(ast, input, options, invalidType(ast.encoding[index - 1].to, value, options), mode)

const invalidEncodingChecks = (
  ast: SchemaAST.AST & { readonly encoding: SchemaAST.Encoding },
  input: unknown,
  issues: readonly [SchemaIssue.Issue, ...Array<SchemaIssue.Issue>],
  options: SchemaAST.ParseOptions,
  mode?: InternalParser.Mode
) => {
  const source = ast.encoding[ast.encoding.length - 1].to
  return Interpreter.wrapEncoding(
    ast,
    input,
    options,
    Effect.fail(new SchemaIssue.Composite(source, issues, input, options)),
    mode
  )
}

/**
 * @internal
 */
export const runtime = {
  decode,
  make,
  resolve,
  setCompiler,
  setCompilerDependency,
  invalid,
  missing: InternalParser.missing,
  missingExit: InternalParser.missingExit,
  isSameExit: InternalParser.isSameExit,
  args: InternalParser.args,
  succeed,
  effectIsExit,
  die: Effect.die,
  invalidType,
  invalidEncoding,
  invalidEncodingChecks,
  getCheckIssues,
  check,
  getExpectedKeys: (ast: SchemaAST.Objects) =>
    ast.propertySignatures.map((p) => typeof p.name === "number" ? String(p.name) : p.name),
  hasExcessProperties,
  matchesTemplateLiteral: (ast: SchemaAST.TemplateLiteral, input: unknown, options: SchemaAST.ParseOptions) =>
    typeof input === "string" && ast.matchPart(input, options) !== undefined,
  assignProperty: InternalRecord.assignProperty,
  getCandidateIndex: SchemaAST.getCandidateIndex,
  getIndexSignatureKeys: SchemaAST.getIndexSignatureKeys,
  parameterFromPropertyKey: SchemaAST.parameterFromPropertyKey,
  getConstructorDescriptor: SchemaAST.getConstructorDescriptor,
  defaultParseOptions: SchemaAST.defaultParseOptions
}
