/**
 * CommandDescriptor — pure-data representation of a command tree for
 * shell completion generation.
 *
 * @internal
 */
import * as Option from "../../../Option.ts"
import type { Command } from "../../Command.ts"
import type * as Completions from "../../Completions.ts"
import type * as GlobalFlag from "../../GlobalFlag.ts"
import * as Param from "../../Param.ts"
import * as Primitive from "../../Primitive.ts"
import { toImpl } from "../command.ts"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const toFlagType = (single: Param.Single<"flag", unknown>): Completions.FlagType => {
  const tag = single.primitiveType._tag
  switch (tag) {
    case "Boolean":
      return { _tag: "Boolean" }
    case "Int":
      return { _tag: "Int" }
    case "Finite":
      return { _tag: "Finite" }
    case "Date":
      return { _tag: "Date" }
    case "Choice": {
      const keys = Primitive.getChoiceKeys(single.primitiveType)
      return { _tag: "Choice", values: keys ?? [] }
    }
    case "Path":
      return { _tag: "Path", pathType: Primitive.getPathType(single.primitiveType) ?? "either" }
    case "FileText":
    case "FileParse":
    case "FileSchema":
      return { _tag: "Path", pathType: "file" }
    default:
      return { _tag: "String" }
  }
}

const toArgumentType = (single: Param.Single<"argument", unknown>): Completions.ArgumentType => {
  const tag = single.primitiveType._tag
  switch (tag) {
    case "Int":
      return { _tag: "Int" }
    case "Finite":
      return { _tag: "Finite" }
    case "Date":
      return { _tag: "Date" }
    case "Choice": {
      const keys = Primitive.getChoiceKeys(single.primitiveType)
      return { _tag: "Choice", values: keys ?? [] }
    }
    case "Path":
      return { _tag: "Path", pathType: Primitive.getPathType(single.primitiveType) ?? "either" }
    case "FileText":
    case "FileParse":
    case "FileSchema":
      return { _tag: "Path", pathType: "file" }
    default:
      return { _tag: "String" }
  }
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

type FlagParam =
  | Param.Single<"flag", unknown>
  | Param.Map<"flag", unknown, unknown>
  | Param.Transform<"flag", unknown, unknown>
  | Param.Optional<"flag", unknown>
  | Param.Variadic<"flag", unknown>

/**
 * Pairs each single flag with whether it can be repeated. The outermost
 * variadic decides, and each `orElse` alternative is resolved separately.
 */
const repeatableSingles = (
  param: Param.Param<"flag", unknown>,
  repeatable?: boolean
): Array<readonly [Param.Single<"flag", unknown>, boolean]> => {
  const p = param as FlagParam
  switch (p._tag) {
    case "Single":
      return [[p, repeatable === true]]
    case "Map":
    case "Optional":
      return repeatableSingles(p.param, repeatable)
    case "Transform":
      return [
        ...repeatableSingles(p.param, repeatable),
        ...p.alternatives.flatMap((alternative) => repeatableSingles(alternative(), repeatable))
      ]
    case "Variadic":
      return repeatableSingles(p.param, repeatable ?? !Option.exists(p.max, (max) => max <= 1))
  }
}

const dedupeGlobalFlags = (
  flags: ReadonlyArray<GlobalFlag.GlobalFlag<any>>
): ReadonlyArray<GlobalFlag.GlobalFlag<any>> => {
  const seen = new Set<GlobalFlag.GlobalFlag<any>>()
  const deduped: Array<GlobalFlag.GlobalFlag<any>> = []
  for (const flag of flags) {
    if (seen.has(flag)) continue
    seen.add(flag)
    deduped.push(flag)
  }
  return deduped
}

/**
 * @internal
 */
export const fromCommand = (
  cmd: Command.Any,
  inheritedFlags: ReadonlyArray<Param.AnyFlag> = [],
  globalFlags: ReadonlyArray<GlobalFlag.GlobalFlag<any>> = []
): Completions.CommandDescriptor => {
  const impl = toImpl(cmd)
  const config = impl.config
  const activeGlobalFlags = dedupeGlobalFlags([...globalFlags, ...impl.globalFlags])

  const flags: Array<Completions.FlagDescriptor> = []
  const seenLong = new Set<string>()
  const seenShort = new Set<string>()

  const recordDirect = (spelling: string): void => {
    seenLong.add(spelling)
    if (spelling.length === 1) {
      seenShort.add(spelling)
    }
  }

  const addFlag = (
    single: Param.Single<"flag", unknown>,
    repeatable: boolean,
    isLocal: boolean
  ): void => {
    const rawNegation = single.primitiveType._tag !== "Boolean" || single.negation === false
      ? undefined
      : single.negation ?? `no-${single.name}`

    if (isLocal) {
      recordDirect(single.name)
      for (const alias of single.aliases) {
        recordDirect(alias)
      }
      if (rawNegation !== undefined) {
        seenLong.add(rawNegation)
      }
      // Omit hidden flags from completion scripts after recording the spellings
      // they occupy so globals do not advertise forms the parser consumes locally.
      if (single.hidden) return
      flags.push({
        name: single.name,
        aliases: single.aliases,
        description: Option.getOrUndefined(single.description),
        type: toFlagType(single),
        optionalValue: single.optionalValue !== undefined,
        repeatable,
        negation: single.negation
      })
      return
    }

    const availablePositive: Array<{ readonly spelling: string; readonly short: boolean }> = []
    if (!seenLong.has(single.name)) {
      recordDirect(single.name)
      availablePositive.push({ spelling: single.name, short: false })
    }
    for (const alias of single.aliases) {
      const isShort = alias.length === 1
      if (isShort ? seenShort.has(alias) : seenLong.has(alias)) continue
      recordDirect(alias)
      availablePositive.push({ spelling: alias, short: isShort })
    }
    const availableNegation = rawNegation !== undefined && !seenLong.has(rawNegation)
      ? rawNegation
      : undefined
    if (availableNegation !== undefined) {
      seenLong.add(availableNegation)
    }

    if (single.hidden) return

    if (availablePositive.length === 0) {
      if (availableNegation === undefined) return
      flags.push({
        name: availableNegation,
        aliases: [],
        description: Option.isSome(single.description) ? `Disable ${single.name}` : undefined,
        type: { _tag: "Boolean" },
        optionalValue: false,
        repeatable,
        negation: false
      })
      return
    }

    const [primary, ...rest] = availablePositive
    const negation = availableNegation === undefined
      ? (rawNegation === undefined ? single.negation : false)
      : primary.spelling === single.name && !primary.short
      ? single.negation
      : availableNegation

    flags.push({
      name: primary.spelling,
      aliases: rest.map((entry) => entry.spelling),
      description: Option.getOrUndefined(single.description),
      type: toFlagType(single),
      optionalValue: single.optionalValue !== undefined,
      repeatable,
      negation,
      ...(primary.short ? { short: true } : {})
    })
  }

  // Match help's precedence: local flags first, then ancestors root to leaf,
  // then active global flags (built-ins ahead of declarations).
  for (const flag of config.flags) {
    for (const [single, repeatable] of repeatableSingles(flag)) {
      addFlag(single, repeatable, true)
    }
  }
  for (const flag of inheritedFlags) {
    for (const [single, repeatable] of repeatableSingles(flag)) {
      addFlag(single, repeatable, false)
    }
  }
  for (const globalFlag of activeGlobalFlags) {
    for (const [single, repeatable] of repeatableSingles(globalFlag.flag)) {
      addFlag(single, repeatable, false)
    }
  }

  const args: Array<Completions.ArgumentDescriptor> = []
  for (const arg of config.arguments) {
    const singles = Param.extractSingleParams(arg)
    const metadata = Param.getParamMetadata(arg)
    for (const single of singles) {
      if (single.kind !== "argument") continue
      args.push({
        name: single.name,
        description: Option.getOrUndefined(single.description),
        required: !metadata.isOptional &&
          (!metadata.isVariadic || Option.exists(metadata.variadicMin, (min) => min > 0)),
        variadic: metadata.isVariadic,
        type: toArgumentType(single as Param.Single<"argument", unknown>)
      })
    }
  }

  const subcommands: Array<Completions.CommandDescriptor> = []
  const sharedFlags = [...inheritedFlags, ...impl.contextConfig.flags]
  for (const group of cmd.subcommands) {
    for (const subcommand of group.commands) {
      // Omit unlisted subcommands from completion scripts so tab-completion in
      // the shell does not advertise commands that are absent from --help.
      if (subcommand.unlisted) continue
      const descriptor = fromCommand(subcommand, sharedFlags, activeGlobalFlags)
      subcommands.push(descriptor)
      if (subcommand.alias && subcommand.alias !== subcommand.name) {
        subcommands.push({ ...descriptor, name: subcommand.alias })
      }
    }
  }

  return {
    name: cmd.name,
    description: cmd.shortDescription ?? cmd.description,
    flags,
    arguments: args,
    subcommands
  }
}

/**
 * Formats a flag's primary name with `-` when `flag.short` is `true` and `--`
 * otherwise.
 *
 * @internal
 */
export const primaryFlagForm = (flag: Completions.FlagDescriptor): string =>
  flag.short === true ? `-${flag.name}` : `--${flag.name}`

/**
 * Formats a flag alias with `-` for single-character aliases and `--` for
 * longer aliases.
 *
 * @internal
 */
export const aliasForm = (alias: string): string => alias.length === 1 ? `-${alias}` : `--${alias}`

/**
 * Whether the flag reads its value from the next word.
 *
 * @internal
 */
export const takesSeparateValue = (flag: Completions.FlagDescriptor): boolean =>
  flag.type._tag !== "Boolean" && flag.optionalValue !== true

/**
 * Long name that sets a boolean flag to `false`, or `undefined` when the flag
 * has no negated form.
 *
 * @internal
 */
export const negatedName = (flag: Completions.FlagDescriptor): string | undefined =>
  flag.type._tag !== "Boolean" || flag.negation === false
    ? undefined
    : flag.negation ?? (flag.short === true ? undefined : `no-${flag.name}`)
