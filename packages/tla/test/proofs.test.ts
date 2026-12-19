import { expect, it } from "vitest"
import { verify } from "./proofs/verify.ts"

it(
  "Effect.all coordinates three abstract children at concurrency two",
  { timeout: 900_000 },
  async () => {
    const report = await verify("all")
    expect(report.violations).toEqual({})
  }
)

it(
  "the runtime handles competing callback signals, interruption and observer removal",
  { timeout: 900_000 },
  async () => {
    const report = await verify("runtime")
    expect(report.violations).toEqual({})
  }
)
