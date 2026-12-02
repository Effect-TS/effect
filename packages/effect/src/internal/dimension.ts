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

// Characters a name cannot hold: whitespace, and those of the dimension syntax
// Not marked internal: public declarations of Dimension and Quantity refer to it
export type Reserved =
  | " "
  | "\t"
  | "\n"
  | "\v"
  | "\f"
  | "\r"
  | "\u00A0"
  | "\u1680"
  | "\u2000"
  | "\u2001"
  | "\u2002"
  | "\u2003"
  | "\u2004"
  | "\u2005"
  | "\u2006"
  | "\u2007"
  | "\u2008"
  | "\u2009"
  | "\u200A"
  | "\u2028"
  | "\u2029"
  | "\u202F"
  | "\u205F"
  | "\u3000"
  | "\uFEFF"
  | "·"
  | "*"
  | "/"
  | "^"
  | "("
  | ")"
  | "⁰"
  | "¹"
  | "²"
  | "³"
  | "⁴"
  | "⁵"
  | "⁶"
  | "⁷"
  | "⁸"
  | "⁹"
  | "⁻"

// 16 digits or more: past what a safe integer always holds
// Not marked internal: public declarations of Dimension and Quantity refer to it
export type TooLong<S extends string> = S extends `-${infer R}` ? TooLong<R>
  : S extends
    `${infer _0}${infer _1}${infer _2}${infer _3}${infer _4}${infer _5}${infer _6}${infer _7}${infer _8}${infer _9}${infer _10}${infer _11}${infer _12}${infer _13}${infer _14}${infer _15}${infer _Rest}` ?
    true
  : false
