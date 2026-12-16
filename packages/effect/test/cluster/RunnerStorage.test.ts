import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Runner, RunnerAddress, RunnerStorage, ShardId } from "effect/cluster"
import { Assert } from "effect/testing"

describe("RunnerStorage", () => {
  it.effect("tracks runner health in memory", () =>
    Effect.gen(function*() {
      const storage = yield* RunnerStorage.makeMemory
      const address = RunnerAddress.make("localhost", 41001)
      yield* storage.register(Runner.make({ address, groups: ["default"], weight: 1 }), false)
      Assert.strictEquals((yield* storage.getRunners)[0][1], false)
      yield* storage.setRunnerHealth(address, true)
      Assert.strictEquals((yield* storage.getRunners)[0][1], true)
    }))

  it.effect("memory acquire accepts a one-shot iterable", () =>
    Effect.gen(function*() {
      const storage = yield* RunnerStorage.makeMemory
      const address = RunnerAddress.make("localhost", 1234)
      const shards = [ShardId.make("default", 1), ShardId.make("default", 2)]
      const acquired = yield* storage.acquire(
        address,
        (function*() {
          yield* shards
        })()
      )

      Assert.equals(acquired, shards)
      Assert.equals(yield* storage.refresh(address, []), shards)
    }))
})
