import * as HtmlSubscription from "../../html/HtmlSubscription.ts"
import { composedParent, focusedOf, isElement, isHTMLElement, listenTrees, perDocument, saved } from "./dom.ts"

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
  readonly isolate: (target: Element | null) => void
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

// With `modal`, the page behind it also takes no presses. A trap-focus layer
// above it still allows presses on the underlying popup.
const hide = (
  { also, inside }: Layer,
  modal: Element | undefined,
  kept: ReadonlyArray<Element>
): Marking => {
  const body = inside.ownerDocument.body
  if (body === null) return { undo: () => {}, blocks: () => false, isolate: () => {} }
  const controller = new AbortController()
  const hosts = new Set<Element>()
  // Hosts another script took `inert` off, as 1Password's save prompt does each
  // time it is set. Setting it again would never end.
  const conceded = new Set<Element>()
  const selector = modal === undefined ? exposed : exposed + ",iframe,object,embed"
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
  let keep = new Set<Node>()
  let stops = new Set<Node>()
  let shadows: Array<ShadowRoot> = []
  const observer = new MutationObserver((records) => sync(records))
  // Watch only the attribute we enforce on each outside element. Even a
  // write of the same value supersedes the value to restore on close.
  const visibility = modal === undefined ? undefined : new MutationObserver((records) => {
    forget(records)
    mark()
  })
  const forget = (records: ReadonlyArray<MutationRecord>) => {
    for (const { attributeName, target } of records) {
      const element = target as Element
      marks.delete(element)
      if (attributeName === "inert" && !element.hasAttribute("inert") && hosts.delete(element)) {
        conceded.add(element)
      }
    }
  }
  const stopWatching = () => {
    if (visibility === undefined) return
    forget(visibility.takeRecords())
    visibility.disconnect()
  }
  const mark = () => {
    stopWatching()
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
    const frames: Array<Element> = []
    roots.forEach((root) =>
      root.querySelectorAll(selector).forEach((element) => {
        if (element.matches(exposed)) stop(element)
        else frames.push(element)
      })
    )
    const next = new Map<Element, string>()
    const walk = (parent: ParentNode) => {
      // A walked host's light children show through its slots, so they take
      // the marks of where they are slotted, in the flat tree.
      const host = shadows.some((shadow) => shadow.host === parent)
      for (const child of Array.from(parent.children)) {
        if (child.localName === "script") continue
        if (!keep.has(child)) {
          if (!host) next.set(child, "aria-hidden")
        } else if (!stops.has(child)) walk(child)
      }
    }
    roots.forEach(walk)
    // A frame's document sends no pointer events to our capture listener.
    for (const frame of frames) {
      if (blocks(frame)) next.set(frame, "inert")
    }
    for (const host of hosts) {
      if (!keep.has(host) && blocks(host)) next.set(host, "inert")
      else hosts.delete(host)
    }
    // Observe before blur handlers can add content outside the popup.
    roots.forEach((root) =>
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributeFilter: ["role", "aria-live"]
      })
    )
    for (const [element, mark] of marks) {
      if (next.get(element) !== mark[0]) unmark(element, mark)
    }
    // Blur before hiding any branch. A blur handler can focus a different
    // background control, even one earlier in the walk.
    let focused = modal === inside ? focusedOf(inside) : null
    if (focused !== null && blocks(focused)) {
      ;(focused as HTMLElement).blur()
      focused = focusedOf(inside)
    }
    for (const [element, name] of next) {
      if (marks.has(element)) continue
      const before = element.getAttribute(name)
      if (modal === undefined) {
        if (element.hasAttribute("inert") || before !== null && before !== "false") continue
      } else if (name === "inert") {
        if (before !== null) continue
      } else {
        if (before === "true") continue
        // Chromium rejects aria-hidden while focus remains in the subtree.
        // Wait for the popup to take focus instead of chasing redirects.
        if (focused !== null && element.contains(focused)) {
          inside.addEventListener("focusin", mark, { capture: true, once: true, signal: controller.signal })
          continue
        }
      }
      element.setAttribute(name, name === "inert" ? "" : "true")
      marks.set(element, [name, before])
    }
    if (visibility !== undefined) {
      for (const [element, name] of next) {
        visibility.observe(element, { attributeFilter: [name] })
      }
    }
  }
  // Only a change beside a kept path, a marked element moving, or a change
  // to live regions or frames can change the marks.
  const sync = (records: ReadonlyArray<MutationRecord>) => {
    if (
      records.some(({ addedNodes, target, type }) => {
        if (type === "attributes") return (target as Element).matches(exposed) !== stops.has(target)
        return keep.has(target) && !stops.has(target) ||
          Array.from(addedNodes).some((node) =>
            isElement(node) &&
            (marks.has(node) || node.matches(selector) ||
              node.querySelector(selector) !== null)
          )
      })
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
    if (modal === undefined) return false
    // Keep walking past the first kept ancestor: an enclosing live region
    // may allow focus throughout its subtree.
    let at: Node | null = null
    for (
      let node: Node | null = target, child = target;
      node !== null;
      child = node, node = flatParent(node)
    ) {
      if (node === modal || stops.has(node)) return false
      if (keep.has(node)) at ??= child
    }
    // Focus on `body` is no focus at all.
    return at !== body && isElement(at)
  }
  const blocksNow = (target: Node) => {
    sync(observer.takeRecords())
    return blocks(target)
  }
  // Makes a blocked element `inert`, for content the pointer or focus enters
  // whose inner events the capture listeners can't see, as with a frame in a
  // closed shadow root, leaving the rest of the page free of inherited inert.
  const isolate = (target: Element | null) => {
    // `blocksNow` can re-mark, so check `keep` and `marks` after it.
    if (
      !isHTMLElement(target) || !blocksNow(target) || keep.has(target) || conceded.has(target) ||
      marks.get(target)?.[0] === "inert"
    ) return
    hosts.add(target)
    mark()
  }
  mark()
  if (modal !== undefined) {
    // A frame can cross the popup boundary without changing its DOM parent.
    for (const shadow of shadows) {
      shadow.addEventListener("slotchange", mark, { signal: controller.signal })
    }
    listenTrees(modal, "pointerover", (event) => {
      if (event.isTrusted) isolate(event.target as Element | null)
    }, { capture: true, signal: controller.signal })
    // The viewport blocker stops presses below the modal. Popovers shown
    // later rise above it, so block their presses here.
    const prevent = (event: Event) => {
      if (!event.isTrusted || !blocksNow(event.target as Node)) return
      event.preventDefault()
      event.stopPropagation()
    }
    for (
      const type of [
        "pointerdown",
        "pointerup",
        "mousedown",
        "mouseup",
        "click",
        "auxclick",
        "dblclick",
        "contextmenu",
        "touchstart",
        "touchend"
      ] as const
    ) {
      listenTrees(modal, type, prevent, { capture: true, passive: false, signal: controller.signal })
    }
  }
  return {
    undo: () => {
      controller.abort()
      observer.disconnect()
      stopWatching()
      marks.forEach((mark, element) => unmark(element, mark))
    },
    blocks: blocksNow,
    isolate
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

// Makes `target` inert if it is focused behind the top modal `inside`.
export const isolate = (inside: Element, target: Element | null): void => {
  const stack = stackOf(inside.ownerDocument)
  if (stack.marked[1]?.inside === inside) stack.marking?.isolate(target)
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
