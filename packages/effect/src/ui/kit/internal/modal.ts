import * as HtmlSubscription from "../../html/HtmlSubscription.ts"
import { composedParent, focusedOf, isElement, isHTMLElement, perDocument, saved } from "./dom.ts"

// A dialog drawn in place, with `topLayer: false`, is never modal.
export const modalOf = (props: {
  readonly modal?: boolean | "trap-focus" | undefined
  readonly topLayer?: boolean | undefined
}): boolean | "trap-focus" => props.topLayer === false ? false : props.modal ?? true

// `keep` layers stay usable above a hiding layer, as with a non-modal
// dialog opened above a modal dialog.
export type LayerMode = "keep" | "hide" | "modal"

interface Layer {
  readonly inside: Element
  readonly also: ReadonlyArray<Element>
  readonly order: number
  readonly mode: LayerMode
}

interface Marking {
  readonly undo: () => void
  readonly blocks: (target: Node) => boolean
}

interface Stack {
  readonly layers: Array<Layer>
  // The top layer, the top modal layer and the kept layers above them.
  marked: ReadonlyArray<Layer | undefined>
  marking: Marking | undefined
  locks: number
  unlock: (() => void) | undefined
}

const stackOf = perDocument((): Stack => ({
  layers: [],
  marked: [undefined, undefined],
  marking: undefined,
  locks: 0,
  unlock: undefined
}))

const within = (outer: Node, node: Node | null): boolean => {
  for (; node !== null; node = composedParent(node)) {
    if (node === outer) return true
  }
  return false
}

// Live regions, and the DevTools inspector, which raises itself above modals.
// `timer` and `marquee` are left out, as their implicit `aria-live` is off.
const exposed = "[aria-live],[role=\"alert\"],[role=\"status\"],[role=\"log\"],output,[data-effect-ui-devtools]"

// All hiding layers use aria-hidden. Only a modal takes focus back, and
// a trap-focus layer above it still allows presses on the underlying popup.
const hide = (
  { also, inside }: Layer,
  modal: Element | undefined,
  kept: ReadonlyArray<Element>
): Marking => {
  const body = inside.ownerDocument.body
  if (body === null) return { undo: () => {}, blocks: () => false }
  const selector = modal === undefined ? exposed : exposed + ",[popover]"
  // The kit's marks, with the value each attribute had before.
  const marks = new Map<Element, readonly [string, string | null]>()
  const unmark = (
    element: Element,
    [name, before]: readonly [string, string | null]
  ) => {
    marks.delete(element)
    if (before === null) element.removeAttribute(name)
    else element.setAttribute(name, before)
  }
  let pending: Array<Element> | undefined
  let keep = new Set<Node>()
  let stops = new Set<Node>()
  let shadows: Array<ShadowRoot> = []
  const observer = new MutationObserver((records) => sync(records))
  const mark = () => {
    // Walking body does not enter shadow roots, so walk each ancestor root too.
    const roots: Array<ParentNode> = [body]
    keep = new Set()
    stops = new Set()
    shadows = []
    const stop = (element: Element) => {
      for (
        let node: Node | null = element;
        node !== null && !keep.has(node);
        node = composedParent(node)
      ) {
        keep.add(node)
        if (node.nodeType === 11) {
          roots.push(node as ShadowRoot)
          shadows.push(node as ShadowRoot)
        }
      }
      stops.add(element)
    }
    ;[inside, ...also, ...kept].forEach(stop)
    const popovers: Array<Element> = []
    roots.forEach((root) =>
      root.querySelectorAll(selector).forEach((element) => {
        if (element.matches(exposed)) stop(element)
        else if (isHTMLElement(element)) popovers.push(element)
      })
    )
    // A popover can rise above the blocker even inside a hidden branch.
    // If it holds a live region, only make its hidden children inert.
    const next = new Map<Element, string>()
    const splitPopovers = new Set<Element>()
    for (const element of popovers) {
      if (!blocks(element) || within(element, modal ?? null)) continue
      if (keep.has(element)) splitPopovers.add(element)
      else next.set(element, "inert")
    }
    const walk = (parent: ParentNode, inert: boolean) => {
      // A walked host's light children show through its slots, so they take
      // the marks of where they are slotted, in the flat tree.
      const host = shadows.some((shadow) => shadow.host === parent)
      for (const child of Array.from(parent.children)) {
        if (child.localName === "script") continue
        if (!keep.has(child)) {
          if (host || next.has(child)) continue
          // Only HTML elements support inert.
          next.set(child, inert && isHTMLElement(child) ? "inert" : "aria-hidden")
        } else if (!stops.has(child)) walk(child, inert || splitPopovers.has(child))
      }
    }
    roots.forEach((root) => walk(root, false))
    for (const [element, mark] of marks) {
      if (next.get(element) !== mark[0]) unmark(element, mark)
    }
    // Chromium ignores aria-hidden on a subtree that still has focus.
    // The dialog moves focus into the popup once the portal shows.
    const toBlock: Array<Element> = []
    const active = modal === inside ? focusedOf(inside) : null
    for (const [element, name] of next) {
      if (marks.has(element) || element.hasAttribute("inert")) continue
      if (name === "inert") {
        toBlock.push(element)
        continue
      }
      const before = element.getAttribute(name)
      if (before !== null && before !== "false") continue
      if (active !== null && element.contains(active)) (active as HTMLElement).blur()
      element.setAttribute(name, "true")
      marks.set(element, [name, before])
    }
    // A menu closing in this commit sets its own inert. Leave it in place
    // when the dialog closes before the menu's exit transition ends.
    pending = toBlock
    if (toBlock.length > 0) {
      queueMicrotask(() => {
        if (pending !== toBlock) return
        for (const element of toBlock) {
          if (element.hasAttribute("inert")) continue
          element.setAttribute("inert", "")
          marks.set(element, ["inert", null])
        }
      })
    }
    roots.forEach((root) =>
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributeFilter: modal === undefined ? ["role", "aria-live"] : ["role", "aria-live", "popover"]
      })
    )
  }
  // Only a change beside a kept path, a marked element moving, or a change
  // to live regions or outside popovers can change the marks.
  const sync = (records: ReadonlyArray<MutationRecord>) => {
    if (
      records.some(({ addedNodes, attributeName, target, type }) =>
        type === "attributes"
          ? attributeName === "popover" || (target as Element).matches(exposed) !== stops.has(target) :
          keep.has(target) && !stops.has(target) ||
          Array.from(addedNodes).some((node) =>
            isElement(node) &&
            (marks.has(node) || node.matches(selector) ||
              node.querySelector(selector) !== null)
          )
      )
    ) mark()
  }
  // The flat tree's parent: a walked host's light child is in its slot.
  const flatParent = (node: Node): Node | null => {
    const parent = composedParent(node)
    const shadow = node.parentNode === parent
      ? shadows.find((shadow) => shadow.host === parent)
      : undefined
    if (shadow === undefined) return parent
    for (const slot of Array.from(shadow.querySelectorAll("slot"))) {
      if (slot.assignedNodes().includes(node as ChildNode)) return slot
    }
    return parent
  }
  const blocks = (target: Node) => {
    // Keep walking past the first kept ancestor: an enclosing live region
    // may allow focus throughout its subtree.
    let at: Node | null = null
    for (
      let node: Node | null = target, child = target;
      node !== null;
      child = node, node = flatParent(node)
    ) {
      if (stops.has(node)) return false
      if (keep.has(node)) at ??= child
    }
    // Focus on `body` is no focus at all.
    return at !== body && isElement(at) && modal !== undefined && !within(modal, at)
  }
  mark()
  return {
    undo: () => {
      pending = undefined
      observer.disconnect()
      marks.forEach((mark, element) => unmark(element, mark))
    },
    blocks: (target) => {
      sync(observer.takeRecords())
      return blocks(target)
    }
  }
}

const topOf = (layers: ReadonlyArray<Layer>): Layer | undefined =>
  layers.reduce<Layer | undefined>(
    (top, layer) =>
      top === undefined || within(top.inside, layer.inside) ||
        (!within(layer.inside, top.inside) && layer.order >= top.order)
        ? layer
        : top,
    undefined
  )

const refresh = (stack: Stack) => {
  const hiding = stack.layers.filter((layer) => layer.mode !== "keep")
  const top = topOf(hiding)
  const marked = [
    top,
    topOf(hiding.filter((layer) => layer.mode === "modal")),
    ...stack.layers.filter((layer) => layer.mode === "keep" && top !== undefined && layer.order > top.order)
  ]
  if (
    marked.length === stack.marked.length &&
    marked.every((layer, i) => layer === stack.marked[i])
  ) return
  stack.marking?.undo()
  stack.marked = marked
  const [, modal, ...kept] = marked
  stack.marking = top === undefined
    ? undefined
    : hide(top, modal?.inside, kept.map((layer) => layer!.inside))
}

let lastOrder = 0

export const nextLayerOrder = (): number => ++lastOrder

export const hideOthers = (
  inside: Element,
  order: number,
  also: ReadonlyArray<Element>,
  mode: LayerMode = "hide"
): () => void => {
  const stack = stackOf(inside.ownerDocument)
  const entry = { inside, also, order, mode }
  stack.layers.push(entry)
  refresh(stack)
  const unhold = mode === "keep"
    ? undefined
    : HtmlSubscription.holdModal(inside)
  return () => {
    stack.layers.splice(stack.layers.indexOf(entry), 1)
    refresh(stack)
    unhold?.()
  }
}

// Only the top modal reclaims focus from the page behind it.
export const blocked = (inside: Element, target: Node): boolean => {
  const stack = stackOf(inside.ownerDocument)
  return stack.marked[1]?.inside === inside &&
    stack.marking?.blocks(target) === true
}

const overflows = (style: CSSStyleDeclaration): boolean =>
  /auto|scroll|overlay|hidden|clip/.test(
    style.overflow + style.overflowY + style.overflowX
  ) &&
  style.display !== "inline" && style.display !== "contents"

const lock = (document: Document): (() => void) | undefined => {
  const view = document.defaultView
  const html = document.documentElement
  const body = document.body
  if (view === null || body === null) return undefined
  const htmlStyle = view.getComputedStyle(html)
  const scroller = overflows(htmlStyle) ? html : body
  if (/hidden|clip/.test(view.getComputedStyle(scroller).overflowY)) {
    return undefined
  }
  const gutter = htmlStyle.scrollbarGutter.includes("both-edges")
    ? "stable both-edges"
    : "stable"
  const scrollbar = view.innerWidth - html.clientWidth > 0
  const width = scrollbar ? scroller.offsetWidth : 0
  const held = [
    saved(html, ["scrollbarGutter"]),
    saved(scroller, ["overflowX", "overflowY"])
  ]
  const undo = () => held.forEach((restore) => restore())
  if (scrollbar) html.style.scrollbarGutter = gutter
  scroller.style.overflowX = "hidden"
  scroller.style.overflowY = "hidden"
  if (!scrollbar || scroller.offsetWidth === width) return undo
  undo()
  // Without a stable gutter the scrollbar went and the page shifted, so
  // `<html>` keeps its scrollbar and `<body>`, cut to the viewport, holds the
  // page at its scroll position.
  const bodyStyle = view.getComputedStyle(body)
  const top = html.scrollTop
  const left = html.scrollLeft
  const scrollbarWidth = Math.max(0, view.innerWidth - body.clientWidth)
  const scrollbarHeight = Math.max(0, view.innerHeight - body.clientHeight)
  const marginY = parseFloat(bodyStyle.marginTop) +
    parseFloat(bodyStyle.marginBottom)
  const marginX = parseFloat(bodyStyle.marginLeft) +
    parseFloat(bodyStyle.marginRight)
  const scrollsY = html.scrollHeight > html.clientHeight ||
    /scroll/.test(htmlStyle.overflowY + bodyStyle.overflowY)
  const scrollsX = html.scrollWidth > html.clientWidth ||
    /scroll/.test(htmlStyle.overflowX + bodyStyle.overflowX)
  const restore = [
    saved(html, ["overflowX", "overflowY", "scrollbarGutter"]),
    saved(body, [
      "position",
      "height",
      "width",
      "boxSizing",
      "overflowX",
      "overflowY"
    ])
  ]
  html.style.scrollbarGutter = gutter
  html.style.overflowY = scrollsY ? "scroll" : "hidden"
  html.style.overflowX = scrollsX ? "scroll" : "hidden"
  body.style.position = "relative"
  body.style.height = `calc(100dvh - ${marginY + scrollbarHeight}px)`
  body.style.width = `calc(100vw - ${marginX + scrollbarWidth}px)`
  body.style.boxSizing = "border-box"
  body.style.overflowX = "hidden"
  body.style.overflowY = "hidden"
  body.scrollTop = top
  body.scrollLeft = left
  return () => {
    restore.forEach((undo) => undo())
    html.scrollTop = top
    html.scrollLeft = left
  }
}

export const holdScroll = (node: HTMLElement, touch: boolean): () => void => {
  const html = node.ownerDocument.documentElement
  const wide = !touch ||
    (html.clientWidth > 0 && node.offsetWidth >= html.clientWidth - 20)
  return wide ? lockScroll(node.ownerDocument) : () => {}
}

// With `hide`, screen readers see only `node`, those elements, live regions
// and newer `keep` layers.
export const holdLayer = (
  node: HTMLElement,
  order: number,
  options: {
    readonly scroll: boolean
    readonly touch: boolean
    readonly hide: ReadonlyArray<Element> | undefined
    readonly mode?: LayerMode | undefined
  }
): () => void => {
  const unlock = options.scroll ? holdScroll(node, options.touch) : undefined
  const shown = options.hide === undefined
    ? undefined
    : hideOthers(node, order, options.hide, options.mode)
  return () => {
    unlock?.()
    shown?.()
  }
}

export const lockScroll = (document: Document): () => void => {
  const stack = stackOf(document)
  if (stack.locks++ === 0) stack.unlock = lock(document)
  return () => {
    if (--stack.locks > 0) return
    stack.unlock?.()
    stack.unlock = undefined
  }
}
