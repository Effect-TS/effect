import { readFileSync } from "node:fs"
import type { Proof } from "./verify.ts"

// Enumerate every completion order independently of the driver and Effect.
type Trace = [string, ...Array<string>]
const paths: Array<Trace> = []
function enumerate(active: Array<number>, next: number, capture: boolean, trace: Trace) {
  if (!active.length) {
    paths.push(trace)
    return
  }
  for (const i of active) {
    for (const bad of [false, true]) {
      const remaining = active.filter((j) => j !== i)
      const path: Trace = [...trace, `finish(${i},${bad ? "TRUE" : "FALSE"})`]
      if (bad && !capture) paths.push([...path, ...remaining.map((j) => `release(${j})`)])
      else if (next < 3) enumerate([...remaining, next], next + 1, capture, path)
      else enumerate(remaining, next, capture, path)
    }
  }
}
for (const capture of [false, true]) {
  for (const discard of [false, true]) {
    enumerate([0, 1], 2, capture, [`start(${capture ? "TRUE" : "FALSE"},${discard ? "TRUE" : "FALSE"})`])
  }
}

export const all: Proof = {
  driver: readFileSync(new URL("all.driver.ts", import.meta.url), "utf8"),
  invariants: [
    "supported",
    "interruptedExit",
    "interruptsSiblings",
    "stopsStarting",
    "bounded",
    "joins",
    "collects",
    "childOutcomes"
  ],
  witnesses: paths
}
