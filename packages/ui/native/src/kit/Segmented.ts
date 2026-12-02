/**
 * A segmented control on macOS and iOS: tabs that keep one segment selected,
 * or a row of `momentary` buttons. It fills its width and takes the
 * control's own height.
 *
 * **Example** (Tabs whose selection lives in the Model)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { Segmented } from "@effect/ui-native/kit"
 * import { Schema } from "effect"
 * import { UiSchema } from "effect/ui"
 *
 * const Message = UiSchema.TaggedEnum({ Picked: { index: Schema.Number } })
 *
 * const Filter = Native.component({
 *   name: "Filter",
 *   model: Schema.Struct({ tab: Schema.Number }),
 *   message: Message
 * }).make({
 *   init: () => ({ tab: 0 }),
 *   update: { Picked: ($, { index }) => $.evolve({ tab: () => index }) },
 *   view: (h, model) =>
 *     Segmented(h, {
 *       props: { segments: ["All", "Open", "Done"], selected: model.tab },
 *       onChange: ({ index }) => Message.Picked({ index })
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
import type { NativeNode } from "../NativeHost.ts"

/**
 * One segment: a label, or an SF Symbol whose `label` becomes its tooltip
 * and accessibility label.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Segment = string | {
  readonly label: string
  readonly symbol?: string | undefined
}

/**
 * The size of a native control: `"regular"` by default. iOS ignores it on
 * a `Segmented`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type ControlSize = "small" | "regular" | "large"

/**
 * Props for `Segmented`.
 *
 * **Details**
 *
 * - `segments`: the segments, in order.
 * - `selected`: the selected segment's index. A change the app does not
 *   take snaps back.
 * - `momentary`: makes the segments buttons that send `onActivate` and
 *   keep no selection.
 * - `tint`: on macOS 26, the colour of the glass behind the control, unset
 *   by default; on iOS, the control's background.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface SegmentedProps {
  readonly segments: ReadonlyArray<Segment>
  readonly selected?: number | undefined
  readonly momentary?: boolean | undefined
  readonly tint?: Native.Color | undefined
  readonly size?: ControlSize | undefined
  readonly disabled?: boolean | undefined
}

/**
 * The events of a `Segmented`: `change` when the user selects a tab, and
 * `activate` when they click a `momentary` segment.
 *
 * @stability experimental
 * @category events
 * @since 4.2.0
 */
export interface SegmentedEvents {
  readonly change: { readonly index: number }
  readonly activate: { readonly index: number }
  readonly layout: Native.LayoutPayload
}

/**
 * The element builder returned by `Segmented`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SegmentedElement<Msg, R = never> = Native.Element<
  Msg,
  R,
  SegmentedEvents,
  "segmented"
>

const changed = /* @__PURE__ */ new WeakMap<NativeNode, number>()

const segmentedBase = Native.defineView(
  () => new Native.Element<any, never, SegmentedEvents, "segmented">("segmented"),
  {
    viewName: appleView("EffectUISegmented"),
    props: {
      // `value` is the host's controlled prop, re-applied after each event.
      value(n, value, host) {
        if (host.os === "android") return
        host.set(n, "selected", value)
        // Fabric sees no change when a change is rejected, so send a command.
        const index = changed.get(n)
        if (index !== undefined && index !== value) host.command(n, "setValue", [value])
        changed.delete(n)
      },
      segments: apple("segments"),
      momentary: apple("momentary"),
      tint: apple("tintColor"),
      size: apple("size"),
      disabled: apple("disabled")
    },
    events: {
      topHostedEvent(n, event: { name: string; payload: { index: number } }, host) {
        if (event.name === "change") changed.set(n, event.payload.index)
        hostedEvents.topHostedEvent!(n, event, host)
      }
    }
  }
)

/**
 * A segmented control: `NSSegmentedControl` on macOS, on capsule glass on
 * macOS 26, and `UISegmentedControl` on iOS.
 *
 * **Details**
 *
 * Android has no segmented control, so there the element is an empty view.
 * Build a row of `Pressable`s for Android instead.
 *
 * On window glass, a `tint` of `"rgba(0, 0, 0, 0.6)"` keeps the control
 * readable.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const Segmented = <Msg>(
  _h: Native.H<Msg>,
  options: {
    readonly props: SegmentedProps
    /** The message a tab change sends, with the index the user picked. */
    readonly onChange?:
      | ((event: { readonly index: number }) => NoInfer<Msg> | undefined)
      | undefined
    /** The message a click on a `momentary` segment sends. */
    readonly onActivate?:
      | ((event: { readonly index: number }) => NoInfer<Msg> | undefined)
      | undefined
  }
): SegmentedElement<Msg> => {
  const { onActivate, onChange, props } = options
  const elementProps = {
    segments: props.segments,
    value: props.selected,
    momentary: props.momentary,
    tint: props.tint,
    size: props.size,
    disabled: props.disabled
  }
  const handlers: Record<string, View.Handler<Msg, any>> = {}
  if (onChange !== undefined) handlers.change = onChange
  if (onActivate !== undefined) handlers.activate = onActivate
  return View.withFields(segmentedBase, { elementProps, handlers })
}
