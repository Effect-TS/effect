import { check, compile } from "#tla"
import { readFileSync } from "node:fs"
import { allFiles, files } from "./sources.ts"

const proofs = {
  all: {
    invariants: ["supported", "startsOnce", "capacity", "stopsStarting", "interrupts", "joins", "result"],
    expectedStarts: 3 * 9 * 9 * 4
  },
  runtime: { invariants: ["registered", "completion", "observers", "cleanup"], expectedStarts: 6 },
  control: { invariants: ["steps", "result", "identity"], expectedStarts: 3 + 2 * (1 + 2) },
  scheduling: { invariants: ["progress", "delivery", "once"], expectedStarts: 2 * 2 * 2 },
  finalizers: { invariants: ["order", "causes", "mask"], expectedStarts: 3 * 3 * 3 },
  children: { invariants: ["lifetime", "cleanup", "parentExit"], expectedStarts: 2 * 2 * 2 },
  inline: { invariants: ["continuations", "terminal"], expectedStarts: 3 * 2 * 2 },
  interruption: { invariants: ["deferred", "finalized", "recovery"], expectedStarts: 2 * 2 * 2 },
  protocol: { invariants: ["unwind", "settled"], expectedStarts: (6 * 6 - 4 * 4) * 2 },
  stack: { invariants: ["outcome", "dispatch", "evaluation"], expectedStarts: 9 * 9 * 3 }
}
export type Proof = keyof typeof proofs

export const verify = async (proof: Proof) => {
  const { invariants, expectedStarts } = proofs[proof]
  const source = readFileSync(new URL(proof + ".driver.ts", import.meta.url), "utf8")
  const spec = await compile({ source, fileName: "driver.ts", files: proof === "all" ? allFiles() : files })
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
  if (starts !== expectedStarts) throw new Error("Incomplete startup domain: " + starts)
  return {
    proof,
    starts,
    states: states.size,
    depth: result.depth,
    violations: Object.fromEntries(violations)
  }
}
if (import.meta.main) {
  const proof = process.argv[2]
  if (!Object.hasOwn(proofs, proof)) throw new Error("Choose " + Object.keys(proofs).join(", "))
  const report = await verify(proof as Proof)
  console.log(JSON.stringify(report, null, 2))
  if (Object.keys(report.violations).length) process.exitCode = 1
}
