/**
 * A glass surface for toolbars and floating panels. Its children sit on
 * Liquid Glass on macOS and iOS 26, and on a blurred material before 26.
 *
 * **Example** (A glass toolbar)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { Glass } from "@effect/ui-native/kit"
 *
 * const Toolbar = Native.component({ name: "Toolbar" }).make({
 *   view: (h) =>
 *     Glass(h, { props: { cornerRadius: 18 } })
 *       .style({ flexDirection: "row", padding: 6, gap: 6 })
 *       .children(h.text.children("Inbox"))
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as View from "effect/ui/View"
import { apple, appleView } from "../internal/hosted.ts"
import * as Native from "../Native.ts"

/**
 * The material behind a `Glass` before macOS and iOS 26, which show Liquid
 * Glass instead. macOS takes the `NSVisualEffectView` materials, from
 * `"sidebar"` to `"underPageBackground"`, and iOS the blur thicknesses,
 * from `"ultraThin"` to `"chrome"`. Each falls back to its default for
 * the other's names: `"sidebar"` on macOS and `"regular"` on iOS.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type GlassMaterial =
  | "sidebar"
  | "titlebar"
  | "headerView"
  | "menu"
  | "popover"
  | "sheet"
  | "windowBackground"
  | "hudWindow"
  | "fullScreenUI"
  | "toolTip"
  | "contentBackground"
  | "underWindowBackground"
  | "underPageBackground"
  | "selection"
  | "ultraThin"
  | "thin"
  | "regular"
  | "thick"
  | "chrome"

/**
 * Props for `Glass`.
 *
 * **Details**
 *
 * - `cornerRadius`: the glass shape's corner radius in points. Android rounds
 *   and clips the view.
 * - `tint`: a colour the glass takes on, unset by default. On macOS and iOS
 *   26 only.
 * - `material`: the material before 26. See {@link GlassMaterial}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface GlassProps {
  readonly cornerRadius?: number | undefined
  readonly tint?: Native.Color | undefined
  readonly material?: GlassMaterial | undefined
}

/**
 * The element builder returned by `Glass`. Chain `.children(...)` for its
 * content.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type GlassElement<Msg, R = never> = Native.ViewElement<
  Msg,
  R,
  Native.ViewEvents,
  "glass"
>

const glassBase = Native.defineView(
  () => new Native.ViewElement<any, never, Native.ViewEvents, "glass">("glass"),
  {
    viewName: appleView("EffectUIGlass"),
    props: {
      cornerRadius(n, value, host) {
        if (host.os !== "android") host.set(n, "cornerRadius", value)
        else {
          host.set(n, "borderRadius", value)
          host.set(n, "overflow", value === undefined ? undefined : "hidden")
        }
      },
      tint: apple("tintColor"),
      material: apple("material")
    }
  }
)

/**
 * A view whose children sit on glass: `NSGlassEffectView` on macOS 26 and
 * `UIGlassEffect` on iOS 26, with `NSVisualEffectView` and a
 * `UIBlurEffect` before 26. On Android it is a plain view.
 *
 * **Details**
 *
 * Glass on window glass, as with `EffectUIWindow`'s `.glass` backdrop,
 * reads better with a tint. Leave `tint` unset elsewhere.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const Glass = <Msg>(
  _h: Native.H<Msg>,
  options?: { readonly props?: GlassProps | undefined }
): GlassElement<Msg> => {
  const props = options?.props
  return View.withFields(glassBase, {
    elementProps: {
      cornerRadius: props?.cornerRadius,
      tint: props?.tint,
      material: props?.material
    }
  })
}
