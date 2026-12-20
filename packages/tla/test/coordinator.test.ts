import { compile, prove } from "#tla"
import { expect, it } from "vitest"
import { coordinator } from "./proofs/coordinator.ts"

it("Effect.all accounts for reentrant exits and joins every admitted worker", { timeout: 180_000 }, async () => {
  const { source, protocol } = coordinator()
  const spec = await compile({ source, fileName: "coordinator.ts" })
  const proof = await prove({ ...spec, protocol, workers: 1 })
  expect(proof.missingProofCount).toBe(0)
  expect(proof.omittedProofCount).toBe(0)
  const goals = proof.obligations.map((o) => o.text.split("PROVE").at(-1)!.replace(/\s+/g, " "))
  expect(goals.some((goal) => goal.includes("Inv => remaining \\in Nat"))).toBe(true)
  expect(goals.some((goal) => goal.includes("~complete =>") && !goal.includes("cancellable"))).toBe(true)
  expect(goals.some((goal) => goal.includes("=> joined"))).toBe(true)
  expect(goals.some((goal) => goal.includes("complete <=>"))).toBe(true)
  for (const [name, contract] of Object.entries(protocol.actions)) {
    const action = goals.filter((goal) => goal.includes("Inv /\\ " + name + " =>"))
    expect(action.some((goal) => goal.includes("remaining' < remaining"))).toBe(true)
    expect(action.some((goal) => goal.includes(contract.ensures + "'") && goal.includes("UNCHANGED"))).toBe(true)
  }
  expect(proof.obligations.filter((o) => o.status !== "proved" && o.status !== "trivial")).toEqual([])
})
