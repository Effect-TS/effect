import assert from "node:assert/strict"
import * as v from "valibot"
import { fixture } from "./fixtures.mts"

const benchmark = (name: string, run: () => v.GenericSchema) => () => {
  const test = fixture(name)
  return {
    run,
    validate(schema: v.GenericSchema) {
      assert.deepEqual(v.parse(schema, test.input(0)), test.output(0))
      assert.equal(v.safeParse(schema, test.invalid).success, false)
    }
  }
}

export const literal = benchmark("literal", () => v.literal(0))

// Both libraries receive an already constructed element schema here.
const element = v.number()
export const array = benchmark("array", () => v.array(element))

export const object2 = benchmark("object-2", () => v.object({ name: v.string(), age: v.number() }))

export const checked = benchmark("checked", () => v.pipe(v.number(), v.minValue(0)))

export const composed = benchmark("composed", () =>
  v.object({
    endpoint: v.literal(0),
    name: v.pipe(v.string(), v.minLength(1)),
    items: v.array(v.object({
      sku: v.pipe(v.string(), v.minLength(1)),
      quantity: v.pipe(v.number(), v.minValue(1))
    })),
    note: v.exactOptional(v.string()),
    status: v.picklist(["open", "closed"])
  }))

export const union8 = benchmark("union-8", () =>
  v.union(Array.from({ length: 8 }, (_, member) =>
    v.object({
      kind: v.literal(member),
      value: v.string()
    }))))
