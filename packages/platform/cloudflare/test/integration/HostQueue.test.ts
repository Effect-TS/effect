import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { makeCluster } from "./harness.ts"

it.effect("delivers a delayed item through a host-owned Durable Object and its alarm", () =>
  Effect.gen(function*() {
    const cluster = yield* makeCluster
    const result = yield* cluster.fetchJson("/host-queue")
    assert.deepStrictEqual(result.item, { id: "job", element: "payload", attempts: 0 })
    assert.isAtLeast(result.alarms, 1)
  }), 60_000)
