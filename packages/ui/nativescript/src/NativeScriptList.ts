/**
 * Virtual list helpers built on `effect/ui/Virtualizer` for components that
 * keep list windowing in their Model. It reads no host, so the same component
 * works on `MasonHost`, `NativeScriptHost`, desktop hosts and in the browser.
 *
 * **Details**
 *
 * `VirtualListModel` wraps `Virtualizer.Model` with the viewport height,
 * estimated item size, overscan and optional stable `keys`. `scrolled` and
 * `measureHeight` advance the underlying `Virtualizer` state machine, and
 * `computeWindow` turns `Virtualizer.plan` into the visible items plus top
 * and bottom spacers. Each row uses its stable key (`keys[index]` or
 * `vitem-<index>`) so child component state, focus and inputs stay bound to
 * their item.
 *
 * **Example** (A list of 1,000 rows)
 *
 * ```ts
 * import { NativeScriptList } from "@effect/ui-nativescript"
 *
 * const rows = Array.from({ length: 1_000 }, (_, i) => `Row ${i + 1}`)
 * const list = NativeScriptList.init({ totalCount: rows.length, viewportHeight: 600 })
 * const scrolledTo = NativeScriptList.scrolled(list, 3_000)
 * const window = NativeScriptList.computeWindow(scrolledTo, rows)
 * // Render a `window.topSpacerPx` spacer, `window.visibleItems` keyed by
 * // `key`, then a `window.bottomSpacerPx` spacer.
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Schema from "effect/Schema"
import * as Virtualizer from "effect/ui/Virtualizer"

/**
 * The Schema of a list's state, backed by `effect/ui/Virtualizer.Model`, to
 * keep in a component's Model.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const VirtualListModel = Schema.Struct({
  virtualizer: Virtualizer.Model,
  totalCount: Schema.Number,
  viewportHeight: Schema.Number,
  estimatedItemHeight: Schema.Number,
  overscan: Schema.Number,
  scrollOffset: Schema.Number,
  keys: Schema.optional(Schema.Array(Schema.String))
})

/**
 * A list's state: its `Virtualizer.Model`, viewport dimensions, scroll offset
 * and optional stable item keys.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type VirtualListModel = typeof VirtualListModel.Type

/**
 * Options for {@link init}. `viewportHeight` defaults to 640,
 * `estimatedItemHeight` to 68, and `overscan` to 4 rows (or derived from
 * `overscanPx` when supplied).
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface VirtualListInitOptions {
  readonly totalCount: number
  readonly viewportHeight?: number | undefined
  readonly estimatedItemHeight?: number | undefined
  readonly overscan?: number | undefined
  readonly overscanPx?: number | undefined
  readonly keys?: ReadonlyArray<string> | undefined
}

/**
 * A row to render: its item, its position from the top of the list, and the
 * stable `key` to render it with.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface VirtualItem<A> {
  readonly index: number
  readonly key: string
  readonly offsetY: number
  readonly height: number
  readonly item: A
}

/**
 * What to render for the current window: the rows, and the spacers that
 * stand in for the rows above and below them.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface VirtualWindow<A> {
  readonly startIndex: number
  readonly endIndex: number
  readonly totalHeight: number
  readonly topSpacerPx: number
  readonly bottomSpacerPx: number
  readonly visibleItems: ReadonlyArray<VirtualItem<A>>
}

const propsOf = (model: {
  readonly totalCount: number
  readonly estimatedItemHeight: number
  readonly overscan: number
  readonly keys?: ReadonlyArray<string> | undefined
}): Virtualizer.Props =>
  model.keys !== undefined
    ? {
      keys: model.keys,
      itemSize: Math.max(1, model.estimatedItemHeight),
      overscan: Math.max(0, model.overscan)
    }
    : {
      count: Math.max(0, model.totalCount),
      itemSize: Math.max(1, model.estimatedItemHeight),
      overscan: Math.max(0, model.overscan)
    }

const moveViewport = (
  virtualizer: Virtualizer.Model,
  props: Virtualizer.Props,
  start: number,
  height: number,
  total: number
): Virtualizer.Model =>
  Virtualizer.update(
    virtualizer,
    props,
    Virtualizer.Message.MovedViewport({
      start,
      height,
      anchor: null,
      atStart: start <= Virtualizer.edgeThreshold,
      atEnd: start + height >= total - Virtualizer.edgeThreshold,
      overflowing: total > height,
      length: total,
      scrolled: null
    })
  ).model

/**
 * Makes a list's Model, scrolled to the top, backed by `effect/ui/Virtualizer`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const init = (options: VirtualListInitOptions): VirtualListModel => {
  const viewportHeight = Math.max(1, options.viewportHeight ?? 640)
  const estimatedItemHeight = Math.max(1, options.estimatedItemHeight ?? 68)
  const overscan = options.overscan !== undefined
    ? Math.max(0, Math.round(options.overscan))
    : options.overscanPx !== undefined
    ? Math.ceil(Math.max(0, options.overscanPx) / estimatedItemHeight)
    : 4
  const totalCount = options.keys !== undefined ? options.keys.length : Math.max(0, options.totalCount)
  const props = propsOf({ totalCount, estimatedItemHeight, overscan, keys: options.keys })
  const base = Virtualizer.init(props)
  const total = totalCount * estimatedItemHeight
  const virtualizer = moveViewport(base, props, 0, viewportHeight, total)
  return {
    virtualizer,
    totalCount,
    viewportHeight,
    estimatedItemHeight,
    overscan,
    scrollOffset: 0,
    ...(options.keys !== undefined ? { keys: options.keys } : {})
  }
}

/**
 * Moves the list to `scrollOffset`. Returns `model` itself while the viewport
 * remains within the current first/last visible item bounds, avoiding
 * redundant re-renders.
 *
 * @stability experimental
 * @category updates
 * @since 4.2.0
 */
export const scrolled = (model: VirtualListModel, scrollOffset: number): VirtualListModel => {
  const clamped = Math.max(0, scrollOffset)
  if (model.totalCount <= 0) return model
  const props = propsOf(model)
  const currentPlan = Virtualizer.plan(model.virtualizer, props)
  if (
    currentPlan.first !== null &&
    currentPlan.last !== null &&
    Virtualizer.within(currentPlan.first, clamped) &&
    Virtualizer.within(currentPlan.last, clamped + model.viewportHeight)
  ) {
    return model
  }
  const nextVirtualizer = moveViewport(model.virtualizer, props, clamped, model.viewportHeight, currentPlan.total)
  return {
    ...model,
    virtualizer: nextVirtualizer,
    scrollOffset: clamped
  }
}

/**
 * Records the height a row measured at, rounded to a whole number. Returns
 * `model` itself when the row already has that height.
 *
 * @stability experimental
 * @category updates
 * @since 4.2.0
 */
export const measureHeight = (model: VirtualListModel, index: number, height: number): VirtualListModel => {
  const rounded = Math.max(1, Math.round(height))
  const props = propsOf(model)
  const key = Virtualizer.sizeKey(props, index)
  if (model.virtualizer.sizes[key] === rounded) return model
  const p = Virtualizer.plan(model.virtualizer, props)
  const top = index >= 0 && index < p.count ? p.offsetOf(index) : 0
  const updated = Virtualizer.update(
    model.virtualizer,
    props,
    Virtualizer.Message.MeasuredItems({
      epoch: model.virtualizer.epoch,
      width: model.virtualizer.width || 1,
      items: [{ index, key: Virtualizer.keyOf(props, index), top, left: 0, size: rounded }]
    })
  ).model
  return { ...model, virtualizer: updated }
}

/**
 * Changes the number of rows (or replaces `keys`), such as after filtering or
 * appending. Returns `model` itself when the count is unchanged.
 *
 * @stability experimental
 * @category updates
 * @since 4.2.0
 */
export const setCount = (
  model: VirtualListModel,
  totalCount: number,
  keys?: ReadonlyArray<string> | undefined
): VirtualListModel => {
  const nextCount = keys !== undefined ? keys.length : Math.max(0, totalCount)
  if (nextCount === model.totalCount && keys === model.keys) return model
  const nextKeys = keys !== undefined ? keys : model.keys !== undefined ? model.keys.slice(0, nextCount) : undefined
  const props = propsOf({
    totalCount: nextCount,
    estimatedItemHeight: model.estimatedItemHeight,
    overscan: model.overscan,
    keys: nextKeys
  })
  const nextPlan = Virtualizer.plan(model.virtualizer, props)
  const maxOffset = Math.max(0, nextPlan.total - model.viewportHeight)
  const scrollOffset = nextCount < model.totalCount ? Math.min(model.scrollOffset, maxOffset) : model.scrollOffset
  const nextVirtualizer = moveViewport(model.virtualizer, props, scrollOffset, model.viewportHeight, nextPlan.total)
  return {
    ...model,
    totalCount: nextCount,
    scrollOffset,
    virtualizer: nextVirtualizer,
    ...(nextKeys !== undefined ? { keys: nextKeys } : {})
  }
}

/**
 * Computes the rows to render from `items` and the spacers around them using
 * `effect/ui/Virtualizer.plan`.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.0
 */
export const computeWindow = <A>(model: VirtualListModel, items: ReadonlyArray<A>): VirtualWindow<A> => {
  const count = Math.min(model.totalCount, items.length)
  if (count <= 0) {
    return { startIndex: 0, endIndex: -1, totalHeight: 0, topSpacerPx: 0, bottomSpacerPx: 0, visibleItems: [] }
  }

  const props = propsOf({
    totalCount: count,
    estimatedItemHeight: model.estimatedItemHeight,
    overscan: model.overscan,
    keys: model.keys !== undefined ? model.keys.slice(0, count) : undefined
  })
  const p = Virtualizer.plan(model.virtualizer, props)
  if (p.items.length === 0) {
    return { startIndex: 0, endIndex: -1, totalHeight: p.total, topSpacerPx: 0, bottomSpacerPx: 0, visibleItems: [] }
  }

  const visibleItems: Array<VirtualItem<A>> = []
  for (const index of p.items) {
    if (index < 0 || index >= count) continue
    const sizeKey = Virtualizer.sizeKey(props, index)
    const measured = model.virtualizer.sizes[sizeKey]
    const height = measured !== undefined && measured > 0 ? measured : Math.max(1, model.estimatedItemHeight)
    visibleItems.push({
      index,
      key: model.keys?.[index] ?? `vitem-${index}`,
      offsetY: p.offsetOf(index),
      height,
      item: items[index]!
    })
  }

  return {
    startIndex: visibleItems[0]?.index ?? 0,
    endIndex: visibleItems.at(-1)?.index ?? -1,
    totalHeight: p.total,
    topSpacerPx: p.before,
    bottomSpacerPx: p.after,
    visibleItems
  }
}
