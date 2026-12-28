// Re-running this module in the same worker must increment the counter.
import { Effect } from "effect"
import { Test } from "effect/testing"

let runs = 0
export default Test.root([
  Test.test("writes in order")(Effect.promise(async () => {
    const n = ++runs
    process.stdout.write(`first ${n}\n`)
    process.stderr.write(`error ${n}\n`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const split = Buffer.from(`é ${n}\n`)
    process.stdout.write(split.subarray(0, 1))
    process.stdout.write(split.subarray(1))
    process.stderr.write(`last ${n}\n`)
  }))
])
