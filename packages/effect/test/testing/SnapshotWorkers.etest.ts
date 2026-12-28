import { NodeFileSystem, NodePath } from "@effect/platform-node"
import * as NodeTestWorker from "@effect/platform-node/NodeTestWorker"
import { Cause, Effect, FileSystem, Formatter, Layer, Option, Path, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestServices, TestSnapshot } from "effect/testing"
import { TestExecutor, TestReport, TestRpc, TestRunner } from "effect/testing/runner"
import { deepStrictEqual } from "node:assert"
import { failureOf } from "./support.ts"

const snapshotSpecsUrl = new URL("./fixtures/snapshots/snapshot-specs.ts", import.meta.url).href
const workerEntry = new URL("./fixtures/workers/entry.ts", import.meta.url)

const nodeFsLayer = Layer.merge(NodeFileSystem.layer, NodePath.layer)

const realWorkerVariants = [
  {
    name: "worker threads",
    workers: (capacity: number) => NodeTestWorker.layerThreads(workerEntry, { capacity, stdout: true, stderr: true })
  },
  {
    name: "child processes",
    workers: (capacity: number) =>
      NodeTestWorker.layerProcesses(workerEntry, { capacity, stdio: ["ignore", "ignore", "ignore", "ipc"] })
  }
] as const

const checkReusedStores = function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-reused-" })
  const fileA = path.join(dir, "a.etest.ts")
  const fileB = path.join(dir, "b.etest.ts")
  const storeA = TestSnapshot.layerFileSystem(fileA).pipe(Layer.provide(nodeFsLayer))
  const storeB = TestSnapshot.layerFileSystem(fileB).pipe(Layer.provide(nodeFsLayer))

  const run = yield* TestRunner.run(
    [
      { id: snapshotSpecsUrl, isolate: false, snapshots: storeA, run: { updateSnapshots: "all" } },
      { id: snapshotSpecsUrl, isolate: false, snapshots: storeB, run: { updateSnapshots: "all" } },
      { id: snapshotSpecsUrl, isolate: false }
    ],
    { maxWorkers: 1 }
  )

  const summary = TestReport.summarize(run)
  Assert.equals([summary.passed, summary.failed], [6, 3])
  Assert.isTrue(yield* fs.exists(path.join(dir, "__snapshots__", "a.etest.ts.snap")))
  Assert.isTrue(yield* fs.exists(path.join(dir, "__snapshots__", "a.etest.ts", "blob.bin")))
  Assert.isTrue(yield* fs.exists(path.join(dir, "__snapshots__", "b.etest.ts.snap")))
  Assert.isTrue(yield* fs.exists(path.join(dir, "__snapshots__", "b.etest.ts", "blob.bin")))
  Assert.strictEquals(run.files[2].status, "failed")
}

export default Test.root({ label: "Snapshot workers", shared: nodeFsLayer })(function*() {
  yield* Test.test("accept and obsolete work on a TestReport.File from TestRunner.run")(function*() {
    const store = TestSnapshot.makeMemory({
      "runner-snapshots › text baseline": "stale",
      "runner-snapshots › named baselines › first": Formatter.format({ count: 1 }, { space: 2 }),
      "runner-snapshots › deleted test": "orphan"
    })
    const snapshots = Layer.succeed(TestSnapshot.Store, store)

    const failedRun = yield* TestRunner.run([{ id: snapshotSpecsUrl, snapshots }]).pipe(
      Effect.provide(TestRpc.layerWorkersInProcess())
    )
    Assert.strictEquals(TestReport.summarize(failedRun).failed, 3)
    Assert.equals(
      yield* TestSnapshot.obsolete(failedRun.files[0]).pipe(Effect.provideService(TestSnapshot.Store, store)),
      ["runner-snapshots › deleted test"]
    )

    yield* TestSnapshot.accept(failedRun.files[0]).pipe(Effect.provideService(TestSnapshot.Store, store))

    const passedRun = yield* TestRunner.run([{ id: snapshotSpecsUrl, snapshots }]).pipe(
      Effect.provide(TestRpc.layerWorkersInProcess())
    )
    Assert.equals([TestReport.summarize(passedRun).passed, TestReport.summarize(passedRun).failed], [3, 0])
    Assert.equals(
      yield* TestSnapshot.obsolete(passedRun.files[0]).pipe(Effect.provideService(TestSnapshot.Store, store)),
      ["runner-snapshots › deleted test"]
    )
  })

  // ---------------------------------------------------------------------------
  // 1. TestRunner with in-process workers
  // ---------------------------------------------------------------------------

  yield* Test.suite({ label: "TestRunner with in-process workers", layer: TestRpc.layerWorkersInProcess() })(
    function*() {
      yield* Test.test("forwards snapshot reads, writes, and file operations between worker and host")(function*() {
        const store = TestSnapshot.makeMemory()
        const snapshots = Layer.succeed(TestSnapshot.Store, store)

        // First run populates the host store via updateSnapshots: "all".
        const updated = TestReport.summarize(
          yield* TestRunner.run([
            { id: snapshotSpecsUrl, snapshots, run: { updateSnapshots: "all" } }
          ])
        )
        Assert.equals([updated.passed, updated.failed], [3, 0])
        Assert.equals(yield* store.keys, [
          "runner-snapshots › named baselines › first",
          "runner-snapshots › named baselines › second",
          "runner-snapshots › text baseline"
        ])
        const blob = Assert.present(Option.getOrUndefined(yield* store.getFile("blob.bin")))
        deepStrictEqual(blob, new Uint8Array([0, 1, 2, 255]))

        // Second run verifies baselines under default "none" and decodes the results annotation.
        const checkedRun = yield* TestRunner.run([{ id: snapshotSpecsUrl, snapshots }])
        const checked = TestReport.summarize(checkedRun)
        Assert.equals([checked.passed, checked.failed], [3, 0])

        const textTest = Assert.present(TestReport.test(checkedRun.files[0], ["runner-snapshots", "text baseline"]))
        Assert.equals(
          yield* TestAnnotation.decode(textTest.annotations, TestSnapshot.results, Schema.toCodecJson),
          [{ key: "runner-snapshots › text baseline", status: "matched" }]
        )
      })

      yield* Test.test("a job without a snapshot store fails checks with 'no snapshot store was provided'")(
        function*() {
          const summary = TestReport.summarize(yield* TestRunner.run([{ id: snapshotSpecsUrl }]))
          Assert.equals([summary.passed, summary.failed], [0, 3])
          for (const failure of summary.failures) {
            Assert.hasTag(failure, "Test")
            Assert.includes(Cause.pretty(failureOf(failure.test.result).cause), "no snapshot store was provided")
          }
        }
      )

      yield* Test.test("routes snapshot stores and flushes each file on reuse")(checkReusedStores)

      yield* Test.test("surfaces a failed write when the file store scope closes as a failure of that file")(
        function*() {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-" })
          const blockedDir = path.join(dir, "blocked")
          const okDir = path.join(dir, "ok")
          yield* fs.makeDirectory(blockedDir, { recursive: true })
          yield* fs.makeDirectory(okDir, { recursive: true })

          const blockedFile = path.join(blockedDir, "blocked.etest.ts")
          const okFile = path.join(okDir, "ok.etest.ts")

          const run = yield* TestRunner.run(
            [
              {
                id: snapshotSpecsUrl,
                file: "blocked.etest.ts",
                snapshots: TestSnapshot.layerFileSystem(blockedFile).pipe(Layer.provide(nodeFsLayer)),
                run: {
                  select: { ids: [TestExecutor.idOf(["runner-snapshots", "text baseline"])] },
                  updateSnapshots: "all"
                }
              },
              {
                id: snapshotSpecsUrl,
                file: "ok.etest.ts",
                snapshots: TestSnapshot.layerFileSystem(okFile).pipe(Layer.provide(nodeFsLayer)),
                run: { updateSnapshots: "all" }
              }
            ],
            {
              onEvent: (event) =>
                event._tag === "FileEvent" && event.job === 0 && event.event._tag === "TestEnded"
                  // Place a regular file where __snapshots__ must be created before the job's store flushes.
                  ? Effect.orDie(fs.writeFileString(path.join(blockedDir, "__snapshots__"), "not a directory"))
                  : Effect.void
            }
          )

          const [blocked, ok] = run.files
          // The test itself passed in memory; the failure is the scope-close flush.
          Assert.strictEquals(TestReport.test(blocked, ["runner-snapshots", "text baseline"])?.status, "passed")
          Assert.strictEquals(blocked.status, "failed")
          Assert.includes(Cause.pretty(Assert.present(blocked.failure)), "Failed to write snapshot file")
          Assert.strictEquals(ok.status, "passed")
          Assert.isTrue(yield* fs.exists(path.join(okDir, "__snapshots__", "ok.etest.ts.snap")))
          Assert.isTrue(yield* fs.exists(path.join(okDir, "__snapshots__", "ok.etest.ts", "blob.bin")))
          const summary = TestReport.summarize(run)
          Assert.equals([summary.passed, summary.failed], [4, 1])
          Assert.someSatisfy(summary.failures, (failure) => failure._tag === "File" && failure.file.job === 0)
        }
      )
    }
  )

  // ---------------------------------------------------------------------------
  // 2. TestRunner with real workers (worker threads and child processes)
  // ---------------------------------------------------------------------------

  yield* Test.suite({ label: "TestRunner with real workers", layer: TestServices.live })(function*() {
    for (const variant of realWorkerVariants) {
      yield* Test.suite({ label: variant.name, concurrency: "unbounded" })(function*() {
        yield* Test.test("runs a job with a real file store under none, new, and all including binary { file }")(
          function*() {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-snapshots-worker-" })
            const testFile = path.join(dir, "worker.etest.ts")
            const snapPath = path.join(dir, "__snapshots__", "worker.etest.ts.snap")
            const blobPath = path.join(dir, "__snapshots__", "worker.etest.ts", "blob.bin")
            const snapshots = TestSnapshot.layerFileSystem(testFile).pipe(Layer.provide(nodeFsLayer))

            // "none" with no baselines fails all 3 tests and writes nothing.
            const missingRun = yield* TestRunner.run([{ id: snapshotSpecsUrl, snapshots }]).pipe(
              Effect.provide(variant.workers(1))
            )
            Assert.equals([TestReport.summarize(missingRun).passed, TestReport.summarize(missingRun).failed], [0, 3])
            Assert.isFalse(yield* fs.exists(snapPath))
            Assert.isFalse(yield* fs.exists(blobPath))

            // "new" writes both the .snap file and the binary { file } baseline.
            const newRun = yield* TestRunner.run([
              { id: snapshotSpecsUrl, snapshots, run: { updateSnapshots: "new" } }
            ]).pipe(Effect.provide(variant.workers(1)))
            Assert.equals([TestReport.summarize(newRun).passed, TestReport.summarize(newRun).failed], [3, 0])
            Assert.isTrue(yield* fs.exists(snapPath))
            deepStrictEqual(new Uint8Array(yield* fs.readFile(blobPath)), new Uint8Array([0, 1, 2, 255]))

            // "none" now passes against the written baselines.
            const matchedRun = yield* TestRunner.run([{ id: snapshotSpecsUrl, snapshots }]).pipe(
              Effect.provide(variant.workers(1))
            )
            Assert.equals([TestReport.summarize(matchedRun).passed, TestReport.summarize(matchedRun).failed], [3, 0])

            // Mutate one .snap entry and the binary file on disk: "new" fails mismatches without overwriting.
            const mutatedSnap = (yield* fs.readFileString(snapPath)).replace("hello from worker", "stale baseline")
            yield* fs.writeFileString(snapPath, mutatedSnap)
            yield* fs.writeFile(blobPath, new Uint8Array([9, 9, 9, 9]))

            const mismatchRun = yield* TestRunner.run([
              { id: snapshotSpecsUrl, snapshots, run: { updateSnapshots: "new" } }
            ]).pipe(Effect.provide(variant.workers(1)))
            Assert.equals([TestReport.summarize(mismatchRun).passed, TestReport.summarize(mismatchRun).failed], [1, 2])
            Assert.strictEquals(yield* fs.readFileString(snapPath), mutatedSnap)
            deepStrictEqual(new Uint8Array(yield* fs.readFile(blobPath)), new Uint8Array([9, 9, 9, 9]))

            // "all" updates both the .snap entry and the binary file.
            const updatedRun = yield* TestRunner.run([
              { id: snapshotSpecsUrl, snapshots, run: { updateSnapshots: "all" } }
            ]).pipe(Effect.provide(variant.workers(1)))
            Assert.equals([TestReport.summarize(updatedRun).passed, TestReport.summarize(updatedRun).failed], [3, 0])
            Assert.includes(yield* fs.readFileString(snapPath), "hello from worker")
            deepStrictEqual(new Uint8Array(yield* fs.readFile(blobPath)), new Uint8Array([0, 1, 2, 255]))
          }
        )

        yield* Test.test({
          label: "two jobs on one reused worker each reach their own store",
          layer: variant.workers(1)
        })(checkReusedStores)
      })
    }
  })
})
