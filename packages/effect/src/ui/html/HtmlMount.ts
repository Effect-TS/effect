/**
 * Mounts that follow one element of the page, as opposed to
 * `HtmlSubscription`'s, which follow the whole page.
 *
 * `OnScreen` reports whether an element is on screen, so a component can
 * open a Query, load an image or start an animation only for the rows the
 * user can see. `Size` reports an element's size, so a canvas or a chart can
 * fill its container.
 *
 * **Example** (Loading a row's data while it's on screen)
 *
 * ```ts import.meta.vitest
 * import { Mount, UiSchema } from "effect/ui"
 * import { Html, HtmlMount } from "effect/ui/html"
 * import { HtmlScene } from "effect/ui/html/testing"
 * import { Locator } from "effect/ui/testing"
 * import { Effect, Schema } from "effect"
 *
 * const RowMessage = UiSchema.TaggedEnum({ ChangedOnScreen: { onScreen: Schema.Boolean } })
 *
 * const Row = Html.component({
 *   name: "Row",
 *   model: Schema.Boolean,
 *   message: RowMessage
 * }).make({
 *   init: () => false,
 *   update: { ChangedOnScreen: (_, { onScreen }) => onScreen },
 *   view: (h, onScreen) =>
 *     h.li
 *       .onMount(
 *         HtmlMount.OnScreen({ rootMargin: "200px" }).pipe(
 *           Mount.map((onScreen) => RowMessage.ChangedOnScreen({ onScreen }))
 *         )
 *       )
 *       .children(onScreen ? "Live" : "Paused")
 * })
 *
 * Effect.gen(function*() {
 *   const s = yield* HtmlScene.make(Row, {})
 *   s.mounted(HtmlMount.OnScreen, true).expect(Locator.text("Live")).toExist()
 *     .mounted(HtmlMount.OnScreen, false).expect(Locator.text("Paused")).toExist()
 * }).pipe(Effect.scoped, Effect.runSync)
 * ```
 *
 * @stability experimental
 * @since 4.3.0
 */
import * as Effect from "../../Effect.ts"
import * as Queue from "../../Queue.ts"
import * as Schema from "../../Schema.ts"
import * as Stream from "../../Stream.ts"
import * as Mount from "../Mount.ts"

/**
 * The args of `OnScreen`.
 *
 * **Details**
 *
 * - `rootMargin`: grows (or, negative, shrinks) the viewport, in the CSS
 *   `margin` syntax with `px` or `%`, such as `"200px"` to report an element
 *   before it scrolls in. Defaults to `"0px"`.
 * - `threshold`: the fraction of the element, from 0 to 1, that has to be
 *   on screen. Defaults to 0: any of it.
 *
 * @stability experimental
 * @category schemas
 * @since 4.3.0
 */
export const OnScreenArgs = Schema.Struct({
  rootMargin: Schema.optional(Schema.String),
  threshold: Schema.optional(Schema.Number)
})

/**
 * The args of `OnScreen`.
 *
 * @stability experimental
 * @category models
 * @since 4.3.0
 */
export type OnScreenArgs = typeof OnScreenArgs.Type

/**
 * Returns a stream of whether `node` is on screen: `true` once `threshold`
 * of it is inside the viewport grown by `rootMargin`, and `false` once it
 * isn't. With `changes`, it observes with each args it gives instead of
 * `args`, so it has to start with the current args, as a mount body's does.
 *
 * **Details**
 *
 * An element takes one mount. To combine `OnScreen` with other behavior,
 * merge this stream with your own inside a `Mount.makeStream` body.
 *
 * @stability experimental
 * @category mounts
 * @since 4.3.0
 */
export const onScreen = (
  node: Element,
  args: OnScreenArgs,
  changes?: Stream.Stream<OnScreenArgs>
): Stream.Stream<boolean> =>
  Stream.changes(
    Stream.switchMap(changes ?? Stream.succeed(args), ({ rootMargin = "0px", threshold = 0 }) =>
      Stream.callback<boolean>((queue) => {
        const Observer = node.ownerDocument.defaultView?.IntersectionObserver
        if (Observer === undefined) {
          return Queue.offer(queue, true)
        }
        return Effect.acquireRelease(
          Effect.sync(() => {
            // One callback can carry several crossings.
            const observer = new Observer((entries) => {
              for (const entry of entries) {
                Queue.offerUnsafe(queue, entry.isIntersecting && entry.intersectionRatio >= threshold)
              }
            }, { rootMargin, threshold })
            observer.observe(node)
            return observer
          }),
          (observer) =>
            Effect.sync(() => observer.disconnect())
        )
      }))
  )

/**
 * Reports whether an element is on screen. Attach it with `onMount` and map
 * the boolean to a component message.
 *
 * **Details**
 *
 * It reports the element's state once it starts, then again each time the
 * element enters or leaves the viewport, grown by `rootMargin`. An element
 * counts as on screen once `threshold` of it is inside, and an element an
 * ancestor scroll container clips off counts as off screen. It never
 * reports the same value twice in a row, even when changed args observe
 * again.
 *
 * Where the page has no `IntersectionObserver`, it reports `true` once.
 *
 * In a `Scene`, report a value with `mounted(HtmlMount.OnScreen, true)`.
 *
 * @stability experimental
 * @category mounts
 * @since 4.3.0
 */
export const OnScreen = Mount.makeStream("OnScreen", { args: OnScreenArgs }, onScreen)

/**
 * Returns a stream of the width and height of `node`'s content box: its size
 * once observed, then each size it changes to.
 *
 * **Details**
 *
 * An element takes one mount. To combine `Size` with other behavior, merge
 * this stream with your own inside a `Mount.makeStream` body.
 *
 * @see {@link Size} for the mount, its units and which sizes it reports
 *
 * @stability experimental
 * @category mounts
 * @since 4.3.0
 */
export const size = (
  node: Element
): Stream.Stream<{ readonly width: number; readonly height: number }> =>
  // The observer also fires when a new writing mode swaps the inline and
  // block sizes but leaves the width and height alone.
  Stream.changes(Stream.callback((queue) => {
    const Observer = node.ownerDocument.defaultView?.ResizeObserver
    if (Observer === undefined) {
      return Effect.void
    }
    return Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new Observer(([entry]) => {
          // `contentBoxSize` swaps width and height in vertical writing modes.
          const { height, width } = entry.contentRect
          Queue.offerUnsafe(queue, { width, height })
        })
        observer.observe(node)
        return observer
      }),
      (observer) => Effect.sync(() => observer.disconnect())
    )
  }))

/**
 * Reports the width and height of an element's content box. Attach it with
 * `onMount` and map the size to a component message.
 *
 * **When to use**
 *
 * Use when a component needs its container's size as numbers, such as a
 * canvas or a chart that fills it. Unlike the window's `resize` event, it
 * also follows changes that leave the window alone, such as a sidebar opening.
 *
 * **Details**
 *
 * It reports the element's size once it starts, then again each time the
 * width or height changes. Sizes are in CSS pixels, can be fractional and
 * ignore CSS transforms. An SVG shape reports its bounding box in SVG user
 * units instead, which a `viewBox` can scale.
 *
 * An element with `display: none` reports a width and height of 0, and so
 * does an inline text element such as a `span`.
 *
 * Where the page has no `ResizeObserver`, it reports nothing.
 *
 * In a `Scene`, report a size with
 * `mounted(HtmlMount.Size, { width: 640, height: 360 })`.
 *
 * **Gotchas**
 *
 * Observe an element whose size doesn't depend on what you draw from the
 * report. A canvas sized from a parent that grows to fit it can resize that
 * parent on every report, without end. Give the parent a size of its own, or
 * take the canvas out of its layout with `position: absolute`.
 *
 * The browser compares sizes along the text's direction, so it misses a
 * change that swaps the width and height together with the writing mode, such
 * as from 300 × 80 to 80 × 300 when `writing-mode` turns vertical.
 *
 * **Example** (Filling a container with a chart)
 *
 * ```ts import.meta.vitest
 * import { Mount, UiSchema } from "effect/ui"
 * import { Html, HtmlMount } from "effect/ui/html"
 * import { HtmlScene } from "effect/ui/html/testing"
 * import { Locator } from "effect/ui/testing"
 * import { Effect, Schema } from "effect"
 *
 * const Size = Schema.Struct({ width: Schema.Number, height: Schema.Number })
 * const ChartMessage = UiSchema.TaggedEnum({ Resized: { size: Size } })
 *
 * const Chart = Html.component({
 *   name: "Chart",
 *   model: Size,
 *   message: ChartMessage
 * }).make({
 *   init: () => ({ width: 0, height: 0 }),
 *   update: { Resized: (_, { size }) => size },
 *   view: (h, { width, height }) =>
 *     h.div
 *       .onMount(HtmlMount.Size().pipe(Mount.map((size) => ChartMessage.Resized({ size }))))
 *       .children(`${width} × ${height}`)
 * })
 *
 * Effect.gen(function*() {
 *   const s = yield* HtmlScene.make(Chart, {})
 *   s.mounted(HtmlMount.Size, { width: 640, height: 360 })
 *     .expect(Locator.text("640 × 360")).toExist()
 * }).pipe(Effect.scoped, Effect.runSync)
 * ```
 *
 * @see {@link size} for the stream on its own, to merge into another mount
 *
 * @stability experimental
 * @category mounts
 * @since 4.3.0
 */
export const Size = Mount.makeStream("Size", {}, size)
