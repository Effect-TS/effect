/**
 * The `NativeScript.Host` service `NativeScriptHost` provides: the view
 * operations `NativeScriptCommand` runs.
 */
import type { View as NSView } from "@nativescript/core"
import type * as Context from "effect/Context"
import type * as NativeScript from "../NativeScript.ts"

/**
 * Builds the `NativeScript.Host` service over NativeScript views.
 *
 * @internal
 */
export const makeHostService = (): Context.Service.Shape<typeof NativeScript.Host> => ({
  focus(node) {
    try {
      ;(node as NSView & { focus?: () => boolean }).focus?.()
    } catch {
      // Views that can't take focus throw on some platforms.
    }
  },
  blur(node) {
    try {
      ;(node as NSView & { dismissSoftInput?: () => void }).dismissSoftInput?.()
    } catch {
      // Views without a soft input throw on some platforms.
    }
  },
  measure(node) {
    const location = node.getLocationInWindow?.()
    const size = node.getActualSize?.()
    return {
      x: location?.x ?? 0,
      y: location?.y ?? 0,
      width: size?.width ?? 0,
      height: size?.height ?? 0
    }
  },
  scrollTo(node, x, y, animated) {
    try {
      const scroller = node as NSView & {
        scrollToVerticalOffset?: (value: number, animated: boolean) => void
        scrollToHorizontalOffset?: (value: number, animated: boolean) => void
      }
      scroller.scrollToHorizontalOffset?.(x, animated ?? false)
      scroller.scrollToVerticalOffset?.(y, animated ?? false)
    } catch {
      // Ignore on non-scroll views.
    }
  },
  animate(node, options) {
    const definition: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) definition[key] = value
    }
    try {
      return Promise.resolve(node.animate(definition))
    } catch {
      return Promise.resolve()
    }
  }
})
