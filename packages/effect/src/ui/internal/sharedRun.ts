import * as Cause from "../../Cause.ts"
import type * as Component from "../Component.ts"
import * as View from "../View.ts"
import { sharedEqual } from "./equal.ts"
import * as Kernel from "./kernel.ts"
import { keyOf, noReports, providerValue, readsOf } from "./shared.ts"

type Inst = Kernel.Instance

/** @internal */
export interface Providing extends Kernel.Provided {
  source?: Component.SharedKey.Any | undefined
  value: unknown
  readonly readers: Set<Inst>
  seq: number | undefined | void
  round: boolean
}

/** @internal */
export interface Reading {
  readonly providers: Map<Component.SharedKey.Any, Inst>
  readonly seen: Map<Inst, unknown>
  /** Immutable until a rebind. Updates can reuse the same source numbers. */
  sources?: Readonly<Record<string, number>> | undefined
}

interface Shared {
  readonly providers: Map<string, Set<Inst>>
  readonly readers: Set<Inst>
  readonly hidden: WeakSet<Inst>
  readonly rounds: Array<Inst>
  readonly due: Set<Inst>
  readonly passes: Map<Inst, number>
  readonly sends: Map<Inst, number>
}

const max = 100

const sharedOf = (tree: Kernel.Tree): Shared => {
  let shared = tree.shared as Shared | undefined
  if (shared === undefined) {
    const made: Shared = shared = {
      providers: new Map(),
      readers: new Set(),
      hidden: new WeakSet(),
      rounds: [],
      due: new Set(),
      passes: new Map(),
      sends: new Map()
    }
    tree.shared = made
    const work = tree.work
    tree.work = (idle) => work?.(idle) === true || run(made, idle)
    const told = tree.drawn
    tree.drawn = (kept, drawn) => {
      told?.(kept, drawn)
      for (const reader of made.readers) {
        if (reader.failure !== undefined || !within(reader, kept)) continue
        if (drawn) made.hidden.delete(reader)
        else made.hidden.add(reader)
        if (!drawn || bindAll(reader)) report(reader)
      }
    }
  }
  return shared
}

const run = (shared: Shared, idle: boolean): boolean => {
  if (shared.rounds.length > 0) {
    for (const provider of shared.rounds.splice(0)) round(provider)
    return true
  }
  if (!idle) return false
  if (shared.due.size > 0) {
    for (const provider of Array.from(shared.due)) {
      shared.due.delete(provider)
      collect(provider)
    }
    return true
  }
  shared.passes.clear()
  shared.sends.clear()
  return false
}

const fail = (
  inst: Inst,
  where: Kernel.FailedIn,
  error: unknown,
  name?: string
) => Kernel.fail(inst, where, Cause.die(error), undefined, undefined, name)

const definitionOf = (inst: Inst): Component.Definition.Any => (inst.component as unknown as Component.Any).definition

const within = (inst: Inst, top: Inst): boolean => {
  for (let at: Inst | undefined = inst; at !== undefined; at = at.parent) {
    if (at === top) return true
  }
  return false
}

/**
 * Where the readers of `provider` are: below it, or for a hosted provider below its host, the host included.
 *
 * @internal
 */
export const readersPrefix = (provider: Inst): string => (provider.scope ?? provider.path) + "/"

// Slot paths are prefixes of the reader's path, so searching its prefixes longest first finds the nearest provider.
// A remount starts before the old instance closes, so at one prefix the later provider at the same path wins, and
// providers at the reader's own path are skipped.
const above = (
  inst: Inst,
  test: (provider: Inst) => boolean
): Inst | undefined => {
  const providers = sharedOf(inst.tree).providers
  const path = inst.path + "/"
  for (let end = path.length; end > 1; end = path.lastIndexOf("/", end - 2) + 1) {
    const at = providers.get(path.slice(0, end))
    if (at === undefined) continue
    let found: Inst | undefined
    for (const provider of at) {
      if (
        !provider.closed && provider.path !== inst.path && (found === undefined || provider.path === found.path) &&
        test(provider)
      ) found = provider
    }
    if (found !== undefined) return found
  }
}

const nearest = (inst: Inst, key: Component.SharedKey.Any) =>
  above(inst, (provider) => keyOf(definitionOf(provider)) === key)

/**
 * Reads the nearest shared provider's value at or above `inst`, or returns `undefined` if none exists.
 *
 * @internal
 */
export const peek = (
  inst: Inst,
  key: Component.SharedKey.Any
): { readonly value: unknown } | undefined => {
  const provider = inst.providing !== undefined && !inst.closed && keyOf(definitionOf(inst)) === key
    ? inst
    : nearest(inst, key)
  return provider === undefined ? undefined : { value: (provider.providing as Providing).value }
}

const absent = (inst: Inst, key: Component.SharedKey.Any): string => {
  const other = above(inst, (provider) => definitionOf(provider).name === key.name)
  return other === undefined
    ? "and no " + key.name + " is above it"
    : "but a different component with the same name is above it at " +
      other.path
}

const detach = (inst: Inst, provider: Inst): boolean => {
  const providing = provider.providing as Providing
  return providing.readers.delete(inst) && providing.readers.size === 0 &&
    providing.source !== undefined && providing.seq !== undefined
}

const released = (provider: Inst) => provider.tree.log?.(provider, { _tag: "SharedReleased" })

const bindAll = (inst: Inst): boolean => {
  let bound = false
  let releases: Array<Inst> | undefined
  const reading = inst.reading as Reading
  for (const read of readsOf(definitionOf(inst))) {
    const key = read.key
    if (key["~provider"] !== undefined && inst.tree.host.inert) continue
    const was = reading.providers.get(key)
    const provider = key["~provider"]?.(inst) ?? nearest(inst, key)
    if (provider === was && (provider !== undefined || read.optional)) continue
    Kernel.markDirty(inst)
    if (was !== undefined) {
      reading.providers.delete(key)
      reading.seen.delete(was)
      if (detach(inst, was)) (releases ??= []).push(was)
      if (read.report !== undefined) due(was)
    }
    if (provider === undefined) {
      if (read.optional) continue
      releases?.forEach(released)
      fail(
        inst,
        "shared",
        new Error(
          inst.path + " reads the shared state of " + key.name + ", " +
            absent(inst, key)
        )
      )
      return false
    }
    const providing = provider.providing as Providing
    if (key["~provider"] !== undefined && inst.tree.origin !== undefined) {
      providing.source = key
      bound = true
    }
    reading.providers.set(key, provider)
    providing.readers.add(inst)
    if (read.onChange !== undefined) reading.seen.set(provider, providing.value)
  }
  if (bound) inst.tree.log?.(inst, { _tag: "SharedBound" })
  // Keep the previous source available until the reader has its new baseline.
  releases?.forEach(released)
  return true
}

/**
 * Binds a reader to its providers again, once the services it found one through have settled or been replaced.
 *
 * @internal
 */
export const rebind = (inst: Inst): void => {
  if (!inst.closed && bindAll(inst)) report(inst)
}

/** @internal */
export const first = (inst: Inst): void => {
  const definition = definitionOf(inst)
  const reads = readsOf(definition)
  if (reads.length > 0) {
    const reading: Reading = { providers: new Map(), seen: new Map() }
    inst.reading = reading
    if (!bindAll(inst)) return leave(inst)
    sharedOf(inst.tree).readers.add(inst)
    inst.look = (provider) => (reading.providers.get(keyOf(provider))?.providing as Providing | undefined)?.value
    if (inst.tree.host.inert) {
      const live = inst.look
      inst.look = (provider) => {
        const key = keyOf(provider)
        if (key["~provider"] === undefined) return live(provider)
        const name = reads.find((read) => read.key === key)!.name
        if (inst.recordedShared !== undefined && Object.hasOwn(inst.recordedShared, name)) {
          return inst.recordedShared[name]
        }
        const peek = key["~peek"]?.(inst.tree.context!, definition, inst.model, inst.props)
        if (peek === undefined) throw new Error(inst.path + " has no recorded value or provider for " + key.name)
        return peek.value
      }
    }
  }
  if (definition.shares !== undefined) {
    const saved = inst.providing
    const providing: Providing = {
      value: undefined,
      readers: new Set(),
      seq: undefined,
      round: false,
      collected: saved?.collected ?? noReports,
      held: saved?.held ?? false
    }
    inst.providing = providing
    const providers = sharedOf(inst.tree).providers
    const prefix = readersPrefix(inst)
    providers.set(prefix, (providers.get(prefix) ?? new Set()).add(inst))
    refreshValue(inst, undefined)
    if (saved?.collected !== undefined && !saved.held) due(inst)
  }
  report(inst)
  ;(inst.closers ??= []).push(() => leave(inst))
}

/** @internal */
export const restored = (provider: Inst): void => {
  const providing = provider.providing as Providing | undefined
  if (providing === undefined || provider.closed) return
  providing.held = false
  due(provider)
}

const due = (provider: Inst): void => {
  const tree = provider.tree
  sharedOf(tree).due.add(provider)
  Kernel.wake(tree)
}

const leave = (inst: Inst): void => {
  report(inst)
  const reading = inst.reading as Reading | undefined
  if (reading !== undefined) {
    for (const provider of reading.providers.values()) {
      if (detach(inst, provider)) released(provider)
    }
  }
  const shared = sharedOf(inst.tree)
  shared.readers.delete(inst)
  if (inst.providing !== undefined) {
    const prefix = readersPrefix(inst)
    const at = shared.providers.get(prefix)
    if (at?.delete(inst) && at.size === 0) shared.providers.delete(prefix)
  }
}

/** @internal */
export const sync = (
  inst: Inst,
  next: Kernel.Next | undefined,
  seq: number | undefined | void
): void => {
  inst.reselect?.()
  if (inst.providing !== undefined && !refreshValue(inst, seq)) return
  report(inst)
  const sends = next?.sends as ReadonlyArray<Component.Send> | undefined
  if (sends !== undefined && sends.length > 0) send(inst, sends, seq)
}

const refreshValue = (inst: Inst, seq: number | undefined | void): boolean => {
  const providing = inst.providing as Providing
  let value: unknown
  try {
    value = providerValue(
      definitionOf(inst),
      inst.model,
      inst.props,
      inst.look,
      inst.runs?.running,
      providing.collected
    )
  } catch (error) {
    fail(inst, "shares", error)
    return false
  }
  if (sharedEqual(providing.value, value)) return true
  providing.value = value
  providing.seq = providing.source === undefined
    ? seq
    : inst.tree.log?.(inst, { _tag: "SharedChanged", value })
  let listened = false
  for (const reader of providing.readers) {
    if (reader.closed) continue
    Kernel.markDirty(reader)
    if ((reader.reading as Reading).seen.has(inst)) listened = true
  }
  if (listened && !providing.round) {
    providing.round = true
    sharedOf(inst.tree).rounds.push(inst)
  }
  return true
}

/** @internal */
export const refresh = (inst: Inst): void => {
  if (inst.providing !== undefined && !inst.closed) refreshValue(inst, undefined)
}

/**
 * @internal
 *
 * A provider that reads others refreshes as it renders, once its props are final. Refreshing when a provider above
 * changes would give its readers' `onChange` a value made from old props. A placed provider also refreshes before its
 * first render, so readers placed in it see the Model `onPropsChange` gave it, not the one `init` did. A bound child
 * has refreshed before it is placed, and one no view places never renders.
 */
export const rendered = (inst: Inst): void => {
  if (
    inst.providing !== undefined &&
    (inst.reading !== undefined ||
      inst.rendered === undefined && (inst.at?.v as View.Child<any, any> | undefined)?.bound === undefined)
  ) {
    refreshValue(inst, undefined)
  }
}

const report = (inst: Inst): void => {
  const reading = inst.reading as Reading | undefined
  if (reading === undefined) return
  for (const read of readsOf(definitionOf(inst))) {
    if (read.report === undefined) continue
    const provider = reading.providers.get(read.key)
    if (provider !== undefined && definitionOf(provider).collects !== undefined) {
      due(provider)
    }
  }
}

const count = (
  passes: Map<Inst, number>,
  inst: Inst,
  where: Kernel.FailedIn,
  message: string
): boolean => {
  const passed = (passes.get(inst) ?? 0) + 1
  passes.set(inst, passed)
  if (passed <= max) return true
  fail(inst, where, new Error(inst.path + message))
  return false
}

const countShared = (provider: Inst): boolean =>
  count(
    sharedOf(provider.tree).passes,
    provider,
    "shares",
    " sent its readers' onChange or changed its reports " + max +
      " times in one flush. A reader whose onChange or report answers the shared value with a change of it loops: answer with a value that settles."
  )

const round = (provider: Inst): void => {
  const providing = provider.providing as Providing
  providing.round = false
  if (provider.closed) return
  const value = providing.value
  const seq = providing.seq
  let counted = false
  for (const reader of Array.from(providing.readers)) {
    const reading = reader.reading as Reading
    if (
      reader.closed || !reading.seen.has(provider) ||
      sharedEqual(reading.seen.get(provider), value)
    ) continue
    if (!counted) {
      counted = true
      if (!countShared(provider)) return
    }
    reading.seen.set(provider, value)
    const read = readsOf(definitionOf(reader)).find((read) =>
      read.onChange !== undefined &&
      reading.providers.get(read.key) === provider
    )!
    let message: unknown
    try {
      message = read.onChange!(value)
    } catch (error) {
      fail(reader, "shared", error, read.name)
    }
    if (message !== undefined && !reader.closed) {
      const deliver = () =>
        Kernel.send(reader, message, {
          _tag: "Shared",
          name: read.name,
          path: provider.path,
          seq
        })
      if (providing.source !== undefined && typeof seq === "number" && reader.tree.under !== undefined) {
        reader.tree.under(seq, deliver)
      } else deliver()
    }
    if (provider.closed) return
  }
}

const collect = (provider: Inst): void => {
  const collects = definitionOf(provider).collects
  const providing = provider.providing as Providing
  if (collects === undefined || provider.closed || providing.held) return
  const reports: Array<unknown> = []
  const hidden = sharedOf(provider.tree).hidden
  for (const reader of providing.readers) {
    if (reader.closed || hidden.has(reader)) continue
    const reading = reader.reading as Reading
    for (const read of readsOf(definitionOf(reader))) {
      if (
        read.report === undefined ||
        reading.providers.get(read.key) !== provider
      ) continue
      try {
        reports.push(
          read.report(
            reader.model,
            reader.props,
            (name, key) => View.idOf(reader.path, name, key)
          )
        )
      } catch (error) {
        return fail(reader, "shared", error, read.name)
      }
    }
  }
  if (sharedEqual(providing.collected, reports) || !countShared(provider)) return
  providing.collected = reports
  // Its parts read `p.collected`, and its shared value may derive from it.
  Kernel.markDirty(provider)
  if (!refreshValue(provider, undefined) || collects.onChange === undefined) return
  let message: unknown
  try {
    message = collects.onChange(reports as Array<never>)
  } catch (error) {
    return fail(provider, "shares", error)
  }
  Kernel.send(provider, message, { _tag: "Collected" })
}

const send = (
  inst: Inst,
  sends: ReadonlyArray<Component.Send>,
  seq: number | undefined | void
): void => {
  if (
    !count(
      sharedOf(inst.tree).sends,
      inst,
      "send",
      " sent to its providers " + max +
        " times in one flush. Updates that answer each other loop: answer a send with state, or send from a user event."
    )
  ) return
  for (let index = 0; index < sends.length; index++) {
    if (inst.closed) return
    const key = keyOf(sends[index]!.owner)
    const provider = nearest(inst, key)
    if (provider !== undefined) {
      Kernel.send(provider, sends[index]!.message, {
        _tag: "Send",
        path: inst.path,
        seq
      })
    } else if (
      readsOf(definitionOf(inst)).some((read) => read.optional && read.key === key)
    ) {
      inst.tree.log?.(inst, {
        _tag: "SendDropped",
        owner: key.name,
        issued: { seq, index }
      })
    } else {
      return fail(
        inst,
        "send",
        new Error(
          inst.path + " sent to " + key.name + ", " + absent(inst, key)
        )
      )
    }
  }
}
