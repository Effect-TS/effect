// Swipe pieces shared by Drawer, Toast and Swipe.
import * as Schema from "../../../Schema.ts"
import { followPointer, onPath } from "./dom.ts"

export const SwipeDirection = Schema.Literals(["up", "down", "left", "right"])

export type SwipeDirection = typeof SwipeDirection.Type

export const SwipeVelocityType = Schema.Literals(["release", "average"])

export type SwipeVelocityType = typeof SwipeVelocityType.Type

export const SwipeResistance = Schema.Struct({
  stiffness: Schema.Number,
  limit: Schema.Number
})

export type SwipeResistance = typeof SwipeResistance.Type

export const SwipeOptions = Schema.Struct({
  directions: Schema.Array(SwipeDirection),
  distance: Schema.optional(Schema.Number),
  velocity: Schema.optional(Schema.Number),
  lock: Schema.optional(Schema.Number),
  velocityType: Schema.optional(SwipeVelocityType),
  resistance: Schema.optional(SwipeResistance)
})

export type SwipeOptions = typeof SwipeOptions.Type

// A release this fast, in px/ms, after this many px dismisses.
export const fastSwipeVelocity = 0.5
export const minSwipeThreshold = 10
// The px a pointer moves before a swipe picks its axis.
export const axisLockSlop = 6
// The shortest duration, in ms, a drag's average speed divides by.
export const minVelocityDuration = 50
const minSampleDuration = 4
const maxSampleAge = 80
const minSampleDistance = 1

export const ignoreAttribute = "data-swipe-ignore"

// What a swipe can't start from.
export const noSwipe = "[" + ignoreAttribute +
  "],button,a,input,select,textarea,label,summary,[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option]"

export const isHorizontal = (direction: SwipeDirection): boolean => direction === "left" || direction === "right"

export const displacement = (
  direction: SwipeDirection,
  x: number,
  y: number
): number =>
  direction === "up"
    ? -y
    : direction === "down"
    ? y
    : direction === "left"
    ? -x
    : x

// Movement in a direction that isn't allowed resists.
export const damp = (delta: number, allowed: boolean): number =>
  allowed ? delta : Math.sign(delta) * Math.abs(delta) ** 0.5

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Frozen {
  readonly held: Point
  readonly thaw: () => void
}

const middleOf = (element: HTMLElement): Point => {
  const { height, left, top, width } = element.getBoundingClientRect()
  return { x: left + width / 2, y: top + height / 2 }
}

// Stops a running transition. `held` is how far from its place it had the
// element, for the swipe to go on from there until `thaw`.
export const freeze = (element: HTMLElement): Frozen => {
  const { transition } = element.style
  const shown = middleOf(element)
  element.style.transition = "none"
  const place = middleOf(element)
  return {
    held: { x: shown.x - place.x, y: shown.y - place.y },
    thaw: () => {
      element.style.transition = transition
    }
  }
}

interface Sample extends Point {
  readonly time: number
}

// Some Android devices send a stationary move just before the release, so a
// sample that didn't move doesn't replace the last one that did.
export interface Velocity {
  sample: Sample | null
  stationary: boolean
  x: number
  y: number
}

export const velocity = (): Velocity => ({
  sample: null,
  stationary: false,
  x: 0,
  y: 0
})

export const record = (state: Velocity, offset: Point, time: number): void => {
  if (!Number.isFinite(time) || time <= 0) return
  const last = state.sample
  if (last !== null && time > last.time) {
    const stationary = Math.abs(offset.x - last.x) < minSampleDistance &&
      Math.abs(offset.y - last.y) < minSampleDistance
    const skip = stationary && !state.stationary
    state.stationary = stationary
    if (skip) return
    const duration = Math.max(time - last.time, minSampleDuration)
    state.x = (offset.x - last.x) / duration
    state.y = (offset.y - last.y) / duration
  }
  state.sample = { x: offset.x, y: offset.y, time }
}

export const releaseVelocity = (
  state: Velocity,
  offset: Point,
  time: number
): Point => {
  const last = state.sample
  if (last === null || !Number.isFinite(time) || time < last.time) {
    return { x: state.x, y: state.y }
  }
  const age = time - last.time
  if (age > maxSampleAge) return { x: 0, y: 0 }
  const duration = Math.max(age, minSampleDuration)
  const dx = offset.x - last.x
  const dy = offset.y - last.y
  return {
    x: Math.abs(dx) >= minSampleDistance ? dx / duration : state.x,
    y: Math.abs(dy) >= minSampleDistance ? dy / duration : state.y
  }
}

// The `touch-action` that leaves the browser the pan along the axis no
// direction uses. None with no directions.
export const touchActionOf = (
  directions: ReadonlyArray<SwipeDirection>
): "none" | "pan-x" | "pan-y" | undefined => {
  const horizontal = directions.some(isHorizontal)
  const vertical = !directions.every(isHorizontal)
  return horizontal
    ? (vertical ? "none" : "pan-y")
    : vertical
    ? "pan-x"
    : undefined
}

export type SwipeReport = (
  event:
    | { readonly _tag: "StartedSwipe" }
    | {
      readonly _tag: "EndedSwipe"
      readonly dismissed: boolean
      readonly direction: SwipeDirection
    }
) => void

// Tracks swipes until the returned cleanup runs. Dismissal leaves movement
// and data-swipe-direction on the node so an exit can continue from release.
export const swipe = (
  node: HTMLElement,
  movementX: string,
  movementY: string,
  report: SwipeReport,
  {
    directions,
    distance = 40,
    lock = axisLockSlop,
    resistance,
    velocity: fast = fastSwipeVelocity,
    velocityType
  }: SwipeOptions
): () => void => {
  if (directions.length === 0) return () => {}
  let stop: (() => void) | undefined
  const onPointerDown = (down: PointerEvent) => {
    if (
      stop !== undefined || down.button !== 0 ||
      onPath(down, node, noSwipe)
    ) return
    const samples = velocity()
    record(samples, { x: 0, y: 0 }, down.timeStamp)
    let horizontal: boolean | undefined
    let point = { x: 0, y: 0 }
    let along = 0
    // The way toward a dismissal: where it last turned by more than `lock` px,
    // the same as it takes to start, and whether it went back from there.
    let turn = 0
    let back = false
    let frozen: Frozen | undefined
    const directionOf = (delta: number): SwipeDirection =>
      horizontal
        ? (delta < 0 ? "left" : "right")
        : (delta < 0 ? "up" : "down")
    const move = (moved: PointerEvent) => {
      point = {
        x: moved.clientX - down.clientX,
        y: moved.clientY - down.clientY
      }
      record(samples, point, moved.timeStamp)
      if (horizontal === undefined) {
        const travel = Math.max(Math.abs(point.x), Math.abs(point.y))
        if (travel === 0 || travel < lock) return
        horizontal = Math.abs(point.x) >= Math.abs(point.y)
        if (!directions.some((d) => isHorizontal(d) === horizontal)) {
          return stop?.()
        }
        frozen = freeze(node)
        report({ _tag: "StartedSwipe" })
      }
      const delta = horizontal ? point.x : point.y
      const allowed = directions.includes(directionOf(delta))
      along = allowed || resistance === undefined
        ? damp(delta, allowed)
        : delta === 0
        ? 0
        : delta / (resistance.stiffness + Math.abs(delta) / resistance.limit)
      const gone = allowed ? Math.abs(along) : 0
      if ((back ? gone - turn : turn - gone) > Math.max(lock, minSampleDistance)) {
        back = !back
        turn = gone
      } else turn = back ? Math.min(turn, gone) : Math.max(turn, gone)
      const { x, y } = frozen!.held
      node.style.setProperty(movementX, x + (horizontal ? along : 0) + "px")
      node.style.setProperty(movementY, y + (horizontal ? 0 : along) + "px")
    }
    const unfollow = followPointer(node, down.pointerId, move, (ended) => {
      if (frozen === undefined) return stop?.()
      // A move with no button down is a lift. Anything else cancels.
      const released = ended.type === "pointerup" ||
        ended.type === "pointermove"
      if (ended.type === "pointerup") move(ended as PointerEvent)
      stop?.()
      const direction = directionOf(horizontal ? point.x : point.y)
      const moved = Math.abs(along)
      let fastEnough = false
      if (velocityType === "average") {
        const duration = ended.timeStamp - down.timeStamp
        fastEnough = duration > 0 &&
          moved / Math.max(duration, minVelocityDuration) >= fast
      } else if (moved >= minSwipeThreshold) {
        const last = releaseVelocity(samples, point, ended.timeStamp)
        fastEnough = displacement(direction, last.x, last.y) >= fast
      }
      const dismissed = released && !back && directions.includes(direction) &&
        (moved >= distance || fastEnough)
      if (dismissed) node.setAttribute("data-swipe-direction", direction)
      else {
        node.style.removeProperty(movementX)
        node.style.removeProperty(movementY)
      }
      report({ _tag: "EndedSwipe", dismissed, direction })
    })
    stop = () => {
      unfollow()
      frozen?.thaw()
      frozen = stop = undefined
    }
  }
  node.addEventListener("pointerdown", onPointerDown)
  return () => {
    node.removeEventListener("pointerdown", onPointerDown)
    stop?.()
  }
}
