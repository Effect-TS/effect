import { type Problem, verify } from "@effect/tla"
import { readFileSync } from "node:fs"
import { build } from "./bundle.ts"

// Enumerate maximal event sequences independently of the runtime. A terminal
// parent prevents new offers but already queued work can still be dispatched.
type Slot = "waiting" | "success" | "failure" | "done"
type Trace = [string, ...Array<string>]
const schedules = (slots: Array<Slot>, closed: boolean, trace: Trace): Array<Trace> => {
  const paths: Array<Trace> = []
  if (!closed && slots.includes("waiting")) {
    slots.forEach((slot, i) => {
      if (slot !== "waiting") return
      for (const result of ["success", "failure"] as const) {
        paths.push(
          ...schedules(slots.map((s, j) => i === j ? result : s), false, [
            ...trace,
            `finish(${i},${result === "failure" ? "TRUE" : "FALSE"})`
          ])
        )
      }
    })
  }
  slots.forEach((slot, i) => {
    if (slot === "success" || slot === "failure") {
      paths.push(
        ...schedules(slots.map((s, j) => i === j ? "done" : s), closed || slot === "failure", [...trace, `step(${i})`])
      )
    }
  })
  if (!closed && !slots.every((s) => s === "done")) paths.push(...schedules(slots, true, [...trace, "cancel"]))
  return paths.length ? paths : [trace]
}
const paths = schedules(["waiting", "waiting"], false, ["start"])
const problem: Omit<Problem, "files"> = {
  driver: readFileSync(new URL("scheduled.model", import.meta.url), "utf8"),
  invariants: ["dispatched", "childExits", "parentExit"],
  witnesses: [paths[0], ...paths.slice(1)]
}
export const scheduled = async () => {
  const scheduling = await verify({ ...problem, files: { "lib.ts": await build() } })
  if (scheduling.status !== "checked") throw new Error(JSON.stringify(scheduling))
  const dropped = await verify({ ...problem, files: { "lib.ts": await build("drop") } })
  if (dropped.status !== "failed" || dropped.runs[0].reason !== "childExits") throw new Error(JSON.stringify(dropped))
  return { scheduling, schedules: paths.length, dropped }
}
if (import.meta.main) console.log(JSON.stringify(await scheduled(), null, 2))
