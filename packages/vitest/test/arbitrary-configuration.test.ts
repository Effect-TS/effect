import { afterAll, beforeAll, describe, it, layer } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import * as Arbitrary from "effect/Arbitrary"
import { Assert } from "effect/testing"

describe("global arbitrary defaults", { concurrent: false }, () => {
  let plainRuns = 0
  let effectRuns = 0
  let layerRuns = 0
  let overrideRuns = 0

  beforeAll(() => Arbitrary.configureGlobal({ check: { runs: 7 } }))
  afterAll(() => {
    Arbitrary.configureGlobal({})
    Assert.strictEquals(plainRuns, 7)
    Assert.strictEquals(effectRuns, 7)
    Assert.strictEquals(layerRuns, 7)
    Assert.strictEquals(overrideRuns, 2)
  })

  it.prop("uses global defaults in plain properties", [Schema.Boolean], () => {
    plainRuns++
  })

  it.effect.prop("uses global defaults in Effect properties", [Schema.Boolean], () =>
    Effect.sync(() => {
      effectRuns++
    }))

  it.prop("lets a property override the run count", [Schema.Boolean], () => {
    overrideRuns++
  }, { arbitrary: { runs: 2 } })

  layer(Layer.empty)("layer properties", (it) => {
    it.effect.prop("uses global defaults inside a layer", [Schema.Boolean], () =>
      Effect.sync(() => {
        layerRuns++
      }))
  })
})
