import * as Schema from "../../Schema.ts"
import * as Recipe from "./checkRecipe.ts"
import { isRedactable } from "./inspection.ts"

export const relative = (path: string) =>
  !/[:\\\0]/.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..")

const fields = {
  file: Schema.String.check(Schema.makeFilter(relative)),
  id: Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/)),
  kind: Schema.Literals(["property", "model"]),
  name: Schema.optionalKey(Schema.NonEmptyString),
  revision: Schema.optionalKey(Schema.String)
}

export const Case = Schema.Union([
  Schema.TaggedStruct("Recipe", {
    ...fields,
    recipe: Schema.String.check(Schema.makeFilter((text) => typeof Recipe.decode(text) !== "string")),
    inputHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/))
  }),
  Schema.TaggedStruct("Example", { ...fields, example: Schema.Json })
])
export type Case = typeof Case.Type
export const Cases = Schema.Array(Case).check(Schema.isMaxLength(256))

// Validate before serializing. In particular never coerce unsupported values
// into null, skip undefined fields, or invoke an application's toJSON.
export const canonical = (value: unknown): string => {
  let remaining = 65536
  const visit = (v: unknown, depth: number): string => {
    if (--remaining < 0 || depth > 32) throw new Error("regression value exceeds structural limits")
    if (
      v === null || typeof v === "string" || typeof v === "boolean" ||
      (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0))
    ) return JSON.stringify(v)
    if (typeof v !== "object" || isRedactable(v)) throw new Error("expected portable regression JSON")
    const field = (key: string) => {
      const descriptor = Object.getOwnPropertyDescriptor(v, key)
      if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("invalid regression field")
      return visit(descriptor.value, depth + 1)
    }
    const keys = Reflect.ownKeys(v)
    if (Array.isArray(v)) {
      if (keys.length !== v.length + 1 || v.length > remaining) throw new Error("invalid regression array")
      return "[" + Array.from({ length: v.length }, (_, i) => field(String(i))).join(",") + "]"
    }
    const proto = Object.getPrototypeOf(v)
    if (proto !== null && proto !== Object.prototype) throw new Error("expected plain regression data")
    if (keys.length !== Object.keys(v).length) throw new Error("unsupported regression key")
    return "{" + Object.keys(v).sort().map((key) => JSON.stringify(key) + ":" + field(key)).join(",") + "}"
  }
  return visit(value, 0)
}
