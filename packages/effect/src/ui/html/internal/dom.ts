import * as Kernel from "../../internal/kernel.ts"
import * as transitionRun from "../../internal/transitionRun.ts"
import type * as View from "../../View.ts"
import type * as Html from "../Html.ts"
import * as documentHead from "./documentHead.ts"
import { attributeName, isCustomTag } from "./elements.ts"
import * as modalHolds from "./modals.ts"
import { bubblingEvents, ownEvents } from "./ownEvents.ts"
import { type FieldState, fieldStateOf, isComposingKey, noteKey, offsetIn, payloadOf, selectionOf } from "./payload.ts"
import { pointerTypeOf } from "./pointer.ts"
import * as submit from "./submit.ts"
import * as url from "./url.ts"

/** @internal */
export const SVG = "http://www.w3.org/2000/svg"

/** @internal */
export const inSvg = (parent: globalThis.Node | undefined): boolean => {
  if ((parent as globalThis.Element | undefined)?.namespaceURI !== SVG) return false
  const name = (parent as globalThis.Element).localName
  return name !== "foreignObject" && name !== "desc" && name !== "title"
}

// An element fits under `parent` if its namespace is the one `createElement` would give it there.
/** @internal */
export const fits = (parent: globalThis.Node, node: globalThis.Node): boolean =>
  node.nodeType !== 1 ||
  ((node as globalThis.Element).localName === "svg" || inSvg(parent)) ===
    ((node as globalThis.Element).namespaceURI === SVG)

/** @internal */
export const attributeOf = (
  element: globalThis.Element,
  name: string
): string | undefined => {
  const html = attributeName(name, false)
  return html === name || element.namespaceURI !== SVG
    ? html
    : attributeName(name, true)
}

/** @internal */
export const controlled: ReadonlySet<string> = new Set([
  "value",
  "checked",
  "selected",
  "open",
  "popoverOpen"
])

const restoring: ReadonlySet<string> = new Set([
  "input",
  "change",
  "compositionend",
  "toggle",
  "close",
  "reset"
])

const dropTargetEvents: ReadonlySet<string> = new Set([
  "dragenter",
  "dragleave",
  "dragover",
  "drop"
])

const typesOf = (event: DragEvent): ReadonlyArray<string> =>
  Array.from(event.dataTransfer?.types ?? [], (type) => type.toLowerCase())

const boxOf = (
  event: DragEvent,
  element: globalThis.Element
): Html.DragOverPayload => {
  const rect = element.getBoundingClientRect()
  return {
    x: (event.clientX ?? 0) - rect.left,
    y: (event.clientY ?? 0) - rect.top,
    width: rect.width,
    height: rect.height
  }
}

const isDialog = (node: globalThis.Node): node is HTMLDialogElement =>
  (node as globalThis.Element).localName === "dialog"

export const matches = (
  element: globalThis.Element,
  selector: string
): boolean => {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

const inOrder = <A extends globalThis.Node>(nodes: Array<A>): Array<A> =>
  nodes.sort((a, b) => (a.compareDocumentPosition(b) & 4) !== 0 ? -1 : 1)

interface Showing {
  byHost: boolean
  closed: boolean
}

/** @internal */
export const isRadio = (node: globalThis.Node): node is HTMLInputElement =>
  (node as globalThis.Element).localName === "input" &&
  (node as HTMLInputElement).type === "radio"

/** @internal */
export const radioGroup = (
  radio: HTMLInputElement
): ReadonlyArray<HTMLInputElement> => {
  if (radio.name === "") return [radio]
  const root = radio.getRootNode() as Document | DocumentFragment
  return Array.from(
    root.querySelectorAll<HTMLInputElement>(`input[type="radio"]`)
  ).filter((other) => other.name === radio.name && other.form === radio.form)
}

/** @internal */
export const userProp = (node: globalThis.Node): string | undefined => {
  switch ((node as globalThis.Element).localName) {
    case "input": {
      const type = (node as HTMLInputElement).type
      return type === "checkbox" || type === "radio" ? "checked" : "value"
    }
    case "textarea":
    case "select":
      return "value"
    case "option":
      return "selected"
  }
}

/** @internal */
export const selection = (selected: ReadonlyArray<boolean>): string => selected.map(Number).join("")

/**
 * A control's value or checkedness; for a select, which options are selected, so options with equal values still differ.
 *
 * @internal
 */
export const stateOf = (node: globalThis.Node): unknown =>
  (node as globalThis.Element).localName === "select"
    ? selection(Array.from((node as HTMLSelectElement).options, (option) => option.selected))
    : (node as any)[userProp(node)!]

const canonicalAttrs = (
  attrs: Readonly<Record<string, string>>
): Readonly<Record<string, string>> => {
  const out: Record<string, string> = Object.create(null)
  for (const name in attrs) {
    const normalized = attributeName(name, false)
    if (normalized !== undefined) out[normalized] = attrs[name]!
  }
  return out
}

const ignore = () => {}

type Node = globalThis.Node & {
  moveBefore?: ParentNode["moveBefore"]
}

type Recorded = Record<symbol, Kernel.Rec | undefined>

/** @internal */
export const written = new WeakMap<globalThis.Node, Map<string, unknown>>()

const plain = new WeakMap<globalThis.Node, Map<string, unknown>>()

interface Composition {
  readonly type: string | undefined
  firstInput: boolean
  value: string
  start: number | undefined
  end: number
}

const inputTypeOf = (node: globalThis.Node) =>
  (node as globalThis.Element).localName === "input" ? (node as HTMLInputElement).type : undefined

// Chromium can interrupt composition without compositionend. An unflagged
// edit can also remove just part of the composing range, leaving the rest live.
const compositionEndedByInput = (
  state: Composition,
  target: Node,
  event: InputEvent,
  before: FieldState | undefined
) => {
  const { data, inputType, isComposing } = event
  const previous = state.value
  const { value } = target as HTMLInputElement
  state.value = value
  // Without selection offsets (e.g. email) or an explicit compositionstart,
  // only the browser knows whether the edit is still composing.
  if (state.start === undefined) return !isComposing
  const { selectionStart: caret } = selectionOf(target)
  if (caret === null) return !isComposing
  const length = value.length
  const delta = length - previous.length
  // The first input can lack the flag even when it replaces a selection.
  const first = state.firstInput
  state.firstInput = false
  if (isComposing || inputType === "insertCompositionText" || (first && inputType === "insertText")) {
    // Use the length change because every input in a multiline edit can expose the full value.
    // Forward Delete immediately after the range can also carry the flag.
    if (delta >= 0 || data || caret < state.end) state.end += delta
    // Chromium can lose the range at a leading line break or a single
    // final line break in a textarea. Follow the flag on subsequent edits.
    if (
      inputType === "insertCompositionText" && data === null &&
      (value[state.start] === "\n" || (state.end === length && value.endsWith("\n") && !value.endsWith("\n\n")))
    ) state.start = undefined
    return false
  }
  if (!length || inputType === "historyUndo" || inputType === "historyRedo") return true

  // The caret and length change locate the old end of the edit. Prefer the
  // selection at beforeinput for its start. execCommand can omit beforeinput.
  const end = caret - delta
  const start = inputType?.startsWith("delete")
    ? caret
    : before?.start ?? (data != null ? Math.min(end, caret - data.length) : undefined)
  // Without beforeinput, a change outside the inferred edit means the
  // browser already discarded the range (e.g. setRangeText then execCommand).
  if (
    before === undefined &&
    (previous.slice(end) !== value.slice(caret) ||
      (start !== undefined && previous.slice(0, start) !== value.slice(0, start)))
  ) return true
  if (start === undefined) {
    // With no insertion data (e.g. insertHTML), matching text is no evidence
    // it survived. Only the suffix beyond the edit is known to remain.
    if (end >= state.end) return true
    state.start = Math.max(state.start + delta, caret)
    state.end += delta
    return false
  }
  // A replacement deletes first, then inserts. An endpoint inside the
  // deletion collapses to its start and stays before the inserted text.
  const move = (offset: number) => offset <= start ? offset : offset <= end ? start : offset + delta
  state.start = move(state.start)
  state.end = move(state.end)
  // Chromium moves a single trailing space outside the composition when
  // deleting immediately before it. A leading space or two spaces stay live.
  if (delta < 0 && start === caret && state.end === caret + 1 && value[caret] === " ") state.end = caret
  return state.start === state.end
}

interface HostOptions {
  readonly head?: boolean | undefined
  readonly warn: (message: string) => void
  readonly step?: ((f: () => boolean) => boolean) | undefined
}

/** @internal */
export const makeHost = (
  container: globalThis.Element,
  options: HostOptions
): Kernel.Host<globalThis.Node> & {
  readonly dispose: () => void
  readonly pause: (on: boolean) => void
} => {
  const document = container.ownerDocument
  const view = document.defaultView
  // Each host keys its own records, so its listeners skip a nested root's nodes.
  const record = Symbol()
  const listening = new Set<string>()
  const composing = new WeakMap<globalThis.Node, Composition>()
  const forms = new WeakSet<EventTarget>()
  const edits = new WeakMap<globalThis.Node, Map<string, FieldState>>()
  // The form owner can change during composition and can be outside the
  // mount. Capture resets in the same tree and check the owner at dispatch.
  let watchedField: { readonly node: globalThis.Node; readonly root: globalThis.Node } | undefined
  const onReset = (event: Event) => {
    if (watchedField === undefined) return
    const { node } = watchedField
    if (event.target === (node as HTMLInputElement).form) restoreSoon(node)
  }
  // Showing and hiding a password can discard composition even when the
  // input is back to its original type by the time we see the next edit.
  let typeObserver: MutationObserver | undefined
  const onTypeChange = (records: ReadonlyArray<MutationRecord>) => {
    for (const { oldValue, target } of records) {
      const type = inputTypeOf(target)
      if (oldValue === type) continue
      // Let the browser normalize casing and unknown types.
      const previous = document.createElement("input")
      previous.type = oldValue ?? "text"
      if (previous.type !== type) {
        endComposition(target)
        edits.delete(target)
        restoreSoon(target)
        return
      }
    }
  }
  const stopWatching = () => {
    typeObserver?.disconnect()
    watchedField?.root.removeEventListener("reset", onReset, true)
    watchedField = undefined
  }
  const startComposition = (node: globalThis.Node, before?: FieldState) => {
    remember(node, before)
    composing.set(node, {
      type: inputTypeOf(node),
      firstInput: true,
      value: before?.value ?? (node as HTMLInputElement).value,
      start: before?.start,
      end: before?.end ?? 0
    })
    listen("keyup")
    listen("focus")
    listen("blur")
    stopWatching()
    if (!("form" in node)) return
    const root = node.getRootNode()
    watchedField = { node, root }
    root.addEventListener("reset", onReset, true)
    if (inputTypeOf(node) !== undefined && view?.MutationObserver) {
      typeObserver ??= new view.MutationObserver(onTypeChange)
      typeObserver.observe(node, { attributeFilter: ["type"], attributeOldValue: true })
    }
  }
  const endComposition = (node: globalThis.Node) => {
    if (watchedField?.node === node) stopWatching()
    return composing.delete(node)
  }
  // A type change or a value change outside input (e.g. reset or setRangeText)
  // can discard the composition without compositionend. A no-op reset keeps it.
  // During input compare the beforeinput snapshot, if available, since the
  // live value already includes the browser's edit.
  const compositionOf = (
    node: globalThis.Node,
    before: { readonly value: string } | null = node as HTMLInputElement
  ) => {
    // An edit or render can run before the observer's microtask.
    if (watchedField?.node === node && typeObserver) onTypeChange(typeObserver.takeRecords())
    const state = composing.get(node)
    if (state === undefined) return
    if (state.type === inputTypeOf(node) && (before === null || state.value === before.value)) return state
    endComposition(node)
    edits.delete(node)
    return undefined
  }
  let pending: {
    readonly node: globalThis.Node
    readonly state: FieldState
    readonly event: Event
  } | undefined
  let scratch: CSSStyleDeclaration | undefined
  const step = options.step ?? ((f) => f())
  const remember = (node: globalThis.Node, state: FieldState | undefined) => {
    if (state === undefined) return
    let states = edits.get(node)
    if (states === undefined) edits.set(node, states = new Map())
    states.set(state.value, state)
  }
  let lastPointer: Html.PointerType | undefined
  // Each `details`' `open` as the host last wrote, checked or saw it toggle.
  const opens = new WeakMap<globalThis.Node, unknown>()
  let restore: Set<globalThis.Node> | undefined
  let transition: ViewTransition | undefined
  const later: (f: () => void) => void = typeof view?.requestAnimationFrame === "function"
    ? (f) => view.requestAnimationFrame(f)
    : (f) => setTimeout(f, 0)

  const activeIn = (node: globalThis.Node) =>
    (node.getRootNode() as Document | ShadowRoot).activeElement as HTMLElement | null

  const focusedState = (element: any) =>
    activeIn(element) === element
      ? fieldStateOf(element)
      : undefined

  const writeControlled = (element: any, name: string, value: unknown) => {
    if (
      name === "value" &&
      (compositionOf(element) !== undefined || (value !== "" && element.type === "file"))
    ) return
    if (name === "open") {
      // The browser changed it and its `toggle` is still queued: a write now
      // would coalesce the two away, so the `toggle` restores instead.
      if (opens.get(element) === value) return
      opens.set(element, value)
    }
    const state = name === "value" ? focusedState(element) : undefined
    if (state === undefined) {
      element[name] = value
      return
    }
    const { scrollLeft, scrollTop } = element
    element.value = value
    const shown: string = element.value
    const before = edits.get(element)?.get(shown)
    if (before !== undefined) {
      element.setSelectionRange(before.start, before.end, before.direction)
    } else if (state.start !== state.end || state.end !== state.value.length) {
      const start = offsetIn(state.value, shown, state.start)
      element.setSelectionRange(
        start,
        state.end === state.start
          ? start
          : offsetIn(state.value, shown, state.end),
        state.direction
      )
    } else return
    element.scrollLeft = scrollLeft
    element.scrollTop = scrollTop
  }

  const keepingScroll = (show: () => void) => {
    const focused = document.activeElement
    const left = view?.scrollX ?? 0
    const top = view?.scrollY ?? 0
    show()
    if (document.activeElement !== focused) {
      view?.scrollTo?.({ left, top, behavior: "instant" })
    }
  }

  const modals = new WeakMap<globalThis.Node, () => void>()
  const unmodal = (dialog: globalThis.Node) => {
    modals.get(dialog)?.()
    modals.delete(dialog)
  }
  const showings = new WeakMap<globalThis.Node, Array<Showing>>()
  const modalWanted = new Set<HTMLDialogElement>()
  const shown = new Set<HTMLDialogElement>()
  // Focus in a node moved into an element not yet inserted, or taken out with a removed one.
  let refocus: HTMLElement | undefined
  let modalPseudo: boolean | undefined
  const showingsOf = (dialog: globalThis.Node) => {
    let list = showings.get(dialog)
    if (list === undefined) showings.set(dialog, list = [])
    return list
  }
  const adoptShowing = (dialog: HTMLDialogElement) => {
    if (!dialog.open) return
    const list = showingsOf(dialog)
    if (list.at(-1)?.closed !== false) {
      list.push({ byHost: false, closed: false })
    }
    shown.add(dialog)
  }
  const closeDialog = (dialog: HTMLDialogElement, byHost: boolean) => {
    if (!dialog.open) return
    unmodal(dialog)
    adoptShowing(dialog)
    shown.delete(dialog)
    const current = showingsOf(dialog).at(-1)!
    current.closed = true
    current.byHost = byHost
    dialog.close()
  }
  const closeShownIn = (node: globalThis.Node, self: boolean) => {
    for (const dialog of [...shown].reverse()) {
      if ((self || dialog !== node) && node.contains(dialog)) {
        closeDialog(dialog, true)
      }
    }
  }
  const showDialog = (dialog: HTMLDialogElement, want: unknown) => {
    adoptShowing(dialog)
    const current = !dialog.open
      ? false
      : modals.has(dialog) &&
          (modalPseudo !== true || matches(dialog, ":modal"))
      ? "modal"
      : true
    if (current === want) return
    if (want === false) return closeDialog(dialog, false)
    if (current !== false) closeDialog(dialog, true)
    if (want === "modal") {
      keepingScroll(() => dialog.showModal())
      raised(dialog)
      // A reopen before the browser's `close` arrived keeps its hold.
      if (!modals.has(dialog)) modals.set(dialog, modalHolds.hold(dialog))
      modalPseudo ??= matches(dialog, ":modal")
    } else dialog.show()
    showingsOf(dialog).push({ byHost: false, closed: false })
    shown.add(dialog)
  }

  // What the host put in the top layer, bottom up. A popover moving to a new
  // source waits for those above it. Commits drop closed and removed layers.
  const layers = new Set<globalThis.Element>()
  const pruneLayers = () => {
    for (const layer of layers) {
      if (!layer.isConnected || !(matches(layer, ":popover-open") || matches(layer, ":modal"))) {
        layers.delete(layer)
      }
    }
  }
  const raised = (element: globalThis.Element) => {
    layers.delete(element)
    layers.add(element)
  }
  const coveringLayer = (element: globalThis.Element) => {
    pruneLayers()
    let after = false
    for (const layer of layers) {
      if (after) return layer
      if (layer === element) after = true
    }
    return undefined
  }

  const popoversToShow = new Set<HTMLElement>()
  let held = false
  const heldNodes = new Set<globalThis.Node>()
  const reported = new WeakMap<globalThis.Node, { state: string | undefined }>()
  const holdNode = (node: globalThis.Node) => {
    heldNodes.add(node)
    if (listening.has("toggle") && !reported.has(node)) {
      reported.set(node, { state: undefined })
    }
  }
  const releaseNode = (node: globalThis.Node) => {
    if (!heldNodes.delete(node)) return
    const entry = reported.get(node)
    if (entry !== undefined) entry.state = "closed"
  }
  const manualPopovers = new Set<HTMLElement>()
  const popoverModes = new WeakMap<globalThis.Node, string | null>()
  // Without both popover methods, a popover is drawn in place: `popoverOpen`
  // drives a `<dialog>`'s `open` or another element's `hidden`. The view's own
  // value of that attribute is kept here and restored when it stops being one.
  const inPlace = new WeakMap<globalThis.Node, string | null>()
  const shownBy = (node: globalThis.Node) => isDialog(node) ? "open" : "hidden"
  const placePopover = (element: HTMLElement, want: unknown) => {
    const name = shownBy(element)
    if (want === undefined) {
      const own = inPlace.get(element)
      if (own === undefined) return
      inPlace.delete(element)
      if (own === null) element.removeAttribute(name)
      else element.setAttribute(name, own)
      return
    }
    if (!inPlace.has(element)) {
      inPlace.set(element, element.getAttribute(name))
      written.get(element)?.delete("open")
    }
    element.removeAttribute("popover")
    element.toggleAttribute(name, (want === true) === (name === "open"))
  }
  // Each popover's source id, and the open popovers whose source changed.
  const popoverSources = new WeakMap<globalThis.Node, string>()
  const popoversToMove = new Set<HTMLElement>()
  const showPopover = (element: HTMLElement) => {
    const id = popoverSources.get(element)
    const root = element.getRootNode() as globalThis.Document | globalThis.ShadowRoot
    const source = id === undefined ? null : root.getElementById(id)
    keepingScroll(() => source === null ? element.showPopover() : element.showPopover({ source }))
    raised(element)
  }
  const applyPopover = (element: HTMLElement, want: unknown, now?: boolean) => {
    if (want !== true) {
      popoversToShow.delete(element)
      if (matches(element, ":popover-open")) element.hidePopover()
    } else if (!now) popoversToShow.add(element)
    else if (
      element.isConnected && element.hasAttribute("popover") &&
      !matches(element, ":popover-open")
    ) showPopover(element)
  }
  // Shows a popover again from its new source, keeping focus. Showing raises
  // it, so it waits for a layer above it to toggle. Returns whether it's done.
  const movePopover = (element: HTMLElement): boolean => {
    if (!element.isConnected || !matches(element, ":popover-open")) return true
    const above = coveringLayer(element)
    if (above !== undefined) {
      above.addEventListener("toggle", movePopovers, { once: true })
      return false
    }
    let focused = document.activeElement
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement
    element.hidePopover()
    showPopover(element)
    if (focused?.isConnected && !focused.matches(":focus")) (focused as HTMLElement).focus({ preventScroll: true })
    return true
  }

  const movePopovers = () => {
    if (held) return
    for (const element of popoversToMove) {
      if (movePopover(element)) popoversToMove.delete(element)
    }
  }

  const restoreNode = (node: globalThis.Node) => {
    const values = written.get(node)
    if (values === undefined) return
    for (const [name, value] of values) {
      if (name === "open" && isDialog(node)) {
        if (node.isConnected && !(held && value === "modal")) {
          showDialog(node, value)
        }
      } else if (name === "popoverOpen") {
        if ((node as globalThis.Element).getAttribute("popover") === "manual") {
          applyPopover(node as HTMLElement, value, true)
        }
      } else if ((node as any)[name] !== value) {
        writeControlled(node, name, value)
      }
    }
  }

  const restoreAffected = (node: globalThis.Node): void => {
    restoreNode(node)
    const element = node as globalThis.Element
    if (isRadio(element)) {
      for (const other of radioGroup(element)) restoreNode(other)
    } else if (element.localName === "select") {
      for (const option of (node as HTMLSelectElement).options) {
        restoreNode(option)
      }
    } else if (element.localName === "form") {
      for (const control of (node as HTMLFormElement).elements) {
        restoreAffected(control)
      }
    }
  }

  const restoreSoon = (target: globalThis.Node) => {
    if (restore === undefined) {
      const nodes = restore = new Set()
      later(() => {
        restore = undefined
        for (const node of nodes) {
          const typed = compositionOf(node) !== undefined ? undefined : focusedState(node)
          restoreAffected(node)
          if (compositionOf(node) !== undefined) continue
          edits.delete(node)
          // The Model can take the edit after this, as when its update is
          // still waiting; writing the text back then puts the caret back.
          if (typed !== undefined && typed.value !== (node as any).value) {
            remember(node, typed)
          }
        }
      })
    }
    restore.add(target)
  }

  const elementOf = (node: globalThis.Node) =>
    (node as unknown as Recorded)[record]?.v as
      | View.Element<any, any>
      | undefined

  /** Applies a sending handler's options to its event. */
  const sent = (
    node: globalThis.Node,
    event: Event | undefined,
    options: Html.PointerDownOptions | undefined
  ) => {
    if (options?.preventDefault === true) event?.preventDefault()
    if (options?.capturePointer === true && event?.type === "pointerdown") {
      // Throws for a pointer that isn't active, such as a synthetic event's.
      try {
        ;(node as globalThis.Element).setPointerCapture(
          (event as PointerEvent).pointerId
        )
      } catch {}
    }
  }

  const dispatch = (
    node: globalThis.Node,
    name: string,
    payload: () => unknown,
    event?: Event
  ): boolean => {
    const rec = (node as unknown as Recorded)[record]
    const element = rec?.v as View.Element<any, any> | undefined
    const handler = element?.handlers[name]
    if (handler === undefined) return false
    const options = element!.eventOptions[name]
    if (options?.preventDefault === "always") event?.preventDefault()
    const inst = rec!.inst
    step(() => {
      if (inst.closed) return false
      if (handler?.["~fire"] !== undefined) {
        return handler["~fire"](
          payload(),
          name,
          (own: View.EventOptions) => sent(node, event, own)
        )
      }
      const message = inst.message(handler, payload)
      if (message === undefined) return false
      sent(node, event, options)
      Kernel.send(inst, message, name)
      return true
    })
    return true
  }

  let active: globalThis.Element | undefined
  let entered: EventTarget | null = null
  let exitCheck: ReturnType<typeof setTimeout> | undefined
  let droppedHere = false
  let overFrame = false
  let over:
    | readonly [globalThis.Element, Html.DragOverPayload, ReadonlyArray<string>]
    | undefined
  let overSent: Html.DragOverPayload | undefined
  type Moves = Map<number, readonly [globalThis.Element, PointerEvent]>
  /** The latest move of each pointer, by id, while a frame is pending. */
  let moves: Moves | undefined
  /** The frame's moves not sent yet, so a reentrant release or cancel finds them. */
  let flushing: Moves | undefined

  const sendMove = (
    [element, event]: readonly [globalThis.Element, PointerEvent]
  ) =>
    element.isConnected &&
    dispatch(
      element,
      "pointermove",
      () => payloadOf("pointermove", event, null, element, undefined)
    )

  const queueMove = (event: PointerEvent, path: ReadonlyArray<Node>) => {
    for (const node of path) {
      if (node === container) return
      if (elementOf(node)?.handlers.pointermove === undefined) continue
      if (moves === undefined) {
        const queued = moves = new Map()
        later(() => {
          // Teardown took the queue.
          if (moves !== queued) return
          moves = undefined
          flushing = queued
          for (const [id, move] of queued) {
            queued.delete(id)
            sendMove(move)
          }
          flushing = undefined
        })
      }
      moves.set(event.pointerId, [node as globalThis.Element, event])
      return
    }
  }

  const endMove = (name: string, event: PointerEvent) => {
    const id = event.pointerId
    const queued = moves?.get(id) ?? flushing?.get(id)
    if (queued === undefined) return
    moves?.delete(id)
    flushing?.delete(id)
    if (name !== "pointercancel") sendMove(queued)
  }

  const accepts = (node: globalThis.Node, types: ReadonlyArray<string>) => {
    const element = elementOf(node)
    return element?.handlers.drop !== undefined &&
      (element.eventOptions.drop as Html.DropTargetOptions | undefined)?.accepts
          ?.some((type) => types.includes(type.toLowerCase())) === true
  }

  const dropTargetOf = (event: DragEvent, path: ReadonlyArray<Node>) => {
    const types = typesOf(event)
    for (const node of path) {
      if (node === container) return
      if (accepts(node, types)) return node as globalThis.Element
    }
  }

  const activate = (next: globalThis.Element | undefined) => {
    if (next === active) return
    const previous = active
    active = next
    over = overSent = undefined
    if (previous !== undefined) dispatch(previous, "dragleave", () => ({}))
    if (next !== undefined) dispatch(next, "dragenter", () => ({}))
  }

  const endTargets = () => {
    clearTimeout(exitCheck)
    entered = null
    activate(undefined)
  }

  const queueOver = (element: globalThis.Element, event: DragEvent) => {
    if (elementOf(element)?.handlers.dragover === undefined) return
    over = [element, boxOf(event, element), typesOf(event)]
    if (overFrame) return
    overFrame = true
    later(() => {
      overFrame = false
      const queued = over
      over = undefined
      if (queued === undefined) return
      const [element, next, types] = queued
      if (
        active !== element || !element.isConnected ||
        !accepts(element, types) ||
        (overSent !== undefined && overSent.x === next.x &&
          overSent.y === next.y && overSent.width === next.width &&
          overSent.height === next.height)
      ) return
      overSent = next
      dispatch(element, "dragover", () => next)
    })
  }

  const onDropTarget = (
    name: string,
    event: DragEvent,
    path: ReadonlyArray<Node>
  ) => {
    if (name === "dragleave") {
      if (event.target !== entered) return
      clearTimeout(exitCheck)
      exitCheck = setTimeout(endTargets, 0)
      return
    }
    const target = dropTargetOf(event, path)
    if (name === "drop") {
      if (target !== undefined) {
        event.preventDefault()
        droppedHere = true
        const transfer = event.dataTransfer
        const data: Record<string, string> = Object.create(null)
        for (const type of transfer?.types ?? []) {
          if (type !== "Files") data[type] = transfer!.getData(type)
        }
        const payload: Html.DropPayload = {
          data,
          files: Array.from(transfer?.files ?? []),
          ...boxOf(event, target)
        }
        dispatch(target, "drop", () => payload)
      }
      return endTargets()
    }
    clearTimeout(exitCheck)
    if (name === "dragenter") entered = event.target
    if (target !== undefined) {
      event.preventDefault()
      const dropEffect = (elementOf(target)!.eventOptions.drop as Html.DropTargetOptions)
        .dropEffect
      if (dropEffect !== undefined && event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = dropEffect
      }
    }
    activate(target)
    if (name === "dragover" && target !== undefined) queueOver(target, event)
  }

  const startDrag = (event: DragEvent, path: ReadonlyArray<Node>) => {
    droppedHere = false
    const transfer = event.dataTransfer
    if (transfer === null) return
    for (const node of path) {
      if (node === container) return
      const source = elementOf(node)?.eventOptions.dragstart as
        | Html.DragSourceOptions
        | undefined
      if (source?.data !== undefined) {
        for (const type in source.data) {
          transfer.setData(type, source.data[type]!)
        }
        if (source.effectAllowed !== undefined) {
          transfer.effectAllowed = source.effectAllowed
        }
        return
      }
    }
  }

  // Remember delivered edits to avoid replaying them to the same handler.
  const delivered = new WeakMap<globalThis.Node, Map<string, readonly [globalThis.Node, unknown]>>()
  const handlerOf = (target: globalThis.Node, type: string): globalThis.Node | undefined => {
    for (
      let node: globalThis.Node | null = target;
      node !== null && node !== container;
      node = node.parentNode ?? (node as ShadowRoot).host ?? null
    ) {
      if (elementOf(node)?.handlers[type] !== undefined) return node
    }
    return undefined
  }

  const deliver = (
    event: Event,
    path: ReadonlyArray<Node>,
    own: boolean,
    payloadFor: (node: Node) => unknown
  ): boolean => {
    let node: Node
    const payload = () => payloadFor(node)
    const from = own ? Math.max(path.indexOf(event.target as Node), 0) : 0
    const target = path[0] ?? event.target as Node
    const seen = event.type === "input" || event.type === "change" ? delivered.get(target) : undefined
    const snapshot = seen === undefined ? undefined : stateOf(target)
    for (let index = from; index < path.length; index++) {
      node = path[index]!
      if (node === container) break
      if (dispatch(node, event.type, payload, event)) {
        seen?.set(event.type, [node, snapshot])
        return true
      }
      if (own) break
    }
    return false
  }

  const listener = (event: Event): void => {
    const name = event.type
    const path = event.composedPath() as Array<Node>
    const custom = view !== null && event instanceof view.CustomEvent
    if (name === "pointermove" && !custom) {
      return queueMove(event as PointerEvent, path)
    }
    const detailFor = (node: Node) => custom && isCustomTag((node as globalThis.Element).localName ?? "")
    if (detailFor(event.target as Node)) {
      deliver(
        event,
        path,
        !event.bubbles || ownEvents.has(name),
        () => ({ detail: (event as CustomEvent).detail })
      )
      return
    }
    if (dropTargetEvents.has(name)) {
      return onDropTarget(name, event as DragEvent, path)
    }
    if (
      (moves !== undefined || flushing !== undefined) &&
      (name === "pointerdown" || name === "pointerup" ||
        name === "pointercancel")
    ) endMove(name, event as PointerEvent)
    const target = path[0] ?? event.target as Node
    if (name === "toggle" && opens.has(target)) {
      opens.set(target, (target as any).open)
    }
    const entry = name === "toggle" ? reported.get(target) : undefined
    if (entry !== undefined) {
      entry.state ??= (event as ToggleEvent).oldState
      if (heldNodes.has(target)) return
      reported.delete(target)
      if ((event as ToggleEvent).newState === entry.state) return
    }
    const composed = (event as InputEvent).isComposing === true
    if (isDialog(target)) {
      if (name === "cancel") {
        if (written.get(target)?.get("open") === "modal") event.preventDefault()
      } else if (name === "close") {
        const list = showings.get(target)
        const ended = list?.shift()
        if (ended !== undefined && (ended.byHost || list!.length > 0)) return
        if (!target.open) unmodal(target)
      }
    }
    if ((name === "blur" || name === "focus") && endComposition(target)) {
      edits.delete(target)
      restoreSoon(target)
    }
    // Enter in a textarea can end composition after a still-composing input.
    // Keep the original selection until reconciliation, as for compositionend.
    if (name === "keyup" && !isComposingKey(event as KeyboardEvent) && endComposition(target)) {
      restoreSoon(target)
    }
    if (name === "pointerdown") lastPointer = pointerTypeOf(event) || undefined
    else if (
      name === "keyup" || (name === "keydown" && listening.has("keyup"))
    ) noteKey(event)
    else if (name === "beforeinput") {
      const state = composed ? undefined : fieldStateOf(target)
      const edit = pending = state === undefined
        ? undefined
        : { node: target, state, event }
      if (edit !== undefined) {
        setTimeout(() => pending === edit && (pending = undefined), 0)
      }
    } else if (name === "compositionstart") {
      startComposition(target, fieldStateOf(target))
    } else if (name === "compositionend") {
      endComposition(target)
    } else if (name === "input") {
      const edit = pending
      pending = undefined
      const before = edit?.node === target && !edit.event.defaultPrevented &&
          (edit.event as InputEvent).inputType === (event as InputEvent).inputType
        ? edit.state
        : undefined
      const state = compositionOf(target, before ?? null)
      if (state === undefined) {
        remember(target, before)
        if (composed) startComposition(target)
      } else if (compositionEndedByInput(state, target, event as InputEvent, before)) {
        endComposition(target)
      }
    }
    if (name === "dragstart") startDrag(event as DragEvent, path)
    const handled = deliver(
      event,
      path,
      ownEvents.has(name) ||
        (!event.bubbles && (custom || !bubblingEvents.has(name))),
      (node) =>
        detailFor(node)
          ? { detail: (event as CustomEvent).detail }
          : name === "dragend"
          ? {
            dropped: droppedHere ||
              ((event as DragEvent).dataTransfer?.dropEffect ?? "none") !==
                "none"
          }
          : payloadOf(
            name,
            event,
            target,
            node as globalThis.Element,
            lastPointer
          )
    )
    if (
      name === "submit" && event.target !== null && forms.has(event.target) &&
      (handled ||
        submit.methodOf(
            event.target as globalThis.Element,
            (event as SubmitEvent).submitter ?? null
          ) === "dialog")
    ) event.preventDefault()
    if (name === "dragend") endTargets()
    if (restoring.has(name) && target !== undefined && target !== null) {
      restoreSoon(target)
    }
  }

  const listen = (name: string) => {
    if (listening.has(name)) return
    listening.add(name)
    container.addEventListener(name, listener, true)
    if (name === "click") listen("pointerdown")
    else if (name === "pointermove") {
      listen("pointerdown")
      listen("pointerup")
      listen("pointercancel")
    } else if (name === "keyup") listen("keydown")
    else if (name === "dragend") listen("dragstart")
    else if (name === "drop") {
      for (const targetEvent of dropTargetEvents) listen(targetEvent)
      listen("dragend")
    }
  }

  const form = (node: globalThis.Node) => {
    forms.add(node)
    listen("submit")
  }

  const sync = options.head
    ? documentHead.make(document, options.warn)
    : undefined

  const start = (update: () => void, types: ReadonlyArray<string>) => {
    if (
      typeof document.startViewTransition !== "function" ||
      view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
    ) return update()
    let ran = false
    const run = () => {
      ran = true
      update()
    }
    try {
      transition = document.startViewTransition(
        types.length > 0 && "types" in (view?.ViewTransition?.prototype ?? {})
          ? { update: run, types: [...types] }
          : run
      )
    } catch (error) {
      if (ran) throw error
      return update()
    }
    transition.ready.catch(ignore)
    transition.finished.catch(ignore)
  }

  return {
    track(node, on) {
      if (on) delivered.set(node, new Map())
      else delivered.delete(node)
    },
    replay(node, type) {
      const last = delivered.get(node)?.get(type)
      if (last === undefined || last[0] !== handlerOf(node, type) || last[1] !== stateOf(node)) {
        node.dispatchEvent(new Event(type, { bubbles: true }))
      }
    },
    createElement(tag, _props, parent) {
      if (tag === "svg" || inSvg(parent)) return document.createElementNS(SVG, tag)
      const element = document.createElement(tag)
      if (tag.length === 4 && tag.toLowerCase() === "form") form(element)
      return element
    },
    form,
    createText: (text) => document.createTextNode(text),
    setText(node, text) {
      ;(node as globalThis.Text).data = text
    },
    normalizeAttrs(node, attrs) {
      for (const name in attrs) {
        if (attributeName(name, false) !== name) {
          return (node as globalThis.Element).namespaceURI === SVG
            ? attrs
            : canonicalAttrs(attrs)
        }
      }
      return attrs
    },
    setAttr(node, name, value, previous) {
      const element = node as HTMLElement
      const normalized = attributeOf(element, name)
      if (normalized === undefined) return
      if (
        inPlace.has(node) &&
        (normalized === "popover" || normalized === shownBy(node))
      ) {
        if (normalized !== "popover") inPlace.set(node, value ?? null)
        return
      }
      if (
        value !== undefined &&
        url.blockedAttribute(element.localName, normalized, value)
      ) {
        value = undefined
      }
      // A control named "style" can shadow the form's native getter.
      const style = normalized === "style"
        ? Reflect.get(Object.getPrototypeOf(element) as HTMLElement, "style", element)
        : undefined
      if (style === undefined) {
        if (value === undefined) element.removeAttribute(normalized)
        else element.setAttribute(normalized, value)
        return
      }
      // CSSOM writes work under style-src-attr 'none'. The browser normalizes
      // the text, so compare declarations to find changes made outside the view.
      let kept: Array<string> | undefined
      if (style.length > 0) {
        const before = scratch ??= document.createElement("div").style
        before.cssText = previous ?? ""
        for (let index = 0; index < style.length; index++) {
          const property = style[index]!
          const own = style.getPropertyValue(property)
          const priority = style.getPropertyPriority(property)
          if (
            own !== before.getPropertyValue(property) ||
            priority !== before.getPropertyPriority(property)
          ) {
            ;(kept ??= []).push(property, own, priority)
          }
        }
      }
      if (value === undefined) element.removeAttribute("style")
      else style.cssText = value
      if (kept !== undefined) {
        for (let index = 0; index < kept.length; index += 3) {
          style.setProperty(kept[index]!, kept[index + 1]!, kept[index + 2])
        }
      }
    },
    setProp(node, name, value) {
      const element = node as any
      if (name === "popoverSource") {
        const id = typeof value === "string" ? value : undefined
        if (id === popoverSources.get(node)) return
        if (id === undefined) popoverSources.delete(node)
        else popoverSources.set(node, id)
        // The browser reads the source only when the popover shows.
        if (matches(element, ":popover-open")) popoversToMove.add(element)
        return
      }
      if (
        name === "popoverOpen" &&
        (inPlace.has(node) || !element.showPopover || !element.hidePopover)
      ) return placePopover(element, value)
      if (name === "open" && inPlace.has(node) && isDialog(node)) return
      const control = controlled.has(name)
      if (control && name !== "popoverOpen" && isCustomTag(element.localName)) {
        let values = plain.get(node)
        if (values === undefined) plain.set(node, values = new Map())
        if (values.has(name) && values.get(name) === value) return
        values.set(name, value)
      } else if (control) {
        let values = written.get(node)
        const dialog = name === "open" && isDialog(node)
        const popover = name === "popoverOpen"
        if (value === undefined && !dialog && !popover) {
          values?.delete(name)
          // Skips the guard and stays untracked, so retaking `open` writes it.
          if (name === "open") {
            opens.delete(node)
            element.open = false
            return
          }
          value = name === "value" ? "" : false
        } else {
          if (values === undefined) {
            written.set(node, values = new Map())
          }
          for (const event of restoring) listen(event)
          listen("compositionstart")
          listen("beforeinput")
          if (popover) {
            value = value === true
            const mode = element.getAttribute("popover")
            const same = values.get(name) === value &&
              popoverModes.get(node) === mode
            values.set(name, value)
            popoverModes.set(node, mode)
            manualPopovers[mode === "manual" ? "add" : "delete"](element)
            if (mode !== "auto" || !same) {
              releaseNode(node)
              applyPopover(element, value)
            }
            return
          }
          if (dialog) {
            value = value === "modal" ? value : value === true
            if (values.get(name) !== value) releaseNode(node)
            values.set(name, value)
            if (value === "modal") {
              modalWanted.add(node)
              listen("cancel")
            } else {
              modalWanted.delete(node)
              showDialog(node, value)
            }
            return
          }
          values.set(name, value)
        }
        if (element[name] !== value) writeControlled(element, name, value)
        else if (name === "open") opens.set(node, value)
        if (name === "value" && compositionOf(node) === undefined) edits.delete(node)
        return
      }
      // Writing `""` would still navigate, so the reflected attribute goes.
      if (url.blockedProperty(element.localName, name, value)) {
        element.removeAttribute(name.toLowerCase())
        return
      }
      element[name] = value === undefined
        ? (typeof element[name] === "string"
          ? ""
          : typeof element[name] === "boolean"
          ? false
          : null)
        : value
    },
    setEvents(node, rec, first) {
      if (first) (node as unknown as Recorded)[record] = rec
      const { eventOptions, handlers } = rec.v as View.Element<any, any>
      for (const name in handlers) listen(name)
      // `dragend` brings `dragstart` with it.
      if (eventOptions.dragstart !== undefined) listen("dragend")
    },
    insert(parent: Node, node, before) {
      // Check at insertion: a custom element can connect itself and take focus while it is built.
      if (node.isConnected) {
        if (parent.isConnected) {
          // A form control named `moveBefore` shadows the method.
          if (typeof parent.moveBefore === "function") {
            parent.moveBefore(node, before)
            return
          }
          const focused = activeIn(node)
          parent.insertBefore(node, before)
          // Do not override focus set by a blur handler.
          if (
            document.activeElement === document.body && node.contains(focused)
          ) {
            focused!.focus({ preventScroll: true })
          }
          return
        }
        // Moving into a detached wrapper loses focus; restore it when the wrapper connects.
        const focused = activeIn(node)
        if (node.contains(focused)) refocus = focused!
      }
      parent.insertBefore(node, before)
      if (refocus?.isConnected) {
        if (document.activeElement === document.body) refocus.focus({ preventScroll: true })
        refocus = undefined
      }
    },
    remove(parent, node) {
      if (shown.size > 0) closeShownIn(node, true)
      const focused = activeIn(node)
      if (focused !== null && node.contains(focused)) refocus = focused
      parent.removeChild(node)
    },
    clear(parent, count) {
      if (parent.childNodes.length !== count) return false
      if (shown.size > 0) {
        closeShownIn(parent, false)
        // Closing a dialog runs handlers that can add to `parent`.
        if (parent.childNodes.length !== count) return false
      }
      parent.textContent = ""
      return true
    },
    parentOf: (node) => node.parentNode!,
    nextOf: (node) => node.nextSibling,
    fits,
    controlled,
    runsMounts: true,
    commit() {
      refocus = undefined
      if (watchedField && !watchedField.node.isConnected && container.isConnected) stopWatching()
      for (const dialog of shown) {
        if (dialog.open && dialog.isConnected) continue
        unmodal(dialog)
        shown.delete(dialog)
      }
      if (modalWanted.size > 0) {
        for (const dialog of inOrder([...modalWanted])) {
          if (!dialog.isConnected) modalWanted.delete(dialog)
          else if (!held) showDialog(dialog, "modal")
        }
      }
      for (const element of manualPopovers) {
        if (!element.isConnected) manualPopovers.delete(element)
        else if (written.get(element)?.get("popoverOpen") === true) {
          popoversToShow.add(element)
        } else applyPopover(element, false)
      }
      pruneLayers()
      movePopovers()
      if (popoversToShow.size > 0) {
        const popovers = inOrder([...popoversToShow])
        popoversToShow.clear()
        for (const element of popovers) {
          if (held && !manualPopovers.has(element)) popoversToShow.add(element)
          else applyPopover(element, true, true)
        }
      }
    },
    pause(on) {
      held = on
      if (!on) {
        this.commit!()
        heldNodes.clear()
        return
      }
      const popovers = Array.from(
        container.querySelectorAll<HTMLElement>("[popover]")
      ).filter((element) =>
        !manualPopovers.has(element) &&
        written.get(element)?.get("popoverOpen") === true &&
        matches(element, ":popover-open")
      )
      for (const dialog of [...shown].reverse()) {
        if (!modals.has(dialog)) continue
        closeDialog(dialog, true)
        holdNode(dialog)
      }
      for (const element of popovers.reverse()) {
        if (matches(element, ":popover-open")) element.hidePopover()
        popoversToShow.add(element)
        holdNode(element)
      }
    },
    head: sync === undefined ? undefined : (head) => sync.sync(head as never),
    transitions: transitionRun.make(start),
    dispose() {
      transition?.skipTransition()
      transition = undefined
      sync?.release()
      for (const node of container.querySelectorAll("*")) {
        delete (node as unknown as Recorded)[record]
      }
      for (const name of listening) {
        container.removeEventListener(name, listener, true)
      }
      listening.clear()
      stopWatching()
      moves = undefined
      flushing?.clear()
      popoversToMove.clear()
      layers.clear()
      endTargets()
      restore?.clear()
      // Keep `shown` so node removal still closes dialogs. After disposal,
      // release each remaining hold on close, ignoring stale close events
      // from an earlier showing of the same dialog.
      for (const dialog of shown) {
        if (!modals.has(dialog)) continue
        if (!dialog.open) {
          unmodal(dialog)
          continue
        }
        const closed = () => {
          if (dialog.open) return
          dialog.removeEventListener("close", closed)
          unmodal(dialog)
        }
        dialog.addEventListener("close", closed)
      }
    }
  }
}
