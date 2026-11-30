---
"effect": patch
"@effect/test": patch
---

Add `TestCli` to `effect/testing`, the command line of the test runner built with `effect/cli`, and the new `@effect/test` package, whose `effect-test` binary runs it on Node. It runs the projects of the first `test.config.ts` found upwards, or every `*.test.ts` file without one, filtered by path, project, test name and tags, and exits with 0, 1 when tests failed, or 2 for wrong arguments and configurations.
