export interface Point {
  readonly x: number
  readonly y: number
}

export interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** The pixel a reported position stands for. */
export const pixelAt = ({ x, y }: Point): Box => ({ left: x, top: y, right: x + 1, bottom: y + 1 })

// Whether a line that starts anywhere in `from` and passes anywhere in `at` meets `box` at `at` or beyond. At `scale`
// times the way from one to the other, each axis covers
// `[(1 - scale) * from.high + scale * at.low, (1 - scale) * from.low + scale * at.high]`,
// so a side of `box` bounds `scale` from below or above, whichever side of the start the box is on.
const heads = (from: Box, at: Box, box: Box): boolean => {
  let least = 1
  let most = Infinity
  const holds = (slope: number, start: number) => {
    if (slope > 0) least = Math.max(least, -start / slope)
    else if (slope < 0) most = Math.min(most, -start / slope)
    else if (start < 0) most = -Infinity
  }
  holds(from.right - at.left, box.right - from.right)
  holds(at.right - from.left, from.left - box.left)
  holds(from.bottom - at.top, box.bottom - from.bottom)
  holds(at.bottom - from.top, from.top - box.top)
  return least <= most
}

const gap = (low: number, high: number, start: number, end: number): number => Math.max(0, start - high, low - end)

const distance = (one: Box, other: Box): number =>
  Math.hypot(
    gap(one.left, one.right, other.left, other.right),
    gap(one.top, one.bottom, other.top, other.bottom)
  )

const span = (low: number, high: number): readonly [number, number] => low < high ? [low, high] : [high, low]

// The rectangle between two boxes: on each axis the space that parts them, or else the stretch they share.
const between = (one: Box, other: Box): Box => {
  const [left, right] = span(Math.max(one.left, other.left), Math.min(one.right, other.right))
  const [top, bottom] = span(Math.max(one.top, other.top), Math.min(one.bottom, other.bottom))
  return { left, top, right, bottom }
}

/**
 * How far a pointer that left `trigger` still is from `popup`, 0 in the
 * rectangle between the two, or `null` once the line from where it was over
 * the trigger no longer leads to the popup. `from` is that place: a pixel, or
 * the whole trigger when no position over it is known.
 */
export const remaining = (point: Point, from: Box, trigger: Box, popup: Box): number | null => {
  const at = pixelAt(point)
  return distance(at, between(trigger, popup)) === 0
    ? 0
    : heads(from, at, popup)
    ? distance(at, popup)
    : null
}

// Each half is a word or empty, such as `"right down"` or `" up"`.
export const activationDirection = (
  from: Box,
  to: Box,
  tolerance = 5
): string => {
  const dx = (to.left + to.right) / 2 - (from.left + from.right) / 2
  const dy = (to.top + to.bottom) / 2 - (from.top + from.bottom) / 2
  const horizontal = dx > tolerance ? "right" : dx < -tolerance ? "left" : ""
  const vertical = dy > tolerance ? "down" : dy < -tolerance ? "up" : ""
  return horizontal + " " + vertical
}
