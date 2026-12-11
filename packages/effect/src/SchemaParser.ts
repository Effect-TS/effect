/**
 * Runs schemas against real values.
 *
 * Schema parsers construct values from schema input, check whether a value
 * matches a schema, decode encoded input, and encode decoded values back to
 * their external form. This module exposes those operations through several
 * result styles, including `Effect`, `Promise`, `Exit`, `Option`, `Result`, and
 * synchronous functions that throw. It also contains the lower-level runner that
 * walks a schema AST and reports schema failures as `SchemaIssue.Issue` values.
 *
 * @stability stable
 * @since 4.0.0
 */
import * as Cause from "./Cause.ts"
import * as Effect from "./Effect.ts"
import * as Exit from "./Exit.ts"
import { effectIsExit } from "./internal/effect.ts"
import * as InternalSchemaCause from "./internal/schema/cause.ts"
import { SyncFailure, type SyncParse } from "./internal/schema/closureKernel.ts"
import * as CompilerRegistry from "./internal/schema/compilerRegistry.ts"
import * as InternalParser from "./internal/schema/parser.ts"
import * as Option from "./Option.ts"
import * as Result from "./Result.ts"
import type * as Schema from "./Schema.ts"
import type { Decode } from "./schema/SchemaCompiler.ts"
import * as SchemaAST from "./SchemaAST.ts"
import * as SchemaIssue from "./SchemaIssue.ts"

/**
 * Creates an effectful maker for the schema's decoded type side.
 *
 * **When to use**
 *
 * Use to construct decoded schema values in `Effect` while preserving
 * construction failures as `SchemaIssue.Issue` values in the error channel.
 *
 * **Details**
 *
 * The returned function accepts constructor input, applies constructor defaults,
 * runs type-side validation unless checks are disabled, and fails with a
 * `SchemaIssue.Issue` when construction fails.
 *
 * @stability stable
 * @category constructors
 * @since 4.0.0
 */
export function makeEffect<S extends Schema.Constraint>(schema: S) {
  const ast = schema.ast
  let entry: CompilerRegistry.Entry | undefined
  return (input: S["~type.make.in"], options?: Schema.MakeOptions): Effect.Effect<S["Type"], SchemaIssue.Issue> =>
    constructEffect<S["Type"]>(
      entry ??= CompilerRegistry.resolve(SchemaAST.toType(ast)),
      input,
      constructorParseOptions(options)
    )
}

/**
 * Creates a synchronous maker that returns `Option.some` with the constructed
 * value on success, or `Option.none` when construction fails with schema issues.
 *
 * **When to use**
 *
 * Use when you need to validate schema constructor input and only care whether
 * construction succeeds, without exposing `SchemaIssue.Issue` details.
 *
 * **Gotchas**
 *
 * Only causes made entirely of schema issues are converted to `Option.none`.
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`.
 *
 * @stability stable
 * @category constructors
 * @since 4.0.0
 */
export function makeOption<S extends Schema.Constraint>(schema: S) {
  const ast = schema.ast
  let entry: CompilerRegistry.Entry | undefined
  return (input: S["~type.make.in"], options?: Schema.MakeOptions): Option.Option<S["Type"]> => {
    const resolved = entry ??= CompilerRegistry.resolve(SchemaAST.toType(ast))
    const parseOptions = constructorParseOptions(options)
    const make = resolved.make
    if (make !== undefined && input !== InternalParser.missing) {
      let output: unknown
      try {
        output = make(input, parseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), optionMessage)
        throw error
      }
      // `invalid` selects the detailed constructor, like `make`.
      if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) return Option.some(output)
    }
    return exitToOption(Effect.runSyncExit(constructEffect<S["Type"]>(resolved, input, parseOptions)))
  }
}

/**
 * Creates a synchronous maker for the schema's decoded type side.
 *
 * **When to use**
 *
 * Use to construct decoded schema values synchronously when invalid input
 * should throw an `Error` whose cause is `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function constructs a value from constructor input and throws an
 * `Error` with the `SchemaIssue.Issue` in its `cause` when construction fails.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
 * instead of being converted to a schema validation error.
 *
 * @stability stable
 * @category constructors
 * @since 4.0.0
 */
export function make<S extends Schema.Constraint>(schema: S) {
  return makeConstructorSync<S["Type"], S["~type.make.in"]>(SchemaAST.toType(schema.ast))
}

/**
 * Creates a type guard that checks whether an input satisfies the schema's decoded
 * type side.
 *
 * **When to use**
 *
 * Use to build a type guard for checking the decoded side of a schema without
 * exposing issue details.
 *
 * **Details**
 *
 * The guard returns `true` on successful validation and `false` when validation
 * fails only with schema issues, without exposing issue details.
 *
 * **Gotchas**
 *
 * Only causes made entirely of schema issues are converted to `false`. Causes
 * that contain defects, interruptions, or asynchronous work at this synchronous
 * boundary throw an `Error` whose cause is the underlying `Cause`.
 *
 * @stability stable
 * @category guards
 * @since 3.10.0
 */
export function is<S extends Schema.Constraint>(schema: S): <I>(input: I) => input is I & S["Type"] {
  return _is<S["Type"]>(schema.ast)
}

const guardMessage = "Type guard adapter can only return false for schema issues"

function makeIs<T>(ast: SchemaAST.AST): <I>(input: I) => input is I & T {
  const entry = CompilerRegistry.resolve(ast)
  // An installed guard or the interpreter's closure kernel.
  const guard = entry.is
  if (guard !== undefined) {
    return <I>(input: I): input is I & T => {
      try {
        return guard(input, SchemaAST.defaultParseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), guardMessage)
        return false
      }
    }
  }
  const decode = replayableDecode(entry)
  let detailed: Parser | undefined
  return <I>(input: I): input is I & T => {
    if (decode !== undefined && input !== InternalParser.missing) {
      let output: unknown
      try {
        output = decode(input, SchemaAST.defaultParseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), guardMessage)
        throw error
      }
      if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) return true
    }
    return runDetailedIssue(detailed ??= entry.decodeEffect, input, SchemaAST.defaultParseOptions, guardMessage) ===
      undefined
  }
}

/** @internal */
export function _is<T>(ast: SchemaAST.AST) {
  const typeAST = SchemaAST.toType(ast)
  let guard: <I>(input: I) => input is I & T = <I>(input: I): input is I & T => {
    guard = makeIs<T>(typeAST)
    return guard(input)
  }
  return <I>(input: I): input is I & T => {
    return guard(input)
  }
}

/** @internal */
export function _issue<T>(ast: SchemaAST.AST) {
  const parser = run<T, never>(ast)
  return (input: unknown, options: SchemaAST.ParseOptions): SchemaIssue.Issue | undefined => {
    const exit = Effect.runSyncExit(parser(input, options))
    if (Exit.isSuccess(exit)) {
      return undefined
    }
    return InternalSchemaCause.getSchemaIssueOrThrow(exit.cause, "Issue adapter can only return schema issues")
  }
}

/**
 * Asserts that an input satisfies the schema's decoded type side.
 *
 * **When to use**
 *
 * Use to assert that an input satisfies the decoded side of a schema when schema
 * validation failures should throw an `Error` whose cause is `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The assertion returns normally when validation succeeds. When the input does
 * not satisfy the schema with a schema-only failure, it throws an `Error` with
 * the `SchemaIssue.Issue` in its `cause`.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
 * instead of being converted to a schema validation error.
 *
 * @stability stable
 * @category guards
 * @since 4.0.0
 */
export function asserts<S extends Schema.Constraint, I>(schema: S, input: I): asserts input is I & S["Type"] {
  // Resolved on every call, so a later installation applies to the next one.
  const entry = CompilerRegistry.resolve(SchemaAST.toType(schema.ast))
  let detailed: Parser
  if (entry.compiled === undefined) {
    const parse = entry.syncParse
    if (parse !== undefined && input !== InternalParser.missing) {
      const output = parse(input, SchemaAST.defaultParseOptions)
      if (!(output instanceof SyncFailure)) return
      const issue = InternalSchemaCause.getSchemaIssueOrThrow(output.exit.cause, assertionMessage)
      throw new Error(validationFailed, { cause: issue })
    }
    detailed = entry.parser
  } else {
    const guard = entry.is
    if (guard !== undefined) {
      let valid: boolean
      try {
        valid = guard(input, SchemaAST.defaultParseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), assertionMessage)
        throw error
      }
      if (valid) return
    } else {
      const decode = entry.decode
      if (decode !== undefined && input !== InternalParser.missing) {
        let output: unknown
        try {
          output = decode(input, SchemaAST.defaultParseOptions)
        } catch (error) {
          InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), assertionMessage)
          throw error
        }
        if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) return
      }
    }
    detailed = entry.decodeEffect
  }
  const issue = runDetailedIssue(detailed, input, SchemaAST.defaultParseOptions, assertionMessage)
  if (issue !== undefined) throw new Error(validationFailed, { cause: issue })
}

/**
 * Creates an effectful decoder for `unknown` input.
 *
 * **When to use**
 *
 * Use when you need to decode untyped boundary input in an `Effect` whose
 * failure channel is `SchemaIssue.Issue`, while preserving transformations
 * and service requirements.
 *
 * **Details**
 *
 * The returned function succeeds with the schema's decoded `Type` or fails with a
 * `SchemaIssue.Issue`. Decoding service requirements are preserved in the returned
 * `Effect`. Parse options may be provided when creating the decoder and overridden
 * when applying it.
 *
 * @see {@link decodeEffect} for input already typed as the schema's `Encoded` type
 *
 * @stability stable
 * @category decoding
 * @since 4.0.0
 */
export function decodeUnknownEffect<S extends Schema.Constraint>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (
  input: unknown,
  options?: SchemaAST.ParseOptions
) => Effect.Effect<S["Type"], SchemaIssue.Issue, S["DecodingServices"]> {
  const parser = run<S["Type"], S["DecodingServices"]>(schema.ast)
  return withParseOptions(parser, options)
}

/**
 * Creates an effectful decoder for input already typed as the schema's `Encoded`
 * type.
 *
 * **When to use**
 *
 * Use when you already have input typed as the schema's `Encoded` type and
 * need an `Effect` whose failure channel is `SchemaIssue.Issue`, while
 * preserving decoding service requirements.
 *
 * **Details**
 *
 * The returned function succeeds with the decoded `Type` or fails with a
 * `SchemaIssue.Issue`, preserving any decoding service requirements in the
 * returned `Effect`.
 *
 * @see {@link decodeUnknownEffect} for untyped boundary input
 * @see {@link encodeEffect} for the opposite direction
 *
 * @stability stable
 * @category decoding
 * @since 4.0.0
 */
export const decodeEffect: <S extends Schema.Constraint>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (
  input: S["Encoded"],
  options?: SchemaAST.ParseOptions
) => Effect.Effect<S["Type"], SchemaIssue.Issue, S["DecodingServices"]> = decodeUnknownEffect

/**
 * Creates a Promise-based decoder for `unknown` input.
 *
 * **When to use**
 *
 * Use when you need to decode untyped input with a service-free schema and
 * return a JavaScript `Promise`.
 *
 * **Details**
 *
 * The returned function resolves with the decoded `Type` on success and rejects
 * with an `Error` whose cause is a `SchemaIssue.Issue` on decoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or other non-schema reasons reject
 * with an `Error` whose cause is the underlying `Cause`.
 *
 * @see {@link decodePromise} for input already typed as the schema's `Encoded` type
 * @see {@link decodeUnknownEffect} for schemas that require decoding services or when failures should remain in `Effect`
 *
 * @stability stable
 * @category decoding
 * @since 3.10.0
 */
export function decodeUnknownPromise<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Promise<S["Type"]> {
  return asPromise(decodeUnknownEffect(schema, options))
}

/**
 * Creates a Promise-based decoder for input already typed as the schema's
 * `Encoded` type.
 *
 * **When to use**
 *
 * Use when you already have input typed as the schema's `Encoded` type and need
 * decoding to return a JavaScript `Promise`.
 *
 * **Details**
 *
 * The returned function resolves with the decoded `Type` on success and rejects
 * with an `Error` whose cause is a `SchemaIssue.Issue` on decoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or other non-schema reasons reject
 * with an `Error` whose cause is the underlying `Cause`.
 *
 * @see {@link decodeUnknownPromise} for untyped input returning a JavaScript `Promise`
 * @see {@link decodeEffect} for preserving decoding services and failures in `Effect`
 *
 * @stability stable
 * @category decoding
 * @since 3.10.0
 */
export function decodePromise<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: S["Encoded"], options?: SchemaAST.ParseOptions) => Promise<S["Type"]> {
  return asPromise(decodeEffect(schema, options))
}

/**
 * Creates a synchronous decoder for `unknown` input that reports failure safely
 * as an `Exit`.
 *
 * **When to use**
 *
 * Use when you need to decode unknown input synchronously into an `Exit` whose
 * failure contains `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function produces `Exit.Success` with the decoded `Type`.
 * Schema issues are represented by an `Exit.Failure` cause containing a
 * `SchemaIssue.Issue`.
 *
 * **Gotchas**
 *
 * Because this adapter runs synchronously, async decoding work can produce an
 * `Exit.Failure` with a defect cause. When the cause contains both schema
 * issues and non-schema reasons, all reasons remain in the returned `Cause`.
 *
 * @see {@link decodeExit} for input already typed as the schema's `Encoded` type
 * @see {@link decodeUnknownEffect} for preserving decoding services and failures in `Effect`
 * @see {@link decodeUnknownResult} for returning schema issues as data
 * @see {@link decodeUnknownSync} for throwing on decoding failure
 *
 * @stability stable
 * @category decoding
 * @since 4.0.0
 */
export function decodeUnknownExit<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Exit.Exit<S["Type"], SchemaIssue.Issue> {
  return makeExit(schema.ast, options)
}

/**
 * Creates a synchronous decoder for input already typed as the schema's `Encoded`
 * type, reporting failure safely as an `Exit`.
 *
 * **When to use**
 *
 * Use when you need synchronous decoding of already typed `Encoded` input into
 * an `Exit` whose failure contains `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function produces `Exit.Success` with the decoded `Type` or
 * `Exit.Failure` with a `SchemaIssue.Issue`.
 *
 * **Gotchas**
 *
 * Because this adapter runs synchronously, async decoding work can produce an
 * `Exit.Failure` with a defect cause. When the cause contains both schema
 * issues and non-schema reasons, all reasons remain in the returned `Cause`.
 *
 * @see {@link decodeUnknownExit} for untyped input with the same `Exit` result shape
 * @see {@link decodeEffect} for preserving decoding services and failures in `Effect`
 *
 * @stability stable
 * @category decoding
 * @since 4.0.0
 */
export const decodeExit: <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Encoded"], options?: SchemaAST.ParseOptions) => Exit.Exit<S["Type"], SchemaIssue.Issue> =
  decodeUnknownExit

/** @internal */
export function decodeUnknownOption<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Option.Option<S["Type"]> {
  return makeOptionParser(schema.ast, options)
}

/** @internal */
export const decodeOption: <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Encoded"], options?: SchemaAST.ParseOptions) => Option.Option<S["Type"]> = decodeUnknownOption

/**
 * Creates a decoder for `unknown` input that reports failure safely as a
 * `Result`.
 *
 * **When to use**
 *
 * Use when decoding untyped boundary input and you want `SchemaIssue.Issue`
 * failures returned as data in a `Result`.
 *
 * **Details**
 *
 * The returned function produces `Result.succeed` with the decoded `Type` on
 * success or `Result.fail` with a `SchemaIssue.Issue` on decoding failure.
 *
 * **Gotchas**
 *
 * This adapter runs synchronously. Causes made entirely of schema issues become
 * `Result.fail`, but causes that contain defects, interruptions, or asynchronous
 * work at this synchronous boundary throw instead.
 *
 * @see {@link decodeResult} for input already typed as the schema's `Encoded` type
 * @see {@link decodeUnknownEffect} for effectful or service-requiring decoding
 *
 * @stability stable
 * @category decoding
 * @since 4.0.0
 */
export function decodeUnknownResult<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Result.Result<S["Type"], SchemaIssue.Issue> {
  return makeResult(schema.ast, options)
}

/**
 * Creates a decoder for input already typed as the schema's `Encoded` type,
 * reporting failure safely as a `Result`.
 *
 * **When to use**
 *
 * Use when you already have input typed as the schema's `Encoded` type and want
 * schema decoding failures represented as `Result.fail` with `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function produces `Result.succeed` with the decoded `Type` on
 * success or `Result.fail` with a `SchemaIssue.Issue` on decoding failure.
 *
 * **Gotchas**
 *
 * This synchronous adapter returns `Result.fail` for causes made entirely of
 * schema issues, but causes that contain defects, interruptions, or other
 * non-schema reasons throw instead.
 *
 * @see {@link decodeUnknownResult} for untyped input with the same `Result` shape
 * @see {@link decodeEffect} for effectful or service-requiring decoding
 *
 * @stability stable
 * @category decoding
 * @since 4.0.0
 */
export const decodeResult: <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Encoded"], options?: SchemaAST.ParseOptions) => Result.Result<S["Type"], SchemaIssue.Issue> =
  decodeUnknownResult

/**
 * Creates a synchronous decoder for `unknown` input.
 *
 * **When to use**
 *
 * Use to decode untrusted or dynamically typed input at a synchronous boundary
 * where invalid data should throw an `Error` whose cause is `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function returns the decoded `Type` on success and throws an
 * `Error` with the `SchemaIssue.Issue` in its `cause` on decoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
 * instead of being converted to a schema validation error.
 *
 * @see {@link decodeSync} for input already typed as the schema's `Encoded` type
 * @see {@link decodeUnknownEffect} for preserving decoding failures in `Effect`
 * @see {@link decodeUnknownResult} for returning schema issues as data
 *
 * @stability stable
 * @category decoding
 * @since 3.10.0
 */
export function decodeUnknownSync<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => S["Type"] {
  return makeSync(schema.ast, options)
}

/**
 * Creates a synchronous decoder for input already typed as the schema's `Encoded`
 * type.
 *
 * **When to use**
 *
 * Use to decode values already typed as the schema's `Encoded` input when
 * decoding failure should throw an `Error` whose cause is `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function returns the decoded `Type` on success and throws an
 * `Error` with the `SchemaIssue.Issue` in its `cause` on decoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
 * instead of being converted to a schema validation error.
 *
 * @see {@link decodeUnknownSync} for untrusted or dynamically typed input
 * @see {@link decodeResult} for returning schema issues as data
 * @see {@link decodeEffect} for preserving decoding failures in `Effect`
 *
 * @stability stable
 * @category decoding
 * @since 3.10.0
 */
export const decodeSync: <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Encoded"], options?: SchemaAST.ParseOptions) => S["Type"] = decodeUnknownSync

/**
 * Creates an effectful encoder for `unknown` input.
 *
 * **When to use**
 *
 * Use when you need to encode untyped boundary input in an `Effect` whose
 * failure channel is `SchemaIssue.Issue`, while preserving service
 * requirements.
 *
 * **Details**
 *
 * The returned function succeeds with the schema's `Encoded` value or fails with a
 * `SchemaIssue.Issue`. Encoding service requirements are preserved in the returned
 * `Effect`. Parse options may be provided when creating the encoder and overridden
 * when applying it.
 *
 * @see {@link encodeEffect} for the typed-input variant when the value is already typed as the schema's decoded `Type`
 *
 * @stability stable
 * @category encoding
 * @since 4.0.0
 */
export function encodeUnknownEffect<S extends Schema.Constraint>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (
  input: unknown,
  options?: SchemaAST.ParseOptions
) => Effect.Effect<S["Encoded"], SchemaIssue.Issue, S["EncodingServices"]> {
  const parser = run<S["Encoded"], S["EncodingServices"]>(SchemaAST.flip(schema.ast))
  return withParseOptions(parser, options)
}

/**
 * Creates an effectful encoder for input already typed as the schema's decoded
 * `Type`.
 *
 * **When to use**
 *
 * Use when you need to encode values already typed as the schema's decoded
 * `Type` in an `Effect` whose failure channel is `SchemaIssue.Issue`, while
 * preserving service requirements.
 *
 * **Details**
 *
 * The returned function succeeds with the schema's `Encoded` value or fails with a
 * `SchemaIssue.Issue`, preserving any encoding service requirements in the
 * returned `Effect`.
 *
 * @see {@link encodeUnknownEffect} for encoding unknown input before the value is statically typed as the schema's `Type`
 *
 * @stability stable
 * @category encoding
 * @since 4.0.0
 */
export const encodeEffect: <S extends Schema.Constraint>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (
  input: S["Type"],
  options?: SchemaAST.ParseOptions
) => Effect.Effect<S["Encoded"], SchemaIssue.Issue, S["EncodingServices"]> = encodeUnknownEffect

/**
 * Creates a Promise-based encoder for `unknown` input.
 *
 * **When to use**
 *
 * Use when you need to encode untrusted or dynamically typed values with a
 * service-free schema and return a JavaScript `Promise`.
 *
 * **Details**
 *
 * The returned function resolves with the schema's `Encoded` value on success and
 * rejects with an `Error` whose cause is a `SchemaIssue.Issue` on encoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or other non-schema reasons reject
 * with an `Error` whose cause is the underlying `Cause`.
 *
 * @see {@link encodePromise} for input already typed as the schema's decoded `Type`
 * @see {@link encodeUnknownEffect} for schemas that require encoding services or when failures should remain in `Effect`
 *
 * @stability stable
 * @category encoding
 * @since 3.10.0
 */
export const encodeUnknownPromise = <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Promise<S["Encoded"]> =>
  asPromise(encodeUnknownEffect(schema, options))

/**
 * Creates a Promise-based encoder for input already typed as the schema's decoded
 * `Type`.
 *
 * **When to use**
 *
 * Use when you already have values typed as the schema's decoded `Type` and
 * need encoding to return a JavaScript `Promise`.
 *
 * **Details**
 *
 * The returned function resolves with the schema's `Encoded` value on success and
 * rejects with an `Error` whose cause is a `SchemaIssue.Issue` on encoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or other non-schema reasons reject
 * with an `Error` whose cause is the underlying `Cause`.
 *
 * @see {@link encodeUnknownPromise} for encoding untyped input
 * @see {@link encodeEffect} for effectful encoding or schemas with encoding service requirements
 *
 * @stability stable
 * @category encoding
 * @since 3.10.0
 */
export const encodePromise: <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Type"], options?: SchemaAST.ParseOptions) => Promise<S["Encoded"]> = encodeUnknownPromise

/**
 * Creates a synchronous encoder for `unknown` input that reports failure safely
 * as an `Exit`.
 *
 * **When to use**
 *
 * Use when you need synchronous encoding of unknown input into an `Exit` whose
 * failure contains `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function produces `Exit.Success` with the schema's `Encoded` value
 * or `Exit.Failure` with a `SchemaIssue.Issue`.
 *
 * **Gotchas**
 *
 * Because this adapter runs synchronously, async encoding work can produce an
 * `Exit.Failure` with a defect cause. When the cause contains both schema
 * issues and non-schema reasons, all reasons remain in the returned `Cause`.
 *
 * @see {@link encodeExit} for input already typed as the schema's decoded `Type`
 * @see {@link encodeUnknownEffect} for effectful encoding that preserves service requirements
 *
 * @stability stable
 * @category encoding
 * @since 4.0.0
 */
export function encodeUnknownExit<S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Exit.Exit<S["Encoded"], SchemaIssue.Issue> {
  return makeExit(SchemaAST.flip(schema.ast), options)
}

/**
 * Creates a synchronous encoder for input already typed as the schema's decoded
 * `Type`, reporting failure safely as an `Exit`.
 *
 * **When to use**
 *
 * Use when you need synchronous encoding of already typed schema values into
 * an `Exit` whose failure contains `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function produces `Exit.Success` with the schema's `Encoded` value
 * or `Exit.Failure` with a `SchemaIssue.Issue`.
 *
 * **Gotchas**
 *
 * Because this adapter runs synchronously, async encoding work can produce an
 * `Exit.Failure` with a defect cause. When the cause contains both schema
 * issues and non-schema reasons, all reasons remain in the returned `Cause`.
 *
 * @see {@link encodeUnknownExit} for unknown input with the same `Exit` result shape
 * @see {@link encodeEffect} for effectful encoding that preserves service requirements
 *
 * @stability stable
 * @category encoding
 * @since 4.0.0
 */
export const encodeExit: <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Type"], options?: SchemaAST.ParseOptions) => Exit.Exit<S["Encoded"], SchemaIssue.Issue> =
  encodeUnknownExit

/** @internal */
export function encodeUnknownOption<S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Option.Option<S["Encoded"]> {
  return makeOptionParser(SchemaAST.flip(schema.ast), options)
}

/** @internal */
export const encodeOption: <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Type"], options?: SchemaAST.ParseOptions) => Option.Option<S["Encoded"]> = encodeUnknownOption

/**
 * Creates an encoder for `unknown` input that reports failure safely as a
 * `Result`.
 *
 * **When to use**
 *
 * Use when encoding values from an unknown or dynamically typed boundary
 * synchronously, and you want `SchemaIssue.Issue` failures returned as `Result`
 * data.
 *
 * **Details**
 *
 * The returned function produces `Result.succeed` with the schema's `Encoded`
 * value on success or `Result.fail` with a `SchemaIssue.Issue` on encoding
 * failure.
 *
 * **Gotchas**
 *
 * This adapter runs synchronously. Causes made entirely of schema issues become
 * `Result.fail`, but causes that contain defects, interruptions, or asynchronous
 * work at this synchronous boundary throw instead.
 *
 * @see {@link encodeResult} for input already typed as the schema's decoded `Type`
 * @see {@link encodeUnknownEffect} for effectful encoding, including schemas with encoding service requirements
 *
 * @stability stable
 * @category encoding
 * @since 4.0.0
 */
export function encodeUnknownResult<S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Result.Result<S["Encoded"], SchemaIssue.Issue> {
  return makeResult(SchemaAST.flip(schema.ast), options)
}

/**
 * Creates an encoder for input already typed as the schema's decoded `Type`,
 * reporting failure safely as a `Result`.
 *
 * **When to use**
 *
 * Use when you already have input typed as the schema's decoded `Type` and want
 * encoding failures returned as `Result.fail` with `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function produces `Result.succeed` with the schema's `Encoded`
 * value on success or `Result.fail` with a `SchemaIssue.Issue` on encoding
 * failure.
 *
 * **Gotchas**
 *
 * This synchronous adapter returns `Result.fail` for causes made entirely of
 * schema issues, but causes that contain defects, interruptions, or other
 * non-schema reasons throw instead.
 *
 * @see {@link encodeUnknownResult} for the same `Result` shape when the input is not already typed
 *
 * @stability stable
 * @category encoding
 * @since 4.0.0
 */
export const encodeResult: <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Type"], options?: SchemaAST.ParseOptions) => Result.Result<S["Encoded"], SchemaIssue.Issue> =
  encodeUnknownResult

/**
 * Creates a synchronous encoder for `unknown` input.
 *
 * **When to use**
 *
 * Use when you need to encode values from untyped input in synchronous code and
 * want encoding failures to throw an `Error` whose cause is `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function returns the schema's `Encoded` value on success and throws
 * an `Error` with the `SchemaIssue.Issue` in its `cause` on encoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
 * instead of being converted to a schema validation error.
 *
 * @see {@link encodeSync} for input already typed as the schema's decoded `Type`
 * @see {@link encodeUnknownEffect} for effectful encoding that preserves service requirements
 *
 * @stability stable
 * @category encoding
 * @since 3.10.0
 */
export function encodeUnknownSync<S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => S["Encoded"] {
  return makeSync(SchemaAST.flip(schema.ast), options)
}

/**
 * Creates a synchronous encoder for input already typed as the schema's decoded
 * `Type`.
 *
 * **When to use**
 *
 * Use to encode already typed schema values synchronously when encoding failure
 * should throw an `Error` whose cause is `SchemaIssue.Issue`.
 *
 * **Details**
 *
 * The returned function returns the schema's `Encoded` value on success and throws
 * an `Error` with the `SchemaIssue.Issue` in its `cause` on encoding failure.
 * Schema validation failures use the generic message `"Schema validation failed"`.
 * Format the `cause` explicitly with `SchemaIssue.makeFormatterDefault()` when
 * human-readable details are needed.
 *
 * **Gotchas**
 *
 * Causes that contain defects, interruptions, or asynchronous work at this
 * synchronous boundary throw an `Error` whose cause is the underlying `Cause`,
 * instead of being converted to a schema validation error.
 *
 * @see {@link encodeUnknownSync} for unknown input with the same throwing boundary
 * @see {@link encodeResult} for returning schema issues as data
 * @see {@link encodeEffect} for effectful encoding that preserves service requirements
 *
 * @stability stable
 * @category encoding
 * @since 3.10.0
 */
export const encodeSync: <S extends Schema.ConstraintEncoder<unknown>>(
  schema: S,
  options?: SchemaAST.ParseOptions
) => (input: S["Type"], options?: SchemaAST.ParseOptions) => S["Encoded"] = encodeUnknownSync

type ResolveOptions = (overrides: SchemaAST.ParseOptions | undefined) => SchemaAST.ParseOptions

const resolveDefaultOptions: ResolveOptions = (overrides) => overrides ?? SchemaAST.defaultParseOptions

/**
 * Applies call-site overrides to the options supplied when the adapter was
 * created. Without one side there is nothing to merge. Each call merges
 * again: a caller may mutate its override object between calls.
 */
function makeResolveOptions(options: SchemaAST.ParseOptions | undefined): ResolveOptions {
  if (options === undefined) return resolveDefaultOptions
  return (overrides) => overrides ? { ...options, ...overrides } : options
}

function withParseOptions<T>(
  parse: (input: unknown, options?: SchemaAST.ParseOptions) => T,
  options?: SchemaAST.ParseOptions
) {
  if (options === undefined) return parse
  const resolveOptions = makeResolveOptions(options)
  return (input: unknown, overrides?: SchemaAST.ParseOptions) => parse(input, resolveOptions(overrides))
}

const getValue = (value: unknown): Effect.Effect<any, SchemaIssue.Issue> => {
  if (value === InternalParser.missing) {
    return Effect.fail(new SchemaIssue.InvalidValue())
  }
  return Effect.succeed(value)
}

/** @internal */
export function run<T, R>(ast: SchemaAST.AST) {
  return runWithCompiler<T, R>(normalCompiler, ast)
}

function parserResult<T, R>(
  result: Effect.Effect<unknown, SchemaIssue.Issue, any>,
  input: unknown
): Effect.Effect<T, SchemaIssue.Issue, R> {
  if (InternalParser.isSameExit(result)) {
    return Effect.succeed(input) as Effect.Effect<T, SchemaIssue.Issue, R>
  }
  if (!effectIsExit(result)) {
    return Effect.flatMapEager(result, getValue)
  }
  return (result as InternalParser.Success<unknown, SchemaIssue.Issue>)[InternalParser.args] ===
      InternalParser.missing
    ? getValue(InternalParser.missing)
    : result as Effect.Effect<T, SchemaIssue.Issue, R>
}

function runWithCompiler<T, R>(compiler: Compiler, ast: SchemaAST.AST) {
  let parser: Parser
  return (input: unknown, options?: SchemaAST.ParseOptions): Effect.Effect<T, SchemaIssue.Issue, R> => {
    return parserResult<T, R>((parser ??= compiler(ast))(input, options ?? SchemaAST.defaultParseOptions), input)
  }
}

// -----------------------------------------------------------------------------
// Synchronous adapters
// -----------------------------------------------------------------------------

const validationFailed = "Schema validation failed"
const syncMessage = "Sync adapter can only throw schema issues"
const optionMessage = "Option adapter can only return none for schema issues"
const resultMessage = "Result adapter can only return schema issues"
const assertionMessage = "Assertion adapter can only throw schema issues"
const promiseMessage = "Promise adapter can only reject schema issues"

// A fast path reports an exception as a defect, like the detailed parsers:
// `getSchemaIssueOrThrow(Cause.die(error), message)` always throws. The
// explicit exit that follows keeps the catch block from merging into the
// fast path, which measurably slows the optimized adapter.

/**
 * The fast decoder that adapters reporting issues try before `decodeEffect`.
 *
 * After `invalid`, `decodeEffect` reads the input again. Installed decoders
 * accept that replay (see `SchemaCompiler.Decode`). The interpreter reads its
 * input once, so the closure kernels of an interpreted entry only serve
 * adapters whose answer on failure is final: type guards and `Option`.
 */
function replayableDecode(entry: CompilerRegistry.Entry): Decode | undefined {
  return entry.compiled === undefined ? undefined : entry.decode
}

/**
 * The single-pass parser of an interpreted entry, which synchronous adapters
 * use instead of `decodeEffect`: it returns the same output or failure, reads
 * the input once and repeats no work. It takes a present input, and leaves
 * `concurrency` to `decodeEffect`: see {@link usesSinglePass}.
 */
function singlePass(entry: CompilerRegistry.Entry): SyncParse | undefined {
  return entry.compiled === undefined ? entry.syncParse : undefined
}

const usesSinglePass = (input: unknown, options: SchemaAST.ParseOptions): boolean =>
  input !== InternalParser.missing && options.concurrency === undefined

/**
 * Settles a root parser result without a fiber when it is already an `Exit`.
 * A successful `Exit` can still be `sameExit` or carry `missing`: read it with
 * {@link hasOutput} and {@link outputOf}.
 */
function settle(result: Effect.Effect<unknown, SchemaIssue.Issue, any>): Exit.Exit<unknown, SchemaIssue.Issue> {
  return effectIsExit(result)
    ? result
    : Effect.runSyncExit(Effect.flatMapEager(result, getValue) as Effect.Effect<unknown, SchemaIssue.Issue>)
}

/** Whether a settled success produced a value; a root rejects a missing output. */
function hasOutput(exit: Exit.Success<unknown, SchemaIssue.Issue>): boolean {
  return (exit as InternalParser.Success<unknown>)[InternalParser.args] !== InternalParser.missing ||
    InternalParser.isSameExit(exit)
}

/** The output of a settled success for which {@link hasOutput} holds. */
function outputOf(exit: Exit.Success<unknown, SchemaIssue.Issue>, input: unknown): unknown {
  const value = (exit as InternalParser.Success<unknown>)[InternalParser.args]
  return value === InternalParser.missing ? input : value
}

/** A root input rejected with schema issues only. */
class Rejected {
  readonly issue: SchemaIssue.Issue
  constructor(issue: SchemaIssue.Issue) {
    this.issue = issue
  }
}

/**
 * Runs a detailed parser at the root: its output, or the rejecting issue.
 * Other causes throw an `Error` with `message`.
 *
 * Kept out of line so that the adapters' fast paths stay small enough for V8
 * to inline them together with the decoder they call. The adapters still
 * construct the errors they throw.
 */
function runDetailed(
  parser: Parser,
  input: unknown,
  options: SchemaAST.ParseOptions,
  message: string
): unknown {
  const exit = settle(parser(input, options))
  if (exit._tag === "Success") {
    return hasOutput(exit) ? outputOf(exit, input) : new Rejected(new SchemaIssue.InvalidValue())
  }
  return new Rejected(InternalSchemaCause.getSchemaIssueOrThrow(exit.cause, message))
}

/** Like {@link runDetailed} for adapters that discard the output. */
function runDetailedIssue(
  parser: Parser,
  input: unknown,
  options: SchemaAST.ParseOptions,
  message: string
): SchemaIssue.Issue | undefined {
  const exit = settle(parser(input, options))
  if (exit._tag === "Success") return hasOutput(exit) ? undefined : new SchemaIssue.InvalidValue()
  return InternalSchemaCause.getSchemaIssueOrThrow(exit.cause, message)
}

function runDetailedExit<T>(
  parser: Parser,
  input: unknown,
  options: SchemaAST.ParseOptions
): Exit.Exit<T, SchemaIssue.Issue> {
  const exit = settle(parser(input, options)) as Exit.Exit<T, SchemaIssue.Issue>
  if (exit._tag === "Failure" || (exit as InternalParser.Success<T>)[InternalParser.args] !== InternalParser.missing) {
    return exit
  }
  return InternalParser.isSameExit(exit)
    ? InternalParser.succeed(input as T)
    : Exit.fail(new SchemaIssue.InvalidValue())
}

/*
 * The adapters below resolve their entry on first use, then run a closure
 * specialized for it: constant bindings, a fast path small enough for V8 to
 * inline with the decoder it calls, and no options merge without overrides.
 * They construct the errors they throw themselves, two frames below their
 * caller.
 */

/**
 * The synchronous adapter over `decodeEffect` alone, for entries without a
 * faster decoder. Running the parser through `runWithCompiler` and settling
 * with `runSyncExit` measures about 6 ns faster than `runDetailed` per call on
 * this path (compiled roots without `decode`, such as middleware).
 */
function makeDetailedSync<T>(entry: CompilerRegistry.Entry): (input: unknown, options: SchemaAST.ParseOptions) => T {
  const parser = runWithCompiler<T, never>(() => entry.decodeEffect, entry.ast)
  return (input, options) => {
    const exit = Effect.runSyncExit(parser(input, options))
    if (exit._tag === "Success") return exit.value
    const issue = InternalSchemaCause.getSchemaIssueOrThrow(exit.cause, syncMessage)
    throw new Error(validationFailed, { cause: issue })
  }
}

function makeSync<T>(
  ast: SchemaAST.AST,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => T {
  let run: ((input: unknown, options?: SchemaAST.ParseOptions) => T) | undefined
  return (input, overrides) => (run ??= makeSyncRun<T>(CompilerRegistry.resolve(ast), options))(input, overrides)
}

function makeSyncRun<T>(
  entry: CompilerRegistry.Entry,
  options: SchemaAST.ParseOptions | undefined
): (input: unknown, options?: SchemaAST.ParseOptions) => T {
  const resolveOptions = makeResolveOptions(options)
  const defaults = options ?? SchemaAST.defaultParseOptions
  const decode = replayableDecode(entry)
  let detailed: Parser | undefined
  const parse = singlePass(entry)
  if (parse !== undefined) {
    return (input, overrides) => {
      const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
      if (usesSinglePass(input, parseOptions)) {
        const output = parse(input, parseOptions)
        if (!(output instanceof SyncFailure)) return output as T
        const issue = InternalSchemaCause.getSchemaIssueOrThrow(output.exit.cause, syncMessage)
        throw new Error(validationFailed, { cause: issue })
      }
      const output = runDetailed(detailed ??= entry.decodeEffect, input, parseOptions, syncMessage)
      if (output instanceof Rejected) throw new Error(validationFailed, { cause: output.issue })
      return output as T
    }
  }
  if (decode === undefined) {
    let sync: ((input: unknown, options: SchemaAST.ParseOptions) => T) | undefined
    return (input, overrides) =>
      (sync ??= makeDetailedSync<T>(entry))(input, overrides === undefined ? defaults : resolveOptions(overrides))
  }
  return (input, overrides) => {
    const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
    if (input !== InternalParser.missing) {
      let output: unknown
      try {
        output = decode(input, parseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), syncMessage)
        throw error
      }
      if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) return output as T
    }
    // After a rejection by the fast decoder, skip the probe in `parser`.
    const output = runDetailed(detailed ??= entry.decodeEffect, input, parseOptions, syncMessage)
    if (output instanceof Rejected) throw new Error(validationFailed, { cause: output.issue })
    return output as T
  }
}

function makeExit<T>(
  ast: SchemaAST.AST,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Exit.Exit<T, SchemaIssue.Issue> {
  let run: ((input: unknown, options?: SchemaAST.ParseOptions) => Exit.Exit<T, SchemaIssue.Issue>) | undefined
  return (input, overrides) => (run ??= makeExitRun<T>(CompilerRegistry.resolve(ast), options))(input, overrides)
}

function makeExitRun<T>(
  entry: CompilerRegistry.Entry,
  options: SchemaAST.ParseOptions | undefined
): (input: unknown, options?: SchemaAST.ParseOptions) => Exit.Exit<T, SchemaIssue.Issue> {
  const resolveOptions = makeResolveOptions(options)
  const defaults = options ?? SchemaAST.defaultParseOptions
  const decode = replayableDecode(entry)
  let detailed: Parser | undefined
  const parse = singlePass(entry)
  if (parse !== undefined) {
    return (input, overrides) => {
      const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
      if (usesSinglePass(input, parseOptions)) {
        const output = parse(input, parseOptions)
        return output instanceof SyncFailure
          ? output.exit as Exit.Exit<T, SchemaIssue.Issue>
          : InternalParser.succeed(output as T)
      }
      return runDetailedExit(detailed ??= entry.decodeEffect, input, parseOptions)
    }
  }
  if (decode === undefined) {
    return (input, overrides) =>
      runDetailedExit(
        detailed ??= entry.decodeEffect,
        input,
        overrides === undefined ? defaults : resolveOptions(overrides)
      )
  }
  return (input, overrides) => {
    const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
    if (input !== InternalParser.missing) {
      let output: unknown
      try {
        output = decode(input, parseOptions)
      } catch (error) {
        return Exit.die(error)
      }
      if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) {
        return InternalParser.succeed(output as T)
      }
    }
    return runDetailedExit(detailed ??= entry.decodeEffect, input, parseOptions)
  }
}

function makeResult<T>(
  ast: SchemaAST.AST,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Result.Result<T, SchemaIssue.Issue> {
  let run: ((input: unknown, options?: SchemaAST.ParseOptions) => Result.Result<T, SchemaIssue.Issue>) | undefined
  return (input, overrides) => (run ??= makeResultRun<T>(CompilerRegistry.resolve(ast), options))(input, overrides)
}

function makeResultRun<T>(
  entry: CompilerRegistry.Entry,
  options: SchemaAST.ParseOptions | undefined
): (input: unknown, options?: SchemaAST.ParseOptions) => Result.Result<T, SchemaIssue.Issue> {
  const resolveOptions = makeResolveOptions(options)
  const defaults = options ?? SchemaAST.defaultParseOptions
  const decode = replayableDecode(entry)
  let detailed: Parser | undefined
  const parse = singlePass(entry)
  if (parse !== undefined) {
    return (input, overrides) => {
      const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
      if (usesSinglePass(input, parseOptions)) {
        const output = parse(input, parseOptions)
        return output instanceof SyncFailure
          ? Result.fail(InternalSchemaCause.getSchemaIssueOrThrow(output.exit.cause, resultMessage))
          : Result.succeed(output as T)
      }
      const output = runDetailed(detailed ??= entry.decodeEffect, input, parseOptions, resultMessage)
      return output instanceof Rejected ? Result.fail(output.issue) : Result.succeed(output as T)
    }
  }
  if (decode === undefined) {
    return (input, overrides) => {
      const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
      const output = runDetailed(detailed ??= entry.decodeEffect, input, parseOptions, resultMessage)
      return output instanceof Rejected ? Result.fail(output.issue) : Result.succeed(output as T)
    }
  }
  return (input, overrides) => {
    const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
    if (input !== InternalParser.missing) {
      let output: unknown
      try {
        output = decode(input, parseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), resultMessage)
        throw error
      }
      if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) return Result.succeed(output as T)
    }
    const output = runDetailed(detailed ??= entry.decodeEffect, input, parseOptions, resultMessage)
    return output instanceof Rejected ? Result.fail(output.issue) : Result.succeed(output as T)
  }
}

/**
 * `None` needs no issue, so a decoder whose `invalid` is final (every kernel,
 * and installed decoders by contract) answers alone. `invalid` stays ambiguous
 * for the marker itself, and with `errors: "all"` the detailed decoder can
 * still reach a defect after the first failure. The single-pass parser of an
 * interpreted entry answers every other case its decoder leaves.
 */
function makeOptionParser<T>(
  ast: SchemaAST.AST,
  options?: SchemaAST.ParseOptions
): (input: unknown, options?: SchemaAST.ParseOptions) => Option.Option<T> {
  let run: ((input: unknown, options?: SchemaAST.ParseOptions) => Option.Option<T>) | undefined
  return (input, overrides) => (run ??= makeOptionRun<T>(CompilerRegistry.resolve(ast), options))(input, overrides)
}

function makeOptionRun<T>(
  entry: CompilerRegistry.Entry,
  options: SchemaAST.ParseOptions | undefined
): (input: unknown, options?: SchemaAST.ParseOptions) => Option.Option<T> {
  const resolveOptions = makeResolveOptions(options)
  const defaults = options ?? SchemaAST.defaultParseOptions
  const decode = entry.decode
  const parse = singlePass(entry)
  let parser: Parser | undefined
  if (decode === undefined) {
    if (parse !== undefined) {
      return (input, overrides) => {
        const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
        if (usesSinglePass(input, parseOptions)) {
          const output = parse(input, parseOptions)
          if (!(output instanceof SyncFailure)) return Option.some(output as T)
          InternalSchemaCause.getSchemaIssueOrThrow(output.exit.cause, optionMessage)
          return Option.none()
        }
        const output = runDetailed(parser ??= entry.parser, input, parseOptions, optionMessage)
        return output instanceof Rejected ? Option.none() : Option.some(output as T)
      }
    }
    return (input, overrides) => {
      const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
      const output = runDetailed(parser ??= entry.parser, input, parseOptions, optionMessage)
      return output instanceof Rejected ? Option.none() : Option.some(output as T)
    }
  }
  return (input, overrides) => {
    const parseOptions = overrides === undefined ? defaults : resolveOptions(overrides)
    if (input !== InternalParser.missing && input !== CompilerRegistry.invalid && parseOptions.errors !== "all") {
      let output: unknown
      try {
        output = decode(input, parseOptions)
      } catch (error) {
        InternalSchemaCause.getSchemaIssueOrThrow(Cause.die(error), optionMessage)
        throw error
      }
      return output === CompilerRegistry.invalid || output === InternalParser.missing
        ? Option.none()
        : Option.some(output as T)
    }
    if (parse !== undefined && usesSinglePass(input, parseOptions)) {
      const output = parse(input, parseOptions)
      if (!(output instanceof SyncFailure)) return Option.some(output as T)
      InternalSchemaCause.getSchemaIssueOrThrow(output.exit.cause, optionMessage)
      return Option.none()
    }
    const output = runDetailed(parser ??= entry.parser, input, parseOptions, optionMessage)
    return output instanceof Rejected ? Option.none() : Option.some(output as T)
  }
}

function asPromise<T, E>(
  parser: (input: E, options?: SchemaAST.ParseOptions) => Effect.Effect<T, SchemaIssue.Issue>
): (input: E, options?: SchemaAST.ParseOptions) => Promise<T> {
  return (input: E, options?: SchemaAST.ParseOptions) => {
    const effect = parser(input, options)
    // A synchronous result needs no fiber.
    return effectIsExit(effect) ? exitToPromise(effect) : Effect.runPromiseExit(effect).then(exitToPromise)
  }
}

function exitToPromise<T>(exit: Exit.Exit<T, SchemaIssue.Issue>): Promise<T> {
  if (exit._tag === "Success") return Promise.resolve(exit.value)
  const issue = InternalSchemaCause.getSchemaIssue(exit.cause)
  return Promise.reject(
    issue === undefined
      ? new Error(promiseMessage, { cause: exit.cause })
      : new Error(validationFailed, { cause: issue })
  )
}

function exitToOption<T>(exit: Exit.Exit<T, SchemaIssue.Issue>): Option.Option<T> {
  if (exit._tag === "Success") return Option.some(exit.value)
  InternalSchemaCause.getSchemaIssueOrThrow(exit.cause, optionMessage)
  return Option.none()
}

// -----------------------------------------------------------------------------
// Construction
// -----------------------------------------------------------------------------

const constructorDefectMessage = "Constructor adapter can only throw schema issues"

function throwConstructorDefect(error: unknown): never {
  throw new Error(constructorDefectMessage, { cause: Cause.die(error) })
}

function makeConstructorSync<T, E>(
  ast: SchemaAST.AST
): (input: E, options?: Schema.MakeOptions) => T {
  let entry: CompilerRegistry.Entry | undefined
  return (input, options) => constructSync(entry ??= CompilerRegistry.resolve(ast), input, options)
}

function constructorParseOptions(options: Schema.MakeOptions | undefined): SchemaAST.ParseOptions {
  return options?.disableChecks
    ? { ...options.parseOptions, disableChecks: true }
    : options?.parseOptions ?? SchemaAST.defaultParseOptions
}

function constructEffect<T>(entry: CompilerRegistry.Entry, input: unknown, options: SchemaAST.ParseOptions) {
  return parserResult<T, never>(entry.makeEffect(input, options), input)
}

function constructSync<T>(entry: CompilerRegistry.Entry, input: unknown, options: Schema.MakeOptions | undefined): T {
  const parseOptions = constructorParseOptions(options)
  const make = entry.make
  if (make !== undefined && input !== InternalParser.missing) {
    let output: unknown
    try {
      output = make(input, parseOptions)
    } catch (error) {
      throwConstructorDefect(error)
    }
    if (output !== CompilerRegistry.invalid && output !== InternalParser.missing) return output as T
  }
  const output = runDetailed(entry.makeEffect, input, parseOptions, constructorDefectMessage)
  if (output instanceof Rejected) throw new Error(validationFailed, { cause: output.issue })
  return output as T
}

/**
 * Constructs a class instance from its type-side declaration.
 *
 * When the declaration has no compiled constructor, the fields are validated first
 * and the instance is built outside the parser, so stacks captured by the
 * class constructor keep the caller's frames.
 *
 * @internal
 */
export function makeClassSync<T>(
  ast: SchemaAST.AST,
  input: unknown,
  options: Schema.MakeOptions | undefined,
  construct: (fields: object) => T
): T {
  const entry = CompilerRegistry.resolve(ast)
  const descriptor = SchemaAST.getConstructorDescriptor(ast)
  if (descriptor === undefined || entry.make !== undefined || entry.compiledMakeEffect !== undefined) {
    return constructSync(entry, input, options)
  }
  if (descriptor.isConstructed(input)) return input as T
  const fields = constructSync<object>((entry.resolve ?? CompilerRegistry.resolve)(descriptor.link.to), input, options)
  try {
    return construct(fields)
  } catch (error) {
    throwConstructorDefect(error)
  }
}

/** @internal */
export interface Parser {
  (
    input: unknown,
    options: SchemaAST.ParseOptions
  ): Effect.Effect<unknown, SchemaIssue.Issue, any>
}

/** @internal */
export interface Compiler {
  (ast: SchemaAST.AST): Parser
}

const normalCompiler: Compiler = (ast) => CompilerRegistry.resolve(ast).parser
