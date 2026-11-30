---
"effect": patch
"@effect/platform-node": patch
---

Add a test runner to `effect/testing`, built from library modules:

- `Test`: specs as a tree, built with `Test.test` and `Test.suite` and configured with aspects (`timeout`, `retries`, `repeats`, `failing`, `ignore`, `tag`, `concurrent`, `aroundEach`, `aroundAll`, `provide`, `provideShared`, …).
- `TestAnnotation`: values recorded on a test, keyed by the annotation, serialized with the codec of the transport they cross.
- `TestExecutor`: executes specs in one process, as a stream of Schema events, with selection and bail.
- `TestLoader`: the `Loader` service, on the host, which answers how a worker gets a module: imported natively (`External`) or evaluated from code (`Code`, in the format of Vite's module runner). `TestLoader.native`, the default, imports everything natively.
- `TestRpc`: the RPC protocol between a test host and its workers, both ways over one worker channel: the host's `Run` carries its loader's answer for the test file, and a worker evaluating `Code` asks the host for each module it imports (`FetchModule`).
- `TestRunner`: runs test files as jobs on workers, each job saying what worker it needs (`WorkerSpec`) and the layer of the loader that gets its file; isolated jobs get a fresh worker, others share workers with the same spec and loader, within `maxWorkers`; loader layers share one memo map per run, built when a file first needs them and open until the run ends; per-file timeouts and bail across files.
- `TestConfig`: projects that select test files and say what they need (worker, loader layer, run options, timeout), with a default loader layer for the configuration, discovered as jobs with `FileSystem.glob`.
- `TestReporter`: reporters over the events of a run, with a plain-text console reporter.

Add `NodeTestRunner` to `@effect/platform-node`, which spawns test workers as worker threads, child processes, or in the same process, and `Predicate.isIterator`.
