/**
 * A test `Html.Host` that tracks focus on `TestHost` and sends focus events.
 *
 * `HtmlCommand.focus` moves focus to an attached, focusable element. Its
 * target must support focus and be neither disabled, hidden nor inert. The
 * previous element receives `blur` and `focusout`; the new element receives
 * `focus` and `focusin`, with `BrowserHost` payloads. `HtmlCommand.blur`
 * clears focus only when its target has focus.
 *
 * Removing the focused element or making it unfocusable clears focus
 * without events on its tree's next commit. Restoring the element does
 * not restore focus.
 *
 * On watched roots, showing a `dialog` through `.modal(true)` or `.open(true)`
 * moves focus at commit to its first focusable descendant with `autofocus`,
 * else its first focusable descendant, else the dialog itself. Closing,
 * removing or switching the mode of a shown dialog restores focus to the
 * element that had focus when it opened (for modal dialogs, or when focus
 * is inside a non-modal dialog) if that element can still take focus.
 * `HtmlPlay` watches its root for the play's scope, including dialogs
 * already open at mount. With `TestHost.mount` alone, a tree is watched
 * after the first `HtmlCommand.focus` into it (adopting already-open
 * dialogs without moving focus) while it holds focus or a shown dialog.
 * Other operations are no-ops: `measure` returns a zero-sized box;
 * `requestSubmit` and `showPicker` return `false`.
 *
 * `HtmlPlay` creates this host when no `Html.Host` is provided. Provide
 * `layer()` alongside `TestHost.layer()` to use it with `TestHost.mount`
 * or override operations such as `measure`.
 *
 * **Example** (Following a focus Command)
 *
 * ```ts import.meta.vitest
 * import { Component } from "effect/ui"
 * import { Html, HtmlCommand } from "effect/ui/html"
 * import { TestHtmlHost } from "effect/ui/html/testing"
 * import { TestHost } from "effect/ui/testing"
 * import { Effect, Layer, Schema } from "effect"
 *
 * const Field = Html.ref("Field", "input")
 *
 * const Search = Html.component({
 *   name: "Search",
 *   model: Schema.Null,
 *   message: Schema.Literal("open")
 * }).make({
 *   init: () => null,
 *   update: ($) => $.run(HtmlCommand.focus(Field, () => Component.noop)),
 *   view: (h) =>
 *     h.div(
 *       h.button.on("click", "open").children("Search"),
 *       h.input.ref(Field).attr("aria-label", "Query")
 *     )
 * })
 *
 * Effect.gen(function*() {
 *   const root = yield* TestHost.mount(Search, {})
 *   yield* TestHost.settle
 *   root.send("open")
 *   yield* TestHost.settle
 *   const host = yield* TestHtmlHost.TestHtmlHost
 *   host.activeElement()?.tag // => "input"
 * }).pipe(
 *   Effect.provide(Layer.merge(TestHost.layer(), TestHtmlHost.layer())),
 *   Effect.scoped,
 *   Effect.runPromise
 * )
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Context from "../../../Context.ts"
import * as Effect from "../../../Effect.ts"
import * as Layer from "../../../Layer.ts"
import * as play from "../../internal/play.ts"
import { onCommit } from "../../internal/testCommits.ts"
import type * as TestHost from "../../testing/TestHost.ts"
import * as Html from "../Html.ts"
import * as defaults from "../internal/defaults.ts"
import { noopHost } from "../internal/noopHost.ts"
import { ownEvents } from "../internal/ownEvents.ts"
import { controls } from "../internal/testFocus.ts"

type Operations = Context.Service.Shape<typeof Html.Host>

/**
 * Provides read access to the test host's focused element.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export interface TestHtmlHost {
  /** The element with focus, or `undefined` when nothing has it. */
  readonly activeElement: () => TestHost.TestElement | undefined
}

/**
 * Accesses the focus state of the provided test host.
 *
 * @stability experimental
 * @category services
 * @since 4.2.0
 */
export const TestHtmlHost: Context.Service<TestHtmlHost, TestHtmlHost> = Context
  .Service<TestHtmlHost>("effect/ui/html/testing/TestHtmlHost")

/**
 * Host operations a test can override. Focus and blur remain tracked.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Overrides = Partial<Omit<Operations, "focus" | "blur">>

const canFocus = (node: TestHost.TestElement): boolean => {
  const path = play.ancestors(node)
  return path[path.length - 1]?.tag === "#root" && defaults.isFocusable(path)
}

/**
 * Sends `event` to `node`, or for one that bubbles to the innermost element
 * with a handler. Returns whether the handler produced a message, or
 * `undefined` when there is none.
 */
const send = (
  node: TestHost.TestElement,
  event: string,
  payload: (at: TestHost.TestElement) => object
): boolean | undefined => {
  const target = (ownEvents.has(event) ? [node] : play.ancestors(node)).find((
    at
  ) => Object.hasOwn(at.handlers, event))
  return target === undefined ? undefined : target.dispatch?.(
    event,
    target.handlers[event]!,
    payload(target)
  ) === true
}

const contains = (
  at: TestHost.TestElement,
  node: TestHost.TestElement | undefined
): boolean => node !== undefined && play.ancestors(node).includes(at)

const rootOf = (
  node: TestHost.TestElement | undefined
): TestHost.TestElement | undefined => {
  if (node === undefined) return undefined
  const root = play.ancestors(node).at(-1)
  return root?.tag === "#root" ? root : undefined
}

const hasAutofocus = (node: TestHost.TestElement): boolean =>
  node.props.autofocus === true ||
  (node.props.autofocus === undefined && node.attrs.autofocus !== undefined)

const showingDialogs = (
  root: TestHost.TestElement
): Map<TestHost.TestElement, boolean> => {
  const out = new Map<TestHost.TestElement, boolean>()
  const walk = (node: TestHost.TestElement) => {
    for (const child of node.children) {
      if (!("tag" in child)) continue
      const element = child as TestHost.TestElement
      const open = element.props.open
      if (element.tag === "dialog" && (open === true || open === "modal")) {
        out.set(element, open === "modal")
      }
      walk(element)
    }
  }
  walk(root)
  return out
}

const dialogTarget = (dialog: TestHost.TestElement): TestHost.TestElement => {
  let first: TestHost.TestElement | undefined
  const walk = (
    node: TestHost.TestElement
  ): TestHost.TestElement | undefined => {
    for (const child of node.children) {
      if (!("tag" in child)) continue
      const element = child as TestHost.TestElement
      if (canFocus(element)) {
        if (hasAutofocus(element)) return element
        first ??= element
      }
      const found = walk(element)
      if (found !== undefined) return found
    }
    return undefined
  }
  return walk(dialog) ?? first ?? dialog
}

interface ShownDialog {
  readonly root: TestHost.TestElement
  readonly modal: boolean
  readonly previous: TestHost.TestElement | undefined
}

/**
 * Creates a test host with focus tracking and optional operation overrides.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = (overrides?: Overrides): Operations & TestHtmlHost => {
  let active: TestHost.TestElement | undefined
  let activeRoot: TestHost.TestElement | undefined
  let pointer = false
  const roots = new Map<
    TestHost.TestElement,
    { readonly off: () => void; pinned: number }
  >()
  const shown = new Map<TestHost.TestElement, ShownDialog>()
  const hasShown = (root: TestHost.TestElement): boolean => {
    for (const record of shown.values()) {
      if (record.root === root) return true
    }
    return false
  }
  const prune = (root: TestHost.TestElement) => {
    const entry = roots.get(root)
    if (
      entry === undefined || entry.pinned > 0 || activeRoot === root ||
      hasShown(root)
    ) return
    entry.off()
    roots.delete(root)
  }
  const activeElement = () => {
    if (active !== undefined && !canFocus(active)) {
      const previousRoot = activeRoot
      active = undefined
      activeRoot = undefined
      if (previousRoot !== undefined) prune(previousRoot)
    }
    return active
  }
  const clearStale = (root: TestHost.TestElement) => {
    if (activeRoot === root) activeElement()
  }
  const commit = (root: TestHost.TestElement) => {
    const now = showingDialogs(root)
    const saved = new Map<TestHost.TestElement, unknown>()
    const setOpen = (dialog: TestHost.TestElement, value: unknown) => {
      if (!saved.has(dialog)) saved.set(dialog, dialog.props.open)
      dialog.props.open = value
    }
    // Defer newly-opening modals so closing dialogs, newly-opening non-modals,
    // and earlier modals see the tree before later modals make it inert.
    for (const [dialog, modal] of now) {
      if (modal && shown.get(dialog)?.modal !== true) setOpen(dialog, false)
    }
    const closing: Array<readonly [TestHost.TestElement, ShownDialog]> = []
    for (const [dialog, record] of Array.from(shown).reverse()) {
      if (record.root !== root || now.get(dialog) === record.modal) continue
      closing.push([dialog, record])
      setOpen(dialog, record.modal ? "modal" : true)
    }
    try {
      let current = active
      for (const [dialog, record] of closing) {
        shown.delete(dialog)
        setOpen(dialog, false)
        if (!record.modal && !contains(dialog, current)) continue
        const target = record.previous
        if (target === undefined) {
          current = undefined
        } else if (canFocus(target)) {
          move(target, rootOf(active) !== undefined ? active : undefined)
          current = active
        } else {
          // Detached targets in a dialog still unwinding keep the restoration chain intact.
          const path = play.ancestors(target)
          const detached = path.at(-1)?.tag !== "#root"
          const unwinding = detached && path.some((at) => shown.get(at)?.root === root)
          current = unwinding && defaults.isFocusable(path) ? target : undefined
        }
      }
      clearStale(root)
      // Non-modals open first; sort is stable, so each group keeps document order.
      for (const [dialog, modal] of Array.from(now).sort((a, b) => Number(a[1]) - Number(b[1]))) {
        if (shown.has(dialog)) continue
        const from = active !== undefined && canFocus(active) ? active : undefined
        setOpen(dialog, modal ? "modal" : true)
        shown.set(dialog, { root, modal, previous: from })
        move(dialogTarget(dialog), from)
      }
    } finally {
      for (const [dialog, value] of saved) {
        if (value === undefined) delete dialog.props.open
        else dialog.props.open = value
      }
    }
    clearStale(root)
    prune(root)
  }
  const listen = (root: TestHost.TestElement) => {
    const subscribe = onCommit.get(root)
    if (subscribe === undefined) return undefined
    const entry = { off: subscribe(() => commit(root)), pinned: 0 }
    roots.set(root, entry)
    return entry
  }
  const watch = (root: TestHost.TestElement): () => void => {
    const existing = roots.get(root)
    const entry = existing ?? listen(root)
    if (entry === undefined) return () => {}
    entry.pinned++
    if (existing === undefined) commit(root)
    return () => {
      if (--entry.pinned > 0) return
      for (const [dialog, record] of shown) {
        if (record.root === root) shown.delete(dialog)
      }
      if (activeRoot === root) {
        active = undefined
        activeRoot = undefined
      }
      prune(root)
    }
  }
  const move = (
    to: TestHost.TestElement | undefined,
    from = activeElement()
  ): boolean | undefined => {
    if (from === to || (to !== undefined && !canFocus(to))) return undefined
    const previousRoot = activeRoot
    active = to
    activeRoot = rootOf(to)
    if (
      activeRoot !== undefined && !roots.has(activeRoot) &&
      listen(activeRoot) !== undefined
    ) {
      // Dialogs already shown in a newly watched tree keep focus where it is.
      for (const [dialog, modal] of showingDialogs(activeRoot)) {
        shown.set(dialog, { root: activeRoot, modal, previous: undefined })
      }
    }
    if (previousRoot !== undefined && previousRoot !== activeRoot) {
      prune(previousRoot)
    }
    let handled: boolean | undefined
    const fire = (
      node: TestHost.TestElement,
      event: string,
      payload: (at: TestHost.TestElement) => object
    ) => {
      const sent = send(node, event, payload)
      if (sent !== undefined) handled = sent || handled === true
    }
    if (from !== undefined) {
      fire(from, "blur", () => ({ disabled: false }))
      fire(from, "focusout", (at) => ({
        within: contains(at, to),
        disabled: false
      }))
    }
    if (to !== undefined) {
      // Editable fields retain a focus ring after pointer input in Chromium.
      const focusVisible = !pointer || defaults.isEditable(play.ancestors(to))
      fire(to, "focus", () => ({ focusVisible }))
      fire(to, "focusin", (at) => ({ within: contains(at, from) }))
    }
    return handled
  }
  const host: Operations & TestHtmlHost = {
    ...noopHost,
    focus: (element) => {
      move(element as unknown as TestHost.TestElement)
    },
    blur: (element) => {
      if (activeElement() === (element as unknown)) move(undefined)
    },
    ...overrides,
    activeElement
  }
  controls.set(host, {
    active: activeElement,
    input: (next) => {
      pointer = next
    },
    move,
    watch
  })
  return host
}

/**
 * Provides the same host as `Html.Host` and `TestHtmlHost`.
 *
 * @stability experimental
 * @category layers
 * @since 4.2.0
 */
export const layer = (
  overrides?: Overrides
): Layer.Layer<TestHtmlHost | Html.Host> =>
  Layer.effectContext(Effect.sync(() => {
    const host = make(overrides)
    return Context.make(TestHtmlHost, host).pipe(Context.add(Html.Host, host))
  }))
