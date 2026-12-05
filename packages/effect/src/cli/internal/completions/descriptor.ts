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
import { getGlobalFlagsForCommandTree } from "../help.ts"
import * as Parser from "../parser.ts"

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

const resolveInRegistries = (
  token: Parser.FlagToken,
  registries: ReadonlyArray<Parser.FlagRegistry>
): Parser.ResolvedFlag | undefined => {
  for (const registry of registries) {
    const resolved = Parser.resolveFlag(token, registry)
    if (resolved !== undefined) return resolved
  }
  return undefined
}

const rawNegationOf = (single: Param.Single<"flag", unknown>): string | undefined =>
  single.primitiveType._tag !== "Boolean" || single.negation === false
    ? undefined
    : single.negation ?? `no-${single.name}`

const buildResolvedFlag = (
  single: Param.Single<"flag", unknown>,
  repeatable: boolean,
  registries: ReadonlyArray<Parser.FlagRegistry>
): Completions.FlagDescriptor | undefined => {
  if (single.hidden) return undefined

  const owns = (token: Parser.FlagToken, negated: boolean): boolean => {
    const resolved = resolveInRegistries(token, registries)
    return resolved !== undefined && resolved.param === single && resolved.negated === negated
  }

  const availablePositive: Array<{ readonly spelling: string; readonly short: boolean }> = []
  if (owns({ _tag: "LongOption", name: single.name, raw: `--${single.name}` }, false)) {
    availablePositive.push({ spelling: single.name, short: false })
  }
  for (const alias of single.aliases) {
    const isShort = alias.length === 1
    const token: Parser.FlagToken = isShort
      ? { _tag: "ShortOption", flag: alias, raw: `-${alias}` }
      : { _tag: "LongOption", name: alias, raw: `--${alias}` }
    if (owns(token, false)) {
      availablePositive.push({ spelling: alias, short: isShort })
    }
  }

  const rawNegation = rawNegationOf(single)
  const availableNegation =
    rawNegation !== undefined && owns({ _tag: "LongOption", name: rawNegation, raw: `--${rawNegation}` }, true)
      ? rawNegation
      : undefined

  if (availablePositive.length === 0) {
    if (availableNegation === undefined) return undefined
    return {
      name: availableNegation,
      aliases: [],
      description: Option.isSome(single.description) ? `Disable ${single.name}` : undefined,
      type: { _tag: "Boolean" },
      optionalValue: false,
      repeatable,
      negation: false
    }
  }

  const [primary, ...rest] = availablePositive
  const negation = availableNegation === undefined
    ? (rawNegation === undefined ? single.negation : false)
    : primary.spelling === single.name && !primary.short
    ? single.negation
    : availableNegation

  return {
    name: primary.spelling,
    aliases: rest.map((alias) => alias.spelling),
    description: Option.getOrUndefined(single.description),
    type: toFlagType(single),
    optionalValue: single.optionalValue !== undefined,
    repeatable,
    negation,
    ...(primary.short ? { short: true } : {})
  }
}

type FlagEntries = ReadonlyArray<readonly [Param.Single<"flag", unknown>, boolean]>

interface AncestorScope {
  readonly entries: FlagEntries
  readonly registry: Parser.FlagRegistry
}

interface GlobalScope {
  // Extracted once per flag: `orElse` alternatives build new params on every
  // call, and registry resolution matches params by identity.
  readonly entries: ReadonlyMap<GlobalFlag.GlobalFlag<any>, FlagEntries>
  readonly registry: Parser.FlagRegistry
}

const buildDescriptor = (
  cmd: Command.Any,
  ancestorScopes: ReadonlyArray<AncestorScope>,
  globalFlags: ReadonlyArray<GlobalFlag.GlobalFlag<any>>,
  globalScope: GlobalScope
): Completions.CommandDescriptor => {
  const impl = toImpl(cmd)
  const config = impl.config
  const activeGlobalFlags = dedupeGlobalFlags([...globalFlags, ...impl.globalFlags])

  const localEntries = config.flags.flatMap((flag) => repeatableSingles(flag))
  const localRegistry = Parser.createFlagRegistry(localEntries.map(([single]) => single))
  const ancestorRegistries = ancestorScopes.map((scope) => scope.registry)

  const flags: Array<Completions.FlagDescriptor> = []

  // Match help's display order: local flags first, then ancestors root to leaf,
  // then active global flags (built-ins ahead of declarations).
  const localRegistries = [...ancestorRegistries, localRegistry]
  for (const [single, repeatable] of localEntries) {
    const descriptor = buildResolvedFlag(single, repeatable, localRegistries)
    if (descriptor !== undefined) flags.push(descriptor)
  }

  for (let i = 0; i < ancestorScopes.length; i++) {
    const scopeRegistries = ancestorRegistries.slice(0, i + 1)
    for (const [single, repeatable] of ancestorScopes[i].entries) {
      const descriptor = buildResolvedFlag(single, repeatable, scopeRegistries)
      if (descriptor !== undefined) flags.push(descriptor)
    }
  }

  const globalRegistries = [...ancestorRegistries, localRegistry, globalScope.registry]
  for (const globalFlag of activeGlobalFlags) {
    for (const [single, repeatable] of globalScope.entries.get(globalFlag)!) {
      const descriptor = buildResolvedFlag(single, repeatable, globalRegistries)
      if (descriptor !== undefined) flags.push(descriptor)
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
  const ownSharedEntries = impl.contextConfig.flags.flatMap((flag) => repeatableSingles(flag))
  const childAncestorScopes: ReadonlyArray<AncestorScope> = ownSharedEntries.length > 0
    ? [
      ...ancestorScopes,
      {
        entries: ownSharedEntries,
        registry: Parser.createFlagRegistry(ownSharedEntries.map(([single]) => single))
      }
    ]
    : ancestorScopes
  for (const group of cmd.subcommands) {
    for (const subcommand of group.commands) {
      // Omit unlisted subcommands from completion scripts so tab-completion in
      // the shell does not advertise commands that are absent from --help.
      if (subcommand.unlisted) continue
      const descriptor = buildDescriptor(subcommand, childAncestorScopes, activeGlobalFlags, globalScope)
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
 * @internal
 */
export const fromCommand = (
  cmd: Command.Any,
  builtIns: ReadonlyArray<GlobalFlag.GlobalFlag<any>> = []
): Completions.CommandDescriptor => {
  const entries = new Map(
    getGlobalFlagsForCommandTree(cmd, builtIns).map((flag) => [flag, repeatableSingles(flag.flag)] as const)
  )
  const registry = Parser.createFlagRegistry(
    [...entries.values()].flatMap((flagEntries) => flagEntries.map(([single]) => single))
  )
  return buildDescriptor(cmd, [], builtIns, { entries, registry })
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
