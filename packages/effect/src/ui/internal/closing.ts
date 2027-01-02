import type * as Fiber from "../../Fiber.ts"
import type * as Kernel from "./kernel.ts"

const holds = new WeakMap<
  Kernel.Instance,
  { readonly fibers: Array<Fiber.Fiber<unknown, unknown>>; pruneAt: number }
>()

/** @internal */
export const going = (fiber: Fiber.Fiber<unknown, unknown>): boolean => fiber.pollUnsafe() === undefined

/** @internal */
export const heldBy = (
  inst: Kernel.Instance
): Array<Fiber.Fiber<unknown, unknown>> => (holds.get(inst)?.fibers ?? []).filter(going)

/** @internal */
export const hold = (
  inst: Kernel.Instance | undefined,
  fibers: ReadonlyArray<Fiber.Fiber<unknown, unknown>>
): void => {
  if (fibers.length === 0) return
  for (let at = inst; at !== undefined; at = at.parent) {
    let held = holds.get(at)
    if (held === undefined) holds.set(at, held = { fibers: [], pruneAt: 16 })
    const list = held.fibers
    for (const fiber of fibers) list.push(fiber)
    // Pruning only when the list has doubled keeps closing n instances linear.
    if (list.length >= held.pruneAt) {
      let kept = 0
      for (const fiber of list) if (going(fiber)) list[kept++] = fiber
      list.length = kept
      held.pruneAt = Math.max(16, kept * 2)
    }
  }
}
