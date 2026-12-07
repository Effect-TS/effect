/**
 * Mounts are the work an element starts with its host node, such as drawing
 * on a canvas or measuring a box.
 *
 * A mount is a definition: `Mount.make(name, { args }, run)` takes a name, an
 * `args` Schema and a body, and returns a factory. A view calls the factory
 * with the args and gives the result to an element's `onMount`. The runtime
 * runs the body once the element is committed, and a test names the mount by
 * its definition without running anything.
 *
 * The body gets the host node, the args and a Stream of the args, and ends
 * with its own result. The view maps that result to a message with
 * `Mount.map`. When there is nothing to report, return `Component.noop`.
 * It sends no message, but the log still records when the body starts and
 * ends. Use `Mount.makeStream` for a mount that reports as it goes, such as
 * a widget that sends events. Its body is a Stream of results. Use
 * `Mount.node` for a mount that takes no args: its body gets only the node.
 *
 * **Example** (A mount that follows its args)
 *
 * ```ts import.meta.vitest
 * import { Component, Mount } from "effect/ui"
 * import { Effect, Schema, Stream } from "effect"
 *
 * declare const draw: (canvas: HTMLCanvasElement, points: ReadonlyArray<number>) => void
 *
 * const DrawChart = Mount.make(
 *   "DrawChart",
 *   { args: { points: Schema.Array(Schema.Number) } },
 *   (canvas: HTMLCanvasElement, _args, changes) =>
 *     Stream.runForEach(changes, ({ points }) => Effect.sync(() => draw(canvas, points))).pipe(
 *       Effect.as(Component.noop)
 *     )
 * )
 *
 * // In a view: `h.canvas.onMount(DrawChart({ points: model.points }))`
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "../Effect.ts"
import * as Fiber from "../Fiber.ts"
import { dual } from "../Function.ts"
import * as Pipeable from "../Pipeable.ts"
import * as Predicate from "../Predicate.ts"
import * as Schema from "../Schema.ts"
import type * as Scope from "../Scope.ts"
import * as Stream from "../Stream.ts"
import type * as Types from "../Types.ts"
import type * as Command from "./Command.ts"
import type { Given } from "./internal/given.ts"
import type * as Kernel from "./internal/kernel.ts"
import * as mountArgs from "./internal/mountArgs.ts"
import * as mountRun from "./internal/mountRun.ts"

/**
 * Identifies an issued mount.
 *
 * @stability experimental
 * @category type ids
 * @since 4.2.0
 */
export const TypeId = "~effect/ui/Mount" as const

/**
 * The type of `TypeId`.
 *
 * @stability experimental
 * @category type ids
 * @since 4.2.0
 */
export type TypeId = typeof TypeId

/**
 * Identifies a mount definition.
 *
 * @stability experimental
 * @category type ids
 * @since 4.2.0
 */
export const DefinitionTypeId = "~effect/ui/Mount/Definition" as const

/**
 * The type of `DefinitionTypeId`.
 *
 * @stability experimental
 * @category type ids
 * @since 4.2.0
 */
export type DefinitionTypeId = typeof DefinitionTypeId

/**
 * The options of `make`.
 *
 * **Details**
 *
 * `args`: a fields record or a `Schema.Struct`, none when omitted. The log
 * encodes a mount's args through it, redacting `Schema.Redacted` fields, and
 * the runtime uses its equivalence to tell whether a render changed them.
 *
 * The optional `paint` callback draws the node synchronously from its args
 * on a copy of the page that runs no mounts, such as DevTools time travel.
 * The runtime calls it once after the node is attached, without `send` or
 * a Scope. Only draw: do not attach listeners or acquire resources.
 * If `paint` is absent or throws, the copy reports the instance as skipped;
 * without `paint`, the node stays as the view rendered it.
 *
 * With `beforeCommit: true`, the body starts and receives updated args after
 * rendering, before the host commit shows popovers and modal dialogs. Its node
 * is already in the document. Use it to capture focus before a dialog moves
 * focus inside. The body must require no services, so it can start without
 * waiting for an ancestor Layer.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Options<
  In extends Command.ArgsInput,
  Node = unknown,
  R = never
> {
  readonly args?: In | undefined
  readonly paint?:
    | ((node: Node, args: Command.ArgsOf<In>) => void)
    | undefined
  readonly beforeCommit?: [R] extends [never] ? boolean | undefined
    : false | undefined
}

/**
 * A mount definition: what a test names a mount by.
 *
 * **Details**
 *
 * `Args` is the args struct, `A` the body's result, `Node` the host node the
 * body needs and `R` what it requires. Story steps such as `mounted` take a
 * definition and are typed by it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Definition<in Args, out A, in Node = unknown, out R = never> {
  readonly [DefinitionTypeId]: Definition.Variance<Args, A, Node, R>
  readonly name: string
  /** The args Schema. */
  readonly args: Schema.Top
}

/**
 * Helper types for `Definition`.
 *
 * @stability experimental
 * @since 4.2.0
 */
export declare namespace Definition {
  /**
   * Phantom variance for a definition's args, result, node and requirements.
   *
   * @category models
   * @since 4.2.0
   */
  export interface Variance<in Args, out A, in Node, out R> {
    readonly _Args: Types.Contravariant<Args>
    readonly _A: Types.Covariant<A>
    readonly _Node: Types.Contravariant<Node>
    readonly _R: Types.Covariant<R>
  }

  /**
   * Any mount definition.
   *
   * @category models
   * @since 4.2.0
   */
  export type Any = Definition<any, any, any, any>
}

/**
 * What `make` returns: call it with the mount's args struct to issue it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Factory<
  in out Args,
  in out A,
  in Node = unknown,
  out R = never
> extends Definition<Args, A, Node, R> {
  (...args: Command.MakeArgs<Args>): Issued<A, R, Node, A>
}

/**
 * What `node` returns: call it with nothing to issue the mount.
 *
 * @stability experimental
 * @category models
 * @since 4.3.0
 */
export interface NodeFactory<
  in out A,
  in Node = unknown,
  out R = never
> extends Definition<{}, A, Node, R> {
  (): Issued<A, R, Node, A>
}

/**
 * An issued mount: what a definition's factory returns, and what `onMount`
 * takes.
 *
 * **Details**
 *
 * `Msg` is what it ends with, after every `map`. `R` is what its body
 * requires and `Node` the host node the body needs: `onMount` accepts a
 * mount whose `Node` the element's node is assignable to. `Source` is the
 * definition's own result, before any `map`, which a story's `mounted` step
 * takes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Issued<
  out Msg,
  out R = never,
  in Node = unknown,
  in Source = Msg
> extends Pipeable.Pipeable {
  readonly [TypeId]: Variance<Msg, R, Node, Source>
  /** The definition's name, shown in the log and in test failures. */
  readonly name: string
  /** The args struct the mount was issued with. Data a test asserts on without running the body. */
  readonly args: unknown
  /** Schema for encoding and comparing the issued args. */
  readonly argsSchema: Schema.Top
  /**
   * Whether the body gives any number of results, as `makeStream`'s does,
   * rather than one. A test ends a mount that gives one only once.
   *
   * @internal
   */
  readonly stream: boolean
  /**
   * The definition's body, before any `map`, giving each result to `send`.
   *
   * @internal
   */
  readonly run: (
    node: Node,
    args: any,
    changes: Stream.Stream<any> | undefined,
    send: (result: any) => Effect.Effect<void>
  ) => Effect.Effect<void, never, R>
  /**
   * Maps the definition's result to what this mount ends with, composing
   * every `map` applied since it was issued.
   *
   * @internal
   */
  readonly resolve: (result: Source) => Msg
  /**
   * The definition's `paint`, for a copy of the page that runs no mounts.
   *
   * @internal
   */
  readonly paint: ((node: Node, args: any) => void) | undefined
  /** @internal */
  readonly beforeCommit: boolean | undefined
  /**
   * What keeps a running mount's args and gives their changes, `undefined`
   * for a mount made with `node`. A runtime reaches it through the mount, so
   * an app that issues none ships none of it.
   *
   * @internal
   */
  readonly "~args": mountArgs.Keeper | undefined
  /**
   * Compares this mount's args with `args` using the args Schema's equivalence.
   *
   * @internal
   */
  readonly "~sameArgs": (args: unknown) => boolean
}

/**
 * Phantom variance for an issued mount.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Variance<out Msg, out R, in Node, in Source> {
  readonly _Msg: Types.Covariant<Msg>
  readonly _R: Types.Covariant<R>
  readonly _Node: Types.Contravariant<Node>
  readonly _Source: Types.Contravariant<Source>
}

/**
 * Any issued mount.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Any = Issued<any, any, never, never>

/**
 * The result of a mount's definition, before any `map`: what a story's
 * `mounted` step takes. Accepts a definition or an issued mount.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type Result<M> = M extends Definition<infer _Args, infer A, infer _Node, infer _R> ? A
  : M extends Issued<infer _Msg, infer _R, infer _Node, infer Source> ? Source
  : never

/**
 * The args struct a definition is issued with.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type Args<D> = D extends Definition<infer Args, infer _A, infer _Node, infer _R> ? Args : never

const identity = (result: any) => result

const Proto = {
  [TypeId]: {
    _Msg: identity,
    _R: identity,
    _Node: identity,
    _Source: identity
  },
  "~attach"(this: Any, rec: Kernel.Rec) {
    mountRun.attach(this, rec)
  },
  "~detach"(rec: Kernel.Rec) {
    mountRun.detach(rec)
  },
  pipe() {
    return Pipeable.pipeArguments(this, arguments)
  }
}

// What a mount with args and one without differ by. Only `make` and
// `makeStream` reach the args machinery, so an app without them drops it.
interface Kind {
  readonly argsSchema: Schema.Top
  readonly "~args": Issued<any, any, any, any>["~args"]
  readonly "~sameArgs": Issued<any, any, any, any>["~sameArgs"]
}

interface Fields extends Kind {
  readonly name: string
  readonly args: unknown
  readonly stream: boolean
  readonly run: Issued<any, any, any, any>["run"]
  readonly resolve: (result: any) => any
  readonly paint: Issued<any, any, any, any>["paint"]
  readonly beforeCommit: boolean | undefined
}

const makeIssued = (fields: Fields): any => Object.assign(Object.create(Proto), fields)

/**
 * Returns `true` if `u` is an issued mount.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.0
 */
export const isMount = (u: unknown): u is Any => Predicate.hasProperty(u, TypeId)

/**
 * Returns `true` if `u` is a mount definition.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.0
 */
export const isDefinition = (u: unknown): u is Definition.Any => Predicate.hasProperty(u, DefinitionTypeId)

/**
 * Defines a mount.
 *
 * **When to use**
 *
 * Use when work needs an element's host node, such as focusing or measuring
 * it, or handing it to an imperative library such as a chart or a map.
 *
 * **Details**
 *
 * Takes an optional `args` Schema and returns a factory that takes the args
 * struct and issues the mount: `h.canvas.onMount(DrawChart({ points }))`. The body
 * runs once per element, after it's committed (or just before, with
 * `beforeCommit`), in a Scope that closes when the element goes. It gets:
 *
 * - `node`, the host node. Annotate it with the node the body needs, and
 *   `onMount` then rejects an element that renders to another kind of node.
 *   Left unannotated it's `unknown`, and the mount goes on any element.
 * - `args`, the args the element had when the mount started.
 * - `changes`, a Stream that starts each reader with the latest published args.
 *   The runtime publishes updates that differ by the Schema's equivalence after
 *   the host commits, or after rendering but before the host commits with
 *   `beforeCommit: true`. A reader that falls behind gets only the latest.
 *
 * Mount startup, publishing new args to `changes` and Scope closure run
 * synchronously with their triggering commit until the work waits or reaches
 * `Scheduler.MaxOpsBeforeYield` steps. If a required Layer is still being
 * built, the body starts once that Layer is ready.
 *
 * The body ends with its own result, which a view maps to a message with
 * `map`. When there is nothing to report, return `Component.noop`: the log
 * records `MountEnded` with `silent: true` instead of an `Update`. The body's
 * requirements join those of the component that renders it.
 *
 * **Gotchas**
 *
 * Args with no real Schema, such as a callback or a class instance, need
 * `Schema.declare` or `Schema.Any`. They then compare by identity and show
 * in the log as a placeholder.
 *
 * **Example** (A mount with a result)
 *
 * ```ts import.meta.vitest
 * import { Mount, UiSchema } from "effect/ui"
 * import { Effect, Schema } from "effect"
 *
 * const Message = UiSchema.TaggedEnum({ CompletedMeasure: { width: Schema.Number } })
 *
 * const Measure = Mount.make("Measure", {}, (node: HTMLElement) =>
 *   Effect.sync(() => node.getBoundingClientRect().width))
 *
 * // In a view
 * const measure = Measure().pipe(Mount.map((width) => Message.CompletedMeasure({ width })))
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = <
  const Name extends string,
  const In extends Command.ArgsInput = {},
  A = never,
  Node = unknown,
  R = never
>(
  name: Name,
  options: Options<In, Node, R> & NoInfer<Given<"args", In, {}>>,
  run: (
    node: Node,
    args: Command.ArgsOf<In>,
    changes: Stream.Stream<Command.ArgsOf<In>>
  ) => Effect.Effect<A, never, R>
): Factory<Command.ArgsOf<In>, A, Node, R> =>
  define(
    name,
    options,
    false,
    (node, args, changes, send) => Effect.flatMap(run(node, args, changes!), send),
    withArgs(options.args)
  )

/**
 * Defines a mount that sends a result for each value of a Stream, for as long
 * as its element lives.
 *
 * **When to use**
 *
 * Use when the work behind a host node reports more than once, such as a
 * chart's clicks, a map's moves or an editor's changes.
 *
 * **Details**
 *
 * As `make`, but the body returns a Stream. Each value goes through the
 * `map` of the latest render and is sent to the component, and a value
 * mapped to `Component.noop` sends nothing. The Stream runs in the mount's
 * Scope, so a listener it adds with `Stream.callback` is removed when the
 * element goes. When the Stream ends, the mount sends nothing more.
 *
 * In a story, each `mounted` step sends one value.
 *
 * **Example** (A widget's events)
 *
 * ```ts import.meta.vitest
 * import { Mount, UiSchema } from "effect/ui"
 * import { Effect, Queue, Schema, Stream } from "effect"
 *
 * interface Editor {
 *   readonly onChange: (f: (text: string) => void) => () => void
 * }
 * declare const createEditor: (node: HTMLElement, text: string) => Editor
 *
 * const Message = UiSchema.TaggedEnum({ ChangedText: { text: Schema.String } })
 *
 * const AttachEditor = Mount.makeStream(
 *   "AttachEditor",
 *   { args: { text: Schema.String } },
 *   (node: HTMLElement, { text }) =>
 *     Stream.callback<string>((queue) =>
 *       Effect.acquireRelease(
 *         Effect.sync(() => createEditor(node, text).onChange((text) => Queue.offerUnsafe(queue, text))),
 *         (unsubscribe) => Effect.sync(unsubscribe)
 *       )
 *     )
 * )
 *
 * // In a view
 * const editor = AttachEditor({ text: "" }).pipe(Mount.map((text) => Message.ChangedText({ text })))
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeStream = <
  const Name extends string,
  const In extends Command.ArgsInput = {},
  A = never,
  Node = unknown,
  R = never
>(
  name: Name,
  options: Options<In, Node, R> & NoInfer<Given<"args", In, {}>>,
  run: (
    node: Node,
    args: Command.ArgsOf<In>,
    changes: Stream.Stream<Command.ArgsOf<In>>
  ) => Stream.Stream<A, never, R>
): Factory<Command.ArgsOf<In>, A, Node, R> =>
  define(
    name,
    options,
    true,
    (node, args, changes, send) => Stream.runForEach(run(node, args, changes!), send),
    withArgs(options.args)
  )

const define = (
  name: string,
  options: {
    readonly args?: Command.ArgsInput | undefined
    readonly paint?: ((node: any, args: any) => void) | undefined
    readonly beforeCommit?: boolean | undefined
  },
  stream: boolean,
  run: Fields["run"],
  kind: Kind
): any => {
  const factory = (args: unknown = {}) =>
    makeIssued({
      ...kind,
      name,
      args,
      stream,
      run,
      resolve: identity,
      paint: options.paint,
      beforeCommit: options.beforeCommit
    })
  Object.defineProperty(factory, "name", { value: name })
  return Object.assign(factory, {
    [DefinitionTypeId]: DefinitionTypeId,
    args: kind.argsSchema
  })
}

const withArgs = (args: Command.ArgsInput | undefined): Kind => {
  const argsSchema = Schema.isSchema(args)
    ? args as Schema.Top
    : Schema.Struct((args ?? {}) as Schema.Struct.Fields)
  let equivalence: ((self: unknown, that: unknown) => boolean) | undefined
  return {
    argsSchema,
    "~args": mountArgs.keeper,
    "~sameArgs"(this: Any, args: unknown) {
      return this.args === args ||
        (equivalence ??= Schema.toEquivalence(argsSchema as Schema.Schema<unknown>))(this.args, args)
    }
  }
}

const alwaysSame = () => true

/**
 * Defines a mount that takes no args.
 *
 * **When to use**
 *
 * Use when work needs only an element's host node, such as focusing or
 * marking it, and no args from the view.
 *
 * **Details**
 *
 * As `make` without `args`: the factory takes nothing, as in
 * `h.div.onMount(Mark())`, and the body gets only the node. It runs once per
 * element and its Scope closes when the element goes. A render never
 * restarts it or gives it updates. `paint` gets only the node.
 *
 * An app whose mounts all come from `node` ships no code for comparing or
 * publishing args. One mount from `make` or `makeStream` brings that code
 * back, and so does `run`, so switching a single mount only helps when
 * nothing else needs args.
 *
 * **Example** (Marking a node)
 *
 * ```ts import.meta.vitest
 * import { Component, Mount } from "effect/ui"
 * import { Effect } from "effect"
 *
 * const Mark = Mount.node("Mark", (node: HTMLDivElement) =>
 *   Effect.sync(() => {
 *     node.dataset.ready = "yes"
 *     return Component.noop
 *   }))
 *
 * // In a view: `h.div.onMount(Mark())`
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.3.0
 */
export const node: {
  <const Name extends string, A = never, Node = unknown, R = never>(
    name: Name,
    run: (node: Node) => Effect.Effect<A, never, R>
  ): NodeFactory<A, Node, R>
  <const Name extends string, A = never, Node = unknown, R = never>(
    name: Name,
    options: {
      readonly paint?: ((node: Node) => void) | undefined
      readonly beforeCommit?: [R] extends [never] ? boolean | undefined : false | undefined
    },
    run: (node: Node) => Effect.Effect<A, never, R>
  ): NodeFactory<A, Node, R>
} = (
  name: string,
  options: {
    readonly paint?: ((node: any) => void) | undefined
    readonly beforeCommit?: boolean | undefined
  } | ((node: any) => Effect.Effect<any, never, any>),
  run?: (node: any) => Effect.Effect<any, never, any>
): any => {
  const body = typeof options === "function" ? options : run!
  return define(
    name,
    typeof options === "function" ? {} : options,
    false,
    (node, _args, _changes, send) => Effect.flatMap(body(node), send),
    { argsSchema: Schema.Struct({}), "~args": undefined, "~sameArgs": alwaysSame }
  )
}

/**
 * Maps what a mount ends with.
 *
 * **When to use**
 *
 * Use to turn a mount's own result into the component's message, in a view.
 *
 * **Details**
 *
 * The name and args are kept, so the log and tests still see the original
 * mount, and a story's `mounted` step still takes the definition's own
 * result. The runtime applies the map of the latest render when the mount
 * ends, so a value the map closes over is current.
 *
 * @stability experimental
 * @category mapping
 * @since 4.2.0
 */
export const map: {
  <A, B>(
    f: (a: A) => B
  ): <R, Node, Source>(
    self: Issued<A, R, Node, Source>
  ) => Issued<B, R, Node, Source>
  <A, R, Node, Source, B>(
    self: Issued<A, R, Node, Source>,
    f: (a: A) => B
  ): Issued<B, R, Node, Source>
} = dual(
  2,
  <A, R, Node, Source, B>(
    self: Issued<A, R, Node, Source>,
    f: (a: A) => B
  ): Issued<B, R, Node, Source> => {
    const resolve = self.resolve
    return makeIssued({ ...self, resolve: (result) => f(resolve(result)) })
  }
)

/**
 * Returns an Effect that runs a mount factory's body with `node` and `args`
 * in the caller's Scope, passing each result to `send`.
 *
 * **When to use**
 *
 * Use when a host runs mounts for a tree rendered elsewhere. For example,
 * a server's `runsMounts` callback can encode args with `argsSchema` and
 * forward updates to a browser. The browser calls `Mount.run` with its
 * local factory and node, then relays results to the server's `send`.
 *
 * **Details**
 *
 * Each reader of the body's `changes` Stream starts with the latest args.
 * Updates from `options.changes` are compared using the args Schema's
 * equivalence; equal args are skipped. Slow readers keep only the latest
 * unread update.
 *
 * The caller's Scope owns the args publisher and closes the body's `changes`
 * Stream. Scoped readers can keep receiving updates after the body returns.
 * If `options.changes` ends normally, readers retain the last args.
 *
 * A defect in `options.changes` while the body runs interrupts the body and
 * fails `Mount.run` with that defect. After the body returns, a defect stops
 * only the publisher; it cannot change the completed run's result.
 *
 * **Example** (Running a mount sent from a server)
 *
 * ```ts import.meta.vitest
 * import { Component, Mount } from "effect/ui"
 * import { Effect, Schema, Stream } from "effect"
 *
 * declare const draw: (canvas: HTMLCanvasElement, points: ReadonlyArray<number>) => void
 * declare const canvas: HTMLCanvasElement
 * // Encoded args and updates received from the server.
 * declare const encoded: unknown
 * declare const encodedChanges: Stream.Stream<unknown>
 * declare const reply: (result: unknown) => Effect.Effect<void>
 *
 * const ChartArgs = Schema.Struct({ points: Schema.Array(Schema.Number) })
 * const DrawChart = Mount.make("DrawChart", { args: ChartArgs }, (canvas: HTMLCanvasElement, _args, changes) =>
 *   Stream.runForEach(changes, ({ points }) => Effect.sync(() => draw(canvas, points))).pipe(
 *     Effect.as(Component.noop)
 *   ))
 *
 * const decode = Schema.decodeUnknownEffect(ChartArgs)
 * const program = Effect.gen(function*() {
 *   const args = yield* decode(encoded)
 *   yield* Mount.run(DrawChart, {
 *     node: canvas,
 *     args,
 *     // Treat invalid updates as defects.
 *     changes: Stream.orDie(Stream.mapEffect(encodedChanges, (u) => decode(u))),
 *     send: reply
 *   })
 * }).pipe(Effect.scoped)
 * ```
 *
 * @stability experimental
 * @category running
 * @since 4.3.0
 */
export const run = <Args, A, Node, R>(
  self: Factory<Args, A, Node, R>,
  options: {
    readonly node: NoInfer<Node>
    readonly args: NoInfer<Args>
    readonly changes?: Stream.Stream<NoInfer<Args>> | undefined
    readonly send: (result: NoInfer<A>) => Effect.Effect<void>
  }
): Effect.Effect<void, never, R | Scope.Scope> =>
  Effect.suspend(() => {
    const issued: Any = (self as any)(options.args)
    const state = mountArgs.make(issued.args)
    const body = issued.run(options.node as never, issued.args, mountArgs.changes(state), options.send as never)
    const changes = options.changes
    let running = body
    if (changes !== undefined) {
      const same = Schema.toEquivalence(issued.argsSchema as Schema.Schema<unknown>)
      running = Effect.flatMap(
        Effect.forkScoped(Stream.runForEach(changes, (args) =>
          Effect.sync(() => {
            if (state.latest !== args && !same(state.latest, args)) mountArgs.publish(state, args)
          }))),
        (publisher) => Effect.raceFirst(body, Effect.andThen(Fiber.join(publisher), Effect.never))
      )
    }
    return Effect.andThen(Effect.addFinalizer(() => Effect.sync(() => mountArgs.close(state))), running)
  })

/**
 * Whether two issued mounts are one mount with the same args: the same name,
 * and args equal by the args Schema's equivalence. The runtime and a story
 * both decide "changed" with it.
 *
 * @internal
 */
export const sameArgs = (self: Any, that: Any): boolean => self.name === that.name && self["~sameArgs"](that.args)
