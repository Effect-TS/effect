import { Arbitrary, Schema } from "effect"
import { Test, TestSearch } from "effect/testing"

export default Test.root([
  Test.prop("law")([Arbitrary.Constant<number>(0)], ([n]) => n !== 11, {
    runs: 1,
    exampleCodec: Schema.Tuple([Schema.Int])
  }),
  Test.prop("guided")([Schema.Int], () => TestSearch.cover("seen"), {
    seed: 2,
    runs: 4,
    search: { strategy: "choices" }
  })
])
