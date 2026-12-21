import { assert, describe, it } from "@effect/vitest"
import { Context, Cron, DateTime, Duration, Effect, Layer, PrimaryKey, Schema } from "effect"
import {
  ClusterCron,
  ClusterError,
  ClusterSchema,
  DeliverAt,
  Entity,
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  Sharding,
  ShardingConfig
} from "effect/cluster"
import { Rpc } from "effect/rpc"
import { TestClock } from "effect/testing"

// Each deploy is a fresh Sharding instance over the same message storage
const deploy = Effect.fnUntraced(function*(entities: Layer.Layer<never, never, Sharding.Sharding>, millis: number) {
  const driver = yield* MessageStorage.MemoryDriver
  yield* Layer.build(entities.pipe(
    Layer.provideMerge(Sharding.layer),
    Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
    Layer.provide(Layer.succeed(MessageStorage.MessageStorage, driver.storage)),
    Layer.provide(ShardingConfig.layer({
      entityRegistrationTimeout: 1000,
      entityTerminationTimeout: 0,
      entityMessagePollInterval: 100
    }))
  ))
  for (let i = 0; i < millis / 100; i++) {
    yield* TestClock.adjust(100)
  }
}, Effect.scoped)

class LegacyCronPayload extends Schema.Class<LegacyCronPayload>("LegacyCronPayload")({
  dateTime: Schema.DateTimeUtc
}) {
  [PrimaryKey.symbol]() {
    return ""
  }
  [DeliverAt.symbol]() {
    return this.dateTime
  }
}

const LegacyCronEntity = Entity.make("ClusterCron/test", [
  Rpc.make("run", { payload: LegacyCronPayload }).annotate(ClusterSchema.Persisted, true)
])

describe("ClusterCron", { concurrent: false }, () => {
  it.effect("annotates its entity with its schedule", () =>
    Effect.gen(function*() {
      const cron = Cron.parseUnsafe("0 9 * * 1-5", "Europe/London")
      const schedules = new Map<string, Context.Service.Shape<typeof ClusterCron.CronSchedule> | undefined>()
      const recording = Layer.succeed(
        Sharding.Sharding,
        {
          registerEntity: (entity: Entity.Any) =>
            Effect.sync(() => {
              schedules.set(entity.type, Context.getOrUndefined(entity.protocol.annotations, ClusterCron.CronSchedule))
            }),
          registerSingleton: () => Effect.void
        } as unknown as Sharding.Sharding["Service"]
      )
      yield* Layer.build(
        Layer.mergeAll(
          ClusterCron.make({ name: "weekdays", cron, execute: Effect.void }),
          ClusterCron.make({
            name: "chained",
            cron,
            execute: Effect.void,
            calculateNextRunFromPrevious: true,
            skipIfOlderThan: "1 hour"
          })
        ).pipe(Layer.provide(recording))
      )
      const weekdays = schedules.get("ClusterCron/weekdays")
      assert.strictEqual(weekdays?.cron, cron)
      assert.strictEqual(weekdays?.calculateNextRunFromPrevious, false)
      assert.strictEqual(weekdays?.coalesceMissedRuns, false)
      assert.deepStrictEqual(weekdays?.skipIfOlderThan, Duration.days(1))
      const chained = schedules.get("ClusterCron/chained")
      assert.strictEqual(chained?.calculateNextRunFromPrevious, true)
      assert.strictEqual(chained?.coalesceMissedRuns, false)
      assert.deepStrictEqual(chained?.skipIfOlderThan, Duration.hours(1))
    }))

  it.effect("recovers from a transient failure to schedule the initial run", () => {
    let failed = false
    let runs = 0
    const ShardingLayer = Sharding.layer.pipe(
      Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
      Layer.updateService(MessageStorage.MessageStorage, (storage) => ({
        ...storage,
        saveRequest: (message) =>
          Effect.suspend(() => {
            if (!failed && message.envelope.address.entityType === "ClusterCron/test") {
              failed = true
              return Effect.fail(new ClusterError.PersistenceError({ cause: new Error("connection reset") }))
            }
            return storage.saveRequest(message)
          })
      })),
      Layer.provide(MessageStorage.layerMemory),
      Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: 100 }))
    )
    const layer = ClusterCron.make({
      name: "test",
      cron: Cron.parseUnsafe("* * * * * *", "UTC"),
      execute: Effect.sync(() => {
        runs++
      })
    }).pipe(Layer.provide(ShardingLayer))

    return Effect.gen(function*() {
      for (let i = 0; i < 20; i++) {
        yield* TestClock.adjust(100)
      }
      assert.isTrue(failed)
      assert.strictEqual(runs, 2)
    }).pipe(Effect.provide(layer))
  })

  it.effect("keeps the initial run's instant while scheduling it is retried across a cron boundary", () => {
    const attempts: Array<string> = []
    let recovered = false
    const ShardingLayer = Sharding.layer.pipe(
      Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
      Layer.updateService(MessageStorage.MessageStorage, (storage) => ({
        ...storage,
        saveRequest: (message) =>
          Effect.flatMap(DateTime.now, (now) => {
            if (recovered || message.envelope.address.entityType !== "ClusterCron/test") {
              return storage.saveRequest(message)
            }
            attempts.push(String(message.envelope.address.entityId))
            // storage stays down until the first scheduled instant has passed
            if (now.epochMilliseconds < 1000) {
              return Effect.fail(new ClusterError.PersistenceError({ cause: new Error("connection reset") }))
            }
            recovered = true
            return storage.saveRequest(message)
          })
      })),
      Layer.provide(MessageStorage.layerMemory),
      Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: 100 }))
    )
    const layer = ClusterCron.make({
      name: "test",
      cron: Cron.parseUnsafe("* * * * * *", "UTC"),
      execute: Effect.void
    }).pipe(Layer.provide(ShardingLayer))

    return Effect.gen(function*() {
      for (let i = 0; i < 25; i++) {
        yield* TestClock.adjust(100)
      }
      assert.isTrue(recovered)
      assert.isAbove(attempts.length, 1)
      assert.deepStrictEqual(attempts, attempts.map(() => "1970-01-01T00:00:01.000Z"))
    }).pipe(Effect.provide(layer))
  })

  it.effect("resumes with calculateNextRunFromPrevious after its pending run fails", () =>
    Effect.gen(function*() {
      let runs = 0
      const cron = ClusterCron.make({
        name: "test",
        cron: Cron.parseUnsafe("* * * * * *", "UTC"),
        calculateNextRunFromPrevious: true,
        execute: Effect.sync(() => {
          runs++
        })
      })
      const Other = Entity.make("Other", [Rpc.make("Ping")])
      const OtherLayer = Other.toLayer({ Ping: () => Effect.void })

      yield* deploy(Layer.merge(cron, OtherLayer), 3500)
      const beforeRemoval = runs
      assert.isAbove(beforeRemoval, 0)

      // the pending run fails once the cron entity misses its registration timeout
      yield* deploy(OtherLayer, 3000)
      assert.strictEqual(runs, beforeRemoval)

      yield* deploy(Layer.merge(cron, OtherLayer), 3500)
      assert.isAbove(runs, beforeRemoval)
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect("catches up in order with calculateNextRunFromPrevious after a restart", () =>
    Effect.gen(function*() {
      const scheduled: Array<string> = []
      let running = 0
      let overlapped = false
      let slow = false
      const cron = ClusterCron.make({
        name: "test",
        cron: Cron.parseUnsafe("* * * * * *", "UTC"),
        calculateNextRunFromPrevious: true,
        execute: Effect.gen(function*() {
          scheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
          if (++running > 1) overlapped = true
          if (slow) yield* Effect.sleep(2000)
          running--
        })
      })

      yield* deploy(cron, 1500)
      // the pending run falls behind while no runner is up
      yield* TestClock.adjust(3000)
      slow = true
      scheduled.length = 0
      yield* deploy(cron, 6000)

      assert.isAbove(scheduled.length, 1)
      assert.isFalse(overlapped)
      assert.deepStrictEqual(scheduled, [...scheduled].sort())
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect.each([false, true])(
    "runs a failed instant once and moves on to the next (calculateNextRunFromPrevious: %s)",
    (calculateNextRunFromPrevious) =>
      Effect.gen(function*() {
        const attempts: Array<string> = []
        const events: Array<string> = []
        const cron = ClusterCron.make({
          name: "test",
          cron: Cron.parseUnsafe("* * * * * *", "UTC"),
          calculateNextRunFromPrevious,
          execute: Effect.gen(function*() {
            attempts.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
            yield* Effect.addFinalizer((exit) => Effect.sync(() => events.push(exit._tag)))
            yield* Effect.forkChild(
              Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => events.push("child interrupted")))),
              { startImmediately: true }
            )
            return yield* Effect.fail("boom")
          })
        })

        yield* deploy(cron, 3500)

        assert.isAbove(attempts.length, 1)
        assert.deepStrictEqual(attempts, [...new Set(attempts)].sort())
        // child fibers stop before the run's resources are released
        assert.deepStrictEqual(events, attempts.flatMap(() => ["child interrupted", "Failure"]))
      }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer))
  )

  it.effect("replays an interrupted run with calculateNextRunFromPrevious when its finalizer fails", () =>
    Effect.gen(function*() {
      const attempts: Array<string> = []
      const cron = ClusterCron.make({
        name: "test",
        cron: Cron.parseUnsafe("* * * * * *", "UTC"),
        calculateNextRunFromPrevious: true,
        execute: Effect.gen(function*() {
          attempts.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
          if (attempts.length === 1) {
            return yield* Effect.interrupt.pipe(Effect.ensuring(Effect.die("cleanup failed")))
          }
        })
      })

      yield* deploy(cron, 3500)

      assert.isAbove(attempts.length, 2)
      assert.strictEqual(attempts[1], attempts[0])
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect("runs each instant once across a legacy pending run and a redeploy", () =>
    Effect.gen(function*() {
      const everySecond = Cron.parseUnsafe("* * * * * *", "UTC")
      const scheduled: Array<string> = []
      let observedSchedule: Context.Service.Shape<typeof ClusterCron.CronSchedule> | undefined
      const cron = ClusterCron.make({
        name: "test",
        cron: everySecond,
        calculateNextRunFromPrevious: true,
        execute: Effect.gen(function*() {
          observedSchedule = yield* ClusterCron.CronSchedule
          scheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
        })
      })
      const assertEachInstantOnce = (first: string) => {
        assert.isAbove(scheduled.length, 1)
        assert.strictEqual(scheduled[0], first)
        for (let i = 1; i < scheduled.length; i++) {
          assert.strictEqual(
            scheduled[i],
            DateTime.formatIso(DateTime.fromDateUnsafe(Cron.next(everySecond, scheduled[i - 1])))
          )
        }
      }

      // a pending run written by an earlier release, at a per-instant address with an empty primary key
      const legacy = DateTime.fromDateUnsafe(Cron.next(everySecond, yield* DateTime.now))
      yield* deploy(
        Layer.effectDiscard(Effect.gen(function*() {
          const client = yield* LegacyCronEntity.client
          yield* client(DateTime.formatIso(legacy)).run({ dateTime: legacy }, { discard: true }).pipe(Effect.orDie)
        })),
        0
      )

      yield* deploy(cron, 2500)
      assertEachInstantOnce(DateTime.formatIso(legacy))

      // redeploy while the chain has a healthy pending run
      yield* deploy(cron, 2500)
      assertEachInstantOnce(DateTime.formatIso(legacy))
      assert.strictEqual(observedSchedule?.cron, everySecond)
      assert.strictEqual(observedSchedule?.calculateNextRunFromPrevious, true)
      assert.strictEqual(observedSchedule?.coalesceMissedRuns, false)
      assert.deepStrictEqual(observedSchedule?.skipIfOlderThan, Duration.days(1))
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect.each([false, true])(
    "coalesceMissedRuns collapses multi-day downtime into the latest due occurrence (calculateNextRunFromPrevious: %s)",
    (calculateNextRunFromPrevious) =>
      Effect.gen(function*() {
        const dailyAtNine = Cron.parseUnsafe("0 9 * * *", "UTC")
        const scheduled: Array<string> = []
        let observedSchedule: Context.Service.Shape<typeof ClusterCron.CronSchedule> | undefined
        const cron = ClusterCron.make({
          name: "daily-coalesce",
          cron: dailyAtNine,
          calculateNextRunFromPrevious,
          coalesceMissedRuns: true,
          skipIfOlderThan: "1 day",
          execute: Effect.gen(function*() {
            observedSchedule = yield* ClusterCron.CronSchedule
            scheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
          })
        })

        // Start on Monday 2026-12-21T08:00:00Z -> schedules Monday 09:00:00Z
        yield* TestClock.setTime(Date.parse("2026-12-21T08:00:00.000Z"))
        yield* deploy(cron, 500)
        assert.deepStrictEqual(scheduled, [])

        // Simulate offline downtime across Mon 09:00, Tue 09:00, Wed 09:00 until Thu 14:00:00Z
        yield* TestClock.setTime(Date.parse("2026-12-24T14:00:00.000Z"))
        yield* deploy(cron, 500)

        // Runs ONCE for Thursday 09:00 (latest missed run within 1 day), not Mon/Tue/Wed and not skipped to Fri
        assert.deepStrictEqual(scheduled, ["2026-12-24T09:00:00.000Z"])
        assert.strictEqual(observedSchedule?.coalesceMissedRuns, true)

        // Next scheduled run fires normally on Friday 09:00:00Z
        yield* TestClock.setTime(Date.parse("2026-12-25T09:00:00.000Z"))
        yield* deploy(cron, 500)
        assert.deepStrictEqual(scheduled, [
          "2026-12-24T09:00:00.000Z",
          "2026-12-25T09:00:00.000Z"
        ])
      }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer))
  )

  it.effect("coalesceMissedRuns still honors skipIfOlderThan against the coalesced occurrence", () =>
    Effect.gen(function*() {
      const dailyAtNine = Cron.parseUnsafe("0 9 * * *", "UTC")
      const scheduled: Array<string> = []
      const cron = ClusterCron.make({
        name: "daily-stale-coalesce",
        cron: dailyAtNine,
        calculateNextRunFromPrevious: true,
        coalesceMissedRuns: true,
        skipIfOlderThan: "2 hours",
        execute: Effect.gen(function*() {
          scheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
        })
      })

      yield* TestClock.setTime(Date.parse("2026-12-21T08:00:00.000Z"))
      yield* deploy(cron, 500)

      // Wake at Thu 14:00: latest due occurrence is Thu 09:00 (5 hours old > 2 hours skipIfOlderThan)
      yield* TestClock.setTime(Date.parse("2026-12-24T14:00:00.000Z"))
      yield* deploy(cron, 500)
      assert.deepStrictEqual(scheduled, [])

      // Next scheduled occurrence on Friday 09:00 runs cleanly
      yield* TestClock.setTime(Date.parse("2026-12-25T09:00:00.000Z"))
      yield* deploy(cron, 500)
      assert.deepStrictEqual(scheduled, ["2026-12-25T09:00:00.000Z"])
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect("coalesceMissedRuns with calculateNextRunFromPrevious collapses missed ticks after a slow run without overlap", () =>
    Effect.gen(function*() {
      const everySecond = Cron.parseUnsafe("* * * * * *", "UTC")
      const scheduled: Array<string> = []
      let running = 0
      let overlapped = false
      let firstSlow = true
      const cron = ClusterCron.make({
        name: "slow-coalesce",
        cron: everySecond,
        calculateNextRunFromPrevious: true,
        coalesceMissedRuns: true,
        execute: Effect.gen(function*() {
          scheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
          if (++running > 1) overlapped = true
          if (firstSlow) {
            firstSlow = false
            // Exceeds 3 cron ticks (1s -> 4.5s) while running
            yield* Effect.sleep(3500)
          }
          running--
        })
      })

      yield* deploy(cron, 5200)

      assert.isFalse(overlapped)
      // Run 1 starts at :01 and finishes at :04.5 -> :02 and :03 are collapsed so run 2 is :04, then :05
      assert.deepStrictEqual(scheduled, [
        "1970-01-01T00:00:01.000Z",
        "1970-01-01T00:00:04.000Z",
        "1970-01-01T00:00:05.000Z"
      ])
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect.each([false, true])(
    "coalesceMissedRuns does not duplicate an occurrence when an interrupted run replays across a cron boundary (calculateNextRunFromPrevious: %s)",
    (calculateNextRunFromPrevious) =>
      Effect.gen(function*() {
        const dailyAtNine = Cron.parseUnsafe("0 9 * * *", "UTC")
        const attempts: Array<string> = []
        let shouldInterrupt = true
        const cron = ClusterCron.make({
          name: "interrupt-coalesce",
          cron: dailyAtNine,
          calculateNextRunFromPrevious,
          coalesceMissedRuns: true,
          skipIfOlderThan: "1 day",
          execute: Effect.gen(function*() {
            attempts.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
            if (shouldInterrupt) {
              return yield* Effect.interrupt
            }
          })
        })

        yield* TestClock.setTime(Date.parse("2026-12-21T08:00:00.000Z"))
        yield* deploy(cron, 500)

        // Wake Thursday 10:00 -> every attempt interrupts before completing, leaving the run unprocessed
        yield* TestClock.setTime(Date.parse("2026-12-24T10:00:00.000Z"))
        yield* deploy(cron, 200)
        assert.isAbove(attempts.length, 0)
        assert.deepStrictEqual([...new Set(attempts)], ["2026-12-24T09:00:00.000Z"])
        const thursdayCount = attempts.length

        // Cluster stays down until Friday 10:00 -> replay coalesces directly to Friday 09:00 ONCE (no duplicate Fri 09:00)
        shouldInterrupt = false
        yield* TestClock.setTime(Date.parse("2026-12-25T10:00:00.000Z"))
        yield* deploy(cron, 500)
        assert.deepStrictEqual(attempts.slice(thursdayCount), ["2026-12-25T09:00:00.000Z"])
      }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer))
  )

  it.effect("coalesceMissedRuns does not duplicate when waking right before a cron boundary with calculateNextRunFromPrevious: false", () =>
    Effect.gen(function*() {
      const dailyAtNine = Cron.parseUnsafe("0 9 * * *", "UTC")
      const scheduled: Array<string> = []
      const cron = ClusterCron.make({
        name: "boundary-wake-coalesce",
        cron: dailyAtNine,
        calculateNextRunFromPrevious: false,
        coalesceMissedRuns: true,
        skipIfOlderThan: "1 day",
        execute: Effect.gen(function*() {
          scheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
        })
      })

      yield* TestClock.setTime(Date.parse("2026-12-21T08:00:00.000Z"))
      yield* deploy(cron, 500)

      // Wake 50ms before Thursday 09:00 while storage polling crosses the 09:00 boundary (80ms latency):
      // InitialRun schedules 09:00 before the overdue Mon 09:00 message is delivered and coalesces to Thu 09:00.
      const driver = yield* MessageStorage.MemoryDriver
      let delayedOnce = false
      const delayedStorage = Layer.succeed(MessageStorage.MessageStorage, {
        ...driver.storage,
        unprocessedMessages: (shardIds, options) =>
          Effect.suspend(() => {
            const poll = driver.storage.unprocessedMessages(shardIds, options)
            if (!delayedOnce) {
              delayedOnce = true
              return Effect.delay(poll, 80)
            }
            return poll
          })
      })

      yield* TestClock.setTime(Date.parse("2026-12-24T08:59:59.950Z"))
      yield* Effect.scoped(Effect.gen(function*() {
        yield* Layer.build(cron.pipe(
          Layer.provideMerge(Sharding.layer),
          Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
          Layer.provide(delayedStorage),
          Layer.provide(ShardingConfig.layer({
            entityRegistrationTimeout: 1000,
            entityTerminationTimeout: 0,
            entityMessagePollInterval: 100
          }))
        ))
        for (let i = 0; i < 15; i++) {
          yield* TestClock.adjust(100)
        }
      }))

      assert.isTrue(delayedOnce)
      assert.deepStrictEqual(scheduled, ["2026-12-24T09:00:00.000Z"])
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))

  it.effect("coalesceMissedRuns handles exact cron boundaries, DST spring-forward, fall-back folds, and clock skew", () =>
    Effect.gen(function*() {
      // 1. Europe/Copenhagen springs forward on 2026-03-29 (02:00 CET -> 03:00 CEST, UTC+1 -> UTC+2)
      const dailyAtNineCph = Cron.parseUnsafe("0 9 * * *", "Europe/Copenhagen")
      const springScheduled: Array<string> = []
      const springCron = ClusterCron.make({
        name: "cph-dst-spring-coalesce",
        cron: dailyAtNineCph,
        calculateNextRunFromPrevious: true,
        coalesceMissedRuns: true,
        skipIfOlderThan: "1 day",
        execute: Effect.gen(function*() {
          springScheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
        })
      })

      yield* TestClock.setTime(Date.parse("2026-03-27T07:00:00.000Z"))
      yield* deploy(springCron, 500)
      assert.deepStrictEqual(springScheduled, [])

      // Wake Monday 2026-03-30 at EXACTLY 09:00:00 CEST (07:00:00 UTC)
      yield* TestClock.setTime(Date.parse("2026-03-30T07:00:00.000Z"))
      yield* deploy(springCron, 500)
      assert.deepStrictEqual(springScheduled, ["2026-03-30T07:00:00.000Z"])

      // 2. Europe/Copenhagen falls back on 2026-10-25 (02:30 occurs at 00:30Z CEST and 01:30Z CET)
      const foldCronDef = Cron.parseUnsafe("30 2 * * *", "Europe/Copenhagen", { onDstOverlap: "both" })
      const foldScheduled: Array<string> = []
      const foldCron = ClusterCron.make({
        name: "cph-dst-fold-coalesce",
        cron: foldCronDef,
        calculateNextRunFromPrevious: true,
        coalesceMissedRuns: true,
        skipIfOlderThan: "1 day",
        execute: Effect.gen(function*() {
          foldScheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
        })
      })

      // Start Oct 23 00:00Z -> schedules Oct 23 00:30Z; sleep until Oct 25 02:00Z (past both 00:30Z and 01:30Z folds)
      yield* TestClock.setTime(Date.parse("2026-10-23T00:00:00.000Z"))
      yield* deploy(foldCron, 500)
      yield* TestClock.setTime(Date.parse("2026-10-25T02:00:00.000Z"))
      yield* deploy(foldCron, 500)
      assert.deepStrictEqual(foldScheduled, ["2026-10-25T01:30:00.000Z"])

      // 3. Backward clock skew between storage claim and handler DateTime.now preserves scheduledDateTime
      const skewCronDef = Cron.parseUnsafe("0 9 * * *", "UTC")
      const skewScheduled: Array<string> = []
      const skewCron = ClusterCron.make({
        name: "clock-skew-coalesce",
        cron: skewCronDef,
        calculateNextRunFromPrevious: true,
        coalesceMissedRuns: true,
        skipIfOlderThan: "1 day",
        execute: Effect.gen(function*() {
          skewScheduled.push(DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime))
        })
      })

      yield* TestClock.setTime(Date.parse("2026-12-21T08:00:00.000Z"))
      yield* deploy(skewCron, 500)

      const driver = yield* MessageStorage.MemoryDriver
      let skewed = false
      const skewedStorage = Layer.succeed(MessageStorage.MessageStorage, {
        ...driver.storage,
        unprocessedMessages: (shardIds, options) =>
          Effect.flatMap(driver.storage.unprocessedMessages(shardIds, options), (messages) => {
            const hasCronRun = messages.some(
              (m) =>
                m.envelope._tag === "Request" &&
                m.envelope.address.entityType === "ClusterCron/clock-skew-coalesce" &&
                m.envelope.tag === "run"
            )
            if (hasCronRun && !skewed) {
              skewed = true
              // Step clock 5 minutes backward right after storage claims the 09:00 run
              return TestClock.setTime(Date.parse("2026-12-21T08:55:00.000Z")).pipe(Effect.as(messages))
            }
            return Effect.succeed(messages)
          })
      })

      yield* TestClock.setTime(Date.parse("2026-12-21T09:00:00.000Z"))
      yield* Effect.scoped(Effect.gen(function*() {
        yield* Layer.build(skewCron.pipe(
          Layer.provideMerge(Sharding.layer),
          Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop, Runners.layerNoop]),
          Layer.provide(skewedStorage),
          Layer.provide(ShardingConfig.layer({
            entityRegistrationTimeout: 1000,
            entityTerminationTimeout: 0,
            entityMessagePollInterval: 100
          }))
        ))
        for (let i = 0; i < 5; i++) {
          yield* TestClock.adjust(100)
        }
      }))

      assert.isTrue(skewed)
      assert.deepStrictEqual(skewScheduled, ["2026-12-21T09:00:00.000Z"])
    }).pipe(Effect.provide(MessageStorage.MemoryDriver.layer)))
})
