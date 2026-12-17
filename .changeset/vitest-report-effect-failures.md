---
"@effect/vitest": patch
---

`it.effect`, `it.live`, and the other Effect test runners now report every failure of a test to Vitest as an `Error` (an `AggregateError` when the cause has several), instead of the single squashed value. A defect that is not an `Error`, such as a string, is reported with a stack, a body defect and a finalizer defect are reported together, and a finalizer defect raised while a test is interrupted by a timeout is reported as a failure of the test instead of only being logged.
