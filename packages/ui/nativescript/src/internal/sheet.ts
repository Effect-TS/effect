/**
 * Native sheet presentation for `<dialog data-presentation="sheet">`: a
 * `UISheetPresentationController` on iOS and a bottom-docked dialog window on
 * Android, configured on the NativeScript modal that shows the dialog.
 */
import {
  type AndroidDialogLike,
  androidRuntime,
  apple,
  isAndroid,
  isApple,
  type UIViewControllerLike
} from "./platform.ts"

/** @internal */
export type SheetDetent = "medium" | "large"

/** @internal */
export interface SheetOptions {
  readonly detents?: ReadonlyArray<SheetDetent> | undefined
  readonly grabber?: boolean | undefined
  readonly cornerRadius?: number | undefined
  readonly undimmedMedium?: boolean | undefined
  readonly dismissable?: boolean | undefined
}

/** @internal */
export const IOS_PAGE_SHEET = 1

const DEFAULT_DETENTS: ReadonlyArray<SheetDetent> = ["medium", "large"]

/**
 * Configures a presented NativeScript modal as a `UISheetPresentationController`.
 * Returns `false` when the controller does not exist yet.
 *
 * @internal
 */
export function configureIOSSheetController(modalRoot: unknown, options?: SheetOptions | undefined): boolean {
  if (!isApple()) return false
  try {
    const ui = apple()
    const view = modalRoot as {
      viewController?: UIViewControllerLike
      page?: { ios?: UIViewControllerLike }
      backgroundColor?: unknown
    }
    const vc = view.viewController ?? view.page?.ios
    if (!vc) return false

    vc.modalPresentationStyle = IOS_PAGE_SHEET
    const sheet = vc.sheetPresentationController ?? vc.parentViewController?.sheetPresentationController
    if (!sheet) return false

    const nativeDetents = ui.NSMutableArray.array()
    for (const d of options?.detents?.length ? options.detents : DEFAULT_DETENTS) {
      nativeDetents.addObject(
        d === "medium"
          ? ui.UISheetPresentationControllerDetent.mediumDetent()
          : ui.UISheetPresentationControllerDetent.largeDetent()
      )
    }
    sheet.detents = nativeDetents
    sheet.prefersGrabberVisible = options?.grabber !== false
    sheet.prefersScrollingExpandsWhenScrolledToEdge = true
    sheet.preferredCornerRadius = options?.cornerRadius ?? 24

    if (options?.undimmedMedium) {
      sheet.largestUndimmedDetentIdentifier = ui.UISheetPresentationControllerDetentIdentifierMedium
    }
    if (options?.dismissable === false) {
      vc.modalInPresentation = true
    }

    // iOS 26 draws sheets in system glass, which an opaque background hides.
    const majorVersion = Number.parseInt(
      String(ui.UIDevice.currentDevice.systemVersion ?? "0").split(".")[0] ?? "0",
      10
    )
    if (majorVersion >= 26) {
      vc.view.backgroundColor = ui.UIColor.clearColor
      view.backgroundColor = "transparent"
    }
    return true
  } catch {
    return false
  }
}

/**
 * Docks a presented NativeScript modal's Android dialog window to the bottom
 * of the screen. Returns `false` when the window does not exist yet.
 *
 * @internal
 */
export function configureAndroidSheetWindow(modalRoot: unknown, options?: SheetOptions | undefined): boolean {
  if (!isAndroid()) return false
  try {
    const { android } = androidRuntime()
    const root = modalRoot as {
      horizontalAlignment?: string
      verticalAlignment?: string
      _dialogFragment?: { getDialog?: () => AndroidDialogLike | null }
    }
    const dialog = root._dialogFragment?.getDialog?.()
    const win = dialog?.getWindow()
    if (!dialog || !win) return false

    root.horizontalAlignment = "stretch"
    root.verticalAlignment = "bottom"

    win.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT))
    win.getDecorView()?.setPadding(0, 0, 0, 0)
    win.setGravity(android.view.Gravity.BOTTOM)
    win.setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.WRAP_CONTENT)
    win.setWindowAnimations(android.R.style.Animation_InputMethod)

    if (options?.dismissable === false) {
      dialog.setCancelable(false)
      dialog.setCanceledOnTouchOutside(false)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Applies sheet presentation from the modal's `loaded`, `showingModally` and
 * `shownModally` events. On Android, `showingModally` runs inside
 * `DialogFragment.onStart()`, before the first frame, so the sheet never
 * flashes centered.
 *
 * @internal
 */
export function applySheetPresentation(modalRoot: unknown, options?: SheetOptions | undefined): void {
  const configuredIOS = configureIOSSheetController(modalRoot, options)
  configureAndroidSheetWindow(modalRoot, options)
  if (isApple() && !configuredIOS) {
    setTimeout(() => {
      configureIOSSheetController(modalRoot, options)
    }, 0)
  }
}

/**
 * Reads sheet options from a `<dialog data-presentation="sheet">`'s
 * `data-detents`, `data-grabber`, `data-corner-radius`,
 * `data-undimmed-medium` and `data-dismissable` attributes.
 *
 * @internal
 */
export function parseSheetOptionsFromAttributes(attrs: Readonly<Record<string, string | undefined>>): SheetOptions {
  const rawDetents = attrs["data-detents"]
  const detents: Array<SheetDetent> = rawDetents
    ? rawDetents
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is SheetDetent => s === "medium" || s === "large")
    : [...DEFAULT_DETENTS]

  const cornerRadius = attrs["data-corner-radius"] ? Number.parseFloat(attrs["data-corner-radius"]) : undefined

  return {
    detents: detents.length > 0 ? detents : DEFAULT_DETENTS,
    grabber: attrs["data-grabber"] !== "false",
    cornerRadius: cornerRadius !== undefined && Number.isFinite(cornerRadius) ? cornerRadius : 24,
    undimmedMedium: attrs["data-undimmed-medium"] === "true",
    dismissable: attrs["data-dismissable"] !== "false"
  }
}
