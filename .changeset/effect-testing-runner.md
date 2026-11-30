---
"effect": patch
"@effect/platform-node": patch
---

Add a test runner to `effect/testing`, built from library modules:

- `Test`: specs as a tree, built with `Test.test` and `Test.suite` and configured with aspects (`timeout`, `retries`, `repeats`, `failing`, `ignore`, `tag`, `concurrent`, `aroundEach`, `aroundAll`, `provide`, `provideShared`, …).
- `TestAnnotation`: values recorded on a test, keyed by the annotation, serialized with the codec of the transport they cross.
- `TestExecutor`: executes specs in one process, as a stream of Schema events, with selection, listing and bail.
- `TestRpc`: the RPC protocol between a test host and its workers.
- `TestRunner`: runs test files as jobs on workers, each job saying what worker it needs (`WorkerSpec`); isolated jobs get a fresh worker, others share workers with the same spec, within `maxWorkers`; per-file timeouts and bail across files.
- `TestConfig`: projects that select test files and say what they need, discovered as jobs with `FileSystem.glob`.
- `TestReporter`: reporters over the events of a run, with a plain-text console reporter.

Add `NodeTestRunner` to `@effect/platform-node`, which spawns test workers as worker threads, child processes, or in the same process, and `Predicate.isIterator`.
