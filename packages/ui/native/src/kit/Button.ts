/**
 * A native button on macOS and iOS with an SF Symbol, a label, or both, on a
 * glass bezel or none. It sizes itself to its content.
 *
 * **Example** (An icon button that adds a task)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { Button, Pressable } from "@effect/ui-native/kit"
 * import { UiSchema } from "effect/ui"
 *
 * const Message = UiSchema.TaggedEnum({ Added: {} })
 *
 * const Add = Native.component({ name: "Add", message: Message }).make({
 *   view: (h) =>
 *     Button(h, {
 *       props: { symbol: "plus", accessibilityLabel: "New task" },
 *       onActivate: Message.Added(),
 *       fallback: Pressable(h, { onPress: Message.Added() }).children(
 *         h.text.children("+")
 *       )
 *     })
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as View from "effect/ui/View"
import { apple, appleView, hostedEvents } from "../internal/hosted.ts"
import * as Native from "../Native.ts"
import type { ControlSize } from "./Segmented.ts"

/**
 * Props for `Button`.
 *
 * **Details**
 *
 * - `symbol`: an SF Symbol name, such as `"plus"`.
 * - `label`: the button's title, next to the symbol. A symbol-only button
 *   is round.
 * - `bezel`: `"glass"` (default) draws Liquid Glass on macOS and iOS 26,
 *   and the system bezel before. `"plain"` draws only the content, in the
 *   secondary label colour.
 * - `tint`: the bezel's colour, or the content's with `"plain"`. Unset by
 *   default.
 * - `size`: the control size; see {@link ControlSize}.
 * - `accessibilityLabel`: what assistive technology reads, and the macOS
 *   tooltip of a symbol-only button. Defaults to `label`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ButtonProps {
  readonly symbol?: string | undefined
  readonly label?: string | undefined
  readonly bezel?: "glass" | "plain" | undefined
  readonly tint?: Native.Color | undefined
  readonly size?: ControlSize | undefined
  readonly disabled?: boolean | undefined
  readonly accessibilityLabel?: string | undefined
}

/**
 * The events of a `Button`: `activate` when the user clicks or taps it.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface ButtonEvents {
  readonly activate: {}
  readonly layout: Native.LayoutPayload
}

/**
 * The element builder returned by `Button`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type ButtonElement<Msg, R = never> = Native.ViewElement<
  Msg,
  R,
  ButtonEvents,
  "button"
>

const buttonBase = Native.defineView(
  () => new Native.ViewElement<any, never, ButtonEvents, "button">("button"),
  {
    viewName: appleView("EffectUIButton"),
    events: hostedEvents,
    props: {
      symbol: apple("symbol"),
      label: apple("label"),
      bezel: apple("bezel"),
      tint: apple("tintColor"),
      size: apple("size"),
      disabled: apple("disabled")
    }
  }
)

/**
 * A native button: `NSButton` on macOS and `UIButton` on iOS. A click on
 * an inactive macOS window activates it at once, as `NSButton` does.
 *
 * **Details**
 *
 * Android has no SF Symbols, so there the element is a plain view around
 * `fallback`, which handles presses itself. macOS and iOS keep `fallback`
 * mounted but hidden.
 *
 * On window glass, a `tint` of `"rgba(115, 115, 115, 0.4)"` keeps the
 * bezel visible.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const Button = <Msg, R = never>(
  _h: Native.H<Msg>,
  options: {
    readonly props: ButtonProps
    /** The message a click or tap sends. */
    readonly onActivate?: View.Handler<NoInfer<Msg>, {}> | undefined
    /** What Android shows instead, such as a `Pressable`. */
    readonly fallback?: Native.NoTextInput<Msg, R> | undefined
  }
): ButtonElement<Msg, R> => {
  const { fallback, onActivate, props } = options
  const disabled = props.disabled === true
  const element = View.withFields(buttonBase as ButtonElement<Msg>, {
    elementProps: {
      symbol: props.symbol,
      label: props.label,
      bezel: props.bezel,
      tint: props.tint,
      size: props.size,
      disabled,
      accessibilityLabel: props.accessibilityLabel ?? props.label
    },
    ...(disabled || onActivate === undefined ? {} : { handlers: { activate: onActivate } })
  })
  return fallback === undefined ? element : element.children(fallback) as any
}
