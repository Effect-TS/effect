/**
 * A region that moves a macOS window, as its title bar does. Put it behind a
 * custom toolbar in a window with a hidden or transparent title bar.
 *
 * **Example** (A toolbar the user drags the window by)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { WindowDragArea } from "@effect/ui-native/kit"
 *
 * const Toolbar = Native.component({ name: "Toolbar" }).make({
 *   view: (h) =>
 *     WindowDragArea(h)
 *       .style({ height: 52, flexDirection: "row", alignItems: "center" })
 *       .children(h.text.children("Tasks"))
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Native from "../Native.ts"

/**
 * The element builder returned by `WindowDragArea`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type WindowDragAreaElement<Msg, R = never> = Native.ViewElement<
  Msg,
  R,
  Native.ViewEvents,
  "windowDragArea"
>

const dragArea = Native.defineView(
  () => new Native.ViewElement<any, never, Native.ViewEvents, "windowDragArea">("windowDragArea"),
  {
    viewName: (_, host) => host.os === "macos" ? "EffectUIWindowDrag" : "RCTView"
  }
)

/**
 * A view that moves its macOS window when pressed where none of its children
 * are. A double click follows the title bar setting in System Settings:
 * zoom, minimise, or nothing. The Fill setting falls back to zoom. The
 * view accepts the click that activates the window.
 *
 * **Details**
 *
 * On iOS and Android it is a plain view.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const WindowDragArea = <Msg>(_h: Native.H<Msg>): WindowDragAreaElement<Msg> => dragArea
