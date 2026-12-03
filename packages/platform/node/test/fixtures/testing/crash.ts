// A test file whose test ends the worker running it
import { Test } from "effect/testing"

export default Test.root(function*() {
  yield* Test.test("exits")(function*() {
    process.stdout.write("about to exit\n")
    process.stderr.write("going down\n")
    process.exit(1)
  })
})
