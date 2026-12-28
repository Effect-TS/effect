import { Effect, Option } from "effect"
import { Assert, Test } from "effect/testing"

// A test on a worker runs under no span of the protocol that carries it: its
// parent span is its own `body` span, beneath the attempt's root span, which
// has no parent
export default Test.root("spans")([
  Test.test("runs under its own body span")(function*() {
    const body = yield* Effect.currentSpan
    Assert.strictEquals(body.name, "body")
    const root = Assert.present(Option.getOrUndefined(body.parent))
    Assert.equals(
      root._tag === "Span" ? [root.name, Option.isNone(root.parent)] : root._tag,
      ["runs under its own body span", true]
    )
    const span = yield* Effect.withSpan(Effect.currentSpan, "A")
    Assert.strictEquals(Option.getOrUndefined(span.parent)?.spanId, body.spanId)
  })
])
