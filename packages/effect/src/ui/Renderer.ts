/**
 * The renderer: mounts a component tree on a `Host` and keeps it in step with
 * each instance's Model.
 *
 * Rendering is a virtual DOM bounded by components. A message re-runs only the
 * view of the instance that received it, and the diff against its last view
 * stops at a child: a child's nodes belong to the child, and the parent only
 * places, moves or removes them. A child re-renders only when its props change,
 * compared shallowly. Dirty instances render in one flush, parents before
 * children.
 *
 * One render comes before its flush: a message or a query result for an
 * instance renders the dirty instances above it first, so its `update` reads
 * current props. The instance's own view still waits for the flush.
 *
 * The renderer only talks to a `Host`, which the `Renderer` service provides,
 * so switching target is a Layer swap. `Host` is public so third parties can
 * implement one.
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Cause from "../Cause.ts"
import * as Clock from "../Clock.ts"
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Equal from "../Equal.ts"
import * as Hash from "../Hash.ts"
import * as Layer from "../Layer.ts"
import type * as Option from "../Option.ts"
import * as Predicate from "../Predicate.ts"
import type * as AsyncResult from "../reactivity/AsyncResult.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import type * as Scope from "../Scope.ts"
import type * as Stream from "../Stream.ts"
import type * as Component from "./Component.ts"
import * as flushes from "./internal/flushes.ts"
import * as hydrateRun from "./internal/hydrateRun.ts"
import type * as Kernel from "./internal/kernel.ts"
import * as owners from "./internal/owners.ts"
import * as runtime from "./internal/runtime.ts"
import * as services from "./internal/services.ts"
import type * as MessageLog from "./MessageLog.ts"
import type * as Mount from "./Mount.ts"
import type * as View from "./View.ts"

/**
 * How a host reports an event: the event's name, the handler it found on the
 * innermost element with one, and the payload it built.
 *
 * **Details**
 *
 * The handler runs once, synchronously. When it produces a message,
 * `onMessage` runs before the message is sent, while the host's event is
 * still being handled, with the options the handler was set with, so the
 * host can act on them there, such as cancelling the event's default. Each
 * layer of an element that parts of headless components decorated runs it
 * with its own options. It doesn't run when the handler returns `undefined`
 * or fails, or when the instance is gone or not yet started. The result is
 * whether a handler produced a message.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Dispatch = (
  event: string,
  handler: View.Handler<unknown, any>,
  payload: unknown,
  onMessage?: ((options: View.EventOptions) => void) | undefined
) => boolean

/**
 * An element's events as a host reads them: its handlers, the dispatch that
 * runs them and their options.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Events {
  readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  readonly dispatch: Dispatch
  readonly options: Readonly<Record<string, View.EventOptions>>
}

/**
 * How a host reads its elements' events from the renderer when an event
 * fires, instead of storing them per element with `setEvents`.
 *
 * **Details**
 *
 * Each mount calls `connect` once with its `lookup`, and calls the function
 * it returns when the mount ends. A host may serve several mounts at once, so
 * it asks each mount's lookup. `lookup` takes an event's path, innermost node
 * first, as `composedPath()` gives it, and returns, at each index, the events
 * of that node if it is an element of the mount's tree. The renderer reads
 * them from the tree it rendered last, so a node that is no longer in the
 * tree gets no events. While a patch runs, the events it gave an element come
 * first: an event the patch causes, such as one a custom element's
 * `connectedCallback` fires, gets what `setEvents` would have given. The nodes of a
 * detached child are found from its container, for a host that dispatches
 * events there: a host listening on the document gets none from them.
 *
 * `listen` is called where `setEvents` would be, with the handlers and
 * options of an element that has some, so the host can start listening for
 * the events they name. It may be called again with the same names.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface HostEvents<Node> {
  connect(
    lookup: (path: ReadonlyArray<Node>) => ReadonlyArray<Events | undefined>
  ): () => void
  listen(
    handlers: Readonly<Record<string, View.Handler<unknown, any>>>,
    options: Readonly<Record<string, View.EventOptions>>
  ): void
}

/**
 * A mount a host's `runsMounts` function stands in for: the instance's
 * path, the element's node, and the mount the view last rendered there.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface HostMount<Node> {
  readonly path: string
  readonly node: Node
  readonly mount: Mount.Any
}

/**
 * What a target must provide to show views: node operations plus a few
 * capabilities.
 *
 * **Details**
 *
 * The renderer never inserts by index and never relies on comment nodes: a
 * child's node range is computed from its rendered tree. Property values are
 * `unknown`, so a host decides what a property means. Hosts own events: an
 * element's handlers are stored as data with `setEvents`, and the host turns
 * its own events into plain payloads and calls `dispatch` for the innermost
 * element with a handler, so re-rendering never touches listeners. The
 * element's `EventOptions` come with its handlers: a host with cancellable
 * events honours `preventDefault: true` in the options `dispatch` gives
 * `onMessage`, and `preventDefault: "always"` before it calls `dispatch`.
 *
 * A handler value is opaque to the host. It may be a message, a function or
 * a value the renderer made, such as the one standing for every layer of an
 * element that parts of headless components decorated. The host stores it
 * as given and passes that same value back to `dispatch`, never calling or
 * copying it.
 *
 * `createElement` gets props for construction options and an optional parent
 * for context such as namespaces. It must not change or keep the props record.
 * `setProp` sets each prop after the children are placed. Changing a prop
 * never rebuilds the node; give the element a new `key` to remount it.
 *
 * `elements` lists the vocabularies the host shows, by name, or is `"any"`.
 * `controlled` lists the properties re-applied after every patch, since the
 * user may have changed them; the host skips a no-op. A user edit the Model
 * didn't follow isn't patched, so the host puts it back once the event has
 * run. Its members must not change once the host renders. `runsMounts: true`
 * promises each mount the node its vocabulary types, a DOM element for
 * `Html`. A host that never runs `onMount` work, or shows a vocabulary on
 * other nodes, sets it to `false`. A function runs in place of each mount's
 * body, with the mount's lifecycle and log unchanged: `send` delivers a
 * result as the body would, `changes` starts each reader with the latest args
 * and supplies subsequent updates, and the Effect is interrupted when the
 * element goes.
 * Use `Mount.run` to run a local mount factory on another host's node.
 * `commit` is called once at the end of each flush and after mounting, for
 * hosts that apply changes in a batch.
 *
 * `head` receives the head the runtime folded, in the root vocabulary's form
 * (an `HtmlHead` for `Html` when `HtmlHead` is imported, else a title-only
 * `Head`), after the commit of every flush that changed
 * a view, once every instance has adopted. The host diffs it against what it
 * applied last. A mount with `head: false` never calls it. A host without a
 * document, such as a native one, leaves it out and the head is only
 * computed.
 *
 * `hydration` describes how to read server-rendered nodes. Both `mount` and
 * `hydrate` build fresh nodes even when the host provides it.
 *
 * `visible`, if given, says whether the host shows `node`: `false` when it
 * or an ancestor is hidden, or it's off the host's tree. Key and paste
 * Subscriptions skip an instance whose first node it hides. A host without
 * it shows every placed node.
 *
 * `fits`, if given, says whether `node`, made under another parent, can move
 * under `parent` as it is: `false` for an HTML element moving into an SVG
 * one. A bound child moved where its nodes don't fit is drawn again there,
 * keeping its Model. A host without it moves every node.
 *
 * `events`, if given, has the host read an element's events from the
 * renderer when an event fires, so the host stores nothing per element and
 * `setEvents` is never called. A host without it gets `setEvents`.
 *
 * `removeChildren`, if given, removes `nodes`, all children of `parent`, at
 * once, as `remove` on each would. The renderer may call it when a patch
 * removes every node of a list, so a host can clear a parent that holds
 * nothing else in one step. A host without it gets `remove` for each node.
 *
 * `unmounting`, if given, is called once when a mount's Scope closes, before
 * its instances close or its nodes are removed, so a host such as a terminal
 * can keep the last frame. `nodes` are the mount's own top-level nodes in
 * `container`, in order and still attached, including the empty text node a
 * blank view leaves. If it throws, the mount still tears down and closing the
 * Scope dies with the error. The `BrowserHost` DOM path, and a mount whose
 * Scope closed before it placed anything, never call it.
 *
 * `viewTransition`, if given, is called for a flush that renders an update
 * whose step called `$.viewTransition`, before it renders, with the rest of
 * the flush as `update` and the types the steps asked for. The host calls
 * `update` once, now or later, such as inside `document.startViewTransition`.
 * Until it does, the flush waits, and what arrives meanwhile renders in it,
 * without adding its types.
 * Once the root has closed, `update` does nothing. A host without it ignores
 * the request, and the flush runs as any other. The first mount never calls
 * it.
 *
 * `hot: true` lets a hot-reload runtime swap the code of a component mounted
 * on the host without losing its state, as Vite's does in the browser. In
 * development, `mount` registers its root with the hook at
 * `globalThis[Symbol.for("effect/ui/hot/swap")]`, which takes the first
 * and the next exports of a module and the names of its components, swaps
 * them in place and returns `true`, or returns `false` when the change
 * needs a reload. In production it does nothing.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Host<Node> {
  createElement(
    tag: string,
    props: Readonly<Record<string, unknown>>,
    parent?: Node | undefined
  ): Node
  createText(text: string): Node
  setText(node: Node, text: string): void
  /**
   * Sets an attribute of `node`, or removes it when `value` is `undefined`.
   * `previous` is the value the renderer takes the attribute to hold before
   * the call: the one it last set, or the one hydration read from the node,
   * and `undefined` when it holds none.
   */
  setAttr(
    node: Node,
    name: string,
    value: string | undefined,
    previous?: string | undefined
  ): void
  setProp(node: Node, name: string, value: unknown): void
  insertBefore(parent: Node, node: Node, ref: Node | undefined): void
  remove(node: Node): void
  /** The node's parent, or `undefined` once it's removed. `instanceAt` relies on this. */
  parentOf(node: Node): Node | undefined
  nextOf(node: Node): Node | undefined
  setEvents(
    node: Node,
    handlers: Readonly<Record<string, View.Handler<unknown, any>>>,
    dispatch: Dispatch,
    options: Readonly<Record<string, View.EventOptions>>
  ): void
  readonly elements: ReadonlyArray<string> | "any"
  readonly controlled: ReadonlySet<string>
  readonly runsMounts:
    | boolean
    | ((
      mount: HostMount<Node>,
      send: (result: unknown) => Effect.Effect<void>,
      changes: Stream.Stream<unknown>
    ) => Effect.Effect<void>)
  /**
   * Returns `attrs` keyed by the names `setAttr` stores them under on `node`,
   * the later of two aliases winning, so that updating or removing a losing
   * alias does not change the winning one. May return `attrs` itself. The
   * names it returns are passed to `setAttr` as they are.
   */
  readonly normalizeAttrs?:
    | ((
      node: Node,
      attrs: Readonly<Record<string, string>>
    ) => Readonly<Record<string, string>>)
    | undefined
  readonly commit?: (() => void) | undefined
  readonly head?: ((head: any) => void) | undefined
  readonly visible?: ((node: Node) => boolean) | undefined
  readonly fits?: ((parent: Node, node: Node) => boolean) | undefined
  readonly hydration?: Hydration<Node> | undefined
  readonly removeChildren?:
    | ((parent: Node, nodes: ReadonlyArray<Node>) => void)
    | undefined
  readonly events?: HostEvents<Node> | undefined
  readonly viewTransition?:
    | ((update: () => void, types: ReadonlyArray<string>) => void)
    | undefined
  readonly unmounting?:
    | ((container: Node, nodes: ReadonlyArray<Node>) => void)
    | undefined
  readonly hot?: boolean | undefined
}

/**
 * How a host reads the nodes a server rendered, so hydration can adopt them.
 *
 * **Details**
 *
 * The server brackets an instance's nodes with two markers carrying its path,
 * `<!--[path-->` and `<!--]path-->` in HTML, except for a declared child whose
 * state is shipped, whose component provides no `Layer`, and whose view's root
 * is an element: that child is written as its element alone, and hydration
 * matches it by position when its path is in the state. Hydration still
 * accepts marker pairs for any child. `inspect` tells the renderer what a node
 * is: an element by tag, a text node, one of those markers, or anything else,
 * which never matches. Siblings are read with the host's `nextOf`. An element
 * whose content the host parses as text only, such as an HTML `textarea`, is
 * marked `textOnly`: the server writes only its text, and hydration adopts the
 * element but builds its children fresh.
 *
 * `adoptProp`, if given, sets a property of an adopted element in place of
 * `setProp`, so the host can keep what the user changed in the server's
 * nodes before they adopted. A host without it gets `setProp`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Hydration<Node> {
  firstChild(node: Node): Node | undefined
  inspect(node: Node):
    | {
      readonly _tag: "Element"
      readonly tag: string
      readonly textOnly?: boolean | undefined
    }
    | { readonly _tag: "Text"; readonly text: string }
    | { readonly _tag: "Open"; readonly path: string }
    | { readonly _tag: "Close"; readonly path: string }
    | { readonly _tag: "Other" }
  getAttr(node: Node, name: string): string | undefined
  readonly adoptProp?:
    | ((node: Node, name: string, value: unknown) => void)
    | undefined
}

/**
 * What a server render hands the client: each instance's Schema-encoded
 * Model and query results by path, the paths to build fresh, and the query entries the
 * server's per-request cache settled.
 *
 * **Details**
 *
 * `~deferred` lists instances the client builds fresh instead of adopting:
 * a provided Layer kept off the server, and state that can't be shipped. A
 * deferred path covers its subtree.
 *
 * `~query` holds every entry that settled on the server, a typed Failure
 * included, by query name and args key. The client's cache hydrates from it,
 * so a watch over a shipped entry doesn't fetch while the hydration window is
 * open. An entry still in flight at the budget isn't shipped, and the client
 * fetches it. `~pending` lists the entries whose results follow in the same
 * response, from `HtmlServer.renderToStream`: the client waits for those
 * instead, for no longer than its `deadline`. `~static` is set by a render
 * with `static: true`, and `~key` by a render with `key` so hydration mounts
 * at the same root path.
 *
 * An instance whose component has `onPropsChange` is saved as `{ model,
 * props }`, with `queries` when it has queries, its props encoded with its
 * props Schema. Props that hold a `Schema.Redacted` or don't encode to JSON
 * synchronously are left out. If the saved props decode synchronously and
 * differ from the current props, the instance gets `onPropsChange`'s message
 * before its first render. Otherwise it adopts the Model without a message.
 *
 * `~props` holds the root's props, encoded with its props Schema, from a
 * render with `includeProps: true`. Use `HtmlHydrate.decodeProps` to read them.
 *
 * `~reported` holds, by path, a provider's reports from its readers, encoded
 * with its `collects.schema`, unless it has none. A provider that adopts its
 * Model starts from them, so its first render matches the server's and its
 * `collects.onChange` runs only if the client's reports differ, even with no
 * reader left to report. The comparison waits until nothing below the provider
 * is still building its Layer to adopt. A provider whose `collects.schema` holds
 * a `Schema.Redacted` can't ship them, so it's deferred with its subtree.
 *
 * **Gotchas**
 *
 * Query data is public: a query's success, error and args are in the state
 * even when no view renders them.
 *
 * An instance whose Model or query Schemas hold a `Schema.Redacted` is
 * never in the state: it's deferred, so the client builds it and its
 * subtree fresh, and the server logs a warning once per component.
 *
 * The client decodes the state with its own Schemas, so it has to come from a
 * server on the same build. A path whose state doesn't decode isn't adopted:
 * the client runs `init` and builds it and its subtree fresh. Only `~query`
 * hydrates the cache. Without it, every query fetches again, and instances
 * whose snapshots reference `~query` are built fresh rather than adopted.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface State {
  readonly [path: string]: unknown
  readonly "~deferred"?: ReadonlyArray<string> | undefined
  readonly "~query"?: unknown
  readonly "~pending"?: {
    /** In milliseconds. `null` for none. */
    readonly deadline: number | null
    readonly queries: ReadonlyArray<readonly [query: string, argsKey: string]>
  } | undefined
  readonly "~props"?: unknown
  readonly "~reported"?: { readonly [path: string]: unknown } | undefined
  readonly "~static"?: boolean | undefined
  readonly "~key"?: string | undefined
}

/**
 * A node of a server-rendered tree. A `Range` is one instance's nodes, a
 * slot's content, or the `fallback` of a child, under its path. A declared
 * child whose state is shipped, whose component provides no `Layer`, and whose
 * view's root is an element is emitted as that `Element` without a wrapping
 * `Range`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type ServerNode =
  | {
    readonly _tag: "Element"
    readonly tag: string
    readonly attrs: Readonly<Record<string, string>>
    readonly props: Readonly<Record<string, unknown>>
    readonly children: ReadonlyArray<ServerNode>
  }
  | { readonly _tag: "Text"; readonly text: string }
  | {
    readonly _tag: "Range"
    readonly path: string
    readonly children: ReadonlyArray<ServerNode>
  }

/**
 * The server render result, including state for hydration and reported failures.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Prerendered<out Model, out H = unknown> {
  readonly nodes: ReadonlyArray<ServerNode>
  readonly state: State
  /** The root's Model after the server run, or `undefined` if the root failed. */
  readonly model: Model | undefined
  /** The head folded with the root vocabulary's merge: an `HtmlHead` for `Html`. */
  readonly head: H
  /** Failures in reporting order; empty if none were reported. */
  readonly failures: ReadonlyArray<ServerFailure>
}

/**
 * A server render failure, excluded from serialized state. `path` identifies
 * the failed instance; `~deferred` may instead list an ancestor whose subtree
 * hydration rebuilds. Intentional deferrals do not produce failures.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ServerFailure {
  readonly path: string
  readonly in: MessageLog.FailedIn
  readonly cause: Cause.Cause<unknown>
}

/**
 * The `Renderer` service: the `Host` a tree is mounted on.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export interface Renderer {
  readonly host: Host<any>
}

/**
 * The `Renderer` service.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export const Renderer: Context.Service<Renderer, Renderer> = services.Renderer

/**
 * Provides a `Host` to mount on.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = <Node>(host: Host<Node>): Layer.Layer<Renderer> => Layer.succeed(Renderer, { host })

/**
 * A name for an element, so a Command can reach its host node.
 *
 * **Details**
 *
 * Refs are declared at module level and typed by the node they reach, so a
 * vocabulary types them by tag. A ref resolves within the instance that issued
 * the Command, so two instances never collide. `at` derives a ref for one row
 * of a list.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Ref<in out Node> extends Equal.Equal {
  readonly name: string
  /** The name plus any `at` keys: what the element stores. */
  readonly key: string
  /** A ref for one row: `Row.at(id)`. */
  readonly at: (key: string | number) => Ref<Node>
  readonly "~Node"?: (_: Node) => Node
}

/**
 * Declares a ref. A vocabulary wraps this to type the node by tag.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const ref = <Node = unknown>(name: string): Ref<Node> => refAt(name, name)

const refEquals = (self: Ref<any>, that: unknown): boolean => isRef(that) && self.key === that.key

const RefProto = {
  [Equal.symbol](this: Ref<any>, that: unknown): boolean {
    return refEquals(this, that)
  },
  [Hash.symbol](this: Ref<any>): number {
    return Hash.string(this.key)
  }
}

const refAt = <Node>(name: string, key: string): Ref<Node> => {
  const ref = Object.create(RefProto)
  ref.name = name
  ref.key = key
  ref.at = (row: string | number) => refAt(name, `${key}[${row}]`)
  return ref
}

const isRef = (u: unknown): u is Ref<any> =>
  Predicate.hasProperty(u, "name") && typeof u.name === "string" &&
  Predicate.hasProperty(u, "key") &&
  typeof u.key === "string" && Predicate.hasProperty(u, "at") &&
  typeof u.at === "function"

/**
 * The Schema of a ref in a Command's `args`: it encodes to the ref's `key`.
 *
 * **Details**
 *
 * The log shows a ref Command's args through it. Decoding a key gives a ref
 * with that key, named by the part before any `at` keys.
 *
 * **Gotchas**
 *
 * The name is read up to the first `[`, so a ref whose name contains `[`
 * decodes with a shorter name. Its `key` is still exact, and the runtime
 * resolves refs by key.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const Ref: Schema.decodeTo<Schema.declare<Ref<any>>, Schema.String> = Schema.String.pipe(
  Schema.decodeTo(
    Schema.declare(isRef, { expected: "Renderer.Ref", toEquivalence: () => refEquals }),
    SchemaTransformation.transform({
      decode: (key: string): Ref<any> => {
        const at = key.indexOf("[")
        return refAt(at < 0 ? key : key.slice(0, at), key)
      },
      encode: (ref: Ref<any>) => ref.key
    })
  )
)

/**
 * How a Command reaches an element of the instance that issued it.
 *
 * **Details**
 *
 * `lookup` waits until the render the issuing `update` caused has been
 * committed, and returns `Option.none()` for a ref that isn't rendered. The
 * runtime gives every Command run one, so it's a framework service and never
 * part of a component's requirements.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export interface Refs {
  readonly lookup: <Node>(ref: Ref<Node>) => Effect.Effect<Option.Option<Node>>
}

/**
 * The `Refs` service.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export const Refs: Context.Service<Refs, Refs> = services.Refs

/**
 * One phase that took longer than its budget, from `slowPhases`.
 *
 * **Details**
 *
 * - `update`: one `update` call, with its message.
 * - `view`: one view call, without its children's views, which run later.
 * - `flush`: one render pass, including every view, the host writes and the
 *   `committed` callbacks. The first mount is one flush, from its first
 *   `init`. A flush held for a view transition is reported once it commits,
 *   without the time spent waiting for the browser.
 *
 * A view's time also counts toward its flush. A view rendered before a
 * message's `update` runs outside any flush.
 *
 * `duration` and `budget` are in milliseconds.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SlowPhase =
  | {
    readonly phase: "update"
    readonly path: string
    readonly component: string
    readonly message: unknown
    readonly duration: number
    readonly budget: number
  }
  | {
    readonly phase: "view"
    readonly path: string
    readonly component: string
    readonly duration: number
    readonly budget: number
  }
  | {
    readonly phase: "flush"
    readonly duration: number
    readonly budget: number
  }

/**
 * Reports each `update`, view or flush that takes longer than its budget, in
 * every tree mounted with this Layer.
 *
 * **Details**
 *
 * A phase without a budget isn't timed, one within its budget allocates
 * nothing, and one that throws isn't reported. Time comes from the `Clock`'s
 * monotonic reading, so tests can script it. `onSlow` runs synchronously, and
 * an error it throws is logged with `Effect.logError`.
 *
 * **Gotchas**
 *
 * `message` is the raw message, not redacted. Send only what you need, such
 * as its `_tag`, to a remote service.
 *
 * **Example** (Reporting slow phases)
 *
 * ```ts
 * import { Renderer } from "effect/ui"
 *
 * const SlowPhases = Renderer.slowPhases({
 *   update: "4 millis",
 *   view: "16 millis",
 *   flush: "16 millis",
 *   onSlow: (slow) => console.warn(slow.phase, slow.duration)
 * })
 * ```
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const slowPhases = (options: {
  readonly update?: Duration.Input | undefined
  readonly view?: Duration.Input | undefined
  readonly flush?: Duration.Input | undefined
  readonly onSlow: (slow: SlowPhase) => void
}): Layer.Layer<never> => {
  const update = budgetOf(options.update)
  const view = budgetOf(options.view)
  const flush = budgetOf(options.flush)
  return Layer.succeed(services.SlowPhases, (ctx): Kernel.Slow => {
    const clock = Context.get(ctx, Clock.Clock)
    const now = () => clock.monotonicTimeNanosUnsafe()
    const since = (from: bigint) => Number(now() - from) / 1_000_000
    const report = (slow: SlowPhase) => {
      try {
        options.onSlow(slow)
      } catch (error) {
        Effect.runForkWith(ctx)(
          Effect.logError(
            "Renderer.slowPhases: onSlow failed",
            Cause.die(error)
          )
        )
      }
    }
    // The nanoseconds a flush ran before a transition held it.
    let carried = BigInt("0")
    return {
      now,
      update: update === undefined ? undefined : (from, inst, message) => {
        const duration = since(from)
        if (duration > update) {
          report({
            phase: "update",
            path: inst.path,
            component: inst.component.definition.name,
            message,
            duration,
            budget: update
          })
        }
      },
      view: view === undefined ? undefined : (from, inst) => {
        const duration = since(from)
        if (duration > view) {
          report({
            phase: "view",
            path: inst.path,
            component: inst.component.definition.name,
            duration,
            budget: view
          })
        }
      },
      flush: flush === undefined ? undefined : (from, held) => {
        const spent = carried + now() - from
        carried = held ? spent : BigInt("0")
        if (held) return
        const duration = Number(spent) / 1_000_000
        if (duration > flush) {
          report({ phase: "flush", duration, budget: flush })
        }
      }
    }
  })
}

const budgetOf = (input: Duration.Input | undefined): number | undefined =>
  input === undefined ? undefined : Duration.toMillis(input)

/**
 * Registers synchronous callbacks before the current tree's renderer writes
 * and after the following commit, until the Scope closes.
 *
 * **When to use**
 *
 * Use to read layout for FLIP animations or scroll anchoring before and after
 * nodes move, including nodes whose views did not re-render.
 *
 * **Details**
 *
 * - `before` runs before the first renderer write since the last commit,
 *   including dirty ancestors rendered before a message's `update`.
 * - `after` runs once per pair, after the host's `commit`, new mounts and
 *   `onCommit` Commands run. A render they queue gets its own pair. If they
 *   trigger a renderer write, the pending `after` runs before that write.
 * - A flush with no rendering or other renderer writes runs neither callback.
 *   An unchanged view still runs both, since `before` runs before the diff.
 * - Registrations join the next pair, never one already open. A hook registered
 *   by a mount does not observe the render that started that mount.
 * - Closing the Scope stops both callbacks, including a pending `after`.
 *   Exceptions thrown by either callback are logged with `Effect.logError`.
 *
 * **Gotchas**
 *
 * `before` must only read; sending messages or writing to the host is unsupported.
 * `after` may do both. A renderer write triggered by `after` runs all remaining
 * `after` callbacks before opening the next pair. Direct host writes, such as
 * setting `scrollTop`, do not trigger these callbacks.
 *
 * Outside a mounted tree, `onFlush` registers nothing.
 *
 * **Example** (Animating moved rows)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Component, Mount, Renderer } from "effect/ui"
 *
 * const AnimateLayout = Mount.make("AnimateLayout", {}, (list: HTMLElement) =>
 *   Effect.gen(function*() {
 *     const rects = new Map<Element, DOMRect>()
 *     yield* Renderer.onFlush({
 *       before: () => {
 *         for (const row of list.children) rects.set(row, row.getBoundingClientRect())
 *       },
 *       after: () => {
 *         for (const [row, from] of rects) {
 *           const to = row.getBoundingClientRect()
 *           if (row.isConnected && from.top !== to.top) {
 *             row.animate([{ translate: `0 ${from.top - to.top}px` }, { translate: "0" }], 200)
 *           }
 *         }
 *         rects.clear()
 *       }
 *     })
 *     return Component.noop
 *   }))
 * ```
 *
 * @stability experimental
 * @category resource management
 * @since 4.2.1
 */
export const onFlush: (options: {
  readonly before?: (() => void) | undefined
  readonly after?: (() => void) | undefined
}) => Effect.Effect<void, never, Scope.Scope> = flushes.onFlush

/**
 * A mounted tree.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Root<out Model, in Msg, in Props = never> {
  /** The root instance's path, `/<name>` or `/<name>[<key>]` when keyed. */
  readonly path: string
  /** The session the message log groups this mount's entries under. */
  readonly session: string
  /** The root's current Model, or `undefined` before `init` or after a crash. */
  readonly model: () => Model | undefined
  /** Sends a message to the root, as if from outside the tree. */
  readonly send: (message: Msg) => void
  /** Gives the root new props without remounting, as a parent does a child. */
  readonly setProps: (props: Props) => void
  /**
   * Completes once no instance is waiting for hydration, immediately for
   * a fresh mount. Head sync and the router's announcements start with
   * the commit of the flush that finished adoption, which may still be
   * running when this completes, so don't expect the document head to show
   * it yet.
   */
  readonly adopted: Effect.Effect<void>
}

/**
 * An instance of a mounted root, as its `MessageLog` entries name it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface Instance {
  /** The number the instance's `MessageLog` entries carry. */
  readonly instance: number
  readonly path: string
  /** The component's name. */
  readonly component: string
}

/**
 * Returns the instance of `root` that owns a host node, or `undefined`.
 * With `root.session`, its `instance` finds the instance's `MessageLog`
 * entries.
 *
 * **Details**
 *
 * Slot content belongs to the instance that passed it. An element with a
 * headless component's part belongs to that component, or the outermost owner
 * when parts are composed. Other rendered nodes belong to the instance whose
 * view wrote them. A node the renderer didn't create belongs to the owner of
 * its nearest rendered ancestor, found with `Host.parentOf`.
 *
 * Returns `undefined` for the container, nodes outside it, nodes of a nested
 * root, nodes of unplaced bound children, removed nodes, and every node
 * once the root has closed. Without a `MessageLog`, instances are
 * unnumbered, so it always returns `undefined`.
 *
 * @stability experimental
 * @category inspection
 * @since 4.2.0
 */
export const instanceAt = (
  root: Root<unknown, never, never>,
  node: unknown
): Instance | undefined => {
  const live = root as unknown as runtime.Root
  const owner = owners.lookup(live)(node)
  const instance = owner && live.numberOf(owner)
  return instance === undefined ? undefined : {
    instance,
    path: owner!.path,
    component: owner!.component.definition.name
  }
}

/**
 * Looks up a mounted component within `root` by the `instance` number in its
 * `MessageLog` entries. Returns a handle for inspection and dispatch, or
 * `undefined` if no mounted instance has that number.
 *
 * **Details**
 *
 * Without an enabled `MessageLog`, instances are unnumbered, so this returns
 * `undefined`.
 *
 * @stability experimental
 * @category inspection
 * @since 4.2.0
 */
export const instance = (
  root: Root<unknown, never, never>,
  number: number
): ControlledInstance | undefined => {
  const live = root as unknown as runtime.Root
  return runtime.controlledInstance(live, live.find(number))
}

/**
 * A mounted component's metadata, message schema, and dispatch function.
 *
 * **Details**
 *
 * Running the effect returned by `dispatch` sends a message to this component
 * in its own step, waiting for a view transition that blocks the component.
 * The logged `Update` has source `{ _tag: "Dispatch" }`, as with the root's
 * `send`. The effect returns the outcome described by `Dispatched`.
 *
 * Dispatch does not decode the message. Tools accepting JSON must decode it
 * with the `message` schema first.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ControlledInstance extends Instance {
  /** The component's `message` Schema. */
  readonly message: Schema.Top
  /** Returns an effect that sends a message and reports the outcome. */
  readonly dispatch: (message: unknown) => Effect.Effect<Dispatched>
}

/**
 * The outcome of running a `ControlledInstance.dispatch` effect.
 *
 * **Details**
 *
 * `Updated` carries the `seq` of the logged `Update` entry. `Failed` carries
 * the `seq` of the `Failed` entry logged when `update` threw.
 *
 * `Ignored` gives a reason: `closed`, `waiting` to adopt server nodes, or
 * `frozen` means `update` did not run. `unchanged` means `update` ran but
 * returned `undefined`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Dispatched =
  | { readonly _tag: "Updated"; readonly seq: number }
  | { readonly _tag: "Failed"; readonly seq: number }
  | {
    readonly _tag: "Ignored"
    readonly reason: "closed" | "waiting" | "frozen" | "unchanged"
  }

/**
 * What `mount` requires for a root with vocabulary `V`: the vocabulary's host
 * marker, or nothing for a host-neutral root.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.0
 */
export type HostOf<V> = [V] extends [never] ? never
  : V extends View.Elements ? V["Host"]
  : never

interface MountOptions<V extends View.Elements, RF, Events> {
  readonly fallback?:
    | ((
      failure: AsyncResult.Failure<never, unknown>,
      h: View.WithTags<never, {}, V>
    ) => View.Content<never, RF>)
    | undefined
  readonly query?: QueryOptions | undefined
  readonly head?: boolean | undefined
  readonly onEmit?: ((event: Events) => void) | undefined
}

/**
 * Mounts a component tree in `container` on the `Renderer`'s host, for the
 * life of the current Scope.
 *
 * **Details**
 *
 * Every instance gets its own child Scope. Commands, Subscriptions and
 * provided Layers run in it, and closing the Scope unmounts the tree. Every
 * child is a failure boundary: a failed child shows its `fallback` until
 * its key changes. When the root itself fails, `fallback` is shown in its place
 * and the log records the root's `Failed` and `Unmounted`.
 *
 * Mounting requires the root vocabulary's host marker, so mounting a root on
 * the wrong host is a type error. Nested components are checked when they
 * mount, and a mismatch fails that child.
 *
 * `props` is the root's props or an Effect of them, such as
 * `Router.props(AppRoute)`. An Effect is run once, before `init`, and its
 * requirements are added to the mount's. `init` still only sees plain props,
 * so a Story or a test can pass them directly.
 *
 * It builds every node fresh. Use `hydrate` to start from prerendered
 * state or `HtmlHydrate.hydrate` to adopt server-rendered HTML.
 *
 * `onEmit` receives the root's events in emission order, as a parent's
 * `onEmit` would; without it nothing is retained. `init`'s events arrive
 * before `mount` returns and an update's inside `send`, both before the
 * container shows the new view, so don't read the container from the
 * callback. If the callback throws, the root fails `in` `"onEmit"` and the
 * transition's remaining events are dropped.
 *
 * The mount owns the head: on every flush that changed a view it folds the
 * placed tree's head with the root vocabulary's merge, and gives it to the
 * host's `head` once every instance has adopted. Two siblings that set one
 * single slot, such as the title, are reported to `Query.Problems` as a
 * `Head.Conflict`. With `head: false`, for a mount embedded in a page
 * something else owns, the head is computed and the Router still reads its
 * title, but the host is never given it.
 *
 * `key` changes the root's path from `/<name>` to `/<name>[<key>]`.
 * Use distinct keys when mounting the same root component more than once
 * in one document to avoid generated element id collisions.
 *
 * **Gotchas**
 *
 * Any Effect passed as `props` is run, so a root's props can't themselves be
 * an Effect. Props decoded from a Schema never are.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const mount: <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  props: Component.PropsInput<Props, never, RP>,
  container: unknown,
  options?: MountOptions<V, RF, Events> & { readonly key?: string | undefined }
) => Effect.Effect<
  Root<Model, Msg, Props>,
  never,
  R | RF | RP | HostOf<V> | Renderer | Scope.Scope
> = runtime.mount as any

/**
 * Mounts a component tree on the Renderer's host for the life of the current
 * Scope, building fresh nodes from prerendered state.
 *
 * **Details**
 *
 * Pass `state` from `prerender` or `HtmlServer.renderToHtml` on the same build.
 * The options are the same as for `mount` except that the root key comes
 * from `state["~key"]`. Each instance decodes its Model by path. A missing,
 * deferred or undecodable entry starts that instance and its subtree from
 * `init`. The query cache hydrates from `~query` and the Router still
 * determines the current location.
 *
 * Hydration suppresses events from `init` for each instance whose Model it
 * restores. If the root falls back to `init`, `onEmit` receives its events
 * as it does with `mount`.
 *
 * **Gotchas**
 *
 * Hydration runs Commands from `init` even when the Model decodes, so
 * restoring a live session this way could repeat their effects. To adopt
 * existing DOM nodes, use `HtmlHydrate.hydrateEffect`.
 *
 * @see {@link mount}
 * @see {@link prerender}
 * @stability experimental
 * @category constructors
 * @since 4.2.2
 */
export const hydrate = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RF = never,
  RP = never
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  { props, container, state, ...options }: MountOptions<V, RF, Events> & {
    readonly props: Component.PropsInput<Props, never, RP>
    readonly container: unknown
    readonly state: State
  }
): Effect.Effect<
  Root<Model, Msg, Props>,
  never,
  R | RF | RP | HostOf<V> | Renderer | Scope.Scope
> =>
  Effect.suspend(() =>
    runtime.mount(component as unknown as Component.Any, props, container, {
      ...options,
      onEmit: options.onEmit as Kernel.Tree["onEmit"],
      key: state["~key"],
      hydrate: hydrateRun.hydrating(state)
    })
  )

/**
 * Cache-wide options for the query cache a mount owns. The app never
 * provides the cache, so they go through `mount` or `hydrate`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface QueryOptions {
  /** How long an entry stays once nothing watches it. 5 minutes by default; a query can override it. */
  readonly idleTimeToLive?: Duration.Input | undefined
}

/**
 * Runs a component tree the way a server renders it, and returns the tree to
 * serialise. Server renderers such as `HtmlServer.renderToHtml` build on it.
 *
 * **Details**
 *
 * The tree renders synchronously. Provided Layers are built, and data comes
 * from queries: a per-request cache fetches each key at most once, ignores
 * `staleTime`, and dispatches each watch when its entry settles, so a watch
 * message that changes a query's args fetches the next key in the same
 * render. No Command runs: `init`'s are dropped silently, and one from
 * `update` is dropped, logged as `CommandDropped` with reason `"server"`
 * and reported as `Command.ServerCommandIssued` unless it is marked with
 * `Command.skipOnServer`. `Command.interrupt` is ignored. Events are
 * applied, so a child can change its parent. Subscriptions other than query
 * watches, and `onMount` work, never run.
 *
 * Rendering waits until nothing is in flight or `budget` (default 500 ms) is
 * spent, whichever comes first. Any fetch in flight holds it, a prefetch
 * nobody renders included. The budget limits waiting on Layers and fetches,
 * not the render itself. A Layer that missed it, or that a `provide` kept off
 * the server with `{ server: false }`, defers its instance. A fetch that
 * missed it is interrupted and its entry isn't shipped, so the client fetches
 * it. A budget of 0 starts no fetch. The tree and the cache are serialised
 * once, in document order, and its Scopes are closed.
 *
 * `static: true` is for HTML built at deploy or held in a CDN. It is written
 * into the state, and the client hydrates every entry with an unknown age: an
 * entry is stale, and refetches once, unless its query's `staleTime` is
 * `"Infinity"`, and there is no fetch-free window.
 *
 * `elements` lists the vocabularies the server renders, by name, as a host's
 * `elements` does.
 *
 * Use distinct `key` options for repeated roots in one document. The key
 * sets the root's path to `/<name>[<key>]` and is saved in state for hydration.
 *
 * `includeProps: true` adds the root's props to the state as `~props`,
 * as `HtmlServer.renderToHtml` describes.
 *
 * `props` may be an Effect, as with `mount`: it is run once, before `init`,
 * and its requirements are added to the render's. The client resolves its
 * own, so with `Router.props` both sides read the route from their Router.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const prerender: <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  RP = never
>(
  component: Component.Members<Name, Props, Model, Msg, Events, R, V, any>,
  props: Component.PropsInput<Props, never, RP>,
  options?: {
    readonly budget?: Duration.Input | undefined
    readonly elements?: ReadonlyArray<string> | "any" | undefined
    readonly key?: string | undefined
    readonly static?: boolean | undefined
    readonly includeProps?: boolean | undefined
  }
) => Effect.Effect<Prerendered<Model, View.HeadValue<V>>, never, R | RP> = (
  component,
  props,
  options
) =>
  runtime.prerender(component as any, props, {
    budget: options?.budget ?? "500 millis",
    elements: options?.elements ?? "any",
    key: options?.key,
    static: options?.static,
    includeProps: options?.includeProps
  }) as Effect.Effect<Prerendered<any, any>>
