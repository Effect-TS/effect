---
"@effect/vitest": patch
---

Read default property-check options from Vitest's `provide` option. Set `provide: { "effect/Arbitrary/CheckDefaults": { runs: 1000 } }` in the Vitest configuration to apply them to every Effect test, property test, and Effect hook in the project. This replaces calling `Arbitrary.configureGlobal` from a setup file. Options passed to a test still take priority, and unknown keys or invalid values fail the tests.
