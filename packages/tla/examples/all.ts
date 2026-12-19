import { type Problem, select, verify } from "@effect/tla"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { rolldown } from "rolldown"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const internal = path("../../effect/src/internal/effect.ts")
const build = async (mutation?: "interrupt" | "suspend") => {
  const bundle = await rolldown({
    input: "virtual:all",
    plugins: [{
      name: "all-entry",
      resolveId(id) {
        if (id === "virtual:all") return id
      },
      load(id) {
        if (id === "virtual:all") {
          return [
            "export {all, callback, fail, succeed, runFork} from " + JSON.stringify(path("../../effect/src/Effect.ts")),
            "export {getCurrent} from " + JSON.stringify(path("../../effect/src/Fiber.ts"))
          ].join("\n")
        }
        if (id !== internal || !mutation) return
        const source = readFileSync(id, "utf8")
        const original = select(source, [mutation === "interrupt" ? "iterateConcurrentImpl" : "suspend"])
        const changed = mutation === "interrupt"
          ? original.replace("f.interruptUnsafe(parentFiber!.id, annotations)", "undefined")
          : original.replace("return thunk()", "return exitVoid")
        if (changed === original) throw new Error("Mutation target moved")
        return source.replace(original, () => changed)
      }
    }],
    onLog(level, log, handler) {
      if (log.code !== "CIRCULAR_DEPENDENCY") handler(level, log)
    }
  })
  try {
    const { output } = await bundle.generate({ format: "es" })
    if (output.length !== 1 || output[0].imports.length) throw new Error("Expected a self-contained module")
    return output[0].code
  } finally {
    await bundle.close()
  }
}
const problem: Omit<Problem, "files"> = {
  driver: readFileSync(path("all.model"), "utf8"),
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
if (import.meta.main) console.log(JSON.stringify(await run(), null, 2))
