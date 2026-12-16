import { describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, Option } from "effect"
import { RunnerAddress, ShardingConfig } from "effect/cluster"
import { Assert } from "effect/testing"

describe("ShardingConfig", () => {
  it.effect("bounds runner residency and storage reads by default", () =>
    Effect.gen(function*() {
      Assert.strictEquals(ShardingConfig.defaults.maxResidentEntities, 10_000)
      Assert.strictEquals(ShardingConfig.defaults.unprocessedMessageBatchSize, 1024)

      const defaults = yield* ShardingConfig.config.parse(ConfigProvider.fromUnknown({}))
      Assert.strictEquals(defaults.maxResidentEntities, 10_000)
      Assert.strictEquals(defaults.unprocessedMessageBatchSize, 1024)

      // environment values are integers only
      const fromEnv = yield* ShardingConfig.config.parse(
        ConfigProvider.fromUnknown({ maxResidentEntities: "500", unprocessedMessageBatchSize: "128" })
      )
      Assert.strictEquals(fromEnv.maxResidentEntities, 500)
      Assert.strictEquals(fromEnv.unprocessedMessageBatchSize, 128)

      const invalid = yield* ShardingConfig.config.parse(
        ConfigProvider.fromUnknown({ maxResidentEntities: "unbounded" })
      ).pipe(Effect.flip)
      Assert.strictEquals(invalid._tag, "ConfigError")

      // "unbounded" is only available programmatically
      const layer = ShardingConfig.layer({ maxResidentEntities: "unbounded" })
      const config = yield* Effect.provide(ShardingConfig.ShardingConfig, layer)
      Assert.strictEquals(config.maxResidentEntities, "unbounded")
    }))

  it.effect("omits the optional listen address when its host is absent", () =>
    Effect.gen(function*() {
      const defaults = yield* ShardingConfig.config.parse(ConfigProvider.fromUnknown({}))
      Assert.ok(Option.isNone(defaults.runnerListenAddress))

      const withHost = yield* ShardingConfig.config.parse(
        ConfigProvider.fromUnknown({ listenHost: "0.0.0.0" })
      )
      Assert.equals(
        Option.getOrThrow(withHost.runnerListenAddress),
        RunnerAddress.make("0.0.0.0", 34431)
      )

      const missingHost = yield* ShardingConfig.config.parse(
        ConfigProvider.fromUnknown({ listenPort: "8080" })
      )
      Assert.equals(missingHost.runnerListenAddress, Option.none())

      const invalidPort = yield* ShardingConfig.config.parse(
        ConfigProvider.fromUnknown({ listenHost: "0.0.0.0", listenPort: "invalid" })
      ).pipe(Effect.flip)
      Assert.strictEquals(
        invalidPort.cause.message,
        `Expected a string representing a finite number
  at ["listenPort"]`
      )
    }))

  it.effect("rejects non-positive residency and batch limits", () =>
    Effect.gen(function*() {
      for (
        const values of [
          { maxResidentEntities: "0" },
          { maxResidentEntities: "-1" },
          { unprocessedMessageBatchSize: "0" },
          { unprocessedMessageBatchSize: "-1" }
        ]
      ) {
        const error = yield* ShardingConfig.config.parse(ConfigProvider.fromUnknown(values)).pipe(Effect.flip)
        Assert.strictEquals(error._tag, "ConfigError")
      }
    }))
})
