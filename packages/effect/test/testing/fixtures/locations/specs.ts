// A test file whose specs are located. A `site:` comment marks the line of
// each declaration, which the tests read, so that the file can change.
import { Effect } from "effect"
import { Test } from "effect/testing"
import { testOf } from "./helpers.ts"

const inline = (label: string) => Test.test(label)(Effect.void) // site: inline helper

export default Test.root("located")(function*() { // site: root
  yield* Test.suite("suite")(function*() { // site: suite
    yield* Test.test("test")(Effect.void) // site: test
  })

  for (const n of [1, 2]) yield* Test.test(`loop ${n}`)(Effect.void) // site: loop

  yield* testOf("helper") // site: helper call

  yield* inline("inline")

  yield* Test.dynamic(Effect.sync(() => Test.test("made")(Effect.void))) // site: dynamic
})
