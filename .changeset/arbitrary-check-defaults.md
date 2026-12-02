---
"effect": minor
---

Remove `Arbitrary.configureGlobal` and `Arbitrary.GlobalOptions`; provide `Arbitrary.CheckDefaults` or `Arbitrary.SampleDefaults` with `Effect.provideService` to scope defaults to a program. Per-call options still take priority; see `packages/effect/ARBITRARY.md` for migration examples, including Vitest setup files.
