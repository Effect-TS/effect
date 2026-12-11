/** @internal */
export type InlineCheckSpec =
  | { readonly _tag: "minLength"; readonly min: number }
  | { readonly _tag: "maxLength"; readonly max: number }
  | { readonly _tag: "length"; readonly exact: number }
  | { readonly _tag: "lengthBetween"; readonly min: number; readonly max: number }
  | { readonly _tag: "pattern"; readonly regExp: globalThis.RegExp }
  | { readonly _tag: "startsWith"; readonly prefix: string }
  | { readonly _tag: "endsWith"; readonly suffix: string }
  | { readonly _tag: "includes"; readonly search: string }
  | { readonly _tag: "trimmed" }
  | { readonly _tag: "lowercased" }
  | { readonly _tag: "uppercased" }
  | { readonly _tag: "int" }
  | { readonly _tag: "int32" }
  | { readonly _tag: "uint32" }
  | { readonly _tag: "finite" }
  | { readonly _tag: "gt"; readonly value: number }
  | { readonly _tag: "gte"; readonly value: number }
  | { readonly _tag: "lt"; readonly value: number }
  | { readonly _tag: "lte"; readonly value: number }
  | {
    readonly _tag: "between"
    readonly min: number
    readonly max: number
    readonly exclusiveMin?: boolean | undefined
    readonly exclusiveMax?: boolean | undefined
  }
  | {
    readonly _tag: "predicate"
    readonly fn: (value: any) => boolean
    readonly numeric?:
      | { readonly op: "gt"; readonly value: number }
      | { readonly op: "gte"; readonly value: number }
      | { readonly op: "lt"; readonly value: number }
      | { readonly op: "lte"; readonly value: number }
      | {
        readonly op: "between"
        readonly min: number
        readonly max: number
        readonly exclusiveMin?: boolean | undefined
        readonly exclusiveMax?: boolean | undefined
      }
      | undefined
  }

const inlineSpecSymbol = Symbol.for("effect/schema/InlineCheckSpec")

/** @internal */
export function registerCheckInlineSpec(run: Function, spec: InlineCheckSpec): void {
  ;(run as any)[inlineSpecSymbol] = spec
}

/** @internal */
export function getCheckInlineSpec(run: Function): InlineCheckSpec | undefined {
  return (run as any)[inlineSpecSymbol]
}
