/**
 * How `MasonHost` shows `<dialog>`. A `DialogPresenter` receives each dialog
 * the app opens or closes; `MasonHost.dialogExtension` takes one, and
 * `MakeHostOptions.dialogPresenter` sets the one the default extensions use.
 *
 * Dialogs keep their place in the host's logical tree, so reconciliation is
 * unchanged; the presenter moves the native view.
 *
 * @stability experimental
 * @since 4.2.0
 */
import type { View as NSView } from "@nativescript/core"
import * as internalDialog from "./internal/dialog.ts"
import * as internalTopLayer from "./internal/topLayer.ts"
import type { SafeAreaInsets } from "./MasonHost.ts"

/**
 * How a `<dialog>` is shown: `"modal"` from `showModal()`, `true` from
 * `show()` or the `open` attribute, `"popover"` from `popoverOpen` (the
 * component draws its own backdrop and handles outside presses), or `false`
 * when closed.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type DialogMode = "modal" | "popover" | boolean

/**
 * Shows and hides `<dialog>` elements for a host.
 *
 * **Details**
 *
 * The host calls `sync` at commit for each dialog whose mode changed.
 * `onCancel` reports a dismissal the user asked for, such as a backdrop tap or
 * the Android back button; the app decides whether to close. `onClose`
 * reports a dialog the platform already closed, such as a swiped-away sheet.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface DialogPresenter {
  readonly sync: (
    dialog: NSView,
    desired: DialogMode,
    callbacks: {
      readonly onCancel: () => void
      readonly onClose: () => void
    }
  ) => void
  /** The dialog left the tree. */
  readonly dispose: (dialog: NSView) => void
  /** The host was disposed. */
  readonly disposeAll: () => void
}

/**
 * Options accepted by {@link makeTopLayerPresenter}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TopLayerOptions {
  /** The window's safe-area insets in DIPs; dialog content is kept inside them. */
  readonly safeAreaInsets?: (() => SafeAreaInsets) | undefined
  /** Called when the layer starts or stops showing a dialog. */
  readonly onActiveChange?: ((active: boolean) => void) | undefined
}

/**
 * Options accepted by {@link makeWindowPresenter}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface WindowPresenterOptions {
  /**
   * Presents sheets, and every dialog when no window is available. Defaults
   * to {@link makeModalPresenter}.
   */
  readonly fallback?: DialogPresenter | undefined
}

/**
 * Presents each dialog in a NativeScript modal over the topmost page: a
 * fullscreen modal whose dimmed backdrop cancels on tap (transparent for a
 * popover), or a native sheet for `<dialog data-presentation="sheet">`.
 *
 * **Details**
 *
 * A sheet is a `UISheetPresentationController` on iOS and a bottom-docked
 * dialog window on Android. It reads `data-detents` (`"medium"`, `"large"` or
 * both, comma separated; both by default), `data-grabber="false"`,
 * `data-corner-radius` (24 by default), `data-undimmed-medium="true"` and
 * `data-dismissable="false"`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeModalPresenter: () => DialogPresenter = internalDialog.makeModalPresenter

/**
 * Presents dialogs inside `layer`, a MasonKit root stacked above the app, so
 * dialog content keeps MasonKit hit-testing and the page's CSS. The layer is
 * collapsed while no dialog is open. A modal dialog gets a dimmed backdrop
 * that cancels on tap; sheets go to `fallback`, which defaults to
 * {@link makeModalPresenter}.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeTopLayerPresenter: (
  layer: NSView,
  fallback?: DialogPresenter | undefined,
  options?: TopLayerOptions | undefined
) => DialogPresenter = internalDialog.makeTopLayerPresenter

/**
 * Presents dialogs in a top layer attached to the app window the first time
 * one opens, for roots `MasonHost.run` does not build: `mount`, `mountEffect`,
 * `layer`, and `run` with `createRoot`. Sheets go to the fallback, as does
 * every dialog when there is no window.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const makeWindowPresenter = (options?: WindowPresenterOptions | undefined): DialogPresenter =>
  internalTopLayer.makeWindowPresenter(options?.fallback === undefined ? undefined : { fallback: options.fallback })
