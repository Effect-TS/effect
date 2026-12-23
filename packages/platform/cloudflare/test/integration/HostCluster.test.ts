import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { makeCluster } from "./harness.ts"

describe("Cloudflare cluster integration | Host-owned Durable Objects", () => {
  it.effect(
    "gives entity handlers host services whose rollback keeps another handler's stored reply",
    () =>
      Effect.gen(function*() {
        const cluster = yield* makeCluster
        assert.deepStrictEqual(yield* cluster.fetchJson("/host-cluster/entity"), {
          saved: "8:Documentone",
          rejected: "rejected",
          savedAgain: "8:Documentone",
          saves: 1
        })
      }),
    60_000
  )

  it.effect("wakes a workflow from its durable clock and deletes it after its retention", () =>
    Effect.gen(function*() {
      const cluster = yield* makeCluster
      assert.strictEqual(yield* cluster.fetchJson("/host-cluster/workflow"), "Hello host")
      yield* cluster.waitUntil(
        "The completed execution was not deleted after its retention",
        Effect.map(cluster.fetchJson("/host-cluster/workflow/poll"), (tag) => tag === "None")
      )
    }), 60_000)

  it.effect("runs a singleton", () =>
    Effect.gen(function*() {
      const cluster = yield* makeCluster
      assert.deepStrictEqual(yield* cluster.fetchJson("/host-cluster/singleton"), {
        result: { _tag: "Success" },
        runs: 1
      })
    }), 60_000)
})
