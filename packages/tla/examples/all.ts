import { type Problem, select, verify } from "@effect/tla"
import { readFileSync } from "node:fs"

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8")
const source = read("../../effect/src/internal/effect.ts")
const runtime = read("runtime.model")
const imports = [...runtime.matchAll(/^export const (\w+)/gm)].map((match) => match[1])
const problem: Problem = {
  driver: read("all.model"),
  files: {
    "functions.ts": select(read("../../effect/src/Function.ts"), ["dual", "identity"]),
    "lib.ts": [
      "import {dual,identity} from \"./functions.ts\"",
      "import {" + imports.join(",") + "} from \"./runtime.ts\"",
      "import {resolveConcurrency} from \"./limit.ts\"",
      select(source, ["all", "forEach", "iterateConcurrentImpl", "forEachConcurrent"])
    ].join("\n")
  },
  boundaries: {
    "runtime.ts": { contract: runtime },
    "limit.ts": {
      contract: "export const resolveConcurrency = (n:number) => n < 1 ? 1 : n",
      implementation: select(source, ["resolveConcurrency"]),
      lemma: {
        driver: `
          import {resolveConcurrency} from "./limit.ts"
          let input = 0
          let actual = 0
          let called = false
          export const resolve = (n:0|1|2|3) => {
            called = true
            input = n
            actual = resolveConcurrency(n)
          }
          export const limit = () => !called || actual === (input === 0 ? 1 : input)
        `,
        files: {},
        invariants: ["limit"],
        witnesses: [["resolve(0)"], ["resolve(1)"], ["resolve(2)"], ["resolve(3)"]]
      }
    }
  },
  invariants: ["supported", "interruptsSiblings", "stopsStarting", "bounded", "joins", "collects"],
  witnesses: [
    ["start(FALSE,FALSE)", "finish(0,TRUE)", "finish(1,FALSE)"],
    ["start(FALSE,TRUE)", "finish(1,FALSE)", "finish(2,TRUE)", "finish(0,FALSE)"],
    ["start(TRUE,FALSE)", "finish(1,TRUE)", "finish(2,FALSE)", "finish(0,TRUE)"],
    ["start(TRUE,TRUE)", "finish(1,TRUE)", "finish(0,TRUE)", "finish(2,TRUE)"]
  ]
}
export const run = async () => {
  const result = await verify(problem)

  if (result.status !== "conditional" || !result.discharged.includes("limit.ts")) {
    throw new Error("Expected a complete conditional check")
  }
  const original = problem.files["lib.ts"]
  const mutated = original.replace("f.interruptUnsafe(parentFiber!.id, annotations)", "undefined")
  if (mutated === original) throw new Error("Interruption call moved")
  const control = await verify({
    ...problem,
    boundaries: { "runtime.ts": { contract: runtime } },
    files: { ...problem.files, "limit.ts": select(source, ["resolveConcurrency"]), "lib.ts": mutated }
  })

  if (control.status !== "failed" || control.runs[0].reason !== "interruptsSiblings") {
    throw new Error("Mutation survived")
  }
  return { result, control }
}

if (import.meta.main) console.log(JSON.stringify(await run(), null, 2))
