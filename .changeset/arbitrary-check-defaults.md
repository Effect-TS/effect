---
"effect": minor
---

Replace `Arbitrary.configureGlobal` with the `Arbitrary.CheckDefaults` and `Arbitrary.SampleDefaults` references. Default options for `checkEffect` and `sampleEffect` now come from the Effect context instead of process-wide mutable state, so they apply only to the Effect they are provided to and concurrent checks can use different defaults.

```ts
// Before
Arbitrary.configureGlobal({ check: { runs: 1000 } })

// After
program.pipe(Effect.provideService(Arbitrary.CheckDefaults, { runs: 1000 }))
```

`Arbitrary.GlobalOptions` is removed. Options passed to a call still take priority over the references. With `@effect/vitest`, move the setting from the setup file to the Vitest configuration: `provide: { "effect/Arbitrary/CheckDefaults": { runs: 1000 } }`.
