import { Effect } from "effect"

const wait = (millis: number) => new Promise<void>((resolve) => setTimeout(resolve, millis))

/**
 * Extra turns let frame callbacks and their follow-up tasks run when load
 * delays them past the initial timer.
 */
export const tick = Effect.promise(async () => {
  await wait(60)
  let changed = false
  const observer = new MutationObserver(() => (changed = true))
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true
  })
  for (let turns = 0, still = 0; still < 5 && turns < 200; turns++) {
    const focused = document.activeElement
    changed = false
    await wait(0)
    still = changed || document.activeElement !== focused ? 0 : still + 1
  }
  observer.disconnect()
})

/** An element in the document to mount in, removed as the scope closes. */
export const container = Effect.acquireRelease(
  Effect.sync(() => document.body.appendChild(document.createElement("div"))),
  (element) => Effect.sync(() => element.remove())
)

export const byId = (id: string, doc = document) => doc.getElementById(id)!

/**
 * Emulate browser shadow-root event retargeting, which happy-dom omits.
 */
export const retarget = (event: Event, target: Node): void => {
  const root = target.getRootNode() as Partial<ShadowRoot>
  if (root.mode !== "open") return
  Object.defineProperty(event, "target", {
    get: () => (event.currentTarget as Partial<Node> | null)?.getRootNode?.() === root ? target : root.host
  })
}

/**
 * happy-dom shares DOM constructors across frames. Replace the parent
 * constructors so iframe nodes fail parent-realm instanceof checks, as in a browser.
 */
export const inIframe = Effect.gen(function*() {
  const iframe = document.createElement("iframe")
  iframe.srcdoc = "<!doctype html><html><body></body></html>"
  document.body.appendChild(iframe)
  const view = iframe.contentWindow!
  const saved = (["Node", "Element", "HTMLElement"] as const).map((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)!
    const Real = globalThis[name]
    Object.defineProperty(view, name, { value: Real, configurable: true })
    // Inherits the real prototype, so helpers that patch it still reach every node.
    Object.defineProperty(globalThis, name, {
      value: Object.create(Real, {
        [Symbol.hasInstance]: { value: () => false }
      }),
      configurable: true
    })
    return [name, descriptor] as const
  })
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const [name, descriptor] of saved) {
        Object.defineProperty(globalThis, name, descriptor)
      }
      iframe.remove()
    })
  )
  const doc = iframe.contentDocument!
  return doc.body.appendChild(doc.createElement("div"))
})

export const holdExits = Effect.acquireRelease(
  Effect.sync(() => {
    const original = Element.prototype.getAnimations
    let finish = () => {}
    const running = {
      effect: { getComputedTiming: () => ({ endTime: 200 }) },
      finished: new Promise<void>((resolve) => (finish = resolve))
    } as unknown as Animation
    Element.prototype.getAnimations = function(this: Element) {
      return this.hasAttribute("data-ending-style") ? [running] : []
    }
    return { original, finish: () => finish() }
  }),
  ({ original }) => Effect.sync(() => (Element.prototype.getAnimations = original))
)

/** Replaces `ResizeObserver`. `resize` calls every observer with an entry of `width`. */
export const resizeObservers = Effect.acquireRelease(
  Effect.sync(() => {
    const original = Object.getOwnPropertyDescriptor(window, "ResizeObserver")
    const callbacks: Array<(entries: ReadonlyArray<unknown>) => void> = []
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      value: class {
        constructor(callback: (entries: ReadonlyArray<unknown>) => void) {
          callbacks.push(callback)
        }
        observe() {}
        disconnect() {}
      }
    })
    const resize = (width = 0) => callbacks.forEach((callback) => callback([{ contentRect: { width } }]))
    return { original, resize }
  }),
  ({ original }) =>
    Effect.sync(() => {
      if (original === undefined) {
        delete (window as { ResizeObserver?: unknown }).ResizeObserver
      } else Object.defineProperty(window, "ResizeObserver", original)
    })
)

export const focusVisibility = Effect.acquireRelease(
  Effect.sync(() => {
    const proto = window.HTMLElement.prototype
    const focus = proto.focus
    const calls: Array<readonly [string, boolean | undefined]> = []
    proto.focus = function(this: HTMLElement, options?: FocusOptions) {
      calls.push([
        this.id,
        (options as { readonly focusVisible?: boolean } | undefined)
          ?.focusVisible
      ])
      focus.call(this, options)
    }
    return { calls, focus }
  }),
  ({ focus }) => Effect.sync(() => (window.HTMLElement.prototype.focus = focus))
)

/**
 * Lays elements out for pointer hit tests, which happy-dom can't compute.
 * `place` sets an element's box, and its offsets as if it had no offset
 * parent. `elementsFromPoint` returns every placed element containing the
 * point, later in the document first, as an unpositioned layout paints them.
 */
export const layout = Effect.acquireRelease(
  Effect.sync(() => {
    const placed = new Set<Element>()
    const contains = (element: Element, x: number, y: number) => {
      const { left, top, width, height } = element.getBoundingClientRect()
      return x >= left && x < left + width && y >= top && y < top + height
    }
    document.elementsFromPoint = (x, y) =>
      Array.from(placed).filter((element) => element.isConnected && contains(element, x, y)).sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1
      )
    return (
      element: Element,
      left: number,
      top: number,
      width: number,
      height: number
    ) => {
      const rect = { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height }
      element.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect
      Object.defineProperties(element, {
        offsetParent: { configurable: true, value: null },
        offsetLeft: { configurable: true, value: left },
        offsetTop: { configurable: true, value: top }
      })
      placed.add(element)
    }
  }),
  () =>
    Effect.sync(() => {
      delete (document as { elementsFromPoint?: unknown }).elementsFromPoint
    })
)

/** One pointer event of a drag, sent to `target` and bubbling. */
export const pointer = (
  target: Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  x: number,
  y: number,
  pointerType = "touch"
) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      isPrimary: true,
      pointerId: 1,
      pointerType,
      button: type === "pointermove" ? -1 : 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y
    })
  )

/** A primary-button `pointerdown`, which is what an outside press listens for. */
export const press = (target: Element, pointerType = "mouse") =>
  target.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      composed: true,
      isPrimary: true,
      pointerType,
      button: 0
    })
  )

/** A cancelable `keydown` of `key`, returned so a test can check it was handled. */
export const key = (target: Element, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

/** A `click` alone: from the keyboard by default, with `detail` 0. */
export const activate = (target: Element, pointerType = "") =>
  target.dispatchEvent(
    new PointerEvent("click", {
      bubbles: true,
      cancelable: true,
      detail: pointerType === "" ? 0 : 1,
      pointerType
    })
  )

/** Moves the mouse as a browser does: the pointer event, then the mouse event. */
export const mouse = (
  target: Element,
  type: "mouseover" | "mouseenter" | "mouseleave" | "mousemove",
  clientX = 0,
  clientY = 0
) => {
  const init = { clientX, clientY, bubbles: type === "mouseover" || type === "mousemove" }
  target.dispatchEvent(
    new PointerEvent(type.replace("mouse", "pointer"), {
      ...init,
      pointerType: "mouse"
    })
  )
  target.dispatchEvent(new MouseEvent(type, init))
}

export const click = (target: Element, pointerType = "mouse") => {
  press(target, pointerType)
  target.dispatchEvent(
    new PointerEvent("click", {
      bubbles: true,
      composed: true,
      detail: 1,
      pointerType
    })
  )
}

/** happy-dom's `:disabled` misses a control in a disabled fieldset. */
export const fieldsetDisabled = Effect.acquireRelease(
  Effect.sync(() => {
    const proto = window.Element.prototype as any
    const matches = proto.matches
    proto.matches = function(this: Element, selector: string) {
      return matches.call(this, selector) || (selector === ":disabled" &&
        matches.call(this, "button,input,select,textarea") &&
        this.closest("fieldset[disabled]") !== null)
    }
    return () => {
      proto.matches = matches
    }
  }),
  (restore) => Effect.sync(restore)
)

/** happy-dom focuses any element, such as a `<div>` with no `tabindex`. */
export const focusability = Effect.acquireRelease(
  Effect.sync(() => {
    const proto = window.HTMLElement.prototype
    const focus = proto.focus
    proto.focus = function(this: HTMLElement, options) {
      if (this.tabIndex >= 0 || this.hasAttribute("tabindex")) {
        focus.call(this, options)
      }
    }
    return () => {
      proto.focus = focus
    }
  }),
  (restore) => Effect.sync(restore)
)

/** happy-dom reads an empty `contenteditable` as `inherit`, not `true`. */
export const emptyEditable = Effect.acquireRelease(
  Effect.sync(() => {
    const proto = window.HTMLElement.prototype
    const descriptor = Object.getOwnPropertyDescriptor(
      proto,
      "contentEditable"
    )!
    Object.defineProperty(proto, "contentEditable", {
      ...descriptor,
      get(this: HTMLElement) {
        return this.getAttribute("contenteditable") === ""
          ? "true"
          : descriptor.get!.call(this)
      }
    })
    return () => {
      Object.defineProperty(proto, "contentEditable", descriptor)
    }
  }),
  (restore) => Effect.sync(restore)
)

/**
 * happy-dom has no popover API. Showing one sends `beforetoggle`, and focuses
 * an `autofocus` element in it, as a browser does before the dialog's own
 * mount starts.
 */
export const popovers = Effect.acquireRelease(
  Effect.sync(() => {
    const showing = new Set<Element>()
    const proto = window.HTMLElement.prototype as any
    const elementProto = window.Element.prototype as any
    const matches = elementProto.matches
    proto.showPopover = function(this: HTMLElement) {
      this.dispatchEvent(
        Object.assign(new Event("beforetoggle"), { newState: "open" })
      )
      showing.add(this)
      this.querySelector<HTMLElement>("[autofocus]")?.focus()
    }
    proto.hidePopover = function(this: HTMLElement) {
      showing.delete(this)
    }
    elementProto.matches = function(this: Element, selector: string) {
      return selector === ":popover-open"
        ? showing.has(this)
        : matches.call(this, selector)
    }
    return () => {
      delete proto.showPopover
      delete proto.hidePopover
      elementProto.matches = matches
    }
  }),
  (restore) => Effect.sync(restore)
).pipe(Effect.andThen(fieldsetDisabled))

// happy-dom's CSS.supports passes anything, which reads as WebKit.
export const notWebKit = Effect.acquireRelease(
  Effect.sync(() => {
    const css = Object.getOwnPropertyDescriptor(window, "CSS")!
    Object.defineProperty(window, "CSS", {
      configurable: true,
      value: { supports: () => false }
    })
    return css
  }),
  (css) => Effect.sync(() => Object.defineProperty(window, "CSS", css))
)

class FakeVisualViewport extends EventTarget {
  width = 1024
  height = 800
  offsetLeft = 0
  offsetTop = 0
  scale = 1
  move(
    changes: Partial<
      Pick<FakeVisualViewport, "width" | "height" | "offsetTop" | "scale">
    >,
    type: "resize" | "scroll" = "resize"
  ) {
    Object.assign(this, changes)
    this.dispatchEvent(new Event(type))
  }
}

// happy-dom drops `100svh`, so the hidden element that measures it is stubbed.
export const isViewportProbe = (element: Element) =>
  element.parentElement === document.body &&
  (element as HTMLElement).style.visibility === "hidden" &&
  (element as HTMLElement).style.position === "fixed"

export const visualViewport = Effect.acquireRelease(
  Effect.sync(() => {
    const html = window.HTMLElement.prototype
    const offsetHeight = Object.getOwnPropertyDescriptor(html, "offsetHeight")!
    const visual = new FakeVisualViewport()
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: visual
    })
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 800
    })
    Object.defineProperty(html, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return isViewportProbe(this) ? 800 : offsetHeight.get!.call(this)
      }
    })
    return { visual, offsetHeight }
  }),
  ({ offsetHeight }) =>
    Effect.sync(() => {
      Object.defineProperty(
        window.HTMLElement.prototype,
        "offsetHeight",
        offsetHeight
      )
      delete (window as { visualViewport?: unknown }).visualViewport
      delete (window as { innerHeight?: unknown }).innerHeight
    })
)

/**
 * Simulates a running CSS transition on `element`, which happy-dom can't
 * interpolate. Before `transition` is frozen to `none`, the element renders
 * displaced by `(x, y)` from its resting box; once frozen, it moves to the
 * resting box plus the inline CSS custom properties that drive its swipe.
 */
export const transitioning = (
  element: HTMLElement,
  options: {
    readonly x?: number
    readonly y?: number
    readonly movementX?: string
    readonly movementY?: string
    readonly offsetY?: string
    readonly property?: "transform" | "translate"
  }
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const view = element.ownerDocument.defaultView!
      const originalRect = element.getBoundingClientRect
      const originalAnimations = element.getAnimations
      const originalStyle = view.getComputedStyle
      const movementX = options.movementX ?? "--drawer-swipe-movement-x"
      const movementY = options.movementY ?? "--drawer-swipe-movement-y"
      const offsetY = options.offsetY
      const property = options.property ?? "transform"
      const restLeft = 400
      const restTop = 400
      const px = (value: string) => Number.parseFloat(value) || 0
      let running = true
      const position = () => {
        const frozen = element.style.getPropertyValue("transition") === "none" ||
          element.style.getPropertyValue("transition-duration") === "0s"
        if (frozen) running = false
        const baseY = offsetY === undefined ? 0 : px(element.style.getPropertyValue(offsetY))
        return running
          ? { x: options.x ?? 0, y: baseY + (options.y ?? 0) }
          : {
            x: px(element.style.getPropertyValue(movementX)),
            y: baseY + px(element.style.getPropertyValue(movementY))
          }
      }
      element.getBoundingClientRect = () => {
        const { x, y } = position()
        const left = restLeft + x
        const top = restTop + y
        const width = element.offsetWidth
        const height = element.offsetHeight
        const rect = {
          left,
          top,
          width,
          height,
          x: left,
          y: top,
          right: left + width,
          bottom: top + height
        }
        return { ...rect, toJSON: () => rect } as DOMRect
      }
      element.getAnimations = () => {
        position()
        return running
          ? [{
            playState: "running",
            cancel: () => {
              running = false
            },
            effect: { getComputedTiming: () => ({ endTime: 3000 }) },
            finished: new Promise(() => {})
          } as unknown as Animation]
          : []
      }
      view.getComputedStyle = (target, pseudo) => {
        const computed = originalStyle.call(view, target, pseudo)
        if (target !== element) return computed
        const { x, y } = position()
        const transform = property === "transform" ? `matrix(1, 0, 0, 1, ${x}, ${y})` : "none"
        const translate = property === "translate" ? `${x}px ${y}px` : "none"
        const duration = running ? "3s" : "0s"
        const prop = running ? property : "none"
        const override = (name: string): string | undefined =>
          name === "transform"
            ? transform
            : name === "translate"
            ? translate
            : name === "transition-duration" || name === "transitionDuration"
            ? duration
            : name === "transition-property" || name === "transitionProperty"
            ? prop
            : undefined
        return new Proxy(computed, {
          get: (inner, key) => {
            if (typeof key === "string") {
              const value = override(key)
              if (value !== undefined) return value
              if (key === "getPropertyValue") {
                return (name: string) => override(name) ?? inner.getPropertyValue(name)
              }
            }
            const value = Reflect.get(inner, key, inner)
            return typeof value === "function" ? value.bind(inner) : value
          }
        })
      }
      return () => {
        element.getBoundingClientRect = originalRect
        element.getAnimations = originalAnimations
        view.getComputedStyle = originalStyle
      }
    }),
    (restore) => Effect.sync(restore)
  )
