import type { DurableObjectStorage } from "@cloudflare/workers-types"
import * as Cluster from "@effect/platform-cloudflare/CloudflareCluster"
import * as Programs from "@effect/platform-cloudflare/CloudflareDurableObjectPrograms"
import { assert, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { Entity } from "effect/cluster"
import { Rpc } from "effect/rpc"
import { DatabaseSync } from "node:sqlite"
import { SqliteStorage } from "./fixtures/sqliteStorage.ts"

const Probe = Entity.make("Probe", [Rpc.make("Ping", { success: Schema.String })])

const unexpected = (name: string): never => {
  throw new Error(`Unexpected peer lookup for ${name}`)
}

const makeApplication = Effect.fnUntraced(function*(label: string) {
  const objects = new Map<string, Programs.ClusterEntityProgram>()
  const peers = Layer.succeed(Cluster.ClusterPeers, {
    entity: (name) => {
      const object = objects.get(name) ?? unexpected(name)
      return {
        invoke: (...args) => Effect.runPromise(object.invoke(...args)),
        acknowledge: (...args) => Effect.runPromise(object.acknowledge(...args)),
        interrupt: (...args) => Effect.runPromise(object.interrupt(...args)),
        reset: (...args) => Effect.runPromise(object.reset(...args)),
        hold: () => Effect.runPromise(object.hold()),
        deliverReply: (...args) => Effect.runPromise(object.deliverReply(...args))
      }
    },
    workflow: unexpected,
    queue: unexpected,
    singleton: unexpected
  })
  // The test scope keeps the application and peers alive across all object calls.
  const application = yield* Probe.toLayer({ Ping: () => Effect.succeed(label) }).pipe(
    Layer.provideMerge(Cluster.layerFromPeers({ entities: [Probe] })),
    Layer.provide(peers),
    Layer.build
  )

  for (const id of ["one", "two"]) {
    const name = Cluster.encodeName(Probe.type, id)
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (database) => Effect.sync(() => database.close())
    )
    const storage = new SqliteStorage(database) as unknown as DurableObjectStorage
    const runtime = yield* Programs.makeEntityRuntime({ name, waitUntil: () => {} }).pipe(
      Effect.provideService(Programs.Sql, storage),
      Effect.provideService(Programs.Alarms, storage),
      Effect.provideContext(application)
    )
    objects.set(name, runtime)
  }
  return yield* Probe.client.pipe(Effect.provideContext(application))
})

it.effect("shares registrations across objects while isolating identical entity names across clusters", () =>
  Effect.gen(function*() {
    const first = yield* makeApplication("first")
    const second = yield* makeApplication("second")
    for (const id of ["one", "two"]) {
      assert.strictEqual(yield* first(id).Ping(undefined), "first")
      assert.strictEqual(yield* second(id).Ping(undefined), "second")
    }
  }))
