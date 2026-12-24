import type { DurableObjectState } from "@cloudflare/workers-types"
import * as Cluster from "@effect/platform-cloudflare/CloudflareCluster"
import * as Programs from "@effect/platform-cloudflare/CloudflareDurableObjectPrograms"
import * as CloudflareWorkflowEngine from "@effect/platform-cloudflare/CloudflareWorkflowEngine"
import { DurableObject } from "cloudflare:workers"
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect"
import { Entity, Singleton } from "effect/cluster"
import { PersistedQueue } from "effect/persistence"
import { Rpc } from "effect/rpc"
import { DurableClock, Workflow } from "effect/workflow"

type Env = Record<string, any>

let singletonRuns = 0

const HostObject = Context.Reference<{ readonly readName: Effect.Effect<string> }>("HostObject", {
  defaultValue: () => {
    throw new Error("HostObject is only available inside HostEntity")
  }
})

const Document = Entity.make("Document", [Rpc.make("Read", { success: Schema.String })])

const DocumentLayer = Document.toLayer(
  Effect.map(HostObject, (host) => Document.of({ Read: () => host.readName }))
)

const Greeting = Workflow.make("Greeting", {
  payload: { name: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ name }) => name
})

const GreetingLayer = Greeting.toLayer(({ name }) =>
  DurableClock.sleep({ name: "delay", duration: "100 millis" }).pipe(Effect.as(`Hello ${name}`))
)

const SingletonLayer = Singleton.make(
  "host-singleton",
  Effect.sync(() => {
    singletonRuns++
  })
)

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
        queue: (name) => env.HOST_QUEUE.getByName(name),
        singleton: (name) => env.HOST_SINGLETON.getByName(name)
      }))
    )
  )

let application: ReturnType<typeof makeApplication> | undefined
const getApplication = (env: Env) => application ??= makeApplication(env)

abstract class HostDurableObject<Program extends { readonly alarm: () => Effect.Effect<void> }>
  extends DurableObject<Env>
{
  readonly #program: Promise<Program>

  constructor(
    ctx: DurableObjectState,
    env: Env,
    make: Effect.Effect<Program, never, Programs.Sql | Programs.Alarms | Cluster.ClusterRegistry | Cluster.ClusterPeers>
  ) {
    super(ctx, env)
    this.#program = ctx.blockConcurrencyWhile(() =>
      make.pipe(
        Effect.provideService(Programs.Sql, ctx.storage),
        Effect.provideService(Programs.Alarms, ctx.storage),
        getApplication(env).runPromise
      )
    )
  }

  protected async runProgram<A>(f: (program: Program) => Effect.Effect<A>) {
    return Effect.runPromise(f(await this.#program))
  }

  override alarm() {
    return this.runProgram((program) => program.alarm())
  }
}

export class HostEntity extends HostDurableObject<Programs.ClusterEntityProgram> {
  constructor(ctx: DurableObjectState, env: Env) {
    const name = ctx.id.name ?? ""
    super(
      ctx,
      env,
      Programs.makeEntityRuntime({
        name: ctx.id.name,
        waitUntil: (promise) => ctx.waitUntil(promise),
        services: Layer.effect(
          HostObject,
          Effect.map(Cluster.DurableObjectSqlClient, (sql) => ({
            readName: sql.withTransaction(sql<{ readonly name: string }>`SELECT ${name} AS name`).pipe(
              Effect.map((rows) => rows[0].name),
              Effect.orDie
            )
          }))
        )
      })
    )
  }

  invoke(...args: Parameters<Programs.ClusterEntityProgram["invoke"]>) {
    return this.runProgram((program) => program.invoke(...args))
  }
}

export class HostWorkflow extends HostDurableObject<Programs.ClusterWorkflowProgram> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(
      ctx,
      env,
      Programs.makeWorkflowRuntime({
        name: ctx.id.name,
        waitUntil: (promise) => ctx.waitUntil(promise)
      })
    )
  }

  run(...args: Parameters<Programs.ClusterWorkflowProgram["run"]>) {
    return this.runProgram((program) => program.run(...args))
  }
  poll() {
    return this.runProgram((program) => program.poll())
  }
}

export class HostQueue extends HostDurableObject<Programs.ClusterDurableQueueProgram> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, Programs.makeDurableQueueRuntime({ name: ctx.id.name }))
  }

  offer(...args: Parameters<Programs.ClusterDurableQueueProgram["offer"]>) {
    return this.runProgram((program) => program.offer(...args))
  }
  take(...args: Parameters<Programs.ClusterDurableQueueProgram["take"]>) {
    return this.runProgram((program) => program.take(...args))
  }
  complete(...args: Parameters<Programs.ClusterDurableQueueProgram["complete"]>) {
    return this.runProgram((program) => program.complete(...args))
  }
  extend(...args: Parameters<Programs.ClusterDurableQueueProgram["extend"]>) {
    return this.runProgram((program) => program.extend(...args))
  }
}

export class HostSingleton extends HostDurableObject<Programs.ClusterSingletonProgram> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, Programs.makeSingletonRuntime({ name: ctx.id.name }))
  }

  wake() {
    return this.runProgram((program) => program.wake())
  }
}

export const handleHostCluster = (pathname: string, env: Env): Promise<unknown> => {
  const { runPromise } = getApplication(env)
  if (pathname === "/host-cluster/workflow-poll") {
    return runPromise(
      Effect.flatMap(Greeting.executionId({ name: "host" }), (id) => Greeting.poll(id)).pipe(
        Effect.map((result) => result._tag)
      )
    )
  }
  return runPromise(Effect.gen(function*() {
    const entity = yield* (yield* Document.client)("one").Read()
    const workflow = yield* Greeting.execute({ name: "host" })
    const queue = yield* PersistedQueue.make({ name: "jobs", schema: Schema.String })
    yield* queue.offer("payload", { delay: "50 millis" })
    const queued = yield* queue.take((item) => Effect.succeed(item))
    const singleton = yield* Effect.promise(() => env.HOST_SINGLETON.getByName("Singleton/host-singleton").wake())
    return { entity, workflow, queued, singleton, singletonRuns }
  }))
}
