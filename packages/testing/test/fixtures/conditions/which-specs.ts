// A file that imports `#which`, which `package.json` maps by a condition
import { which } from "#which"
import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root("conditions")([Test.test(`imports ${which}`)(Effect.void)])
