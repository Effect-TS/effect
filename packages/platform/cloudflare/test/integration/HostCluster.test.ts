import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { makeCluster } from "./harness.ts"

it.effect(
  "runs entity, workflow, durable queue and singleton through host-owned Durable Objects",
  () =>
    Effect.gen(function*() {
      const cluster = yield* makeCluster
      assert.deepStrictEqual(yield* cluster.fetchJson("/host-cluster"), {
        entity: "8:Documentone",
        workflow: "Hello host",
        queued: "payload",
        singleton: { _tag: "Success" },
        singletonRuns: 1
      })
      yield* cluster.waitUntil(
        "The completed workflow was not deleted after its retention",
        Effect.map(cluster.fetchJson("/host-cluster/workflow-poll"), (tag) => tag === "None")
      )
    }),
  60_000
)
