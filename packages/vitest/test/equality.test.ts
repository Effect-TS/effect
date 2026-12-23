import { addEqualityTesters, describe, expect, it } from "@effect/vitest"
import { Chunk, Equal, HashMap, HashSet, Option, Redacted } from "effect"

addEqualityTesters()

describe("addEqualityTesters", () => {
  it("compares HashSet values with Equal equality", () => {
    const set = HashSet.make("a")
    expect(set).toEqual(HashSet.make("a"))
    expect(Equal.equals(set, HashSet.make("a"))).toBe(true)
    expect(set).toEqual(HashSet.make("a"))
  })

  it("compares HashMap values made with mutate with Equal equality", () => {
    const map = HashMap.mutate(HashMap.empty<string, number>(), (draft) => {
      HashMap.set(draft, "a", 1)
    })
    expect(Equal.equals(map, HashMap.make(["a", 1]))).toBe(true)
    expect(map).toEqual(HashMap.make(["a", 1]))
  })

  it("compares nested and unordered Equal values", () => {
    expect({ map: HashMap.make(["a", 1]) }).toEqual({ map: HashMap.make(["a", 1]) })
    expect([HashSet.make("a")]).toEqual([HashSet.make("a")])
    expect(HashMap.make(["a", 1], ["b", 2])).toEqual(HashMap.make(["b", 2], ["a", 1]))
  })

  it("keeps asymmetric matchers inside Equal values", () => {
    expect(Option.some({ a: 1, b: 2 })).toEqual(Option.some(expect.objectContaining({ a: 1 })))
    expect(HashMap.make(["a", { a: 1, b: 2 }])).toEqual(
      HashMap.make(["a", expect.objectContaining({ a: 1 })])
    )
    expect(Option.some(1)).toEqual(Option.some(expect.any(Number)))
  })

  it("keeps asymmetric matchers working after comparing the same Equal value", () => {
    const map = HashMap.make(["a", { a: 1, b: 2 }])
    expect(map).toEqual(HashMap.make(["a", { b: 2, a: 1 }]))
    expect(map).toEqual(HashMap.make(["a", expect.objectContaining({ a: 1 })]))
    expect(map).not.toEqual(HashMap.make(["a", { a: 9 }]))
    expect(map).toEqual(HashMap.make(["a", expect.objectContaining({ a: 1 })]))
    expect([map]).toContainEqual(HashMap.make(["a", expect.objectContaining({ a: 1 })]))

    const chunk = Chunk.make(HashMap.make(["a", { a: 1, b: 2 }]))
    expect(chunk).toEqual(Chunk.make(HashMap.make(["a", { b: 2, a: 1 }])))
    expect(chunk).toEqual(Chunk.make(HashMap.make(["a", expect.objectContaining({ a: 1 })])))
  })

  it("falls back to Vitest's matchers when Equal.equals returns false", () => {
    expect(Option.some({ a: 1, b: 2 })).toMatchObject(Option.some({ a: 1 }))
  })

  it("keeps asymmetric matchers behind getters and Redacted values", () => {
    const expected = Option.some(
      Object.defineProperty({}, "a", { enumerable: true, get: () => expect.any(Number) })
    )
    expect(Option.some({ a: 1 })).toEqual(expected)
    expect(Redacted.make(1)).toEqual(Redacted.make(expect.any(Number)))
  })

  it("keeps unequal Equal values unequal", () => {
    expect(HashMap.make(["a", 1])).not.toEqual(HashMap.make(["a", 2]))
    expect(HashMap.make(["a", 1])).not.toEqual(HashMap.make(["b", 1]))
    expect(HashSet.make("a")).not.toEqual(HashSet.make("b"))
    expect(Option.some(1)).not.toEqual(Option.none())
  })

  it("leaves values without Equal to Vitest's comparison", () => {
    expect({ a: 1, b: [2] }).toEqual({ a: 1, b: [2] })
    expect(new Map([["a", 1]])).toEqual(new Map([["a", 1]]))
    expect(HashMap.make(["a", 1])).not.toEqual({ a: 1 })
  })
})
