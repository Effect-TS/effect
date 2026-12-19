import { readFileSync } from "node:fs"
import { verifyScheduled } from "./scheduled.ts"
import { effectSources } from "./sources.ts"
import { type Proof, verify } from "./verify.ts"

const problem: Proof = {
  driver: readFileSync(new URL("all.driver.ts", import.meta.url), "utf8"),
  invariants: ["supported", "interruptedExit", "interruptsSiblings", "stopsStarting", "bounded", "joins", "collects"],
  witnesses: [
    ["start(FALSE,FALSE)", "finish(0,TRUE)", "release(1)"],
    ["start(FALSE,TRUE)", "finish(1,FALSE)", "finish(2,TRUE)", "release(0)"],
    ["start(TRUE,FALSE)", "finish(1,TRUE)", "finish(2,FALSE)", "finish(0,TRUE)"],
    ["start(TRUE,TRUE)", "finish(1,TRUE)", "finish(0,TRUE)", "finish(2,TRUE)"],
    ["start(FALSE,FALSE)", "finish(1,FALSE)", "finish(2,FALSE)", "finish(0,FALSE)"]
  ]
}
const check = (mutation?: "interrupt" | "suspend") => verify(problem, effectSources(mutation))
export const verifyAll = async () => {
  const result = await check()
  if (result.status !== "checked") throw new Error(JSON.stringify(result))
  const control = await check("interrupt")
  const suspend = await check("suspend")
  if (control.status !== "failed" || control.reason !== "interruptsSiblings") {
    throw new Error(JSON.stringify(control))
  }
  if (suspend.status !== "failed" || suspend.reason !== "bounded") throw new Error(JSON.stringify(suspend))
  return { result, control, suspend }
}
if (import.meta.main) console.log(JSON.stringify({ ...await verifyAll(), ...await verifyScheduled() }, null, 2))
