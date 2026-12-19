import { describe, expect, it } from "vitest"
import { type Problem, replay, select, verify } from "./harness.ts"
import { TraceIndex } from "./traces.ts"

const driver = `
import { charge } from "./client.ts"
let amount = 0
let receipt = 0
export const buy = (quantity: 1|2) => {
  if (amount !== 0) return
  amount = quantity
  receipt = charge(quantity)
}
export const positive = () => amount === 0 || receipt > 0
`
const files = { "client.ts": "import { price } from \"./price.ts\"; export const charge = (n:number) => price(n) + 1" }
const contract = "export const price = (n:number) => n * 2"
const problem: Problem = {
  driver,
  files,
  invariants: ["positive"],
  witnesses: [["buy(1)"], ["buy(2)"]],
  boundaries: { "price.ts": { contract } }
}
const replace = (implementation: string) =>
  verify({ ...problem, boundaries: { "price.ts": { contract, implementation } } })

describe("source verification", () => {
  it("retains exact declaration text and rejects missing bindings", () => {
    const body = "export const original = ( n: number ) => n + 1"
    expect(select("const other=0\n" + body, ["original"])).toBe(body)
    expect(() => select(body, ["missing"])).toThrow("missing")
  })
  it("marks the imported contract conditional", async () => {
    const result = await verify(problem)
    expect(result.status).toBe("conditional")
    expect(result.runs[0].states).toBe(3)
  })
  it("checks a concrete dependency in the same caller", async () => {
    const result = await replace("export const price = (n:number) => n + n")
    expect(result.status).toBe("checked")
    expect(result.discharged).toEqual(["price.ts"])
    expect(result.runs[0].fingerprint).not.toBe(result.runs[1].fingerprint)
  })
  it("detects a changed receipt even though both prices are positive", async () => {
    const result = await replace("export const price = (n:number) => n + 1")
    expect(result.status).toBe("failed")
    expect(result.difference?.trace).toEqual(["buy(2)"])
  })
  it("reports the action that violates the caller invariant", async () => {
    const result = await verify({ ...problem, files: { "client.ts": files["client.ts"].replace("+ 1", "- 3") } })
    expect(result.status).toBe("failed")
    expect(result.runs[0].trace).toEqual(["buy(1)"])
  })
  it("rejects a missing invariant", async () => {
    await expect(verify({ ...problem, invariants: ["other"] })).rejects.toThrow("missing invariant")
  })
  it("rejects a vacuous run", async () => {
    const result = await verify({ ...problem, witnesses: [["buy(3)"]] })
    expect(result.status).toBe("inconclusive")
  })
})

it("checks an independent provider lemma and detects stale evidence", async () => {
  const lemma: Problem = {
    driver: `
      import { price } from "./price.ts"
      let amount = 0
      let cost = 0
      export const quote = (n:1|2|3) => {amount=n;cost=price(n)}
      export const exact = () => cost === 2*amount
    `,
    files: {},
    invariants: ["exact"],
    witnesses: [["quote(3)"]]
  }
  const client = {
    ...problem,
    boundaries: { "price.ts": { contract, implementation: "export const price = (n:number) => n+n", lemma } }
  }
  const evidence = await verify(client)
  expect(evidence.status).toBe("checked")
  expect(evidence.lemmas[0].evidence.runs[1].states).toBe(4)
  await expect(replay(problem, evidence)).rejects.toThrow("does not match")
})

it("rejects ambiguous module bindings before compiling", async () => {
  await expect(verify({ ...problem, files: { ...files, "price.ts": contract } })).rejects.toThrow("Duplicate binding")
})

it("propagates an unresolved dependency from a provider proof", async () => {
  const lemma: Problem = {
    ...problem,
    boundaries: { "tax.ts": { contract: "export const tax = () => 0" } },
    files: {
      "client.ts":
        "import {price} from \"./price.ts\"; import {tax} from \"./tax.ts\"; export const charge = (n:number) => price(n) + tax()"
    }
  }
  const result = await verify({ ...problem, boundaries: { "price.ts": { contract, implementation: contract, lemma } } })
  expect(result.status).toBe("conditional")
  expect(result.lemmas[0].evidence.status).toBe("conditional")
})

it("keeps different histories distinct when their visible state coincides", () => {
  const state = (fingerprint: bigint, value: number) => ({
    fingerprint,
    level: 1,
    getAlias: () => ({ value }),
    getRecord: () => ({ value })
  })
  const action = (name: string) => ({ name, label: name, signature: name })
  const initial = state(0n, 0)
  const left = state(1n, 1)
  const right = state(2n, 1)
  const end = state(3n, 2)
  const contract = new TraceIndex()
  contract.addInitialState(initial)
  contract.addStep(initial, left, action("left"))
  contract.addStep(initial, right, action("right"))
  contract.addStep(right, end, action("finish"))
  expect(contract.reaches(["left", "finish"])).toBe(false)
  expect(contract.reaches(["right", "finish"])).toBe(true)

  const actual = new TraceIndex()
  actual.addInitialState(initial)
  actual.addStep(initial, left, action("right"))
  actual.addStep(initial, left, action("left"))
  actual.addStep(left, end, action("finish"))
  expect(actual.compare(contract, new Set())?.trace).toEqual(["left", "finish"])
})
