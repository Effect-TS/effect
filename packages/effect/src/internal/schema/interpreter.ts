import * as Effect from "../../Effect.ts"
import type * as Exit from "../../Exit.ts"
import type * as Option from "../../Option.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import type { Compiler, Parser } from "../../SchemaParser.ts"
import { effectIsExit } from "../effect.ts"
import * as InternalParser from "./parser.ts"

type ApplyTransformation = (
  result: Effect.Effect<unknown, SchemaIssue.Issue, unknown>,
  current: unknown,
  options: SchemaAST.ParseOptions
) => Effect.Effect<unknown, SchemaIssue.Issue, unknown>

const passthrough: ApplyTransformation = (result, current) =>
  InternalParser.isSameExit(result) ? InternalParser.succeed(current) : result

// Only a suspended result needs a continuation that captures this parse's options.
function fromGetter(apply: Parser): ApplyTransformation {
  return (result, current, options) => {
    try {
      if (InternalParser.isSameExit(result)) return apply(current, options)
      if (effectIsExit(result)) return result._tag === "Failure" ? result : apply(result.value, options)
      return Effect.flatMap(result, (value) => apply(value, options))
    } catch (error) {
      return Effect.die(error)
    }
  }
}

function compileTransformation({ transformation }: SchemaAST.Link): ApplyTransformation {
  if (transformation._tag === "Middleware") {
    return (result, current, options) => {
      try {
        const wrapped = InternalParser.isSameExit(result)
          ? InternalParser.succeed(InternalParser.toOption(current))
          : Effect.mapEager(result, InternalParser.toOption)
        return fromOptionalEffect(transformation.decode(wrapped, options))
      } catch (error) {
        return Effect.die(error)
      }
    }
  }

  const getter = transformation.decode
  switch (getter._tag) {
    case "Passthrough":
      return passthrough
    case "Transform":
      return fromGetter((value) =>
        value === InternalParser.missing ? InternalParser.missingExit : InternalParser.succeed(getter.transform(value))
      )
    case "TransformOptional":
      return fromGetter((value) => InternalParser.fromOptionExit(getter.transform(InternalParser.toOption(value))))
    case "TransformEffect":
      return fromGetter((value, options) =>
        value === InternalParser.missing ? InternalParser.missingExit : getter.transform(value, options)
      )
    case "TransformOptionalEffect":
      return fromGetter((value, options) =>
        fromOptionalEffect(getter.transform(InternalParser.toOption(value), options))
      )
  }
}

const fromOptionalEffect = (
  effect: Effect.Effect<Option.Option<unknown>, SchemaIssue.Issue, unknown>
): Effect.Effect<unknown, SchemaIssue.Issue, unknown> => Effect.flatMapEager(effect, InternalParser.fromOptionExit)

/** @internal */
export const wrapEncoding = (
  ast: SchemaAST.AST,
  input: unknown,
  options: SchemaAST.ParseOptions,
  effect: Effect.Effect<unknown, SchemaIssue.Issue, unknown>,
  mode?: InternalParser.Mode
): Effect.Effect<unknown, SchemaIssue.Issue, unknown> =>
  // Only a terminal synchronous failure can skip suspension. Unions and replayable effects
  // must let the runtime resume subsequent alternatives after the current stack unwinds.
  (mode ? Effect.mapErrorEager : Effect.mapError)(
    effect,
    (issue) => new SchemaIssue.Encoding(ast, issue, input, options)
  )

function makeConstructorParser(descriptor: SchemaAST.ConstructorDescriptor, compile: Compiler): Parser {
  const transform = compileTransformation(descriptor.link)
  let sourceParser: Parser
  return (input, options) => {
    if (input === InternalParser.missing) return InternalParser.missingExit
    if (descriptor.isConstructed(input)) return InternalParser.sameExit
    const result = (sourceParser ??= compile(descriptor.link.to))(input, options)
    return transform(result, input, options)
  }
}

function parsePending(
  result: Effect.Effect<unknown, SchemaIssue.Issue, unknown>,
  parser: Parser,
  options: SchemaAST.ParseOptions
) {
  return Effect.flatMapEager(result, (value) => {
    const local = parser(value, options)
    return InternalParser.isSameExit(local) ? InternalParser.succeed(value) : local
  })
}

function parseTransformed(
  ast: SchemaAST.AST,
  input: unknown,
  options: SchemaAST.ParseOptions,
  result: Effect.Effect<unknown, SchemaIssue.Issue, unknown>,
  parser: Parser,
  mode?: InternalParser.Mode
) {
  if (effectIsExit(result) && result._tag === "Success") {
    const local = parser((result as InternalParser.Success<unknown, SchemaIssue.Issue>)[InternalParser.args], options)
    return InternalParser.isSameExit(local) ? result : local
  }
  return parsePending(wrapEncoding(ast, input, options, result, mode), parser, options)
}

/** @internal */
export function compileField(ast: SchemaAST.AST, compile: Compiler): Parser {
  const parser = compile(ast)
  const defaultValue = ast.context?.constructorDefault
  if (defaultValue === undefined) return parser
  return (input, options) =>
    input === InternalParser.missing || input === undefined
      ? parseTransformed(ast, input, options, defaultValue, parser)
      : parser(input, options)
}

/** @internal */
export function compile(
  ast: SchemaAST.AST,
  compile: Compiler,
  compileField?: Compiler,
  base?: Parser,
  specialize?: (local: Parser) => Parser
): Parser {
  if (ast._tag === "Declaration") {
    // Declaration callbacks can create public parsers for their type parameters.
    // Register those ASTs with the same resolver before invoking the callback.
    for (const parameter of ast.typeParameters) compile(parameter)
  }
  // Construction supplies compileField for parent-owned defaults. Its presence
  // also selects the constructor semantics of declarations and Unions.
  const descriptor = compileField ? SchemaAST.getConstructorDescriptor(ast) : undefined
  const parser = descriptor
    ? makeConstructorParser(descriptor, compile)
    : base ?? ast.getParser(compile, compileField)
  const checks = ast.checks
  const links = ast.encoding
  const encodingChecks = (ast as any).encodingChecks
  if (!links && !checks && !encodingChecks) {
    return parser
  }
  let encodingParsers: ReadonlyArray<Parser> | undefined
  const singleCheck = !encodingChecks && checks?.length === 1 && checks[0]._tag === "Filter" ? checks[0] : undefined
  const validate = singleCheck
    ? (_: unknown, value: unknown, options: SchemaAST.ParseOptions) => {
      if (value === InternalParser.missing) return
      const issue = singleCheck.run(value, ast, options)
      if (!issue) return
      const filter = new SchemaIssue.Filter(singleCheck, issue, value, options)
      return Effect.fail(new SchemaIssue.Composite(ast, [filter], value, options))
    }
    : (input: unknown, value: unknown, options: SchemaAST.ParseOptions) => {
      if (value === InternalParser.missing) return
      if (encodingChecks && input !== InternalParser.missing) {
        const issues = SchemaAST.collectIssues(encodingChecks, input, undefined, ast, options)
        if (issues) return Effect.fail(new SchemaIssue.Composite(ast, issues, input, options))
      }
      if (checks) {
        const issues = SchemaAST.collectIssues(checks, value, undefined, ast, options)
        if (issues) return Effect.fail(new SchemaIssue.Composite(ast, issues, value, options))
      }
    }
  const parseChecks: Parser = checks || encodingChecks ?
    (input, options) => {
      // Checks need parsed values even inside a guard. Keep child compilation outside the try block.
      const result = parser(input, options)
      try {
        if (options.disableChecks) return result
        if (result === InternalParser.sameExit) return validate(input, input, options) ?? result
        if (!effectIsExit(result)) {
          return Effect.flatMap(result, (value) => validate(input, value, options) ?? Effect.succeed(value))
        }
        if (result._tag === "Failure") return result
        // A parser from another copy of Effect can return its own unchanged-input marker.
        const value = InternalParser.isSameExit(result)
          ? input
          : (result as InternalParser.Success<unknown, SchemaIssue.Issue>)[InternalParser.args]
        return validate(input, value, options) ?? result
      } catch (error) {
        return Effect.die(error)
      }
    } :
    parser
  const parseLocal = specialize === undefined ? parseChecks : specialize(parseChecks)
  if (!links) {
    return parseLocal
  }
  const transformations = links.map(compileTransformation)
  return (input, options, mode) => {
    const parsers = encodingParsers ??= links.map((link) => compile(link.to))
    let current = input
    let result = parsers[parsers.length - 1](input, options)
    for (let i = links.length - 1; i > 0; i--) {
      const next = parsers[i - 1]
      const transformation = transformations[i]
      if (result === InternalParser.sameExit && transformation === passthrough) {
        result = next(current, options)
        continue
      }
      result = transformation(result, current, options)
      if ((result as Exit.Exit<unknown, unknown>)._tag === "Success") {
        current = (result as InternalParser.Success<unknown, SchemaIssue.Issue>)[InternalParser.args]
        result = next(current, options)
      } else {
        result = parsePending(result, next, options)
      }
    }
    return parseTransformed(ast, input, options, transformations[0](result, current, options), parseLocal, mode)
  }
}
