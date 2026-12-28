import { Effect, Layer } from "effect"

if (document.body.dataset.count !== "0") throw new Error("Setup layers ran out of order")
export default Layer.effectDiscard(Effect.sync(() => {
  document.body.dataset.ready = "yes"
}))
