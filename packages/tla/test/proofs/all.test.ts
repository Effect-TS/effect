import { readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { verify } from "../harness.ts"

it(
  "checks Effect.all through runFork and detects broken interruption and suspension",
  { timeout: 180_000 },
  async () => {
    const { run } = await import("./all.ts")
    const { result, control, suspend } = await run()
    expect(result.status).toBe("checked")
    expect(result.assumptions).toEqual([])
    expect(result.runs.every((run) => run.missing.length === 0)).toBe(true)
    expect(control.runs[0].trace).toEqual(["start(FALSE,FALSE)", "finish(0,TRUE)"])
    expect(suspend.runs[0].trace).toEqual(["start(FALSE,FALSE)"])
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
    expect(scheduling.runs[0].status).toBe("checked")
    expect(scheduling.assumptions.map((a) => a.path)).toEqual(["immediates.ts"])
    expect(scheduling.runs[0].missing).toEqual([])
    expect(dropped.runs[0].trace).toEqual(["start", "finish(0,FALSE)", "step"])
  }
)

it("delivers immediates in order and skips cancelled handles inside the checker", async () => {
  const result = await verify({
    files: { "immediates.ts": readFileSync(new URL("./immediates.ts", import.meta.url), "utf8") },
    driver: `
      import {dispatch,install,pending} from "./immediates.ts"
      let count = 0
      let index = 0
      export const start = () => {
        if (index) return
        install()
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
