// Run in its own Node process. Replay the enumerated histories against native
// Effect to check whether the model checker's observations reproduce.
import { proofs } from "./cases.ts"
import { pending } from "./immediates.ts"
import { report, search } from "./search.ts"

const { setImmediate, clearImmediate } = globalThis
for (const [name, proof] of Object.entries(proofs)) {
  let passed = 0
  for (const [index, path] of proof.witnesses.entries()) {
    // Give each history fresh driver state while sharing the Effect modules.
    const driver: Record<string, (...args: Array<boolean | number>) => unknown> = await import(
      `./${name}.driver.ts?${index}`
    )
    const trace: Array<string> = []
    try {
      for (const label of path) {
        const match = /^(\w+)(?:\((.*)\))?$/.exec(label)
        if (!match) throw new Error("Invalid action " + label)
        const args: Array<boolean | number> = JSON.parse("[" + (match[2] ?? "").toLowerCase() + "]")
        trace.push(label)
        driver[match[1]](...args)
        const failed = proof.invariants.filter((key) => driver[key]() !== true)
        if (failed.length) {
          console.error(JSON.stringify({ name, trace, failed }))
          process.exitCode = 1
          break
        }
        if (trace.length === path.length) passed++
      }
    } finally {
      Object.assign(globalThis, { setImmediate, clearImmediate })
    }
    if (pending()) throw new Error("Undrained host queue after " + trace.join(" "))
  }
  console.log(JSON.stringify({ name, passed, histories: proof.witnesses.length }))
}
report(search())
