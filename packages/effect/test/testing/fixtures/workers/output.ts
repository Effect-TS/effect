// A test that writes to stdout and stderr, with a character split across two
// writes to stdout
import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.test("writes")(Effect.sync(() => {
    process.stdout.write("out\n")
    const split = Buffer.from("é\n")
    process.stdout.write(split.subarray(0, 1))
    process.stdout.write(split.subarray(1))
    process.stderr.write("err\n")
  }))
])
