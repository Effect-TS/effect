import { expect, it } from "vitest"
import { type Proof, verify } from "./proofs/verify.ts"

it(
  "Effect.all coordinates three abstract children at concurrency two",
  { timeout: 900_000 },
  async () => {
    const report = await verify("all")
    expect(report.violations).toEqual({})
  }
)

const obligations = {
  runtime: "settles asynchronous callbacks once and respects observer removal",
  protocol: "runs unconditional hooks with concrete success and failure handlers",
  stack: "dispatches composed success and failure continuations in order",
  control: "interprets generators and propagates While failures with fiber and error identity intact",
  finalizers: "unwinds nested finalizers and preserves combined causes",
  scheduling: "resumes yielded instructions and respects interruption masks",
  children: "waits for attached children and leaves detached fibers running",
  interruption: "delivers interrupts requested during evaluation",
  inline: "converts throwing map callbacks to defects around the inline budget"
} satisfies Record<Exclude<Proof, "all">, string>

for (const [proof, property] of Object.entries(obligations)) {
  it("runtime " + property, { timeout: 900_000 }, async () => {
    const report = await verify(proof as keyof typeof obligations)
    expect(report.violations).toEqual({})
  })
}
