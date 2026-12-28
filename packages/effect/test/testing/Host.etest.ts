import { NodeFileSystem, NodePath } from "@effect/platform-node"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Path,
  PathFilter,
  Schema,
  Scope,
  Stream
} from "effect"
import { KeyValueStore } from "effect/persistence"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestSnapshot } from "effect/testing"
import {
  TestConfig,
  TestDiscovery,
  TestEvent,
  TestExecutor,
  TestHost,
  TestReport,
  TestRpc,
  TestRunner,
  TestStore
} from "effect/testing/runner"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("./fixtures/", import.meta.url))

const makeFileSystem = FileSystem.layerNoop({
  glob: (input, options) =>
    Effect.sync(() => {
      const filter = PathFilter.fromInput(input)
      const prefix = `${(options?.root ?? "/").replace(/\/+$/, "")}/`
      return ["math-specs.ts", "reporter/specs.ts"]
        .map((file) => `${root}${file}`)
        .filter((file) => file.startsWith(prefix) && !PathFilter.excludes(filter, file.slice(prefix.length)))
        .map((file) => file.slice(prefix.length))
    })
})

const configInput = TestConfig.make({
  projects: [
    { name: "math", files: "math-specs.ts" },
    { name: "reporter", files: "reporter/**/*.ts" }
  ]
})

const makeSpecWorkers = (specs: Record<string, Test.Root>): Layer.Layer<TestRunner.Workers> => {
  const codecFor = Schema.toCodecJson
  return Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: 4,
      spawn: (_loader, snapshots) =>
        Effect.succeed(TestRpc.Client.of({
          codecFor,
          Run: ({ job, module, options }) => {
            const store = job !== undefined ? snapshots?.(job) : undefined
            const events = TestExecutor.stream(specs[module.url]!, options)
            const withSnapshots = store !== undefined
              ? Stream.provideService(events, TestSnapshot.Store, store)
              : events
            return withSnapshots.pipe(
              Stream.mapEffect((event) => Effect.orDie(TestEvent.serializeEvent(event, codecFor)))
            )
          }
        }))
    })
  )
}

export default Test.root("TestStore and TestHost")(function*() {
  yield* Test.suite("TestStore")(function*() {
    yield* Test.test("saves, retrieves, lists newest first, and prunes beyond maxRuns")(function*() {
      const program = Effect.gen(function*() {
        const store = yield* TestStore.TestStore
        const makeEntry = (id: string, createdAt: number): TestStore.StoredRun => ({
          id,
          createdAt,
          request: { paths: [`${id}.test.ts`] },
          run: { _tag: "Run", version: 1, status: "ended", files: [], startedAt: createdAt, endedAt: createdAt + 10 }
        })
        yield* store.save(makeEntry("r1", 100))
        yield* store.save(makeEntry("r2", 200))
        yield* store.save(makeEntry("r3", 300))

        const listed = yield* store.list()
        Assert.equals(listed.map((item) => item.id), ["r3", "r2"])
        Assert.isUndefined(yield* store.get("r1"))
        const r3 = Assert.present(yield* store.get("r3"))
        Assert.equals(r3.request, { paths: ["r3.test.ts"] })
        Assert.strictEquals(r3.run.status, "ended")
      })

      yield* program.pipe(
        Effect.provide(TestStore.layerKeyValueStore({ maxRuns: 2 }).pipe(Layer.provide(KeyValueStore.layerMemory)))
      )
    })

    yield* Test.test("publishes replacements only with their summary and reclaims interrupted pruning")(function*() {
      yield* Effect.gen(function*() {
        const raw = yield* KeyValueStore.KeyValueStore
        const binary = yield* RpcSerialization.RpcSerialization.pipe(
          Effect.provide(RpcSerialization.layerSchemaBinary())
        )
        const fail = (method: string, key: string) =>
          Effect.fail(new KeyValueStore.KeyValueStoreError({ method, key, message: "disk full" }))
        let reject = ""
        const store = yield* TestStore.makeKeyValueStore({ prefix: "", maxRuns: 1 }).pipe(
          Effect.provideService(KeyValueStore.KeyValueStore, {
            ...raw,
            set: (key, value) => reject === key ? fail("set", key) : raw.set(key, value),
            remove: (key) => reject === key ? fail("remove", key) : raw.remove(key)
          })
        )
        const record = (id: string, createdAt: number): TestStore.StoredRun => ({
          id,
          createdAt,
          request: {},
          run: { ...TestReport.empty, status: "ended" }
        })
        const old = yield* TestStore.makeKeyValueStore({ prefix: "", codecFor: binary.codecFor })
        yield* old.save(record("a", 1))
        yield* store.save(record("a", 2))
        reject = "meta:a"
        Assert.isExitFailure(yield* Effect.exit(store.save(record("a", 3))))
        Assert.strictEquals((yield* store.get("a"))?.createdAt, 2)
        reject = "meta:b"
        Assert.isExitFailure(yield* Effect.exit(store.save(record("b", 4))))
        Assert.isUndefined(yield* store.get("b"))
        reject = "run:a"
        Assert.isExitFailure(yield* Effect.exit(store.save(record("b", 5))))
        Assert.isUndefined(yield* store.get("a"))
        Assert.equals((yield* store.list()).map((entry) => entry.id), ["b"])
        reject = ""
        yield* store.save(record("c", 6))
        Assert.sameMembers(yield* raw.keys, ["meta:c", "run:c"])
        yield* raw.set("run:c", JSON.stringify(record("other", 6)))
        Assert.hasTag(yield* Effect.flip(store.get("c")), "StoreError")
        yield* raw.set("meta:c", JSON.stringify(TestStore.summaryOf(record("d", 6))))
        Assert.hasTag(yield* Effect.flip(store.list()), "StoreError")
        Assert.hasTag(yield* Effect.flip(store.save(record("d", 7))), "StoreError")
        Assert.strictEquals((yield* store.get("d"))?.createdAt, 7)
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    })

    yield* Test.test("preserves runs encoded with a non-JSON codec")(function*() {
      const { codecFor } = yield* RpcSerialization.RpcSerialization.pipe(
        Effect.provide(RpcSerialization.layerSchemaBinary())
      )
      const program = Effect.gen(function*() {
        const store = yield* TestStore.TestStore
        const entry: TestStore.StoredRun = {
          id: "bin1",
          createdAt: 1000,
          request: { projects: ["unit"] },
          run: { _tag: "Run", version: 1, status: "ended", files: [] }
        }
        yield* store.save(entry)
        const loaded = Assert.present(yield* store.get("bin1"))
        Assert.equals(loaded, entry)
      })

      yield* program.pipe(Effect.provide(TestStore.layerMemory({ codecFor })))
    })
  })

  yield* Test.suite("TestHost")(function*() {
    const makeHostLayer = (config: TestConfig.Config) =>
      TestHost.layer(config, { root }).pipe(
        Layer.provideMerge(TestStore.layerMemory()),
        Layer.provide(Layer.mergeAll(makeFileSystem, Path.layer, TestRpc.layerWorkersInProcess()))
      )

    yield* Test.test("removes a key only when all modules sharing its file report it obsolete")(function*() {
      const snapshots = TestSnapshot.makeMemory({ a: "A", b: "B", extra: "unused" })
      const config = yield* TestConfig.decode({
        projects: [{
          name: "docs",
          discover: TestDiscovery.make(() => Effect.succeed(["a", "b"].map((id) => ({ id, file: root + "guide.md" })))),
          snapshots: () => Layer.succeed(TestSnapshot.Store, snapshots),
          workers: makeSpecWorkers({
            a: Test.root([Test.test("a")(TestSnapshot.check("A"))]),
            b: Test.root([Test.test("b")(TestSnapshot.check("B"))])
          })
        }]
      })
      yield* Effect.gen(function*() {
        const host = yield* TestHost.TestHost
        const { id } = yield* host.start({})
        Assert.strictEquals(TestReport.summarize((yield* host.wait(id)).run).passed, 2)
        Assert.strictEquals((yield* host.obsoleteSnapshots(id, { files: ["a"], remove: true })).total, 0)
        Assert.equals((yield* host.obsoleteSnapshots(id, { remove: true })).files, [{
          file: "guide.md",
          keys: ["extra"]
        }])
        Assert.equals(yield* snapshots.keys, ["a", "b"])
      }).pipe(Effect.provide(makeHostLayer(config)))
    })

    const blockedServices = Layer.mergeAll(
      TestStore.layerMemory(),
      makeFileSystem,
      Path.layer,
      Layer.succeed(TestRunner.Workers, { capacity: 1, spawn: () => Effect.never })
    )

    yield* Test.test("lists a run exactly once when it settles during the store read")(function*() {
      yield* Effect.scoped(Effect.gen(function*() {
        const store = yield* TestStore.TestStore
        const captured = yield* Deferred.make<void>()
        const resume = yield* Deferred.make<void>()
        const host = yield* TestHost.make(yield* TestConfig.decode(configInput), { root }).pipe(
          Effect.provideService(TestStore.TestStore, {
            ...store,
            list: Effect.fnUntraced(function*() {
              const page = yield* store.list()
              yield* Deferred.succeed(captured, undefined)
              yield* Deferred.await(resume)
              return page
            })
          })
        )
        const { id } = yield* host.start({})
        const listing = yield* Effect.forkChild(host.list())
        yield* Deferred.await(captured)
        yield* host.cancel(id)
        yield* Deferred.succeed(resume, undefined)
        Assert.equals((yield* Fiber.join(listing)).items.map((item) => item.id), [id])
      })).pipe(Effect.provide(blockedServices))
    })

    yield* Test.test({
      label: "a blocked save cannot stall the queue or accumulate more writers",
      timeout: "12 seconds"
    })(function*() {
      const release = yield* Deferred.make<void>()
      let saves = 0
      yield* Effect.scoped(Effect.gen(function*() {
        const host = yield* TestHost.make(yield* TestConfig.decode(configInput), { root }).pipe(
          Effect.provideService(TestStore.TestStore, {
            ...yield* TestStore.TestStore,
            save: () =>
              Effect.uninterruptible(Effect.gen(function*() {
                saves++
                yield* Deferred.await(release)
              }))
          })
        )
        const first = yield* host.start({})
        const next = yield* host.start({})
        yield* host.cancel(first.id)
        Assert.isUndefined((yield* host.get(next.id)).behind)
        yield* host.cancel(next.id)
        Assert.strictEquals(saves, 1)
        Assert.strictEquals((yield* host.list()).total, 2)
      })).pipe(Effect.provide(blockedServices), Effect.ensuring(Deferred.succeed(release, undefined)))
    })

    yield* Test.test("keeps the last 100 failed saves, evicting the oldest")(function*() {
      yield* Effect.scoped(Effect.gen(function*() {
        const host = yield* TestHost.make(yield* TestConfig.decode(configInput), { root }).pipe(
          Effect.provideService(TestStore.TestStore, {
            ...yield* TestStore.TestStore,
            save: () => Effect.fail(new TestStore.StoreError({ method: "save", message: "disk full" }))
          })
        )
        yield* host.start({})
        const ids = []
        for (let i = 0; i < 101; i++) {
          const { id } = yield* host.start({})
          yield* host.cancel(id)
          ids.push(id)
        }
        Assert.hasTag(yield* Effect.flip(host.get(ids[0])), "RunNotFoundError")
        const listed = yield* host.list({ state: ["stopped"], limit: 100 })
        Assert.sameMembers(listed.items.map((item) => item.id), ids.slice(1))
      })).pipe(Effect.provide(blockedServices))
    })

    yield* Test.test("round-trips multiple modules per file and an empty shard through storage")(function*() {
      const file = "guide.md"
      const config = yield* TestConfig.decode({
        projects: [{
          name: "docs",
          discover: TestDiscovery.make(() => Effect.succeed(["a", "b"].map((id) => ({ id, file: root + file })))),
          workers: makeSpecWorkers({
            a: Test.root([Test.test("law")(Effect.void)]),
            b: Test.root([Test.test("law")(Effect.fail("failed"))])
          })
        }, { name: "other", discover: TestDiscovery.make(() => Effect.fail("unexpected discovery")) }]
      })
      yield* Effect.gen(function*() {
        const host = yield* TestHost.TestHost
        const store = yield* TestStore.TestStore
        const first = yield* host.start({ file, projects: ["docs"] })
        yield* host.wait(first.id)
        const stored = Assert.present(yield* store.get(first.id))
        Assert.strictEquals(stored.request.file, file)
        Assert.equals(stored.recorded?.map((entry) => entry.id), ["a", "b"])
        const full = yield* host.wait((yield* host.replay(first.id)).id)
        Assert.equals(full.run.files.map((entry) => [entry.id, entry.status]), [["a", "passed"], ["b", "failed"]])
        const failed = yield* host.wait((yield* host.replay(first.id, { failedOnly: true })).id)
        Assert.equals(failed.run.files.map((entry) => entry.id), ["b"])
        const shard = { index: 2, count: 2 }
        const empty = yield* host.wait((yield* host.start({ projects: ["docs"], shard })).id)
        Assert.equals(Assert.present(yield* store.get(empty.id)).recorded, [])
        const replay = yield* host.wait((yield* host.replay(empty.id)).id)
        Assert.equals(replay.request.shard, shard)
        Assert.equals(replay.run.files, [])
        Assert.strictEquals(replay.run.status, "ended")
      }).pipe(Effect.provide(makeHostLayer(config)))
    })

    yield* Test.test("progress counts a failed suite only once for multiple makers")(function*() {
      const gate = yield* Deferred.make<void>()
      const spec = Test.root([
        Test.dynamic(Effect.fail(1)),
        Test.dynamic(Effect.fail(2)),
        Test.test("wait")(Deferred.await(gate))
      ])
      const config = yield* TestConfig.decode(TestConfig.make({
        projects: [{
          name: "custom",
          discover: TestDiscovery.make(() => Effect.succeed([{ id: "a.ts", file: "a.ts" }])),
          workers: makeSpecWorkers({ "a.ts": spec })
        }]
      }))
      yield* Effect.gen(function*() {
        const host = yield* TestHost.TestHost
        const { id } = yield* host.start({})
        const progress: Array<number> = []
        const done = yield* host.wait(id, {
          timeout: "10 seconds",
          progressIntervalMs: 0,
          onProgress: Effect.fnUntraced(function*(p: TestHost.Progress) {
            progress.push(p.failed)
            if (p.failed > 0) yield* Deferred.succeed(gate, undefined)
          })
        })
        Assert.strictEquals(done.run.status, "ended")
        Assert.strictEquals(Math.max(...progress), 1)
        Assert.strictEquals(TestReport.summarize(done.run).failed, 1)
      }).pipe(Effect.provide(makeHostLayer(config)))
    })

    yield* Test.test("invalid worker limits fail at host construction before accepting runs")(function*() {
      const config = yield* TestConfig.decode(configInput)
      const exit = yield* TestHost.make(config, { root, maxWorkers: NaN }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(makeFileSystem, Path.layer, TestRpc.layerWorkersInProcess(), TestStore.layerMemory())
        ),
        Effect.exit
      )
      Assert.isExitFailure(exit)
      Assert.instanceOf(Cause.squash(exit.cause), RangeError)
    })

    yield* Test.test("keeps a run its storage could not keep, so it can still be read and listed")(function*() {
      const config = yield* TestConfig.decode(configInput)
      const failing = Layer.succeed(
        TestStore.TestStore,
        TestStore.TestStore.of({
          save: (entry) =>
            Effect.fail(new TestStore.StoreError({ method: "save", id: entry.id, message: "disk full" })),
          get: () => Effect.succeed(undefined),
          list: () => Effect.succeed([])
        })
      )

      const program = Effect.gen(function*() {
        const host = yield* TestHost.TestHost
        const started = yield* host.start({ projects: ["math"] })
        const ended = yield* host.wait(started.id, { timeout: "10 seconds" })
        Assert.strictEquals(ended.run.status, "ended")
        Assert.strictEquals((yield* host.get(started.id)).run.status, "ended")
        Assert.equals((yield* host.list()).items.map((item) => item.id), [started.id])
      })

      yield* program.pipe(
        Effect.provide(
          TestHost.layer(config, { root }).pipe(
            Layer.provide(Layer.mergeAll(failing, makeFileSystem, Path.layer, TestRpc.layerWorkersInProcess()))
          )
        )
      )
    })

    yield* Test.test({
      label: "shutdown persists queued runs and progress cannot block a bounded wait",
      sequential: true,
      timeout: "3 seconds"
    })(function*() {
      const config = yield* TestConfig.decode(configInput)
      yield* Effect.gen(function*() {
        const store = yield* TestStore.TestStore
        const scope = yield* Scope.make()
        const host = yield* Scope.provide(TestHost.make(config, { root }), scope)
        const first = yield* host.start({})
        const pending = yield* host.start({})
        const cancelled = yield* host.start({})
        const release = yield* Deferred.make<void>()
        let interrupted = false
        try {
          // Register the waiter before cancellation can move the run into storage.
          const waiter = yield* Effect.forkChild(
            host.wait(cancelled.id, {
              timeout: 200,
              onProgress: () =>
                Effect.onInterrupt(Effect.never, () =>
                  Effect.sync(() => {
                    interrupted = true
                  }).pipe(Effect.andThen(Deferred.await(release))))
            }),
            { startImmediately: true }
          )
          yield* host.cancel(cancelled.id)
          const result = yield* Fiber.join(waiter)
          Assert.isTrue(interrupted)
          Assert.strictEquals(result.run.status, "stopped")
        } finally {
          yield* Deferred.succeed(release, undefined)
          yield* Scope.close(scope, Exit.void)
        }
        for (const id of [first.id, pending.id, cancelled.id]) {
          Assert.strictEquals(Assert.present(yield* store.get(id)).run.status, "stopped")
        }
      }).pipe(
        Effect.provide(blockedServices)
      )
    })

    yield* Test.test("starts, waits with progress, persists to store, replays with seeds, and lists")(function*() {
      const config = yield* TestConfig.decode(configInput)
      const progress: Array<TestHost.Progress> = []

      const program = Effect.gen(function*() {
        const host = yield* TestHost.TestHost
        const store = yield* TestStore.TestStore

        const started = yield* host.start({ paths: ["reporter"] })
        Assert.isFalse(started.queued)
        const done = yield* host.wait(started.id, {
          timeout: "10 seconds",
          progressIntervalMs: 0,
          onProgress: (p) =>
            Effect.sync(() => {
              progress.push(p)
            })
        })
        Assert.strictEquals(done.run.status, "ended")
        Assert.greaterThan(progress.length, 0)

        // Persisted in store and readable via get
        const stored = Assert.present(yield* store.get(started.id))
        Assert.equals(stored.request, { paths: ["reporter"] })

        // Replay failedOnly keeps the recorded seed
        const drawn = Assert.present(TestReport.test(done.run.files[0], ["reporter", "draws and fails"]))
        const originalSeed = Assert.present(TestReport.seedOf(drawn))
        const replayed = yield* host.replay(started.id, { failedOnly: true })
        const replayedDone = yield* host.wait(replayed.id, { timeout: "10 seconds" })
        Assert.strictEquals(replayedDone.run.status, "ended")
        const replayedDrawn = Assert.present(
          TestReport.test(replayedDone.run.files[0], ["reporter", "draws and fails"])
        )
        Assert.strictEquals(TestReport.seedOf(replayedDrawn), originalSeed)

        // List returns both runs newest first and supports pagination
        const page1 = yield* host.list({ limit: 1 })
        Assert.strictEquals(page1.total, 2)
        Assert.strictEquals(page1.items.length, 1)
        Assert.strictEquals(page1.items[0].id, replayed.id)
        Assert.strictEquals(page1.remaining, 1)
        const page2 = yield* host.list({ limit: 1, cursor: page1.nextCursor })
        Assert.strictEquals(page2.items[0].id, started.id)
        Assert.isUndefined(page2.nextCursor)

        const retry = Assert.present(yield* store.get(replayed.id))
        Assert.strictEquals(retry.parentRunId, started.id)
        const repeated = yield* host.replay(replayed.id)
        const repeatedDone = yield* host.wait(repeated.id)
        // A failed afterAll replays its suite, including its successful child.
        Assert.strictEquals(TestReport.summarize(replayedDone.run).passed, 1)
        Assert.strictEquals(TestReport.summarize(repeatedDone.run).passed, 1)
        Assert.strictEquals(repeatedDone.request.updateSnapshots, "none")
        const fresh = yield* host.replay(replayed.id, { rediscover: true })
        Assert.strictEquals(
          TestReport.summarize((yield* host.wait(fresh.id)).run).passed,
          TestReport.summarize(done.run).passed
        )

        // Unknown run fails with RunNotFoundError naming list_runs
        const missing = yield* Effect.flip(host.get("does-not-exist"))
        Assert.hasTag(missing, "RunNotFoundError")
        Assert.includes(missing.message, "list_runs")
      })

      yield* program.pipe(Effect.provide(makeHostLayer(config)))
    })

    yield* Test.test("queues a second run behind the active run, cancels queued or running runs, and advances")(
      function*() {
        const started = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()

        const blockingSpec = Test.root("blocking")(function*() {
          yield* Test.test("waits")(function*() {
            yield* Deferred.succeed(started, undefined)
            yield* Deferred.await(gate)
          })
        })
        const fastSpec = Test.root("fast")(function*() {
          yield* Test.test("ok")(Effect.void)
        })

        const customConfig = yield* TestConfig.decode(TestConfig.make({
          projects: [{
            name: "custom",
            discover: TestDiscovery.make(() =>
              Effect.succeed([
                { id: "slow.ts", file: "slow.ts" },
                { id: "fast.ts", file: "fast.ts" }
              ])
            ),
            workers: makeSpecWorkers({ "slow.ts": blockingSpec, "fast.ts": fastSpec })
          }]
        }))

        const scope = yield* Scope.make()
        try {
          const host = yield* TestHost.make(customConfig, { root }).pipe(
            Scope.provide(scope),
            Effect.provide(
              Layer.mergeAll(makeFileSystem, Path.layer, TestRpc.layerWorkersInProcess(), TestStore.layerMemory())
            )
          )

          // Start run 1 (blocks on gate)
          const r1 = yield* host.start({ paths: ["slow.ts"] })
          Assert.isFalse(r1.queued)
          yield* Deferred.await(started)

          // Start run 2 (queued behind r1) and run 3 (queued behind r1 and r2)
          const r2 = yield* host.start({ paths: ["fast.ts"] })
          Assert.isTrue(r2.queued)
          Assert.equals(r2.behind, [r1.id])

          const r3 = yield* host.start({ paths: ["fast.ts"] })
          Assert.isTrue(r3.queued)
          Assert.equals(r3.behind, [r1.id, r2.id])

          // Poll r1 with timeout 0 returns running without waiting
          const polled = yield* host.wait(r1.id, { timeout: 0 })
          Assert.strictEquals(polled.run.status, "running")
          const retained = JSON.stringify(polled.run)

          // Cancel queued r2: removed from queue and stopped
          const cancelled2 = yield* host.cancel(r2.id)
          Assert.strictEquals(cancelled2.run.status, "stopped")

          // Cancel running r1: stopped, and r3 automatically runs and finishes!
          const cancelled1 = yield* host.cancel(r1.id)
          Assert.strictEquals(cancelled1.run.status, "stopped")

          const finished3 = yield* host.wait(r3.id, { timeout: "10 seconds" })
          Assert.strictEquals(finished3.run.status, "ended")
          Assert.strictEquals(JSON.stringify(polled.run), retained)
          Assert.strictEquals(TestReport.summarize(finished3.run).passed, 1)
        } finally {
          yield* Scope.close(scope, Exit.void)
        }
      }
    )

    yield* Test.test({
      label: "supports updateSnapshots modes, acceptSnapshots, and obsoleteSnapshots with real files",
      layer: Layer.merge(NodeFileSystem.layer, NodePath.layer)
    })(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* Effect.scoped(Effect.gen(function*() {
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-test-host-snaps-" })
        const fileA = path.join(dir, "a.test.ts")
        const fileB = path.join(dir, "b.test.ts")

        let aText = "v1"
        let bText = "b1"
        let includeExtra = true

        const specA = Test.root("suite-a")(function*() {
          yield* Test.test("main")(function*() {
            yield* TestSnapshot.check(aText)
          })
          yield* Test.test("extra")(function*() {
            if (includeExtra) {
              yield* TestSnapshot.check("extra-value")
            }
          })
          yield* Test.test("binary")(function*() {
            yield* TestSnapshot.check(new Uint8Array([1, 2, 3]), { file: "a.bin" })
          })
        })
        const specB = Test.root("suite-b")(function*() {
          yield* Test.test("main")(function*() {
            yield* TestSnapshot.check(bText)
          })
        })

        const snapConfig = yield* TestConfig.decode(
          TestConfig.make({
            projects: [{
              name: "snaps",
              discover: TestDiscovery.make(() =>
                Effect.succeed([
                  { id: fileA, file: fileA },
                  { id: fileB, file: fileB }
                ])
              ),
              workers: makeSpecWorkers({ [fileA]: specA, [fileB]: specB })
            }]
          })
        )

        const host = yield* TestHost.make(snapConfig, { root: dir }).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.succeed(FileSystem.FileSystem, fs),
              Layer.succeed(Path.Path, path),
              TestRpc.layerWorkersInProcess(),
              TestStore.layerMemory()
            )
          )
        )

        // 1. Initial run with default ("none") fails on missing snapshots
        const r1 = yield* host.start({})
        const d1 = yield* host.wait(r1.id, { timeout: "10 seconds" })
        Assert.strictEquals(TestReport.summarize(d1.run).failed, 4)

        // 2. acceptSnapshots filtered to a.test.ts accepts only a.test.ts (3 checks: main, extra, binary)
        const accA = yield* host.acceptSnapshots(r1.id, { files: ["a.test.ts"] })
        Assert.strictEquals(accA.run, r1.id)
        Assert.strictEquals(accA.accepted, 3)
        Assert.equals(accA.files, [{ file: "a.test.ts", accepted: 3 }])

        // Re-running with "none": a.test.ts now passes (3 tests), b.test.ts still fails (1 test)
        const r2 = yield* host.start({})
        const d2 = yield* host.wait(r2.id, { timeout: "10 seconds" })
        Assert.equals([TestReport.summarize(d2.run).passed, TestReport.summarize(d2.run).failed], [3, 1])

        // 3. Replay failedOnly with updateSnapshots: "new" writes missing b.test.ts baseline
        const r3 = yield* host.replay(r2.id, { failedOnly: true, updateSnapshots: "new" })
        const d3 = yield* host.wait(r3.id, { timeout: "10 seconds" })
        Assert.equals([TestReport.summarize(d3.run).passed, TestReport.summarize(d3.run).failed], [1, 0])

        // Full run with "none" now passes completely
        const r4 = yield* host.start({ updateSnapshots: "none" })
        const d4 = yield* host.wait(r4.id, { timeout: "10 seconds" })
        Assert.equals([TestReport.summarize(d4.run).passed, TestReport.summarize(d4.run).failed], [4, 0])

        // 4. Mutate outputs -> "new" fails on mismatches; "all" updates mismatches
        aText = "v2"
        bText = "b2"
        const r5 = yield* host.start({ updateSnapshots: "new" })
        const d5 = yield* host.wait(r5.id, { timeout: "10 seconds" })
        Assert.equals([TestReport.summarize(d5.run).passed, TestReport.summarize(d5.run).failed], [2, 2])

        // acceptSnapshots for all files updates both mismatches without re-running
        const accAll = yield* host.acceptSnapshots(r5.id)
        Assert.strictEquals(accAll.accepted, 2)
        Assert.equals(accAll.files, [
          { file: "a.test.ts", accepted: 1 },
          { file: "b.test.ts", accepted: 1 }
        ])

        // Verify replay with updateSnapshots: "all" also updates a new mismatch
        aText = "v3"
        const r6 = yield* host.replay(r5.id, { updateSnapshots: "all" })
        const d6 = yield* host.wait(r6.id, { timeout: "10 seconds" })
        Assert.equals([TestReport.summarize(d6.run).passed, TestReport.summarize(d6.run).failed], [4, 0])

        // 5. Drop the "extra" snapshot -> obsoleteSnapshots detects it without removing
        includeExtra = false
        const r7 = yield* host.start({})
        const d7 = yield* host.wait(r7.id, { timeout: "10 seconds" })
        Assert.strictEquals(TestReport.summarize(d7.run).failed, 0)

        const obsCheck = yield* host.obsoleteSnapshots(r7.id)
        Assert.strictEquals(obsCheck.run, r7.id)
        Assert.isFalse(obsCheck.removed)
        Assert.strictEquals(obsCheck.total, 1)
        Assert.equals(obsCheck.files, [{ file: "a.test.ts", keys: ["suite-a › extra"] }])

        // Filtered to b.test.ts reports 0 obsolete
        const obsB = yield* host.obsoleteSnapshots(r7.id, { files: ["b.test.ts"] })
        Assert.strictEquals(obsB.total, 0)
        Assert.equals(obsB.files, [])

        // Remove obsolete snapshots
        const obsRemove = yield* host.obsoleteSnapshots(r7.id, { remove: true })
        Assert.isTrue(obsRemove.removed)
        Assert.strictEquals(obsRemove.total, 1)
        Assert.equals(obsRemove.files, [{ file: "a.test.ts", keys: ["suite-a › extra"] }])

        // Checking again reports 0 obsolete
        const obsAfter = yield* host.obsoleteSnapshots(r7.id)
        Assert.strictEquals(obsAfter.total, 0)
        Assert.equals(obsAfter.files, [])
      }))
    })
  })
})
