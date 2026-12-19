import { expect, it } from "vitest"

it(
  "checks Effect.all through runFork and detects broken interruption and suspension",
  { timeout: 180_000 },
  async () => {
    const { run } = await import("./all.ts")
    const { result, control, suspend } = await run()
    expect(result.status).toBe("checked")
    expect(result.assumptions).toEqual([])
    expect(result.missing).toEqual([])
    expect(control.trace).toEqual(["start(FALSE,FALSE)", "finish(0,TRUE)"])
    expect(suspend.trace).toEqual(["start(FALSE,FALSE)"])
  }
)

it(
  "covers the FIFO host schedules with the default scheduler and detects dropped continuations",
  { timeout: 180_000 },
  async () => {
    const { scheduled } = await import("./scheduled.ts")
    const { scheduling, schedules, dropped } = await scheduled()
    expect(schedules).toBe(37)
    expect(scheduling.status).toBe("conditional")
    expect(scheduling.assumptions).toEqual(["immediates.ts"])
    expect(scheduling.missing).toEqual([])
    expect(dropped.trace).toEqual(["start", "finish(0,FALSE)", "step"])
  }
)
