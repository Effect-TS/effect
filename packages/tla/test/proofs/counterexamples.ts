import ts from "@typescript/typescript6"
import { Integer, path } from "./path.ts"
import { coordinatorSource } from "./sources.ts"

// Schedules from verify:all. Each pair is the new child's exit and an
// existing sibling's exit during that fork (0 pending, 1 success, 2 failure).
const schedules = {
  joins: [[0, 0], [1, 0], [0, 2]],
  result: [[0, 0], [1, 0], [2, 2]],
  stopsStarting: [[0, 0], [1, 2], [0, 0]],
  startsOnce: [[0, 0], [0, 0], [0, 1]]
} as const

type Property = keyof typeof schedules
type Reason = { _tag: "Fail"; error: string }
type Exit = { _tag: "Success"; value?: number } | { _tag: "Failure"; cause: { reasons: Array<Reason> } }
type Resume = (exit: Exit) => void
type Event = { kind: "start"; index: string } | { kind: "exit"; errors: Array<string> }
type Worker = { index: number; _exit?: Exit; observer?: Resume; closing: boolean }
const failure = (cause: { reasons: Array<Reason> }): Exit => ({ _tag: "Failure", cause })
const errors = (exit: Exit | undefined) => exit?._tag === "Failure" ? exit.cause.reasons.map((r) => r.error) : []
const both = (terms: Array<string>) => terms.length ? terms.map((t) => "(" + t + ")").join(" && ") : "true"

// Generate the external contract from the event stream without inspecting
// the coordinator's index, terminal state, live set or scheduling strategy.
const contract = (events: Array<Event>, parent: Exit | undefined, property: Property) => {
  const starts: Array<string> = []
  const failures: Array<string> = []
  const checks: Record<Property, Array<string>> = { joins: [], result: [], stopsStarting: [], startsOnce: [] }
  let live = "0"
  for (const event of events) {
    if (event.kind === "start") {
      checks.startsOnce.push(...starts.map((previous) => event.index + " !== " + previous))
      checks.stopsStarting.push(failures.length + " === 0")
      starts.push(event.index)
      live += " + 1"
    } else {
      failures.push(...event.errors)
      live += " - 1"
    }
  }
  checks.joins.push(live + (parent ? " === 0" : " > 0"))
  if (property === "result") {
    if (!parent || !failures.length) throw new Error("Missing failure observation")
    const returned = errors(parent)
    checks.result.push(returned.length + " === " + failures.length)
    for (const error of failures) checks.result.push(returned.map((r) => r + " === " + error).join(" || ") || "false")
  }
  if (!checks[property].length) throw new Error("Empty witness")
  return both(checks[property])
}

// Evaluate both coordinator versions with exactly the same dependencies.
// Scalar conditions remain in the theorem, including every loop decision.
// Set membership, closure identity and exit tags are concrete on this path.
const witness = (file: ts.SourceFile, property: Property, size: number) => {
  const plan = schedules[property]
  const children: Array<Worker> = []
  const events: Array<Event> = []
  const trace: Array<string> = []
  let parent: Exit | undefined
  const pending = () => children.filter((c) => !c._exit)
  const complete = (worker: Worker, outcome: number) => {
    if (worker._exit || worker.closing) throw new Error("Unavailable child")
    const error = "error" + worker.index
    const exit: Exit = outcome === 2
      ? failure({ reasons: [{ _tag: "Fail", error }] })
      : { _tag: "Success", value: worker.index }
    events.push({ kind: "exit", errors: errors(exit) })
    worker._exit = exit
    trace.push((outcome === 2 ? "fail " : "succeed ") + worker.index)
    worker.observer?.(exit)
  }
  const program = path(file, {
    callbackNoSignal: (register: (resume: Resume) => unknown) => register,
    getCurrentFiber: () => ({ id: 1 }),
    suspend: (cleanup: unknown) => cleanup,
    effectIsExit: (effect: unknown) => {
      if (!(effect instanceof Integer)) throw new Error("Expected opaque input")
      return false
    },
    exitVoid: { _tag: "Success" },
    exitFailCause: failure,
    causeFromReasons: (reasons: Array<Reason>) => ({ reasons }),
    causeCombine: (a: { reasons: Array<Reason> }, b: { reasons: Array<Reason> }) => ({
      reasons: [...a.reasons, ...b.reasons]
    }),
    causeElectDefects: (cause: unknown) => cause,
    fiberStackAnnotations: () => undefined,
    forkUnsafe: (_: unknown, input: Integer, immediate: boolean, daemon: boolean, mask: string) => {
      if (!immediate || !daemon || mask !== "inherit" || !(input instanceof Integer)) throw new Error("Unexpected fork")
      const active = pending()
      if (active.length > 1) throw new Error("Ambiguous sibling")
      const index = input.sample
      const [self, sibling] = plan[index]
      trace.push("start " + index)
      events.push({ kind: "start", index: input.term })
      const worker: Worker = { index, closing: false }
      children.push(worker)
      if (sibling && active.length) complete(active[0], sibling)
      if (self) complete(worker, self)
      return {
        get _exit() {
          return worker._exit
        },
        addObserver(observer: Resume) {
          if (worker._exit || worker.observer) throw new Error("Unexpected registration")
          worker.observer = observer
        },
        interruptUnsafe() {
          worker.closing = true
        }
      }
    }
  })
  program.load("iterateConcurrentImpl")
  const run = program.load("forEachConcurrent")
  if (typeof run !== "function") throw new Error("Missing coordinator")
  const items = [0, 1, 2].map((i) => new Integer(i, String(i)))
  const register = run({ f: (item: Integer) => item, out: [] }, items, {
    end: new Integer(size, "size"),
    concurrency: new Integer(2, "limit")
  })
  // Async accepts the first resume. Observe parent delivery after the
  // registration stack has unwound, including synchronous child exits.
  register((exit: Exit) => {
    if (!parent) parent = exit
  })
  if (property === "startsOnce") complete(children[0], 1)
  trace.push("pending " + pending().length + ", parent " + (parent?._tag ?? "pending"))
  if (parent) trace.push("returned " + errors(parent).join(","))
  if (!program.conditions.length) throw new Error("Missing path conditions")
  return { feasible: both(program.conditions), holds: contract(events, parent, property), trace }
}

export const counterexamples = (original: boolean) => {
  // This is the last change to internal/effect.ts before the coordinator fix.
  const revision = original ? "1ba45a407123b9557a14e2407abd71e89212fdf0" : undefined
  const file = ts.createSourceFile("effect.ts", coordinatorSource(revision), ts.ScriptTarget.Latest, true)
  return (Object.keys(schedules) as Array<Property>).map((property) => {
    const cases = [witness(file, property, 3)]
    if (property === "joins" || property === "result") cases.push(witness(file, property, 4))
    const conditions = cases.map(({ feasible, holds }) => `((${feasible}) && ${original ? "!" : ""}(${holds}))`)
    const trace = cases.map((c) => c.trace.join(" -> "))
    // Prove the domain contains the concrete model-checker witness and
    // require the selected path to be feasible throughout that domain.
    const source = `
      let size: number
      let limit: number
      let error0: number
      let error2: number
      function domain(n: number, k: number, a: number, b: number): boolean {
        return ${cases.length === 1 ? "n === 3" : "n >= 3"} &&
          ${property === "startsOnce" ? "k === 2" : "k >= 2"} && a !== b
      }
      export function ${property}(): boolean {
        return domain(3, 2, -1, -3) && (!domain(size, limit, error0, error2) ||
          (${cases.length === 1 ? conditions[0] : "size === 3 ? " + conditions[0] + " : " + conditions[1]}))
      }
    `
    return { property, source, trace }
  })
}
