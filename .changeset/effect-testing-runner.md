---
"effect": patch
"@effect/platform-node": patch
---

Add a test runner to `effect/testing`, built from library modules:

- `Test`: specs as a tree, built with `Test.test` and `Test.suite` and configured with aspects (`timeout`, `retries`, `repeats`, `failing`, `ignore`, `tag`, `concurrent`, `aroundEach`, `aroundAll`, `provide`, `provideShared`, …).
- `TestAnnotation`: values recorded on a test, keyed by the annotation, serialized with the codec of the transport they cross; a test and its services record more while it runs (`TestAnnotation.record`), such as its output.
- `TestLogger`: a logger for tests, which keeps what a test logs and records it as the test's output (`TestLogger.entries` to check it); part of the test services every test gets, with `TestClock` and `TestConsole`.
- `TestExecutor`: executes specs in one process, as a stream of Schema events, with selection and bail; each test and setup gets the services the run is given (`Test.testServices` and `Test.setupServices` by default).
- `TestLoader`: the `Loader` service, on the host, which answers how a worker gets a module: imported natively (`External`) or evaluated from code (`Code`, in the format of Vite's module runner). `TestLoader.native`, the default, imports everything natively. On a worker, an `Importer` gets each test file as its loader answered, and a file's specs are its exports (`fromModule`).
- `TestRpc`: the RPC protocol between a test host and its workers, both ways over one worker channel: the host's `Run` carries its loader's answer for the test file, and a worker evaluating `Code` asks the host for each module it imports (`FetchModule`).
- `TestRunner`: runs test files as jobs on workers, each job naming the layers of the `Workers` it runs on and of the loader that gets its file, and whether it is isolated; isolated jobs (the default) get a fresh worker, others share workers with the same workers and loader, within `maxWorkers`; the layers of a run share one memo map, built when a file first needs them and open until the run ends; per-file timeouts and bail across files.
- `TestConfig`: projects that select test files and say what they need (workers and loader layers, isolation, run options, timeout), with default workers and loader layers for the configuration, discovered as jobs with `FileSystem.glob`.
- `TestReporter`: reporters over the events of a run, with a plain-text console reporter.

Add `NodeTestRunner` to `@effect/platform-node`, whose `layerThreads` and `layerProcesses` spawn test workers as worker threads or child processes, and `Predicate.isIterator`.
