/**
 * Defines the shared parameter model for CLI arguments and flags.
 *
 * A `Param<Kind, A, R>` describes how to consume parsed command-line input and
 * return a typed value. The `Kind` decides whether the parameter reads
 * positional arguments or named flags. `Argument` and `Flag` build on this
 * module to share parsing structure, primitive constructors, help metadata,
 * aliases, defaults, prompts, configuration fallbacks, validation, schema
 * decoding, fallback parameters, and traversal helpers.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Config from "../Config.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import { dual, identity, type LazyArg } from "../Function.ts"
import * as Option from "../Option.ts"
import { type Pipeable, pipeArguments } from "../Pipeable.ts"
import * as Predicate from "../Predicate.ts"
import type * as Redacted_ from "../Redacted.ts"
import * as Result from "../Result.ts"
import * as Schema from "../Schema.ts"
import type * as SchemaAST from "../SchemaAST.ts"
import type { Covariant, NoInfer } from "../Types.ts"
import * as CliError from "./CliError.ts"
import type { Environment } from "./Command.ts"
import * as Primitive from "./Primitive.ts"
import * as Prompt from "./Prompt.ts"
import * as TerminalCapabilities from "./TerminalCapabilities.ts"

const TypeId = "~effect/cli/Param"

/**
 * Polymorphic CLI parameter shared by `Argument` and `Flag`.
 *
 * **Details**
 *
 * A parameter knows whether it consumes positional arguments or flags and
 * parses a `ParsedArgs` value into its typed result. `R` tracks the services
 * needed in addition to the CLI environment.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Param<Kind extends ParamKind, out A, out R = never> extends Param.Variance<A, R> {
  readonly _tag: "Single" | "Map" | "Transform" | "Optional" | "Variadic"
  readonly kind: Kind
  readonly parse: Parse<A, R>
}

/**
 * Discriminator for whether a `Param` parses positional arguments or
 * command-line flags.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type ParamKind = "argument" | "flag"

/**
 * Defines the kind discriminator for positional argument parameters.
 *
 * **When to use**
 *
 * Use to build low-level `Param` constructors or type positions for positional
 * argument parameters.
 *
 * @see {@link flagKind} for the named flag parameter discriminator
 * @see {@link ParamKind} for the full parameter kind union
 *
 * @stability unstable
 * @category constants
 * @since 4.0.0
 */
export const argumentKind: "argument" = "argument" as const

/**
 * Defines the kind discriminator for flag parameters.
 *
 * **When to use**
 *
 * Use to build low-level `Param` constructors or type positions for named flag
 * parameters.
 *
 * @see {@link argumentKind} for the positional argument parameter discriminator
 *
 * @stability unstable
 * @category constants
 * @since 4.0.0
 */
export const flagKind: "flag" = "flag" as const

/**
 * Represents any parameter.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Any<R = unknown> = Param<ParamKind, unknown, R>

/**
 * Represents any positional argument parameter.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type AnyArgument<R = unknown> = Param<typeof argumentKind, unknown, R>

/**
 * Represents any flag parameter.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type AnyFlag<R = unknown> = Param<typeof flagKind, unknown, R>

/**
 * Function type used by parameters to parse currently available flags and
 * positional arguments.
 *
 * **Details**
 *
 * It returns the remaining positional arguments together with the parsed value,
 * or fails with a `CliError` while requiring the CLI parsing environment.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Parse<A, R = never> = (args: ParsedArgs) => Effect.Effect<
  readonly [leftover: ReadonlyArray<string>, value: A],
  CliError.CliError,
  Environment | R
>

/**
 * Namespace containing type-level utilities attached to the `Param` interface.
 *
 * @stability unstable
 * @since 4.0.0
 */
export declare namespace Param {
  /**
   * Variance and pipeability marker carried by every `Param` value.
   *
   * @stability unstable
   * @category models
   * @since 4.0.0
   */
  export interface Variance<out A, out R = never> extends Pipeable {
    readonly [TypeId]: {
      readonly _A: Covariant<A>
      readonly _R: Covariant<R>
    }
  }
}

/**
 * Map of flag names to their provided string values.
 * Multiple occurrences of a flag produce multiple values.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type Flags = Record<string, ReadonlyArray<string>>

/**
 * Input context passed to `Param.parse` implementations.
 * - `flags`: already-collected flag values by canonical flag name
 * - `arguments`: remaining positional arguments to be consumed
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface ParsedArgs {
  readonly flags: Flags
  readonly arguments: ReadonlyArray<string>
}

/**
 * Represents a fallback prompt that can either be provided directly or
 * computed effectfully when the parameter is missing.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export type FallbackPrompt<A, R = never> =
  | Prompt.Prompt<A>
  | Effect.Effect<Prompt.Prompt<A>, CliError.CliError, Environment | R>

/**
 * Leaf parameter that reads one named argument or flag with a primitive parser.
 *
 * **Details**
 *
 * Single parameters carry the user-facing name, aliases, description, primitive
 * type, and optional metavar/type name used in help output.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Single<Kind extends ParamKind, out A, R = never> extends Param<Kind, A, R> {
  readonly _tag: "Single"
  readonly kind: Kind
  readonly name: string
  readonly description: Option.Option<string>
  readonly aliases: ReadonlyArray<string>
  readonly primitiveType: Primitive.Primitive<A, R>
  readonly typeName?: string | undefined
  readonly hidden: boolean
  /**
   * Raw value used for a bare flag. See `withOptionalValue`.
   */
  readonly optionalValue?: string | undefined
  /**
   * Long name that sets a boolean flag to `false`. `undefined` means the
   * default `no-<name>`, `false` means no negated form. See `withNegation`.
   */
  readonly negation?: string | false | undefined
  /**
   * User-defined annotations attached with `annotate`. Never read by the
   * parser or by help; surfaced by `CommandSpec` for documentation tooling.
   */
  readonly annotations: Context.Context<never>
}

/**
 * Parameter node that maps the successfully parsed value of another parameter
 * with a pure function.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Map<Kind extends ParamKind, in out A, out B, R = never> extends Param<Kind, B, R> {
  readonly _tag: "Map"
  readonly kind: Kind
  readonly param: Param<Kind, A, R>
  readonly f: (value: A) => B
}

/**
 * Parameter node that rewrites another parameter's parser, allowing effectful
 * validation, fallback behavior, or error translation while preserving the same
 * parameter kind.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Transform<Kind extends ParamKind, in out A, out B, R = never> extends Param<Kind, B, R> {
  readonly _tag: "Transform"
  readonly kind: Kind
  readonly param: Param<Kind, A, R>
  readonly alternatives: ReadonlyArray<LazyArg<Param<Kind, unknown, R>>>
  readonly f: (
    parse: Parse<A, R>,
    alternatives: ReadonlyArray<LazyArg<Parse<unknown, R>>>
  ) => Parse<B, R>
  /**
   * Structural description of the fallback this node adds when the parameter
   * is missing, if any. Set by `withDefault`, `withFallbackConfig` and
   * `withFallbackPrompt`; it is never evaluated, only reported.
   */
  readonly fallback?: Fallback | undefined
}

/**
 * Describes, without evaluating it, how a parameter obtains a value when it is
 * absent from the command line.
 *
 * **Details**
 *
 * `Default` carries the literal value given to `withDefault`. The other
 * variants only record that a fallback exists: an effectful default, a
 * `Config` lookup or an interactive prompt cannot be inspected without
 * running them, so documentation tooling describes them by kind.
 *
 * @stability unstable
 * @category models
 * @since 4.1.3
 */
export type Fallback =
  | { readonly _tag: "Default"; readonly value: unknown }
  | { readonly _tag: "DefaultEffect" }
  | { readonly _tag: "Config" }
  | { readonly _tag: "Prompt" }

/**
 * Parameter node that turns a missing argument or flag into `Option.none()` and
 * a present parsed value into `Option.some(value)`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Optional<Kind extends ParamKind, A, R = never> extends Param<Kind, Option.Option<A>, R> {
  readonly _tag: "Optional"
  readonly kind: Kind
  readonly param: Param<Kind, A, R>
}

/**
 * Parameter node that parses another parameter zero or more times and returns
 * all parsed values as an array, respecting optional minimum and maximum
 * occurrence bounds.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface Variadic<Kind extends ParamKind, A, R = never> extends Param<Kind, ReadonlyArray<A>, R> {
  readonly _tag: "Variadic"
  readonly kind: Kind
  readonly param: Param<Kind, A, R>
  readonly min: Option.Option<number>
  readonly max: Option.Option<number>
}

const Proto = {
  [TypeId]: {
    _A: identity,
    _R: identity
  },
  pipe() {
    return pipeArguments(this, arguments)
  }
}

/**
 * Type guard to check if a value is a Param.
 *
 * **Example** (Checking for params)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const maybeParam = Param.String(Param.flagKind, "name")
 *
 * Param.isParam(maybeParam) // => true
 * ```
 *
 * @stability unstable
 * @category guards
 * @since 4.0.0
 */
export const isParam = (u: unknown): u is Any => Predicate.hasProperty(u, TypeId)

/**
 * Type guard to check if a param is a Single param (not composed).
 *
 * **Example** (Checking for single params)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const nameParam = Param.String(Param.flagKind, "name")
 * const optionalParam = Param.optional(nameParam)
 *
 * Param.isSingle(nameParam) // => true
 * Param.isSingle(optionalParam) // => false
 * ```
 *
 * @stability unstable
 * @category guards
 * @since 4.0.0
 */
export const isSingle = <const Kind extends ParamKind, A, R = never>(
  param: Param<Kind, A, R>
): param is Single<Kind, A, R> => Predicate.isTagged(param, "Single")

/**
 * Type guard to check if a Single param is a flag (not an argument).
 *
 * @internal
 */
export const isFlagParam = <A, R = never>(
  single: Single<ParamKind, A, R>
): single is Single<typeof flagKind, A, R> => single.kind === "flag"

/**
 * Constructs a leaf `Single` parameter from its kind, name, primitive parser,
 * and optional help metadata.
 *
 * **Details**
 *
 * The returned parser reads either one positional argument or the named flag,
 * depending on `kind`.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const makeSingle = <const Kind extends ParamKind, A, R = never>(params: {
  readonly kind: Kind
  readonly name: string
  readonly primitiveType: Primitive.Primitive<A, R>
  readonly typeName?: string | undefined
  readonly description?: Option.Option<string> | undefined
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly hidden?: boolean | undefined
  readonly optionalValue?: string | undefined
  readonly negation?: string | false | undefined
  readonly annotations?: Context.Context<never> | undefined
}): Single<Kind, A, R> => {
  const parse: Parse<A, R> = (args) =>
    params.kind === argumentKind
      ? parsePositional(params.name, params.primitiveType, args)
      : parseFlag(params.name, params.primitiveType, args)
  return Object.setPrototypeOf({
    _tag: "Single",
    ...params,
    description: params.description ?? Option.none(),
    aliases: params.aliases ?? [],
    hidden: params.hidden ?? false,
    annotations: params.annotations ?? Context.empty(),
    parse
  }, Proto)
}

/**
 * Creates a string parameter.
 *
 * **Example** (Creating string parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Create a string flag
 * const nameFlag = Param.String(Param.flagKind, "name")
 *
 * // Create a string argument
 * const fileArg = Param.String(Param.argumentKind, "file")
 *
 * // Usage in CLI: --name "John Doe" or as positional argument
 * const kinds = [nameFlag.kind, fileArg.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const String = <const Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, string> =>
  makeSingle({
    name,
    primitiveType: Primitive.String,
    kind
  })

/**
 * Creates a boolean parameter.
 *
 * **Example** (Creating boolean parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Create a boolean flag
 * const verboseFlag = Param.Boolean(Param.flagKind, "verbose")
 *
 * // Create a boolean argument
 * const enableArg = Param.Boolean(Param.argumentKind, "enable")
 *
 * // Usage in CLI: --verbose (true) or --no-verbose (false).
 * // The flag is required unless made optional or given a fallback.
 * // Boolean positional arguments accept true/false.
 * const kinds = [verboseFlag.kind, enableArg.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Boolean = <const Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, boolean> =>
  makeSingle({
    name,
    primitiveType: Primitive.Boolean,
    kind
  })

/**
 * Creates an integer parameter.
 *
 * **Example** (Creating integer parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Create an integer flag
 * const portFlag = Param.Int(Param.flagKind, "port")
 *
 * // Create an integer argument
 * const countArg = Param.Int(Param.argumentKind, "count")
 *
 * // Usage in CLI: --port 8080 or as positional argument: 42
 * const kinds = [portFlag.kind, countArg.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Int = <const Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, number> =>
  makeSingle({
    name,
    primitiveType: Primitive.Int,
    kind
  })

/**
 * Creates a finite number parameter.
 *
 * **Example** (Creating finite number parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const rateFlag = Param.Finite(Param.flagKind, "rate")
 *
 * const thresholdArg = Param.Finite(Param.argumentKind, "threshold")
 *
 * const kinds = [rateFlag.kind, thresholdArg.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Finite = <const Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, number> =>
  makeSingle({
    name,
    primitiveType: Primitive.Finite,
    kind
  })

/**
 * Creates a date parameter that parses ISO date strings.
 *
 * **Example** (Creating date parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Create a date flag
 * const startFlag = Param.Date(Param.flagKind, "start-date")
 *
 * // Create a date argument
 * const dueDateArg = Param.Date(Param.argumentKind, "due-date")
 *
 * // Usage in CLI: --start-date "2023-12-25" or as positional: "2023-01-01"
 * // Parses to JavaScript Date object
 * const kinds = [startFlag.kind, dueDateArg.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Date = <const Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, globalThis.Date> =>
  makeSingle({
    name,
    primitiveType: Primitive.Date,
    kind
  })

/**
 * Constructs command-line params that represent a choice between several
 * inputs. The input will be mapped to it's associated value during parsing.
 *
 * **Example** (Creating valued choices)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * type Animal = Dog | Cat
 *
 * interface Dog {
 *   readonly _tag: "Dog"
 * }
 *
 * interface Cat {
 *   readonly _tag: "Cat"
 * }
 *
 * const animal = Param.ChoiceWithValue(Param.flagKind, "animal", [
 *   ["dog", { _tag: "Dog" }],
 *   ["cat", { _tag: "Cat" }]
 * ])
 * animal.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const ChoiceWithValue = <
  const Kind extends ParamKind,
  const Choices extends ReadonlyArray<readonly [string, any]>
>(kind: Kind, name: string, choices: Choices): Param<Kind, Choices[number][1]> =>
  makeSingle({
    name,
    primitiveType: Primitive.Choice(choices),
    kind
  })

/**
 * Constructs command-line params that represent a choice between several
 * string inputs.
 *
 * **Example** (Creating string choices)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const logLevel = Param.Literals(Param.flagKind, "log-level", [
 *   "debug",
 *   "info",
 *   "warn",
 *   "error"
 * ])
 * logLevel.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Literals = <
  const Kind extends ParamKind,
  const Choices extends ReadonlyArray<string>
>(kind: Kind, name: string, choices: Choices): Param<Kind, Choices[number]> => {
  const mappedChoices = choices.map((value) => [value, value] as const)
  return ChoiceWithValue(kind, name, mappedChoices)
}

/**
 * Creates a path parameter that accepts file or directory paths.
 *
 * **Example** (Creating path parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Basic path parameter
 * const outputPath = Param.Path(Param.flagKind, "output")
 *
 * // Path that must exist
 * const inputPath = Param.Path(Param.flagKind, "input", { mustExist: true })
 *
 * // File-only path
 * const configFile = Param.Path(Param.flagKind, "config", {
 *   pathType: "file",
 *   mustExist: true,
 *   typeName: "config-file"
 * })
 * const kinds = [outputPath.kind, inputPath.kind, configFile.kind] // => ["flag", "flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Path = <Kind extends ParamKind>(
  kind: Kind,
  name: string,
  options?: {
    readonly pathType?: Primitive.PathType | undefined
    readonly mustExist?: boolean | undefined
    readonly typeName?: string | undefined
  }
): Param<Kind, string> =>
  makeSingle({
    name,
    kind,
    primitiveType: Primitive.Path(options?.pathType ?? "either", options?.mustExist),
    typeName: options?.typeName
  })

/**
 * Creates a directory path parameter.
 *
 * **Details**
 *
 * This is a convenience function that creates a path parameter with the
 * `pathType` set to `"directory"` and a default type name of `"directory"`.
 *
 * **Example** (Creating directory parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Basic directory parameter
 * const outputDir = Param.Directory(Param.flagKind, "output-dir")
 *
 * // Directory that must exist
 * const sourceDir = Param.Directory(Param.flagKind, "source", { mustExist: true })
 *
 * // Usage: --output-dir /path/to/dir --source /existing/dir
 * const kinds = [outputDir.kind, sourceDir.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Directory = <Kind extends ParamKind>(
  kind: Kind,
  name: string,
  options?: {
    readonly mustExist?: boolean | undefined
  }
): Param<Kind, string> =>
  Path(kind, name, {
    pathType: "directory",
    typeName: "directory",
    mustExist: options?.mustExist
  })

/**
 * Creates a file path parameter.
 *
 * **Details**
 *
 * This is a convenience function that creates a path parameter with a
 * `pathType` set to `"file"` and a default type name of `"file"`.
 *
 * **Example** (Creating file parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Basic file parameter
 * const outputFile = Param.File(Param.flagKind, "output")
 *
 * // File that must exist
 * const inputFile = Param.File(Param.flagKind, "input", { mustExist: true })
 *
 * // Usage: --output result.txt --input existing-file.txt
 * const kinds = [outputFile.kind, inputFile.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const File = <Kind extends ParamKind>(
  kind: Kind,
  name: string,
  options?: {
    readonly mustExist?: boolean | undefined
  }
): Param<Kind, string> =>
  Path(kind, name, {
    pathType: "file",
    typeName: "file",
    mustExist: options?.mustExist
  })

/**
 * Creates a redacted parameter for sensitive data like passwords.
 * The value is masked in help output and logging.
 *
 * **Example** (Creating redacted parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Create a password parameter
 * const password = Param.Redacted(Param.flagKind, "password")
 *
 * // Create an API key argument
 * const apiKey = Param.Redacted(Param.argumentKind, "api-key")
 *
 * // Usage: --password (value will be hidden in help/logs)
 * const kinds = [password.kind, apiKey.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Redacted = <Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, Redacted_.Redacted<string>> =>
  makeSingle({
    name,
    primitiveType: Primitive.Redacted,
    kind
  })

/**
 * Creates a parameter that reads and returns file content as a string.
 *
 * **Example** (Reading file text)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Read a config file as string
 * const configContent = Param.FileText(Param.flagKind, "config")
 *
 * // Read a template file as argument
 * const templateContent = Param.FileText(Param.argumentKind, "template")
 *
 * // Usage: --config config.txt (reads file content into string)
 * const kinds = [configContent.kind, templateContent.kind] // => ["flag", "argument"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const FileText = <Kind extends ParamKind>(kind: Kind, name: string): Param<Kind, string> =>
  makeSingle({
    name,
    primitiveType: Primitive.FileText,
    kind
  })

/**
 * Creates a param that reads and parses the content of the specified file.
 *
 * **Details**
 *
 * The parser that is utilized will depend on the specified `format`, or the
 * extension of the file passed on the command-line if no `format` is specified.
 *
 * **Example** (Parsing file contents)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Will use the extension of the file passed on the command line to determine
 * // the parser to use
 * const config = Param.FileParse(Param.flagKind, "config")
 *
 * // Will use the JSON parser
 * const jsonConfig = Param.FileParse(Param.flagKind, "json-config", {
 *   format: "json"
 * })
 * const kinds = [config.kind, jsonConfig.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const FileParse = <Kind extends ParamKind>(
  kind: Kind,
  name: string,
  options?: Primitive.FileParseOptions | undefined
): Param<Kind, unknown> =>
  makeSingle({
    name,
    primitiveType: Primitive.FileParse(options),
    kind
  })

/**
 * Creates a parameter that reads and validates file content using a schema.
 *
 * **Example** (Validating file contents)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Param } from "effect/cli"
 * // Parse JSON config file
 * const configSchema = Schema.Struct({
 *   port: Schema.Number,
 *   host: Schema.String
 * })
 *
 * const config = Param.FileSchema(Param.flagKind, "config", configSchema, {
 *   format: "json"
 * })
 *
 * // Parse YAML file
 * const yamlConfig = Param.FileSchema(Param.flagKind, "config", configSchema, {
 *   format: "yaml"
 * })
 *
 * // Usage: --config config.json (reads and validates file content)
 * const kinds = [config.kind, yamlConfig.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const FileSchema = <Kind extends ParamKind, A, R = never>(
  kind: Kind,
  name: string,
  schema: Schema.ConstraintDecoder<A, Environment | R>,
  options?: Primitive.FileSchemaOptions | undefined
): Param<Kind, A, Exclude<R, Environment>> =>
  makeSingle({
    name,
    primitiveType: Primitive.FileSchema(schema, options),
    kind
  })

/**
 * Creates a param that parses key=value pairs.
 *
 * **When to use**
 *
 * Use when you need command-line options or arguments that collect `key=value`
 * configuration entries.
 *
 * **Details**
 *
 * Requires at least one key=value pair. The parsed pairs are merged into a
 * single record object.
 *
 * **Example** (Parsing key-value pairs)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const env = Param.KeyValuePair(Param.flagKind, "env")
 * // --env FOO=bar --env BAZ=qux will parse to { FOO: "bar", BAZ: "qux" }
 *
 * const props = Param.KeyValuePair(Param.flagKind, "property")
 * // --property name=value --property debug=true
 * const kinds = [env.kind, props.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const KeyValuePair = <Kind extends ParamKind>(
  kind: Kind,
  name: string
): Param<Kind, Record<string, string>> =>
  map(
    variadic(
      makeSingle({
        name,
        primitiveType: Primitive.KeyValuePair,
        kind
      }),
      { min: 1 }
    ),
    (objects) => Object.fromEntries(objects.flatMap(Object.entries))
  )

/**
 * A parameter that always fails to parse.
 *
 * **Example** (Creating sentinel parameters)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const disabledDebugParam = Param.Never(Param.flagKind)
 *
 * const makeDebugParam = (enableDebug: boolean) =>
 *   enableDebug ? Param.String(Param.flagKind, "debug") : disabledDebugParam
 *
 * makeDebugParam(true) === disabledDebugParam // => false
 * makeDebugParam(false) === disabledDebugParam // => true
 * ```
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const Never = <Kind extends ParamKind>(kind: Kind): Param<Kind, never> =>
  makeSingle({
    name: "__never__",
    primitiveType: Primitive.Never,
    kind
  })

const FLAG_DASH_REGEXP = /^-+/

/**
 * Adds an alias to an option.
 *
 * **When to use**
 *
 * Use when you need a CLI parameter to accept an alternate name, such as "-f"
 * for "--force".
 *
 * **Details**
 *
 * This works on any param structure by recursively finding the underlying
 * `Single` node and applying the alias there.
 *
 * **Example** (Adding parameter aliases)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const force = Param.Boolean(Param.flagKind, "force").pipe(
 *   Param.withAlias("-f"),
 *   Param.withAlias("-F")
 * )
 *
 * // Also works on composed params:
 * const count = Param.Int(Param.flagKind, "count").pipe(
 *   Param.optional,
 *   Param.withAlias("-c") // finds the underlying Single and adds alias
 * )
 * const kinds = [force.kind, count.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const withAlias: {
  <Kind extends ParamKind, A>(alias: string): <R>(self: Param<Kind, A, R>) => Param<Kind, A, R>
  <Kind extends ParamKind, A, R = never>(self: Param<Kind, A, R>, alias: string): Param<Kind, A, R>
} = dual(2, <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>, alias: string) => {
  return transformSingle(self, <X>(single: Single<Kind, X, R>) =>
    makeSingle({
      ...single,
      aliases: [...single.aliases, alias.replace(FLAG_DASH_REGEXP, "")]
    }))
})

/**
 * Adds a description to an option for help text.
 *
 * **Details**
 *
 * Descriptions provide users with information about what the option does
 * when they view help documentation.
 *
 * **Example** (Adding help descriptions)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const verbose = Param.Boolean(Param.flagKind, "verbose").pipe(
 *   Param.withAlias("-v"),
 *   Param.withDescription("Enable verbose output")
 * )
 * verbose.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const withDescription: {
  <Kind extends ParamKind, A>(description: string): <R>(self: Param<Kind, A, R>) => Param<Kind, A, R>
  <Kind extends ParamKind, A, R = never>(self: Param<Kind, A, R>, description: string): Param<Kind, A, R>
} = dual(2, <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>, description: string) => {
  return transformSingle(self, <X>(single: Single<Kind, X, R>) =>
    makeSingle({
      ...single,
      description: Option.some(description)
    }))
})

/**
 * Hides a parameter from generated help output and completions while keeping
 * it parseable on the command line.
 *
 * **When to use**
 *
 * Use when experimental, internal, or deprecated flags should be accepted but
 * not advertised.
 *
 * **Example** (Hiding a flag from help)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const experimental = Param.Boolean(Param.flagKind, "experimental-foo").pipe(
 *   Param.withHidden
 * )
 * experimental.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category metadata
 * @since 4.0.0
 */
export const withHidden = <Kind extends ParamKind, A, R = never>(self: Param<Kind, A, R>): Param<Kind, A, R> =>
  transformSingle(self, <X>(single: Single<Kind, X, R>) =>
    makeSingle({
      ...single,
      hidden: true
    }))

/**
 * Attaches a user-defined annotation to a parameter.
 *
 * **When to use**
 *
 * Use when documentation tooling needs facts the parser cannot know, such as
 * the environment variable behind a `withFallbackConfig`, or a deprecation
 * note. Annotations are keyed by a `Context.Key`, exactly like
 * `Command.annotate`.
 *
 * **Details**
 *
 * Annotations never affect parsing, help or completions. They are reported
 * by `CommandSpec.resolve` on each flag and argument, and survive combinators
 * applied before or after them.
 *
 * **Example** (Recording the environment variable behind a config fallback)
 *
 * ```ts import.meta.vitest
 * import { Config, Context } from "effect"
 * import { Param } from "effect/cli"
 *
 * const EnvVar = Context.Service<never, string>("app/EnvVar")
 *
 * const token = Param.String(Param.flagKind, "token").pipe(
 *   Param.withFallbackConfig(Config.String("APP_TOKEN")),
 *   Param.annotate(EnvVar, "APP_TOKEN")
 * )
 * token.kind // => "flag"
 * ```
 *
 * @see {@link Single} for where annotations are stored
 *
 * @stability unstable
 * @category metadata
 * @since 4.1.3
 */
export const annotate: {
  <I, S>(
    key: Context.Key<I, S>,
    value: NoInfer<S>
  ): <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>) => Param<Kind, A, R>
  <Kind extends ParamKind, A, I, S, R = never>(
    self: Param<Kind, A, R>,
    key: Context.Key<I, S>,
    value: NoInfer<S>
  ): Param<Kind, A, R>
} = dual(3, <Kind extends ParamKind, A, I, S, R>(
  self: Param<Kind, A, R>,
  key: Context.Key<I, S>,
  value: NoInfer<S>
): Param<Kind, A, R> =>
  transformSingle(self, <X>(single: Single<Kind, X, R>) =>
    makeSingle({
      ...single,
      annotations: Context.add(single.annotations, key, value)
    })))

/**
 * Transforms the parsed value of an option using a mapping function.
 *
 * **Example** (Mapping parsed values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const port = Param.Int(Param.flagKind, "port").pipe(
 *   Param.map((n) => ({ port: n, url: `http://localhost:${n}` }))
 * )
 * port.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const map: {
  <A, B>(f: (a: A) => B): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, B, R>
  <Kind extends ParamKind, A, B, R = never>(self: Param<Kind, A, R>, f: (a: A) => B): Param<Kind, B, R>
} = dual(2, <Kind extends ParamKind, A, B, R>(self: Param<Kind, A, R>, f: (a: A) => B) => {
  const parse: Parse<B, R> = (args: ParsedArgs) =>
    Effect.map(
      self.parse(args),
      ([operands, value]) => [operands, f(value)] as const
    )
  return Object.assign(Object.create(Proto), {
    _tag: "Map",
    kind: self.kind,
    param: self,
    f,
    parse
  })
})

const transform = <Kind extends ParamKind, A, B, R, R2, RAlt = never>(
  self: Param<Kind, A, R>,
  f: (
    parse: Parse<A, R>,
    alternatives: ReadonlyArray<LazyArg<Parse<unknown, RAlt>>>
  ) => Parse<B, R2>,
  alternatives: ReadonlyArray<LazyArg<Param<Kind, unknown, RAlt>>> = [],
  fallback?: Fallback | undefined
): Transform<Kind, A, B, R | R2 | RAlt> => {
  const alternativeParsers = alternatives.map((alternative) => () => alternative().parse)
  return Object.assign(Object.create(Proto), {
    _tag: "Transform",
    kind: self.kind,
    param: self,
    alternatives,
    f,
    fallback,
    parse: f(self.parse, alternativeParsers)
  })
}

/**
 * Transforms the parsed value of an option using an effectful mapping function.
 *
 * **Example** (Mapping parsed values effectfully)
 *
 * ```ts import.meta.vitest
 * import { Effect, FileSystem, Layer, Path, Terminal } from "effect"
 * import { CliError, Param } from "effect/cli"
 *
 * const CliTestLayer = Layer.mergeAll(
 *   FileSystem.layerNoop({}),
 *   Path.layer,
 *   Layer.succeed(Terminal.Terminal, Terminal.make({
 *     columns: Effect.succeed(80),
 *     rows: Effect.succeed(24),
 *     size: Effect.die("unused"),
 *     readInput: Effect.die("unused"),
 *     readLine: Effect.die("unused"),
 *     display: () => Effect.void
 *   }))
 * )
 *
 * const validatedEmail = Param.String(Param.flagKind, "email").pipe(
 *   Param.mapEffect((email) =>
 *     email.includes("@")
 *       ? Effect.succeed(email)
 *       : Effect.fail(
 *         new CliError.InvalidValue({
 *           option: "email",
 *           value: email,
 *           expected: "valid email format",
 *           kind: "flag"
 *         })
 *       )
 *   )
 * )
 *
 * const [, value] = await Effect.runPromise(
 *   validatedEmail.parse({
 *     arguments: [],
 *     flags: { email: ["alice@example.com"] }
 *   }).pipe(Effect.provide(CliTestLayer))
 * )
 * value // => "alice@example.com"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const mapEffect: {
  <A, B, R2 = never>(
    f: (a: A) => Effect.Effect<B, CliError.CliError, Environment | R2>
  ): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, B, R | Exclude<R2, Environment>>
  <Kind extends ParamKind, A, B, R = never, R2 = never>(
    self: Param<Kind, A, R>,
    f: (a: A) => Effect.Effect<B, CliError.CliError, Environment | R2>
  ): Param<Kind, B, R | Exclude<R2, Environment>>
} = dual(2, <Kind extends ParamKind, A, B, R, R2 = never>(
  self: Param<Kind, A, R>,
  f: (a: A) => Effect.Effect<B, CliError.CliError, Environment | R2>
) =>
  transform(
    self,
    (parse: Parse<A, R>) => (args: ParsedArgs) =>
      Effect.flatMap(parse(args), ([leftover, a]) =>
        f(a).pipe(
          Effect.map((b) => [leftover, b] as const)
        ))
  ))

/**
 * Transforms the parsed value of an option using a function that may throw,
 * converting any thrown errors into failure messages.
 *
 * **Example** (Mapping thrown errors)
 *
 * ```ts import.meta.vitest
 * import { Effect, FileSystem, Layer, Path, Terminal } from "effect"
 * import { Param } from "effect/cli"
 *
 * const CliTestLayer = Layer.mergeAll(
 *   FileSystem.layerNoop({}),
 *   Path.layer,
 *   Layer.succeed(Terminal.Terminal, Terminal.make({
 *     columns: Effect.succeed(80),
 *     rows: Effect.succeed(24),
 *     size: Effect.die("unused"),
 *     readInput: Effect.die("unused"),
 *     readLine: Effect.die("unused"),
 *     display: () => Effect.void
 *   }))
 * )
 *
 * const parsedJson = Param.String(Param.flagKind, "config").pipe(
 *   Param.mapTryCatch(
 *     (str) => JSON.parse(str),
 *     (error) =>
 *       `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`
 *   )
 * )
 *
 * const [, value] = await Effect.runPromise(
 *   parsedJson.parse({
 *     arguments: [],
 *     flags: { config: ['{"enabled":true}'] }
 *   }).pipe(Effect.provide(CliTestLayer))
 * )
 * value // => { enabled: true }
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const mapTryCatch: {
  <A, B>(
    f: (a: A) => B,
    onError: (error: unknown) => string
  ): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, B, R>
  <Kind extends ParamKind, A, B, R = never>(
    self: Param<Kind, A, R>,
    f: (a: A) => B,
    onError: (error: unknown) => string
  ): Param<Kind, B, R>
} = dual(3, <Kind extends ParamKind, A, B, R>(
  self: Param<Kind, A, R>,
  f: (a: A) => B,
  onError: (error: unknown) => string
) =>
  mapEffect(self, (a) =>
    Effect.try({
      try: () => f(a),
      catch: (error) => invalidValue(self, a, onError(error))
    })))

/**
 * Makes a flag or positional argument optional.
 *
 * **Details**
 *
 * When the parameter is absent, parsing succeeds with `Option.none()` instead
 * of failing with a missing option or missing argument error. When present, the
 * parsed value is wrapped in `Option.some()`.
 *
 * **Example** (Making parameters optional)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Create an optional port option
 * // - When not provided: returns Option.none()
 * // - When provided: returns Option.some(parsedValue)
 * const port = Param.optional(Param.Int(Param.flagKind, "port"))
 * port.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const optional = <Kind extends ParamKind, A, R = never>(
  param: Param<Kind, A, R>
): Param<Kind, Option.Option<A>, R> => {
  const parse: Parse<Option.Option<A>, R> = (args) =>
    param.parse(args).pipe(
      Effect.map(([leftover, value]) => [leftover, Option.some(value)] as const),
      // Catch both MissingOption (for flags) and MissingArgument (for positional arguments)
      Effect.catchTags({
        MissingOption: () => Effect.succeed([args.arguments, Option.none()] as const),
        MissingArgument: () => Effect.succeed([args.arguments, Option.none()] as const)
      })
    )
  return Object.assign(Object.create(Proto), {
    _tag: "Optional",
    kind: param.kind,
    param,
    parse
  })
}

/**
 * Makes a flag or positional argument optional by supplying a fallback value.
 *
 * **Details**
 *
 * The fallback may be a pure value or an effect. It is used only when the
 * parameter is absent; provided values are parsed normally.
 *
 * **Example** (Providing default values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Using the pipe operator to make an option optional
 * const port = Param.Int(Param.flagKind, "port").pipe(
 *   Param.withDefault(8080)
 * )
 *
 * // Can also be used with other combinators
 * const verbose = Param.Boolean(Param.flagKind, "verbose").pipe(
 *   Param.withAlias("-v"),
 *   Param.withDescription("Enable verbose output"),
 *   Param.withDefault(false)
 * )
 * const kinds = [port.kind, verbose.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const withDefault: {
  <const B, R2 = never>(
    defaultValue: B | Effect.Effect<B, CliError.CliError, Environment | R2>
  ): <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>) => Param<Kind, A | B, R | Exclude<R2, Environment>>
  <Kind extends ParamKind, A, const B, R = never, R2 = never>(
    self: Param<Kind, A, R>,
    defaultValue: B | Effect.Effect<B, CliError.CliError, Environment | R2>
  ): Param<Kind, A | B, R | Exclude<R2, Environment>>
} = dual(2, <Kind extends ParamKind, A, const B, R, R2 = never>(
  self: Param<Kind, A, R>,
  defaultValue: B | Effect.Effect<B, CliError.CliError, Environment | R2>
): Param<Kind, A | B, R | R2> => {
  if (!Effect.isEffect(defaultValue)) {
    return transform(
      optional(self),
      (parse) => (args) =>
        Effect.map(
          parse(args),
          ([leftover, value]) => [leftover, Option.getOrElse(value, () => defaultValue)] as const
        ),
      [],
      { _tag: "Default", value: defaultValue }
    )
  }
  return transform(
    optional(self),
    (parse): Parse<A | B, R | R2> => (args) =>
      Effect.flatMap(parse(args), ([leftover, value]): ReturnType<Parse<A | B, R | R2>> =>
        Option.match(value, {
          onNone: () => Effect.map(defaultValue, (b) => [leftover, b] as const),
          onSome: (a) => Effect.succeed([leftover, a] as const)
        })),
    [],
    { _tag: "DefaultEffect" }
  )
})

/**
 * Adds a fallback config that is loaded when a required parameter is missing.
 *
 * **When to use**
 *
 * Use when you need config to provide a fallback source for required flags or
 * arguments that are absent from CLI input.
 *
 * **Details**
 *
 * Provided CLI values win. Config is loaded only after a missing option or
 * missing argument error.
 *
 * **Gotchas**
 *
 * Missing config preserves the original missing-parameter error. Config parse
 * failure becomes `CliError.InvalidValue`.
 *
 * @see {@link withDefault} for a pure default value
 * @see {@link withFallbackPrompt} for prompting interactively when input is missing
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const withFallbackConfig: {
  <B>(config: Config.Config<B>): <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>) => Param<Kind, A | B, R>
  <Kind extends ParamKind, A, B, R = never>(self: Param<Kind, A, R>, config: Config.Config<B>): Param<Kind, A | B, R>
} = dual(2, <Kind extends ParamKind, A, B, R>(
  self: Param<Kind, A, R>,
  config: Config.Config<B>
): Param<Kind, A | B, R> => {
  const toInvalidValue = (
    error: CliError.MissingOption | CliError.MissingArgument,
    configError: Config.ConfigError
  ): CliError.InvalidValue =>
    new CliError.InvalidValue({
      option: error._tag === "MissingOption" ? error.option : error.argument,
      value: "config",
      expected: configError.message,
      kind: error._tag === "MissingOption" ? "flag" : "argument"
    })
  const runConfig = (error: CliError.MissingOption | CliError.MissingArgument, args: ParsedArgs) =>
    Config.option(config).pipe(
      Effect.mapError((configError) => toInvalidValue(error, configError)),
      Effect.flatMap(Option.match({
        onNone: () => Effect.fail(error),
        onSome: (value) => Effect.succeed([args.arguments, value as A | B] as const)
      }))
    )
  return transform(
    self,
    (parse) => (args) =>
      parse(args).pipe(
        Effect.catchTag(["MissingOption", "MissingArgument"], (error) => runConfig(error, args))
      ),
    [],
    { _tag: "Config" }
  )
})

/**
 * Adds a fallback prompt that is shown when a required parameter is missing.
 *
 * **When to use**
 *
 * Use when a CLI should ask interactively for a missing required flag or
 * argument.
 *
 * **Details**
 *
 * `FallbackPrompt` accepts either a `Prompt` or an effect that builds one.
 * Effectful prompt creation is lazy and runs only when the fallback is needed.
 *
 * **Gotchas**
 *
 * This only handles missing options and missing arguments. Invalid values do not
 * prompt, and prompt cancellation re-fails with the original missing error.
 * When `TerminalCapabilities.canPrompt` is `false`, the fallback is skipped
 * entirely: no prompt is built or shown, and the original missing error is
 * returned.
 *
 * @see {@link FallbackPrompt} for accepted fallback prompt forms
 * @see {@link withFallbackConfig} for loading a fallback from config
 * @see {@link withDefault} for a pure default value
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const withFallbackPrompt: {
  <B, R2 = never>(
    prompt: FallbackPrompt<B, R2>
  ): <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>) => Param<Kind, A | B, R | Exclude<R2, Environment>>
  <Kind extends ParamKind, A, B, R = never, R2 = never>(
    self: Param<Kind, A, R>,
    prompt: FallbackPrompt<B, R2>
  ): Param<Kind, A | B, R | Exclude<R2, Environment>>
} = dual(2, <Kind extends ParamKind, A, B, R, R2 = never>(
  self: Param<Kind, A, R>,
  prompt: FallbackPrompt<B, R2>
): Param<Kind, A | B, R | R2> => {
  const runPrompt = Effect.fnUntraced(function*(
    error: CliError.MissingOption | CliError.MissingArgument,
    args: ParsedArgs
  ) {
    const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities
    if (!canPrompt) return yield* Effect.fail(error)
    const built = Prompt.isPrompt(prompt) ? prompt : yield* prompt
    const value = yield* Effect.catchTag(Prompt.run(built), "QuitError", () => Effect.fail(error))
    return [args.arguments, value as A | B] as const
  })
  return transform(
    self,
    (parse) => (args) =>
      parse(args).pipe(
        Effect.catchTag(["MissingOption", "MissingArgument"], (error) => runPrompt(error, args))
      ),
    [],
    { _tag: "Prompt" }
  )
})

/**
 * Represent options which can be used to configure variadic parameters.
 *
 * @stability unstable
 * @category options
 * @since 4.0.0
 */
export type VariadicParamOptions = {
  /**
   * The minimum number of times the parameter can be specified.
   */
  readonly min?: number | undefined
  /**
   * The maximum number of times the parameter can be specified.
   */
  readonly max?: number | undefined
}

/**
 * Creates a variadic parameter that can be specified multiple times.
 *
 * **Details**
 *
 * This is the base combinator for creating parameters that accept multiple values.
 * The `min` and `max` parameters are optional. When they are not provided, the
 * parameter can be specified any number of times, from 0 to infinity.
 *
 * **Example** (Accepting multiple values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Basic variadic parameter (0 to infinity)
 * const tags = Param.variadic(Param.String(Param.flagKind, "tag"))
 *
 * // Variadic with minimum count
 * const inputs = Param.variadic(
 *   Param.String(Param.flagKind, "input"),
 *   { min: 1 } // at least 1 required
 * )
 *
 * // Variadic with both min and max
 * const limited = Param.variadic(Param.String(Param.flagKind, "item"), {
 *   min: 2, // at least 2 times
 *   max: 2 // at most 2 times
 * })
 * const kinds = [tags.kind, inputs.kind, limited.kind] // => ["flag", "flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const variadic = <Kind extends ParamKind, A, R = never>(
  self: Param<Kind, A, R>,
  options?: VariadicParamOptions | undefined
): Param<Kind, ReadonlyArray<A>, R> => {
  const single = getUnderlyingSingleOrThrow(self)
  const parse: Parse<ReadonlyArray<A>, R> = (args) => {
    if (single.kind === "argument") {
      return parsePositionalVariadic(self, single, args, options)
    } else {
      return parseOptionVariadic(self, single, args, options)
    }
  }
  return Object.assign(Object.create(Proto), {
    _tag: "Variadic",
    kind: self.kind,
    param: self,
    min: Option.fromUndefinedOr(options?.min),
    max: Option.fromUndefinedOr(options?.max),
    parse
  })
}

/**
 * Wraps an option to allow it to be specified multiple times within a range.
 *
 * **Details**
 *
 * This combinator transforms an option to accept between `min` and `max`
 * occurrences on the command line, returning an array of all provided values.
 *
 * **Example** (Bounding repeated values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Allow 1-3 file inputs
 * const files = Param.String(Param.flagKind, "file").pipe(
 *   Param.between(1, 3),
 *   Param.withAlias("-f")
 * )
 *
 * // Parse: --file a.txt --file b.txt
 * // Result: ["a.txt", "b.txt"]
 *
 * // Allow 0 or more tags
 * const tags = Param.String(Param.flagKind, "tag").pipe(
 *   Param.between(0, Number.MAX_SAFE_INTEGER)
 * )
 *
 * // Parse: --tag dev --tag staging --tag v1.0
 * // Result: ["dev", "staging", "v1.0"]
 * const kinds = [files.kind, tags.kind] // => ["flag", "flag"]
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const between: {
  <A>(
    min: number,
    max: number
  ): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, ReadonlyArray<A>, R>
  <Kind extends ParamKind, A, R = never>(
    self: Param<Kind, A, R>,
    min: number,
    max: number
  ): Param<Kind, ReadonlyArray<A>, R>
} = dual(3, <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>, min: number, max: number) => {
  if (min < 0) {
    throw new Error("between: min must be non-negative")
  }
  if (max < min) {
    throw new Error("between: max must be greater than or equal to min")
  }

  return variadic(self, { min, max })
})

/**
 * Wraps an option to allow it to be specified at most `max` times.
 *
 * **Details**
 *
 * This combinator transforms an option to accept between 0 and `max`
 * occurrences on the command line, returning an array of all provided values.
 *
 * **Example** (Limiting repeated values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Allow at most 3 warning suppressions
 * const suppressions = Param.String(Param.flagKind, "suppress").pipe(
 *   Param.atMost(3)
 * )
 *
 * // Parse: --suppress warning1 --suppress warning2
 * // Result: ["warning1", "warning2"]
 * suppressions.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const atMost: {
  <A>(max: number): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, ReadonlyArray<A>, R>
  <Kind extends ParamKind, A, R = never>(self: Param<Kind, A, R>, max: number): Param<Kind, ReadonlyArray<A>, R>
} = dual(2, <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>, max: number) => {
  if (max < 0) {
    throw new Error("atMost: max must be non-negative")
  }
  return variadic(self, { max })
})

/**
 * Wraps an option to require it to be specified at least `min` times.
 *
 * **Details**
 *
 * This combinator transforms an option to accept at least `min`
 * occurrences on the command line, returning an array of all provided values.
 *
 * **Example** (Requiring repeated values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // Require at least 2 input files
 * const inputs = Param.String(Param.flagKind, "input").pipe(
 *   Param.atLeast(2),
 *   Param.withAlias("-i")
 * )
 *
 * // Parse: --input file1.txt --input file2.txt --input file3.txt
 * // Result: ["file1.txt", "file2.txt", "file3.txt"]
 * inputs.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const atLeast: {
  <A>(min: number): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, ReadonlyArray<A>, R>
  <Kind extends ParamKind, A, R = never>(self: Param<Kind, A, R>, min: number): Param<Kind, ReadonlyArray<A>, R>
} = dual(2, <Kind extends ParamKind, A, R>(self: Param<Kind, A, R>, min: number) => {
  if (min < 0) {
    throw new Error("atLeast: min must be non-negative")
  }
  return variadic(self, { min })
})

/**
 * Filters and transforms parsed values, failing with a custom error message
 * if the filter function returns `Option.none()`.
 *
 * **When to use**
 *
 * Use when you need validation and transformation in a single parameter
 * combinator.
 *
 * **Example** (Filtering and transforming values)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import { Param } from "effect/cli"
 * const positiveInt = Param.Int(Param.flagKind, "count").pipe(
 *   Param.filterMap(
 *     (n) => n > 0 ? Option.some(n) : Option.none(),
 *     (n) => `Expected positive integer, got ${n}`
 *   )
 * )
 * positiveInt.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const filterMap: {
  <A, B>(
    filter: (a: A) => Option.Option<B>,
    onNone: (a: A) => string
  ): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, B, R>
  <Kind extends ParamKind, A, B, R = never>(
    self: Param<Kind, A, R>,
    filter: (a: A) => Option.Option<B>,
    onNone: (a: A) => string
  ): Param<Kind, B, R>
} = dual(3, <Kind extends ParamKind, A, B, R>(
  self: Param<Kind, A, R>,
  filter: (a: A) => Option.Option<B>,
  onNone: (a: A) => string
) =>
  mapEffect(
    self,
    Effect.fnUntraced(function*(a) {
      const result = filter(a)
      if (Option.isSome(result)) {
        return result.value
      }
      return yield* invalidValue(self, a, onNone(a))
    })
  ))

/**
 * Filters parsed values, failing with a custom error message if the predicate returns false.
 *
 * **Example** (Filtering parsed values)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const evenNumber = Param.Int(Param.flagKind, "num").pipe(
 *   Param.filter(
 *     (n) => n % 2 === 0,
 *     (n) => `Expected even number, got ${n}`
 *   )
 * )
 * evenNumber.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const filter: {
  <A>(
    predicate: Predicate.Predicate<A>,
    onFalse: (a: A) => string
  ): <Kind extends ParamKind, R>(self: Param<Kind, A, R>) => Param<Kind, A, R>
  <Kind extends ParamKind, A, R = never>(
    self: Param<Kind, A, R>,
    predicate: Predicate.Predicate<A>,
    onFalse: (a: A) => string
  ): Param<Kind, A, R>
} = dual(3, <Kind extends ParamKind, A, R>(
  self: Param<Kind, A, R>,
  predicate: Predicate.Predicate<A>,
  onFalse: (a: A) => string
) => preservesValue(filterMap(self, Option.liftPredicate(predicate), onFalse)))

/**
 * Sets a custom metavar (placeholder name) for the param in help documentation.
 *
 * **Details**
 *
 * The metavar is displayed in usage text to indicate what value the user should provide.
 * For example, `--output FILE` shows `FILE` as the metavar.
 *
 * **Example** (Setting metavars)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const port = Param.Int(Param.flagKind, "port").pipe(
 *   Param.withMetavar("PORT"),
 *   Param.filter(
 *     (p) => p >= 1 && p <= 65535,
 *     () => "Port must be between 1 and 65535"
 *   )
 * )
 * port.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category metadata
 * @since 4.0.0
 */
export const withMetavar: {
  <K extends ParamKind>(metavar: string): <A, R>(self: Param<K, A, R>) => Param<K, A, R>
  <K extends ParamKind, A, R = never>(self: Param<K, A, R>, metavar: string): Param<K, A, R>
} = dual(2, <K extends ParamKind, A, R>(
  self: Param<K, A, R>,
  metavar: string
) =>
  transformSingle(self, (single) =>
    makeSingle({
      ...single,
      typeName: metavar
    })))

/**
 * Lets a flag be given without a value, in which case `value` is used.
 *
 * **Details**
 *
 * Follows GNU-style optional values. An explicit value must be attached with
 * `=` (`--watch=until-done`), and a bare `--watch` is parsed as
 * `--watch=<value>`. The flag never consumes the next token. It is still
 * required unless it is made optional or given a default.
 *
 * **Example** (Flag with an optional value)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const watch = Param.String(Param.flagKind, "watch").pipe(
 *   Param.withOptionalValue("first-failure"),
 *   Param.optional
 * )
 * watch.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.1.0
 */
export const withOptionalValue: {
  (value: string): <A, R>(self: Param<typeof flagKind, A, R>) => Param<typeof flagKind, A, R>
  <A, R = never>(self: Param<typeof flagKind, A, R>, value: string): Param<typeof flagKind, A, R>
} = dual(2, <A, R>(
  self: Param<typeof flagKind, A, R>,
  value: string
) =>
  transformSingle(self, (single) =>
    makeSingle({
      ...single,
      optionalValue: value
    })))

/**
 * Renames the negated form of a boolean flag, which defaults to `--no-<name>`.
 *
 * **Details**
 *
 * The new name replaces the default, so `--no-<name>` is no longer accepted.
 * Has no effect on non-boolean flags.
 *
 * **Example** (Renaming a boolean flag's negation)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // --validate sets true, --skip-validate sets false
 * const validate = Param.Boolean(Param.flagKind, "validate").pipe(
 *   Param.withNegation("skip-validate")
 * )
 * validate.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.1.0
 */
export const withNegation: {
  (name: string): <A, R>(self: Param<typeof flagKind, A, R>) => Param<typeof flagKind, A, R>
  <A, R = never>(self: Param<typeof flagKind, A, R>, name: string): Param<typeof flagKind, A, R>
} = dual(2, <A, R>(
  self: Param<typeof flagKind, A, R>,
  name: string
) =>
  transformSingle(self, (single) =>
    makeSingle({
      ...single,
      negation: name
    })))

/**
 * Removes the negated `--no-<name>` form of a boolean flag.
 *
 * **Details**
 *
 * The negated form is then rejected as an unrecognized flag and left out of
 * shell completions. Has no effect on non-boolean flags.
 *
 * **Example** (Disabling a boolean flag's negation)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * // --unsafe sets true, --no-unsafe is rejected
 * const unsafe = Param.Boolean(Param.flagKind, "unsafe").pipe(
 *   Param.withoutNegation
 * )
 * unsafe.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.1.0
 */
export const withoutNegation = <A, R = never>(self: Param<typeof flagKind, A, R>): Param<typeof flagKind, A, R> =>
  transformSingle(self, (single) =>
    makeSingle({
      ...single,
      negation: false
    }))

/**
 * Validates parsed values against a Schema, providing detailed error messages.
 *
 * **Example** (Validating with schemas)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Param } from "effect/cli"
 * const isEmail = Schema.isPattern(/^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/)
 *
 * const Email = Schema.String.pipe(
 *   Schema.check(isEmail)
 * )
 *
 * const email = Param.String(Param.flagKind, "email").pipe(
 *   Param.withSchema(Email)
 * )
 * email.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const withSchema: {
  <A, B, R2 = never>(
    schema: Schema.ConstraintCodec<B, A, Environment | R2, unknown>
  ): <Kind extends ParamKind, R>(
    self: Param<Kind, A, R>
  ) => Param<Kind, B, R | Exclude<R2, Environment>>
  <Kind extends ParamKind, A, B, R = never, R2 = never>(
    self: Param<Kind, A, R>,
    schema: Schema.ConstraintCodec<B, A, Environment | R2, unknown>
  ): Param<Kind, B, R | Exclude<R2, Environment>>
} = dual(2, <Kind extends ParamKind, A, B, R, R2 = never>(
  self: Param<Kind, A, R>,
  schema: Schema.ConstraintCodec<B, A, Environment | R2, unknown>
) => {
  const decodeParam = Schema.decodeUnknownEffect(schema)
  const param = mapEffect(self, (value) =>
    Effect.mapError(
      decodeParam(value),
      (error) => invalidValue(self, value, `Schema validation failed: ${error.message}`)
    ))
  return isCheckOnly(schema.ast) ? preservesValue(param) : param
})

// A scalar schema without an encoding only runs checks, so decoding returns its
// input unchanged. Composite and declared schemas may transform nested values.
const isCheckOnly = (ast: SchemaAST.AST): boolean =>
  ast.encoding === undefined && ast._tag !== "Arrays" && ast._tag !== "Objects" && ast._tag !== "Union" &&
  ast._tag !== "Suspend" && ast._tag !== "Declaration"

/**
 * Provides a fallback param to use if this param fails to parse.
 *
 * **Example** (Falling back to another parameter)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const config = Param.File(Param.flagKind, "config").pipe(
 *   Param.orElse(() => Param.String(Param.flagKind, "config-url"))
 * )
 * config.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const orElse: {
  <B, Kind extends ParamKind, R2 = never>(
    orElse: LazyArg<Param<Kind, B, R2>>
  ): <A, R>(self: Param<Kind, A, R>) => Param<Kind, A | B, R | R2>
  <Kind extends ParamKind, A, B, R = never, R2 = never>(
    self: Param<Kind, A, R>,
    orElse: LazyArg<Param<Kind, B, R2>>
  ): Param<Kind, A | B, R | R2>
} = dual(2, <Kind extends ParamKind, A, B, R, R2 = never>(
  self: Param<Kind, A, R>,
  orElse: LazyArg<Param<Kind, B, R2>>
) =>
  transform(
    self,
    (parse: Parse<A, R>, alternatives): Parse<A | B, R | R2> => (args: ParsedArgs) =>
      Effect.catch(parse(args), (error) => parseAlternative(alternatives[0]!() as Parse<B, R2>, args, error)),
    [orElse]
  ))

/**
 * Provides a fallback param and returns a `Result` indicating which param
 * succeeded.
 *
 * **Details**
 *
 * The original param's value is returned as `Result.succeed`, while the
 * fallback param's value is returned as `Result.fail`.
 *
 * **Example** (Returning fallback results)
 *
 * ```ts import.meta.vitest
 * import { Param } from "effect/cli"
 *
 * const configSource = Param.File(Param.flagKind, "config").pipe(
 *   Param.orElseResult(() => Param.String(Param.flagKind, "config-url"))
 * )
 * // Returns Result<string, string>
 * configSource.kind // => "flag"
 * ```
 *
 * @stability unstable
 * @category combinators
 * @since 4.0.0
 */
export const orElseResult: {
  <Kind extends ParamKind, B, R2 = never>(
    orElse: LazyArg<Param<Kind, B, R2>>
  ): <A, R>(self: Param<Kind, A, R>) => Param<Kind, Result.Result<A, B>, R | R2>
  <Kind extends ParamKind, A, B, R = never, R2 = never>(
    self: Param<Kind, A, R>,
    orElse: LazyArg<Param<Kind, B, R2>>
  ): Param<Kind, Result.Result<A, B>, R | R2>
} = dual(2, <Kind extends ParamKind, A, B, R, R2 = never>(
  self: Param<Kind, A, R>,
  orElse: LazyArg<Param<Kind, B, R2>>
) => {
  return transform(
    self,
    (parse: Parse<A, R>, alternatives): Parse<Result.Result<A, B>, R | R2> => (args: ParsedArgs) =>
      Effect.catch(
        Effect.map(parse(args), ([leftover, value]) => [leftover, Result.succeed(value)] as const),
        (error) =>
          Effect.map(
            parseAlternative(alternatives[0]!() as Parse<B, R2>, args, error),
            ([leftover, value]) => [leftover, Result.fail(value)] as const
          )
      ),
    [orElse]
  )
})

// =============================================================================
// Parsing Utilities
// =============================================================================

// Preserve the primary validation error so an absent alternate cannot trigger a default.
const parseAlternative = <A, R>(
  parse: Parse<A, R>,
  args: ParsedArgs,
  error: CliError.CliError
): ReturnType<Parse<A, R>> =>
  error._tag === "MissingOption" || error._tag === "MissingArgument"
    ? parse(args)
    : Effect.catchTag(parse(args), ["MissingOption", "MissingArgument"], () => Effect.fail(error))

const parsePositional: <A, R>(
  name: string,
  primitiveType: Primitive.Primitive<A, R>,
  args: ParsedArgs
) => Effect.Effect<
  readonly [leftover: ReadonlyArray<string>, value: A],
  CliError.CliError,
  Environment | R
> = Effect.fnUntraced(function*(name, primitiveType, args) {
  if (args.arguments.length === 0) {
    return yield* new CliError.MissingArgument({ argument: name })
  }

  const arg = args.arguments[0]
  const value = yield* Effect.mapError(
    primitiveType.parse(arg),
    (error) =>
      new CliError.InvalidValue({
        option: name,
        value: arg,
        expected: error,
        kind: "argument"
      })
  )

  return [args.arguments.slice(1), value] as const
})

const parseFlag: <A, R>(
  name: string,
  primitiveType: Primitive.Primitive<A, R>,
  args: ParsedArgs
) => Effect.Effect<
  readonly [remainingOperands: ReadonlyArray<string>, value: A],
  CliError.CliError,
  Environment | R
> = Effect.fnUntraced(function*(name, primitiveType, args) {
  const providedValues = args.flags[name]

  if (providedValues === undefined || providedValues.length === 0) {
    return yield* new CliError.MissingOption({ option: name })
  }

  if (providedValues.length > 1) {
    return yield* new CliError.InvalidValue({
      option: name,
      value: `${providedValues.length} occurrences`,
      expected: "at most 1 value",
      kind: "flag"
    })
  }

  const arg = providedValues[0]
  const value = yield* Effect.mapError(
    primitiveType.parse(arg),
    (error) =>
      new CliError.InvalidValue({
        option: name,
        value: arg,
        expected: error,
        kind: "flag"
      })
  )

  return [args.arguments, value] as const
})

const parsePositionalVariadic: <Kind extends ParamKind, A, R>(
  self: Param<Kind, A, R>,
  single: Single<Kind, A, R>,
  args: ParsedArgs,
  options?: VariadicParamOptions | undefined
) => Effect.Effect<
  readonly [remainingOperands: ReadonlyArray<string>, value: ReadonlyArray<A>],
  CliError.CliError,
  Environment | R
> = Effect.fnUntraced(function*<A, Kind extends ParamKind, R>(
  self: Param<Kind, A, R>,
  single: Single<Kind, A, R>,
  args: ParsedArgs,
  options?: VariadicParamOptions | undefined
) {
  const results: Array<A> = []
  const minValue = options?.min ?? 0
  const maxValue = options?.max ?? Number.POSITIVE_INFINITY

  let count = 0
  let currentArgs = args.arguments
  while (currentArgs.length > 0 && count < maxValue) {
    const [remainingArgs, value] = yield* self.parse({
      flags: args.flags,
      arguments: currentArgs
    })
    results.push(value)
    currentArgs = remainingArgs
    count++
  }

  if (count < minValue) {
    return yield* count === 0
      ? new CliError.MissingArgument({ argument: single.name })
      : new CliError.InvalidValue({
        option: single.name,
        value: `${count} values`,
        expected: `at least ${minValue} value${minValue === 1 ? "" : "s"}`,
        kind: single.kind
      })
  }

  return [currentArgs, results] as const
})

const parseOptionVariadic: <Kind extends ParamKind, A, R>(
  self: Param<Kind, A, R>,
  single: Single<Kind, A, R>,
  args: ParsedArgs,
  options?: VariadicParamOptions | undefined
) => Effect.Effect<
  readonly [remainingOperands: ReadonlyArray<string>, value: ReadonlyArray<A>],
  CliError.CliError,
  Environment | R
> = Effect.fnUntraced(function*<A, Kind extends ParamKind, R>(
  self: Param<Kind, A, R>,
  single: Single<Kind, A, R>,
  args: ParsedArgs,
  options?: VariadicParamOptions | undefined
) {
  const results: Array<A> = []
  const names = [single.name, ...single.aliases]
  const values = names.flatMap((name) => args.flags[name] ?? [])
  const count = values.length

  // Validate count constraints
  if (Predicate.isNotUndefined(options?.min) && count < options.min) {
    return yield* count === 0
      ? new CliError.MissingOption({ option: single.name })
      : new CliError.InvalidValue({
        option: single.name,
        value: `${count} occurrences`,
        expected: `at least ${options.min} value${options.min === 1 ? "" : "s"}`,
        kind: single.kind
      })
  }

  if (Predicate.isNotUndefined(options?.max) && count > options.max) {
    return yield* new CliError.InvalidValue({
      option: single.name,
      value: `${count} occurrences`,
      expected: `at most ${options.max} value${options.max === 1 ? "" : "s"}`,
      kind: single.kind
    })
  }

  // Parse each value individually
  for (const value of values) {
    const [, parsedValue] = yield* self.parse({
      flags: { [single.name]: [value] },
      arguments: []
    })
    results.push(parsedValue)
  }

  return [args.arguments, results] as const
})

type AnyParam<Kind extends ParamKind, A, R> =
  | Single<Kind, A, R>
  | Map<Kind, any, A, R>
  | Transform<Kind, any, A, R>
  | Optional<Kind, A, R>
  | Variadic<Kind, A, R>

/**
 * Type-safe param matcher that handles the unsafe casting internally.
 * This provides a clean API for pattern matching on param types while
 * maintaining type safety at the call site.
 */
const matchParam = <Kind extends ParamKind, A, Z, R>(
  param: Param<Kind, A, R>,
  patterns: {
    Single: (single: Single<Kind, A, R>) => Z
    Map: <X>(mapped: Map<Kind, X, A, R>) => Z
    Transform: <X>(mapped: Transform<Kind, X, A, R>) => Z
    Optional: <X>(optional: Optional<Kind, X, R>) => Z
    Variadic: <X>(variadic: Variadic<Kind, X, R>) => Z
  }
): Z => {
  const p = param as AnyParam<Kind, A, R>
  switch (p._tag) {
    case "Single":
      return patterns.Single(p)
    case "Map":
      return patterns.Map(p)
    case "Transform":
      return patterns.Transform(p)
    case "Optional":
      return patterns.Optional(p)
    case "Variadic":
      return patterns.Variadic(p)
  }
}

/**
 * Recursively transforms a param by applying a function to any `Single` nodes.
 * This is used internally by combinators like `withAlias` to traverse the param tree.
 */
const transformSingle = <Kind extends ParamKind, A, R>(
  param: Param<Kind, A, R>,
  f: <X>(single: Single<Kind, X, R>) => Single<Kind, X, R>
): Param<Kind, A, R> => {
  return matchParam(param, {
    Single: (single) => f(single),
    Map: (mapped) => map(transformSingle(mapped.param, f), mapped.f),
    Transform: (mapped) =>
      transform(
        transformSingle(mapped.param, f),
        mapped.f,
        mapped.alternatives.map((alternative) => () => transformSingle(alternative(), f)),
        mapped.fallback
      ),
    Optional: (p) => optional(transformSingle(p.param, f)) as Param<Kind, A, R>,
    Variadic: (p) =>
      variadic(transformSingle(p.param, f), {
        min: Option.getOrUndefined(p.min),
        max: Option.getOrUndefined(p.max)
      }) as Param<Kind, A, R>
  })
}

/**
 * Extracts all Single params from a potentially nested param structure.
 * This handles all param combinators including Map, Transform, Optional, and Variadic.
 *
 * @internal
 */
export const extractSingleParams = <Kind extends ParamKind, A, R = never>(
  param: Param<Kind, A, R>
): Array<Single<Kind, unknown, R>> => {
  return matchParam(param, {
    Single: (single) => [single as Single<Kind, unknown, R>],
    Map: (mapped) => extractSingleParams(mapped.param),
    Transform: (mapped) => [
      ...extractSingleParams(mapped.param),
      ...mapped.alternatives.flatMap((alternative) => extractSingleParams(alternative()))
    ],
    Optional: (optional) => extractSingleParams(optional.param),
    Variadic: (variadic) => extractSingleParams(variadic.param)
  })
}

/**
 * `Transform` functions, built by `filter` and check-only `withSchema`,
 * that return their input unchanged. Tracked by function so the mark survives
 * `transformSingle`, which rebuilds nodes but reuses `f`.
 */
const valuePreserving = new WeakSet<Function>()

const preservesValue = <P>(param: P): P => {
  valuePreserving.add((param as Transform<ParamKind, unknown, unknown>).f)
  return param
}

/**
 * One `Single` parameter together with the facts derived from the combinators
 * on the path from the parameter's root down to it.
 *
 * @internal
 */
export interface ParamEntry {
  readonly single: Single<ParamKind, unknown>
  /** Whether parsing fails when this entry is absent and no fallback on its own path supplies a value. */
  readonly required: boolean
  /** Fallbacks on this entry's own path, innermost combinator first. */
  readonly fallbacks: ReadonlyArray<Fallback>
  readonly variadic: { readonly min: number | undefined; readonly max: number | undefined } | undefined
  /**
   * The static `withDefault` value used when this entry is absent, if it is
   * a value the primitive itself could produce. Empty when an effectful
   * default or `optional` handles absence first, when the default belongs to
   * an `orElse` composition rather than to this alternative, when it sits
   * beneath a variadic, when a zero-minimum variadic means absence never
   * reaches it, or when a value-changing `map`, `mapEffect`, `filterMap` or
   * schema sits between it and the primitive.
   */
  readonly staticDefault: Option.Option<unknown>
}

interface EntryState {
  readonly omittable: boolean
  /** Outermost first; reversed into consult order when an entry is emitted. */
  readonly fallbacks: ReadonlyArray<Fallback>
  readonly variadic: ParamEntry["variadic"]
  readonly staticDefault: Option.Option<unknown>
  /** Whether an earlier `orElse` branch always succeeds when absent. */
  readonly shadowed: boolean
}

/**
 * What parsing a param does when none of its flags or arguments are supplied:
 * report them missing, always succeed, or possibly fail with another error,
 * as effectful defaults, `Config` and prompt fallbacks, filters and effectful
 * transforms may.
 */
type Absence = "missing" | "succeeds" | "fallible"

/**
 * Walks a param from its root to each `Single`, in `extractSingleParams`
 * order. A combinator applied outside an `orElse` applies to every
 * alternative; one applied inside a branch applies to that branch only.
 * Combinators beneath a variadic describe each item and do not change the
 * entry's omission facts.
 *
 * Each node is visited once. The walk returns the node's {@link Absence}
 * so that `orElse` can tell when a branch always succeeds on absence, which
 * makes the defaults of later branches unreachable.
 *
 * @internal
 */
export const collectEntries = (param: Any): Array<ParamEntry> => {
  const entries: Array<ParamEntry> = []
  const visit = (node: Any, state: EntryState): Absence => {
    switch (node._tag) {
      case "Single": {
        entries.push({
          single: node as Single<ParamKind, unknown>,
          required: !state.omittable,
          fallbacks: [...state.fallbacks].reverse(),
          variadic: state.variadic,
          staticDefault: state.staticDefault
        })
        return "missing"
      }
      case "Map":
        return visit((node as Map<ParamKind, unknown, unknown>).param, withoutDefault(state))
      case "Transform": {
        const transform = node as Transform<ParamKind, unknown, unknown>
        const fallback = transform.fallback
        let inner: Any = transform.param
        let next = state
        if (fallback !== undefined) {
          if (state.variadic === undefined) {
            next = { ...next, fallbacks: [...next.fallbacks, fallback] }
            // Inner handlers are consulted first, so each one replaces the
            // default seen so far. `withDefault` wraps its own `optional`,
            // which must not count as an inner handler.
            if (fallback._tag === "Default" || fallback._tag === "DefaultEffect") {
              next = {
                ...next,
                staticDefault: fallback._tag === "Default" && !next.shadowed
                  ? Option.some(fallback.value)
                  : Option.none()
              }
              if (inner._tag === "Optional") {
                inner = (inner as Optional<ParamKind, unknown>).param
                next = { ...next, omittable: true }
              }
            }
          }
          const absence = visit(inner, next)
          if (absence !== "missing") return absence
          // A static default always succeeds; effectful defaults, `Config` and
          // prompts may fail or still report the value as missing.
          return fallback._tag === "Default" ? "succeeds" : "fallible"
        }
        if (transform.alternatives.length === 0) {
          // `mapEffect`, `filterMap` and transforming schemas may change the
          // value, and every such transform may reject it.
          if (!valuePreserving.has(transform.f)) next = withoutDefault(next)
          const absence = visit(inner, next)
          return absence === "succeeds" ? "fallible" : absence
        }
        // A default for an `orElse` composition is not the default of any
        // single alternative.
        next = withoutDefault(next)
        let absence = visit(inner, next)
        // An alternative is parsed only after an earlier branch fails, so
        // once a branch always succeeds on absence, later defaults never apply.
        for (const alternative of transform.alternatives) {
          const alternativeAbsence = visit(
            alternative(),
            absence === "succeeds" && !next.shadowed ? { ...next, shadowed: true } : next
          )
          absence = absence === "succeeds" || alternativeAbsence === "succeeds"
            ? "succeeds"
            : absence === "missing"
            ? alternativeAbsence
            : "fallible"
        }
        return absence
      }
      case "Optional": {
        const optional = node as Optional<ParamKind, unknown>
        const absence = visit(
          optional.param,
          state.variadic !== undefined ? state : { ...state, omittable: true, staticDefault: Option.none() }
        )
        return absence === "missing" ? "succeeds" : absence
      }
      case "Variadic": {
        const variadic = node as Variadic<ParamKind, unknown>
        const min = Option.getOrUndefined(variadic.min)
        const acceptsNone = min === undefined || min <= 0
        visit(
          variadic.param,
          state.variadic !== undefined ? state : {
            ...state,
            omittable: state.omittable || acceptsNone,
            // Absence parses as an empty array, so an outer default never applies.
            staticDefault: acceptsNone ? Option.none() : state.staticDefault,
            variadic: { min, max: Option.getOrUndefined(variadic.max) }
          }
        )
        return acceptsNone ? "succeeds" : "missing"
      }
    }
  }
  visit(param, {
    omittable: false,
    fallbacks: [],
    variadic: undefined,
    staticDefault: Option.none(),
    shadowed: false
  })
  return entries
}

const withoutDefault = (state: EntryState): EntryState =>
  Option.isSome(state.staticDefault) ? { ...state, staticDefault: Option.none() } : state

/**
 * Alternative parameters do not identify the selected flag or argument for error reporting.
 */
const invalidValue = <Kind extends ParamKind, A, R>(
  self: Param<Kind, A, R>,
  value: unknown,
  expected: string
): CliError.InvalidValue | CliError.ValidationError => {
  const singles = extractSingleParams(self)
  if (singles.length !== 1) {
    return new CliError.ValidationError({ message: expected })
  }
  return new CliError.InvalidValue({
    option: singles[0].name,
    value: globalThis.String(value),
    expected,
    kind: singles[0].kind
  })
}

/**
 * Gets the underlying Single param from a potentially nested param structure.
 * Throws an error if there are no singles or multiple singles found.
 *
 * @internal
 */
export const getUnderlyingSingleOrThrow = <Kind extends ParamKind, A, R = never>(
  param: Param<Kind, A, R>
): Single<Kind, A, R> => {
  const singles = extractSingleParams(param)

  if (singles.length === 0) {
    throw new Error("No Single param found in param structure")
  }

  if (singles.length > 1) {
    throw new Error(
      `Multiple Single params found: ${singles.map((s) => s.name).join(", ")}`
    )
  }

  return singles[0] as Single<Kind, A, R>
}

/**
 * Structural facts about a param, gathered by traversing its combinator nodes.
 *
 * @internal
 */
export interface ParamMetadata {
  readonly isOptional: boolean
  readonly isVariadic: boolean
  readonly variadicMin: Option.Option<number>
  readonly variadicMax: Option.Option<number>
  /**
   * Whether parsing fails when the parameter is absent and no fallback
   * supplies a value: an `optional` wrapper or a zero-minimum variadic makes
   * a param not required. Help additionally never displays boolean flags as
   * required; that is a rendering choice, not a parsing one.
   */
  readonly isRequired: boolean
}

/**
 * Gets param metadata by traversing the structure.
 *
 * @internal
 */
export const getParamMetadata = <Kind extends ParamKind, A, R = never>(param: Param<Kind, A, R>): ParamMetadata => {
  const metadata = collectParamMetadata(param)
  return {
    ...metadata,
    isRequired: !metadata.isOptional &&
      (!metadata.isVariadic || Option.exists(metadata.variadicMin, (min) => min > 0))
  }
}

const collectParamMetadata = <Kind extends ParamKind, A, R>(
  param: Param<Kind, A, R>
): Omit<ParamMetadata, "isRequired"> =>
  matchParam(param, {
    Single: () => ({
      isOptional: false,
      isVariadic: false,
      variadicMin: Option.none(),
      variadicMax: Option.none()
    }),
    Map: (mapped) => collectParamMetadata(mapped.param),
    Transform: (mapped) => collectParamMetadata(mapped.param),
    Optional: (optional) => ({
      ...collectParamMetadata(optional.param),
      isOptional: true
    }),
    Variadic: (variadic) => ({
      ...collectParamMetadata(variadic.param),
      isVariadic: true,
      variadicMin: variadic.min,
      variadicMax: variadic.max
    })
  })
