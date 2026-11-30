---
"effect": patch
"@effect/platform-node": patch
---

Add a test runner to `effect/testing`, built from library modules:

- `Test`: specs as a tree, built with `Test.test` and `Test.suite` and configured with aspects (`timeout`, `retries`, `repeats`, `failing`, `ignore`, `tag`, `concurrent`, `aroundEach`, `aroundAll`, `provide`, `provideShared`, …).
- `TestAnnotation`: values recorded on a test, keyed by the annotation, serialized with the codec of the transport they cross.
- `TestExecutor`: executes specs in one process, as a stream of Schema events, with selection, listing and bail.
- `TestRpc`: the RPC protocol between a test host and its workers.
- `TestRunner`: runs test files on the workers of a `TestRpc.Client` and merges their events.

Add `NodeTestRunner` to `@effect/platform-node`, which runs test files on worker threads or child processes, and `Predicate.isIterator`.
