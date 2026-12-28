import * as Predicate from "../../Predicate.ts"
import type * as Test from "../Test.ts"

export const TypeId = "~effect/testing/Test/Spec"

export const isSpec = (u: unknown): u is Test.Spec.Any => Predicate.hasProperty(u, TypeId)

// A NaN limit would make every termination comparison false.
export const normalizeCount = (count: number, minimum: number): number =>
  Number.isNaN(count) ? minimum : Math.max(minimum, Math.floor(count))
