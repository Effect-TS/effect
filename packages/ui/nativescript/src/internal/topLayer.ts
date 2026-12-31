/**
 * The browser's top layer for `MasonHost`: a MasonKit root stacked above the
 * app that `<dialog>` presents into, so dialog content keeps MasonKit
 * hit-testing and CSS scope instead of moving into a native modal.
 *
 * `MasonHost.run` stacks it above its `Frame`. Roots `MasonHost` does not own
 * (`mount`, `mountEffect`, `layer`, `run` with `createRoot`) get one attached
 * to the app window the first time a dialog opens.
 */
import { Application, GridLayout, IOSHelper, Utils, type View as NSView } from "@nativescript/core"
import { Scroll } from "@triniwiz/nativescript-masonkit"
import type { DialogPresenter } from "../MasonDialog.ts"
import type { SafeAreaInsets } from "../MasonHost.ts"
import { makeModalPresenter, makeTopLayerPresenter } from "./dialog.ts"
import {
  type AndroidActivityLike,
  androidRuntime,
  type AndroidViewLike,
  apple,
  isAndroid,
  isApple,
  type UIViewControllerLike,
  type UIViewLike,
  type UIWindowLike
} from "./platform.ts"

const NO_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 }
// UIViewAutoresizing.FlexibleWidth | FlexibleHeight
const IOS_FLEXIBLE_SIZE = 2 | 16

/**
 * The MasonKit root `<dialog>` presents into, covering its parent and
 * collapsed while empty.
 *
 * @internal
 */
export function createTopLayerView(): NSView {
  const topLayer = new Scroll() as unknown as NSView
  topLayer.className = "mason-top-layer"
  const style = topLayer.style as unknown as Record<string, unknown>
  style["width"] = "100%"
  style["height"] = "100%"
  // A scrolling root has an indefinite height on Android, where the dialog
  // wrapper's `height: 100%` would collapse to its padding.
  style["overflow"] = "hidden"
  topLayer.visibility = "collapse"
  const overflowing = topLayer as unknown as Record<string, unknown>
  overflowing["iosOverflowSafeArea"] = true
  overflowing["iosOverflowSafeAreaEnabled"] = true
  return topLayer
}

/**
 * `view`'s safe-area insets in DIPs.
 *
 * @internal
 */
export function safeAreaInsetsOf(view: NSView): SafeAreaInsets {
  const px = view.getSafeAreaInsets()
  const dip = (n: number) => Utils.layout.toDeviceIndependentPixels(n)
  return { top: dip(px.top), right: dip(px.right), bottom: dip(px.bottom), left: dip(px.left) }
}

/**
 * A top layer attached to a window, outside the app's view tree.
 *
 * @internal
 */
export interface WindowTopLayer {
  /** The MasonKit root dialogs are added to. */
  readonly layer: NSView
  /** The `UIWindow` or `Activity` it is attached to. */
  readonly owner: unknown
  readonly setActive: (active: boolean) => void
  readonly safeAreaInsets: () => SafeAreaInsets
  readonly detach: () => void
}

type RootableView = NSView & {
  _setupAsRootView(context: unknown): void
  callLoaded(): void
  callUnloaded(): void
  _tearDownUI(force?: boolean): void
  viewController: unknown
}

/**
 * A `GridLayout` holding the top layer, like the root `MasonHost.run` builds:
 * a MasonKit root without a parent view is laid out offset by half its size
 * (triniwiz/nativescript-mason#238).
 */
function syncHostClasses(host: RootableView, appearance?: string): void {
  const classes = ["ns-modal"]
  try {
    for (const c of Application.getRootView()?.cssClasses ?? []) {
      if (c.startsWith("ns-") && c !== "ns-root" && c !== "ns-dark" && c !== "ns-light") classes.push(c)
    }
  } catch {
    // No root view yet.
  }
  const theme = appearance ??
    (() => {
      try {
        return Application.systemAppearance?.()
      } catch {
        return undefined
      }
    })()
  if (theme === "dark" || theme === "light") classes.push(`ns-${theme}`)
  host.className = classes.join(" ")
}

function createHost(): { host: RootableView; layer: NSView; stopThemeSync: () => void } {
  const grid = new GridLayout()
  const layer = createTopLayerView()
  grid.addChild(layer)
  const host = grid as unknown as RootableView
  const anyHost = host as unknown as Record<string, unknown>
  anyHost["iosOverflowSafeArea"] = true
  anyHost["androidOverflowEdge"] = "ignore"
  // Classed like a modal root: `:root` compiles to `.ns-root, .ns-modal`, so
  // CSS variables resolve, and `.ns-ios` / `.ns-dark` selectors match as they
  // do under the app root.
  syncHostClasses(host)
  const onAppearance = (args?: { newValue?: string }) => {
    syncHostClasses(host, typeof args?.newValue === "string" ? args.newValue : undefined)
  }
  let subscribed = false
  try {
    Application.on(Application.systemAppearanceChangedEvent, onAppearance as never)
    subscribed = true
  } catch {
    // Not in a running app.
  }
  ;(host.style as unknown as Record<string, unknown>)["backgroundColor"] = "transparent"
  return {
    host,
    layer,
    stopThemeSync: () => {
      if (!subscribed) return
      subscribed = false
      try {
        Application.off(Application.systemAppearanceChangedEvent, onAppearance as never)
      } catch {
        // Ignore.
      }
    }
  }
}

function iosWindow(): UIWindowLike | undefined {
  if (!isApple()) return undefined
  const ui = apple()
  if (typeof ui.UIWindow === "undefined") return undefined
  const root = Application.getRootView() as unknown as
    | { nativeViewProtected?: UIViewLike; viewController?: UIViewControllerLike }
    | undefined
  const fromRoot = root?.nativeViewProtected?.window ?? root?.viewController?.view?.window
  if (fromRoot) return fromRoot
  const scenes = ui.UIApplication.sharedApplication.connectedScenes?.allObjects
  if (scenes) {
    let fallbackWindow: UIWindowLike | undefined
    for (let i = 0; i < scenes.count; i++) {
      const scene = scenes.objectAtIndex(i)
      const windows = scene.windows
      if (!windows) continue
      for (let j = 0; j < windows.count; j++) {
        const win = windows.objectAtIndex(j)
        if (win.isKeyWindow) return win
        fallbackWindow ??= win
      }
    }
    if (fallbackWindow) return fallbackWindow
  }
  return ui.UIApplication.sharedApplication.keyWindow ?? undefined
}

function attachIOS(): WindowTopLayer | undefined {
  const window = iosWindow()
  if (!window) return undefined
  const ui = apple()
  const { host, layer, stopThemeSync } = createHost()
  host._setupAsRootView({})
  // A layout controller re-measures the host whenever it requests layout, as
  // it does for root views and modals.
  const controller = IOSHelper.UILayoutViewController.initWithOwner(
    new WeakRef(host as NSView)
  ) as unknown as UIViewControllerLike
  const container = controller.view
  container.addSubview(host.nativeViewProtected as UIViewLike)
  host.viewController = controller
  container.backgroundColor = ui.UIColor.clearColor
  container.frame = window.bounds
  container.autoresizingMask = IOS_FLEXIBLE_SIZE
  // Hidden views take no touches; a visible container would swallow every tap.
  container.hidden = true
  window.addSubview(container)
  host.callLoaded()
  return {
    layer,
    owner: window,
    setActive(active) {
      container.hidden = !active
      if (active) container.setNeedsLayout()
    },
    safeAreaInsets() {
      const i = window.safeAreaInsets
      return { top: i.top, right: i.right, bottom: i.bottom, left: i.left }
    },
    detach() {
      stopThemeSync()
      container.removeFromSuperview()
      host.callUnloaded()
      host._tearDownUI(true)
    }
  }
}

function androidActivity(): AndroidActivityLike | undefined {
  if (!isAndroid()) return undefined
  const app = Application.android as unknown as
    | { foregroundActivity?: AndroidActivityLike; startActivity?: AndroidActivityLike }
    | undefined
  return app?.foregroundActivity ?? app?.startActivity
}

function androidInsets(host: NSView): SafeAreaInsets {
  const view = host.nativeViewProtected as AndroidViewLike | undefined
  const insets = view?.getRootWindowInsets()
  if (!view || !insets) return NO_INSETS
  const { android } = androidRuntime()
  const px = android.os.Build.VERSION.SDK_INT >= 30
    ? (() => {
      const types = android.view.WindowInsets.Type
      return insets.getInsets(types.systemBars() | types.displayCutout())
    })()
    : {
      left: insets.getSystemWindowInsetLeft(),
      top: insets.getSystemWindowInsetTop(),
      right: insets.getSystemWindowInsetRight(),
      bottom: insets.getSystemWindowInsetBottom()
    }
  // The window insets are measured from the window edges; the host may start inside them.
  const root = view.getRootView()
  const loc = host.getLocationInWindow() ?? { x: 0, y: 0 }
  const dip = (n: number) => Utils.layout.toDeviceIndependentPixels(n)
  // Before its first layout the host has no size; it will fill the window.
  const width = view.getWidth() || root.getWidth()
  const height = view.getHeight() || root.getHeight()
  const right = dip(root.getWidth()) - loc.x - dip(width)
  const bottom = dip(root.getHeight()) - loc.y - dip(height)
  return {
    top: Math.max(0, dip(px.top) - loc.y),
    left: Math.max(0, dip(px.left) - loc.x),
    right: Math.max(0, dip(px.right) - right),
    bottom: Math.max(0, dip(px.bottom) - bottom)
  }
}

function attachAndroid(): WindowTopLayer | undefined {
  const activity = androidActivity()
  if (!activity) return undefined
  const { android } = androidRuntime()
  const content = activity.findViewById(android.R.id.content)
  if (!content) return undefined
  const { host, layer, stopThemeSync } = createHost()
  host._setupAsRootView(activity)
  const params = new android.widget.FrameLayout.LayoutParams(
    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
    android.view.ViewGroup.LayoutParams.MATCH_PARENT
  )
  const hostView = host.nativeViewProtected as AndroidViewLike
  content.addView(hostView, params)
  host.callLoaded()
  return {
    layer,
    owner: activity,
    // The host takes no touches while the layer inside it is collapsed.
    setActive: () => {},
    safeAreaInsets: () => androidInsets(host),
    detach() {
      stopThemeSync()
      content.removeView(hostView)
      host.callUnloaded()
      host._tearDownUI(true)
    }
  }
}

/** The window the next dialog shows in: the key `UIWindow` or the foreground `Activity`. */
function currentWindowOwner(): unknown {
  return iosWindow() ?? androidActivity()
}

/**
 * Attaches a top layer to the current window; `undefined` where there is none.
 *
 * @internal
 */
export function attachWindowTopLayer(): WindowTopLayer | undefined {
  return isApple() ? attachIOS() : isAndroid() ? attachAndroid() : undefined
}

/** @internal */
export interface WindowPresenterOptions {
  /** Presents sheets, and every dialog when no top layer can be attached. */
  readonly fallback?: DialogPresenter | undefined
  readonly attach?: (() => WindowTopLayer | undefined) | undefined
  readonly windowOwner?: (() => unknown) | undefined
  readonly warn?: ((message: string) => void) | undefined
}

let warnedNoWindow = false

/** @internal */
export function makeWindowPresenter(options?: WindowPresenterOptions | undefined): DialogPresenter {
  const fallback = options?.fallback ?? makeModalPresenter()
  const attach = options?.attach ?? attachWindowTopLayer
  const windowOwner = options?.windowOwner ?? currentWindowOwner
  // oxlint-disable-next-line no-console
  const warn = options?.warn ?? ((message: string) => console.warn(message))

  let current: { readonly top: WindowTopLayer; readonly presenter: DialogPresenter } | undefined
  const routed = new Map<NSView, DialogPresenter>()

  const release = (): void => {
    if (!current) return
    const { top } = current
    current = undefined
    try {
      top.detach()
    } catch {
      // Window already gone.
    }
  }

  const topLayerPresenter = (): DialogPresenter | undefined => {
    if (current) {
      const inUse = [...routed.values()].includes(current.presenter)
      if (inUse || current.top.owner === windowOwner()) return current.presenter
      release()
    }
    let top: WindowTopLayer | undefined
    try {
      top = attach()
    } catch {
      top = undefined
    }
    if (!top) {
      if (!warnedNoWindow && (isApple() || isAndroid())) {
        warnedNoWindow = true
        warn(
          "[@effect/ui-nativescript] MasonHost found no app window to attach the <dialog> top layer to, so dialogs " +
            "use a native modal, which iOS lays out offset. Mount after the app window exists, or pass " +
            "host.dialogPresenter."
        )
      }
      return undefined
    }
    const presenter = makeTopLayerPresenter(top.layer, fallback, {
      safeAreaInsets: top.safeAreaInsets,
      onActiveChange: top.setActive
    })
    current = { top, presenter }
    return presenter
  }

  return {
    sync(dialog, desired, callbacks) {
      const wrapCallbacks = (cbs: Parameters<DialogPresenter["sync"]>[2]) => ({
        onCancel: cbs.onCancel,
        onClose: () => {
          routed.delete(dialog)
          cbs.onClose()
        }
      })
      const owner = routed.get(dialog)
      if (owner) {
        if (desired === false) routed.delete(dialog)
        owner.sync(dialog, desired, wrapCallbacks(callbacks))
        return
      }
      if (desired === false) return
      const isSheet = (dialog as unknown as Record<string, unknown>)["data-presentation"] === "sheet"
      const target = (isSheet ? undefined : topLayerPresenter()) ?? fallback
      routed.set(dialog, target)
      target.sync(dialog, desired, wrapCallbacks(callbacks))
    },

    dispose(dialog) {
      const owner = routed.get(dialog)
      routed.delete(dialog)
      owner?.dispose(dialog)
    },

    disposeAll() {
      routed.clear()
      current?.presenter.disposeAll()
      fallback.disposeAll()
      release()
    }
  }
}
