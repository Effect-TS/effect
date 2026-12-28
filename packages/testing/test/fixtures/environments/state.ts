import { Effect } from "effect"
import { Test } from "effect/testing"

let calls = 0
export const state = () => {
  const { dataset } = document.body
  const count = Number(dataset.count) + 1
  dataset.count = String(count)
  return Test.root("state")([Test.test(`${dataset.ready} ${count} ${++calls}`)(Effect.void)])
}
