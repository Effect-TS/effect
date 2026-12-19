import { readFileSync } from "node:fs"
import { type Problem, verify } from "../harness.ts"
import { build } from "./bundle.ts"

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
const host = readFileSync(new URL("immediates.model", import.meta.url), "utf8")
const problem: Omit<Problem, "files"> = {
  driver: readFileSync(new URL("scheduled.model", import.meta.url), "utf8"),
  boundaries: { "immediates.ts": { contract: host } },
  invariants: ["dispatched", "childExits", "parentExit"],
  witnesses: [paths[0], ...paths.slice(1)]
}
export const scheduled = async () => {
  const scheduling = await verify({ ...problem, files: { "lib.ts": await build() } })
  if (scheduling.status !== "conditional") throw new Error(JSON.stringify(scheduling))
  const dropped = await verify({ ...problem, files: { "lib.ts": await build("drop") } })
  if (dropped.status !== "failed" || dropped.runs[0].reason !== "childExits") throw new Error(JSON.stringify(dropped))
  return { scheduling, schedules: paths.length, dropped }
}
if (import.meta.main) console.log(JSON.stringify(await scheduled(), null, 2))
