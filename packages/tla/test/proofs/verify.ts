import { readFileSync } from "node:fs"
import { check, compile } from "tla"
import { files } from "./sources.ts"

const invariants = ["supported", "startsOnce", "capacity", "stopsStarting", "interrupts", "joins", "result"]

export const verify = async () => {
  const source = readFileSync(new URL("all.driver.ts", import.meta.url), "utf8")
  const spec = await compile({ source, fileName: "driver.ts", files })
  // The pinned compiler exposes these diagnostics at runtime only.
  const info = spec as typeof spec & { notes: Array<string>; exportCounts?: { called: number; functions: number } }
  const counts = info.exportCounts
  const rules = new Set([...spec.config.matchAll(/^INVARIANT (\S+)$/gm)].map((m) => m[1]))
  if (
    !counts || !counts.called || counts.called !== counts.functions || info.notes.length ||
    invariants.some((name) => !rules.has(name))
  ) throw new Error("Incomplete compilation " + info.notes.join("\n"))

  const violations = new Map<string, Array<string | undefined>>()
  const states = new Map<bigint, { enabled: number; actions: Set<string> }>()
  const track = (state: { fingerprint: bigint; getAlias: () => Record<string, unknown> | undefined }) => {
    let node = states.get(state.fingerprint)
    if (!node) {
      const enabled = state.getAlias()?.enabled
      if (typeof enabled !== "number") throw new Error("Missing enabled action count")
      node = { enabled, actions: new Set() }
      states.set(state.fingerprint, node)
    }
    return node
  }
  const result = await check({
    ...spec,
    workers: 1,
    isContinued: true,
    stateGraph: {
      addInitialState: track,
      addStep(from, to, action) {
        if (from.fingerprint === to.fingerprint) return
        if (!action) throw new Error("Missing action label")
        track(from).actions.add(action.signature)
        track(to)
      }
    },
    onProgress(event) {
      if (event.kind === "violation" && !violations.has(event.violation.name)) {
        violations.set(event.violation.name, event.violation.trace.slice(1).map((t) => t.label?.split(" line ")[0]))
      }
    }
  })
  if (
    result.status !== (violations.size ? "invariant-violation" : "success") || result.queuedStates ||
    result.initialStates?.distinct !== 1 || states.size !== result.distinctStates
  ) {
    throw new Error("Incomplete proof " + (result.failure?.message ?? result.status))
  }
  let starts = 0
  for (const { enabled, actions } of states.values()) {
    if (enabled !== actions.size) throw new Error("Expected " + enabled + " actions, got " + [...actions].join(" "))
    for (const label of actions) if (label.startsWith("start(")) starts++
  }
  if (starts !== 3 * 9 * 9 * 4) throw new Error("Incomplete startup domain: " + starts)
  return {
    assumption: "forkUnsafe",
    starts,
    states: states.size,
    depth: result.depth,
    violations: Object.fromEntries(violations)
  }
}
if (import.meta.main) {
  const report = await verify()
  console.log(JSON.stringify(report, null, 2))
  if (Object.keys(report.violations).length) process.exitCode = 1
}
