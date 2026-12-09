import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Runner, RunnerAddress, RunnerStorage, ShardId } from "effect/cluster"

describe("RunnerStorage", () => {
  it.effect("tracks runner health in memory", () =>
    Effect.gen(function*() {
      const storage = yield* RunnerStorage.makeMemory
      const address = RunnerAddress.make("localhost", 41001)
      yield* storage.register(Runner.make({ address, groups: ["default"], weight: 1 }), false)
      assert.strictEqual((yield* storage.getRunners)[0][1], false)
      yield* storage.setRunnerHealth(address, true)
      assert.strictEqual((yield* storage.getRunners)[0][1], true)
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

      assert.deepStrictEqual(acquired, shards)
      assert.deepStrictEqual(yield* storage.refresh(address, []), shards)
    }))

  it.effect("makeEncoded calls confirm on the encoded storage", () =>
    Effect.gen(function*() {
      // A class-backed storage, whose confirm reads its receiver.
      class ConfirmingStorage {
        readonly held = ShardId.make("default", 1).toString()
        confirm(_address: string, shardId: string) {
          return Effect.sync(() => shardId === this.held)
        }
      }
      const unused = () => Effect.die("unused")
      const storage = RunnerStorage.makeEncoded(Object.assign(new ConfirmingStorage(), {
        getRunners: unused(),
        register: unused,
        unregister: unused,
        setRunnerHealth: unused,
        acquire: unused,
        refresh: unused,
        release: unused,
        releaseAll: unused
      }))
      const address = RunnerAddress.make("localhost", 1234)

      assert.isTrue(yield* storage.confirm!(address, ShardId.make("default", 1)))
      assert.isFalse(yield* storage.confirm!(address, ShardId.make("default", 2)))
    }))
})
