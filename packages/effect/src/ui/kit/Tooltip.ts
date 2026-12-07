/**
 * A popup that shows a short visual label for an element while it's hovered
 * or focused.
 *
 * `Tooltip` is headless: it owns the hover and focus timing, the data
 * attributes and the popup's place in the top layer, and the consumer draws
 * the markup. The consumer owns whether the tooltip is open, passes it as
 * `open`, and stores what the `RequestedOpen` and `RequestedClose` events
 * ask for.
 *
 * The tooltip asks to close when the pointer leaves, focus moves away, the
 * trigger is activated, Escape is pressed, or the mouse is pressed outside
 * the trigger and the positioner. The last two close it whatever keeps it
 * open: keyboard focus, `closeDelay`, or a consumer that opened it itself.
 *
 * A tooltip is a visual label for sighted mouse and keyboard users. Screen
 * readers don't get it by default, so the trigger still needs its own
 * accessible name, such as an `aria-label` that matches the tooltip's text.
 * A tooltip that adds to the label, such as a shortcut or why the trigger is
 * disabled, can be the trigger's accessible description with
 * `describesTrigger`. Touch users without a screen reader still never see
 * it, so keep essential information out of tooltips.
 *
 * **Anatomy**
 *
 * | Part         | Element                                        |
 * | :----------- | :--------------------------------------------- |
 * | `trigger`    | `<button>` or `<a href>` the tooltip describes, one or more |
 * | `positioner` | `<div>`, a manual popover placed by the tooltip  |
 * | `popup`      | `<div>` inside the positioner                  |
 * | `arrow`      | `<div>` inside the popup                       |
 *
 * Each part takes the consumer's builder and returns it with the part
 * applied, and the consumer adds the children:
 * `tooltip.positioner(h.div).children(tooltip.popup(h.div).children("Bold"))`.
 * A part's result is a builder, so it can also be another kit call's
 * `element`. That puts a tooltip on a ui-kit Button:
 * `Button(h, { element: tooltip.trigger(h.button) }).class("tool").children("B")`.
 *
 * The positioner is a manual popover, so it renders in the top layer and
 * needs no portal. While it shows, the tooltip measures the trigger and
 * writes the positioner's `left` and `top`, again when the page scrolls,
 * the window resizes, or the trigger or the positioner changes size or
 * moves. It needs no CSS anchor positioning. `sideOffset` is padding on the
 * positioner's side facing the trigger, so the gap is part of the positioner
 * and the pointer can cross it to the popup without leaving the tooltip.
 * The positioner's `position`, `inset` and `margin` come after the
 * consumer's own inline style. The browser gives a popover a border,
 * padding, a background and `overflow: auto`, so reset those on the
 * positioner and style the popup instead.
 *
 * With `topLayer: false`, the positioner renders in place as an ordinary
 * element, `hidden` while closed, and the tooltip is placed and clipped
 * inside its containing block, as `Positioning` describes.
 *
 * **CSS variables**
 *
 * Set on the positioner:
 *
 * - `--anchor-width`, `--anchor-height`: the trigger's size
 * - `--available-width`, `--available-height`: the space between the
 *   trigger and the edge of the collision boundary, for a `max-height`
 * - `--transform-origin`: the point on the trigger the popup grows from
 *
 * **Data attributes**
 *
 * Each present with an empty value or absent, except `data-side`,
 * `data-align` and `data-instant`, which hold a value:
 *
 * - `trigger`: `data-popup-open`, `data-trigger-disabled`
 * - `positioner`: `data-open` / `data-closed`, `data-moved`, `data-side`,
 *   `data-align`, `data-anchor-hidden`
 * - `popup`: `data-open` / `data-closed`, `data-moved`, `data-side`,
 *   `data-align`, `data-instant`
 * - `arrow`: `data-open` / `data-closed`, `data-moved`, `data-side`,
 *   `data-align`, `data-instant`, `data-uncentered`
 *
 * `data-instant` is `focus` when focus opened the tooltip, `dismiss` when
 * a click on the trigger or Escape closed it, and `delay` when a
 * `TooltipProvider` let it open without its hover delay or another tooltip
 * of the group replaced it, so a transition can be skipped.
 *
 * `data-moved` is present while the tooltip is open and has moved from one
 * trigger to another since it was shown, and absent when it opened fresh, so
 * a transition on the positioner's `left` and `top` can slide only on a move.
 *
 * `data-side` and `data-align` report where the popup is, which can differ
 * from the props after a flip. `data-anchor-hidden` is present while the
 * trigger is scrolled out of view, and `data-uncentered` while the arrow
 * can't point at the trigger's middle without leaving the popup.
 *
 * **Keyboard**
 *
 * Focusing the trigger with the keyboard opens the tooltip without a delay,
 * and moving focus away closes it. The trigger must match `:focus-visible`
 * when it receives focus to open the tooltip or keep it open after the
 * pointer leaves. Other focus events are ignored. Escape closes an open
 * tooltip wherever focus is, so a tooltip opened by hovering can be
 * dismissed without moving the pointer, and an enclosing dialog stays open
 * until the next Escape. Activating the trigger closes it:
 * a click, or the keys the element activates on (Enter or Space on a
 * button, Enter on a link). A link trigger needs an `href`: without one it
 * isn't focusable and isn't a link.
 *
 * **Placement and timing**
 *
 * When the popup doesn't fit, it flips to the opposite side and shifts along
 * the edge, keeping `collisionPadding` from the viewport. The tooltip
 * places the arrow too: it gets `position: absolute` and a `left` or `top`
 * that points it at the trigger, so give it only its size and the offset
 * across the edge in your CSS. To animate the popover, use
 * `@starting-style` and `transition-behavior: allow-discrete`. The
 * `Positioning` module does the placing, and a popup of your own can use it.
 *
 * On its own, a tooltip waits its own `delay` on every hover. Below a
 * `TooltipProvider`, once one tooltip of the group
 * has been open, hovering another opens it at once, until `timeout` after
 * the last one closed. One tooltip of the group shows at a time: when another is
 * shown, the previous one asks to close. Wrap the group, with nothing to add to each
 * tooltip: `TooltipProvider(h, { props: {}, view: () => h.div(Tooltip(h, ...), Tooltip(h, ...)) })`.
 *
 * **Several triggers**
 *
 * One tooltip can serve several triggers, such as the segments of a progress
 * bar. Give each trigger an `id` on the builder passed to `trigger`, and draw
 * the popup once. A trigger with an `id` reports it as the `triggerId` of
 * `RequestedOpen`. Store it and pass it back as the `triggerId` prop: the
 * popup is placed against that trigger, only it gets `data-popup-open`, and the
 * consumer draws the content for it. With no `triggerId`, the tooltip uses
 * the one it last asked to open for. A trigger without an `id` can't be told
 * apart, so a tooltip with several triggers needs an `id` on each.
 *
 * While the tooltip is open, hovering or focusing another trigger asks for
 * `RequestedOpen` at once, with no `delay`, and the popup is placed against
 * the new trigger with `data-moved` set. The pointer crossing from one trigger
 * to the next, through a gap shorter than `closeDelay`, keeps it open.
 * Leaving every trigger, or moving focus off the last one, closes it as for
 * one trigger. Moving focus from one trigger to the next doesn't ask to close.
 *
 * To slide the popup from trigger to trigger, transition the positioner's
 * `left` and `top` for `[data-moved]`. A tooltip that opens fresh has no
 * `data-moved`, so it appears where its trigger is instead of sliding from
 * the last place.
 *
 * With `describesTrigger`, only the trigger the tooltip is open for, or last
 * was, has the popup as its description, since the popup holds the text of
 * that trigger. Until a `triggerId` is chosen, every trigger has it, as with
 * one trigger. Each trigger still needs its own accessible name.
 *
 * The triggers are found in the tooltip's own tree: an element that has the
 * same `id` but isn't one of its triggers is never taken for one. A trigger
 * that is removed while the tooltip is open leaves it where it is; the
 * consumer closes it, or moves it to another trigger.
 *
 * On its way from the trigger to the popup, the pointer can cross the
 * triangle between where it left the trigger and the positioner's near edge
 * without starting the close, so a narrow trigger and a wide popup can be
 * crossed diagonally. A pointer that stops in that triangle keeps the
 * tooltip open until it moves out. With `disableHoverablePopup`, the
 * tooltip closes `closeDelay` after the pointer leaves the trigger.
 *
 * **Example** (A toolbar button with a tooltip whose open state lives in the consumer's Model)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "effect/ui"
 * import { Html, HtmlServer } from "effect/ui/html"
 * import { Tooltip } from "effect/ui/kit"
 * import { Effect, Schema } from "effect"
 *
 * const ToolbarMessage = UiSchema.TaggedEnum({ RequestedOpenBoldTip: {}, RequestedCloseBoldTip: {} })
 *
 * const Toolbar = Html.component({
 *   name: "Toolbar",
 *   model: Schema.Struct({ boldTip: Schema.Boolean }),
 *   message: ToolbarMessage
 * }).make({
 *   init: () => ({ boldTip: false }),
 *   update: {
 *     RequestedOpenBoldTip: ($) => $.evolve({ boldTip: true }),
 *     RequestedCloseBoldTip: ($) => $.evolve({ boldTip: false })
 *   },
 *   view: (h, model) =>
 *     Tooltip(h, {
 *       props: { open: model.boldTip, sideOffset: 8 },
 *       onEmit: {
 *         RequestedOpen: () => ToolbarMessage.RequestedOpenBoldTip(),
 *         RequestedClose: () => ToolbarMessage.RequestedCloseBoldTip()
 *       },
 *       view: (tooltip) =>
 *         h.div(
 *           tooltip.trigger(h.button.class("tool").attr("aria-label", "Bold")).children("B"),
 *           tooltip.positioner(h.div.class("tip-positioner")).children(
 *             tooltip.popup(h.div.class("tip")).children(tooltip.arrow(h.div.class("tip-arrow")), "Bold")
 *           )
 *         )
 *     })
 * })
 *
 * // The positioner is a manual popover.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Toolbar, {}))
 * if (!/<div class="tip-positioner"[^>]* popover="manual"/.test(html)) throw new Error("the positioner isn't a popover")
 * ```
 *
 * **Example** (Segments that share one tooltip, which slides from segment to segment)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "effect/ui"
 * import { Html, HtmlServer } from "effect/ui/html"
 * import { Tooltip } from "effect/ui/kit"
 * import { Effect, Schema } from "effect"
 *
 * const BarMessage = UiSchema.TaggedEnum({
 *   RequestedOpenStep: { step: Schema.NullOr(Schema.String) },
 *   RequestedCloseStep: {}
 * })
 *
 * const Bar = Html.component({
 *   name: "Bar",
 *   model: Schema.Struct({ open: Schema.Boolean, step: Schema.NullOr(Schema.String) }),
 *   message: BarMessage
 * }).make({
 *   init: () => ({ open: true, step: "intro" }),
 *   update: {
 *     RequestedOpenStep: (_, { step }) => ({ open: true, step }),
 *     RequestedCloseStep: ($) => ({ ...$.model, open: false })
 *   },
 *   view: (h, model) =>
 *     Tooltip(h, {
 *       props: { open: model.open, triggerId: model.step, sideOffset: 8, closeDelay: 100 },
 *       onEmit: (event) =>
 *         event._tag === "RequestedOpen"
 *           ? BarMessage.RequestedOpenStep({ step: event.triggerId ?? null })
 *           : BarMessage.RequestedCloseStep(),
 *       view: (tooltip) =>
 *         h.div(
 *           ...["intro", "details", "review"].map((step) =>
 *             tooltip.trigger(h.button.attr("id", step).attr("aria-label", step)).class("segment")
 *           ),
 *           // `.tip-positioner[data-moved] { transition: left 150ms, top 150ms }`
 *           tooltip.positioner(h.div.class("tip-positioner")).children(
 *             tooltip.popup(h.div.class("tip")).children(model.step ?? "")
 *           )
 *         )
 *     })
 * })
 *
 * // Only the segment the tooltip is open for is marked open.
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Bar, {}))
 * if (!/<button id="intro"[^>]* data-popup-open/.test(html)) throw new Error("the first segment isn't open")
 * if (/<button id="details"[^>]* data-popup-open/.test(html)) throw new Error("another segment is open")
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "../../Effect.ts"
import * as Queue from "../../Queue.ts"
import * as Schema from "../../Schema.ts"
import * as Stream from "../../Stream.ts"
import * as Command from "../Command.ts"
import type * as Component from "../Component.ts"
import * as Html from "../html/Html.ts"
import * as Mount from "../Mount.ts"
import * as UiSchema from "../UiSchema.ts"
import * as View from "../View.ts"
import { type Attributed, attrSelector, flag, idOf, idSelector, withStyle } from "./internal/attributes.ts"
import { elementOf, listenTrees } from "./internal/dom.ts"
import { watchHoverArea } from "./internal/hoverArea.ts"
import { onHover } from "./internal/interaction.ts"
import { joinEscape } from "./internal/layers.ts"
import { sleep } from "./internal/sleep.ts"
import { layered } from "./internal/topLayer.ts"
import * as Positioning from "./Positioning.ts"

/**
 * The side of the trigger a tooltip shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const TooltipSide = Positioning.Side

/**
 * The side of the trigger a tooltip shows on.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type TooltipSide = typeof TooltipSide.Type

/**
 * How a tooltip lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const TooltipAlign = Positioning.Align

/**
 * How a tooltip lines up with its trigger along the side it shows on.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type TooltipAlign = typeof TooltipAlign.Type

/**
 * Controls whether the tooltip is open, how its trigger responds to input,
 * and where the popup appears.
 *
 * **Details**
 *
 * - `open`: whether the tooltip shows. Required: the consumer owns it.
 * - `triggerId`: the `id` of the trigger the tooltip is open for, from
 *   `RequestedOpen`. The popup is placed against it, and only it gets
 *   `data-popup-open` and, with `describesTrigger`, the popup as its
 *   description. With none, the tooltip remembers the trigger that last
 *   asked to open it. Only matters with several triggers that have an `id`.
 * - `disabled`: the tooltip never shows and emits nothing. The trigger
 *   stays enabled: disable the button itself if it should be.
 * - `delay`: milliseconds the pointer rests on the trigger before the
 *   tooltip opens, 600 by default.
 * - `closeDelay`: milliseconds after the pointer leaves the trigger, the
 *   positioner and the triangle between them before the tooltip closes, 0
 *   by default.
 * - `keepOpenWhenFocused`: keep the tooltip open while the trigger has
 *   keyboard focus, true by default. Set to `false` to allow closing on
 *   pointer exit after `closeDelay`.
 * - `closeOnClick`: whether activating the trigger, by a click or the keys
 *   the element activates on, closes the tooltip, true by default. When
 *   `false`, the trigger registers no `click` or `mousedown` handler, leaving
 *   clicks to the trigger element or its nearest clickable ancestor.
 * - `disableHoverablePopup`: the pointer on the popup doesn't keep the
 *   tooltip open, and the positioner takes no pointer events.
 * - `describesTrigger`: makes the popup the trigger's accessible description
 *   unless `disabled`. Use it for text that adds to the trigger's label
 *   rather than repeating it. False by default.
 * - `side`: the side of the trigger the popup shows on, `"top"` by default.
 *   `"inline-start"` and `"inline-end"` follow the writing direction.
 * - `align`: how the popup lines up with the trigger along that side,
 *   `"center"` by default.
 * - `sideOffset`: the gap between the trigger and the popup, in pixels.
 * - `alignOffset`: pixels the popup moves along the side, toward the
 *   trigger's other end when aligned to the start or the end, and right or
 *   down when centred.
 * - `collisionAvoidance`: what happens when the popup doesn't fit: `side`
 *   and `align` each `"flip"`, `"shift"` or `"none"`, both `"flip"` by
 *   default, and `fallbackAxisSide`, the side on the other axis to try when
 *   neither side fits, `"end"` by default.
 * - `collisionBoundary`: the area the popup keeps inside, the viewport by
 *   default, an element's `{ id }`, or a rectangle in viewport coordinates.
 * - `collisionPadding`: pixels kept from the boundary's edges, 5 by
 *   default, as one number or per side.
 * - `sticky`: the popup stays in view when the trigger scrolls out of it.
 * - `arrowPadding`: pixels kept between the arrow and the popup's corners,
 *   5 by default.
 * - `positionMethod`: `"absolute"`, the default, or `"fixed"`, which
 *   doesn't make the page taller when the popup reaches past its end.
 * - `disableAnchorTracking`: the popup is placed only when it opens, when
 *   the window resizes and when its own size changes, not when the page
 *   scrolls or the trigger moves or changes size.
 * - `anchor`: the id of an element to place the popup against instead of
 *   the trigger.
 * - `topLayer`: `false` draws the positioner in place, out of the top
 *   layer, as the module describes. `true` when left out.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const TooltipProps = Schema.Struct({
  open: Schema.Boolean,
  triggerId: Schema.optional(Schema.NullOr(Schema.String)),
  disabled: Schema.optional(Schema.Boolean),
  delay: Schema.optional(Schema.Number),
  closeDelay: Schema.optional(Schema.Number),
  keepOpenWhenFocused: Schema.optional(Schema.Boolean),
  closeOnClick: Schema.optional(Schema.Boolean),
  disableHoverablePopup: Schema.optional(Schema.Boolean),
  describesTrigger: Schema.optional(Schema.Boolean),
  ...Positioning.PositionerFields
})

/**
 * The props of a `Tooltip`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type TooltipProps = typeof TooltipProps.Type

/**
 * `RequestedOpen` asks for the tooltip to open after the hover delay or when
 * the trigger receives keyboard focus. It also asks, with no delay, while the
 * tooltip is open, when another trigger of the tooltip is hovered or focused.
 * It carries the `triggerId` of the trigger when the trigger has an `id`.
 * `RequestedClose` asks for it to close
 * when the pointer leaves, focus moves away, or the user activates the
 * trigger, presses Escape or presses outside the tooltip. The consumer
 * decides whether to change `open`.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const TooltipEvents = UiSchema.TaggedEnum({
  RequestedOpen: { triggerId: Schema.optionalKey(Schema.String) },
  RequestedClose: {}
})

/**
 * What a `Tooltip` emits.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type TooltipEvents = typeof TooltipEvents.Type

// The `id` of a trigger, `null` for one without.
const TriggerId = Schema.NullOr(Schema.String)

// Pointer, focus and key facts from the trigger, the positioner and the
// document, and the ends of the two timers.
const TooltipMessage = UiSchema.TaggedEnum({
  EnteredTrigger: { triggerId: TriggerId },
  LeftTrigger: { triggerId: TriggerId },
  FocusedTrigger: { triggerId: TriggerId, visible: Schema.Boolean },
  BlurredTrigger: { triggerId: TriggerId },
  PressedTrigger: {},
  ClickedTrigger: {},
  LeftHoverArea: {},
  ReturnedToHoverArea: {},
  ShowedPositioner: {},
  PressedEscape: {},
  PressedOutside: {},
  CompletedWaitBeforeOpening: {},
  CompletedWaitBeforeClosing: {},
  // The provider's shared value changed: the newest turn that shows, and the
  // turn a newly shown tooltip takes.
  ChangedGroup: { newest: Schema.NullOr(Schema.Number), next: Schema.Number },
  ChangedPlacement: { placement: Positioning.Placement }
})

// Only the pointer and focus, which the consumer would never store.
// A hidden positioner hears no leave, so `inArea` resets when it shows
// again. The flags are kept when the consumer declines a close.
// `instant` is why the last change skips its transition, as
// `data-instant` reports it: `delay` when a TooltipProvider let it skip the
// hover delay. `turn` orders the shown tooltips of a provider's group: the
// one it took when it was last shown, 0 while it hasn't taken one or isn't
// shown. `yieldedTo` is the turn it last asked to close for, so a refused
// request isn't repeated. With several triggers, `hoverTrigger` and
// `focusTrigger` are the ones the pointer and the focus are on, so a late
// leave or blur of the previous one is told from the current; `trigger` is
// the one the tooltip last asked to open for; `moved` is whether it moved
// from one trigger to another since it was shown.
const TooltipModel = Schema.Struct({
  onTrigger: Schema.Boolean,
  hoverTrigger: TriggerId,
  inArea: Schema.Boolean,
  focused: Schema.Boolean,
  focusTrigger: TriggerId,
  trigger: TriggerId,
  moved: Schema.Boolean,
  instant: Schema.NullOr(Schema.Literals(["focus", "dismiss", "delay"])),
  turn: Schema.Number,
  yieldedTo: Schema.NullOr(Schema.Number),
  placement: Schema.NullOr(Positioning.Placement)
})

// `switch`: a new wait replaces the running one, and leaving or entering
// interrupts it, so a cut wait sends nothing.
const WaitBeforeOpening = Command.make(
  "WaitBeforeOpening",
  { args: { delay: Schema.Number }, mode: "switch" },
  ({ delay }) =>
    Effect.as(
      sleep(delay),
      TooltipMessage.CompletedWaitBeforeOpening()
    )
)

const WaitBeforeClosing = Command.make(
  "WaitBeforeClosing",
  { args: { delay: Schema.Number }, mode: "switch" },
  ({ delay }) =>
    Effect.as(
      sleep(delay),
      TooltipMessage.CompletedWaitBeforeClosing()
    )
)

const TrackTooltip = Mount.makeStream(
  "TrackTooltip",
  {
    args: Schema.Struct({
      position: Positioning.TrackPositionArgs,
      triggers: Schema.String
    })
  },
  (node: HTMLElement, args, changes) =>
    Stream.merge(
      Stream.callback<typeof TooltipMessage.Type>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const controller = new AbortController()
            const { signal } = controller
            Queue.offerUnsafe(queue, TooltipMessage.ShowedPositioner())
            // Capture, so a handler that stops the press can't hide it. The
            // triangle only gives the pointer time to reach the popup, so a
            // press there is outside.
            listenTrees(node, "mousedown", (event) => {
              const target = elementOf(event.target)
              if (
                target === null ||
                (!node.contains(target) &&
                  target.closest(args.triggers) === null)
              ) Queue.offerUnsafe(queue, TooltipMessage.PressedOutside())
            }, { capture: true, signal })
            joinEscape(node, signal, () => {
              Queue.offerUnsafe(queue, TooltipMessage.PressedEscape())
            })
            watchHoverArea(
              node,
              signal,
              () => args.triggers,
              (away) => {
                Queue.offerUnsafe(
                  queue,
                  away
                    ? TooltipMessage.LeftHoverArea()
                    : TooltipMessage.ReturnedToHoverArea()
                )
              }
            )
            return controller
          }),
          (controller) => Effect.sync(() => controller.abort())
        )
      ),
      Positioning.trackPosition(
        node,
        args.position,
        Stream.map(changes, (next) => next.position)
      ).pipe(
        Stream.map((placement) => TooltipMessage.ChangedPlacement({ placement }))
      )
    )
)

const requestedOpenFor = (triggerId: string | null) =>
  triggerId === null ? TooltipEvents.RequestedOpen({}) : TooltipEvents.RequestedOpen({ triggerId })
const requestedClose = TooltipEvents.RequestedClose()

// The newest turn that shows in a provider's group: the highest, as turns
// are taken in order. 0 is a tooltip that hasn't taken one yet.
const newestOf = (turns: ReadonlyArray<number>): number | null => {
  const taken = turns.filter((turn) => turn > 0)
  return taken.length === 0 ? null : Math.max(...taken)
}

// The trigger the tooltip is open for, or last was: the consumer's, then the
// one it last asked for.
const activeOf = (
  model: typeof TooltipModel.Type,
  props: TooltipProps
): string | null => props.triggerId ?? model.trigger

// A disabled tooltip never shows, whatever `open` says.
const shownBy = (props: TooltipProps): boolean => props.open && props.disabled !== true

const hoverableBy = (props: TooltipProps): boolean => shownBy(props) && props.disableHoverablePopup !== true

// Only the trigger counts while popup hover is disabled, even if the prop
// changed while the pointer was on the popup.
const hoveredBy = (
  model: typeof TooltipModel.Type,
  props: TooltipProps
): boolean => model.onTrigger || (props.disableHoverablePopup !== true && model.inArea)

const heldByFocus = (
  model: typeof TooltipModel.Type,
  props: TooltipProps
): boolean => model.focused && props.keepOpenWhenFocused !== false

// `$` in any handler of the Tooltip's `update`: a tag's `$` fits the one
// over the whole message type.
type TooltipUpdate = Component.Update<
  typeof TooltipModel.Type,
  typeof TooltipMessage.Type,
  TooltipEvents,
  TooltipProps
>

// Whether a trigger other than the one the open tooltip is for was reached.
const movesTo = ($: TooltipUpdate, triggerId: string | null): boolean => {
  return triggerId !== null && activeOf($.model, $.props) !== triggerId
}

// What an open tooltip records as it asks to go to another trigger, with no
// delay. It has moved when it was for one: with none chosen yet, it only
// learns which it is on.
const movement = (
  $: TooltipUpdate,
  triggerId: string | null
): Partial<typeof TooltipModel.Type> => ({
  trigger: triggerId,
  moved: $.model.moved || activeOf($.model, $.props) !== null
})

// The user closed the tooltip, if it shows. Any wait for `closeDelay` is over.
const dismiss = ($: TooltipUpdate, instant = $.model.instant) =>
  shownBy($.props)
    ? $.evolve({ instant }).run(Command.interrupt(WaitBeforeClosing)).emit(
      requestedClose
    )
    : $.model

// The pointer left the trigger or the hover area: a pending open stops, and
// an open tooltip closes after `closeDelay` unless keyboard focus holds it.
const left = (
  $: TooltipUpdate,
  released: Partial<typeof TooltipModel.Type>
) => {
  const next = $.evolve(released)
  if (!shownBy($.props)) {
    return next.run(Command.interrupt(WaitBeforeOpening))
  }
  if (heldByFocus($.model, $.props)) return next
  return next.run(
    WaitBeforeClosing.make({ delay: $.props.closeDelay ?? 0 })
  )
}

/**
 * The props of a `TooltipProvider`.
 *
 * **Details**
 *
 * - `timeout`: milliseconds after the last tooltip in the group closes
 *   during which hovering another opens it at once, 400 by default.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const TooltipProviderProps = Schema.Struct({
  timeout: Schema.optional(Schema.Number)
})

/**
 * The props of a `TooltipProvider`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type TooltipProviderProps = typeof TooltipProviderProps.Type

// The turns of the tooltips below that show, from their reports, sorted so
// the message doesn't depend on their order, with 0 for one that hasn't
// taken a turn yet. And the end of the window after the last one closed.
const TooltipProviderMessage = UiSchema.TaggedEnum({
  ChangedShown: { turns: Schema.Array(Schema.Number) },
  CompletedWaitBeforeCooling: {}
})

// `open`: a tooltip below shows. `instant`: the next hover skips its
// delay, while one shows and for `timeout` after the last one closed.
// `turns`: the turns that show, so every change reaches the readers.
// `next`: the turn the next tooltip to be shown takes.
const TooltipProviderModel = Schema.Struct({
  open: Schema.Boolean,
  instant: Schema.Boolean,
  turns: Schema.Array(Schema.Number),
  next: Schema.Number
})

const WaitBeforeCooling = Command.make(
  "WaitBeforeCooling",
  { args: { timeout: Schema.Number }, mode: "switch" },
  ({ timeout }) =>
    Effect.as(
      sleep(timeout),
      TooltipProviderMessage.CompletedWaitBeforeCooling()
    )
)

/**
 * Groups the tooltips below it, so that once one has been open, hovering
 * another opens it at once instead of after its `delay`.
 *
 * **Details**
 *
 * Wrap a toolbar or a row of buttons. The tooltips below need nothing
 * extra: each `Tooltip` reads the nearest provider if there is one, and
 * behaves as on its own if there isn't.
 *
 * Each tooltip reports whether it shows, from its `open` prop. So the group
 * follows the tooltips the consumer actually shows, not the `RequestedOpen` and
 * `RequestedClose` requests: a refused close keeps the group open, and a close
 * the consumer makes on its own starts the window. While any tooltip shows, and
 * for `timeout` milliseconds after the last one closes, a hover on another
 * trigger opens it with no delay, and its popup and arrow get
 * `data-instant="delay"`. A tooltip that closes while another in the group
 * shows gets it too, so the swap skips both transitions. After the window, the
 * next hover waits the tooltip's `delay` again.
 *
 * Only one tooltip of the group shows at a time. When a tooltip is shown,
 * every other one that still shows asks to close with one `RequestedClose`,
 * even if keyboard focus or `closeDelay` would hold it open. A consumer
 * that refuses keeps it on screen, and the request isn't repeated until yet
 * another tooltip takes over. A tooltip knows it was replaced by its turn:
 * each one takes the group's next turn once it is shown, however it was
 * opened, and the highest turn that shows is the newest. Two tooltips
 * shown in the same update take the same turn, so neither replaces the
 * other.
 *
 * The decision is made when the pointer enters the trigger: a hover
 * already waiting out its delay isn't cut short.
 *
 * Every tooltip below re-renders when the group opens, when another
 * tooltip takes over, when its last tooltip closes and when the window
 * ends. Wrap a toolbar or a row group, not a whole table.
 *
 * One Model field for which tooltip is open, such as
 * `tip: "bold" | "italic" | null` with `open: model.tip === "bold"`, closes
 * the previous tooltip in the same update that accepts the next one's
 * `RequestedOpen`. With a field per tooltip, the previous one's
 * `RequestedClose` closes it.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const TooltipProvider = Html.component({
  name: "TooltipProvider",
  props: TooltipProviderProps,
  model: TooltipProviderModel,
  message: TooltipProviderMessage,
  shares: {
    value: ({ model }) => ({
      open: model.open,
      instant: model.instant,
      turns: model.turns,
      next: model.next
    }),
    collects: {
      // Each tooltip's turn while it shows, `null` while it doesn't.
      schema: Schema.NullOr(Schema.Number),
      onChange: (collected) =>
        TooltipProviderMessage.ChangedShown({
          turns: collected.filter((turn): turn is number => turn !== null).sort(
            (a, b) => a - b
          )
        })
    }
  },
  restore: false
}).make({
  init: () => ({ open: false, instant: false, turns: [], next: 1 }),
  update: {
    ChangedShown: ($, { turns }) => {
      const open = turns.length > 0
      const shown = $.evolve({
        open,
        turns,
        next: Math.max($.model.next, ...turns.map((turn) => turn + 1))
      })
      if (open) {
        return shown.evolve({ instant: true }).run(
          Command.interrupt(WaitBeforeCooling)
        )
      }
      // The last one closed: the window starts.
      if ($.model.open) {
        return shown.evolve({ instant: true }).run(
          WaitBeforeCooling.make({ timeout: $.props.timeout ?? 400 })
        )
      }
      return shown
    },
    CompletedWaitBeforeCooling: (
      $
    ) => ($.model.open ? $.model : $.evolve({ instant: false }))
  }
})

/**
 * A headless tooltip. Call it with the consumer's `h` and a `view` closure
 * that draws the button the tooltip describes with `tooltip.trigger`, and the
 * popup's markup with `tooltip.positioner`, `tooltip.popup` and `tooltip.arrow`.
 *
 * **Details**
 *
 * The parts also return `open`, `side` and `align`, resolved, for markup
 * that depends on them. `open` is false while the tooltip is disabled.
 *
 * Every part takes the consumer's builder and returns it with the part
 * applied, so the consumer goes on chaining and adds the children. The
 * result is still a builder, so it can be another kit call's `element`,
 * such as a ui-kit Button's. The positioner and the popup can stay in the
 * view while the tooltip is closed: the popover hides them.
 *
 * With `describesTrigger`, unless `disabled`, the popup gets a generated
 * `id` and `role="tooltip"`. The trigger's `aria-describedby` includes that
 * ID alongside the consumer's own IDs. Keep the positioner and the popup
 * in the view while the tooltip is closed so the description remains
 * available to screen readers before the tooltip opens.
 *
 * The tooltip's own attributes win over the ones the consumer set on the
 * builder it passes in: the data attributes on every part, `popover` and
 * `role="presentation"` on the positioner, `aria-hidden` on the arrow, and
 * the popup's `id` and `role` with `describesTrigger` unless `disabled`.
 * That includes the ones a state leaves absent, so a `data-open` on the
 * consumer's popup is removed while the tooltip is closed. The
 * positioner's placement and the arrow's offset are added after the
 * consumer's inline style, including one chained after the part. Other
 * attributes the consumer chains after a part are the consumer's. A
 * handler the consumer adds to a part runs after the tooltip's own.
 *
 * History restore saves nothing of it: after Back, forward or a reload it
 * starts from `init`.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const Tooltip = Html.component({
  name: "Tooltip",
  props: TooltipProps,
  model: TooltipModel,
  message: TooltipMessage,
  events: TooltipEvents,
  // A TooltipProvider above, if there is one. Each tooltip tells it its turn
  // while it shows, and hears when the shown tooltips change.
  reads: {
    group: {
      provider: TooltipProvider,
      optional: true,
      report: (model, props) => (shownBy(props) ? model.turn : null),
      onChange: (value) =>
        TooltipMessage.ChangedGroup({
          newest: newestOf(value.turns),
          next: value.next
        })
    }
  },
  restore: false
}).make({
  init: () => ({
    onTrigger: false,
    hoverTrigger: null,
    inArea: false,
    focused: false,
    focusTrigger: null,
    trigger: null,
    moved: false,
    instant: null,
    turn: 0,
    yieldedTo: null,
    placement: null
  }),
  update: {
    EnteredTrigger: ($, { triggerId }) => {
      const entered = $.evolve({
        onTrigger: true,
        hoverTrigger: triggerId,
        moved: shownBy($.props) && $.model.moved
      })
      if ($.props.disabled === true) return entered
      if (shownBy($.props)) {
        const stayed = entered.run(Command.interrupt(WaitBeforeClosing))
        if (!movesTo($, triggerId)) return stayed
        return stayed.evolve(movement($, triggerId)).emit(
          requestedOpenFor(triggerId)
        )
      }
      // A provider's group is open, or closed less than `timeout` ago.
      if ($.reads.group?.instant === true) {
        return entered.evolve({ instant: "delay", trigger: triggerId }).run(
          Command.interrupt(WaitBeforeOpening)
        ).emit(requestedOpenFor(triggerId))
      }
      return entered.run(
        WaitBeforeOpening.make({ delay: $.props.delay ?? 600 })
      )
    },
    // While a hoverable tooltip shows, the pointer that leaves the trigger
    // is in the hover area, on its way to the popup, until the positioner's
    // mount says it has left.
    // A leave from a trigger the pointer already left for another is late.
    LeftTrigger: ($, { triggerId }) => {
      if ($.model.hoverTrigger !== triggerId) return $.model
      return hoverableBy($.props)
        ? $.evolve({ onTrigger: false, hoverTrigger: null, inArea: true })
        : left($, { onTrigger: false, hoverTrigger: null })
    },
    // Only a pointer that was in the area leaves it: the mount's first
    // report that the pointer is elsewhere doesn't close a tooltip the
    // consumer opened.
    LeftHoverArea: ($) =>
      hoverableBy($.props) && $.model.inArea
        ? left($, { inArea: false })
        : $.model,
    ShowedPositioner: ($) => $.evolve({ inArea: false, moved: false }),
    ReturnedToHoverArea: ($) =>
      hoverableBy($.props)
        ? $.evolve({ inArea: true }).run(Command.interrupt(WaitBeforeClosing))
        : $.model,
    FocusedTrigger: ($, { triggerId, visible }) => {
      if (!visible) return $.model
      const focused = $.evolve({
        focused: true,
        focusTrigger: triggerId,
        moved: shownBy($.props) && $.model.moved
      })
      if ($.props.disabled === true) return focused
      if (shownBy($.props)) {
        if (!movesTo($, triggerId)) return focused
        return focused.evolve(movement($, triggerId)).emit(
          requestedOpenFor(triggerId)
        )
      }
      return focused.evolve({ instant: "focus", trigger: triggerId }).run(
        Command.interrupt(WaitBeforeOpening)
      ).emit(requestedOpenFor(triggerId))
    },
    // Focus on its way from one trigger to another blurs the first before it
    // focuses the next, so a trigger that has an `id` waits for the next
    // focus, which cancels the close.
    BlurredTrigger: ($, { triggerId }) => {
      if ($.model.focusTrigger !== triggerId) return $.model
      const blurred = $.evolve({ focused: false, focusTrigger: null })
      if (!shownBy($.props) || hoveredBy($.model, $.props)) return blurred
      return triggerId === null
        ? blurred.emit(requestedClose)
        : blurred.run(WaitBeforeClosing.make({ delay: 0 }))
    },
    // A mouse press stops a pending open. The click that follows, or the
    // native click a key fires, closes an open tooltip.
    PressedTrigger: ($) =>
      $.props.closeOnClick !== false
        ? $.run(Command.interrupt(WaitBeforeOpening))
        : $.model,
    ClickedTrigger: ($) => $.props.closeOnClick !== false ? dismiss($, "dismiss") : $.model,
    PressedEscape: ($) => dismiss($, "dismiss"),
    PressedOutside: ($) => dismiss($),
    CompletedWaitBeforeOpening: ($) =>
      $.props.disabled !== true && !$.props.open && $.model.onTrigger
        ? $.evolve({ instant: null, trigger: $.model.hoverTrigger }).emit(
          requestedOpenFor($.model.hoverTrigger)
        )
        : $.model,
    CompletedWaitBeforeClosing: ($) =>
      shownBy($.props) && !hoveredBy($.model, $.props) && !heldByFocus($.model, $.props)
        ? $.evolve({ instant: null }).emit(requestedClose)
        : $.model,
    // The shown tooltips of the group changed. Its turn follows whether it
    // is shown, as the consumer decided, not whether it asked: a closed
    // tooltip gives its turn up, and a newly shown one takes the next.
    // Another tooltip shown after this one asks it to close once, whatever
    // holds it open, so a refusal isn't met with a second request.
    ChangedGroup: ($, { newest, next }) => {
      if (!shownBy($.props)) return $.evolve({ turn: 0, yieldedTo: null })
      if ($.model.turn === 0) return $.evolve({ turn: next, yieldedTo: null })
      return newest !== null && newest !== $.model.turn &&
          newest !== $.model.yieldedTo
        ? $.evolve({ yieldedTo: newest }).run(
          Command.interrupt(WaitBeforeClosing)
        ).emit(requestedClose)
        : $.model
    },
    ChangedPlacement: ($, { placement }) => $.evolve({ placement })
  },
  parts: (p, model) => {
    const shown = shownBy(p.props)
    const placement = model.placement
    const triggerId = p.id("trigger")
    const triggers = attrSelector("data-tooltip-trigger", triggerId)
    const active = activeOf(model, p.props)
    // IDs can repeat across trees. Require the tooltip's trigger marker too,
    // so an unrelated element with the same ID cannot match.
    const triggerSelector = active === null ? triggers : idSelector(active) + triggers
    const arrowId = p.id("arrow")
    const popupId = p.props.describesTrigger === true && p.props.disabled !== true
      ? p.id("popup")
      : null
    const tracked = Positioning.trackArgs(p.props, {
      side: "top",
      anchorSelector: triggerSelector,
      arrowId,
      offsetAsPadding: true
    })
    const side = placement?.side ?? tracked.options.side
    const align = placement?.align ?? tracked.options.align
    // An attribute a part sets to `undefined` is removed from the
    // consumer's builder too, so a consumer's `data-open` can't report a
    // state the tooltip isn't in.
    const placed = <B extends Attributed<B>>(builder: B): B =>
      builder
        .attrs({
          "data-open": flag(shown),
          "data-closed": flag(!shown),
          "data-moved": flag(shown && model.moved),
          "data-side": side,
          "data-align": align
        })
    const group = p.reads.group
    // Closed while another tooltip of the group shows: this one was replaced.
    const instantBy = !shown && group?.open === true ? "delay" : model.instant
    const instant = <B extends Attributed<B>>(builder: B): B =>
      placed(builder).attr("data-instant", instantBy ?? undefined)
    const triggerPart = p.part(
      ["button", "a"],
      (b, id: string | null) => {
        // With an `id`, only the trigger the tooltip is open for is shown as
        // open and described. Before one is chosen, every trigger is.
        const isActive = active === null || active === id
        const part = onHover(
          b.attrs({
            "data-popup-open": flag(shown && isActive),
            "data-trigger-disabled": flag(p.props.disabled),
            "aria-describedby": isActive ? popupId ?? undefined : undefined
          }),
          TooltipMessage.EnteredTrigger({ triggerId: id }),
          TooltipMessage.LeftTrigger({ triggerId: id })
        )
          .on(
            "focus",
            ({ focusVisible }: Html.FocusPayload) =>
              TooltipMessage.FocusedTrigger({ triggerId: id, visible: focusVisible })
          )
          .on("blur", TooltipMessage.BlurredTrigger({ triggerId: id }))
          .attr("data-tooltip-trigger", triggerId)
        return p.props.closeOnClick === false
          ? part
          : part
            .on("mousedown", TooltipMessage.PressedTrigger())
            .on("click", TooltipMessage.ClickedTrigger())
      }
    )
    const trigger = View.wrapPart(
      triggerPart,
      <B extends View.PartTarget<"button" | "a">>(builder: B): ReturnType<B["attr"]> =>
        triggerPart(builder, idOf(builder))
    )
    const style = Positioning.positionerStyle(tracked.positionMethod) +
      (p.props.disableHoverablePopup === true ? ";pointer-events:none" : "")
    const positioner = p.part("div", (b) => {
      const decorated = placed(b)
        .attrs({
          role: "presentation",
          "data-anchor-hidden": flag(shown && placement?.anchorHidden)
        })
        .forward((node) => node.attr("style", withStyle(node.elementAttrs.style, style)))
      const layer = layered(decorated, tracked.topLayer !== false, shown)
      return shown
        ? layer.onMount(
          TrackTooltip({ position: tracked, triggers })
        )
        : layer
    })
    const popup = p.part("div", (b) =>
      popupId === null
        ? instant(b)
        : instant(b).attrs({ id: popupId, role: "tooltip" }))
    const arrowStyle = Positioning.arrowStyle(side)
    const arrow = p.part("div", (b) =>
      instant(b)
        .attrs({
          id: arrowId,
          "aria-hidden": "true",
          "data-uncentered": flag(placement?.arrowUncentered)
        })
        .forward((node) => node.attr("style", withStyle(node.elementAttrs.style, arrowStyle))))
    return {
      open: shown,
      side,
      align,
      trigger,
      positioner,
      popup,
      arrow
    }
  }
})
