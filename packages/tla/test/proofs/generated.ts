import { readFileSync } from "node:fs"
import { deferred, type Program, programs } from "./programs.ts"
import { orders, type Rule, rules } from "./search.ts"
import type { Proof } from "./verify.ts"

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
const modules = { "execution.ts": read("execution.ts"), "programs.ts": read("programs.ts") }
const assumptions = { "immediates.ts": read("immediates.ts") }

// Only the finite action domain, input literals and invariant names vary.
// Node and TLA-ts execute the same interpreter and observations.
const generate = (
  inputs: ReadonlyArray<ReadonlyArray<Program>>,
  invariants: readonly [Rule, ...Array<Rule>]
): Proof => ({
  modules,
  assumptions,
  invariants,
  witnesses: inputs.flatMap((_, i) => orders.map((order) => [`start(${i})`, ...order])),
  driver: `import { launch } from "./execution.ts"
import { install } from "./immediates.ts"
const inputs = ${JSON.stringify(inputs)} as const
let started = false
let supplied = false
let released = false
const state: { run?: ReturnType<typeof launch> } = {}
export const start = (index: ${inputs.map((_, i) => i).join(" | ")}) => {
  if (started) return
  started = true
  install()
  state.run = launch(inputs[index])
}
export const supply = () => {
  if (!started || supplied) return
  supplied = true
  state.run!.supply()
}
export const release = () => {
  if (!started || released) return
  released = true
  state.run!.release()
}
${
    invariants.map((rule) =>
      `export const ${rule} = (): boolean => !started || ${
        rule === "completed" ? "!supplied || !released || " : ""
      }state.run!.${rule}()`
    ).join("\n")
  }`
})

export const pairs = generate([...programs(deferred, 2, 2)], rules)
export const witness = (workers: ReadonlyArray<Program>, rule: Rule) => generate([workers], [rule])
