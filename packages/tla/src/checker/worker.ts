// A thread that proves the modules it is sent, one after another.
import { parentPort } from "node:worker_threads"
import type { Job } from "./pool.ts"
import { prove } from "./prove.ts"
import { closeSolvers } from "./z3.ts"

parentPort!.on("message", async (job: Job | undefined) => {
  if (job) {
    parentPort!.postMessage(await prove(job.source, (name) => job.modules.get(name)))
    return
  }
  closeSolvers()
  parentPort!.close()
})
