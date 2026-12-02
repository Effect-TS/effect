/**
 * An SF Symbol on macOS and iOS, such as `"tray.full"` or `"plus"`. Android
 * has no SF Symbols, so it shows the `fallback` instead.
 *
 * **Example** (A symbol with an Android fallback)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { SFSymbol } from "@effect/ui-native/kit"
 *
 * const Inbox = Native.component({ name: "Inbox" }).make({
 *   view: (h) =>
 *     SFSymbol(h, {
 *       props: { name: "tray.full", size: 17, weight: "medium", label: "Inbox" },
 *       fallback: h.text.children("Inbox")
 *     })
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
 * The weight of an SF Symbol's strokes, `"regular"` by default.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SymbolWeight =
  | "ultraLight"
  | "thin"
  | "light"
  | "regular"
  | "medium"
  | "semibold"
  | "bold"
  | "heavy"
  | "black"

/**
 * Props for `SFSymbol`.
 *
 * **Details**
 *
 * - `name`: the symbol's name, as in the SF Symbols app.
 * - `size`: the point size of the symbol's font, the system font size by
 *   default. The view sizes itself to the symbol.
 * - `weight`: see {@link SymbolWeight}.
 * - `tint`: the symbol's colour, the label colour by default.
 * - `label`: what assistive technology reads. Without it the symbol is
 *   decorative.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface SFSymbolProps {
  readonly name: string
  readonly size?: number | undefined
  readonly weight?: SymbolWeight | undefined
  readonly tint?: Native.Color | undefined
  readonly label?: string | undefined
}

/**
 * The element builder returned by `SFSymbol`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SFSymbolElement<Msg, R = never> = Native.ViewElement<
  Msg,
  R,
  Native.ViewEvents,
  "sfSymbol"
>

const symbolBase = Native.defineView(
  () => new Native.ViewElement<any, never, Native.ViewEvents, "sfSymbol">("sfSymbol"),
  {
    viewName: appleView("EffectUISymbol"),
    props: {
      name: apple("name"),
      size: apple("size"),
      weight: apple("weight"),
      tint: apple("tintColor"),
      label: apple("accessibilityLabel")
    }
  }
)

/**
 * An SF Symbol (`NSImage` and `UIImage` `systemName`) at its own size.
 * Taps and clicks reach the element, as on a `Pressable` around it.
 *
 * **Details**
 *
 * On Android the element is a plain view around `fallback`. macOS and iOS
 * keep `fallback` mounted but hidden.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const SFSymbol = <Msg, R = never>(
  _h: Native.H<Msg>,
  options: {
    readonly props: SFSymbolProps
    /** What Android shows instead, such as an image or a text glyph. */
    readonly fallback?: Native.NoTextInput<Msg, R> | undefined
  }
): SFSymbolElement<Msg, R> => {
  const { fallback, props } = options
  const element = View.withFields(symbolBase as SFSymbolElement<Msg>, {
    elementProps: {
      name: props.name,
      size: props.size,
      weight: props.weight,
      tint: props.tint,
      label: props.label
    }
  })
  return fallback === undefined ? element : element.children(fallback)
}
