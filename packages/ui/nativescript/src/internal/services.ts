/**
 * NativeScript implementations of `effect/ui/html` host services:
 * - `Html.Host` (`focus`, `blur`, `scrollIntoView`, `measure`, `select`, `requestSubmit`, `showPicker`)
 * - `HtmlSubscription.AnimationFrames`
 * - `HtmlSubscription.MediaQueries` (dark mode, viewport width/orientation)
 * - `HtmlSubscription.GlobalEvents` (app resume/suspend -> window focus/blur)
 */
import { Application, Screen, type View as NSView } from "@nativescript/core"
import type * as Context from "effect/Context"
import type * as Html from "effect/ui/html/Html"
import type * as HtmlSubscription from "effect/ui/html/HtmlSubscription"
import type { EventController } from "./events.ts"
import { installIntlPolyfill } from "./intl.ts"
import { evaluateMediaQuery, type MediaEnvironment } from "./media.ts"
import { androidRuntime, apple, isAndroid, isApple } from "./platform.ts"

/**
 * Ensures lightweight standard JS runtime helpers expected by `effect/ui`
 * exist on NativeScript's V8/JSC runtime.
 */
export function ensureRuntimeGlobals(): void {
  const g = globalThis as Record<string, unknown>
  if (typeof g["queueMicrotask"] !== "function") {
    g["queueMicrotask"] = (fn: () => void) => {
      Promise.resolve().then(fn)
    }
  }
  if (
    typeof g["performance"] !== "object" ||
    g["performance"] === null ||
    typeof (g["performance"] as { now?: unknown }).now !== "function"
  ) {
    const start = Date.now()
    g["performance"] = { now: () => Date.now() - start }
  }
  installIntlPolyfill()
}

/**
 * Builds the `Html.Host` service over NativeScript/MasonKit views so shared
 * `Html.component(...)` and `HtmlCommand.*` ref commands work natively.
 */
export function makeNativeHtmlHost(
  events: EventController
): Context.Service.Shape<typeof Html.Host> {
  return {
    focus(element) {
      const view = element as unknown as NSView & { focus?: () => boolean }
      try {
        view?.focus?.()
      } catch {
        // Ignore non-focusable views.
      }
    },

    blur(element) {
      const view = element as unknown as NSView & {
        dismissSoftInput?: () => void
        blur?: () => void
      }
      try {
        view?.dismissSoftInput?.()
        view?.blur?.()
      } catch {
        // Ignore views without blur.
      }
    },

    scrollIntoView(element, options) {
      const view = element as unknown as NSView & {
        scrollIntoView?: (opts?: unknown) => void
      }
      try {
        view?.scrollIntoView?.(options)
      } catch {
        // Ignore if not inside a scroll container.
      }
    },

    measure(element) {
      const view = element as unknown as NSView
      try {
        const loc = typeof view.getLocationInWindow === "function"
          ? view.getLocationInWindow()
          : { x: 0, y: 0 }
        const size = typeof view.getActualSize === "function"
          ? view.getActualSize()
          : { width: 0, height: 0 }
        const x = loc?.x ?? 0
        const y = loc?.y ?? 0
        const width = size?.width ?? 0
        const height = size?.height ?? 0
        return {
          x,
          y,
          width,
          height,
          top: y,
          left: x,
          right: x + width,
          bottom: y + height
        }
      } catch {
        return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }
      }
    },

    select(element) {
      const view = element as unknown as NSView & { focus?: () => boolean }
      try {
        view?.focus?.()
      } catch {
        // Ignore non-text views.
      }
    },

    requestSubmit(element) {
      return events.requestFormSubmit(element as unknown as NSView)
    },

    showPicker() {
      return false
    }
  }
}

/**
 * AnimationFrames service backed by a 60Hz native tick (falls back cleanly to
 * `setTimeout(16)` when running outside a display link).
 */
export function makeNativeAnimationFrames(): HtmlSubscription.AnimationFrames {
  const now = () =>
    typeof globalThis.performance?.now === "function"
      ? globalThis.performance.now()
      : Date.now()

  return {
    now,
    listen(listener) {
      let stopped = false

      if (isAndroid()) {
        try {
          const Choreographer = androidRuntime().android.view?.Choreographer
          if (Choreographer) {
            const choreographer = Choreographer.getInstance()
            const callback = new Choreographer.FrameCallback({
              doFrame(frameTimeNanos: number) {
                if (stopped) return
                listener(frameTimeNanos / 1_000_000)
                if (!stopped) choreographer.postFrameCallback(callback)
              }
            })
            choreographer.postFrameCallback(callback)
            return () => {
              stopped = true
              try {
                choreographer.removeFrameCallback(callback)
              } catch {
                // Ignore.
              }
            }
          }
        } catch {
          // Fall back below.
        }
      }

      const raf = (globalThis as {
        requestAnimationFrame?: (cb: (t: number) => void) => number
        cancelAnimationFrame?: (id: number) => void
      }).requestAnimationFrame
      const cancelRaf = (globalThis as { cancelAnimationFrame?: (id: number) => void }).cancelAnimationFrame
      if (typeof raf === "function") {
        let rafId: number | undefined
        const frame = (ts: number) => {
          if (stopped) return
          listener(typeof ts === "number" ? ts : now())
          if (!stopped) rafId = raf(frame)
        }
        rafId = raf(frame)
        return () => {
          stopped = true
          if (rafId !== undefined && typeof cancelRaf === "function") cancelRaf(rafId)
        }
      }

      let timer: ReturnType<typeof setTimeout> | undefined
      const tick = () => {
        if (stopped) return
        listener(now())
        if (!stopped) {
          timer = setTimeout(tick, 16)
        }
      }
      timer = setTimeout(tick, 16)
      return () => {
        stopped = true
        if (timer !== undefined) clearTimeout(timer)
      }
    }
  }
}

function currentMediaEnvironment(appearance?: string): MediaEnvironment {
  let width = 0
  let height = 0
  let colorScheme: "light" | "dark" = appearance === "dark" ? "dark" : "light"
  try {
    width = Screen.mainScreen?.widthDIPs ?? 0
    height = Screen.mainScreen?.heightDIPs ?? 0
  } catch {
    // No screen outside a running app.
  }
  if (appearance === undefined) {
    try {
      colorScheme = Application.systemAppearance?.() === "dark" ? "dark" : "light"
    } catch {
      // Not available before the app launches.
    }
  }
  return { width, height, colorScheme, reducedMotion: isReducedMotion() }
}

function isReducedMotion(): boolean {
  try {
    if (isApple()) {
      const reduceMotion = apple().UIAccessibilityIsReduceMotionEnabled
      if (typeof reduceMotion === "function") return reduceMotion()
    }
    if (isAndroid()) {
      const ctx = (Application as unknown as {
        android?: { context?: { getContentResolver?: () => unknown } }
      }).android?.context
      const resolver = ctx?.getContentResolver?.()
      const settingsGlobal = androidRuntime().android.provider?.Settings?.Global
      if (resolver && settingsGlobal?.getFloat) {
        const key = settingsGlobal.ANIMATOR_DURATION_SCALE ?? "animator_duration_scale"
        return settingsGlobal.getFloat(resolver, key, 1) === 0
      }
    }
  } catch {
    // Ignore.
  }
  return false
}

function evalMediaQuery(query: string, appearance?: string): boolean | undefined {
  return evaluateMediaQuery(query, currentMediaEnvironment(appearance))
}

/**
 * MediaQueries service backed by NativeScript's `Application.systemAppearance()`
 * and `Screen.mainScreen`. Supports Media Queries Level 4 range syntax and
 * `rem`/`em` lengths (1rem = 16px).
 */
export function makeNativeMediaQueries(): HtmlSubscription.MediaQueries {
  return {
    matches: evalMediaQuery,
    listen(query, listener) {
      let last = evalMediaQuery(query)
      let stopped = false
      let pendingTimer: ReturnType<typeof setTimeout> | undefined
      const recheck = (args?: { newValue?: string }) => {
        if (stopped) return
        // The changed event carries the new appearance before systemAppearance() reports it.
        const next = evalMediaQuery(query, typeof args?.newValue === "string" ? args.newValue : undefined)
        if (next !== undefined && next !== last) {
          last = next
          listener(next)
        }
      }
      const deferred = () => {
        recheck()
        if (pendingTimer !== undefined) clearTimeout(pendingTimer)
        pendingTimer = setTimeout(() => {
          pendingTimer = undefined
          recheck()
        }, 0)
      }
      const subscriptions: Array<[string, (args?: { newValue?: string }) => void]> = [
        [Application.systemAppearanceChangedEvent, recheck],
        [Application.orientationChangedEvent, deferred],
        [Application.resumeEvent, () => recheck()]
      ]
      try {
        for (const [event, handler] of subscriptions) {
          Application.on(event, handler as never)
        }
      } catch {
        return () => {}
      }
      return () => {
        stopped = true
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer)
          pendingTimer = undefined
        }
        for (const [event, handler] of subscriptions) {
          try {
            Application.off(event, handler as never)
          } catch {
            // Ignore.
          }
        }
      }
    }
  }
}

/**
 * GlobalEvents service bridging NativeScript app resume/suspend to window
 * `focus` / `blur` subscriptions.
 */
export function makeNativeGlobalEvents(): HtmlSubscription.GlobalEvents {
  return {
    listen(target, event, _options, listener) {
      if (target === "window" && event === "focus") {
        const handler = () => listener({ defaultPrevented: false }, () => {})
        try {
          Application.on(Application.resumeEvent, handler)
          return () => Application.off(Application.resumeEvent, handler)
        } catch {
          return () => {}
        }
      }
      if (target === "window" && event === "blur") {
        const handler = () => listener({ defaultPrevented: false }, () => {})
        try {
          Application.on(Application.suspendEvent, handler)
          return () => Application.off(Application.suspendEvent, handler)
        } catch {
          return () => {}
        }
      }
      return () => {}
    }
  }
}
