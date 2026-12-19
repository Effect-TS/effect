import { createHash } from "node:crypto"
import { posix } from "node:path"
import { check, compile } from "tla"
import ts from "typescript"
import { TraceIndex } from "./traces.ts"

const hashParts = (parts: ReadonlyArray<string>) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")

/**
 * Selects complete top-level declarations without printing or rewriting their bodies.
 */
export const select = (source: string, names: ReadonlyArray<string>): string => {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true)
  const missing = new Set(names)
  const parts: Array<string> = []
  for (const statement of file.statements) {
    const declaration = ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
      ? statement.declarationList.declarations[0]
      : ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)
      ? statement
      : undefined
    const name = declaration?.name
    if (name && ts.isIdentifier(name) && names.includes(name.text)) {
      if (!missing.delete(name.text)) throw new Error("Ambiguous declaration " + name.text)
      parts.push(statement.getText(file))
    }
  }
  if (missing.size || !parts.length) throw new Error("Missing declarations " + [...missing].join(", "))
  return parts.join("\n")
}

/**
 * A virtual module with an executable assumption and an optional concrete replacement.
 */
export interface Boundary {
  readonly contract: string
  readonly implementation?: string
  /** Independent driver for this binding. Its dependencies are checked recursively. */
  readonly lemma?: Problem
}

/**
 * The driver imports virtual files by relative path and exports actions and invariants.
 */
export interface Problem {
  readonly driver: string
  readonly files: Readonly<Record<string, string>>
  readonly boundaries?: Readonly<Record<string, Boundary>>
  readonly invariants: readonly [string, ...Array<string>]
  readonly witnesses: readonly [readonly [string, ...Array<string>], ...Array<readonly [string, ...Array<string>]>]
  readonly stutters?: ReadonlyArray<string>
}

const explore = async (problem: Problem, files: Map<string, string>) => {
  const graph = new TraceIndex()
  const fingerprint = hashParts([
    "tla@0.0.22",
    process.version,
    problem.driver,
    JSON.stringify([...files]),
    JSON.stringify(problem.invariants),
    JSON.stringify(problem.witnesses),
    JSON.stringify(problem.stutters ?? [])
  ])
  const spec = await compile({ source: problem.driver, fileName: "driver.ts", files })
  // The pinned compiler exposes these diagnostics at runtime only.
  const info = spec as typeof spec & { notes: Array<string>; exportCounts?: { called: number; functions: number } }
  const counts = info.exportCounts
  const rules = new Set([...spec.config.matchAll(/^INVARIANT (\S+)$/gm)].map((m) => m[1]))
  if (
    !counts || !counts.called || counts.called !== counts.functions || info.notes.length ||
    !problem.invariants.length || problem.invariants.some((name) => !rules.has(name))
  ) {
    throw new Error("Incomplete compilation or missing invariant " + info.notes.join("\n"))
  }
  const messages: Array<string> = []
  const result = await check({
    ...spec,
    workers: 1,
    stateGraph: graph,
    onPrint: (message) => messages.push(String(message))
  })
  const trace = result.violation?.trace ?? result.failure?.trace
  const missing = problem.witnesses.filter((path) => !graph.reaches(path))
  const status: "failed" | "checked" | "inconclusive" =
    result.status === "invariant-violation" || result.status === "property-violation" ||
      result.status === "liveness-violation" ?
      "failed" :
      result.status !== "success" || result.queuedStates || !result.initialStates?.distinct ||
        graph.size !== result.distinctStates || messages.length || !problem.witnesses.length ||
        problem.witnesses.some((path) => !path.length) || missing.length
      ? "inconclusive"
      : "checked"
  return {
    graph,
    report: {
      fingerprint,
      status,
      states: result.distinctStates,
      generated: result.generatedStates,
      depth: result.depth,
      missing,
      messages,
      reason: result.failure?.message ?? result.violation?.name ?? result.status,
      trace: trace?.slice(1).map((t) => t.label?.split(" line ")[0])
    }
  }
}

/**
 * Reproducible evidence for one bounded caller and its dependency checks.
 */
export interface Evidence {
  readonly status: "failed" | "conditional" | "checked" | "inconclusive"
  readonly assumptions: ReadonlyArray<
    { readonly path: string; readonly contract: string; readonly implementation: string | undefined }
  >
  readonly discharged: ReadonlyArray<string>
  readonly runs: ReadonlyArray<Awaited<ReturnType<typeof explore>>["report"]>
  readonly difference: ReturnType<TraceIndex["compare"]>
  readonly lemmas: ReadonlyArray<{ readonly path: string; readonly evidence: Evidence }>
}

/**
 * Checks the caller under all contracts, then substitutes supplied implementations
 * one at a time and checks observable trace inclusion in that same context.
 */
export const verify = (problem: Problem): Promise<Evidence> => run(problem, new Set())

const run = async (problem: Problem, ancestors: ReadonlySet<Problem>): Promise<Evidence> => {
  const files = new Map(Object.entries(problem.files))
  const boundaries = Object.entries(problem.boundaries ?? {})
  for (const [path, boundary] of boundaries) {
    if (files.has(path)) throw new Error("Duplicate binding " + path)
    if (boundary.lemma && boundary.implementation === undefined) throw new Error("Missing implementation for " + path)
    files.set(path, boundary.contract)
  }
  for (const path of files.keys()) {
    if (!path || path === "driver.ts" || posix.resolve("/", path) !== "/" + path || path.includes("\\")) {
      throw new Error("Invalid module path " + path)
    }
  }
  const assumptions = boundaries.map(([path, b]) => ({
    path,
    contract: hashParts([b.contract]),
    implementation: b.implementation === undefined ? undefined : hashParts([b.implementation])
  }))
  let previous = await explore(problem, files)
  const runs = [previous.report]
  const discharged: Array<string> = []
  const lemmas: Array<{ path: string; evidence: Evidence }> = []
  const report = (
    status: "failed" | "conditional" | "checked" | "inconclusive",
    difference?: ReturnType<TraceIndex["compare"]>
  ) => ({ status, assumptions, discharged, runs, difference, lemmas })
  for (const [path, boundary] of boundaries) {
    if (previous.report.status !== "checked" || boundary.implementation === undefined) continue
    const { lemma, contract, implementation } = boundary
    if (lemma) {
      if (ancestors.has(lemma) || lemma === problem) throw new Error("Circular lemma at " + path)
      if (Object.hasOwn(lemma.boundaries ?? {}, path)) throw new Error("Duplicate lemma binding " + path)
      const evidence = await run({
        ...lemma,
        boundaries: { ...lemma.boundaries, [path]: { contract, implementation } }
      }, new Set([...ancestors, lemma]))
      lemmas.push({ path, evidence })
      if (evidence.status === "failed" || evidence.status === "inconclusive") return report(evidence.status)
    }
    files.set(path, implementation)
    const current = await explore(problem, files)
    runs.push(current.report)
    if (current.report.status === "checked") {
      const difference = current.graph.compare(previous.graph, new Set(problem.stutters))
      if (difference) return report("failed", difference)
      discharged.push(path)
    }
    previous = current
  }
  if (previous.report.status === "failed") return report("failed")
  if (previous.report.status !== "checked") return report("inconclusive")
  return report(
    discharged.length === assumptions.length && lemmas.every((item) => item.evidence.status === "checked")
      ? "checked"
      : "conditional"
  )
}

/**
 * Rechecks the supplied sources and compares the complete report with a saved JSON artifact.
 */
export const replay = async (problem: Problem, artifact: unknown): Promise<Evidence> => {
  const result = await verify(problem)
  if (JSON.stringify(artifact) !== JSON.stringify(result)) throw new Error("Evidence does not match this run")
  return result
}
