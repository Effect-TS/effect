import { readFileSync } from "node:fs"
import { type Problem, verify } from "../harness.ts"
import { build } from "./bundle.ts"
import { scheduled } from "./scheduled.ts"

const problem: Omit<Problem, "files"> = {
  driver: readFileSync(new URL("all.model", import.meta.url), "utf8"),
  invariants: ["supported", "interruptedExit", "interruptsSiblings", "stopsStarting", "bounded", "joins", "collects"],
  witnesses: [
    ["start(FALSE,FALSE)", "finish(0,TRUE)", "release(1)"],
    ["start(FALSE,TRUE)", "finish(1,FALSE)", "finish(2,TRUE)", "release(0)"],
    ["start(TRUE,FALSE)", "finish(1,TRUE)", "finish(2,FALSE)", "finish(0,TRUE)"],
    ["start(TRUE,TRUE)", "finish(1,TRUE)", "finish(0,TRUE)", "finish(2,TRUE)"],
    ["start(FALSE,FALSE)", "finish(1,FALSE)", "finish(2,FALSE)", "finish(0,FALSE)"]
  ]
}
const check = async (mutation?: "interrupt" | "suspend") =>
  verify({ ...problem, files: { "lib.ts": await build(mutation) } })
export const run = async () => {
  const result = await check()
  if (result.status !== "checked") throw new Error(JSON.stringify(result))
  const control = await check("interrupt")
  const suspend = await check("suspend")
  if (control.status !== "failed" || control.runs[0].reason !== "interruptsSiblings") {
    throw new Error(JSON.stringify(control))
  }
  if (suspend.status !== "failed" || suspend.runs[0].reason !== "bounded") throw new Error(JSON.stringify(suspend))
  return { result, control, suspend }
}
if (import.meta.main) console.log(JSON.stringify({ ...await run(), ...await scheduled() }, null, 2))
