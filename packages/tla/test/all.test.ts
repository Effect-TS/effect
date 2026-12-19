import { describe, expect, it } from "vitest"
import { proofs } from "./proofs/cases.ts"
import { verify } from "./proofs/verify.ts"

describe("Effect.all", () => {
  it("respects concurrency, interruption, cleanup and result collection", { timeout: 180_000 }, async () => {
    const result = await verify(proofs.all)
    expect(result.histories).toBe(92)
    expect(result).toMatchObject({ status: "checked", assumptions: [], missing: [] })

    expect(await verify(proofs.all, "interrupt")).toMatchObject({
      status: "failed",
      reason: "interruptsSiblings",
      trace: ["start(FALSE,FALSE)", "finish(0,TRUE)"]
    })
    expect(await verify(proofs.all, "suspend")).toMatchObject({
      status: "failed",
      reason: "bounded",
      trace: ["start(FALSE,FALSE)"]
    })
  })

  it("handles every required FIFO schedule with the default scheduler", { timeout: 180_000 }, async () => {
    const scheduling = await verify(proofs.scheduled)
    expect(scheduling.histories).toBe(37)
    expect(scheduling).toMatchObject({ status: "conditional", assumptions: ["immediates.ts"], missing: [] })

    expect(await verify(proofs.scheduled, "drop")).toMatchObject({
      status: "failed",
      reason: "childExits",
      trace: ["start", "finish(0,FALSE)", "step"]
    })
  })

  it.each(
    [
      ["collections", 12],
      ["mixed", 70],
      ["causes", 28]
    ] as const
  )("checks all histories for %s", { timeout: 180_000 }, async (name, histories) => {
    expect(await verify(proofs[name])).toMatchObject({ status: "checked", histories, missing: [] })
  })

  // These are violations in the unmodified checkout. Require the precise
  // witness here and keep verify:all red until the underlying issues are fixed.
  it.each(
    [
      ["reentrantStart", "stopsStarting", "start(FALSE,FALSE)"],
      ["reentrantJoin", "joins", "start(FALSE,FALSE)"],
      ["symbol", "ownSymbolFields", "start(1)"]
    ] as const
  )("reproduces the %s counterexample", { timeout: 180_000 }, async (name, reason, step) => {
    expect(await verify(proofs[name])).toMatchObject({ status: "failed", reason, trace: [step], messages: [] })
  })
})
