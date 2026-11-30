---
"@effect/test": patch
---

Add the `@effect/test` package: `TestCli`, the command line of the `effect/testing` runner built with `effect/cli`, and the `effect-test` binary, which runs it on Node. It runs the projects of the first `test.config.ts` found upwards, or every `*.test.ts` file without one, filtered by path, project, test name and tags, and exits with 0, 1 when tests failed, or 2 for wrong arguments and configurations.
