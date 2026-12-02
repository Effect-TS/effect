/**
 * A determinate progress indicator from 0 to 1, as a bar or a circle.
 *
 * **Example** (A circle for a task list's completion)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { Progress } from "@effect/ui-native/kit"
 * import { Schema } from "effect"
 *
 * const Done = Native.component({
 *   name: "Done",
 *   model: Schema.Struct({ done: Schema.Number, total: Schema.Number })
 * }).make({
 *   init: () => ({ done: 3, total: 4 }),
 *   view: (h, model) =>
 *     Progress(h, {
 *       props: { value: model.done / model.total, shape: "circle" }
 *     })
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as View from "effect/ui/View"
import { apple } from "../internal/hosted.ts"
import * as Native from "../Native.ts"

/**
 * Props for `Progress`.
 *
 * **Details**
 *
 * - `value`: the fraction done, from 0 to 1.
 * - `shape`: `"bar"` (default) fills its width with the platform's bar.
 *   `"circle"` is a ring around a pie that fills clockwise from 12 o'clock,
 *   16 points across on macOS and 20 on iOS. Android draws a bar for both.
 * - `tint`: the fill colour, the accent colour by default. A macOS bar
 *   ignores it: `NSProgressIndicator` always draws in the accent colour.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface ProgressProps {
  readonly value: number
  readonly shape?: "bar" | "circle" | undefined
  readonly tint?: Native.Color | undefined
}

/**
 * The events of a `Progress`.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface ProgressEvents {
  readonly layout: Native.LayoutPayload
}

/**
 * The element builder returned by `Progress`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type ProgressElement<Msg, R = never> = Native.Element<
  Msg,
  R,
  ProgressEvents,
  "progress"
>

// `AndroidProgressBar` throws unless `styleAttr` is set.
const androidDefaults = { styleAttr: "Horizontal", indeterminate: false }

const progressBase = Native.defineView(
  () => new Native.Element<any, never, ProgressEvents, "progress">("progress"),
  {
    viewName: (_, host) => host.os === "android" ? "AndroidProgressBar" : "EffectUIProgress",
    defaults: (host) => host.os === "android" ? androidDefaults : {},
    props: {
      progress(n, value, host) {
        host.set(n, host.os === "android" ? "progress" : "value", value)
      },
      shape: apple("shape"),
      tint(n, value, host) {
        host.set(n, host.os === "android" ? "color" : "tintColor", value)
      }
    }
  }
)

/**
 * A determinate progress indicator: `NSProgressIndicator` and
 * `UIProgressView` for a bar, a drawn ring and pie for a circle, and
 * `AndroidProgressBar` on Android. Taps and clicks reach the element.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const Progress = <Msg>(
  _h: Native.H<Msg>,
  options: { readonly props: ProgressProps }
): ProgressElement<Msg> => {
  const { props } = options
  return View.withFields(progressBase, {
    elementProps: {
      progress: Math.min(Math.max(props.value, 0), 1),
      shape: props.shape,
      tint: props.tint
    }
  })
}
