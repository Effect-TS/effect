/**
 * The NativeScript host for the `NativeScript` vocabulary: mounts
 * `NativeScript.component` trees onto `@nativescript/core` views, such as
 * `StackLayout`, `GridLayout`, `Label` and `TextField`, and provides the
 * `NativeScript.Host` service `NativeScriptCommand` runs through.
 *
 * @stability experimental
 * @since 4.2.0
 */
import {
  AbsoluteLayout,
  ActivityIndicator,
  Application,
  Button,
  ContentView,
  DockLayout,
  FlexboxLayout,
  Frame,
  GridLayout,
  Image,
  Label,
  LayoutBase,
  Page,
  Progress,
  ScrollView,
  SearchBar,
  Slider,
  StackLayout,
  Switch,
  TextField,
  TextView,
  type View as NSView,
  WrapLayout
} from "@nativescript/core"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import type * as Scope from "effect/Scope"
import type * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import type * as View from "effect/ui/View"
import { makeHostService } from "./internal/nativeScriptServices.ts"
import { ensureRuntimeGlobals } from "./internal/services.ts"
import * as NativeScript from "./NativeScript.ts"

/**
 * Stands in for text in the tree, such as the empty text node a blank view
 * leaves. It never reaches a native view: NativeScript layouts hold no text.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface NativeScriptTextNode {
  readonly _kind: "text"
  text: string
}

/**
 * A node of the host's tree: a NativeScript view or a text placeholder.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type NativeScriptNode = NSView | NativeScriptTextNode

/**
 * The class `NativeScriptHost` instantiates for a tag.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type ElementConstructor = new() => NSView

/**
 * Passes when a root component renders the NativeScript vocabulary or is
 * host-neutral, and otherwise names the host its vocabulary requires.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type NativeScriptRoot<V> = [Renderer.HostOf<V>] extends [NativeScript.Host] ? unknown
  : {
    readonly "NativeScriptHost.mount shows NativeScript elements. This root's vocabulary needs": Renderer.HostOf<V>
  }

/**
 * Options accepted by {@link makeHost} and {@link layer}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MakeHostOptions {
  /** Classes for tags, over the built-in `@nativescript/core` ones. */
  readonly elements?: Readonly<Record<string, ElementConstructor>> | undefined
  /** Called whenever the head's title changes. */
  readonly onTitle?: ((title: string) => void) | undefined
}

/**
 * Options accepted by {@link mount} and {@link mountEffect}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface MountOptions<V extends View.Elements, RF = never, Events = unknown> {
  /** Receives the root's events in emission order, as for `Renderer.mount`. */
  readonly onEmit?: ((event: Events) => void) | undefined
  readonly fallback?:
    | ((
      failure: AsyncResult.Failure<never, unknown>,
      h: View.WithTags<never, {}, V>
    ) => View.Content<never, RF>)
    | undefined
  readonly query?: Renderer.QueryOptions | undefined
  readonly head?: boolean | undefined
  readonly host?: MakeHostOptions | undefined
}

/**
 * Options accepted by {@link run}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface RunOptions<V extends View.Elements, RF = never, Events = unknown, R = never>
  extends MountOptions<V, RF, Events>
{
  /** The `ActionBar` title until the tree sets `Head.title`. */
  readonly title?: string | undefined
  /** Provides the services the app requires. */
  readonly layer?: Layer.Layer<R, never, never> | undefined
}

/**
 * The props the host keeps as the app set them: a user edit of a text input,
 * `switch` or `slider` the app does not accept is reverted.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.0
 */
export const controlledProps: ReadonlySet<string> = new Set(["text", "checked", "value"])

const builtInElements: Readonly<Record<NativeScript.TagName, ElementConstructor>> = {
  stackLayout: StackLayout,
  flexboxLayout: FlexboxLayout,
  gridLayout: GridLayout,
  wrapLayout: WrapLayout,
  absoluteLayout: AbsoluteLayout,
  dockLayout: DockLayout,
  scrollView: ScrollView,
  contentView: ContentView,
  label: Label,
  button: Button,
  textField: TextField,
  textView: TextView,
  switch: Switch,
  slider: Slider,
  progress: Progress,
  activityIndicator: ActivityIndicator,
  image: Image,
  searchBar: SearchBar
}

/** The controlled prop the user edits on each tag. */
const editableProp: Readonly<Record<string, string>> = {
  textField: "text",
  textView: "text",
  searchBar: "text",
  switch: "checked",
  slider: "value"
}

/** NativeScript raises `<prop>Change` when a property changes, by the user or by code. */
const changeEventProp: Readonly<Record<string, string>> = {
  textChange: "text",
  checkedChange: "checked",
  valueChange: "value"
}

const submitEvents: ReadonlySet<string> = new Set(["returnPress", "submit"])

const gridSetters: Readonly<Record<string, readonly [(view: NSView, value: number) => void, number]>> = {
  row: [(view, value) => GridLayout.setRow(view, value), 0],
  col: [(view, value) => GridLayout.setColumn(view, value), 0],
  rowSpan: [(view, value) => GridLayout.setRowSpan(view, value), 1],
  colSpan: [(view, value) => GridLayout.setColumnSpan(view, value), 1]
}

type Fields = Record<string, unknown>

const fieldsOf = (view: NSView): Fields => view as unknown as Fields

const textOf = (view: NSView): string => String(fieldsOf(view)["text"] ?? "")

const sameValue = (name: string, current: unknown, next: unknown): boolean => {
  if (name === "text") return String(current ?? "") === String(next ?? "")
  if (name === "checked") return Boolean(current) === Boolean(next)
  return current === next
}

const payloadOf = (view: NSView, event: string, args?: unknown): unknown => {
  const fields = fieldsOf(view)
  switch (event) {
    case "textChange":
      return { value: textOf(view) }
    case "checkedChange":
      return { checked: Boolean(fields["checked"]) }
    case "valueChange":
      return { value: Number(fields["value"] ?? 0) }
    case "scroll": {
      const scrollArgs = args as { scrollX?: number; scrollY?: number } | undefined
      return {
        scrollX: typeof scrollArgs?.scrollX === "number"
          ? scrollArgs.scrollX
          : Number(fields["horizontalOffset"] ?? 0),
        scrollY: typeof scrollArgs?.scrollY === "number"
          ? scrollArgs.scrollY
          : Number(fields["verticalOffset"] ?? 0)
      }
    }
    default:
      return submitEvents.has(event) ? { value: textOf(view) } : {}
  }
}

interface EventEntry {
  handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  dispatch: Renderer.Dispatch
  readonly wired: Map<string, (args?: unknown) => void>
}

/**
 * Builds the `Renderer.Host` for the NativeScript vocabulary, with `dispose`,
 * after which native events no longer dispatch.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeHost = (
  options?: MakeHostOptions | undefined
): Renderer.Host<NativeScriptNode> & { readonly dispose: () => void } => {
  ensureRuntimeGlobals()

  const elements: Readonly<Record<string, ElementConstructor>> = { ...builtInElements, ...options?.elements }
  const textNodes = new WeakSet<NativeScriptNode>()
  const tags = new WeakMap<NSView, string>()
  const parents = new WeakMap<NativeScriptNode, NativeScriptNode>()
  const childrenMap = new WeakMap<NativeScriptNode, Array<NativeScriptNode>>()
  const events = new WeakMap<NSView, EventEntry>()
  const wanted = new WeakMap<NSView, Map<string, unknown>>()
  const lastStyle = new WeakMap<NSView, Fields>()
  const actions = new WeakMap<NSView, () => void>()
  const wiredViews = new Set<NSView>()
  const pendingReverts = new Set<NSView>()
  let revertScheduled = false
  let suppressing = false
  let disposed = false
  let lastTitle: string | undefined

  const isView = (node: NativeScriptNode | undefined): node is NSView => node !== undefined && !textNodes.has(node)

  const childrenOf = (node: NativeScriptNode): Array<NativeScriptNode> => {
    let list = childrenMap.get(node)
    if (list === undefined) {
      list = []
      childrenMap.set(node, list)
    }
    return list
  }

  const fire = (view: NSView, name: string, payload: unknown): boolean => {
    if (disposed) return false
    const entry = events.get(view)
    const handler = entry?.handlers[name]
    if (entry === undefined || handler === undefined) return false
    return entry.dispatch(name, handler, payload)
  }

  const writeControlled = (view: NSView, name: string, value: unknown): void => {
    const fields = fieldsOf(view)
    if (sameValue(name, fields[name], value)) return
    suppressing = true
    try {
      fields[name] = value
    } finally {
      suppressing = false
    }
  }

  const revert = (view: NSView): void => {
    const values = wanted.get(view)
    if (values === undefined) return
    for (const [name, value] of values) writeControlled(view, name, value)
  }

  const scheduleRevert = (view: NSView): void => {
    pendingReverts.add(view)
    if (revertScheduled) return
    revertScheduled = true
    queueMicrotask(() => {
      revertScheduled = false
      try {
        for (const pending of pendingReverts) revert(pending)
      } finally {
        pendingReverts.clear()
      }
    })
  }

  const entryOf = (view: NSView): EventEntry => {
    let entry = events.get(view)
    if (entry === undefined) {
      entry = { handlers: {}, dispatch: () => false, wired: new Map() }
      events.set(view, entry)
    }
    return entry
  }

  const isControlledListener = (view: NSView, eventName: string): boolean => {
    const prop = changeEventProp[eventName]
    if (prop === undefined) return false
    const tag = tags.get(view)
    return tag !== undefined && editableProp[tag] === prop && wanted.get(view)?.has(prop) === true
  }

  const unwireView = (view: NSView): void => {
    const entry = events.get(view)
    if (entry !== undefined) {
      for (const [name, cb] of entry.wired) {
        if (typeof view.off === "function") view.off(name, cb)
      }
      entry.wired.clear()
      entry.handlers = {}
    }
    const action = actions.get(view)
    if (action !== undefined) {
      if (typeof view.off === "function") view.off("tap", action)
      actions.delete(view)
    }
    wiredViews.delete(view)
    pendingReverts.delete(view)
  }

  const unwireSubtree = (node: NativeScriptNode): void => {
    if (isView(node)) unwireView(node)
    for (const child of childrenOf(node)) unwireSubtree(child)
  }

  const listen = (view: NSView, name: string): void => {
    const entry = entryOf(view)
    if (entry.wired.has(name)) return
    const prop = changeEventProp[name]
    const cb = (args?: unknown) => {
      if (prop === undefined) {
        fire(view, name, payloadOf(view, name, args))
        return
      }
      if (suppressing || disposed) return
      const handled = fire(view, name, payloadOf(view, name, args))
      if (!wanted.get(view)?.has(prop)) return
      if (handled) scheduleRevert(view)
      else revert(view)
    }
    entry.wired.set(name, cb)
    wiredViews.add(view)
    view.on(name, cb)
  }

  const setStyle = (view: NSView, value: unknown): void => {
    const style = view.style as unknown as Fields
    const prev = lastStyle.get(view) ?? {}
    const next: Fields = typeof value === "object" && value !== null ? value as Fields : {}
    for (const key in prev) {
      // A CSS property resets to its default on "unset".
      if (next[key] === undefined && prev[key] !== undefined) {
        try {
          style[key] = "unset"
        } catch {
          // Ignore unsupported style keys.
        }
      }
    }
    for (const key in next) {
      const v = next[key]
      if (v !== undefined && v !== prev[key]) {
        try {
          style[key] = v
        } catch {
          // Ignore unsupported style keys.
        }
      }
    }
    lastStyle.set(view, next)
  }

  const setAction = (view: NSView, value: unknown): void => {
    const prev = actions.get(view)
    if (prev !== undefined && typeof view.off === "function") view.off("tap", prev)
    if (typeof value !== "function") {
      actions.delete(view)
      return
    }
    const action = () => {
      if (!disposed) (value as () => void)()
    }
    actions.set(view, action)
    wiredViews.add(view)
    view.on("tap", action)
  }

  const syncContent = (parent: ContentView): void => {
    const first = childrenOf(parent).find(isView)
    if (parent.content !== first) parent.content = first ?? (null as unknown as NSView)
  }

  const attachNative = (parent: NativeScriptNode, node: NativeScriptNode): void => {
    if (!isView(parent) || !isView(node)) return
    if (parent instanceof LayoutBase) {
      const siblings = childrenOf(parent)
      let at = -1
      for (let i = siblings.indexOf(node) + 1; i < siblings.length && at < 0; i++) {
        const sibling = siblings[i]
        if (isView(sibling)) at = parent.getChildIndex(sibling)
      }
      if (at < 0) parent.addChild(node)
      else parent.insertChild(node, at)
    } else if (parent instanceof ContentView) {
      syncContent(parent)
    }
  }

  const detachNative = (parent: NativeScriptNode, node: NativeScriptNode): void => {
    if (!isView(parent) || !isView(node)) return
    if (parent instanceof LayoutBase) {
      if (parent.getChildIndex(node) >= 0) parent.removeChild(node)
    } else if (parent instanceof ContentView) {
      syncContent(parent)
    }
  }

  const detach = (node: NativeScriptNode): void => {
    const parent = parents.get(node)
    if (parent === undefined) return
    const siblings = childrenOf(parent)
    const index = siblings.indexOf(node)
    if (index >= 0) siblings.splice(index, 1)
    parents.delete(node)
    detachNative(parent, node)
  }

  return {
    createElement(tag) {
      const Ctor = elements[tag]
      if (Ctor === undefined) throw new Error(`Unknown NativeScript tag: <${tag}>`)
      const view = new Ctor()
      tags.set(view, tag)
      return view
    },

    createText(text) {
      const node: NativeScriptTextNode = { _kind: "text", text }
      textNodes.add(node)
      return node
    },

    setText(node, text) {
      if (!isView(node)) node.text = text
    },

    setAttr(node, name, value) {
      if (!isView(node)) return
      if (name === "class") {
        // Clear first so @nativescript/core resets stale backgrounds on class swaps.
        const next = value ?? ""
        if (node.className !== next) {
          if (node.className && next) node.className = ""
          node.className = next
        }
      } else if (name === "id") node.id = value ?? ""
      else fieldsOf(node)[name] = value
    },

    setProp(node, name, value) {
      if (!isView(node)) return
      if (controlledProps.has(name)) {
        if (value === undefined) {
          wanted.get(node)?.delete(name)
          const reset = name === "text" ? "" : name === "checked" ? false : 0
          writeControlled(node, name, reset)
          return
        }
        let values = wanted.get(node)
        if (values === undefined) {
          values = new Map()
          wanted.set(node, values)
        }
        values.set(name, value)
        const tag = tags.get(node)
        if (tag !== undefined && editableProp[tag] === name) listen(node, `${name}Change`)
        writeControlled(node, name, value)
        return
      }
      const grid = gridSetters[name]
      if (grid !== undefined) {
        grid[0](node, typeof value === "number" ? value : grid[1])
        return
      }
      switch (name) {
        case "style":
          setStyle(node, value)
          return
        case "dock":
          DockLayout.setDock(node, typeof value === "string" ? value as "left" : "left")
          return
        case "rows":
        case "columns":
          if (typeof value === "string") fieldsOf(node)[name] = value
          return
        case "__onNativeAction":
          setAction(node, value)
          return
        default:
          fieldsOf(node)[name] = value
      }
    },

    insertBefore(parent, node, ref) {
      if (parents.get(node) !== undefined) detach(node)
      const siblings = childrenOf(parent)
      const refIndex = ref === undefined ? -1 : siblings.indexOf(ref)
      siblings.splice(refIndex < 0 ? siblings.length : refIndex, 0, node)
      parents.set(node, parent)
      attachNative(parent, node)
    },

    remove(node) {
      unwireSubtree(node)
      detach(node)
    },

    parentOf(node) {
      return parents.get(node)
    },

    nextOf(node) {
      const parent = parents.get(node)
      if (parent === undefined) return undefined
      const siblings = childrenOf(parent)
      const index = siblings.indexOf(node)
      return index >= 0 ? siblings[index + 1] : undefined
    },

    setEvents(node, handlers, dispatch) {
      if (!isView(node)) return
      const entry = entryOf(node)
      entry.handlers = handlers
      entry.dispatch = dispatch
      for (const [name, cb] of entry.wired) {
        if (handlers[name] === undefined && !isControlledListener(node, name)) {
          if (typeof node.off === "function") node.off(name, cb)
          entry.wired.delete(name)
        }
      }
      for (const name in handlers) listen(node, name)
    },

    elements: [NativeScript.name],
    controlled: controlledProps,
    runsMounts: true,

    head(head) {
      const title = (head as { readonly title?: string | undefined } | undefined)?.title
      if (title !== undefined && title !== lastTitle) {
        lastTitle = title
        options?.onTitle?.(title)
      }
    },

    dispose() {
      disposed = true
      for (const view of wiredViews) unwireView(view)
      wiredViews.clear()
      pendingReverts.clear()
    }
  }
}

const makeContext = (
  host: ReturnType<typeof makeHost>
): Context.Context<Renderer.Renderer | NativeScript.Host> =>
  Context.make(Renderer.Renderer, { host }).pipe(
    Context.add(NativeScript.Host, makeHostService())
  )

const acquireHost = (
  options: MakeHostOptions | undefined
): Effect.Effect<ReturnType<typeof makeHost>, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => makeHost(options)),
    (host) => Effect.sync(host.dispose)
  )

/**
 * Provides `Renderer.Renderer` and `NativeScript.Host` for the life of the
 * Layer.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (
  options?: MakeHostOptions | undefined
): Layer.Layer<Renderer.Renderer | NativeScript.Host> =>
  Layer.effectContext(Effect.map(acquireHost(options), makeContext))

/**
 * Mounts a NativeScript component tree into a container view for the life of
 * the current Scope, returning its `Renderer.Root`. A layout container keeps
 * its own children, with the tree's views after them; a `ContentView` or
 * `ScrollView` shows the tree's first view as its content.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const mountEffect = <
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
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & NativeScriptRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  container: NSView,
  options?: MountOptions<V, RF, Events> | undefined
): Effect.Effect<
  Renderer.Root<Model, Msg, Props>,
  never,
  Exclude<R | RF | RP, NativeScript.Host> | Scope.Scope
> =>
  Effect.flatMap(acquireHost(options?.host), (host) =>
    Effect.provideContext(
      Renderer.mount(component as any, props as any, container, {
        fallback: options?.fallback as any,
        query: options?.query,
        head: options?.head,
        onEmit: options?.onEmit
      }),
      makeContext(host)
    )) as any

/**
 * A Layer that mounts a NativeScript component tree into a container view for
 * as long as the Layer is alive.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const mount = <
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
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & NativeScriptRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  container: NSView,
  options?: MountOptions<V, RF, Events> | undefined
): Layer.Layer<never, never, Exclude<R | RF | RP, NativeScript.Host>> =>
  Layer.effectDiscard(mountEffect(component, props, container, options)) as any

/**
 * Starts a NativeScript application that renders `component` in a `Frame`,
 * `Page` and `ContentView`, and keeps the `ActionBar` title in step with
 * `Head.title`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const run = <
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
  component:
    & Component.Members<Name, Props, Model, Msg, Events, R, V, any>
    & NativeScriptRoot<V>,
  props: Component.PropsInput<Props, never, RP>,
  options?: RunOptions<V, RF, Events, Exclude<R | RF | RP, NativeScript.Host>> | undefined
): void => {
  ensureRuntimeGlobals()
  Application.run({
    create: () => {
      const frame = new Frame()
      frame.navigate({
        create: () => {
          const page = new Page()
          if (options?.title && page.actionBar) page.actionBar.title = options.title
          const root = new ContentView()
          page.content = root

          const onTitle = (title: string) => {
            if (page.actionBar) page.actionBar.title = title
            options?.host?.onTitle?.(title)
          }
          const app = mount(component, props, root, {
            ...options,
            host: { ...options?.host, onTitle }
          })
          const provided = options?.layer ? Layer.provide(app, options.layer) : app
          Effect.runFork(Layer.launch(provided as Layer.Layer<never>))
          return page
        },
        animated: false
      })
      return frame
    }
  })
}
