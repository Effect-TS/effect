// The host only writes the signal after this file has passed and the worker
// is idle. No time estimate for finishing the file is needed.
import { Effect } from "effect"
import { Test } from "effect/testing"
import { existsSync } from "node:fs"

const signal = new URL(import.meta.url).searchParams.get("signal")!
export default Test.root([
  Test.test("leaves an exit pending")(Effect.sync(() => {
    setInterval(() => {
      if (existsSync(signal)) process.exit(17)
    }, 10).unref()
  }))
])
