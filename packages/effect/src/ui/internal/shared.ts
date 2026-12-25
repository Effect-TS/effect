/**
 * The entries of a reader's `reads` option, normalized: a provider alone is
 * short for `{ provider }`.
 *
 * @internal
 */
import * as Schema from "../../Schema.ts"
import type * as Component from "../Component.ts"
import type * as View from "../View.ts"
import * as commandKey from "./commandKey.ts"

/** @internal */
export interface Read {
  /** The local name `h.reads`, `p.reads` and `$.reads` read the provider under. */
  readonly name: string
  readonly provider: Component.Shared.Provider
  /** What the runtime matches the provider by. */
  readonly key: Component.SharedKey.Any
  readonly optional: boolean
  readonly report:
    | ((
      model: unknown,
      props: unknown,
      id: Component.PartsHelper<never, unknown, any>["id"]
    ) => unknown)
    | undefined
  readonly onChange: ((value: unknown) => unknown) | undefined
}

/**
 * What the runtime matches a provider by: the key it adopts, else its definition. A key is its own.
 *
 * @internal
 */
export const keyOf = (
  provider: Component.Shared.Provider | Component.Definition.Any
): Component.SharedKey.Any => {
  const at = typeof provider === "function" ? provider.definition : provider
  return (at as Partial<Component.Definition.Any>).sharedKey ?? at
}

const none: ReadonlyArray<Read> = []
const cache = new WeakMap<object, ReadonlyArray<Read>>()

/**
 * A definition's `reads` entries, in order. `self` is the component `make` built from it, which an
 * entry for `"self"` names: `make` reads them first, and every later read is of the ones it kept.
 *
 * @internal
 */
export const readsOf = (
  definition: Component.Definition.Any,
  self?: Component.Any
): ReadonlyArray<Read> => {
  const declared = definition.reads
  if (declared === undefined) return none
  let reads = cache.get(declared)
  if (reads === undefined) {
    reads = Object.entries(declared).map(([name, entry]): Read => {
      const long: Exclude<Component.SharedRead, Component.Shared.Provider> = "provider" in entry
        ? entry
        : { provider: entry }
      const provider = long.provider === "self"
        ? self as unknown as Component.Headless.Any
        : long.provider
      return {
        name,
        provider,
        key: keyOf(provider),
        optional: long.optional === true,
        report: long.report as Read["report"],
        onChange: long.onChange as Read["onChange"]
      }
    })
    cache.set(declared, reads)
  }
  return reads
}

const missing = (name: string, read: Read): never => {
  throw new Error(
    `${name} reads the shared state of ${read.key.name}, and nothing supplies it: render it below a ${read.key.name}`
  )
}

const valueOf = (name: string, read: Read, lookup: Component.SharedLookup | undefined): unknown =>
  lookup !== undefined
    ? lookup(read.provider, read.optional)
    : read.optional
    ? undefined
    : missing(name, read)

/** @internal */
export const values = (
  name: string,
  reads: ReadonlyArray<Read>,
  lookup: Component.SharedLookup | undefined
): Component.SharedRecord => {
  const out: { [name: string]: unknown } = {}
  for (const read of reads) out[read.name] = valueOf(name, read, lookup)
  return out
}

type Peek = (key: Component.SharedKey.Any) => { readonly value: unknown } | undefined

let around: Peek | undefined

/**
 * Runs `draw`, a headless child's view closure, with `peek` finding the providers around what it draws.
 *
 * @internal
 */
export const drawIn = <A>(peek: Peek, draw: () => A): A => {
  const outer = around
  around = peek
  try {
    return draw()
  } finally {
    around = outer
  }
}

type Fallback = ((result: any) => View.Content<any, any>) | undefined

/**
 * Keeps a `fallback` with the providers around the closure that declared it, as it's drawn once that has returned.
 *
 * @internal
 */
export const drawLater = (fallback: Fallback): Fallback => {
  const peek = around
  return fallback === undefined || peek === undefined
    ? fallback
    : (result) => drawIn(peek, () => fallback(result))
}

/**
 * Answers `h.reads`: what the component reads, and in a headless child's view closure what it would read there.
 *
 * @internal
 */
export const readsWhereDrawn = (
  name: string,
  reads: ReadonlyArray<Read>,
  lookup: Component.SharedLookup | undefined
): () => Component.SharedRecord => {
  const own = values(name, reads, lookup) as Readonly<Record<string, unknown>>
  let peek: Peek | undefined
  let found = own
  return () => {
    if (around === undefined) return own as Component.SharedRecord
    if (around !== peek) {
      peek = around
      const drawn: Record<string, unknown> = {}
      for (const read of reads) drawn[read.name] = (peek(read.key) ?? { value: own[read.name] }).value
      found = drawn
    }
    return found as Component.SharedRecord
  }
}

/** @internal */
export const noReports: ReadonlyArray<never> = []

const notRunning: View.Running = () => false

const reportSchemas = new WeakMap<object, Schema.Codec<any, any>>()

/** @internal */
export const reportsSchemaOf = (
  definition: Component.Definition.Any
): Schema.Codec<ReadonlyArray<unknown>, any> => {
  const collects = definition.collects!
  let schema = reportSchemas.get(collects)
  if (schema === undefined) {
    reportSchemas.set(collects, schema = Schema.Array(collects.schema))
  }
  return schema
}

/** @internal */
export const providerValue = (
  definition: Component.Definition.Any,
  model: unknown,
  props: unknown,
  lookup: Component.SharedLookup | undefined,
  running: View.Running | undefined,
  collected: ReadonlyArray<unknown> = noReports
): unknown =>
  definition.shares!({
    model,
    props,
    reads: values(definition.name, readsOf(definition), lookup),
    isRunning: (command, ...group) =>
      (running ?? notRunning)(
        commandKey.nameOf(command),
        commandKey.groupKeyOf(command, group[0])
      ),
    collected
  })

/** @internal */
export const record = (
  component: Component.Any,
  lookup: Component.SharedLookup | undefined
): Component.SharedRecord | undefined => {
  const reads = readsOf(component.definition)
  return reads.length === 0
    ? undefined
    : values(component.definition.name, reads, lookup)
}

// Compare lazy records by identity to avoid invoking getters that may throw.
const deferred = new WeakSet<object>()

/**
 * Looks up each shared value on first access and caches it.
 *
 * @internal
 */
export const lazyValues = (
  name: string,
  reads: ReadonlyArray<Read>,
  lookup: Component.SharedLookup | undefined
): Component.SharedRecord => {
  const out = {}
  for (const read of reads) {
    let resolved = false
    let value: unknown
    Object.defineProperty(out, read.name, {
      enumerable: true,
      get: () => {
        if (!resolved) {
          value = valueOf(name, read, lookup)
          resolved = true
        }
        return value
      }
    })
  }
  if (reads.length > 0) deferred.add(out)
  return Object.freeze(out)
}

/**
 * Creates a shared record with lazy, cached lookups.
 *
 * @internal
 */
export const lazyRecord = (
  component: Component.Any,
  lookup: Component.SharedLookup
): Component.SharedRecord | undefined => {
  const reads = readsOf(component.definition)
  return reads.length === 0 ? undefined : lazyValues(component.definition.name, reads, lookup)
}

/**
 * Compares shared values by identity; providers retain values while `sharedEqual` holds.
 * Lazy records match only by record identity, without invoking their getters.
 *
 * @internal
 */
export const sameRecord = (a: Component.SharedRecord, b: Component.SharedRecord): boolean => {
  if (a === b) return true
  if (deferred.has(a) || deferred.has(b)) return false
  for (const name in b) if (a[name] !== b[name]) return false
  return true
}

/**
 * Throws for a definition whose `reads` gives one provider two `onChange`s: a reader gets one message per
 * round of a provider. Aliases of a provider with one `onChange` among them are fine. Throws too for an
 * entry for `"self"` that isn't optional, or in a component that shares nothing.
 *
 * @internal
 */
export const check = (definition: Component.Definition.Any): void => {
  const { name, reads: declared } = definition
  if (declared === undefined) return
  const handled = new Map<Component.SharedKey.Any, string>()
  for (const [key, entry] of Object.entries(declared)) {
    if (!("provider" in entry)) continue
    if (entry.provider === "self") {
      if (definition.shares === undefined) {
        throw new Error(
          `${name} reads its own kind under ${key}, so it must share state: add shares`
        )
      }
      if (entry.optional !== true) {
        throw new Error(
          `${name} reads its own kind under ${key}, and the outermost one has none above it: add optional: true`
        )
      }
    }
    if (entry.onChange === undefined) continue
    const provider = keyOf(entry.provider === "self" ? definition : entry.provider)
    const before = handled.get(provider)
    if (before !== undefined) {
      throw new Error(
        `${name} lists ${provider.name} under ${before} and ${key}, each with an onChange. A reader gets one message per change of a provider: keep one onChange.`
      )
    }
    handled.set(provider, key)
  }
}
