import { expect, it } from "vitest"
import { verify } from "./proofs/verify.ts"

it(
  "Effect.all coordinates three abstract children at concurrency two",
  { timeout: 900_000 },
  async () => {
    const report = await verify()
    expect(report.violations).toEqual({})
  }
)
