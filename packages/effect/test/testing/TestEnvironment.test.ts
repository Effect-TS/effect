import { assert, describe, it } from "@effect/vitest"
import { Config, ConfigProvider, Effect, Schema } from "effect"
import { TestEnvironment, TestSettings } from "effect/testing"

describe("TestEnvironment", () => {
  it.effect("merges individual variables for direct, record and indexed reads", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* Config.String("DB_HOST"), "host")
      assert.deepStrictEqual(yield* Config.Record(Schema.String, Schema.String, "DB"), { HOST: "host", PORT: "2" })
      assert.deepStrictEqual(yield* Config.schema(Schema.Array(Schema.String), "SERVERS"), ["new", "other"])
      assert.strictEqual(yield* Config.String("TOKEN"), "")
    }).pipe(
      Effect.provide(TestEnvironment.layer),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({
        DB_HOST: "host",
        DB_PORT: "1",
        DB_SECRET: "hidden",
        SERVERS_0: "old",
        SERVERS_1: "other",
        TOKEN: "fallback"
      }))),
      Effect.provideService(TestSettings.CurrentSettings, {
        ...TestSettings.defaults,
        env: { DB_PORT: "2", DB_SECRET: null, SERVERS_0: "new", TOKEN: "" }
      })
    ))
})
