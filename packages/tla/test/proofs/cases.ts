import { readFileSync } from "node:fs"
import { all } from "./all.ts"
import { scheduled } from "./scheduled.ts"
import type { Proof } from "./verify.ts"

type Cases = Omit<Proof, "driver">
const flags = ["FALSE", "TRUE"]
const pairs = flags.flatMap((a) => flags.map((b) => `start(${a},${b})`))
const releases = (remaining: Array<number>, trace: Array<string>): Array<Array<string>> =>
  remaining.length
    ? remaining.flatMap((i) =>
      (i === 2 ? flags : ["FALSE"]).flatMap((bad) =>
        releases(remaining.filter((j) => j !== i), [...trace, `release(${i},${bad})`])
      )
    )
    : [trace]
const combinations = [1, 2, 3].flatMap((limit) =>
  flags.flatMap((mode) => flags.map((discard) => ({ limit, mode, discard })))
)
const mixed = combinations.flatMap(({ limit, mode, discard }) =>
  [0, 1, 2, 3].flatMap((kind) => {
    const start = `start(${limit},${mode},${discard},${kind})`
    const order = limit === 1 ? [[0, 1]] : [[0, 1], [1, 0]]
    const n = kind === 0 || (kind === 1 && mode === "TRUE") ? 2 : 3 - limit
    if (n === 0) return [[start]]
    return order.map((indices) => [start, ...indices.slice(0, n).map((i) => `finish(${i})`)])
  })
)
const cases: Record<string, Cases> = {
  mixed: { invariants: ["admission", "orderedRecord"], witnesses: mixed },
  collections: {
    invariants: ["shapes", "multiplicity"],
    witnesses: combinations.map(({ limit, mode, discard }) => [`start(${limit},${mode},${discard})`])
  },
  causes: {
    invariants: ["siblings", "parentCause"],
    witnesses: [0, 1, 2, 3, 4].flatMap((i) => releases(i === 2 ? [0, 1, 2] : [0, 2], [`start(${i})`]))
  },
  reentrantStart: { invariants: ["stopsStarting", "preservesFailure"], witnesses: pairs.map((p) => [p]) },
  reentrantJoin: { invariants: ["joins"], witnesses: pairs.map((p) => [p, "release"]) },
  symbol: { invariants: ["ownSymbolFields"], witnesses: [["start(1)"], ["start(2)"]] }
}
export const proofs: Record<string, Proof> = { all, scheduled }
for (const [name, problem] of Object.entries(cases)) {
  proofs[name] = { ...problem, driver: readFileSync(new URL(name + ".driver.ts", import.meta.url), "utf8") }
}
