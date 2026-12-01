// A test file whose test ends the worker running it
import { Test } from "effect/testing"

export const crashes = Test.test("exits", function*() {
  process.stdout.write("about to exit\n")
  process.stderr.write("going down\n")
  process.exit(1)
})
