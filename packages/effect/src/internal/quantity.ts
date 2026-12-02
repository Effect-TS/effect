import type * as Option from "../Option.ts"
import * as Quantity from "../Quantity.ts"

// Quantity operations for generic code that has checked the dimensions already (a schema's declaration, a
// point's scale): the same functions, typed without the compile-time dimension check

type Q = Quantity.Quantity

/** @internal */
export const sum = Quantity.sum as unknown as (self: Q, that: Q) => Q

/** @internal */
export const subtract = Quantity.subtract as unknown as (self: Q, that: Q) => Q

/** @internal */
export const convert = Quantity.convert as unknown as (self: Q, unit: Quantity.Unit) => Option.Option<Q>

/** @internal */
export const convertRounded = Quantity.convertRounded as unknown as (
  self: Q,
  unit: Quantity.Unit,
  rounding: Quantity.Rounding
) => Q
