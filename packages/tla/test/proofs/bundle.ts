import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { rolldown } from "rolldown"
import { select } from "../harness.ts"

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const internal = path("../../../effect/src/internal/effect.ts")
export const build = async (mutation?: "interrupt" | "suspend" | "drop") => {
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
            "export {all, andThen, whileLoop, callback, fail, succeed, runFork} from " +
            JSON.stringify(path("../../../effect/src/Effect.ts")),
            "export {getCurrent} from " + JSON.stringify(path("../../../effect/src/Fiber.ts"))
          ].join("\n")
        }
        if (id !== internal || !mutation) return
        const source = readFileSync(id, "utf8")
        if (mutation === "drop") {
          const target = "this._autoYielded = automatic\n      this.evaluate(effect)"
          if (source.split(target).length !== 2) throw new Error("Continuation target moved")
          return source.replace(target, "this._autoYielded = automatic")
        }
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
