---
"effect": minor
---

`Effect.timeout`, `Effect.timeoutOption` and `Effect.timeoutOrElse` now provide an `Effect.TimeoutMetadata` reference to the source effect, exposing the timeout's `deadline` and `remaining` time. Outside of any timeout the deadline is `Infinity` and the remaining time is `Duration.infinity`.

This lets an effect skip expensive work it cannot finish in time and fail with its own error instead of being interrupted midway:

```ts
import { Data, Duration, Effect } from "effect"

class NotEnoughTime extends Data.TaggedError("NotEnoughTime")<{
  readonly remaining: Duration.Duration
}> {}

const generateReport = Effect.sleep("2 seconds").pipe(Effect.as("report"))

const program = Effect.gen(function*() {
  const metadata = yield* Effect.TimeoutMetadata
  const remaining = yield* metadata.remaining
  if (Duration.isLessThan(remaining, Duration.seconds(2))) {
    return yield* new NotEnoughTime({ remaining })
  }
  return yield* generateReport
}).pipe(Effect.timeout("1 second"))
// Effect<string, NotEnoughTime | TimeoutError>
```
