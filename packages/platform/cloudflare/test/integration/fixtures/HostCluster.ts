import type { DurableObjectState } from "@cloudflare/workers-types"
import * as Cluster from "@effect/platform-cloudflare/CloudflareCluster"
import * as Programs from "@effect/platform-cloudflare/CloudflareDurableObjectPrograms"
import * as CloudflareWorkflowEngine from "@effect/platform-cloudflare/CloudflareWorkflowEngine"
import { DurableObject } from "cloudflare:workers"
import { Context, Deferred, Effect, Layer, ManagedRuntime, Schema } from "effect"
import { ClusterSchema, Entity, Singleton } from "effect/cluster"
import { Rpc } from "effect/rpc"
import type { SqlClient } from "effect/sql"
import { DurableClock, Workflow } from "effect/workflow"

type Env = Record<string, any>

const counts = { saves: 0, singletonRuns: 0 }

// Supplied by each `HostEntity` object. A reference needs no placeholder when
// the handlers are registered.
const HostObject = Context.Reference<{
  readonly name: string
  readonly sql: SqlClient.SqlClient
  readonly saving: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
}>("HostObject", {
  defaultValue: () => {
    throw new Error("HostObject is only available inside HostEntity")
  }
})

const Document = Entity.make("Document", [
  Rpc.make("Save", {
    payload: { op: Schema.String },
    primaryKey: ({ op }) => op,
    success: Schema.String
  }).annotate(ClusterSchema.Persisted, true),
  Rpc.make("Reject", { error: Schema.String })
])

const DocumentLayer = Document.toLayer(
  Effect.gen(function*() {
    const host = yield* HostObject
    return Document.of({
      Save: Effect.fnUntraced(function*() {
        counts.saves++
        Deferred.doneUnsafe(host.saving, Effect.void)
        yield* Deferred.await(host.release)
        return host.name
      }),
      // Lets `Save` finish while a transaction that rolls back is open.
      Reject: Effect.fnUntraced(function*() {
        yield* Deferred.await(host.saving)
        return yield* host.sql.withTransaction(Effect.gen(function*() {
          Deferred.doneUnsafe(host.release, Effect.void)
          // Timers never fire inside a storage transaction, so give `Save`
          // microtask turns to run.
          for (let i = 0; i < 50; i++) {
            yield* Effect.promise(() => Promise.resolve())
          }
          return yield* Effect.fail("rejected")
        })).pipe(Effect.catchTag("SqlError", Effect.die))
      })
    })
  }),
  { concurrency: 2 }
)

const Greeting = Workflow.make("Greeting", {
  payload: { name: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ name }) => name
})

const GreetingLayer = Greeting.toLayer(({ name }) =>
  DurableClock.sleep({ name: "delay", duration: "200 millis" }).pipe(Effect.as(`Hello ${name}`))
)

const SingletonLayer = Singleton.make("host-singleton", Effect.sync(() => counts.singletonRuns++))

const makeApplication = (env: Env) =>
  ManagedRuntime.make(
    Layer.mergeAll(
      DocumentLayer,
      GreetingLayer,
      CloudflareWorkflowEngine.retention({ workflow: Greeting, retention: "1 second" }),
      SingletonLayer
    ).pipe(
      Layer.provideMerge(Cluster.layerFromPeers({ entities: [Document] })),
      Layer.provide(Layer.succeed(Cluster.ClusterPeers, {
        entity: (name) => env.HOST_ENTITY.getByName(name),
        workflow: (name) => env.HOST_WORKFLOW.getByName(name),
        singleton: (name) => env.HOST_SINGLETON.getByName(name),
        queue: () => {
          throw new Error("This cluster has no queues")
        }
      }))
    )
  )

let application: ReturnType<typeof makeApplication> | undefined
const getApplication = (env: Env) => application ??= makeApplication(env)

const provideStorage = (ctx: DurableObjectState) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(Programs.Sql, ctx.storage),
    Effect.provideService(Programs.Alarms, ctx.storage)
  )

export class HostEntity extends DurableObject<Env> {
  readonly #program: Promise<Programs.ClusterEntityProgram>

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const name = ctx.id.name
    this.#program = ctx.blockConcurrencyWhile(() =>
      Programs.makeEntityRuntime({
        name,
        waitUntil: (promise) => ctx.waitUntil(promise),
        services: Layer.effect(
          HostObject,
          Effect.map(Cluster.DurableObjectSqlClient, (sql) => ({
            name: name ?? "",
            sql,
            saving: Deferred.makeUnsafe<void>(),
            release: Deferred.makeUnsafe<void>()
          }))
        )
      }).pipe(provideStorage(ctx), getApplication(env).runPromise)
    )
  }

  async #run<A>(f: (program: Programs.ClusterEntityProgram) => Effect.Effect<A>) {
    return Effect.runPromise(f(await this.#program))
  }

  invoke(...args: Parameters<Programs.ClusterEntityProgram["invoke"]>) {
    return this.#run((program) => program.invoke(...args))
  }
  acknowledge(...args: Parameters<Programs.ClusterEntityProgram["acknowledge"]>) {
    return this.#run((program) => program.acknowledge(...args))
  }
  interrupt(...args: Parameters<Programs.ClusterEntityProgram["interrupt"]>) {
    return this.#run((program) => program.interrupt(...args))
  }
  reset(...args: Parameters<Programs.ClusterEntityProgram["reset"]>) {
    return this.#run((program) => program.reset(...args))
  }
  deliverReply(...args: Parameters<Programs.ClusterEntityProgram["deliverReply"]>) {
    return this.#run((program) => program.deliverReply(...args))
  }
  hold() {
    return this.#run((program) => program.hold())
  }
  override alarm() {
    return this.#run((program) => program.alarm())
  }
}

export class HostWorkflow extends DurableObject<Env> {
  readonly #program: Promise<Programs.ClusterWorkflowProgram>

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#program = ctx.blockConcurrencyWhile(() =>
      Programs.makeWorkflowRuntime({
        name: ctx.id.name,
        waitUntil: (promise) => ctx.waitUntil(promise)
      }).pipe(provideStorage(ctx), getApplication(env).runPromise)
    )
  }

  async #run<A>(f: (program: Programs.ClusterWorkflowProgram) => Effect.Effect<A>) {
    return Effect.runPromise(f(await this.#program))
  }

  run(...args: Parameters<Programs.ClusterWorkflowProgram["run"]>) {
    return this.#run((program) => program.run(...args))
  }
  poll() {
    return this.#run((program) => program.poll())
  }
  resume(...args: Parameters<Programs.ClusterWorkflowProgram["resume"]>) {
    return this.#run((program) => program.resume(...args))
  }
  interrupt() {
    return this.#run((program) => program.interrupt())
  }
  interruptUnsafe() {
    return this.#run((program) => program.interruptUnsafe())
  }
  deferredDone(...args: Parameters<Programs.ClusterWorkflowProgram["deferredDone"]>) {
    return this.#run((program) => program.deferredDone(...args))
  }
  scheduleClock(...args: Parameters<Programs.ClusterWorkflowProgram["scheduleClock"]>) {
    return this.#run((program) => program.scheduleClock(...args))
  }
  override alarm() {
    return this.#run((program) => program.alarm())
  }
}

export class HostSingleton extends DurableObject<Env> {
  readonly #program: Promise<Programs.ClusterSingletonProgram>

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.#program = ctx.blockConcurrencyWhile(() =>
      Programs.makeSingletonRuntime({ name: ctx.id.name }).pipe(provideStorage(ctx), getApplication(env).runPromise)
    )
  }

  async #run<A>(f: (program: Programs.ClusterSingletonProgram) => Effect.Effect<A>) {
    return Effect.runPromise(f(await this.#program))
  }

  wake() {
    return this.#run((program) => program.wake())
  }
  override alarm() {
    return this.#run((program) => program.alarm())
  }
}

export const handleHostCluster = (pathname: string, env: Env): Promise<unknown> => {
  const { runPromise } = getApplication(env)
  switch (pathname) {
    case "/host-cluster/entity":
      return runPromise(Effect.gen(function*() {
        const document = (yield* Document.client)("one")
        const [saved, rejected] = yield* Effect.all([
          document.Save({ op: "save" }),
          Effect.flip(document.Reject())
        ], { concurrency: 2 })
        const savedAgain = yield* document.Save({ op: "save" })
        return { saved, rejected, savedAgain, saves: counts.saves }
      }))
    case "/host-cluster/workflow":
      return runPromise(Greeting.execute({ name: "host" }))
    case "/host-cluster/workflow/poll":
      return runPromise(
        Effect.flatMap(Greeting.executionId({ name: "host" }), (id) => Greeting.poll(id)).pipe(
          Effect.map((result) => result._tag)
        )
      )
    case "/host-cluster/singleton":
      return runPromise(Effect.gen(function*() {
        const result = yield* Effect.promise(() => env.HOST_SINGLETON.getByName("Singleton/host-singleton").wake())
        return { result, runs: counts.singletonRuns }
      }))
    default:
      throw new Error(`unknown path: ${pathname}`)
  }
}
