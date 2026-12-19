/**
 * The node tree, `Renderer.Host` operations, event payloads and `Html`
 * services the desktop hosts share. Each host keeps its HTML tree here and
 * draws it on native views in `commit`.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Html from "effect/ui/html/Html"
import * as HtmlSubscription from "effect/ui/html/HtmlSubscription"
import * as Renderer from "effect/ui/Renderer"
import type * as View from "effect/ui/View"
import type { LayoutNode } from "./desktopLayout.ts"

/** @internal */
export interface DesktopNode<N> {
  readonly kind: "root" | "element" | "text"
  /** The lowercase tag; `#text` for text and `#root` for a host's root. */
  readonly tag: string
  parent: N | undefined
  readonly children: Array<N>
  text: string
  className: string
  id: string
  readonly attrs: Record<string, string | undefined>
  readonly props: Record<string, unknown>
  handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  dispatch: Renderer.Dispatch | undefined
}

/** @internal */
export const makeNodeFields = <N>(kind: DesktopNode<N>["kind"], tag: string, text: string): DesktopNode<N> => ({
  kind,
  tag,
  parent: undefined,
  children: [],
  text,
  className: "",
  id: "",
  attrs: {},
  props: {},
  handlers: {},
  dispatch: undefined
})

// What the user typed into an input whose `value` the app doesn't control.
const edits = new WeakMap<object, string>()
const layouts = new WeakMap<object, LayoutNode>()

/** The layout `node` got in the last layout pass. @internal */
export const layoutOf = (node: object): LayoutNode | undefined => layouts.get(node)

/** @internal */
export const setLayout = (node: object, layout: LayoutNode): void => {
  layouts.set(node, layout)
}

/** @internal */
export const controlledProps: ReadonlySet<string> = new Set(["value", "checked", "open"])

/** @internal */
export const elementChildren = <N extends DesktopNode<N>>(node: N): Array<N> =>
  node.children.filter((child) => child.kind === "element")

/** @internal */
export const findAncestor = <N extends DesktopNode<N>>(node: N, tag: string): N | undefined => {
  let cur = node.parent
  while (cur) {
    if (cur.kind === "element" && cur.tag === tag) return cur
    cur = cur.parent
  }
  return undefined
}

/**
 * The input's value: the app's `value` while it controls one, else what the
 * user typed, else the `value` attribute.
 *
 * @internal
 */
export const currentValue = <N extends DesktopNode<N>>(node: N): string => {
  const controlled = node.props["value"]
  if (controlled !== undefined && controlled !== null) return String(controlled)
  return edits.get(node) ?? node.attrs["value"] ?? ""
}

/**
 * Dispatches `name` to the innermost element from `node` up that handles it.
 * Returns whether a handler produced a message.
 *
 * @internal
 */
export const fire = <N extends DesktopNode<N>>(node: N, name: string, payload: unknown): boolean => {
  let cur: N | undefined = node
  while (cur) {
    const handler = cur.handlers[name]
    if (handler !== undefined && cur.dispatch !== undefined) {
      return cur.dispatch(name, handler, payload)
    }
    cur = cur.parent
  }
  return false
}

/** @internal */
export const pointerPayload = (x = 0, y = 0): Html.PointerPayload => ({
  button: 0,
  x,
  y,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  pointerId: 1,
  pointerType: "mouse"
})

/** @internal */
export const inputPayload = (value: string): Html.InputPayload => ({
  value,
  checked: false,
  files: [],
  composing: false,
  inputType: "insertText",
  selectionStart: null,
  selectionEnd: null
})

/** @internal */
export const submitPayload = <N extends DesktopNode<N>>(form: N): Html.SubmitPayload => {
  const fields: Record<string, string> = {}
  const entries: Array<readonly [string, string]> = []
  const walk = (node: N): void => {
    if (node.kind === "element" && node.tag === "input") {
      const name = node.attrs["name"]
      if (name && node.attrs["disabled"] === undefined) {
        const value = currentValue(node)
        fields[name] = value
        entries.push([name, value])
      }
    }
    for (const child of node.children) walk(child)
  }
  walk(form)
  return { fields, entries }
}

const submitsForm = <N extends DesktopNode<N>>(node: N): N | undefined => {
  if (node.tag !== "button") return undefined
  const type = node.attrs["type"]?.toLowerCase()
  if (type === "button" || type === "reset") return undefined
  return findAncestor(node, "form")
}

/**
 * Clicks `node`: `click`, then `submit` on its form when it is a submit
 * button.
 *
 * @internal
 */
export const activate = <N extends DesktopNode<N>>(node: N, x = 0, y = 0): void => {
  fire(node, "click", pointerPayload(x, y))
  const form = submitsForm(node)
  if (form !== undefined) fire(form, "submit", submitPayload(form))
}

/** @internal */
export const requestSubmit = <N extends DesktopNode<N>>(node: N): boolean => {
  const form = node.tag === "form" ? node : findAncestor(node, "form")
  return form !== undefined && fire(form, "submit", submitPayload(form))
}

/**
 * Reports a user edit of `node` as `events`, then calls `revert` once the
 * Model has had the edit, so a value the app controls and didn't accept is
 * put back.
 *
 * @internal
 */
export const userEdit = <N extends DesktopNode<N>>(
  node: N,
  value: string,
  events: ReadonlyArray<string>,
  revert: () => void
): void => {
  edits.set(node, value)
  let handled = false
  for (const name of events) {
    if (fire(node, name, inputPayload(value))) handled = true
  }
  const check = () => {
    const controlled = node.props["value"]
    if (controlled !== undefined && controlled !== null && String(controlled) !== value) revert()
  }
  // A handled edit renders in a microtask queued before this one.
  if (handled) queueMicrotask(check)
  else check()
}

/** @internal */
export const dialogWantsOpen = <N extends DesktopNode<N>>(dialog: N): boolean => {
  const open = dialog.props["open"]
  return open === true || open === "modal"
}

/** @internal */
export const dialogTitle = <N extends DesktopNode<N>>(dialog: N): string =>
  dialog.attrs["aria-label"] ?? dialog.attrs["title"] ?? ""

/** @internal */
export const collectDialogs = <N extends DesktopNode<N>>(root: N): Array<N> => {
  const found: Array<N> = []
  const walk = (node: N): void => {
    if (node.kind === "element" && node.tag === "dialog") found.push(node)
    for (const child of node.children) walk(child)
  }
  walk(root)
  return found
}

/**
 * The `Renderer.Host` operations over a node tree. `commit` draws it.
 *
 * @internal
 */
export const makeTreeHost = <N extends DesktopNode<N>>(config: {
  readonly make: (kind: DesktopNode<N>["kind"], tag: string, text: string) => N
  readonly commit: () => void
  readonly runsMounts: boolean
  readonly onTitle?: ((title: string) => void) | undefined
  readonly detached?: ((node: N) => void) | undefined
}): Renderer.Host<N> => {
  let lastTitle: string | undefined

  const detach = (node: N): void => {
    const parent = node.parent
    if (parent === undefined) return
    const idx = parent.children.indexOf(node)
    if (idx >= 0) parent.children.splice(idx, 1)
    node.parent = undefined
    config.detached?.(node)
  }

  return {
    createElement(tag) {
      return config.make("element", tag.toLowerCase(), "")
    },
    createText(text) {
      return config.make("text", "#text", text)
    },
    setText(node, text) {
      node.text = text
    },
    setAttr(node, name, value) {
      if (name === "class") node.className = value ?? ""
      else if (name === "id") node.id = value ?? ""
      if (value === undefined) delete node.attrs[name]
      else node.attrs[name] = value
    },
    setProp(node, name, value) {
      node.props[name] = value
    },
    insertBefore(parent, node, ref) {
      detach(node)
      const refIdx = ref === undefined ? -1 : parent.children.indexOf(ref)
      if (refIdx < 0) parent.children.push(node)
      else parent.children.splice(refIdx, 0, node)
      node.parent = parent
    },
    remove(node) {
      detach(node)
    },
    removeChildren(_parent, nodes) {
      for (const node of nodes) detach(node)
    },
    parentOf(node) {
      return node.parent
    },
    nextOf(node) {
      const parent = node.parent
      if (parent === undefined) return undefined
      const idx = parent.children.indexOf(node)
      return idx >= 0 ? parent.children[idx + 1] : undefined
    },
    setEvents(node, handlers, dispatch) {
      node.handlers = handlers
      node.dispatch = dispatch
    },
    elements: [Html.name],
    controlled: controlledProps,
    runsMounts: config.runsMounts,
    commit: config.commit,
    head(head) {
      const title = (head as { readonly title?: string | undefined } | undefined)?.title
      if (title !== undefined && title !== lastTitle) {
        lastTitle = title
        config.onTitle?.(title)
      }
    }
  }
}

const absoluteFrame = <N extends DesktopNode<N>>(node: N): Html.Rect => {
  let x = 0
  let y = 0
  const own = layoutOf(node)?.frame
  for (let cur: N | undefined = node; cur; cur = cur.parent) {
    const frame = layoutOf(cur)?.frame
    if (frame === undefined) break
    x += frame.x
    y += frame.y
    if (cur.tag === "dialog") break
  }
  const width = own?.width ?? 0
  const height = own?.height ?? 0
  return { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }
}

/**
 * `Renderer.Renderer`, `Html.Host` and the `HtmlSubscription` services for a
 * desktop host. `prefers-color-scheme: dark` follows `isDark`; other media
 * queries are unknown.
 *
 * @internal
 */
export const makeDesktopContext = <N extends DesktopNode<N>>(
  host: Renderer.Host<N>,
  options: {
    readonly isDark: () => boolean
    readonly focus?: ((node: N) => void) | undefined
    readonly blur?: ((node: N) => void) | undefined
  }
): Context.Context<Renderer.Renderer | Html.Host> =>
  Context.make(Renderer.Renderer, { host }).pipe(
    Context.add(Html.Host, {
      focus: (element) => options.focus?.(element as unknown as N),
      blur: (element) => options.blur?.(element as unknown as N),
      scrollIntoView: () => {},
      measure: (element) => absoluteFrame(element as unknown as N),
      select: () => {},
      requestSubmit: (element) => requestSubmit(element as unknown as N),
      showPicker: () => false
    }),
    Context.add(HtmlSubscription.AnimationFrames, {
      now: () => Date.now(),
      listen: (listener) => {
        let stopped = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const tick = () => {
          if (stopped) return
          listener(Date.now())
          if (!stopped) timer = setTimeout(tick, 16)
        }
        timer = setTimeout(tick, 16)
        return () => {
          stopped = true
          if (timer !== undefined) clearTimeout(timer)
        }
      }
    }),
    Context.add(HtmlSubscription.MediaQueries, {
      matches: (query) => {
        const scheme = /prefers-color-scheme:\s*(dark|light)/.exec(query)
        return scheme === null ? undefined : (scheme[1] === "dark") === options.isDark()
      },
      listen: () => () => {}
    })
  )

/**
 * Mounts `component` into `container` with `context`, for the host modules'
 * `mountEffect`.
 *
 * @internal
 */
export const mountWith = (
  component: any,
  props: any,
  container: unknown,
  context: Context.Context<Renderer.Renderer | Html.Host>,
  options?: {
    readonly onEmit?: ((event: any) => void) | undefined
    readonly fallback?: unknown
    readonly query?: Renderer.QueryOptions | undefined
    readonly head?: boolean | undefined
  } | undefined
): Effect.Effect<any, never, any> =>
  Effect.provideContext(
    Renderer.mount(component, props, container, {
      fallback: options?.fallback as any,
      query: options?.query,
      head: options?.head,
      onEmit: options?.onEmit
    }),
    context
  )
