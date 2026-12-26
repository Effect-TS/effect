/**
 * `<dialog>` presenters: in a NativeScript modal over the topmost page, or in
 * a MasonKit top layer stacked above the app.
 */
import { Application, Frame, type View as NSView } from "@nativescript/core"
import { Div } from "@triniwiz/nativescript-masonkit"
import type { DialogPresenter, TopLayerOptions } from "../MasonDialog.ts"
import type { SafeAreaInsets } from "../MasonHost.ts"
import {
  type AndroidDialogLike,
  androidRuntime,
  apple,
  isAndroid,
  isApple,
  type UIViewControllerLike
} from "./platform.ts"
import { applySheetPresentation, IOS_PAGE_SHEET, parseSheetOptionsFromAttributes } from "./sheet.ts"
import { restoreInlineProperties } from "./styles.ts"

const IOS_OVER_FULL_SCREEN = 5

const NO_INSETS: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 }

const SCRIM = "rgba(0, 0, 0, 0.52)"

interface ActiveModal {
  readonly root: NSView
  readonly dialog: NSView
  closing: boolean
}

type ParentView = NSView & {
  addChild: (child: NSView) => void
  removeChild: (child: NSView) => void
}

const asParent = (view: NSView): ParentView => view as ParentView

function clearModalWindowBackground(root: NSView): void {
  if (isAndroid()) {
    const { android } = androidRuntime()
    const fragment = (root as unknown as { _dialogFragment?: { getDialog?: () => AndroidDialogLike | null } })
      ._dialogFragment
    const win = fragment?.getDialog?.()?.getWindow()
    if (win) {
      win.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT))
      win.clearFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    }
  }
  if (isApple()) {
    const controller = (root as unknown as { viewController?: UIViewControllerLike }).viewController
    if (controller) controller.view.backgroundColor = apple().UIColor.clearColor
  }
}

/**
 * `ns-dark` or `ns-light`, for roots outside the app root's class scope.
 *
 * @internal
 */
export function currentThemeClass(): string {
  try {
    if (Application.getRootView()?.cssClasses?.has("ns-dark")) return "ns-dark"
    return Application.systemAppearance?.() === "dark" ? "ns-dark" : "ns-light"
  } catch {
    return "ns-light"
  }
}

function findPresenter(openStack: ReadonlyArray<ActiveModal>): NSView | undefined {
  const top = openStack[openStack.length - 1]
  if (top) return top.root
  return Frame.topmost()?.currentPage ?? Application.getRootView() ?? undefined
}

const stopPropagation = (event: unknown): void => {
  const ev = event as Record<string, unknown> | undefined
  if (typeof ev?.["stopPropagation"] === "function") (ev["stopPropagation"] as () => void)()
}

/** @internal */
export function makeModalPresenter(): DialogPresenter {
  const active = new Map<NSView, ActiveModal>()
  const stack: Array<ActiveModal> = []
  const clickGuarded = new WeakSet<NSView>()

  const detachFromStack = (entry: ActiveModal): void => {
    const idx = stack.indexOf(entry)
    if (idx >= 0) stack.splice(idx, 1)
  }

  const closeModal = (dialog: NSView): void => {
    const entry = active.get(dialog)
    if (!entry || entry.closing) return
    entry.closing = true
    active.delete(dialog)
    detachFromStack(entry)
    try {
      entry.root.closeModal()
    } catch {
      // The platform already dismissed it.
    }
    try {
      asParent(entry.root).removeChild(dialog)
    } catch {
      // Already detached.
    }
  }

  return {
    sync(dialog, desired, { onCancel, onClose }) {
      const wantOpen = desired !== false
      if (wantOpen === active.has(dialog)) return

      if (!wantOpen) {
        closeModal(dialog)
        return
      }

      const presenter = findPresenter(stack)
      if (!presenter || typeof presenter.showModal !== "function") return

      const dialogAttrs = dialog as unknown as Record<string, string | undefined>
      const isSheet = dialogAttrs["data-presentation"] === "sheet"
      const isPopover = !isSheet && desired === "popover"
      const sheetOpts = isSheet ? parseSheetOptionsFromAttributes(dialogAttrs) : undefined

      const root = new Div() as unknown as NSView
      root.className = `${currentThemeClass()} ${isSheet ? "ns-effect-sheet-host" : "ns-effect-dialog-host"}`
      const rootStyle = root.style as unknown as Record<string, unknown>
      rootStyle["display"] = "flex"
      rootStyle["flexDirection"] = "column"
      rootStyle["width"] = "100%"
      rootStyle["height"] = "100%"
      if (isSheet) {
        rootStyle["alignItems"] = "stretch"
        rootStyle["justifyContent"] = "flex-start"
        rootStyle["padding"] = 16
        rootStyle["backgroundColor"] = "transparent"
      } else if (isPopover) {
        rootStyle["alignItems"] = "stretch"
        rootStyle["justifyContent"] = "flex-start"
        rootStyle["backgroundColor"] = "transparent"
      } else {
        rootStyle["alignItems"] = "center"
        rootStyle["justifyContent"] = "center"
        rootStyle["padding"] = 20
        rootStyle["backgroundColor"] = SCRIM
      }

      // Taps on the dialog itself must not reach the backdrop.
      if (!clickGuarded.has(dialog)) {
        clickGuarded.add(dialog)
        dialog.on("click", stopPropagation)
      }

      if (!isSheet) {
        // Android API 35+ edge-to-edge fullscreen DialogFragments dispatch unconsumed
        // window insets to every leaf view (~50dp padding on every Label) unless
        // the modal root explicitly consumes them.
        const consumeInsets = (args: unknown) => {
          const inset = (args as { inset?: Record<string, unknown> } | undefined)?.inset
          if (!inset) return
          inset["top"] = 0
          inset["bottom"] = 0
          inset["left"] = 0
          inset["right"] = 0
          inset["topConsumed"] = true
          inset["bottomConsumed"] = true
          inset["leftConsumed"] = true
          inset["rightConsumed"] = true
        }
        const anyRoot = root as unknown as Record<string, unknown>
        anyRoot["androidOverflowEdge"] = "dont-apply"
        anyRoot["androidOverflowInset"] = consumeInsets
        root.on("loaded", () => {
          let modalView = root as unknown as Record<string, unknown> | undefined
          while (modalView && !modalView["_dialogFragment"] && !modalView["_bottomSheetFragment"]) {
            modalView = modalView["parent"] as Record<string, unknown> | undefined
          }
          if (modalView) {
            modalView["androidOverflowEdge"] = "dont-apply"
            modalView["androidOverflowInset"] = consumeInsets
          }
        })
      }

      if (!isSheet && !isPopover) {
        root.on("click", () => onCancel())
      }

      root.on("activityBackPressed", (args) => {
        ;(args as unknown as { cancel?: boolean }).cancel = true
        onCancel()
      })

      asParent(root).addChild(dialog)

      const entry: ActiveModal = { root, dialog, closing: false }
      active.set(dialog, entry)
      stack.push(entry)

      const applyPresentation = () => {
        if (isSheet) applySheetPresentation(root, sheetOpts)
        else clearModalWindowBackground(root)
      }

      if (isSheet) root.on("loaded", applyPresentation)
      root.on("showingModally", applyPresentation)
      root.on("shownModally", applyPresentation)

      presenter.showModal(root, {
        context: null,
        closeCallback: () => {
          if (entry.closing) return
          entry.closing = true
          active.delete(dialog)
          detachFromStack(entry)
          try {
            asParent(root).removeChild(dialog)
          } catch {
            // Already detached.
          }
          onClose()
        },
        fullscreen: !isSheet,
        stretched: isSheet,
        animated: true,
        cancelable: isSheet ? sheetOpts?.dismissable !== false : false,
        ios: { presentationStyle: isSheet ? IOS_PAGE_SHEET : IOS_OVER_FULL_SCREEN }
      })
    },

    dispose(dialog) {
      closeModal(dialog)
    },

    disposeAll() {
      for (const dialog of active.keys()) closeModal(dialog)
    }
  }
}

/** @internal */
export function makeTopLayerPresenter(
  layer: NSView,
  fallback: DialogPresenter = makeModalPresenter(),
  options?: TopLayerOptions | undefined
): DialogPresenter {
  const insetsNow = (): SafeAreaInsets => {
    try {
      return options?.safeAreaInsets?.() ?? NO_INSETS
    } catch {
      return NO_INSETS
    }
  }
  interface Shown {
    readonly wrapper: NSView
    readonly onCancel: () => void
    readonly restoreStyle: (() => void) | undefined
  }
  const shown = new Map<NSView, Shown>()
  const sheets = new Set<NSView>()
  const clickGuarded = new WeakSet<NSView>()
  let backWired = false

  const onBackPressed = (args: unknown) => {
    const top = [...shown.values()].pop()
    if (!top) return
    ;(args as { cancel?: boolean }).cancel = true
    top.onCancel()
  }

  const updateLayer = (): void => {
    const any = shown.size > 0
    layer.visibility = any ? "visible" : "collapse"
    options?.onActiveChange?.(any)
    const android = (Application as unknown as {
      android?: {
        on?: (event: string, fn: (args: unknown) => void) => void
        off?: (event: string, fn: (args: unknown) => void) => void
      }
    }).android
    try {
      if (any && !backWired) {
        android?.on?.("activityBackPressed", onBackPressed)
        backWired = true
      } else if (!any && backWired) {
        android?.off?.("activityBackPressed", onBackPressed)
        backWired = false
      }
    } catch {
      // Not on Android.
    }
  }

  // `effect/ui/kit` resets a portalled `<dialog>` to a zero-size fixed box
  // whose fixed children cover the viewport; give it the safe viewport so
  // those children have a box to fill and receive taps.
  const fillIfCollapsed = (dialog: NSView, popover: boolean, insets: SafeAreaInsets): (() => void) | undefined => {
    const style = dialog.style as unknown as Record<string, unknown>
    const zero = (v: unknown) =>
      v === 0 || v === "0" || v === "0px" ||
      (typeof v === "object" && v !== null && (v as { value?: number }).value === 0)
    if (!popover && !zero(style["width"]) && !zero(style["height"])) return undefined
    const keys = ["position", "left", "top", "right", "bottom", "width", "height"] as const
    try {
      style["position"] = "absolute"
      style["left"] = insets.left
      style["top"] = insets.top
      style["right"] = insets.right
      style["bottom"] = insets.bottom
      style["width"] = "auto"
      style["height"] = "auto"
    } catch {
      return undefined
    }
    return () => restoreInlineProperties(dialog, keys)
  }

  const close = (dialog: NSView): void => {
    const entry = shown.get(dialog)
    if (!entry) return
    shown.delete(dialog)
    entry.restoreStyle?.()
    try {
      asParent(entry.wrapper).removeChild(dialog)
    } catch {
      // Already detached.
    }
    try {
      asParent(layer).removeChild(entry.wrapper)
    } catch {
      // Already detached.
    }
    updateLayer()
  }

  return {
    sync(dialog, desired, callbacks) {
      const dialogAttrs = dialog as unknown as Record<string, string | undefined>
      if (sheets.has(dialog) || (desired !== false && dialogAttrs["data-presentation"] === "sheet")) {
        if (desired === false) sheets.delete(dialog)
        else sheets.add(dialog)
        fallback.sync(dialog, desired, {
          onCancel: callbacks.onCancel,
          onClose: () => {
            sheets.delete(dialog)
            callbacks.onClose()
          }
        })
        return
      }
      if (desired === false) {
        close(dialog)
        return
      }
      if (shown.has(dialog)) return

      const modal = desired === "modal"
      const popover = desired === "popover"
      const wrapper = new Div() as unknown as NSView
      wrapper.className = `${currentThemeClass()} ns-effect-dialog-host` // Keep the backdrop edge-to-edge while preventing iOS safe-area expansion
       // from stretching small leaf views inside the dialog content.
      ;(wrapper as unknown as Record<string, unknown>)["iosOverflowSafeAreaEnabled"] = false
      const ws = wrapper.style as unknown as Record<string, unknown>
      ws["position"] = "absolute"
      ws["left"] = 0
      ws["top"] = 0
      ws["width"] = "100%"
      ws["height"] = "100%"
      ws["display"] = "flex"
      ws["flexDirection"] = "column"
      ws["alignItems"] = popover ? "stretch" : "center"
      ws["justifyContent"] = popover ? "flex-start" : "center"
      ws["backgroundColor"] = modal ? SCRIM : "transparent"
      const insets = insetsNow()
      if (!popover) {
        ws["paddingTop"] = 20 + insets.top
        ws["paddingRight"] = 20 + insets.right
        ws["paddingBottom"] = 20 + insets.bottom
        ws["paddingLeft"] = 20 + insets.left
      }

      if (!clickGuarded.has(dialog)) {
        clickGuarded.add(dialog)
        dialog.on("click", stopPropagation)
      }
      if (modal) {
        wrapper.on("click", () => callbacks.onCancel())
      }

      const restoreStyle = fillIfCollapsed(dialog, popover, insets)
      asParent(wrapper).addChild(dialog)
      asParent(layer).addChild(wrapper)
      shown.set(dialog, { wrapper, onCancel: callbacks.onCancel, restoreStyle })
      updateLayer()
    },

    dispose(dialog) {
      if (sheets.delete(dialog)) {
        fallback.dispose(dialog)
        return
      }
      close(dialog)
    },

    disposeAll() {
      for (const dialog of shown.keys()) close(dialog)
      sheets.clear()
      fallback.disposeAll()
    }
  }
}
