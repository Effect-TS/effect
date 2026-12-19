import { checkRefinement, type Model } from "@effect/tla"
import { describe, expect, it } from "vitest"

type Concrete = { readonly value: 0 | 1 | 2; readonly log: number }
type Abstract = { readonly value: 0 | 1 | 2 }
type Action = "increment" | "log"

const concrete: Model<Concrete, Action> = {
  initial: [{ value: 0, log: 0 }],
  key: (state: Concrete) => `${state.value}:${state.log}`,
  actions: [
    (state: Concrete) =>
      state.value < 2
        ? [{ action: "increment" as const, state: { value: (state.value + 1) as 1 | 2, log: state.log } }]
        : [],
    (state: Concrete) =>
      state.log < 1
        ? [{ action: "log" as const, state: { value: state.value, log: 1 } }]
        : []
  ]
}

const contract = {
  initial: (state: Abstract) => state.value === 0,
  step: (before: Abstract, action: Action, after: Abstract) =>
    action === "increment" ? after.value === before.value + 1 : after.value === before.value
}

describe("checkRefinement", () => {
  it("allows concrete stuttering steps", () => {
    const result = checkRefinement({
      concrete,
      contract,
      mapState: (state) => ({ value: state.value }),
      mapAction: (action) => action,
      abstractKey: (state) => String(state.value),
      bounds: { maxStates: 20 }
    })

    expect(result.status).toBe("proved")
    expect(result.statesExplored).toBe(6)
  })

  it("reports a concrete transition outside the contract", () => {
    const result = checkRefinement({
      concrete: {
        ...concrete,
        actions: [
          (state: Concrete) => [{ action: "increment" as const, state: { value: 2 as const, log: state.log } }]
        ]
      },
      contract,
      mapState: (state) => ({ value: state.value }),
      mapAction: (action) => action,
      abstractKey: (state) => String(state.value)
    })

    expect(result.status).toBe("failed")
    expect(result.counterexample?.reason).toContain("outside the abstract contract")
  })

  it("marks unresolved lemmas as conditional", () => {
    const result = checkRefinement({
      concrete,
      contract,
      mapState: (state) => ({ value: state.value }),
      mapAction: (action) => action,
      abstractKey: (state) => String(state.value),
      lemmas: [{ id: "runtime-step", holds: () => true }]
    })

    expect(result.status).toBe("conditional")
    expect(result.assumptions).toEqual([{ id: "runtime-step", status: "assumed" }])
  })

  it("reports an incomplete bounded exploration", () => {
    const result = checkRefinement({
      concrete,
      contract,
      mapState: (state) => ({ value: state.value }),
      mapAction: (action) => action,
      abstractKey: (state) => String(state.value),
      bounds: { maxStates: 1 }
    })

    expect(result.status).toBe("inconclusive")
  })
})
