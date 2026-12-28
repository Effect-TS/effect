import { Test, TestSnapshot } from "effect/testing"

export default Test.root("runner-snapshots")(function*() {
  yield* Test.test("text baseline")(function*() {
    yield* TestSnapshot.check("hello from worker")
  })

  yield* Test.test("named baselines")(function*() {
    yield* TestSnapshot.check({ count: 1 }, { name: "first" })
    yield* TestSnapshot.check({ count: 2 }, { name: "second" })
  })

  yield* Test.test("binary file baseline")(function*() {
    yield* TestSnapshot.check(new Uint8Array([0, 1, 2, 255]), { file: "blob.bin" })
  })
})
