# Runtime Tests

- Use `it.effect` for Effect-returning tests and regular `it` for pure
  synchronous tests.
- `it.effect` and `it.live` provide and close a `Scope`; return scoped effects
  directly instead of wrapping the body in `Effect.scoped`.
- Import `Assert` from `effect/testing` for runtime assertions. Use
  `Assert.equals` for Effect equality and `Assert.strictEquals` for identity
  or signed zero. When the test depends on different comparison rules, pass
  an explicit `equivalence` or check the relevant fields directly.
- Use `Assert.isSome`, `Assert.isSuccess`, and `Assert.isExitSuccess` to narrow
  a variant. Use `Assert.some`, `Assert.success`, and `Assert.exitSuccess`
  when also checking the payload.
- Keep specialized assertions for snapshots, mock interactions, asynchronous
  expectations, partial object matching, and other contracts without a direct
  equivalent. Use independent checks when testing `Assert` itself. Packages
  without an Effect dependency can keep their existing test assertions.
- Use `TestClock` for time-dependent behavior.
- Keep `Effect.runSync` out of unit tests; runnable documentation follows the
  root JSDoc validation rules.

Inspect nearby tests for imports and structure. This branch is complete when
every changed behavior has focused coverage and its targeted test passes.
