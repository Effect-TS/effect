/**
 * Help Documentation
 * ================
 *
 * Internal helpers for generating help documentation.
 * Extracted from command.ts to avoid circular dependencies.
 */
import * as Effect from "../../Effect.ts"
import * as Option from "../../Option.ts"
import type { Command } from "../Command.ts"
import type * as GlobalFlag from "../GlobalFlag.ts"
import type { FlagDoc, HelpDoc } from "../HelpDoc.ts"
import * as Param from "../Param.ts"
import { toFlagDoc, toImpl } from "./command.ts"

/** @internal */
export const dedupeGlobalFlags = <R>(
  flags: ReadonlyArray<GlobalFlag.GlobalFlag<any, R>>
): ReadonlyArray<GlobalFlag.GlobalFlag<any, R>> => {
  const seen = new Set<GlobalFlag.GlobalFlag<any, R>>()
  const deduped: Array<GlobalFlag.GlobalFlag<any, R>> = []
  for (const flag of flags) {
    if (seen.has(flag)) {
      continue
    }
    seen.add(flag)
    deduped.push(flag)
  }
  return deduped
}

/**
 * Returns the resolved command lineage for the provided path.
 * Includes the root command as the first element.
 */
export const getCommandsForCommandPath = <Name extends string, Input, E, R, ContextInput, RParse>(
  command: Command<Name, Input, ContextInput, E, R, RParse>,
  commandPath: ReadonlyArray<string>
): ReadonlyArray<Command.Any> => {
  const commands: Array<Command.Any> = [command]
  let currentCommand: Command.Any = command

  for (let i = 1; i < commandPath.length; i++) {
    const subcommandName = commandPath[i]
    let subcommand: Command.Any | undefined = undefined

    for (const group of currentCommand.subcommands) {
      subcommand = group.commands.find((sub) => sub.name === subcommandName)
      if (subcommand) {
        break
      }
    }

    if (!subcommand) {
      break
    }

    commands.push(subcommand)
    currentCommand = subcommand
  }

  return commands
}

/**
 * Returns active global flags for a command path.
 * Built-ins are prepended and declarations are collected root -> leaf.
 */
export const getGlobalFlagsForCommandPath = <Name extends string, Input, E, R, ContextInput, RParse>(
  command: Command<Name, Input, ContextInput, E, R, RParse>,
  commandPath: ReadonlyArray<string>,
  builtIns: ReadonlyArray<GlobalFlag.GlobalFlag<any, RParse>>
): ReadonlyArray<GlobalFlag.GlobalFlag<any, RParse>> => {
  const commands = getCommandsForCommandPath(command, commandPath)
  const declared = commands.flatMap((current) => toImpl(current).globalFlags)
  return dedupeGlobalFlags([
    ...builtIns,
    ...declared
  ])
}

const collectDeclaredGlobalFlags = (command: Command.Any): ReadonlyArray<GlobalFlag.GlobalFlag<any, unknown>> => {
  const collected: Array<GlobalFlag.GlobalFlag<any, unknown>> = []

  const visit = (current: Command.Any): void => {
    const impl = toImpl(current)
    for (const flag of impl.globalFlags) {
      collected.push(flag)
    }
    for (const group of current.subcommands) {
      for (const subcommand of group.commands) {
        visit(subcommand)
      }
    }
  }

  visit(command)
  return dedupeGlobalFlags(collected)
}

const getInheritedFlagsForCommandPath = (
  commands: ReadonlyArray<Command.Any>,
  currentFlags: ReadonlyArray<FlagDoc>
): ReadonlyArray<FlagDoc> => {
  if (commands.length <= 1) {
    return []
  }

  const seen = new Set(currentFlags.map((flag) => flag.name))
  const inheritedFlags: Array<FlagDoc> = []

  for (const ancestor of commands.slice(0, -1)) {
    const ancestorImpl = toImpl(ancestor)
    for (const flag of ancestorImpl.contextConfig.flags) {
      const metadata = Param.getParamMetadata(flag)
      for (const entry of Param.collectEntries(flag)) {
        const { single } = entry
        if (seen.has(single.name)) {
          continue
        }
        if (single.hidden) {
          continue
        }
        seen.add(single.name)
        inheritedFlags.push(toFlagDoc(entry, metadata))
      }
    }
  }

  return inheritedFlags
}

/**
 * Returns all global flags declared in a command tree.
 * Built-ins are prepended and command declarations are deduplicated by identity.
 */
export const getGlobalFlagsForCommandTree = (
  command: Command.Any,
  builtIns: ReadonlyArray<GlobalFlag.GlobalFlag<any, unknown>>
): ReadonlyArray<GlobalFlag.GlobalFlag<any, unknown>> =>
  dedupeGlobalFlags([
    ...builtIns,
    ...collectDeclaredGlobalFlags(command)
  ])

/**
 * Helper function to get help documentation for a specific command path.
 * Navigates through the command hierarchy to find the right command.
 * Reads active global flags for the path and includes them in the help doc.
 */
export const getHelpForCommandPath = <Name extends string, Input, E, R, ContextInput, RParse>(
  command: Command<Name, Input, ContextInput, E, R, RParse>,
  commandPath: ReadonlyArray<string>,
  builtIns: ReadonlyArray<GlobalFlag.GlobalFlag<any, RParse>>
): Effect.Effect<HelpDoc, never, never> =>
  Effect.gen(function*() {
    const commands = getCommandsForCommandPath(command, commandPath)
    const currentCommand = commands.length > 0 ? commands[commands.length - 1] : command

    const baseDoc = toImpl(currentCommand).buildHelpDoc(commandPath)

    const inheritedFlags = getInheritedFlagsForCommandPath(commands, baseDoc.flags)

    const flags = getGlobalFlagsForCommandPath(command, commandPath, builtIns)
    const globalFlagDocs: Array<FlagDoc> = []
    for (const flag of flags) {
      const metadata = Param.getParamMetadata(flag.flag)
      for (const entry of Param.collectEntries(flag.flag)) {
        // Same rule as command-local flags: hidden globals are still parsed
        // and still trigger their handlers, they just don't appear under
        // "GLOBAL FLAGS" in --help.
        if (entry.single.hidden) continue
        globalFlagDocs.push({
          // An Action runs only when present, so its default never applies.
          ...toFlagDoc(flag._tag === "Action" ? { ...entry, staticDefault: Option.none() } : entry, metadata),
          required: false
        })
      }
    }

    // Globals accumulate along the path, so the deepest declaring scope lists them all.
    let scopeLength = 1
    for (let i = commands.length - 1; i > 0; i--) {
      if (toImpl(commands[i]).globalFlags.length > 0) {
        scopeLength = i + 1
        break
      }
    }

    return {
      ...baseDoc,
      inheritedFlags,
      globalFlags: globalFlagDocs,
      globalFlagsScope: commandPath.slice(0, scopeLength),
      commandPath
    }
  })
