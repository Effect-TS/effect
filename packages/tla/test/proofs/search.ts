import { launch } from "./execution.ts"
import { install } from "./immediates.ts"
import { atoms, type Program, programs } from "./programs.ts"

export const rules = [
  "stopsStarting",
  "joins",
  "waitsForCleanup",
  "startsOnce",
  "bounded",
  "orderedResults",
  "completed"
] as const
export type Rule = typeof rules[number]
export const orders = [["supply", "release"], ["release", "supply"]] as const

interface Violation {
  readonly programs: Array<Program>
  readonly trace: Array<string>
  histories: number
}

// The checker explores individual forests. Search the larger domain in Node
// first, keeping a minimum-size witness for each independent property.
export const search = (budget = 5) => {
  if (!Number.isSafeInteger(budget) || budget < 2) throw new Error("Expected a node budget of at least two")
  const failures = new Map<Rule, Violation>()
  let count = 0
  const { setImmediate, clearImmediate } = globalThis
  try {
    install()
    for (let size = 2; size <= budget; size++) {
      for (const workers of programs(atoms, size, 3)) {
        count++
        for (const order of orders) {
          const run = launch(workers)
          const reported = new Set<Rule>()
          const trace = ["start"]
          for (let step = 0; step <= order.length; step++) {
            if (step > 0) {
              const event = order[step - 1]
              run[event]()
              trace.push(event)
            }
            for (const rule of rules) {
              if (rule === "completed" && step < order.length) continue
              if (run[rule]() || reported.has(rule)) continue
              reported.add(rule)
              const failure = failures.get(rule)
              if (failure) failure.histories++
              else failures.set(rule, { programs: workers, trace: [...trace], histories: 1 })
            }
          }
        }
      }
    }
  } finally {
    Object.assign(globalThis, { setImmediate, clearImmediate })
  }
  return { count, histories: count * orders.length, failures }
}

export const report = (result: ReturnType<typeof search>) => {
  console.log(
    JSON.stringify({
      name: "generated",
      programs: result.count,
      histories: result.histories,
      failures: Object.fromEntries(result.failures)
    })
  )
  if (result.failures.size) process.exitCode = 1
}

if (import.meta.main) report(search(Number(process.argv[2] ?? 5)))
