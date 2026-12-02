---
"@effect/test": patch
---

Add the `@effect/test` package, for companions to the `effect/testing` runner that need more than `effect`.

Add `TestViteLoader` to `@effect/test`: a `TestLoader` that loads test files and what they import with Vite's plugins and transforms, through its module runner. Vite is an optional peer dependency.
