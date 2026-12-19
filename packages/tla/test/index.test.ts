import { type Problem, replay, select, verify } from "@effect/tla"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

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

it(
  "checks Effect.all through runFork and detects broken interruption and suspension",
  { timeout: 180_000 },
  async () => {
    const { run } = await import("../examples/all.ts")
    const { result, control, suspend } = await run()
    expect(result.status).toBe("checked")
    expect(result.assumptions).toEqual([])
    expect(result.runs.every((run) => run.missing.length === 0)).toBe(true)
    expect(control.runs[0].trace).toEqual(["start(FALSE,FALSE)", "finish(0,TRUE)"])
    expect(suspend.runs[0].trace).toEqual(["start(FALSE,FALSE)"])
  }
)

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

it(
  "covers the FIFO host schedules with the default scheduler and detects dropped continuations",
  { timeout: 180_000 },
  async () => {
    const { scheduled } = await import("../examples/scheduled.ts")
    const { scheduling, schedules, dropped } = await scheduled()
    expect(schedules).toBe(37)
    expect(scheduling.status).toBe("conditional")
    expect(scheduling.runs[0].status).toBe("checked")
    expect(scheduling.assumptions.map((a) => a.path)).toEqual(["immediates.ts"])
    expect(scheduling.runs[0].missing).toEqual([])
    expect(dropped.runs[0].trace).toEqual(["start", "finish(0,FALSE)", "step"])
  }
)

it("delivers immediates in order and skips cancelled handles inside the checker", async () => {
  const result = await verify({
    files: { "immediates.ts": readFileSync(new URL("../examples/immediates.model", import.meta.url), "utf8") },
    driver: `
      import {dispatch,pending} from "./immediates.ts"
      let count = 0
      let index = 0
      export const start = () => {
        if (index) return
        index++
        globalThis.setImmediate((value) => {count = value},1)
        const id = globalThis.setImmediate(() => {count = 99})
        globalThis.setImmediate(() => {count *= 2})
        globalThis.clearImmediate(id)
        globalThis.clearImmediate(id)
      }
      export const step = () => {
        if (pending()) {
          index++
          dispatch()
        }
      }
      export const ordered = ():boolean => index === 0 || (pending() === 3-index && count === index-1)
    `,
    invariants: ["ordered"],
    witnesses: [["start", "step", "step"]]
  })
  expect(result.status).toBe("checked")
})
