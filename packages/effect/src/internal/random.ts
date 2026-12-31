import * as Context from "../Context.ts"
import type { Random as RandomService } from "../Random.ts"

/** @internal */
export const Random: Context.Reference<RandomService> = Context.Reference<RandomService>("effect/Random", {
  defaultValue: () => ({
    nextIntUnsafe() {
      // The safe integers need 54 random bits, more than one draw has, so take 27 from each of two draws.
      // Adding the minimum before the low bits keeps every step exact. The largest sum is 2^53, hence the clamp.
      return Math.min(
        Math.floor(Math.random() * 0x8000000) * 0x8000000 +
          Number.MIN_SAFE_INTEGER +
          Math.floor(Math.random() * 0x8000000),
        Number.MAX_SAFE_INTEGER
      )
    },
    nextDoubleUnsafe() {
      return Math.random()
    }
  })
})

/** @internal */
export const nextBetween = (min: number, max: number, draw: number): number => {
  const value = draw * (max - min) + min
  if (value !== max || min >= max || !Number.isFinite(max)) {
    return value
  }
  // Rounding can reach the excluded endpoint even for a draw below 1.
  // Return its immediate predecessor, which is at least min for finite min < max.
  if (max === 0) {
    return -Number.MIN_VALUE
  }
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, max)
  const bits = view.getBigUint64(0)
  view.setBigUint64(0, max > 0 ? bits - BigInt(1) : bits + BigInt(1))
  return view.getFloat64(0)
}
