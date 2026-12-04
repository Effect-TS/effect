import { assert, describe, it } from "@effect/vitest"
import { Clock, Effect, Layer, Option } from "effect"
import {
  Entity,
  MessageStorage,
  RunnerAddress,
  RunnerHealth,
  Runners,
  RunnerStorage,
  Sharding,
  ShardingConfig
} from "effect/cluster"
import { EntityReaper } from "effect/cluster/internal/entityReaper"
import { Rpc } from "effect/rpc"
import { TestClock } from "effect/testing"

const Probe = Entity.make("IdleProbe", [Rpc.make("Ping")])
const ImmortalProbe = Entity.make("ImmortalProbe", [Rpc.make("Ping")])

// Every other periodic fiber of the runner waits a year, so only the reaper can wake.
const YEAR = "365 days"

const makeRunnerLayer = <R>(entityLayer: Layer.Layer<never, never, R>) =>
  entityLayer.pipe(
    Layer.provideMerge(Sharding.layer),
    Layer.provide(RunnerStorage.layerMemory),
    Layer.provide(RunnerHealth.layerNoop),
    Layer.provide(Runners.layerNoop),
    Layer.provide(MessageStorage.layerMemory),
    Layer.provide(ShardingConfig.layer({
      runnerAddress: Option.some(RunnerAddress.make("localhost", 1234)),
      shardsPerGroup: 1,
      entityMessagePollInterval: YEAR,
      refreshAssignmentsInterval: YEAR,
      shardLockRefreshInterval: YEAR,
      shardLockExpiration: YEAR,
      runnerHealthCheckInterval: YEAR
    }))
  )

const withCountingClock = <A, E, R>(
  f: (controls: { readonly getSleeps: () => number; readonly resetSleeps: () => void }) => Effect.Effect<A, E, R>
) =>
  TestClock.testClockWith((testClock) => {
    let sleeps = 0
    const countingClock: TestClock.TestClock = {
      ...testClock,
      sleep: (duration) => {
        sleeps++
        return testClock.sleep(duration)
      }
    }
    return f({
      getSleeps: () => sleeps,
      resetSleeps: () => {
        sleeps = 0
      }
    }).pipe(Effect.provideService(Clock.Clock, countingClock))
  })

describe("EntityReaper", () => {
  it.effect("an idle runner whose entities were all reaped does not wake while time passes", () =>
    withCountingClock(({ getSleeps, resetSleeps }) => {
      let builds = 0
      const ProbeLive = makeRunnerLayer(
        Probe.toLayer(
          Effect.sync(() => {
            builds++
            return { Ping: () => Effect.void }
          }),
          { maxIdleTime: 10_000 }
        )
      )
      return Effect.gen(function*() {
        yield* TestClock.adjust(1)
        const client = yield* Probe.client
        yield* client("1").Ping()
        assert.strictEqual(builds, 1)

        yield* TestClock.adjust("1 minute")
        resetSleeps()
        yield* TestClock.adjust("28 days")
        assert.isAtMost(getSleeps(), 1)

        // Activating again after parking wakes the reaper and reaps the new activation.
        yield* client("1").Ping()
        assert.strictEqual(builds, 2)
        yield* TestClock.adjust("1 minute")
        resetSleeps()
        yield* TestClock.adjust("28 days")
        assert.isAtMost(getSleeps(), 1)

        yield* client("1").Ping()
        assert.strictEqual(builds, 3)
      }).pipe(Effect.provide(ProbeLive))
    }))

  it.effect("activating an entity with infinite maxIdleTime does not wake the reaper", () =>
    withCountingClock(({ getSleeps, resetSleeps }) => {
      const ProbeLive = makeRunnerLayer(
        Layer.merge(
          Probe.toLayer(Effect.succeed({ Ping: () => Effect.void }), { maxIdleTime: 10_000 }),
          ImmortalProbe.toLayer(Effect.succeed({ Ping: () => Effect.void }), { maxIdleTime: Infinity })
        )
      )
      return Effect.gen(function*() {
        yield* TestClock.adjust(1)
        resetSleeps()
        yield* (yield* ImmortalProbe.client)("1").Ping()
        yield* TestClock.adjust("28 days")
        assert.strictEqual(getSleeps(), 0)
      }).pipe(Effect.provide(ProbeLive))
    }))

  it.effect("registering a manager that already has resident servers wakes the reaper", () =>
    Effect.gen(function*() {
      const reaper = yield* EntityReaper
      const clock = yield* Clock.Clock
      const removed: Array<unknown> = []
      const state = {
        address: "entity-1",
        keepAliveRequestId: undefined,
        activeRequests: new Map(),
        lastActiveCheck: clock.currentTimeMillisUnsafe()
      }
      const servers = new Map<any, any>([["entity-1", state]])
      const entities = {
        removeIgnore: (address: unknown) =>
          Effect.sync(() => {
            removed.push(address)
            servers.delete(address)
          })
      }

      yield* reaper.register({
        maxIdleTime: 5_000,
        servers,
        entities: entities as any
      })
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(removed, ["entity-1"])
    }).pipe(Effect.provide(EntityReaper.layer)))
})
