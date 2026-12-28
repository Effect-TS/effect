// A test file that imports a module Vite cannot parse
import { Effect } from "effect"
import { Test } from "effect/testing"
import { broken } from "./syntax-error.ts"

export default Test.root("imports broken")([Test.test("never runs")(Effect.sync(() => broken))])
