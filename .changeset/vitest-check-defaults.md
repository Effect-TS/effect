---
"@effect/vitest": patch
---

Replace setup-file calls to `Arbitrary.configureGlobal` with `test.provide["effect/Arbitrary/CheckDefaults"]` in the Vitest configuration to set project-wide check defaults. Per-test options take priority, and unknown keys or invalid values fail the tests.
