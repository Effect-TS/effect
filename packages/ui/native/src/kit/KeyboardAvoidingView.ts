/**
 * A view that moves out of the software keyboard's way.
 *
 * **Details**
 *
 * `KeyboardAvoidingView` is a headless component: it follows the keyboard
 * with `Keyboard.onChange`, measures the view the consumer gives its `root`
 * part, and adjusts that view by how far it reaches below the keyboard's top.
 *
 * Anatomy:
 *
 * | Part | Element |
 * | :-- | :-- |
 * | `root` | `view`, the view that avoids the keyboard |
 *
 * The parts also carry `inset`: how far the view reaches below the
 * keyboard, in points, and 0 while it's hidden.
 *
 * Behaviors:
 *
 * - `"padding"` (the default): adds `inset` to the view's bottom padding,
 *   or replaces a percentage.
 * - `"height"`: makes the view `inset` shorter than it laid out.
 * - `"position"`: moves the view up by `inset`, and no closer to the top of
 *   the surface than `topLimit`.
 *
 * The inset is measured from the view's bottom edge as it would be
 * without the adjustment, so it holds however the parent places the view
 * as it grows or shrinks.
 *
 * The view is measured on the surface, so it needs no offset for the views
 * above it. Set `offset` to the distance from the top of the screen to the
 * top of the surface when the surface doesn't start there, such as in a
 * native screen with a header.
 *
 * On Android and iOS `"position"` follows the keyboard as it slides, moved
 * by the native `EffectUIKeyboardView` view. That needs a build with
 * `@effect/ui-native`'s native code, such as a development build. The other
 * behaviors and Expo Go adjust the view in one step.
 *
 * On iOS the view stays in place while a scroll view with
 * `keyboardDismissMode` `"interactive"` drags the keyboard, and follows it
 * once it's let go.
 *
 * **Example** (A form that stays above the keyboard)
 *
 * ```ts
 * import { Native } from "@effect/ui-native"
 * import { KeyboardAvoidingView } from "@effect/ui-native/kit"
 * import { Schema } from "effect"
 *
 * const SignIn = Native.component({
 *   name: "SignIn",
 *   model: Schema.Struct({}),
 *   message: Schema.Never
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) =>
 *     KeyboardAvoidingView(h, {
 *       props: { behavior: "padding" },
 *       view: (avoiding) =>
 *         avoiding.root(h.view.style({ flex: 1, justifyContent: "flex-end" })).children(
 *           h.input.placeholder("Email")
 *         )
 *     })
 * })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import * as View from "effect/ui/View"
import * as Native from "../Native.ts"
import * as Keyboard from "./Keyboard.ts"

/**
 * How `KeyboardAvoidingView` adjusts its view: by its bottom padding, its
 * height, or its position.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type KeyboardAvoidingViewBehavior = "padding" | "height" | "position"

/**
 * The props of `KeyboardAvoidingView`.
 *
 * **Details**
 *
 * - `behavior`: how the view moves out of the keyboard's way, `"padding"`
 *   by default.
 * - `offset`: the distance from the top of the screen to the top of the
 *   surface, in points. 0 by default.
 * - `topLimit`: the closest `"position"` moves the top of the view to the top
 *   of the surface, in points. No limit by default.
 * - `enabled`: `false` leaves the view as it laid out. `true` by default.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export const KeyboardAvoidingViewProps = Schema.Struct({
  behavior: Schema.optional(Schema.Literals(["padding", "height", "position"])),
  offset: Schema.optional(Schema.Number),
  topLimit: Schema.optional(Schema.Number),
  enabled: Schema.optional(Schema.Boolean)
})

/**
 * The props a `KeyboardAvoidingView` accepts.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type KeyboardAvoidingViewProps = typeof KeyboardAvoidingViewProps.Type

const Model = Schema.Struct({
  // The keyboard's top edge on the screen, or null while it's hidden.
  keyboardTop: Schema.NullOr(Schema.Number),
  // The view's bottom edge and height on the surface, as it laid out
  // without the inset, or null before it's measured.
  bottom: Schema.NullOr(Schema.Number),
  height: Schema.Number,
  // The bottom edge on screen when last measured, less the movement under
  // a point not yet taken into `bottom`, and the inset then.
  seen: Schema.Struct({ bottom: Schema.Number, inset: Schema.Number }),
  // Whether the consumer's padding, or the margins that move the view, can't
  // be added to.
  replaces: Schema.Boolean
})

const Message = UiSchema.TaggedEnum({
  ChangedKeyboard: { top: Schema.NullOr(Schema.Number) },
  LaidOut: { replaces: Schema.Boolean },
  Measured: { y: Schema.Number, height: Schema.Number }
})

const Root = Native.ref("KeyboardAvoidingView")

const Measure = Command.make(
  "KeyboardAvoidingView.measure",
  { args: {} },
  () =>
    Effect.flatMap(
      Renderer.Refs.use((refs) => refs.lookup(Root)),
      (node) =>
        Native.Host.useSync((host) => {
          const rect = Option.isSome(node)
            ? host.measure(node.value)
            : undefined
          return rect === undefined
            ? Component.noop
            : Message.Measured({ y: rect.y, height: rect.height })
        })
    )
)

type Props = KeyboardAvoidingViewProps
type Model = typeof Model.Type

const insetOf = (props: Props, model: Model): number => {
  if (
    props.enabled === false || model.keyboardTop === null ||
    model.bottom === null
  ) return 0
  const inset = model.bottom + (props.offset ?? 0) - model.keyboardTop
  return Math.max(
    0,
    props.behavior === "position" && props.topLimit !== undefined
      ? Math.min(inset, model.bottom - model.height - props.topLimit)
      : inset
  )
}

// `EffectUIKeyboardView` on Android and iOS, which offsets itself from where
// Fabric lays it out to follow the keyboard as it slides. Fabric's layout still
// has the inset, so presses and measurements are right once it settles.
const following = Native.defineView(
  () => new Native.ViewElement("keyboardAvoidingView"),
  { viewName: "EffectUIKeyboardView" }
)

// The consumer's bottom padding, which the inset adds to. A percentage
// can't be added to, so it's replaced.
const paddingOf = (style: Native.LayoutStyle) => style.paddingBottom ?? style.paddingVertical ?? style.padding

// The consumer's top and bottom offsets and margins, as Yoga reads them.
const topOf = (style: Native.LayoutStyle) => style.top ?? style.insetBlockStart ?? style.insetBlock ?? style.inset
const bottomOf = (style: Native.LayoutStyle) => style.bottom ?? style.insetBlockEnd ?? style.insetBlock ?? style.inset
const marginTopOf = (style: Native.LayoutStyle) =>
  style.marginTop ?? style.marginBlockStart ?? style.marginBlock ?? style.marginVertical ?? style.margin
const marginBottomOf = (style: Native.LayoutStyle) =>
  style.marginBottom ?? style.marginBlockEnd ?? style.marginBlock ?? style.marginVertical ?? style.margin

// Whether `"position"` moves the view by its margins: Yoga ignores a static
// view's offsets, a percentage can't be added to, and an absolute view without
// offsets is where its parent aligns it.
const byMargins = (style: Native.LayoutStyle) =>
  style.position === "static" || typeof topOf(style) === "string" || typeof bottomOf(style) === "string" ||
  style.position === "absolute" && topOf(style) === undefined && bottomOf(style) === undefined

const replacesOf = (props: Props, style: Native.LayoutStyle): boolean =>
  props.behavior === "position"
    ? byMargins(style) && (typeof marginTopOf(style) === "string" || typeof marginBottomOf(style) === "string")
    : typeof paddingOf(style) === "string"

const add = (value: Native.LayoutStyle["top"], by: number) => (Number(value) || 0) + by

// Moves the view up by exactly `inset`, which `Measured` and the native view
// rely on. It never changes `position`: that can blur the focused `input`, which
// hides the keyboard. Margins that cancel out move the view without resizing it,
// and an "auto" margin in the flow already gives way to the other one.
const raised = (inset: number, style: Native.LayoutStyle): Native.LayoutStyle => {
  const absolute = style.position === "absolute"
  if (byMargins(style)) {
    const margin = (value: Native.LayoutStyle["margin"], by: number) =>
      value === "auto" && !absolute ? value : add(value, by)
    return {
      marginTop: margin(marginTopOf(style), -inset),
      marginBottom: margin(marginBottomOf(style), inset)
    }
  }
  const top = topOf(style)
  const bottom = bottomOf(style)
  // Yoga ignores `bottom` where `top` is set, except to size an absolute view.
  return {
    top: top === undefined ? undefined : add(top, -inset),
    bottom: bottom === undefined && absolute ? undefined : add(bottom, inset)
  }
}

const adjusted = (
  props: Props,
  model: Model,
  inset: number,
  style: Native.LayoutStyle
): Native.LayoutStyle => {
  switch (props.behavior ?? "padding") {
    case "padding":
      return { paddingBottom: add(paddingOf(style), inset) }
    case "height":
      return { height: Math.max(0, model.height - inset), flex: 0 }
    case "position":
      return raised(inset, style)
  }
}

/**
 * A view that avoids the keyboard. Call it with the consumer's `h`, the
 * `props`, and a `view` closure that applies `root` to the view.
 *
 * **Details**
 *
 * `root` measures the view after each change of its layout or of the
 * keyboard. While `inset` is above 0 it sets the adjusting style after the
 * consumer's: `paddingBottom` as the consumer's bottom padding plus
 * `inset`, or `height` and `flex`, which replace the consumer's. For
 * `"position"` it moves the consumer's `top` and `bottom` by `inset`, or the
 * vertical margins where those are percentages, an absolute view has neither
 * or the view is static. A percentage of padding or margin it would add to is
 * replaced. Otherwise the view keeps the consumer's style.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const KeyboardAvoidingView = Native.component({
  name: "KeyboardAvoidingView",
  props: KeyboardAvoidingViewProps,
  model: Model,
  message: Message,
  restore: false
}).make({
  init: () => ({
    keyboardTop: null,
    bottom: null,
    height: 0,
    seen: { bottom: 0, inset: 0 },
    replaces: false
  }),
  update: {
    ChangedKeyboard: ($, { top }) => $.set({ ...$.model, keyboardTop: top }).run(Measure.make()),
    LaidOut: ($, { replaces }) =>
      (replaces === $.model.replaces ? $ : $.set({ ...$.model, replaces })).run(
        Measure.make()
      ),
    // The measured frame already includes the committed inset. Exclude
    // movement caused by that inset so it does not feed back into the next
    // calculation. Parent layout determines how much the bottom edge moves.
    // Measure again after an inset change to distinguish that movement
    // from later layout changes.
    Measured: ($, { height, y }) => {
      const { model, props } = $
      const inset = insetOf(props, model)
      const edge = y + height
      const behavior = props.behavior ?? "padding"
      const reach = (behavior === "padding" ? 1 : -1) *
        (inset - model.seen.inset)
      const moved = edge - model.seen.bottom
      // `raised` moves the view by exactly the inset. Replacing a padding or
      // margin moves it by an amount not known here, so none of it counts as
      // the parent's unless the view ends up lower than the inset puts it.
      const own = behavior !== "height" && model.replaces && model.seen.inset === 0
        ? Math.min(moved, reach)
        : behavior === "position" && !model.replaces
        ? reach
        : Math.min(Math.max(moved, Math.min(0, reach)), Math.max(0, reach))
      const measured = model.bottom === null || inset === 0
        ? edge
        : model.bottom + moved - own
      // Less than a point is kept until it adds up to one, so rounding
      // doesn't move the inset back and forth.
      const bottom = model.bottom !== null && Math.abs(measured - model.bottom) < 1
        ? model.bottom
        : measured
      const seen = edge - (measured - bottom)
      const full = behavior === "height" ? height + inset : height
      if (
        bottom === model.bottom && full === model.height &&
        seen === model.seen.bottom && inset === model.seen.inset
      ) return $
      const next = {
        ...model,
        bottom,
        height: full,
        seen: { bottom: seen, inset }
      }
      const step = $.set(next)
      return insetOf(props, next) === inset ? step : step.run(Measure.make())
    }
  },
  subscriptions: ({ props }) => [
    props.enabled !== false &&
    Keyboard.onChange((keyboard) => Message.ChangedKeyboard({ top: keyboard?.screenY ?? null }))
  ],
  parts: (p, model) => {
    const { props } = p
    const inset = insetOf(props, model)
    const follows: boolean = props.behavior === "position" &&
      (globalThis as any).__nativeComponentRegistry__hasComponent?.("EffectUIKeyboardView")
    return {
      inset,
      root: p.part("view", (b) =>
        b.ref(Root).forward((view) => {
          const laidOut = view.on(
            "layout",
            Message.LaidOut({
              replaces: replacesOf(props, view.elementProps)
            })
          )
          const moved = inset > 0
            ? laidOut.style(adjusted(props, model, inset, view.elementProps))
            : laidOut
          if (!follows) return moved
          const native = moved.prop("collapsable", false)
          return {
            ...View.build(
              // Without `keyboardInset` the view stays where Fabric puts it.
              props.enabled === false ? native : native
                .prop("keyboardInset", inset)
                .prop("keyboardOffset", props.offset)
                .prop("keyboardTopLimit", props.topLimit),
              []
            ),
            tag: following.tag
          }
        }))
    }
  }
})
