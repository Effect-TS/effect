---
"@effect/test": patch
---

Add the `@effect/test` package: `TestCli`, the command line of the `effect/testing` runner built with `effect/cli`, and the `effect-test` binary, which runs it on Node. It runs the projects of the first `test.config.ts` found upwards, or every `*.test.ts` file without one, filtered by path, project, test name and tags, writes results with the annotations its configuration lists, and exits with 0, 1 when tests failed, or 2 for wrong arguments and configurations.

Add `TestViteLoader` to `@effect/test`: a `TestLoader` that loads test files and what they import with Vite's plugins and transforms, through its module runner. Vite is an optional peer dependency.
