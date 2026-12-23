// Proves modules on other threads. Making the goals of a module takes as long as
// solving them, so one thread cannot keep the solvers busy.
import { availableParallelism } from "node:os"
import { Worker } from "node:worker_threads"
import type { Proof } from "./prove.ts"

export interface Job {
  readonly source: string
  readonly modules: ReadonlyMap<string, string>
}

// The solvers need the other half.
const most = Math.ceil(availableParallelism() / 2)
const idle: Array<Worker> = []
let started = 0
const waiting: Array<(worker: Worker) => void> = []

export async function proveApart(job: Job): Promise<Proof> {
  const ready = idle.pop() ??
    (started < most ? (started++, new Worker(new URL("./worker.ts", import.meta.url))) : undefined)
  const worker = ready ?? await new Promise<Worker>((resolve) => waiting.push(resolve))
  const proof = await new Promise<Proof>((resolve, reject) => {
    worker.once("error", reject)
    worker.once("message", (proof: Proof) => {
      worker.off("error", reject)
      resolve(proof)
    })
    worker.postMessage(job)
  })
  const next = waiting.shift()
  if (next) next(worker)
  else idle.push(worker)
  return proof
}

export function closePool() {
  started -= idle.length
  for (const worker of idle.splice(0)) worker.postMessage(undefined)
}
