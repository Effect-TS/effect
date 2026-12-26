// Runs z3. A process stays open and takes one problem after another, reset in
// between, because starting one costs more than most problems do.
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process"

// How much z3 may do for one problem, in its own units. One that needs more should be stated better.
// A limit on time would make what is proved depend on how busy the machine is.
const limit = 4_000_000
// For when z3 is stuck.
const milliseconds = 30_000
// A field is read through every EXCEPT above it, one after another. By default z3 puts
// that off after ten.
const options = "(set-option :smt.qi.eager_threshold 20)"
const end = "(end of answer)"

let program: { readonly path: string; readonly version: string } | undefined
export function z3(): { readonly path: string; readonly version: string } {
  if (program) return program
  const path = process.env.TLA_Z3 ?? "z3"
  const { status, stdout } = spawnSync(path, ["--version"], { encoding: "utf8" })
  if (status !== 0) {
    throw new Error("The proofs need the z3 program: put it on the PATH or set TLA_Z3 to its location.")
  }
  return program = { path, version: stdout }
}

class Solver {
  private process: ChildProcessWithoutNullStreams
  private output = ""
  private answer: ((text: string) => void) | undefined
  constructor() {
    this.process = this.start()
  }
  private start() {
    const child = spawn(z3().path, ["-in", "-smt2"])
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      this.output += text
      const at = this.output.indexOf(end)
      if (at >= 0) this.reply(this.output.slice(0, at))
    })
    child.stdin.on("error", () => {})
    child.on("close", () => {
      if (this.process === child) this.reply("nothing: it stopped")
    })
    return child
  }
  private reply(text: string) {
    const answer = this.answer
    this.answer = undefined
    this.output = ""
    answer?.(text.trim().split("\n")[0]!)
  }
  solve(problem: string) {
    return new Promise<string>((resolve) => {
      const stop = setTimeout(() =>
        // The answer may be there and not read yet, when this process was busy.
        setImmediate(() => {
          if (this.answer !== mine) return
          const stuck = this.process
          this.process = this.start()
          stuck.kill("SIGKILL")
          this.reply("nothing in time")
        }), milliseconds)
      const mine = (text: string) => {
        clearTimeout(stop)
        resolve(text)
      }
      this.answer = mine
      this.process.stdin.write(
        "(reset)\n(set-option :rlimit " + limit + ")\n" + options + "\n" + problem + "\n(echo \"" + end +
          "\")\n"
      )
    })
  }
  close() {
    this.process.stdin.end("(exit)\n")
  }
}

// Per thread: one solves while the next problem is made.
const most = 2
const idle: Array<Solver> = []
let started = 0
const waiting: Array<(solver: Solver) => void> = []

// Gives the work a solver. The problem is made only when one is free.
export async function withSolver<A>(work: (solve: (problem: string) => Promise<string>) => Promise<A>): Promise<A> {
  let solver = idle.pop()
  if (!solver && started < most) {
    started++
    solver = new Solver()
  }
  const mine = solver ?? await new Promise<Solver>((resolve) => waiting.push(resolve))
  try {
    return await work((problem) => mine.solve(problem))
  } finally {
    const next = waiting.shift()
    if (next) next(mine)
    else idle.push(mine)
  }
}

export function closeSolvers() {
  started -= idle.length
  for (const solver of idle.splice(0)) solver.close()
}
