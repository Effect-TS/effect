import type { DurableObjectState } from "@cloudflare/workers-types"
import * as Programs from "@effect/platform-cloudflare/CloudflareDurableObjectPrograms"
import { DurableObject } from "cloudflare:workers"
import { Effect, Layer } from "effect"

export class HostQueue extends DurableObject<unknown> {
  readonly #runtime: Promise<Programs.ClusterDurableQueueProgram>
  #alarms = 0

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env)
    const host = Layer.merge(
      Layer.succeed(Programs.Sql, ctx.storage.sql),
      Layer.succeed(Programs.Alarms, ctx.storage)
    )
    this.#runtime = ctx.blockConcurrencyWhile(() =>
      Effect.runPromise(Effect.provide(Programs.makeDurableQueueRuntime(ctx.id.name), host))
    )
  }

  async offer(id: string, value: string) {
    const runtime = await this.#runtime
    await Effect.runPromise(runtime.offer(id, value, 250))
  }

  async take() {
    const runtime = await this.#runtime
    const item = await Effect.runPromise(runtime.take("consumer", 3, 60_000))
    await Effect.runPromise(runtime.complete(item.id, "consumer"))
    return { item, alarms: this.#alarms }
  }

  override async alarm() {
    const runtime = await this.#runtime
    this.#alarms++
    await Effect.runPromise(runtime.alarm())
  }
}
