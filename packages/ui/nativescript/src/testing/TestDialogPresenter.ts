/**
 * A `DialogPresenter` that records the dialogs a host opens instead of
 * showing them, for running `MasonHost` in Node. Pass its `presenter` as
 * `MakeHostOptions.dialogPresenter`.
 *
 * @stability experimental
 * @since 4.2.0
 */
import type { DialogMode, DialogPresenter } from "../MasonDialog.ts"
import type { TestMasonView } from "./TestMasonView.ts"

/**
 * A dialog the host has open, with the callbacks a user dismissal or a
 * platform close would call.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface OpenDialog {
  readonly dialog: TestMasonView
  readonly mode: DialogMode
  readonly onCancel: () => void
  readonly onClose: () => void
}

/**
 * The recording presenter and the dialogs it has open, keyed by view.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TestDialogPresenter {
  readonly presenter: DialogPresenter
  readonly openDialogs: ReadonlyMap<TestMasonView, OpenDialog>
}

/**
 * Creates a recording presenter with no dialogs open.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = (): TestDialogPresenter => {
  const openDialogs = new Map<TestMasonView, OpenDialog>()
  const presenter: DialogPresenter = {
    sync(dialog, desired, callbacks) {
      const view = dialog as unknown as TestMasonView
      if (desired === false) {
        openDialogs.delete(view)
        return
      }
      openDialogs.set(view, { dialog: view, mode: desired, onCancel: callbacks.onCancel, onClose: callbacks.onClose })
    },
    dispose(dialog) {
      openDialogs.delete(dialog as unknown as TestMasonView)
    },
    disposeAll() {
      openDialogs.clear()
    }
  }
  return { presenter, openDialogs }
}
