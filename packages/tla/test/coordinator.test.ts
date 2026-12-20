import { compile, prove } from "#tla"
import { expect, it } from "vitest"
import { coordinator, coordinatorSourceNodes, hasMapperTerminalGuard } from "./proofs/coordinator.ts"
import { forEachMapperProof } from "./proofs/foreach.ts"
import { reachableViolations } from "./proofs/horn.ts"
import { safety } from "./proofs/safety.ts"

it(
  "Effect.all preserves admission, joining and failure accounting under reentrant exits",
  { timeout: 180_000 },
  async () => {
    const source = safety(coordinatorSourceNodes())
    expect(
      await reachableViolations(source, ["startsOnce", "joins", "stopsStarting", "result", "capacity", "singleFork"])
    ).toEqual([])
    const spec = await compile({ source, fileName: "safety.ts" })
    const proof = await prove({ ...spec, workers: 1 })
    expect(proof.missingProofCount + proof.omittedProofCount).toBe(0)
    expect(proof.obligations.filter((o) => o.status !== "proved" && o.status !== "trivial")).toEqual([])
  }
)

it(
  "Effect.all pump accounts for reentrant exits and joins every admitted worker",
  { timeout: 180_000 },
  async (context) => {
    const nodes = coordinatorSourceNodes()
    if (nodes.kind !== "pump") return context.skip("This coordinator has no pump")
    const { source, protocol } = coordinator(nodes)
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
  }
)

it(
  "Effect.forEach accounts for a mapper that fails a sibling before returning an effect",
  { timeout: 180_000 },
  async () => {
    const source = forEachMapperProof(coordinatorSourceNodes())
    const spec = await compile({ source, fileName: "foreach.ts" })
    const proof = await prove({ ...spec, workers: 1 })
    const missing = proof.missingProofCount + proof.omittedProofCount
    const unproved = proof.obligations.filter((o) => o.status !== "proved" && o.status !== "trivial")
    if (hasMapperTerminalGuard(coordinatorSourceNodes())) {
      expect(missing).toBe(0)
      expect(unproved).toEqual([])
    } else {
      expect(missing + unproved.length).toBeGreaterThan(0)
    }
  }
)
