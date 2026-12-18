import * as Cause from "../../Cause.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as JsonSchema from "../../JsonSchema.ts"
import * as Scheduler from "../../Scheduler.ts"
import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "../../StandardSchema.ts"
import { effectIsExit } from "../effect.ts"
import * as CompilerRegistry from "./compilerRegistry.ts"
import * as InternalParser from "./parser.ts"
import * as InternalToCodec from "./toCodec.ts"
import * as InternalToJsonSchemaDocument from "./toJsonSchemaDocument.ts"
import * as InternalToRepresentation from "./toRepresentation.ts"

function makeStandardResult<A>(exit: Exit.Exit<StandardSchemaV1.Result<A>>): StandardSchemaV1.Result<A> {
  return Exit.isSuccess(exit) ? exit.value : {
    issues: [{ message: Cause.pretty(exit.cause) }]
  }
}

const getValue = (value: unknown): Effect.Effect<unknown, SchemaIssue.Issue> =>
  value === InternalParser.missing ? Effect.fail(new SchemaIssue.InvalidValue()) : Effect.succeed(value)

/** @internal */
export function toStandardSchemaV1<S extends Schema.ConstraintDecoder<unknown>>(
  self: S,
  options?: {
    readonly leafHook?: SchemaIssue.LeafHook | undefined
    readonly checkHook?: SchemaIssue.CheckHook | undefined
    readonly parseOptions?: SchemaAST.ParseOptions | undefined
  }
): StandardSchemaV1<S["Encoded"], S["Type"]> & S {
  type Result = StandardSchemaV1.Result<S["Type"]>
  const ast = self.ast
  const parseOptions: SchemaAST.ParseOptions = { errors: "all", ...options?.parseOptions }
  const formatter = SchemaIssue.makeFormatterStandardSchemaV1(options)
  const handlers = {
    onFailure: formatter,
    onSuccess: (value: unknown): Result => ({ value })
  }
  // Resolved on first use, like the parser cached by `SchemaParser.decodeUnknownEffect`.
  let entry: CompilerRegistry.Entry | undefined

  // Same result as running `Effect.match(effect, handlers)` in a fiber: defects
  // (including ones thrown by the formatter) are rendered with `Cause.pretty`.
  const fromExit = (exit: Exit.Exit<unknown, SchemaIssue.Issue>): Result => {
    try {
      return makeStandardResult(Effect.matchEager(exit, handlers) as Exit.Exit<Result>)
    } catch (error) {
      return makeStandardResult(Exit.die(error))
    }
  }

  const runFiber = (effect: Effect.Effect<unknown, SchemaIssue.Issue, unknown>): Result | Promise<Result> => {
    const scheduler = new Scheduler.MixedScheduler("sync")
    const fiber = Effect.runFork(
      Effect.match(effect as Effect.Effect<unknown, SchemaIssue.Issue>, handlers),
      { scheduler }
    )
    fiber.currentDispatcher?.flush()
    const exit = fiber.pollUnsafe()
    if (exit) {
      return makeStandardResult(exit)
    }
    return new Promise((resolve) => {
      fiber.addObserver((exit) => {
        resolve(makeStandardResult(exit))
      })
    })
  }

  const validate: StandardSchemaV1<S["Encoded"], S["Type"]>["~standard"]["validate"] = (value: unknown) => {
    const resolved = entry ??= CompilerRegistry.resolve(ast)
    let result: Effect.Effect<unknown, SchemaIssue.Issue, unknown>
    // Only an installed decoder's `invalid` is final. The interpreter's closure
    // kernel would read an invalid input again in `decodeEffect`.
    const decode = value === InternalParser.missing || resolved.compiled === undefined ? undefined : resolved.decode
    if (decode !== undefined) {
      let out: unknown
      try {
        out = decode(value, parseOptions)
      } catch (error) {
        return makeStandardResult(Exit.die(error))
      }
      if (out !== CompilerRegistry.invalid) {
        return out === InternalParser.missing ? fromExit(getValue(out) as Exit.Exit<never, SchemaIssue.Issue>) : {
          value: out
        }
      }
      // The fast probe already rejected the input; skip the one in `parser`.
      result = resolved.decodeEffect(value, parseOptions)
    } else {
      result = resolved.parser(value, parseOptions)
    }
    if (InternalParser.isSameExit(result)) return { value }
    if (effectIsExit(result)) {
      if (result._tag === "Success") {
        const out = (result as InternalParser.Success<unknown, SchemaIssue.Issue>)[InternalParser.args]
        return out === InternalParser.missing
          ? fromExit(getValue(out) as Exit.Exit<never, SchemaIssue.Issue>)
          : { value: out }
      }
      return fromExit(result)
    }
    return runFiber(Effect.flatMapEager(result, getValue))
  }
  return attach(self, { validate })
}

function attach(self: any, members: object): any {
  const standard = {
    version: 1,
    vendor: "effect",
    // Only an own adapter describes `self`; an inherited one describes a parent class.
    ...(Object.hasOwn(self, "~standard") ? self["~standard"] : undefined),
    ...members
  }
  // A bound function preserves construction; private static brands are not copied.
  const out = typeof self === "function"
    ? Function.prototype.bind.call(self, undefined)
    : Object.create(Object.getPrototypeOf(self))
  return Object.defineProperties(out, {
    ...Object.getOwnPropertyDescriptors(self),
    // Initialize a class's lazy AST with the original constructor as its receiver.
    ast: { value: self.ast, enumerable: true, configurable: true },
    "~standard": {
      value: standard,
      writable: true,
      enumerable: true,
      configurable: true
    }
  })
}

function toJsonSchemaDocument(ast: SchemaAST.AST): JsonSchema.Document<"draft-2020-12"> {
  const document = InternalToRepresentation.toRepresentation(
    InternalToCodec.toCodecJsonAST(ast)
  )
  return InternalToJsonSchemaDocument.toJsonSchemaDocument(document)
}

function toBaseStandardJSONSchemaV1(
  ast: SchemaAST.AST,
  target: StandardJSONSchemaV1.Target
): JsonSchema.JsonSchema {
  const doc2020_12 = toJsonSchemaDocument(ast)
  if (target === "draft-2020-12") {
    const schema: JsonSchema.JsonSchema = { $schema: JsonSchema.META_SCHEMA_URI_DRAFT_2020_12, ...doc2020_12.schema }
    if (Object.keys(doc2020_12.definitions).length > 0) {
      schema.$defs = doc2020_12.definitions
    }
    return schema
  } else if (target === "draft-07") {
    const doc07 = JsonSchema.toDocumentDraft07(doc2020_12)
    const schema: JsonSchema.JsonSchema = { $schema: JsonSchema.META_SCHEMA_URI_DRAFT_07, ...doc07.schema }
    if (Object.keys(doc07.definitions).length > 0) {
      schema.definitions = doc07.definitions
    }
    return schema
  }
  throw new globalThis.Error(`Unsupported target: ${target}`)
}

/** @internal */
export function toStandardJSONSchemaV1<S extends Schema.Constraint>(
  self: S
): StandardJSONSchemaV1<S["Encoded"], S["Type"]> & S {
  return attach(self, {
    jsonSchema: {
      input(options) {
        return toBaseStandardJSONSchemaV1(self.ast, options.target)
      },
      output(options) {
        return toBaseStandardJSONSchemaV1(SchemaAST.toType(self.ast), options.target)
      }
    } satisfies StandardJSONSchemaV1.Converter
  })
}
