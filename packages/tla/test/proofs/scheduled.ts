import { readFileSync } from "node:fs"
import { effectSources } from "./sources.ts"
import { type Proof, verify } from "./verify.ts"

// Enumerate maximal event sequences independently of the runtime. A terminal
// parent prevents new offers but already queued work can still be dispatched.
type Trace = [string, ...Array<string>]
const schedules = (waiting: Array<number>, queue: Array<boolean>, trace: Trace): Array<Trace> => {
  const paths: Array<Trace> = []
  for (const i of waiting) {
    for (const bad of [false, true]) {
      paths.push(
        ...schedules(waiting.filter((j) => j !== i), [...queue, bad], [
          ...trace,
          `finish(${i},${bad ? "TRUE" : "FALSE"})`
        ])
      )
    }
  }
  const drain = queue.map(() => "step")
  if (queue.length) {
    if (queue[0]) paths.push([...trace, ...drain])
    else paths.push(...schedules(waiting, queue.slice(1), [...trace, "step"]))
  }
  if (waiting.length || queue.length) paths.push([...trace, "cancel", ...drain])
  return paths.length ? paths : [trace]
}
const paths = schedules([0, 1], [], ["start"])
const host = readFileSync(new URL("immediates.ts", import.meta.url), "utf8")
const problem: Proof = {
  driver: readFileSync(new URL("scheduled.driver.ts", import.meta.url), "utf8"),
  assumptions: { "immediates.ts": host },
  invariants: ["dispatched", "childExits", "parentExit"],
  witnesses: [paths[0], ...paths.slice(1)]
}
export const verifyScheduled = async () => {
  const scheduling = await verify(problem, effectSources())
  if (scheduling.status !== "conditional") throw new Error(JSON.stringify(scheduling))
  const dropped = await verify(problem, effectSources("drop"))
  if (dropped.status !== "failed" || dropped.reason !== "childExits") throw new Error(JSON.stringify(dropped))
  return { scheduling, schedules: paths.length, dropped }
}
if (import.meta.main) console.log(JSON.stringify(await verifyScheduled(), null, 2))
