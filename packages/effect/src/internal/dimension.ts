import { NodeInspectSymbol } from "../Inspectable.ts"
import { pipeArguments } from "../Pipeable.ts"

/**
 * Members shared by dimensions, units, and quantities, declared on the
 * prototype so instances carry only their own fields.
 *
 * @internal
 */
export abstract class Value {
  abstract toJSON(): unknown
  [NodeInspectSymbol](): unknown {
    return this.toJSON()
  }
  pipe(): unknown {
    return pipeArguments(this, arguments)
  }
}

/** @internal */
export const superscripts: ReadonlyMap<string, string> = new Map([
  ["⁰", "0"],
  ["¹", "1"],
  ["²", "2"],
  ["³", "3"],
  ["⁴", "4"],
  ["⁵", "5"],
  ["⁶", "6"],
  ["⁷", "7"],
  ["⁸", "8"],
  ["⁹", "9"],
  ["⁻", "-"]
])

/**
 * Reads an exponent written as an optional `-` and decimal digits, or
 * `undefined` when it is malformed or not a safe integer.
 *
 * @internal
 */
export const readExponent = (input: string): number | undefined => {
  if (!/^-?\d+$/.test(input)) return undefined
  const n = Number(input)
  return Number.isSafeInteger(n) ? n : undefined
}

/**
 * A slot on each interned dimension where `Quantity` caches its units.
 *
 * @internal
 */
export const unitsSlot: unique symbol = Symbol.for("effect/Dimension/units")
