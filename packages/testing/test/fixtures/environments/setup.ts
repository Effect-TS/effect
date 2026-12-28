import { Effect, Layer } from "effect"

// Both import and acquisition happen after the environment is installed.
const body = document.body
export default Layer.effectDiscard(Effect.sync(() => {
  body.dataset.count = "0"
}))
