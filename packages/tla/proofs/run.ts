// Proves the Effect runtime from its source and the JavaScript spec.
//
//   node proofs/run.ts
//
// It does not prove again what was proved before and is the same now, unless called with --again.
import { readFileSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { parts, proveAll } from "../src/checker/known.ts"
import { program } from "../src/javascript/program.ts"
import { javascript } from "../src/javascript/slice.ts"

const runtime = dirname(fileURLToPath(import.meta.resolve("effect/Effect"))) + "/internal"
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
const rules = [
  "Lists",
  "Digits",
  "Memory",
  "Fields",
  "Reading",
  "Rules",
  "Loops",
  "Runs",
  "Numbers",
  "Names",
  "Folds",
  "Parameters",
  "Calls",
  "Code",
  "Later",
  "Scopes",
  "Writing",
  "Heaps",
  "Lets",
  "Leaves",
  "Throws",
  "Builtins",
  "Arrays",
  "Pushes"
]
const proofs = [
  "Forward",
  "YieldWith",
  "GetCont",
  "HandOn",
  "Sync",
  "SucceedWith",
  "Map",
  "Frames",
  "Succeed",
  "Fail",
  "LoopTurns",
  "LoopSteps",
  "LoopStarts",
  "LoopPicks",
  "LoopRuns",
  "LoopSettles",
  "LoopCatches",
  "LoopEnds",
  "LoopTurning",
  "RunLoop"
]
const functions = program(runtime, {
  "effect.ts": {
    YieldWith: "FiberImpl.yieldWith",
    GetCont: "FiberImpl.getCont",
    SucceedWith: "FiberImpl.succeedWith",
    RunLoop: "FiberImpl.runLoop",
    ReturnPayload: "returnPayload",
    SucceedPayload: "succeedPayload",
    AndThen: "andThenCont",
    MapCont: "mapCont.[contA]",
    OnFailure: "OnSuccessAndFailureProto.[contE]",
    SuspendEffect: "suspend.[evaluate]",
    SyncEffect: "sync.[evaluate]",
    EvaluateCont: "evaluateCont",
    ExitEvaluate: "exitPrimitive.[evaluate]"
  },
  "core.ts": {
    Succeed: "exitSucceed.[evaluate]",
    Fail: "exitFailCause.[evaluate]",
    WithFiber: "withFiber.[evaluate]",
    WithFiberSucceed: "withFiberSucceed.[evaluate]"
  }
})
const modules = new Map([
  ...rules.map((name) => [name, read("../src/javascript/" + name + ".tla")] as const),
  ...Object.entries(functions),
  ...proofs.map((name) => [name, read(name + ".tla")] as const)
])
// Each with the part of the spec that it and what it builds on use, so that nothing else changes it.
const jobs = new Map([...modules.keys()].map((name) => {
  const needed = parts(name, modules)
  return [name, needed.set("JavaScript", javascript("JavaScript", [...needed.values()]))]
}))
const results = await proveAll(jobs, process.argv.includes("--again"))
for (const { module, goals, known, proved, unproved } of results) {
  process.stdout.write(
    (proved ? "proved      " : "NOT PROVED  ") + module + " (" + goals + ")" + (known ? " before" : "") + "\n"
  )
  for (const { location, reason } of unproved) process.stdout.write("  " + location + ": " + reason + "\n")
  if (!proved) process.exitCode = 1
}
