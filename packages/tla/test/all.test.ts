import { describe, expect, it } from "vitest"
import { verifyAll } from "./proofs/all.ts"
import { verifyScheduled } from "./proofs/scheduled.ts"

describe("Effect.all", () => {
  it("respects concurrency, interruption, cleanup and result collection", { timeout: 180_000 }, async () => {
    const { result, control, suspend } = await verifyAll()
    expect(result).toMatchObject({ status: "checked", assumptions: [], missing: [] })

    expect(control).toMatchObject({
      status: "failed",
      reason: "interruptsSiblings",
      trace: ["start(FALSE,FALSE)", "finish(0,TRUE)"]
    })
    expect(suspend).toMatchObject({ status: "failed", reason: "bounded", trace: ["start(FALSE,FALSE)"] })
  })

  it("handles every required FIFO schedule with the default scheduler", { timeout: 180_000 }, async () => {
    const { scheduling, schedules, dropped } = await verifyScheduled()
    expect(schedules).toBe(37)
    expect(scheduling).toMatchObject({ status: "conditional", assumptions: ["immediates.ts"], missing: [] })

    expect(dropped).toMatchObject({
      status: "failed",
      reason: "childExits",
      trace: ["start", "finish(0,FALSE)", "step"]
    })
  })
})
