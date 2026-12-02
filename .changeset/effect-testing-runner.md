---
"effect": patch
"@effect/platform-node": patch
---

Add a test runner to `effect/testing`, built from library modules:

- `Test`: specs as a tree of suites and tests, a test file's registered by its default export with `Test.register` (a generator function yielding specs that need no services), built with `Test.suite` (from a list of specs, or from a block: a generator function that yields them, run once when the suite is built), `Test.test` and `Test.fn`, and specs made by an `Effect` when the run reaches them, one spec or an iterable of them, in their place (`Test.dynamic`), suites and dynamic specs labeled or not, and configured with aspects (`timeout`, `retries`, `repeats`, `eventually`, `failing`, `ignore`, `when`, `verify`, `tag`, `seed`, `env`, `runs`, `shrinks`, `concurrent`, `aroundEach`, `aroundAll`, `provide`, `provideShared`, `live`, …).
- `TestProperty`: `TestProperty.check` checks that a property holds for values drawn from Schemas or `Arbitrary` values, shrinking the first it does not hold for (`TestProperty.CheckError`), and `Test.prop` is a test of one property. Values come from the test's seed, so `Test.seed` replays them, and the test's settings say how many it tries and how far it shrinks (`Test.runs`, `Test.shrinks`).
- `TestServices`: the services every test and setup gets afresh (`layer`: `TestClock`, `TestConsole`, `TestLogger`, `TestRandom`, and `TestEnvironment.layer`), and the live ones (`live`), shared or made live by providing them.
- `TestSettings`: the settings a test runs with (timeout, retries, repeats, the runs, shrinks and size of property checks, and environment variables, `null` unsetting one): `defaults`, overridden by its run (`RunOptions.settings`; `settings` on a `TestConfig` and on its projects) and then by the test's own overrides, which aspects set, the nearest to a test winning; a test's overrides are part of its spec and of the tree it is discovered in, and it reads its settings as `CurrentSettings`.
- `TestEnvironment`: the environment variables of tests, read through `Config` from their `env` setting first, then from the process (`layer`).
- `TestRandom`: a seeded random generator, a new seed for every run unless `Test.seed` sets it; a test that draws records its seed, and a failure is reported with it. Values can be fed (`feedInts`, `feedDoubles`).
- `TestResult`: how a test ends, as Schemas: `Succeeded`, `Ignored`, or `Failed` with its cause.
- `TestAnnotation`: values recorded on a test, keyed by the annotation, serialized with the codec of the transport they cross and read one at a time; a test and its services record more while it runs (`TestAnnotation.record`), such as its output. An annotation can say how it reads in a report (`render`), as the built-in `retried`, `repeated`, `tagged` and `seed` do, and `TestAnnotation.render` renders the annotations of a test.
- `TestLogger`: a logger for tests, which records what a test logs as its output.
- `TestEvent`: what happens while tests run, as Schemas, each with a timestamp: the tree of a run's suites and tests with what it selected (`Discovered`, again for each dynamic suite as it makes its tests), suites and tests starting and ending, and the jobs of a run of files.
- `TestState`: the state of a run as its events build it, for any view: every file, suite and test with its status, result and timing, and its summary (`TestState.summarize`).
- `TestExecutor`: executes specs in one process, as a stream of events, with selection, bail, and retries and repeats that run each attempt afresh.
- `TestLoader`: the `Loader` service, on the host, which answers how a worker gets a module: imported natively (`External`) or evaluated from code (`Code`, in the format of Vite's module runner). On a worker, an `Importer` gets each test file as its loader answered, and a file's specs are what its default export registers (`fromModule`).
- `TestDiscovery`: discovers what a project runs, before the run: files a `PathFilter` selects (`files`), or anything an `Effect` lists (`make`), each the entry its loader loads.
- `TestRpc`: the RPC protocol between a test host and its workers, both ways over one worker channel: the host's `Run` carries its loader's answer for the test file, and a worker evaluating `Code` asks the host for each module it imports (`FetchModule`).
- `TestRunner`: runs jobs on workers, each naming the layers of the `Workers` it runs on and of the loader that gets its module, and whether it is isolated; the layers of a run share one memo map; per-job timeouts and bail across jobs.
- `TestConfig`: projects that discover what they run (`files` or `discover`) and say what it needs (workers and loader layers, isolation, run options and settings, timeout), discovered as jobs with `TestConfig.jobs`; and the annotations reporters show (`annotations`).

Add `NodeTestRunner` to `@effect/platform-node`, whose `layerThreads` and `layerProcesses` spawn test workers as worker threads or child processes, and `Predicate.isIterator`.
