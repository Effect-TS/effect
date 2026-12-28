import { Schema } from "effect"
import { Test } from "effect/testing"

const law = (label: string) => Test.prop(label)([Schema.Literal(7)], () => false, { seed: 1, runs: 1 })

export default Test.root([law("first"), law("second")])
