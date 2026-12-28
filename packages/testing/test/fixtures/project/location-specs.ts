import { Effect } from "effect"
import { Test } from "effect/testing"
import { declare } from "./declare.ts"

// Keep the caller on the stack on runtimes with proper tail calls.
export default Test.root("mapped")([
  ...[1, 2, 3].map((i) => {
    const spec = declare("generated " + i)
    return spec
  }),
  ...[1, 2, 3].flatMap((i) => [
    declare("left " + i),
    declare("right " + i)
  ]),
  declare("next"),
  Test.dynamic(Effect.sync(() => {
    const spec = declare("later")
    return spec
  }))
])
