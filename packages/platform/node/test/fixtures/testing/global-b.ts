// A test file that changes its process: it passes only when no other file ran
// in the same process before it
import { Test } from "effect/testing"

const process = globalThis as { testFilesImported?: number }
process.testFilesImported = (process.testFilesImported ?? 0) + 1

export default Test.register(function*() {
  yield* Test.test("is the first file in its process")(function*() {
    if (process.testFilesImported !== 1) {
      throw new Error(`${process.testFilesImported} files were imported in this process`)
    }
  })
})
