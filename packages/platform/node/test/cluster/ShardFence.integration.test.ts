import { NodeCrypto } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import { Clock, Context, Deferred, Effect, Equal, Fiber, HashRing, Latch, Layer, Option, Schema } from "effect"
import {
  ClusterError,
  ClusterSchema,
  Entity,
  EntityId,
  MessageStorage,
  Runner,
  RunnerAddress,
  RunnerHealth,
  Runners,
  RunnerStorage,
  ShardId,
  Sharding,
  ShardingConfig,
  type Snowflake,
  SqlMessageStorage,
  SqlRunnerStorage
} from "effect/cluster"
import { Rpc } from "effect/rpc"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { PgContainer } from "../fixtures/pg-utils.ts"

const Hold = Entity.make("Hold", [
  Rpc.make("Hold", { success: Schema.String })
]).annotateRpcs(ClusterSchema.Persisted, true)

interface RunnerProbe {
  readonly port: number
  readonly entered: Deferred.Deferred<Snowflake.Snowflake>
  readonly gate: Latch.Latch
  readonly returned: Deferred.Deferred<void>
}

const makeProbe = (port: number): RunnerProbe => ({
  port,
  entered: Deferred.makeUnsafe(),
  gate: Latch.makeUnsafe(false),
  returned: Deferred.makeUnsafe()
})

const HoldLayer = (probe: RunnerProbe) =>
  Hold.toLayer(Effect.gen(function*() {
    const address = yield* Entity.CurrentRunnerAddress
    return Hold.of({
      Hold: Effect.fnUntraced(function*(envelope) {
        yield* Deferred.succeed(probe.entered, envelope.requestId)
        yield* probe.gate.await
        yield* Deferred.succeed(probe.returned, void 0)
        return String(address.port)
      })
    })
  }))

// A clock whose timers stop firing while frozen, as in a paused process: the
// runner's lock refreshes, heartbeats and storage polls stall, while work that
// does not wait on a timer, such as a running handler, carries on.
const makeFreezableClock = () => {
  const live = Clock.Clock.defaultValue()
  const thawed = Latch.makeUnsafe(true)
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
    currentTimeMillis: live.currentTimeMillis,
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => Effect.andThen(live.sleep(duration), thawed.await)
  }
  return {
    clock,
    freeze: Effect.sync(() => {
      thawed.closeUnsafe()
    }),
    thaw: thawed.open
  }
}

const RunnerLayer = (
  probe: RunnerProbe,
  config: Partial<ShardingConfig.ShardingConfig["Service"]>,
  runnerStorage = SqlRunnerStorage.layer,
  messageStorage = SqlMessageStorage.layer
) =>
  HoldLayer(probe).pipe(
    Layer.provideMerge(Sharding.layer),
    Layer.provide([runnerStorage, RunnerHealth.layerNoop, Runners.layerNoop]),
    Layer.provideMerge(messageStorage),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(ShardingConfig.layer({
      shardsPerGroup: 1,
      // Short enough for B to take over quickly, with lock operation deadlines
      // that tolerate CI latency.
      shardLockExpiration: 3000,
      shardLockRefreshInterval: 1000,
      entityMessagePollInterval: 100,
      refreshAssignmentsInterval: 100,
      entityTerminationTimeout: 0,
      ...config,
      runnerAddress: Option.some(RunnerAddress.make("localhost", probe.port))
    }))
  )

const waitFor = Effect.fnUntraced(function*<A, E, R>(effect: Effect.Effect<A | undefined, E, R>) {
  while (true) {
    const value = yield* effect
    if (value !== undefined) return value
    yield* Effect.sleep(20)
  }
})

const staleOwnerTest = Effect.fnUntraced(
  function*(options: { readonly advisory: boolean }) {
    const sql = yield* SqlClient.SqlClient
    const config = { shardLockDisableAdvisory: !options.advisory }
    const pauseA = makeFreezableClock()
    const probeA = makeProbe(1234)
    const probeB = makeProbe(5678)

    const contextA = yield* Layer.build(RunnerLayer(probeA, config)).pipe(
      Effect.provideService(Clock.Clock, pauseA.clock)
    )
    const storage = Context.get(contextA, MessageStorage.MessageStorage)
    yield* Hold.client.pipe(
      Effect.flatMap((makeClient) => makeClient("1").Hold(void 0, { discard: true })),
      Effect.provide(contextA)
    )
    const requestId = yield* Deferred.await(probeA.entered).pipe(
      Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("runner A never started the request") })
    )

    // A is paused, and its lock session is lost.
    yield* pauseA.freeze
    if (options.advisory) {
      yield* sql`SELECT pg_terminate_backend(pid, 10000) FROM pg_locks
        WHERE locktype = 'advisory' AND objsubid = 2
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
    }

    const contextB = yield* Layer.build(RunnerLayer(probeB, config))
    const shardingB = Context.get(contextB, Sharding.Sharding)
    const shardId = shardingB.getShardId(EntityId.make("1"), "default")
    yield* waitFor(Effect.sync(() => shardingB.hasShardId(shardId) || undefined)).pipe(
      Effect.timeoutOrElse({ duration: 15_000, orElse: () => Effect.die("runner B never acquired the shard") })
    )
    yield* Deferred.await(probeB.entered).pipe(
      Effect.timeoutOrElse({ duration: 15_000, orElse: () => Effect.die("runner B never started the request") })
    )

    // A's handler finishes before A's lock refresh has run again.
    yield* probeA.gate.open
    yield* Deferred.await(probeA.returned)

    const storedExit = storage.repliesForUnfiltered([requestId]).pipe(
      Effect.map((replies) => replies.find((reply) => reply._tag === "WithExit"))
    )
    // An unfenced write lands within milliseconds of the handler returning.
    const stale = yield* waitFor(storedExit).pipe(Effect.timeoutOption(2000))
    assert.isTrue(Option.isNone(stale), "the stale owner stored its reply")

    yield* probeB.gate.open
    const reply = yield* waitFor(storedExit).pipe(
      Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("runner B never stored its reply") })
    )
    assert(reply._tag === "WithExit")
    assert.deepStrictEqual(reply.exit, { _tag: "Success", value: "5678" })

    // Resume A so it can shut down. It may legitimately own the shard again
    // from here, so nothing about it is asserted.
    yield* pauseA.thaw
  },
  // Release both runners before the database.
  Effect.scoped,
  Effect.provide(PgContainer.layerClientDatabase),
  TestClock.withLive
)

const resetOverlap = Effect.fnUntraced(
  function*() {
    const probe = makeProbe(1234)
    let denyOnce = true
    const ownership = Layer.effect(
      RunnerStorage.RunnerStorage,
      RunnerStorage.RunnerStorage.useSync((storage) => ({
        ...storage,
        refresh: (address, shardIds, options) => {
          if (options?.heartbeat === false && denyOnce && Deferred.isDoneUnsafe(probe.returned)) {
            denyOnce = false
            return Effect.fail(new ClusterError.PersistenceError({ cause: "inconclusive lock check" }))
          }
          return storage.refresh(address, shardIds, options)
        }
      }))
    ).pipe(Layer.provide(SqlRunnerStorage.layer))

    const readerAdvanced = yield* Latch.make()
    let resetId: Snowflake.Snowflake | undefined
    let reclaimed = false
    const journal = Layer.effect(
      MessageStorage.MessageStorage,
      MessageStorage.MessageStorage.useSync((storage) => ({
        ...storage,
        resetRequests: (ids) =>
          storage.resetRequests(ids).pipe(Effect.andThen(() => {
            if (denyOnce || resetId !== undefined || ids.length !== 1) return Effect.void
            resetId = ids[0]
            return readerAdvanced.await
          })),
        unprocessedMessages: (shards, options) =>
          storage.unprocessedMessages(shards, options).pipe(Effect.tap((messages) => {
            // A later read begins after the reader tried to deliver the previously claimed message.
            if (reclaimed) return readerAdvanced.open
            reclaimed = resetId !== undefined && messages.some((message) => message.envelope.requestId === resetId)
            return Effect.void
          }))
      }))
    ).pipe(Layer.provide(SqlMessageStorage.layer))

    const context = yield* Layer.build(RunnerLayer(probe, {}, ownership, journal))
    const caller = yield* Hold.client.pipe(
      Effect.flatMap((makeClient) => makeClient("1").Hold(void 0)),
      Effect.provide(context),
      Effect.forkScoped
    )
    yield* Deferred.await(probe.entered)
    yield* probe.gate.open
    yield* readerAdvanced.await
    const reply = yield* Fiber.join(caller).pipe(Effect.timeoutOption(3000))
    assert.deepStrictEqual(reply, Option.some("1234"))
  },
  Effect.scoped,
  Effect.provide(PgContainer.layerClientDatabase),
  TestClock.withLive
)

const peerAddress = RunnerAddress.make("localhost", 5678)

// Runner A's first acquisition takes the shard in SQL, but its result reaches
// Sharding only after Sharding stopped waiting and the shard moved to a peer.
// With `afterAbandon`, the acquisition ignores interruption and takes the shard
// only once Sharding has abandoned it, 3 seconds after the 1 second wait for it.
const lateAcquisitionTest = Effect.fnUntraced(
  function*(options: { readonly advisory: boolean; readonly afterAbandon?: boolean }) {
    const sql = yield* SqlClient.SqlClient
    const config = { shardLockDisableAdvisory: !options.advisory }
    const shardLockExpiration = 3000
    const tookShard = yield* Deferred.make<number>()
    const started = yield* Deferred.make<void>()
    const deliver = yield* Latch.make()
    let moved = false
    let acquisitions = 0
    const lockSessions = sql<{ pid: number }>`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2`
    // The sessions holding the shard's advisory lock just after A took it
    let sessions: ReadonlyArray<{ readonly pid: number }> = []
    const storage = Layer.effect(
      RunnerStorage.RunnerStorage,
      RunnerStorage.RunnerStorage.useSync((storage) => ({
        ...storage,
        getRunners: Effect.map(storage.getRunners, (runners) =>
          moved
            ? [
              ...runners.map(([runner]) => [runner, false] as const),
              [Runner.make({ address: peerAddress, groups: ["default"], weight: 1 }), true] as const
            ]
            : runners),
        acquire: (address, shardIds) => {
          if (options.afterAbandon && acquisitions++ === 0) {
            return Effect.uninterruptible(
              Deferred.succeed(started, void 0).pipe(
                Effect.andThen(deliver.await),
                Effect.andThen(storage.acquire(address, shardIds)),
                // Before Sharding sees the call end and releases the shard
                Effect.tap(() =>
                  Effect.map(Effect.orDie(lockSessions), (rows) => {
                    sessions = rows
                  })
                ),
                Effect.tap(() => Deferred.succeed(tookShard, Date.now()))
              )
            )
          }
          return Effect.tap(
            storage.acquire(address, shardIds),
            (acquired) =>
              acquired.length === 0 || Deferred.isDoneUnsafe(tookShard)
                ? Effect.void
                : Effect.andThen(Deferred.succeed(tookShard, Date.now()), deliver.await)
          )
        }
      }))
    ).pipe(Layer.provide(SqlRunnerStorage.layer))

    const context = yield* Layer.build(RunnerLayer(makeProbe(1234), config, storage))
    const shardId = Context.get(context, Sharding.Sharding).getShardId(EntityId.make("1"), "default")
    let tookAt: number
    if (options.afterAbandon) {
      yield* Deferred.await(started).pipe(
        Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("runner A never acquired") })
      )
      // The shard moves, and Sharding abandons the acquisition once the lock
      // expiration has passed since it stopped waiting. Only then does the
      // acquisition take the shard.
      moved = true
      yield* Effect.sleep(1000 + shardLockExpiration + 1500)
      yield* deliver.open
      tookAt = yield* Deferred.await(tookShard)
    } else {
      tookAt = yield* Deferred.await(tookShard).pipe(
        Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("runner A never took the shard") })
      )
      sessions = yield* lockSessions
      // Sharding stops waiting after the lock interval, then the shard moves.
      moved = true
      yield* Effect.sleep(1500)
      yield* deliver.open
    }

    const peer = yield* SqlRunnerStorage.make({}).pipe(
      Effect.provide(ShardingConfig.layer({ ...config, shardLockExpiration, shardLockRefreshInterval: 1000 }))
    )
    yield* waitFor(Effect.map(peer.acquire(peerAddress, [shardId]), (acquired) => acquired.length > 0 || undefined))
      .pipe(
        Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("the peer never acquired the shard") })
      )
    // A released the shard, rather than its lease expiring or its session ending.
    assert.isBelow(Date.now() - tookAt, shardLockExpiration)
    assert.strictEqual(sessions.length, options.advisory ? 1 : 0)
    for (const { pid } of sessions) {
      const open = yield* sql`SELECT 1 FROM pg_stat_activity WHERE pid = ${pid}`
      assert.strictEqual(open.length, 1, "runner A's lock session closed")
    }
  },
  // Release the runner and the peer before the database.
  Effect.scoped,
  Effect.provide(PgContainer.layerClientDatabase),
  TestClock.withLive
)

const failedAcquisitionReleaseTest = Effect.fnUntraced(
  function*() {
    const sql = yield* SqlClient.SqlClient
    const shardsPerGroup = 6
    const shardLockExpiration = 3000
    const runnerAAddress = RunnerAddress.make("localhost", 1234)
    const ring = HashRing.make<RunnerAddress.RunnerAddress>()
    HashRing.add(ring, runnerAAddress, { weight: 1 })
    HashRing.add(ring, peerAddress, { weight: 1 })
    const twoRunnerAssignments = HashRing.getShards(ring, shardsPerGroup)!
    const retainedShard = ShardId.make(
      "default",
      twoRunnerAssignments.findIndex((addr) => Equal.equals(addr, runnerAAddress)) + 1
    )
    const reassignedShard = ShardId.make(
      "default",
      twoRunnerAssignments.findIndex((addr) => Equal.equals(addr, peerAddress)) + 1
    )

    const tookReassigned = yield* Deferred.make<number>()
    const partialRetryDone = yield* Deferred.make<void>()
    const peerObserved = yield* Deferred.make<void>()
    let includePeer = false
    let step: "fail" | "partial" | "done" = "fail"
    const lockSessions = sql<{ pid: number }>`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objsubid = 2`
    let sessions: ReadonlyArray<{ readonly pid: number }> = []

    const storage = Layer.effect(
      RunnerStorage.RunnerStorage,
      RunnerStorage.RunnerStorage.useSync((storage) => ({
        ...storage,
        getRunners: Effect.map(storage.getRunners, (runners) => {
          if (!includePeer) return runners
          Deferred.doneUnsafe(peerObserved, Effect.void)
          return [
            ...runners,
            [Runner.make({ address: peerAddress, groups: ["default"], weight: 1 }), true] as const
          ]
        }),
        acquire: (address, shardIds) => {
          const requested = Array.from(shardIds)
          // 1. First batch includes both X (retainedShard) and Y (reassignedShard):
          //    take Y's real advisory lock, then fail before returning the result.
          if (
            step === "fail" &&
            requested.some((s) => Equal.equals(s, retainedShard)) &&
            requested.some((s) => Equal.equals(s, reassignedShard))
          ) {
            step = "partial"
            return storage.acquire(address, [reassignedShard]).pipe(
              Effect.tap(() =>
                Effect.map(Effect.orDie(lockSessions), (rows) => {
                  sessions = rows
                })
              ),
              Effect.tap(() => Deferred.succeed(tookReassigned, Date.now())),
              Effect.andThen(Effect.fail(new ClusterError.PersistenceError({ cause: "post-lock failure" })))
            )
          }
          // 2. Partial retry while both X and Y are still assigned to A:
          //    forward only non-Y shards (including X) and omit Y from the result.
          if (
            step === "partial" &&
            requested.some((s) => Equal.equals(s, retainedShard)) &&
            requested.some((s) => Equal.equals(s, reassignedShard))
          ) {
            step = "done"
            return storage.acquire(
              address,
              requested.filter((s) => !Equal.equals(s, reassignedShard))
            ).pipe(
              Effect.tap(() => Deferred.succeed(partialRetryDone, void 0))
            )
          }
          return storage.acquire(address, requested)
        }
      }))
    ).pipe(Layer.provide(SqlRunnerStorage.layer))

    const context = yield* Layer.build(RunnerLayer(makeProbe(1234), { shardsPerGroup }, storage))
    const shardingA = Context.get(context, Sharding.Sharding)
    const tookAt = yield* Deferred.await(tookReassigned).pipe(
      Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("runner A never took reassigned shard") })
    )
    yield* Deferred.await(partialRetryDone).pipe(
      Effect.timeoutOrElse({ duration: 10_000, orElse: () => Effect.die("runner A never completed partial retry") })
    )
    yield* waitFor(Effect.sync(() => shardingA.hasShardId(retainedShard) || undefined)).pipe(
      Effect.timeoutOrElse({ duration: 5_000, orElse: () => Effect.die("runner A never recorded retained shard") })
    )
    assert.isFalse(shardingA.hasShardId(reassignedShard))
    assert.isAbove(sessions.length, 0)

    // 3. Reassign Y to peer B after the partial retry succeeded without Y.
    includePeer = true
    yield* Deferred.await(peerObserved)

    const peer = yield* SqlRunnerStorage.make({}).pipe(
      Effect.provide(ShardingConfig.layer({ shardsPerGroup, shardLockExpiration, shardLockRefreshInterval: 1000 }))
    )
    yield* waitFor(
      Effect.map(peer.acquire(peerAddress, [reassignedShard]), (acquired) => acquired.length > 0 || undefined)
    ).pipe(
      Effect.timeoutOrElse({ duration: 5_000, orElse: () => Effect.die("peer B never acquired reassigned shard") })
    )
    assert.isBelow(Date.now() - tookAt, shardLockExpiration)
    // A's session stayed open and A retained its other locks.
    const uniquePids = new Set(sessions.map((row) => row.pid))
    assert.strictEqual(uniquePids.size, 1)
    for (const pid of uniquePids) {
      const open = yield* sql`SELECT 1 FROM pg_stat_activity WHERE pid = ${pid}`
      assert.strictEqual(open.length, 1, "runner A's lock session closed")
    }
    assert.isTrue(shardingA.hasShardId(retainedShard))
    assert.deepStrictEqual(yield* peer.acquire(peerAddress, [retainedShard]), [])
  },
  Effect.scoped,
  Effect.provide(PgContainer.layerClientDatabase),
  TestClock.withLive
)

describe("Sharding shard fencing", { concurrent: false }, () => {
  // Each test runs two runners against live lock deadlines, so keep them apart.
  it.layer(PgContainer.layer, { concurrent: false, timeout: 120_000 })((it) => {
    it.effect("a request claimed before its fenced reset returns remains deliverable", resetOverlap, 30_000)

    it.effect(
      "a runner that lost its advisory lock cannot store a reply",
      () => staleOwnerTest({ advisory: true }),
      60_000
    )

    it.effect("a runner that lost its lease cannot store a reply", () => staleOwnerTest({ advisory: false }), 60_000)

    it.effect(
      "releases an advisory lock acquired after Sharding stopped waiting",
      () => lateAcquisitionTest({ advisory: true }),
      60_000
    )

    it.effect(
      "releases a lease acquired after Sharding stopped waiting",
      () => lateAcquisitionTest({ advisory: false }),
      60_000
    )

    it.effect(
      "releases an advisory lock an abandoned acquisition took after its interruption",
      () => lateAcquisitionTest({ advisory: true, afterAbandon: true }),
      60_000
    )

    it.effect(
      "releases a lease an abandoned acquisition took after its interruption",
      () => lateAcquisitionTest({ advisory: false, afterAbandon: true }),
      60_000
    )

    it.effect(
      "releases an advisory lock a failed acquisition took before reassignment while retaining other locks",
      failedAcquisitionReleaseTest,
      60_000
    )
  })
})
