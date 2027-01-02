/**
 * Shares effect's Atoms with components, as providers of shared state.
 *
 * `share` turns an Atom into a `SharedKey`. A component lists it in `reads`
 * like any other provider and re-renders when the Atom changes. `set` and
 * `refresh` write it with a silent Command. The value comes from the reader's
 * `AtomRegistry`, where the Atom stays mounted while a reader is. `family`
 * does the same for an `Atom.family`, with each reader picking its member.
 *
 * **Example** (A counter whose count is an Atom)
 *
 * ```ts import.meta.vitest
 * import { Component, UiAtom, UiSchema } from "effect/ui"
 * import { Schema } from "effect"
 * import { Atom } from "effect/reactivity"
 *
 * const countAtom = Atom.make(0).pipe(Atom.keepAlive)
 * const Count = UiAtom.share(countAtom, { name: "Count", schema: Schema.Number })
 *
 * const Message = UiSchema.TaggedEnum({ ClickedIncrement: {} })
 *
 * // Requires `AtomRegistry`: provide `AtomRegistry.layer`, or one registry the app shares.
 * const Counter = Component.define({
 *   name: "Counter",
 *   model: Schema.Null,
 *   message: Message,
 *   reads: { count: Count }
 * }).make({
 *   init: () => null,
 *   update: ($) => $.run(Count.set($.reads.count + 1)),
 *   view: (h) =>
 *     h.el("button").on("click", Message.ClickedIncrement()).children(`count: ${h.reads.count}`)
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Atom from "../reactivity/Atom.ts"
import * as AtomRegistry from "../reactivity/AtomRegistry.ts"
import * as Schema from "../Schema.ts"
import * as Command from "./Command.ts"
import type * as Component from "./Component.ts"
import { sharedEqual } from "./internal/equal.ts"
import { follow } from "./internal/fork.ts"
import * as Kernel from "./internal/kernel.ts"
import { noop } from "./internal/noop.ts"
import { noReports, readsOf } from "./internal/shared.ts"
import * as sharedRun from "./internal/sharedRun.ts"

/**
 * A silent Command that writes an Atom in the issuing component's
 * `AtomRegistry`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Write = Command.Issued<
  Component.Noop,
  AtomRegistry.AtomRegistry,
  Component.Noop,
  "Effect"
>

/**
 * An Atom shared with `share`: the `SharedKey` a reader lists in `reads`,
 * which requires `AtomRegistry` rather than a provider above.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Shared<in out Name extends string, in out A> extends
  Component.SharedKey<
    Name,
    A,
    never,
    never,
    AtomRegistry.AtomRegistry
  >
{
  readonly atom: Atom.Atom<A>
  /** Refreshes the Atom, as `AtomRegistry.refresh` does. The Command is `${name}.refresh`. */
  refresh(): Write
}

/**
 * A writable Atom shared with `share`, which `set` writes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Writable<in out Name extends string, in out R, in out W> extends Shared<Name, R> {
  readonly atom: Atom.Writable<R, W>
  /** Writes `value` to the Atom, as `AtomRegistry.set` does. The Command is `${name}.set`. */
  set(value: W): Write
}

/**
 * Shares an Atom with the components that list it in `reads`.
 *
 * **Details**
 *
 * `name` names the provider in the log and in `Story`'s `shared` step, and
 * prefixes the Commands `${name}.set` and `${name}.refresh`. `schema`
 * encodes the value in `SharedChanged` and a reader's `Update`.
 * The log records each change even without `onChange`. Without a schema, and always for the
 * `set` args (an Atom may take a different type from the one it reads),
 * values are encoded as `MessageLog.structural` does.
 *
 * There is no provider above the reader. A reader reads the `AtomRegistry` in
 * its own services, and `set` writes the issuer's, so subtrees given
 * different registries stay apart. While a Layer above the reader is still
 * building, the reader reads the registry above that Layer, then moves to the
 * Layer's once it is ready, re-rendering without `onChange`. It moves the
 * same way when its own keyed Layer is replaced. A reader fails when no ready
 * Layer provides a registry, or when the Atom throws as it's first read. The
 * Atom stays mounted from the first reader until the last one unmounts, so an
 * Atom without `Atom.keepAlive` or an idle TTL resets then.
 *
 * In a `Story` or `Scene`, give a reader the value with `.shared(Key, value)`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const share: {
  <const Name extends string, R, W>(
    atom: Atom.Writable<R, W>,
    options: {
      readonly name: Name
      readonly schema?: Schema.Codec<R, any> | undefined
    }
  ): Writable<Name, R, W>
  <const Name extends string, A>(
    atom: Atom.Atom<A>,
    options: {
      readonly name: Name
      readonly schema?: Schema.Codec<A, any> | undefined
    }
  ): Shared<Name, A>
} = (
  atom: Atom.Atom<any>,
  options: {
    readonly name: string
    readonly schema?: Schema.Codec<any, any> | undefined
  }
): any => {
  const name = options.name
  const Refresh = write(
    name + ".refresh",
    {},
    (registry) => registry.refresh(atom)
  )
  const member: Member = { atom }
  const key = keyFor(name, options.schema, () => member, () => atom)
  key.atom = atom
  key.refresh = () => Refresh.make()
  if (Atom.isWritable(atom)) {
    // `schema` encodes what the Atom reads, which it may not take, so the args are structural.
    const SetAtom = write(
      name + ".set",
      { value: Schema.Any },
      (registry, { value }) => registry.set(atom, value)
    )
    key.set = (value: unknown) => SetAtom.make({ value })
  }
  return key
}

/**
 * An `Atom.family` shared with `family`, whose readers each pick a member.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Family<in out Name extends string, in out Arg, in out A> extends
  Component.SharedKey<
    Name,
    A,
    never,
    never,
    AtomRegistry.AtomRegistry
  >,
  Component.SharedKey.Selecting<Arg>
{
  readonly family: (arg: Arg) => Atom.Atom<A>
  /** Refreshes the member for `arg`. The Command is `${name}.refresh`. */
  refresh(arg: Arg): Write
}

/**
 * A family of writable Atoms shared with `family`, which `set` writes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface WritableFamily<
  in out Name extends string,
  in out Arg,
  in out R,
  in out W
> extends Family<Name, Arg, R> {
  readonly family: (arg: Arg) => Atom.Writable<R, W>
  /** Writes `value` to the member for `arg`. The Command is `${name}.set`. */
  set(arg: Arg, value: W): Write
}

/**
 * Shares an `Atom.family` as one key. Each reader reads the member that
 * `select(model, props)` in its `reads` entry returns the argument for.
 *
 * **Details**
 *
 * When a props change or an `update` makes `select` return another
 * argument, the reader moves to that member before it renders, in the same
 * flush. It stays mounted, keeps its Model, and gets no `onChange`. In the
 * `update` that changes the selection, `$.reads` still holds the old
 * member, as `$.props` holds the old props.
 *
 * `family` must return the same Atom for an equal argument, as
 * `Atom.family` does. The log encodes the member argument with
 * `MessageLog.structural` for reads, `set(arg, value)` and `refresh(arg)`.
 * A reader lists a family at most once. To read two members, share the
 * `Atom.family` again under another name. Otherwise it behaves as `share`.
 *
 * **Example** (One view per todo, picked by id)
 *
 * ```ts import.meta.vitest
 * import { Component, UiAtom, UiSchema } from "effect/ui"
 * import { Schema } from "effect"
 * import { Atom } from "effect/reactivity"
 *
 * const Todo = Schema.Struct({ title: Schema.String, done: Schema.Boolean })
 * const todoAtom = Atom.family((id: string) =>
 *   Atom.make({ title: id, done: false }).pipe(Atom.keepAlive)
 * )
 * const Todos = UiAtom.family(todoAtom, { name: "Todo", schema: Todo })
 *
 * const Message = UiSchema.TaggedEnum({ Toggled: {} })
 *
 * const TodoView = Component.define({
 *   name: "TodoView",
 *   props: Schema.Struct({ id: Schema.String }),
 *   model: Schema.Null,
 *   message: Message,
 *   reads: { todo: { provider: Todos, select: (_model, props) => props.id } }
 * }).make({
 *   init: () => null,
 *   update: ($) =>
 *     $.run(Todos.set($.props.id, { ...$.reads.todo, done: !$.reads.todo.done })),
 *   view: (h) =>
 *     h.el("button").on("click", Message.Toggled()).children(h.reads.todo.title)
 * })
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const family: {
  <const Name extends string, Arg, R, W>(
    family: (arg: Arg) => Atom.Writable<R, W>,
    options: {
      readonly name: Name
      readonly schema?: Schema.Codec<R, any> | undefined
    }
  ): WritableFamily<Name, Arg, R, W>
  <const Name extends string, Arg, A>(
    family: (arg: Arg) => Atom.Atom<A>,
    options: {
      readonly name: Name
      readonly schema?: Schema.Codec<A, any> | undefined
    }
  ): Family<Name, Arg, A>
} = (
  family: (arg: unknown) => Atom.Atom<any>,
  options: {
    readonly name: string
    readonly schema?: Schema.Codec<any, any> | undefined
  }
): any => {
  const name = options.name
  const SetAtom = write(
    name + ".set",
    { arg: Schema.Any, value: Schema.Any },
    (registry, { arg, value }) => registry.set(family(arg) as Atom.Writable<any>, value)
  )
  const Refresh = write(
    name + ".refresh",
    { arg: Schema.Any },
    (registry, { arg }) => registry.refresh(family(arg))
  )
  const picks = new WeakMap<Kernel.Instance, Pick>()
  // Runs `select` again only once the Model or props change.
  const pick = (reader: Kernel.Instance, at: Pick) => {
    if (
      at.atom === undefined || at.model !== reader.model ||
      at.props !== reader.props
    ) {
      at.model = reader.model
      at.props = reader.props
      try {
        at.arg = at.select(reader.model, reader.props)
        at.atom = family(at.arg)
      } catch (error) {
        at.atom = failed(reader, error)
      }
    }
    return at.atom && at as Member
  }
  const twice = (reader: string) =>
    new Error(
      reader + " reads " + name +
        " twice. A reader picks one member of a family: share the Atom.family again under another name to read a second"
    )
  const entriesOf = (definition: Component.Definition.Any) =>
    Object.values(definition.reads!).filter((
      entry
    ) => entry === key || (entry as { provider?: unknown }).provider === key)
  const key = keyFor(
    name,
    options.schema,
    (reader) => {
      let at = picks.get(reader)
      if (at === undefined) {
        const entries = entriesOf(
          (reader.component as unknown as Component.Any).definition
        )
        if (entries.length > 1) {
          return failed(reader, twice(reader.path))
        }
        picks.set(
          reader,
          at = {
            select: (entries[0] as any).select,
            model: undefined,
            props: undefined,
            atom: undefined
          }
        )
        const before = reader.reselect
        reader.reselect = () => {
          before?.()
          const was = at!.atom
          if (pick(reader, at!)?.atom !== was) sharedRun.rebind(reader)
        }
      }
      return pick(reader, at)
    },
    (definition, model, props) => {
      const entries = entriesOf(definition)
      if (entries.length > 1) {
        throw twice(definition.name)
      }
      return family((entries[0] as any).select(model, props))
    }
  )
  key.family = family
  key.set = (arg: unknown, value: unknown) => SetAtom.make({ arg, value })
  key.refresh = (arg: unknown) => Refresh.make({ arg })
  return key
}

/** The Atom a reader reads, and the argument that picked it from a family. */
interface Member {
  readonly atom: Atom.Atom<any>
  readonly arg?: unknown
}

interface Pick {
  readonly select: (model: unknown, props: unknown) => unknown
  model: unknown
  props: unknown
  arg?: unknown
  atom: Atom.Atom<any> | undefined
}

const write = (
  command: string,
  args: Schema.Struct.Fields,
  f: (registry: AtomRegistry.AtomRegistry, args: any) => void
) =>
  Command.make(command, { args }, (args) =>
    Effect.map(
      AtomRegistry.AtomRegistry,
      (registry) => (f(registry, args), noop)
    ) as any)

// A key whose reader reads the Atom of `memberOf(reader)` in its own registry.
const keyFor = (
  name: string,
  schema: Schema.Codec<any, any> | undefined,
  memberOf: (reader: Kernel.Instance) => Member | undefined,
  peekAtom: (
    definition: Component.Definition.Any,
    model: unknown,
    props: unknown
  ) => Atom.Atom<any>
): Component.SharedKey.Any & Record<string, unknown> => {
  // One provider per tree, registry and Atom, kept while it has a reader.
  const providers = new WeakMap<
    Kernel.Tree,
    WeakMap<AtomRegistry.AtomRegistry, Map<Atom.Atom<any>, Kernel.Instance>>
  >()
  const key: Component.SharedKey.Any = {
    name,
    sharesSchema: schema,
    receives: Schema.Never,
    "~peek": (context, definition, model, props) => {
      const registry = Context.getOrUndefined(context, AtomRegistry.AtomRegistry)
      if (registry === undefined) return undefined
      return { value: registry.get(peekAtom(definition, model, props)) }
    },
    "~provider": (reader) => {
      if (reader.tree.host.inert) return recordedIn(key, reader)
      const member = memberOf(reader)
      if (member === undefined) return undefined
      // Read the registry from the services the reader's Commands run with, skipping Layers still building.
      // Rebind once such a Layer is ready, or when the reader's own keyed Layer is replaced.
      if (!swapping.has(reader)) {
        swapping.add(reader)
        ;(reader.swaps ??= []).push(() => reader.env.waiting.push(() => sharedRun.rebind(reader)))
      }
      let env = reader.env
      let pending = false
      while (env.ctx === undefined) {
        if (env.cause === undefined && !pending) {
          pending = true
          if (waitingOn.get(reader) !== env) {
            const at = env
            waitingOn.set(reader, at)
            at.waiting.push(() => {
              if (waitingOn.get(reader) === at) waitingOn.delete(reader)
              sharedRun.rebind(reader)
            })
          }
        }
        env = env.parent!
      }
      const registry = Context.getOrUndefined(
        env.ctx,
        AtomRegistry.AtomRegistry
      )
      if (registry === undefined) {
        return failed(
          reader,
          new Error(
            reader.path + " reads " + name +
              ", and no AtomRegistry is provided above it" +
              (pending ? " by a Layer that is ready" : "")
          )
        )
      }
      let byRegistry = providers.get(reader.tree)
      if (byRegistry === undefined) {
        providers.set(reader.tree, byRegistry = new WeakMap())
      }
      let byAtom = byRegistry.get(registry)
      if (byAtom === undefined) byRegistry.set(registry, byAtom = new Map())
      let provider = byAtom.get(member.atom)
      if (provider === undefined) {
        // Opened here rather than in `bindAll`, so an Atom that throws fails this reader, not its parent.
        try {
          provider = providerIn(key, reader.tree, registry, member, byAtom)
        } catch (error) {
          return failed(reader, error)
        }
        byAtom.set(member.atom, provider)
      }
      return provider
    }
  }
  return key as Component.SharedKey.Any & Record<string, unknown>
}

// A painted copy reads the recorded value, or peeks the Atom without one, and never subscribes.
const recordedIn = (key: Component.SharedKey.Any, reader: Kernel.Instance): Kernel.Instance | undefined => {
  const bound = (reader.reading as sharedRun.Reading).providers.get(key)
  if (bound !== undefined) return bound
  const definition = (reader.component as unknown as Component.Any).definition
  const name = readsOf(definition).find((read) => read.key === key)!.name
  const recorded = reader.recordedShared
  try {
    const held = recorded !== undefined && Object.hasOwn(recorded, name)
      ? { value: recorded[name] }
      : key["~peek"]!(reader.tree.context!, definition, reader.model, reader.props)
    return held && {
      tree: reader.tree,
      path: key.name,
      component: { definition: key },
      providing: { value: held.value, readers: new Set() }
    } as unknown as Kernel.Instance
  } catch (error) {
    return failed(reader, error)
  }
}

// The synthetic provider stays subscribed until its last reader leaves.
const providerIn = (
  key: Component.SharedKey.Any,
  tree: Kernel.Tree,
  registry: AtomRegistry.AtomRegistry,
  // A family reader's member changes as it picks another, so its fields are read once here.
  { arg, atom }: Member,
  providers: Map<Atom.Atom<any>, Kernel.Instance>
): Kernel.Instance => {
  const providing: sharedRun.Providing = {
    value: registry.get(atom),
    readers: new Readers(() => {
      close()
      providers.delete(atom)
      tree.log?.(provider, { _tag: "SharedReleased", arg })
    }),
    seq: undefined,
    round: false,
    collected: noReports,
    held: false
  }
  const provider = {
    tree,
    path: key.name,
    closed: false,
    providing,
    component: { definition: key }
  } as unknown as Kernel.Instance
  const record = (value: unknown) => tree.log?.(provider, { _tag: "SharedChanged", arg, value })
  const close = registry.subscribe(atom, (value) => {
    if (!sharedEqual(providing.value, value)) {
      follow(tree)(() => sharedRun.deliver(provider, value, record(value)))
    }
  })
  record(providing.value)
  return provider
}

const failed = (reader: Kernel.Instance, error: unknown): undefined => {
  Kernel.fail(reader, "shared", Cause.die(error))
  return undefined
}

// Readers already rebinding on their own keyed Layer's swap.
const swapping = new WeakSet<Kernel.Instance>()

// The building Layer each reader waits on, so it queues one rebind per Layer.
const waitingOn = new WeakMap<Kernel.Instance, Kernel.Env>()

class Readers extends Set<Kernel.Instance> {
  readonly close: () => void
  constructor(close: () => void) {
    super()
    this.close = close
  }
  override delete(reader: Kernel.Instance): boolean {
    const had = super.delete(reader)
    if (had && this.size === 0) this.close()
    return had
  }
}
